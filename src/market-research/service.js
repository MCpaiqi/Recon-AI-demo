import { createRunBudget } from '../lead-discovery/acquisition/run-budget.js';
import { collectMarketEvidence } from './acquisition.js';
import { buildMarketReportDraft, createMarketInputHash, marketError } from './report-model.js';
import { synthesizeMarketEvidence } from './synthesis.js';

export const marketBudgetDefaults = Object.freeze({
  maxSearchCalls: 6, maxPageRequests: 12, activeTimeoutMs: 180000,
  pageConcurrency: 3, perHostConcurrency: 1, maxModelRequests: 2
});
const settings = {
  maxSearchCalls: 'MARKET_RESEARCH_MAX_SEARCH_CALLS', maxPageRequests: 'MARKET_RESEARCH_MAX_PAGE_REQUESTS',
  activeTimeoutMs: 'MARKET_RESEARCH_ACTIVE_TIMEOUT_MS', pageConcurrency: 'MARKET_RESEARCH_PAGE_CONCURRENCY',
  perHostConcurrency: 'MARKET_RESEARCH_PER_HOST_CONCURRENCY', maxModelRequests: 'MARKET_RESEARCH_MAX_MODEL_REQUESTS'
};
const acceptedFields = new Set(['product', 'country', 'horizon', 'refresh']);
const zeroUsage = Object.freeze({ search: 0, page: 0, modelRequests: 0, activeDurationMs: 0 });

export function marketBudgetFromEnv(env) {
  return Object.fromEntries(Object.entries(settings).map(([key, name]) => [key, env[name]]));
}

function marketBudgetLimits(config = {}) {
  const reasons = [];
  const limits = Object.fromEntries(Object.entries(marketBudgetDefaults).map(([key, cap]) => {
    const raw = config[key];
    const candidate = typeof raw === 'string' && /^\d+$/u.test(raw.trim()) ? Number(raw) : raw;
    const min = key.endsWith('Concurrency') ? 1 : 0;
    if (raw === undefined) return [key, cap];
    if (!Number.isSafeInteger(candidate) || candidate < min) {
      reasons.push({ code: 'MARKET_INVALID_BUDGET_SETTING', setting: settings[key] });
      return [key, cap];
    }
    if (candidate > cap) reasons.push({ code: 'MARKET_BUDGET_CAPPED', setting: settings[key] });
    return [key, Math.min(candidate, cap)];
  }));
  return { limits, reasons };
}

function invalid(message) {
  return marketError(400, 'INVALID_MARKET_RESEARCH_INPUT', message);
}

function requiredText(value, name, max) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) {
    throw invalid(name + ' must be a nonempty string of at most ' + max + ' characters');
  }
  return value.trim();
}

export function parseMarketResearchInput(input, countryRegistry) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some((key) => !acceptedFields.has(key))) {
    throw invalid('Expected a JSON object with market research input fields');
  }
  const product = requiredText(input.product, 'product', 200);
  const raw = requiredText(input.country, 'country', 80);
  const horizon = Object.hasOwn(input, 'horizon') ? requiredText(input.horizon, 'horizon', 80) : '当前公开资料';
  if (Object.hasOwn(input, 'refresh') && typeof input.refresh !== 'boolean') throw invalid('refresh must be a boolean');

  const comparable = (value) => value.trim().normalize('NFC').replace(/\s+/gu, ' ').toLowerCase();
  const configs = countryRegistry.list();
  const found = configs.find((config) => [config.country, config.name, ...(config.countryAliases || [])]
    .some((name) => comparable(name) === comparable(raw)));
  return { product, country: { raw, code: found?.country ?? null, name: found?.name ?? null },
    horizon, refresh: input.refresh ?? false };
}

export async function researchMarket(request, deps) {
  const { signal, ...fields } = request ?? {};
  const { refresh, ...input } = parseMarketResearchInput(fields, deps.countryRegistry);
  const { reportRepository, evidenceOrigin, clock = Date.now, allowAttempt } = deps;
  if (reportRepository.evidenceOrigin !== evidenceOrigin) throw new Error('Market report origin configuration mismatch');
  const inputHash = createMarketInputHash(input, { evidenceOrigin });
  return reportRepository.withScope(inputHash, async () => {
    const previous = await reportRepository.findLatest(inputHash);
    if (!refresh && previous) return { report: previous, fromCache: true, requestUsage: { ...zeroUsage } };
    if (signal?.aborted) throw marketError(499, 'MARKET_RESEARCH_CANCELLED', 'Market research request was cancelled');
    if (allowAttempt && !await allowAttempt()) throw marketError(429, 'MARKET_RESEARCH_RATE_LIMITED', 'Too many new market research requests');

    const { limits, reasons } = marketBudgetLimits(deps.budgetLimits);
    const budget = createRunBudget({ limits, signal, clock });
    const start = Date.parse(budget.snapshot().startedAt);
    let stoppedAt = budget.signal.aborted ? clock() : null;
    const recordStop = () => { stoppedAt = clock(); };
    budget.signal.addEventListener('abort', recordStop, { once: true });
    try {
      const acquisition = await collectMarketEvidence({ input, budget }, deps);
      const synthesis = await synthesizeMarketEvidence({ input, acquisition, budget }, { ...deps, maxModelRequests: limits.maxModelRequests });
      const finished = clock();
      const { used, startedAt, deadlineAt, reasons: budgetReasons } = budget.snapshot();
      const requestUsage = { ...used, modelRequests: synthesis.modelExecutions.length,
        activeDurationMs: input.country.code ? Math.max(0, Math.min(finished, budget.deadlineAt, stoppedAt ?? Infinity) - start) : 0 };
      const budgetUsage = { ...requestUsage, startedAt, deadlineAt, limits, cost: null,
        reasons: [...new Set([...budgetReasons, synthesis.collectionState].filter(Boolean))], wallDurationMs: 0 };
      const draft = buildMarketReportDraft({ input, acquisition: { ...acquisition, reasons: [...acquisition.reasons, ...reasons] }, synthesis,
        previousReportId: previous?.id ?? null, evidenceOrigin, budgetUsage, generatedAt: new Date(finished).toISOString() });
      budgetUsage.wallDurationMs = Math.max(0, clock() - start);
      budget.dispose();
      const report = await reportRepository.saveVersion(draft);
      return { report, fromCache: false, requestUsage };
    } finally {
      budget.signal.removeEventListener('abort', recordStop);
      budget.dispose();
    }
  });
}
