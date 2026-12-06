import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { marketBudgetDefaults, marketBudgetFromEnv } from '../../src/market-research/service.js';
import { marketRecipeVersion, validateMarketReport } from '../../src/market-research/report-model.js';

const product = '不锈钢厨房水槽';
const horizon = '当前公开资料';
export const scenarios = Object.freeze([
  ['vn_initial', 'VN', false], ['sa_initial', 'SA', false], ['vn_refresh', 'VN', true]
].map(([id, country, refresh]) => Object.freeze({ id, input: Object.freeze({ product, country, horizon, refresh }) })));

export const budgetSettings = Object.freeze({
  maxSearchCalls: 'MARKET_RESEARCH_MAX_SEARCH_CALLS',
  maxPageRequests: 'MARKET_RESEARCH_MAX_PAGE_REQUESTS',
  maxModelRequests: 'MARKET_RESEARCH_MAX_MODEL_REQUESTS',
  activeTimeoutMs: 'MARKET_RESEARCH_ACTIVE_TIMEOUT_MS',
  pageConcurrency: 'MARKET_RESEARCH_PAGE_CONCURRENCY',
  perHostConcurrency: 'MARKET_RESEARCH_PER_HOST_CONCURRENCY'
});

export const dataSettings = Object.freeze({
  MARKET_RESEARCH_DATA_DIR: 'reports',
  LEAD_DISCOVERY_DATA_DIR: 'lead-runs',
  LEAD_DISCOVERY_COMPANY_INDEX_FILE: 'company-index.json',
  COMPANY_RESEARCH_DATA_DIR: 'dossiers',
  COMPANY_RESEARCH_BATCH_DATA_DIR: 'batches',
  RECON_USERS_FILE: 'users.json'
});

const usageLimits = { search: 'maxSearchCalls', page: 'maxPageRequests',
  modelRequests: 'maxModelRequests', activeDurationMs: 'activeTimeoutMs' };
export const zeroUsage = Object.freeze(Object.fromEntries(Object.keys(usageLimits).map((key) => [key, 0])));
export const sha256 = (value) => createHash('sha256').update(value).digest('hex');

export class AcceptanceError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

export function requireAcceptance(condition, code) {
  if (!condition) throw new AcceptanceError(code);
}

export function createMarketAcceptancePlan({ env, repoRoot, outputDir, codeSha, codeFingerprint, dirty, acceptanceRunId, configIssue }) {
  const issues = configIssue ? [configIssue] : [];
  const rawLimits = marketBudgetFromEnv(env);
  const limits = Object.fromEntries(Object.entries(marketBudgetDefaults).map(([key, cap]) => {
    const raw = rawLimits[key];
    if (raw === undefined) return [key, cap];
    const value = /^\d+$/u.test(raw.trim()) ? Number(raw) : NaN;
    if (Number.isSafeInteger(value) && value >= (key.endsWith('Concurrency') ? 1 : 0)) return [key, Math.min(value, cap)];
    issues.push('INVALID_' + budgetSettings[key]);
    return [key, null];
  }));
  const totals = Object.fromEntries(Object.entries(usageLimits).map(([key, setting]) =>
    [key, limits[setting] === null ? null : limits[setting] * scenarios.length]));
  const searchConfigured = Boolean(env.SERPAPI_API_KEY?.trim());
  const modelConfigured = Boolean(env.OPENAI_API_KEY?.trim());
  if (!searchConfigured) issues.push('MISSING_SERPAPI_API_KEY');
  if (!modelConfigured) issues.push('MISSING_OPENAI_API_KEY');
  try {
    if (modelConfigured) new Headers({ Authorization: 'Bearer ' + env.OPENAI_API_KEY });
  } catch {
    issues.push('INVALID_MODEL_AUTH_HEADER');
  }

  const base = (env.OPENAI_BASE_URL || env.OPENAI_API_BASE || 'https://api.openai.com').replace(/\/+$/, '');
  const url = parseUrl(base);
  const validBase = url && /^https?:\/\//iu.test(base) && base === base.trim()
    && !url.username && !url.password && !base.includes('?') && !base.includes('#') && !base.includes('\\');
  if (!validBase) issues.push('INVALID_MODEL_BASE_URL');
  const model = env.OPENAI_MODEL || 'gpt-5.5';
  const effort = env.OPENAI_REASONING_EFFORT || 'xhigh';
  const secrets = [env.OPENAI_API_KEY, env.SERPAPI_API_KEY].filter((value) => value?.length >= 4);
  const safeLabel = (value) => /^[\w./:-]{1,160}$/u.test(value) && !secrets.some((secret) => value.includes(secret));
  if (!safeLabel(model) || !safeLabel(effort)) issues.push('INVALID_MODEL_LABEL');
  if (hasTestInjection(env)) issues.push('TEST_INJECTION');
  if (dirty) issues.push('WORKTREE_CHANGED');

  return {
    schemaVersion: 1, acceptanceRunId, outputDir, repoRoot, codeSha, codeFingerprint,
    nodeVersion: process.version, recipeVersion: marketRecipeVersion, scenarios, limits, totals, maxResearchPosts: scenarios.length,
    config: {
      searchConfigured, modelConfigured, searchHost: 'serpapi.com',
      model: safeLabel(model) ? model : null, reasoningEffort: safeLabel(effort) ? effort : null,
      modelHost: validBase && !secrets.some((value) => url.host.includes(value)) ? url.host : null,
      modelEndpointFingerprint: validBase ? sha256(base) : null
    },
    issues
  };
}

function parseUrl(value) {
  try { return new URL(value); } catch { return null; }
}

export function hasTestInjection(env, execArgv = []) {
  return env.RECON_EVIDENCE_FIXTURE === '1'
    || Object.keys(env).some((key) => /^(?:(?:RECON_)?(?:FIXTURE_|TEST_TRANSPORT_)|RECON_MARKET_TEST_|RECON_M21_|M0_.*_FIXTURE$)/iu.test(key) && env[key])
    || /(?:^|[\s"'])(?:-r\S*|--(?:require|import|(?:experimental-)?loader)(?=[\s="' ]|$))/u.test([env.NODE_OPTIONS, ...execArgv].join(' '));
}

export function readUsage(value) {
  if (!value || !Object.keys(usageLimits).every((key) => Number.isSafeInteger(value[key]) && value[key] >= 0)) return null;
  return Object.fromEntries(Object.keys(usageLimits).map((key) => [key, value[key]]));
}

export function withinBudget(usage, limits) {
  return usage && Object.entries(usageLimits).every(([key, setting]) => usage[key] <= limits[setting]);
}

export function validateScenarioReport({ scenario, report, plan, previousReport }) {
  requireAcceptance(report?.evidenceOrigin === 'live', 'REPORT_ORIGIN');
  requireAcceptance(report.recipeVersion === plan.recipeVersion, 'REPORT_RECIPE');
  try {
    validateMarketReport(report);
  } catch {
    throw new AcceptanceError('REPORT_SCHEMA_OR_ACCOUNTING');
  }
  const { input } = scenario;
  requireAcceptance(report.input.product === input.product && report.input.horizon === input.horizon
    && report.input.country.raw === input.country && report.input.country.code === input.country, 'REPORT_INPUT');
  requireAcceptance(report.version === (input.refresh ? 2 : 1)
    && report.previousReportId === (previousReport?.id ?? null)
    && (!input.refresh || (previousReport && report.id !== previousReport.id && report.inputHash === previousReport.inputHash)), 'REPORT_CHAIN');
  requireAcceptance(isDeepStrictEqual(report.budgetUsage.limits, plan.limits)
    && withinBudget(readUsage(report.budgetUsage), plan.limits), 'REPORT_BUDGET');
  return report;
}

export function validateMarketAttempt({ scenario, response, plan, previousReport }) {
  const { status, body } = response;
  if (status !== 200) {
    if (body?.code === 'MARKET_REPORT_STORAGE_ERROR') throw new AcceptanceError('MARKET_REPORT_STORAGE_ERROR');
    throw new AcceptanceError(Number.isInteger(status) && status >= 100 && status <= 599 ? 'MARKET_HTTP_' + status : 'MARKET_INVALID_HTTP');
  }
  requireAcceptance(body?.ok === true && body.fromCache === false, 'MARKET_POST_WRAPPER');
  const report = validateScenarioReport({ scenario, report: body.report, plan, previousReport });
  const requestUsage = readUsage(body.requestUsage);
  requireAcceptance(withinBudget(requestUsage, plan.limits)
    && isDeepStrictEqual(requestUsage, readUsage(report.budgetUsage)), 'MARKET_REQUEST_USAGE');
  return { report, requestUsage };
}

const authQuota = new Set([401, 402, 403, 429]);
const searchUnavailable = new Set(['SERPAPI_CONNECTION_ERROR', 'SERPAPI_TIMEOUT']);
const modelUnavailable = new Set(['model_connection_error', 'model_request_timeout']);

function allUnreachable(attempts, codeField, codes) {
  return attempts.length && attempts.every((entry) => entry.status !== 'succeeded'
    && (codes.has(entry[codeField]) || entry.reason === 'deadline_exceeded' || [408, 502, 503, 504].includes(entry.httpStatus)));
}

export function getMarketStopReason({ report, health, transportError }) {
  if (transportError) return 'MARKET_REQUEST_UNCONFIRMED';
  const search = report.queryExecutions.filter((entry) => entry.transportStarted ?? entry.status !== 'skipped');
  const models = report.modelExecutions;
  if (models.some((entry) => entry.reason === 'model_business_error')) return 'MODEL_BUSINESS_ERROR';
  if (search.some(({ errorCode, httpStatus }) => authQuota.has(httpStatus)
    || ['SERPAPI_RATE_LIMITED', 'SERPAPI_AUTH_ERROR'].includes(errorCode))) return 'SEARCH_AUTH_OR_QUOTA';
  if (search.some(({ errorCode }) => errorCode === 'SERPAPI_BUSINESS_ERROR')) return 'SEARCH_BUSINESS_ERROR';
  if (models.some(({ httpStatus }) => authQuota.has(httpStatus))) return 'MODEL_AUTH_OR_QUOTA';
  if (report.reasons?.some(({ code }) => code === 'MARKET_MODEL_CONFIGURATION_INVALID')) return 'MODEL_CONFIGURATION_INVALID';
  if (allUnreachable(search, 'errorCode', searchUnavailable)) return 'SEARCH_UNREACHABLE';
  if (allUnreachable(models, 'reason', modelUnavailable)) return 'MODEL_UNREACHABLE';
  if (health?.capabilities?.search?.capabilityState === 'rate_limited') return 'SEARCH_AUTH_OR_QUOTA';
  if (health?.capabilities?.model?.capabilityState === 'rate_limited') return 'MODEL_AUTH_OR_QUOTA';
  const goneProtocols = new Set(models.filter(({ status, reason, httpStatus }) =>
    status === 'failed' && reason === 'model_http_error' && httpStatus === 410).map(({ protocol }) => protocol));
  if (goneProtocols.has('responses') && goneProtocols.has('chat_completions')
    && !models.some(({ status }) => status === 'succeeded')) return 'MODEL_ENDPOINT_GONE';
  return null;
}

export function summarizeReport(report) {
  return {
    id: report.id, inputHash: report.inputHash, previousReportId: report.previousReportId, version: report.version,
    generatedAt: report.generatedAt, resultStatus: report.resultStatus, evidenceOrigin: report.evidenceOrigin,
    recipeVersion: report.recipeVersion, modelMode: report.modelMode,
    budgetUsage: {
      ...readUsage(report.budgetUsage), wallDurationMs: report.budgetUsage.wallDurationMs,
      startedAt: report.budgetUsage.startedAt, deadlineAt: report.budgetUsage.deadlineAt, cost: null
    },
    evidence: {
      searchSucceeded: report.queryExecutions.some(({ status }) => status === 'succeeded'),
      bodyRetrieved: report.sourceDocuments.some(({ status }) => status === 'succeeded'),
      modelSucceeded: report.modelExecutions.some(({ status }) => status === 'succeeded'),
      independentBodySources: report.coverage.independentBodySources
    }
  };
}
