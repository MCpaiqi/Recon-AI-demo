import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { createServer } from 'node:net';
import { devNull } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { parse as parseDotenv } from 'dotenv';
import { hashPattern, reportIdPattern } from '../src/market-research/report-model.js';
import {
  AcceptanceError, budgetSettings, createMarketAcceptancePlan, dataSettings, getMarketStopReason, hasTestInjection,
  readUsage, requireAcceptance, scenarios, sha256, summarizeReport, validateMarketAttempt, validateScenarioReport, zeroUsage
} from './lib/market-live-contract.mjs';

const api = '/api/market-research';
const planName = 'acceptance-plan.json';
const receiptName = 'acceptance-receipt.json';
const localRepo = fileURLToPath(new URL('../', import.meta.url));
const postTimeout = 240000;
const cliModes = ['prepare', 'live', 'verify-only'];
const reportFile = (report) => 'reports/live/' + report.inputHash + '/' + report.id + '.json';
const now = () => new Date().toISOString();
const codeOf = (error, fallback) => error instanceof AcceptanceError ? error.code : fallback;
const equal = (left, right) => isDeepStrictEqual(left, right);
const reserveRecord = (scenario) => ({ ...scenario, state: 'not_run', reservedAt: null, requestUsage: null, report: null });

export const readJson = async (filename) => JSON.parse(await fs.readFile(filename, 'utf8'));

export async function writeJson(filename, value) {
  const temp = filename + '.' + randomUUID() + '.tmp';
  try {
    const file = await fs.open(temp, 'wx', 0o600);
    try {
      await file.writeFile(JSON.stringify(value, null, 2) + '\n');
      await file.sync();
    } finally {
      await file.close();
    }
    await fs.rename(temp, filename);
  } finally {
    await fs.unlink(temp).catch(() => {});
  }
}

async function statMaybe(filename) {
  try { return await fs.lstat(filename); } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function realDestination(filename) {
  if (await statMaybe(filename)) return fs.realpath(filename);
  const parent = path.dirname(filename);
  return path.join(await realDestination(parent), path.basename(filename));
}

function contains(root, target) {
  const relative = path.relative(root, target);
  return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
}

async function safeOutput(outputDir, identity, env, mode) {
  requireAcceptance(typeof outputDir === 'string' && path.isAbsolute(outputDir), 'ABSOLUTE_OUTPUT_REQUIRED');
  const canonical = await realDestination(path.resolve(outputDir));
  const roots = identity.worktrees ?? [identity.repoRoot];
  const configuredData = Object.keys(dataSettings).map((key) => env[key]).filter(Boolean);
  const protectedPaths = [...identity.protectedPaths, identity.repoRoot,
    ...roots.flatMap((root) => configuredData.map((value) => path.resolve(root, value)))];
  for (const entry of protectedPaths) {
    const protectedPath = await realDestination(entry);
    requireAcceptance(!contains(protectedPath, canonical) && !contains(canonical, protectedPath), 'OUTPUT_OVERLAP');
  }
  if (mode === 'prepare') await fs.mkdir(canonical, { recursive: true, mode: 0o700 });
  requireAcceptance((await statMaybe(canonical))?.isDirectory() && (await fs.realpath(canonical)) === canonical, 'OUTPUT_MISSING_OR_MOVED');
  return canonical;
}

function git(repoRoot, ...args) {
  return execFileSync('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', ...args], { cwd: repoRoot, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
}

async function localIdentity() {
  const repoRoot = await fs.realpath(localRepo);
  const worktrees = git(repoRoot, 'worktree', 'list', '--porcelain', '-z').split('\0')
    .filter((entry) => entry.startsWith('worktree ')).map((entry) => entry.slice(9));
  const protectedPaths = [...worktrees, git(repoRoot, 'rev-parse', '--path-format=absolute', '--git-common-dir').trim()];
  const codeSha = git(repoRoot, 'rev-parse', 'HEAD').trim();
  const tracked = git(repoRoot, 'ls-tree', '-r', '-z', codeSha).split('\0');
  const acceptanceNotes = ['docs/recon-m3-3-acceptance.md', 'docs/recon-m3-3-r3-1-acceptance.md'];
  const codeFingerprint = sha256(tracked.filter((entry) =>
    !acceptanceNotes.includes(entry.slice(entry.indexOf('\t') + 1))).join('\0'));
  const dirty = Boolean(git(repoRoot, 'status', '--porcelain', '--untracked-files=all', '--', '.',
    ...acceptanceNotes.map((file) => ':(exclude)' + file)));
  return { repoRoot, worktrees, protectedPaths, codeSha, codeFingerprint, dirty };
}

async function localConfig(repoRoot) {
  const normalize = (values) => process.platform === 'win32'
    ? Object.fromEntries(Object.entries(values).map(([key, value]) => [key.toUpperCase(), value]))
    : { ...values };
  const env = normalize(process.env);
  if (env.DOTENV_KEY || env.DOTENV_CONFIG_DOTENV_KEY) return { env, configIssue: 'DOTENV_VAULT_UNSUPPORTED' };
  const source = env.DOTENV_CONFIG_PATH || path.join(repoRoot, '.env');
  try {
    const encoding = env.DOTENV_CONFIG_ENCODING || 'utf8';
    if (!Buffer.isEncoding(encoding)) return { env, configIssue: 'INVALID_DOTENV_ENCODING' };
    const parsed = normalize(parseDotenv(await fs.readFile(source, encoding)));
    const override = Boolean(env.DOTENV_CONFIG_OVERRIDE);
    return { env: override ? { ...env, ...parsed } : { ...parsed, ...env } };
  } catch (error) {
    return { env, configIssue: error.code === 'ENOENT' && !env.DOTENV_CONFIG_PATH ? undefined : 'DOTENV_UNREADABLE' };
  }
}

function childEnvironment(env, outputDir, limits, phase) {
  const budget = Object.fromEntries(Object.entries(budgetSettings).map(([key, setting]) => [setting,
    phase !== 'collection' && ['maxSearchCalls', 'maxPageRequests', 'maxModelRequests'].includes(key) ? '0' : String(limits[key])]));
  return { ...env, ...budget, ...Object.fromEntries(Object.entries(dataSettings).map(([key, relative]) => [key, path.join(outputDir, relative)])) };
}

async function choosePort() {
  const reservation = createServer();
  await new Promise((resolve, reject) => reservation.once('error', reject).listen(0, '127.0.0.1', resolve));
  const { port } = reservation.address();
  await new Promise((resolve, reject) => reservation.close((error) => error ? reject(error) : resolve()));
  return port;
}

export async function startMarketServer({ repoRoot, outputDir, env, phase, port = null }) {
  requireAcceptance(!hasTestInjection(env), 'TEST_INJECTION');
  port ??= await choosePort();
  const baseUrl = 'http://127.0.0.1:' + port;
  let processExited = false;
  const request = (route, input, timeout = input ? postTimeout : 10000) => {
    requireAcceptance(!processExited, 'SERVER_EXITED');
    const data = input ? JSON.stringify(input) : null;
    return new Promise((resolve, reject) => {
      const req = httpRequest({
        hostname: '127.0.0.1', port, path: route, method: data ? 'POST' : 'GET',
        agent: false, signal: AbortSignal.timeout(timeout),
        ...(data ? { headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } } : {})
      }, async (response) => {
        try {
          response.setEncoding('utf8');
          let text = '';
          for await (const chunk of response) text += chunk;
          let body = null;
          try { body = JSON.parse(text); } catch { /* the caller validates the wrapper */ }
          resolve({ status: response.statusCode, body });
        } catch (error) {
          reject(error);
        }
      });
      req.once('error', reject);
      req.end(data);
    });
  };

  const logDir = await fs.mkdtemp(path.join(outputDir, 'server-' + phase + '-'));
  const stderr = await fs.open(path.join(logDir, 'server.log'), 'wx', 0o600);
  let stdout;
  let child;
  try {
    stdout = await fs.open(path.join(logDir, 'stdout.log'), 'wx', 0o600);
    child = spawn(process.execPath, [path.join(repoRoot, 'server.js')], {
      cwd: repoRoot, windowsHide: true, stdio: ['ignore', 'pipe', stderr.fd],
      env: { ...env, PORT: String(port), DOTENV_CONFIG_PATH: devNull, DOTENV_CONFIG_QUIET: 'true',
        DOTENV_CONFIG_DEBUG: 'false', DOTENV_CONFIG_OVERRIDE: 'false', DOTENV_CONFIG_DOTENV_KEY: '', DOTENV_KEY: '' }
    });
  } catch (error) {
    await stdout?.close();
    await stderr.close();
    throw error;
  }
  let exited = false;
  const exit = new Promise((resolve) => child.once('close', () => { exited = true; processExited = true; resolve(); }));
  child.once('exit', () => { processExited = true; });
  child.on('error', () => { /* close confirms the process and its streams have ended */ });
  const logStream = child.stdout;
  let output = '';
  let listening = false;
  logStream.on('data', (chunk) => {
    if (!listening) {
      output = (output + chunk.toString()).slice(-8192);
      listening = output.includes('Recon AI running at http://localhost:' + port + '\n')
        || output.includes('Recon AI running at http://localhost:' + port + '\r\n');
    }
  });
  const logFinished = new Promise((resolve) => {
    const stream = stdout.createWriteStream();
    stream.on('close', resolve);
    stream.on('error', () => { logStream.resume(); });
    logStream.on('close', () => stream.end());
    logStream.pipe(stream);
  });
  await stderr.close().catch(() => {});

  async function stop() {
    if (!exited) {
      child.kill();
      await Promise.race([exit, delay(6000, null, { ref: false })]);
    }
    if (!exited) {
      child.kill('SIGKILL');
      await Promise.race([exit, delay(4000, null, { ref: false })]);
    }
    requireAcceptance(exited, 'CHILD_EXIT_UNCONFIRMED');
    await logFinished;
  }
  try {
    const startupDeadline = Date.now() + 15000;
    while (!listening && !exited && Date.now() < startupDeadline) await delay(40);
    requireAcceptance(listening && !exited, 'SERVER_START_FAILED');
    const health = await request('/api/health', null, 5000);
    requireAcceptance(!exited && health.status === 200 && health.body?.ok === true, 'SERVER_START_FAILED');
    return { baseUrl, port, request, stop, pid: child.pid };
  } catch {
    await stop();
    throw new AcceptanceError('SERVER_START_FAILED');
  }
}

async function directories(filename) {
  const stat = await statMaybe(filename);
  if (!stat) return [];
  requireAcceptance(stat.isDirectory() && !stat.isSymbolicLink(), 'UNSAFE_DATA_PATH');
  return fs.readdir(filename, { withFileTypes: true });
}

async function snapshotReports(outputDir) {
  const root = path.join(outputDir, 'reports');
  const namespaces = await directories(root);
  requireAcceptance(namespaces.every((entry) => entry.name === 'live' && entry.isDirectory()), 'UNEXPECTED_REPORT_NAMESPACE');
  const entries = {};
  for (const group of await directories(path.join(root, 'live'))) {
    requireAcceptance(group.isDirectory() && hashPattern.test(group.name), 'UNSAFE_DATA_PATH');
    for (const entry of await directories(path.join(root, 'live', group.name))) {
      requireAcceptance(entry.isFile(), 'UNSAFE_DATA_PATH');
      if (/^[a-f0-9-]{36}\.json\.[a-f0-9-]{36}\.tmp$/u.test(entry.name)) continue;
      requireAcceptance(entry.name.endsWith('.json') && reportIdPattern.test(entry.name.slice(0, -5)), 'UNEXPECTED_REPORT_FILE');
      const key = 'reports/live/' + group.name + '/' + entry.name;
      const filename = path.join(outputDir, key);
      const bytes = await fs.readFile(filename);
      entries[key] = { hash: sha256(bytes), report: JSON.parse(bytes) };
    }
  }
  return entries;
}

const fileHashes = (entries) => Object.fromEntries(Object.entries(entries).map(([key, entry]) => [key, entry.hash]));
const addedFiles = (before, after) => Object.fromEntries(Object.entries(after).filter(([key]) => !Object.hasOwn(before, key)));
const historyIntact = (before, after) => Object.entries(before).every(([key, hash]) => after[key] === hash);

function confirmedReports(receipt, files) {
  return receipt.scenarios.filter((row) => row.report).map((row) => {
    const report = files[reportFile(row.report)]?.report;
    requireAcceptance(report && equal(summarizeReport(report), row.report), 'HISTORY_CHANGED');
    return report;
  });
}

async function runWithChild(context, phase, work) {
  const { outputDir, env, plan, startServer, receipt } = context;
  for (const relative of Object.values(dataSettings)) {
    requireAcceptance(!(await statMaybe(path.join(outputDir, relative)))?.isSymbolicLink(), 'UNSAFE_DATA_PATH');
  }
  const child = await startServer({ repoRoot: plan.repoRoot, outputDir, env: childEnvironment(env, outputDir, plan.limits, phase),
    port: receipt.port, phase });
  receipt.port = child.port;
  try {
    return await work(child);
  } finally {
    try { await child.stop(); } catch { throw new AcceptanceError('CHILD_EXIT_UNCONFIRMED'); }
  }
}

async function collect(context) {
  const { receipt, save, outputDir, plan, progress } = context;
  requireAcceptance(!Object.keys(await snapshotReports(outputDir)).length, 'COLLECTION_NOT_EMPTY');
  let confirmedHashes = {};
  const previous = {};
  let lost = null;
  const finishRow = (row, status, report, requestUsage, confirmation) => {
    Object.assign(row, { state: status, endedAt: now(), report: report ? summarizeReport(report) : null, requestUsage, confirmation });
  };

  try {
    await runWithChild(context, 'collection', async (child) => {
      for (const row of receipt.scenarios) {
        const preceding = row.input.refresh ? previous.VN : null;
        const validate = (report) => validateScenarioReport({ scenario: row, report, plan, previousReport: preceding });
        const before = confirmedHashes;
        Object.assign(row, { state: 'reserved', reservedAt: now() });
        await save();
        progress(row.id);
        let response;
        try {
          response = await child.request(api, row.input, postTimeout);
        } catch {
          lost = { row, before, validate };
          receipt.stopReason = getMarketStopReason({ transportError: true });
          finishRow(row, 'unconfirmed', null, null, null);
          await save();
          // A disconnected server request may still publish while it handles cancellation.
          for (let tick = 0; tick < 5; tick += 1) {
            if (Object.keys(addedFiles(before, await snapshotReports(outputDir))).length) break;
            await delay(1000);
          }
          break;
        }
        row.httpStatus = Number.isInteger(response.status) && response.status >= 100 && response.status <= 599 ? response.status : null;
        try {
          const { report, requestUsage } = validateMarketAttempt({ scenario: row, response, plan, previousReport: preceding });
          const files = await snapshotReports(outputDir);
          const after = fileHashes(files);
          requireAcceptance(historyIntact(before, after), 'HISTORY_CHANGED');
          requireAcceptance(equal(Object.keys(addedFiles(before, files)), [reportFile(report)])
            && equal(files[reportFile(report)]?.report, report), 'REPORT_DISK_MISMATCH');
          confirmedHashes = after;
          finishRow(row, 'confirmed', report, requestUsage, 'http_and_disk');
          previous[row.input.country] = report;
          receipt.stopReason = getMarketStopReason({ report });
        } catch (error) {
          receipt.stopReason = codeOf(error, 'COLLECTION_INVARIANT_FAILED');
          receipt.invariantFailed = !(receipt.stopReason.startsWith('MARKET_HTTP_') || receipt.stopReason === 'MARKET_REPORT_STORAGE_ERROR');
          finishRow(row, 'failed', null, null, null);
        }
        context.updateModelVerification();
        await save();
        if (receipt.stopReason) break;
      }
    });
  } catch (error) {
    if (['CHILD_EXIT_UNCONFIRMED', 'RECEIPT_WRITE_FAILED'].includes(error.code)) throw error;
    receipt.stopReason ||= codeOf(error, 'COLLECTION_INVARIANT_FAILED');
    receipt.invariantFailed ||= receipt.stopReason !== 'SERVER_START_FAILED';
  }
  const files = await snapshotReports(outputDir);
  const stoppedHashes = fileHashes(files);
  if (lost) {
    try {
      requireAcceptance(historyIntact(lost.before, stoppedHashes), 'HISTORY_CHANGED');
      const found = Object.entries(addedFiles(lost.before, files));
      if (found.length) {
        requireAcceptance(found.length === 1, 'UNCONFIRMED_REPORT_AMBIGUOUS');
        const [key, { report }] = found[0];
        requireAcceptance(key === reportFile(lost.validate(report))
          && Date.parse(report.generatedAt) >= Date.parse(lost.row.reservedAt), 'UNCONFIRMED_REPORT_MISMATCH');
        finishRow(lost.row, 'unconfirmed', report, null, 'disk');
        confirmedHashes = stoppedHashes;
      }
    } catch (error) {
      lost.row.diskCheck = codeOf(error, 'UNCONFIRMED_REPORT_MISMATCH');
      receipt.invariantFailed = true;
    }
  }
  receipt.collectionFiles = confirmedHashes;
  receipt.collectionObservedFiles = stoppedHashes;
  if (!equal(stoppedHashes, confirmedHashes)) {
    receipt.stopReason ||= 'HISTORY_CHANGED';
    receipt.invariantFailed = true;
  }
  context.updateModelVerification();
  await save();
}

function cacheFailure(response, report) {
  if (response.status !== 200 || response.body?.ok !== true) return 'CACHE_WRAPPER';
  if (response.body.fromCache !== true) return 'CACHE_MISS';
  if (response.body.report?.id !== report.id) return 'CACHE_WRONG_REPORT';
  if (!equal(readUsage(response.body.requestUsage), zeroUsage)) return 'CACHE_NONZERO_USAGE';
  return equal(response.body.report, report) ? null : 'CACHE_CHANGED_REPORT';
}

function latestByCountry(reports) {
  const latest = new Map();
  for (const report of reports) {
    const key = report.input.country.code;
    if (!latest.has(key) || latest.get(key).version < report.version) latest.set(key, report);
  }
  return [...latest.values()];
}

async function verify(context, reports, browser) {
  const { outputDir, receipt, save, env } = context;
  const result = { status: 'running', get: [], cache: [], failures: [], addedFiles: {} };
  receipt.readback = result;
  const getAll = async (child, phase) => {
    for (const report of reports) {
      let passed = false;
      try {
        const { status, body } = await child.request(api + '/' + report.id);
        passed = status === 200 && body?.ok === true && equal(body.report, report);
      } catch { /* record the exact read failure without leaking request internals */ }
      result.get.push({ phase, reportId: report.id, status: passed ? 'verified' : 'GET_FAILED' });
      if (!passed) result.failures.push('GET_FAILED');
    }
  };
  const captureHistory = async () => {
    const after = fileHashes(await snapshotReports(outputDir));
    result.addedFiles = addedFiles(receipt.collectionFiles, after);
    if (!historyIntact(receipt.collectionFiles, after) || Object.keys(result.addedFiles).length) result.failures.push('HISTORY_CHANGED');
  };
  await captureHistory();
  if (!result.failures.length) {
    await runWithChild(context, 'readback', async (child) => {
      await getAll(child, 'readback');
      for (const report of latestByCountry(reports)) {
        const { product, country, horizon } = report.input;
        try {
          const response = await child.request(api, { product, country: country.raw, horizon, refresh: false });
          const failure = cacheFailure(response, report);
          result.cache.push({ reportId: report.id, actualReportId: reportIdPattern.test(response.body?.report?.id)
            ? response.body.report.id : null, requestUsage: readUsage(response.body?.requestUsage), status: failure ?? 'verified' });
          if (failure) result.failures.push(failure);
        } catch {
          result.cache.push({ reportId: report.id, requestUsage: null, status: 'CACHE_UNCONFIRMED' });
          result.failures.push('CACHE_UNCONFIRMED');
        }
      }
    });
    await captureHistory();
    await save();
    await runWithChild(context, 'restart', async (child) => {
      await getAll(child, 'restart');
      if (browser && !result.failures.length) {
        const runBrowser = context.runBrowser ?? (await import('./lib/market-live-browser.mjs')).verifyMarketBrowser;
        receipt.browser = await runBrowser({ baseUrl: child.baseUrl, reports, outputDir, env });
      }
    });
    await captureHistory();
  }
  result.failures = [...new Set(result.failures)];
  result.status = result.failures.length ? 'invariant_failed' : 'verified';
  receipt.invariantFailed ||= result.failures.length > 0 || receipt.browser.status === 'failed';
}

async function writeSourceIndex(context, reports) {
  const filename = path.join(context.outputDir, 'source-audit.json');
  const latest = latestByCountry(reports);
  const reportIds = latest.map(({ id }) => id);
  const existingIndex = await statMaybe(filename);
  if (!existingIndex) {
    const audited = latest.map((report) => {
      const evidence = new Map(report.evidenceRecords.map((row) => [row.id, row]));
      const facts = new Map(report.facts.map((row) => [row.id, row]));
      const citation = ({ evidenceId, quote }) => {
        const record = evidence.get(evidenceId);
        return { evidenceId, quote, quoteLocated: record?.excerpt?.includes(quote) ?? false,
          sourceUrl: record?.sourceUrl ?? null, retrievedAt: record?.retrievedAt ?? null, publishedAt: record?.publishedAt ?? null,
          documentIds: report.sourceDocuments.filter(({ evidenceIds }) => evidenceIds.includes(evidenceId)).map(({ id }) => id) };
      };
      const statement = ({ id, text, factIds }) => ({ id: id ?? null, text, factIds,
        citations: factIds.flatMap((key) => (facts.get(key)?.citations ?? []).map(citation)), review: 'pending' });
      return {
        reportId: report.id, country: report.input.country, product: report.input.product, resultStatus: report.resultStatus,
        summary: statement(report.summary), analysis: report.analysis.map(statement),
        facts: report.facts.map(({ id, value, numeric, applicability, citations }) =>
          ({ id, value, numeric, applicability, citations: citations.map(citation), review: 'pending' })),
        sourceGroups: report.coverage.independentSourceGroups, documents: report.sourceDocuments,
        numericCoverage: report.facts.some(({ numeric }) => numeric) ? 'pending' : 'no_numeric_facts',
        independentSourceReview: 'pending', materialGaps: report.coverage.materialGaps
      };
    });
    await writeJson(filename, { schemaVersion: 1, acceptanceRunId: context.receipt.acceptanceRunId,
      reports: audited, userConfirmation: 'pending', externalDocumentReviews: [] });
  }
  requireAcceptance((await statMaybe(filename))?.isFile(), 'UNSAFE_DATA_PATH');
  const audit = context.receipt.sourceAudit;
  if (!existingIndex || audit?.index !== 'source-audit.json' || !equal(audit.reportIds, reportIds)) {
    context.receipt.sourceAudit = { status: 'pending', index: 'source-audit.json', reportIds };
  }
}

function summarizeEngineering({ readback, browser, invariantFailed }, browserRequested, offline) {
  let status = 'not_run';
  if (invariantFailed) status = 'invariant_failed';
  else if (readback.status === 'verified') status = browserRequested && browser.status !== 'verified' ? 'incomplete' : 'verified';
  return { status, scope: offline ? 'offline' : 'acceptance', readback: readback.status, browser: browser.status };
}

function summarizeRemoteModel(receipt, env, injectedTransport) {
  const reason = receipt.stopReason?.startsWith('MODEL_') ? receipt.stopReason : null;
  const attempts = receipt.scenarios.filter(({ report }) => report?.budgetUsage.modelRequests > 0);
  if (!attempts.length && !reason) return { status: 'not_run' };
  const host = new URL(env.OPENAI_BASE_URL || env.OPENAI_API_BASE || 'https://api.openai.com').hostname.replace(/\.$/u, '');
  const loopback = ['localhost', '[::1]', '[::]', '0.0.0.0', '[::ffff:0:0]'].includes(host) || host.endsWith('.localhost')
    || /^(?:127(?:\.\d{1,3}){3}$|\[::ffff:7f[\da-f]{2}:)/u.test(host);
  const transport = loopback ? 'loopback' : injectedTransport ? 'test' : 'real_provider';
  const succeeded = attempts.some(({ report }) => report.evidence.modelSucceeded);
  const failed = reason !== null || attempts.some(({ report }) => !report.evidence.modelSucceeded);
  const outcome = succeeded ? (failed ? 'partial' : 'succeeded') : 'failed';
  const verified = attempts.some(({ report, confirmation }) => confirmation === 'http_and_disk' && report.evidence.modelSucceeded);
  let status = 'not_verified';
  if (transport === 'real_provider') {
    if (verified) status = failed ? 'partial' : 'verified';
    else if (failed) status = 'failed';
  }
  return { status, transport, outcome, ...(reason ? { reason } : {}) };
}

export async function runMarketAcceptance({ mode = 'prepare', outputDir, runId, browser = false }, deps = {}) {
  requireAcceptance(cliModes.includes(mode)
    && (mode === 'prepare' ? !runId && !browser : typeof runId === 'string' && reportIdPattern.test(runId)), 'INVALID_MODE_OPTIONS');
  const identity = deps.identity ?? await localIdentity();
  const { env, configIssue } = deps.env ? { env: deps.env } : await localConfig(identity.repoRoot);
  const injectedTransport = Boolean(deps.startServer || deps.env);
  const offlineEngineering = injectedTransport || Boolean(deps.runBrowser);
  outputDir = await safeOutput(outputDir, identity, env, mode);
  const lock = path.join(outputDir, '.acceptance.lock');
  let owner;
  try { owner = await fs.open(lock, 'wx', 0o600); } catch (error) {
    if (error.code === 'EEXIST') throw new AcceptanceError('OUTPUT_LOCKED');
    throw error;
  }
  let retainLock = false;
  try {
    await owner.writeFile(String(process.pid) + '\n');
    await owner.close();
    const planFile = path.join(outputDir, planName);
    const receiptFile = path.join(outputDir, receiptName);
    const planStat = await statMaybe(planFile);
    const receiptStat = await statMaybe(receiptFile);
    const currentPlan = (acceptanceRunId) => createMarketAcceptancePlan({ ...identity, outputDir, env, acceptanceRunId,
      configIssue: hasTestInjection(process.env, process.execArgv) ? 'TEST_INJECTION' : configIssue });
    if (!planStat && !receiptStat && mode === 'prepare') {
      requireAcceptance((await fs.readdir(outputDir)).every((entry) => entry === path.basename(lock)), 'OUTPUT_NOT_EMPTY');
      const plan = currentPlan(randomUUID());
      const receipt = {
        schemaVersion: 1, acceptanceRunId: plan.acceptanceRunId, plan, preparedAt: now(),
        status: plan.issues.length ? 'blocked_config' : 'prepared', stopReason: plan.issues[0] ?? null,
        liveStartedAt: null, executionCodeSha: null, port: null, invariantFailed: false,
        scenarios: scenarios.map(reserveRecord), collectionFiles: {},
        readback: { status: 'not_run' }, browser: { status: 'not_run' },
        sourceAudit: { status: 'not_run' }, humanConfirmation: 'pending', demoQualification: 'pending',
        remoteModelVerification: { status: 'not_run' }
      };
      receipt.engineeringVerification = summarizeEngineering(receipt, false, offlineEngineering);
      await writeJson(planFile, plan);
      await writeJson(receiptFile, receipt);
      return receipt;
    }

    requireAcceptance(planStat?.isFile() && receiptStat?.isFile(), 'PLAN_OR_RECEIPT_MISSING');
    const plan = await readJson(planFile);
    const receipt = await readJson(receiptFile);
    requireAcceptance(plan.outputDir === outputDir && plan.repoRoot === identity.repoRoot, 'PLAN_PATH_MISMATCH');
    requireAcceptance(mode === 'prepare' || plan.acceptanceRunId === runId, 'PLAN_ID_MISMATCH');
    requireAcceptance(receipt.schemaVersion === 1 && receipt.acceptanceRunId === plan.acceptanceRunId
      && equal(receipt.plan, plan) && equal(receipt.scenarios?.map(({ id, input }) => ({ id, input })), scenarios), 'RECEIPT_INVALID');
    const actual = currentPlan(plan.acceptanceRunId);
    const { codeSha, nodeVersion } = actual;
    const plannedBinding = { ...plan, codeSha, nodeVersion };
    requireAcceptance(equal(actual, plannedBinding), 'PLAN_CHANGED');
    receipt.engineeringVerification ??= summarizeEngineering(receipt, false, offlineEngineering);
    receipt.remoteModelVerification ??= { status: receipt.liveStartedAt === null ? 'not_run' : 'not_verified' };
    if (mode === 'prepare' || receipt.status === 'blocked_config') return receipt;
    if (mode === 'live') {
      requireAcceptance(receipt.liveStartedAt === null && receipt.scenarios.every((row) => row.state === 'not_run' && row.reservedAt === null),
        'LIVE_ALREADY_STARTED');
      requireAcceptance(equal(await fs.readdir(outputDir).then((items) => items.sort()), [path.basename(lock), planName, receiptName].sort()),
        'OUTPUT_NOT_EMPTY');
    } else {
      requireAcceptance(receipt.liveStartedAt !== null, 'LIVE_NOT_STARTED');
    }

    const save = async () => {
      try { await (deps.writeJson ?? writeJson)(receiptFile, receipt); } catch { throw new AcceptanceError('RECEIPT_WRITE_FAILED'); }
    };
    const context = { outputDir, env, plan, receipt, save, startServer: deps.startServer ?? startMarketServer,
      updateModelVerification() { receipt.remoteModelVerification = summarizeRemoteModel(receipt, env, injectedTransport); },
      runBrowser: deps.runBrowser, progress: deps.onProgress ?? (() => {}) };
    if (mode === 'live' || browser) {
      receipt.browser = { status: 'not_run', reason: browser ? 'NO_CONFIRMED_REPORTS' : 'BROWSER_NOT_REQUESTED' };
    }
    try {
      if (mode === 'live') {
        receipt.executionCodeSha = codeSha;
        receipt.executionNodeVersion = nodeVersion;
        receipt.liveStartedAt = now();
        receipt.status = 'collecting';
        await save();
        await collect(context);
      }
      const reports = confirmedReports(receipt, await snapshotReports(outputDir));
      if (reports.length) {
        await writeSourceIndex(context, reports);
        await verify(context, reports, browser);
      } else {
        receipt.stopReason ||= 'NO_CONFIRMED_REPORTS';
      }
    } catch (error) {
      if (error.code === 'RECEIPT_WRITE_FAILED') throw error;
      if (error.code === 'CHILD_EXIT_UNCONFIRMED') retainLock = true;
      receipt.stopReason = codeOf(error, 'ACCEPTANCE_INVARIANT_FAILED');
      receipt.invariantFailed = true;
      if (receipt.readback.status === 'running') receipt.readback.status = 'interrupted';
    }
    const reserved = receipt.scenarios.filter(({ reservedAt }) => reservedAt);
    const confirmedUsage = reserved.reduce((totals, { requestUsage }) => {
      if (!requestUsage) return totals;
      for (const key of Object.keys(zeroUsage)) totals[key] += requestUsage[key];
      return totals;
    }, { ...zeroUsage });
    receipt.usage = { reservedPosts: reserved.length, confirmedHttpUsage: confirmedUsage,
      actualUsage: reserved.every(({ requestUsage }) => requestUsage) ? confirmedUsage : null, cost: null };
    receipt.status = receipt.invariantFailed ? 'invariant_failed'
      : receipt.stopReason || (browser && receipt.browser.status !== 'verified') ? 'stopped' : 'verified';
    receipt.engineeringVerification = summarizeEngineering(receipt, browser, offlineEngineering);
    if (mode === 'live' && receipt.remoteModelVerification.status === 'not_run') context.updateModelVerification();
    await save();
    return receipt;
  } finally {
    await owner.close().catch(() => {});
    if (!retainLock) await fs.unlink(lock);
  }
}

const help = 'Usage: npm run acceptance:market-live -- [--prepare | --live | --verify-only] --output <absolute-directory> [--run-id <id>] [--browser]';
async function main() {
  try {
    const options = {};
    for (let index = 2; index < process.argv.length; index += 1) {
      const flag = process.argv[index];
      requireAcceptance(flag.startsWith('--'), 'INVALID_MODE_OPTIONS');
      const key = flag.slice(2);
      requireAcceptance(!Object.hasOwn(options, key), 'INVALID_MODE_OPTIONS');
      if (['output', 'run-id'].includes(key)) {
        const value = process.argv[++index];
        requireAcceptance(value && !value.startsWith('--'), 'INVALID_MODE_OPTIONS');
        options[key] = value;
      } else {
        requireAcceptance([...cliModes, 'browser', 'help'].includes(key), 'INVALID_MODE_OPTIONS');
        options[key] = true;
      }
    }
    if (options.help) { console.log(help); return; }
    const modes = cliModes.filter((value) => options[value]);
    requireAcceptance(modes.length <= 1 && options.output, 'INVALID_MODE_OPTIONS');
    const receipt = await runMarketAcceptance({
      mode: modes[0], outputDir: options.output, runId: options['run-id'], browser: options.browser
    }, { onProgress: (scenario) => console.error('Reserved and sending ' + scenario) });
    const { status, acceptanceRunId, plan, stopReason, readback, browser, engineeringVerification,
      remoteModelVerification, sourceAudit, demoQualification, humanConfirmation } = receipt;
    console.log(JSON.stringify({ status, acceptanceRunId, outputDir: plan.outputDir, codeSha: plan.codeSha,
      limits: plan.limits, totals: plan.totals, stopReason, issues: plan.issues,
      reservedPosts: receipt.scenarios.filter(({ reservedAt }) => reservedAt).length,
      readback: readback.status, readbackFailures: readback.failures, browser: browser.status, browserReason: browser.reason,
      engineeringVerification, remoteModelVerification, sourceAudit: { status: sourceAudit.status }, demoQualification, humanConfirmation }, null, 2));
    process.exitCode = { prepared: 0, verified: 0, blocked_config: 2, stopped: 2, invariant_failed: 1 }[status] ?? 1;
  } catch (error) {
    console.error(codeOf(error, 'ACCEPTANCE_FAILED') + '\n' + help);
    process.exitCode = 1;
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) await main();
