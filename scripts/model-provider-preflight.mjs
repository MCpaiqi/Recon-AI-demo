import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual as equal } from 'node:util';
import { sha256 } from './lib/market-live-contract.mjs';
import {
  archivedMarketAcceptanceRoot, canonicalPath, compareHistoricalModelConfig, containsPath, isDotenvOption,
  isLoopbackModel, loadModelPreflightConfig, modelLabelPattern, samePath, statMaybe
} from './lib/model-preflight-config.mjs';
import { modelProbePayload, modelProbeResultReasons, modelProbeSpec, probeModelProtocol } from './lib/model-preflight-protocol.mjs';

const repoDirectory = fileURLToPath(new URL('../', import.meta.url));
const acceptanceDoc = 'docs/recon-m3-3-r2-acceptance.md';
const planName = 'preflight-plan.json';
const receiptName = 'preflight-receipt.json';
const authorizationName = 'preflight-authorization.json';
const attemptFile = (index) => `preflight-attempt-${index}.json`;
const resultFile = (index) => `preflight-result-${index}.json`;
const requestsFor = (config) => Object.fromEntries(modelProbeSpec.protocols
  .map((protocol) => [protocol, { method: 'POST', body: modelProbePayload(protocol, config) }]));
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
const hash = /^[a-f0-9]{64}$/u;
const sha = /^[a-f0-9]{40}$/u;
const now = () => new Date().toISOString();
const isoDate = (value) => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;

export class ModelPreflightError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function requirePreflight(condition, code) {
  if (!condition) throw new ModelPreflightError(code);
}

async function statDirectory(filename) {
  try { return await fs.lstat(filename, { bigint: true }); } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

const directoryIdentity = ({ dev, ino, birthtimeNs }) => ({ device: String(dev), inode: String(ino), birthtimeNs: String(birthtimeNs) });

function git(repoRoot, ...args) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/iu.test(key)));
  return execFileSync('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', ...args], {
    cwd: repoRoot, env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
  }).trimEnd();
}

async function localIdentity(verifyOnly) {
  const repoRoot = await fs.realpath(repoDirectory);
  const worktrees = git(repoRoot, 'worktree', 'list', '--porcelain', '-z').split('\0')
    .filter((entry) => entry.startsWith('worktree ')).map((entry) => entry.slice(9));
  const protectedPaths = [repoRoot, ...worktrees, git(repoRoot, 'rev-parse', '--absolute-git-dir'),
    git(repoRoot, 'rev-parse', '--path-format=absolute', '--git-common-dir')];
  if (verifyOnly) return { repoRoot, worktrees, protectedPaths };
  const codeSha = git(repoRoot, 'rev-parse', 'HEAD');
  const tracked = git(repoRoot, 'ls-tree', '-r', '-z', codeSha).split('\0')
    .filter((entry) => entry.slice(entry.indexOf('\t') + 1) !== acceptanceDoc);
  const runtime = ['scripts/model-provider-preflight.mjs', 'scripts/lib/model-preflight-config.mjs',
    'scripts/lib/model-preflight-protocol.mjs', 'scripts/lib/market-live-contract.mjs',
    'src/providers/openai-json-provider.js', 'src/providers/operation-context.js', 'src/providers/capability-state.js'];
  const runtimeHashes = await Promise.all(runtime.map(async (file) => sha256(await fs.readFile(path.join(repoRoot, file)))));
  const codeFingerprint = sha256(JSON.stringify([tracked, runtimeHashes]));
  const dirty = Boolean(git(repoRoot, 'status', '--porcelain', '--untracked-files=all', '--', '.', `:(exclude)${acceptanceDoc}`));
  return { repoRoot, worktrees, protectedPaths, codeSha, codeFingerprint, dirty };
}

async function openRunDirectory({ outputDir, mode, protectedPaths }) {
  requirePreflight(typeof outputDir === 'string' && path.isAbsolute(outputDir), 'ABSOLUTE_OUTPUT_REQUIRED');
  const requested = path.resolve(outputDir);
  const canonical = await canonicalPath(requested);
  requirePreflight(samePath(requested, canonical), 'OUTPUT_NOT_CANONICAL');
  for (const entry of new Set(protectedPaths.filter(Boolean))) {
    const protectedPath = await canonicalPath(entry);
    requirePreflight(!containsPath(protectedPath, canonical) && !containsPath(canonical, protectedPath), 'OUTPUT_OVERLAP');
  }
  if (mode === 'prepare') await fs.mkdir(canonical, { recursive: true, mode: 0o700 });
  const initial = await statDirectory(canonical);
  requirePreflight(initial?.isDirectory() && initial.ino > 0n, 'OUTPUT_MISSING_OR_MOVED');
  const identity = directoryIdentity(initial);
  const check = async () => {
    const current = await statDirectory(canonical);
    requirePreflight(current?.isDirectory() && equal(directoryIdentity(current), identity)
      && samePath(await fs.realpath(canonical), canonical), 'OUTPUT_MISSING_OR_MOVED');
  };
  await check();
  return { outputDir: canonical, identity, check, file: (name) => path.join(canonical, name) };
}

async function syncDirectory(directory) {
  if (process.platform === 'win32') return;
  const handle = await fs.open(directory, 'r');
  try { await handle.sync(); } finally { await handle.close(); }
}

const encode = (value) => JSON.stringify(value, null, 2) + '\n';

async function writeExclusive(directory, name, value, conflict) {
  await directory.check();
  let handle;
  try { handle = await fs.open(directory.file(name), 'wx', 0o600); } catch (error) {
    if (error.code === 'EEXIST') throw new ModelPreflightError(conflict);
    throw error;
  }
  try {
    await handle.writeFile(encode(value));
    await handle.sync();
  } finally { await handle.close(); }
  await syncDirectory(directory.outputDir);
  await directory.check();
}

async function readRecord(directory, name) {
  await directory.check();
  const filename = directory.file(name);
  const stat = await statMaybe(filename);
  requirePreflight(stat?.isFile() && stat.nlink === 1 && stat.size <= 128 * 1024, 'MISSING_OR_UNSAFE_RECORD');
  const bytes = await fs.readFile(filename);
  try { return { value: JSON.parse(bytes.toString('utf8')), digest: sha256(bytes) }; } catch {
    throw new ModelPreflightError('INVALID_RECORD');
  }
}

function planFor({ identity, directory, settings, history, transport, runId, preparedAt }) {
  const issues = [...settings.issues];
  if (history.status === 'current_config') {
    if (transport === 'real_provider' && settings.summary.modelEndpointFingerprint !== null
      && (new URL(settings.config.baseUrl).protocol !== 'https:' || settings.env.NODE_TLS_REJECT_UNAUTHORIZED === '0'
        || process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0')) {
      issues.push('SECURE_MODEL_TRANSPORT_REQUIRED');
    }
  } else if (history.status !== 'matched' && (transport === 'real_provider' || history.status !== 'unavailable')) {
    issues.push('HISTORICAL_MODEL_CONFIG_NOT_MATCHED');
  }
  if (identity.dirty) issues.push('WORKTREE_CHANGED');
  return {
    schemaVersion: 1, runId, outputDir: directory.outputDir, repoRoot: identity.repoRoot,
    directoryIdentity: directory.identity, preparedAt, codeSha: identity.codeSha,
    codeFingerprint: identity.codeFingerprint, nodeVersion: process.version,
    config: settings.summary, historicalConfig: history, transport, issues,
    probe: modelProbeSpec, requests: requestsFor(settings.summary),
    authorization: 'unapproved', fallback: { httpStatus: 410, requiresExplicitGrant: true }
  };
}

function initialReceipt(plan, planSha256) {
  return {
    schemaVersion: 1, runId: plan.runId, planSha256, outputDir: plan.outputDir, preparedAt: plan.preparedAt,
    status: plan.issues.length ? 'blocked_config' : 'prepared', stopReason: plan.issues[0] ?? null,
    configurationStatus: plan.config.status, authorization: null, liveStartedAt: null,
    executionCodeSha: null, completedAt: null, attempts: [],
    remoteModelVerification: { status: 'not_run', transport: null }
  };
}

function assertPlan(plan, directory, identity, runId) {
  requirePreflight(plan?.schemaVersion === 1 && uuid.test(plan.runId ?? '') && isoDate(plan.preparedAt)
    && sha.test(plan.codeSha ?? '') && hash.test(plan.codeFingerprint ?? '') && /^v\d+\.\d+\.\d+$/u.test(plan.nodeVersion ?? '')
    && ['real_provider', 'loopback', 'fixture'].includes(plan.transport) && Array.isArray(plan.issues)
    && plan.issues.every((issue) => planIssues.has(issue)) && plan.authorization === 'unapproved'
    && equal(plan.probe, modelProbeSpec) && equal(plan.fallback, { httpStatus: 410, requiresExplicitGrant: true })
    && validPlanConfig(plan.config, plan.historicalConfig) && equal(plan.requests, requestsFor(plan.config)), 'PLAN_INVALID');
  requirePreflight(plan.outputDir === directory.outputDir && plan.repoRoot === identity.repoRoot, 'PLAN_PATH_MISMATCH');
  requirePreflight(equal(plan.directoryIdentity, directory.identity), 'PLAN_DIRECTORY_MISMATCH');
  requirePreflight(!runId || plan.runId === runId, 'PLAN_ID_MISMATCH');
}

const planIssues = new Set(['DOTENV_VAULT_UNSUPPORTED', 'INVALID_DOTENV_ENCODING', 'DOTENV_UNREADABLE', 'MISSING_OPENAI_API_KEY',
  'INVALID_MODEL_AUTH_HEADER', 'INVALID_MODEL_BASE_URL', 'INVALID_MODEL_LABEL', 'TEST_INJECTION',
  'HISTORICAL_MODEL_CONFIG_NOT_MATCHED', 'SECURE_MODEL_TRANSPORT_REQUIRED', 'WORKTREE_CHANGED']);

function validPlanConfig(config, history) {
  return ['not_configured', 'invalid_configuration', 'configured_untested'].includes(config?.status)
    && typeof config.modelConfigured === 'boolean'
    && [config.model, config.reasoningEffort].every((label) => label === null || modelLabelPattern.test(label))
    && (config.modelEndpointFingerprint === null || hash.test(config.modelEndpointFingerprint))
    && hash.test(config.sourceFingerprint ?? '')
    && (history?.status === 'current_config' ? history.planSha256 === null
      : ['matched', 'mismatch', 'invalid', 'unavailable', 'unrecognized'].includes(history?.status)
        && (history.planSha256 === null || hash.test(history.planSha256)));
}

function grantFor(plan, planSha256, allowChat, executionCodeSha, grantedAt = now()) {
  return { schemaVersion: 1, runId: plan.runId, planSha256, outputDir: plan.outputDir, grantedAt,
    method: 'operator_attestation', executionCodeSha, allowChat, maxPosts: allowChat ? 2 : 1 };
}

function reservationFor(receipt, index, reservedAt = now()) {
  return { schemaVersion: 1, runId: receipt.runId, planSha256: receipt.planSha256, index,
    protocol: modelProbeSpec.protocols[index - 1], reservedAt };
}

const authorizationHttp = new Set([401, 402, 403, 429]);
const incompatibleHttp = new Set([400, 422]);
const successHttpResults = new Set(['verified', 'incomplete_response', 'invalid_json', 'invalid_protocol', 'business_error', 'response_too_large']);

function validResultHttp(status, httpStatus) {
  const knownHttp = Number.isInteger(httpStatus) && httpStatus >= 100 && httpStatus <= 599;
  const successHttp = knownHttp && httpStatus >= 200 && httpStatus < 300;
  const redirectHttp = knownHttp && httpStatus >= 300 && httpStatus < 400;
  if (successHttpResults.has(status)) return successHttp;
  if (status === 'endpoint_gone') return httpStatus === 410;
  if (status === 'auth_or_quota_error') return authorizationHttp.has(httpStatus);
  if (status === 'request_incompatible') return incompatibleHttp.has(httpStatus);
  if (status === 'redirect_blocked') return redirectHttp;
  if (status === 'http_error') {
    return knownHttp && !successHttp && !redirectHttp && httpStatus !== 410
      && !authorizationHttp.has(httpStatus) && !incompatibleHttp.has(httpStatus);
  }
  if (status === 'unconfirmed' || status === 'timeout') return knownHttp || httpStatus === null;
  return httpStatus === null;
}

function canonicalResult(result) {
  const { status, httpStatus, reason, durationMs } = result ?? {};
  const reasonMatches = Object.hasOwn(modelProbeResultReasons, status) && modelProbeResultReasons[status].includes(reason);
  requirePreflight(reasonMatches && validResultHttp(status, httpStatus) && Number.isSafeInteger(durationMs)
    && durationMs >= 0, 'PROBE_RESULT_INVALID');
  return { status, httpStatus, reason, durationMs };
}

function isGone(attempt) {
  return attempt?.result?.status === 'endpoint_gone' && attempt.result.httpStatus === 410;
}

function outcome(receipt, plan, completedAt) {
  const { protocol, result } = receipt.attempts.at(-1);
  const successful = result.status === 'verified';
  const ambiguous = ['unconfirmed', 'timeout'].includes(result.status);
  return { status: successful ? 'complete' : ambiguous ? 'unconfirmed' : 'stopped',
    stopReason: isGone(receipt.attempts[0]) && isGone(receipt.attempts[1]) ? 'MODEL_ENDPOINT_GONE' : result.reason,
    completedAt,
    remoteModelVerification: {
      status: plan.transport !== 'real_provider' || ambiguous ? 'not_verified' : successful ? 'verified' : 'failed',
      transport: plan.transport, protocol
    }
  };
}

function expectedEntries(receipt) {
  return [planName, receiptName, ...(receipt.authorization ? [authorizationName] : []),
    ...receipt.attempts.flatMap(({ index, result }) => result ? [attemptFile(index), resultFile(index)] : [attemptFile(index)])].sort();
}

async function requireEntries(directory, receipt) {
  requirePreflight(equal((await fs.readdir(directory.outputDir)).sort(), expectedEntries(receipt)), 'OUTPUT_NOT_EMPTY');
}

async function verifyReceipt({ directory, plan, planSha256, receipt }) {
  let expected = initialReceipt(plan, planSha256);
  if (receipt?.authorization) {
    const { value: grant } = await readRecord(directory, authorizationName);
    requirePreflight(typeof grant?.allowChat === 'boolean' && sha.test(grant.executionCodeSha ?? '') && isoDate(grant.grantedAt)
      && grant.grantedAt >= plan.preparedAt && !plan.issues.length
      && equal(grant, grantFor(plan, planSha256, grant.allowChat, grant.executionCodeSha, grant.grantedAt)), 'AUTHORIZATION_INVALID');
    requirePreflight(Array.isArray(receipt.attempts) && receipt.attempts.length <= grant.maxPosts, 'RECEIPT_INVALID');
    expected = { ...expected, status: 'running', authorization: grant, executionCodeSha: grant.executionCodeSha,
      liveStartedAt: grant.grantedAt, remoteModelVerification: { status: 'not_verified', transport: plan.transport } };
    for (const attempt of receipt.attempts) {
      const index = expected.attempts.length + 1;
      const { value: reservation } = await readRecord(directory, attemptFile(index));
      const previous = expected.attempts.at(-1);
      requirePreflight(isoDate(reservation?.reservedAt) && reservation.reservedAt >= (previous?.completedAt ?? grant.grantedAt)
        && (!previous || (grant.allowChat && isGone(previous)))
        && equal(reservation, reservationFor(expected, index, reservation.reservedAt)), 'RESERVATION_INVALID');
      const result = attempt?.result === null ? null : canonicalResult(attempt?.result);
      requirePreflight(result === null ? attempt.completedAt === null : isoDate(attempt.completedAt)
        && attempt.completedAt >= reservation.reservedAt, 'RECEIPT_INVALID');
      const confirmed = { ...reservation, result, completedAt: attempt.completedAt };
      if (result) requirePreflight(equal((await readRecord(directory, resultFile(index))).value, confirmed), 'ATTEMPT_RESULT_CHANGED');
      expected.attempts.push(confirmed);
    }
    if (receipt.status !== 'running') {
      const last = expected.attempts.at(-1);
      requirePreflight(last?.result && isoDate(receipt.completedAt) && receipt.completedAt >= last.completedAt, 'RECEIPT_INVALID');
      Object.assign(expected, outcome(expected, plan, receipt.completedAt));
    }
  }
  requirePreflight(equal(receipt, expected), 'RECEIPT_INVALID');
  await requireEntries(directory, receipt);
  return receipt.status === 'running' ? { ...receipt, status: 'unconfirmed', stopReason: 'LIVE_INTERRUPTED' } : receipt;
}

async function runAuthorized({ directory, plan, planSha256, receipt, allowChat, executionCodeSha, config, transport }) {
  requirePreflight(!plan.issues.length, 'PLAN_BLOCKED');
  requirePreflight(equal(receipt, initialReceipt(plan, planSha256)), 'LIVE_ALREADY_STARTED');
  const entries = await fs.readdir(directory.outputDir);
  requirePreflight(!entries.includes(authorizationName) && !entries.some((entry) => /^preflight-attempt-/u.test(entry)), 'LIVE_ALREADY_STARTED');
  await requireEntries(directory, receipt);

  const grant = grantFor(plan, planSha256, allowChat, executionCodeSha);
  await writeExclusive(directory, authorizationName, grant, 'LIVE_ALREADY_STARTED');
  let saved = structuredClone(receipt);
  const save = async () => {
    const existing = await readRecord(directory, receiptName);
    requirePreflight(equal(existing.value, saved), 'RECEIPT_CHANGED');
    const temp = receiptName + '.' + randomUUID() + '.tmp';
    await writeExclusive(directory, temp, receipt, 'RECEIPT_WRITE_FAILED');
    await fs.rename(directory.file(temp), directory.file(receiptName));
    await syncDirectory(directory.outputDir);
    saved = structuredClone(receipt);
  };
  Object.assign(receipt, { status: 'running', authorization: grant, liveStartedAt: grant.grantedAt, executionCodeSha,
    remoteModelVerification: { status: 'not_verified', transport: plan.transport } });
  await save();

  const deadline = performance.now() + modelProbeSpec.totalTimeoutMs;
  const signal = AbortSignal.timeout(modelProbeSpec.totalTimeoutMs);
  for (const protocol of modelProbeSpec.protocols.slice(0, grant.maxPosts)) {
    const previous = receipt.attempts.at(-1);
    if (previous && (!isGone(previous) || performance.now() >= deadline)) break;
    if (previous) requirePreflight(equal((await readRecord(directory, resultFile(previous.index))).value, previous), 'ATTEMPT_RESULT_CHANGED');
    await requireEntries(directory, receipt);
    const reservation = reservationFor(receipt, receipt.attempts.length + 1);
    const reservationName = attemptFile(reservation.index);
    await writeExclusive(directory, reservationName, reservation, 'RESERVATION_EXISTS');
    const attempt = { ...reservation, result: null, completedAt: null };
    receipt.attempts.push(attempt);
    await save();
    requirePreflight((await readRecord(directory, planName)).digest === planSha256, 'PLAN_CHANGED');
    requirePreflight(equal((await readRecord(directory, authorizationName)).value, grant), 'AUTHORIZATION_INVALID');
    requirePreflight(equal((await readRecord(directory, reservationName)).value, reservation), 'RESERVATION_INVALID');
    await requireEntries(directory, receipt);

    const timeoutMs = Math.min(modelProbeSpec.requestTimeoutMs, Math.floor(deadline - performance.now()));
    const result = timeoutMs > 0 ? await probeModelProtocol({ protocol, config, transport, timeoutMs, signal })
      : { status: 'timeout', httpStatus: null, reason: 'model_request_timeout', durationMs: 0 };
    attempt.result = canonicalResult(result);
    attempt.completedAt = now();
    await writeExclusive(directory, resultFile(reservation.index), attempt, 'ATTEMPT_RESULT_EXISTS');
    await save();
  }
  Object.assign(receipt, outcome(receipt, plan, now()));
  await save();
  return receipt;
}

export async function runModelProviderPreflight({
  mode = 'prepare', outputDir, runId, authorizationDigest, expectedPlanDigest, allowChat = false,
  historicalPlanPath, currentConfigBaseline = false
} = {}, deps = {}) {
  requirePreflight(['prepare', 'live', 'verify-only'].includes(mode) && typeof allowChat === 'boolean'
    && typeof currentConfigBaseline === 'boolean'
    && (!currentConfigBaseline || (mode === 'prepare' && historicalPlanPath === undefined))
    && (mode === 'prepare' ? runId === undefined : typeof runId === 'string' && uuid.test(runId))
    && (mode === 'live' ? typeof authorizationDigest === 'string' && hash.test(authorizationDigest)
      : authorizationDigest === undefined && !allowChat)
    && (expectedPlanDigest === undefined || (mode === 'verify-only' && typeof expectedPlanDigest === 'string' && hash.test(expectedPlanDigest)))
    && (historicalPlanPath === undefined || (typeof historicalPlanPath === 'string' && path.isAbsolute(historicalPlanPath))), 'INVALID_MODE_OPTIONS');
  const identity = deps.identity ?? await localIdentity(mode === 'verify-only');
  const settings = mode === 'verify-only' ? null : await loadModelPreflightConfig(deps);
  const archiveRoot = archivedMarketAcceptanceRoot();
  const defaultHistory = archiveRoot && path.join(archiveRoot, 'm3-3-2026-12-04', 'acceptance-plan.json');
  const historyFile = historicalPlanPath ?? defaultHistory;
  const directory = await openRunDirectory({ outputDir, mode, protectedPaths: [identity.repoRoot,
    ...(identity.worktrees ?? []), ...(identity.protectedPaths ?? []), ...(settings?.protectedPaths ?? []), archiveRoot, historyFile,
    historicalPlanPath && path.basename(historicalPlanPath) === 'acceptance-plan.json' ? path.dirname(historicalPlanPath) : null] });
  const injected = Object.keys(deps).length > 0;
  const loopback = settings && settings.summary.modelEndpointFingerprint !== null && isLoopbackModel(settings.config.baseUrl);
  const transport = injected ? 'fixture' : loopback ? 'loopback' : 'real_provider';
  const currentPlan = async (id, preparedAt, useCurrentConfig) => planFor({
    identity, directory, settings, runId: id, preparedAt, transport,
    history: useCurrentConfig ? { status: 'current_config', planSha256: null }
      : await compareHistoricalModelConfig({ filename: historicalPlanPath ?? (transport === 'real_provider' ? defaultHistory : null),
        current: settings.summary, requireKnownArchive: transport === 'real_provider' })
  });

  if (mode === 'prepare' && (await fs.readdir(directory.outputDir)).length === 0) {
    const plan = await currentPlan(randomUUID(), now(), currentConfigBaseline);
    assertPlan(plan, directory, identity);
    const receipt = initialReceipt(plan, sha256(encode(plan)));
    await writeExclusive(directory, planName, plan, 'OUTPUT_NOT_EMPTY');
    await writeExclusive(directory, receiptName, receipt, 'OUTPUT_NOT_EMPTY');
    return receipt;
  }
  const { value: plan, digest: planSha256 } = await readRecord(directory, planName);
  requirePreflight(expectedPlanDigest === undefined || planSha256 === expectedPlanDigest, 'PLAN_DIGEST_MISMATCH');
  assertPlan(plan, directory, identity, runId);
  const { value: receipt } = await readRecord(directory, receiptName);
  if (mode === 'verify-only') return verifyReceipt({ directory, plan, planSha256, receipt });

  const useCurrentConfig = plan.historicalConfig.status === 'current_config';
  requirePreflight(!useCurrentConfig || historicalPlanPath === undefined, 'INVALID_MODE_OPTIONS');
  requirePreflight(mode !== 'prepare' || useCurrentConfig === currentConfigBaseline, 'PLAN_CHANGED');
  const actual = await currentPlan(plan.runId, plan.preparedAt, useCurrentConfig);
  requirePreflight(equal(actual, { ...plan, codeSha: identity.codeSha }), 'PLAN_CHANGED');
  if (mode === 'prepare') return verifyReceipt({ directory, plan, planSha256, receipt });
  requirePreflight(planSha256 === authorizationDigest, 'AUTHORIZATION_DIGEST_MISMATCH');
  requirePreflight(!injected || loopback, 'FIXTURE_REQUIRES_LOOPBACK');
  return runAuthorized({ directory, plan, planSha256, receipt, allowChat, executionCodeSha: identity.codeSha,
    config: settings.config, transport: deps.transport });
}

function parseCli(args) {
  const argv = args.filter((argument) => !isDotenvOption(argument));
  const mode = argv[0] && !argv[0].startsWith('--') ? argv.shift() : 'prepare';
  const argsByOption = { '--output': 'outputDir', '--run-id': 'runId', '--authorize-plan-sha256': 'authorizationDigest',
    '--plan-sha256': 'expectedPlanDigest', '--historical-plan': 'historicalPlanPath', '--allow-chat': 'allowChat',
    '--current-config-baseline': 'currentConfigBaseline' };
  const options = { mode };
  while (argv.length) {
    const flag = argv.shift();
    const key = Object.hasOwn(argsByOption, flag) && argsByOption[flag];
    requirePreflight(key && !Object.hasOwn(options, key), 'INVALID_MODE_OPTIONS');
    const value = key === 'allowChat' || key === 'currentConfigBaseline' ? true : argv.shift();
    requirePreflight(value && (value === true || !value.startsWith('--')), 'INVALID_MODE_OPTIONS');
    options[key] = value;
  }
  return options;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const args = process.argv.slice(2);
    if (args.length === 1 && args[0] === '--help') {
      console.log('Usage: node scripts/model-provider-preflight.mjs [prepare|live|verify-only] --output <absolute-directory>\n'
        + 'Live and verification require --run-id <uuid>. Live also requires --authorize-plan-sha256 <digest>.\n'
        + 'Optional: verify-only --plan-sha256 <digest>; --historical-plan <absolute-file>;\n'
        + 'prepare --current-config-baseline binds a new plan to the effective configuration.\n'
        + 'live --allow-chat permits one Chat request after Responses HTTP 410.');
    } else {
      const receipt = await runModelProviderPreflight(parseCli(args));
      console.log(JSON.stringify(receipt, null, 2));
      if (['blocked_config', 'stopped', 'unconfirmed'].includes(receipt.status)) process.exitCode = 2;
    }
  } catch (error) {
    console.error(error instanceof ModelPreflightError ? error.code : 'PREFLIGHT_FAILED');
    process.exitCode = 1;
  }
}
