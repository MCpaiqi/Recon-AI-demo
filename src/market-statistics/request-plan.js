import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isDeepStrictEqual } from 'node:util';
import { resolvePublicAddress } from '../lead-discovery/acquisition/page-fetcher.js';
import { buildTradeRequest, configState, createAnnualTradeQuery, createTradeQuery, describeDataset, digest, permits, requestTimeoutMs } from './contract.js';
import { maxResponseBytes } from './decimal.js';
import { encodeJson, writeImmutable } from './storage.js';
import { validateSaTrendBinding, verifiedBaselineReview } from './trend-baseline.js';
import { emittedRequest, observeTrendStep, trendStepAllowed } from './trend-release.js';

const authorization = new WeakMap();
const minIntervalMs = 2000;
const activeLimitMs = 110000;
const codePattern = /^[a-f0-9]{40}$/;
const digestPattern = /^[a-f0-9]{64}$/;
const runPattern = /^[a-f0-9-]{36}$/;
const runnable = new Set(['ok', 'empty']);
const planName = 'trade-plan.json';
const trendTransportPolicy = Object.freeze({
  method: 'GET', tls: 'required', publicDns: 'all_addresses', serial: true, retries: 0,
  redirects: 0, anonymousFallback: false, extraRequests: 0
});
const baseSchema = 'trade-statistics-plan-v1';
const publicationSchema = 'trade-sa-publication-plan-v1';
export const trendPlanSchema = 'trade-sa-trend-plan-v1';

function scheduleTrend() {
  const roles = [['before', 'availability'], ['metadata', 'metadata'],
    ['statistics', 'statistics'], ['after', 'availability']];
  return [2022, 2023, 2024].flatMap((year) => roles.map(([role, kind], index) => ({
    number: (year - 2022) * roles.length + index + 1, role,
    condition: {
      before: 'always_unless_stopped',
      metadata: year === 2024 ? 'catalog_confirmed_and_differs_from_frozen_2024' : 'catalog_confirmed',
      statistics: 'catalog_confirmed_and_publication_notes_matched',
      after: 'statistics_completed_with_ok_or_empty'
    }[role],
    ...buildTradeRequest(kind, createAnnualTradeQuery(kind !== 'statistics' ? { year } :
      year === 2024 ? { year, mode: 'all_detail' } : { year, mode: 'explicit', partners: ['0', '156'] })),
    state: 'not_run', reservedAt: null
  })));
}

function scheduledRequests(schemaVersion) {
  if (schemaVersion === trendPlanSchema) return scheduleTrend();
  const order = schemaVersion === publicationSchema ? [['metadata', 'SA'], ['availability', 'SA']] : [
    ['availability', 'VN'], ['availability', 'SA'], ['statistics', 'VN', '0'],
    ['statistics', 'VN', '156'], ['statistics', 'SA', '0'], ['statistics', 'SA', '156']
  ];
  return order.map(([kind, country, partner], index) => ({
    number: index + 1, ...buildTradeRequest(kind, createTradeQuery({ country, partner })),
    state: 'not_run', reservedAt: null
  }));
}

function planBudget(schemaVersion) {
  return {
    tradeRequests: schemaVersion === trendPlanSchema ? 12 : schemaVersion === publicationSchema ? 2 : 6, search: 0, pages: 0, model: 0, marketResearchPost: 0,
    requestTimeoutMs, activeLimitMs: schemaVersion === trendPlanSchema ? 210000 : schemaVersion === publicationSchema ? 40000 : activeLimitMs,
    minIntervalMs, maxResponseBytes
  };
}

function isHash(value) {
  return typeof value === 'string' && value.length === 64 && digestPattern.test(value);
}

function checkPublicationBinding({ frozenEvidence, runnerSha256, authorizationSha256 }) {
  const archives = frozenEvidence?.archives;
  if (!isHash(runnerSha256) || !isHash(authorizationSha256) ||
    !runPattern.test(frozenEvidence?.runId) || !isHash(frozenEvidence?.planSha256) ||
    !archives || Object.keys(archives).length !== 3 ||
    !['oldCatalog', 'world', 'china'].every((key) => isHash(archives[key]?.archiveId) && isHash(archives[key]?.responseSha256)) ||
    new Set(Object.values(archives).map((item) => item.archiveId)).size !== 3) {
    throw new Error('Invalid Saudi publication binding');
  }
}

async function directoryIdentity(directory) {
  const stats = await fs.stat(directory, { bigint: true });
  if (!stats.isDirectory()) throw new Error('Trade plan requires a directory');
  return { realPath: await fs.realpath(directory), device: String(stats.dev), inode: String(stats.ino) };
}

export function prepareTradePlan(options) {
  return prepareBoundPlan(options, baseSchema);
}

export function prepareSaPublicationPlan({ frozenEvidence, runnerSha256, authorizationSha256, ...options }) {
  const binding = { frozenEvidence, runnerSha256, authorizationSha256 };
  checkPublicationBinding(binding);
  return prepareBoundPlan(options, publicationSchema, binding);
}

export function prepareSaTrendPlan({ baseline, ...options }) {
  verifiedBaselineReview(baseline);
  return prepareBoundPlan(options, trendPlanSchema, {
    frozenEvidence: baseline,
    transportPolicy: trendTransportPolicy
  });
}

async function prepareBoundPlan({ directory, repoRoot, codeSha, apiKey }, schemaVersion, binding = {}) {
  if (!path.isAbsolute(directory) || !codePattern.test(codeSha)) throw new Error('Invalid trade plan inputs');
  const parent = await fs.realpath(path.dirname(directory));
  const target = path.join(parent, path.basename(directory));
  const root = await fs.realpath(repoRoot);
  const relative = path.relative(root, target);
  if (relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative))) {
    throw new Error('Trade plan must be outside the repository');
  }
  for (let folder = parent; ; folder = path.dirname(folder)) {
    const insideRepo = await fs.lstat(path.join(folder, '.git')).then(() => true, (error) => {
      if (error.code === 'ENOENT') return false;
      throw error;
    });
    if (insideRepo) throw new Error('Trade plan must be outside Git checkouts');
    if (folder === path.dirname(folder)) break;
  }
  await fs.mkdir(target, { mode: 0o700 });
  const configuration = configState(apiKey);
  const profile = describeDataset();
  const plan = {
    schemaVersion, runId: randomUUID(), codeSha,
    directory: await directoryIdentity(target), createdAt: new Date().toISOString(),
    state: configuration === 'configured_untested' ? 'configured_untested' : 'blocked_config',
    configuration, keyConfigured: configuration !== 'not_configured',
    provider: profile.distributionProvider, profileVersion: profile.profileVersion, tier: profile.tier,
    authorized: false,
    budget: planBudget(schemaVersion),
    requests: scheduledRequests(schemaVersion),
    ...binding
  };
  const bytes = encodeJson(plan);
  const planSha256 = digest(bytes);
  await writeImmutable(path.join(target, planName), bytes);
  await writeImmutable(path.join(target, 'prepared-receipt.json'), encodeJson({
    runId: plan.runId, planSha256, requestCount: 0, authorization: null, state: plan.state
  }));
  return { plan, planSha256 };
}

export async function verifyTradePlan(directory, expectedHash) {
  if (!isHash(expectedHash)) throw new Error('Invalid plan hash');
  const bytes = await fs.readFile(path.join(directory, planName));
  if (digest(bytes) !== expectedHash) throw new Error('Trade plan hash mismatch');
  const plan = JSON.parse(bytes);
  if (![baseSchema, publicationSchema, trendPlanSchema].includes(plan.schemaVersion) || !runPattern.test(plan.runId) ||
    digest(plan.directory) !== digest(await directoryIdentity(directory)) ||
    digest(plan.requests) !== digest(scheduledRequests(plan.schemaVersion)) ||
    digest(plan.budget) !== digest(planBudget(plan.schemaVersion))) throw new Error('Invalid trade plan scope');
  if (plan.schemaVersion === publicationSchema) checkPublicationBinding(plan);
  if (plan.schemaVersion === trendPlanSchema && (!validateSaTrendBinding(plan.frozenEvidence) ||
    !isDeepStrictEqual(plan.transportPolicy, trendTransportPolicy) ||
    plan.authorized !== false || !codePattern.test(plan.codeSha) ||
    !['configured_untested', 'blocked_config'].includes(plan.state))) throw new Error('Invalid trend baseline binding');
  const initialBytes = await fs.readFile(path.join(directory, 'prepared-receipt.json'));
  const initial = JSON.parse(initialBytes);
  const initialReceiptSha256 = digest(initialBytes);
  if (initial.planSha256 !== expectedHash || initial.runId !== plan.runId || initial.state !== plan.state ||
    initial.requestCount !== 0 || initial.authorization !== null) throw new Error('Invalid prepared receipt');
  const names = await fs.readdir(directory);
  const executionStarted = names.includes('execution-claim.json');
  const receiptNames = names.filter((name) => /^request-[1-9]\d*\.reserved\.json$/.test(name));
  const requestCount = receiptNames.length;
  if (names.some((name) => {
    const match = /^request-(\d+)\.(?:result|reserved)\.json$/.exec(name);
    return match && (Number(match[1]) < 1 || Number(match[1]) > plan.requests.length);
  })) throw new Error('Trade receipt is outside plan scope');
  if (!executionStarted && requestCount !== 0) throw new Error('Trade requests lack an execution claim');
  if (executionStarted) {
    const read = async (name) => JSON.parse(await fs.readFile(path.join(directory, name), 'utf8'));
    const bound = (receipt) => receipt.runId === plan.runId && receipt.planSha256 === expectedHash;
    const claim = await read('execution-claim.json');
    if (!bound(claim) || (plan.schemaVersion === trendPlanSchema &&
      (!isHash(claim.authorizationSha256) || claim.codeSha !== plan.codeSha || claim.initialReceiptSha256 !== initialReceiptSha256))) {
      throw new Error('Trade execution claim mismatch');
    }
    let unconfirmed = 0;
    for (const request of plan.requests) {
      const prefix = 'request-' + request.number;
      const reserved = names.includes(prefix + '.reserved.json');
      const completed = names.includes(prefix + '.result.json');
      if (completed && !reserved) throw new Error('Trade result lacks reservation');
      for (const name of names.filter((value) => value === prefix + '.reserved.json' || value === prefix + '.result.json')) {
        const receipt = await read(name);
        if (!bound(receipt) || receipt.number !== request.number || receipt.queryHash !== request.queryHash) {
          throw new Error('Trade request receipt mismatch');
        }
      }
      if (reserved && !completed) unconfirmed++;
    }
    return { plan, planSha256: expectedHash, initialReceiptSha256, executionStarted, requestCount, unconfirmed };
  }
  return { plan, planSha256: expectedHash, initialReceiptSha256, executionStarted, requestCount, unconfirmed: 0 };
}

// Library entry for an explicitly approved later run. This stage's CLI exposes prepare
// and verify-only. A crash leaves the claim and all reservations consumed.
export async function openAuthorizedTradeOperation({ directory, runId, approvedPlanSha256, codeSha,
  apiKey = process.env.UN_COMTRADE_API_KEY, usagePolicy, signal, publicationNotes, runnerSha256, authorizationSha256, baseline, approvedInitialReceiptSha256 }) {
  const verified = await verifyTradePlan(directory, approvedPlanSha256);
  const { plan } = verified;
  if (verified.executionStarted || plan.runId !== runId || plan.codeSha !== codeSha ||
    plan.authorized !== false || plan.configuration !== 'configured_untested' ||
    configState(apiKey) !== 'configured_untested' || !permits(usagePolicy, 'request') || signal?.aborted ||
    (plan.schemaVersion === publicationSchema &&
      (plan.runnerSha256 !== runnerSha256 || plan.authorizationSha256 !== authorizationSha256))) {
    throw new Error('Trade authorization binding failed');
  }
  const trend = plan.schemaVersion === trendPlanSchema;
  if (trend) {
    // The caller must pass the reverified historical baseline and the newly approved receipt.
    verifiedBaselineReview(baseline);
    if (!isDeepStrictEqual(baseline, plan.frozenEvidence) || !isHash(authorizationSha256) ||
      approvedInitialReceiptSha256 !== verified.initialReceiptSha256 || publicationNotes !== undefined ||
      !permits(usagePolicy, 'rawResponseRetention') || process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
      throw new Error('Trend authorization binding failed');
    }
    await resolvePublicAddress('comtradeapi.un.org', lookup, false);
    if (signal?.aborted) throw new Error('Trend operation cancelled before claim');
  }
  const root = plan.directory.realPath;
  const startedAt = Date.now();
  await writeImmutable(path.join(root, 'execution-claim.json'), encodeJson({
    runId, planSha256: approvedPlanSha256, startedAt: new Date(startedAt).toISOString(),
    ...(trend ? { codeSha, authorizationSha256, initialReceiptSha256: verified.initialReceiptSha256 } : {})
  }));
  let active = null;
  let next = 0;
  let lastCompletedAt = null;
  let stopped = false;
  const available = new Set();
  const annual = new Map();
  const operation = {
    authorized: true, usagePolicy, signal, publicationNotes, deadlineAt: startedAt + plan.budget.activeLimitMs,
    async reserve(request) {
      if (stopped || signal?.aborted || active !== null || Date.now() >= operation.deadlineAt) return false;
      if (lastCompletedAt !== null && Date.now() - lastCompletedAt < minIntervalMs) return false;
      while (plan.requests[next]) {
        const step = plan.requests[next];
        const allowed = trend ? trendStepAllowed(step, annual.get(step.query.period), baseline.catalogFingerprint) :
          step.kind !== 'statistics' || available.has(step.query.country);
        if (allowed) break;
        next++;
      }
      const item = plan.requests[next];
      if (!item || !isDeepStrictEqual(emittedRequest(item), request)) return false;
      active = item;
      try {
        if (digest(await directoryIdentity(root)) !== digest(plan.directory) ||
            digest(await fs.readFile(path.join(root, planName))) !== approvedPlanSha256) {
          stopped = true;
          return false;
        }
        await writeImmutable(path.join(root, 'request-' + item.number + '.reserved.json'), encodeJson({
          runId, planSha256: approvedPlanSha256, number: item.number, queryHash: item.queryHash,
          reservedAt: new Date().toISOString()
        }));
        return true;
      } catch {
        stopped = true;
        return false;
      }
    },
    async complete(request, result) {
      if (active === null || active.queryHash !== request.queryHash) throw new Error('Invalid reserved request completion');
      const number = active.number;
      stopped = true;
      await writeImmutable(path.join(root, 'request-' + number + '.result.json'), encodeJson({
        runId, planSha256: approvedPlanSha256, number, queryHash: request.queryHash,
        acquisitionStatus: result.acquisitionStatus, availabilityVerification: result.availabilityVerification,
        recordVerification: result.recordVerification, partitionCoverage: result.partitionCoverage,
        httpStatus: result.httpStatus, retryAfter: result.retryAfter ?? null, transportAttempts: result.transportAttempts,
        responseSha256: result.provenance?.responseSha256 ?? null,
        completedAt: new Date().toISOString()
      }));
      if (trend && runnable.has(result.acquisitionStatus)) {
        annual.set(request.query.period, observeTrendStep(active, annual.get(request.query.period), result, 'live'));
      }
      if (request.kind === 'availability' && result.availabilityVerification === 'available') available.add(request.query.country);
      lastCompletedAt = Date.now();
      next++;
      active = null;
      stopped = !runnable.has(result.acquisitionStatus);
    }
  };
  authorization.set(operation, apiKey);
  return Object.freeze(operation);
}

export function isAuthorizedTradeOperation(operation, apiKey) {
  return authorization.has(operation) && authorization.get(operation) === apiKey;
}
