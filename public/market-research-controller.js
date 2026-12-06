import { isMarketReportId, projectMarketReport } from './market-report-model.js';

export const marketReportSessionKey = 'recon-ai:last-market-report:v1';
const endpoint = '/api/market-research';
const usageKeys = ['search', 'page', 'modelRequests', 'activeDurationMs'];

export function marketDraftInput(fields) {
  const trim = (value) => typeof value === 'string' ? value.trim() : '';
  const product = trim(fields?.product);
  const country = trim(fields?.country);
  const horizon = trim(fields?.horizon);
  return { product, country, ...(horizon ? { horizon } : {}) };
}

function reportInput(report) {
  const { product, country, horizon } = report.input;
  return { product, country: country.raw, horizon };
}

const inputLimits = { product: 200, country: 80, horizon: 80 };

export function marketInputIssue(input) {
  for (const [name, limit] of Object.entries(inputLimits)) {
    if ((name !== 'horizon' && !input[name]) || input[name]?.length > limit) return { name, limit };
  }
  return null;
}

function sameInput(left, right) {
  return left.product === right.product && left.country === right.country
    && (left.horizon ?? '当前公开资料') === (right.horizon ?? '当前公开资料');
}

function invalidResponse() {
  return Object.assign(new Error('服务响应与请求的市场简报不一致。'), { code: 'INVALID_MARKET_REPORT_RESPONSE' });
}

function readResponse(data, intent) {
  if (data?.ok !== true) throw invalidResponse();
  const report = projectMarketReport(data.report);
  const { identity } = report;
  if (intent.method === 'POST') {
    const { requestUsage, fromCache } = data;
    if (typeof fromCache !== 'boolean'
      || !usageKeys.every((key) => Number.isSafeInteger(requestUsage?.[key]) && requestUsage[key] >= 0)) {
      throw invalidResponse();
    }
    return { report, fromCache, requestUsage: Object.fromEntries(usageKeys.map((key) => [key, requestUsage[key]])) };
  }

  if (identity.id !== intent.targetReportId) throw invalidResponse();
  const expected = intent.expected;
  if (expected && (identity.inputHash !== expected.inputHash || identity.recipeVersion !== expected.recipeVersion
    || identity.evidenceOrigin !== expected.evidenceOrigin || identity.version !== expected.version)) {
    throw invalidResponse();
  }
  return { report };
}

function describeError(error) {
  const status = error?.status ?? null;
  const code = error?.code ?? null;
  const kind = ['INVALID_JSON', 'INVALID_MARKET_REPORT_RESPONSE'].includes(code) ? 'response' : status ? 'http' : 'network';
  return { kind, status, code, retryAfter: error?.retryAfter ?? null,
    message: typeof error?.message === 'string' ? error.message : null };
}

function parsePointer(value) {
  try {
    const pointer = JSON.parse(value);
    return pointer?.schemaVersion === 1 && isMarketReportId(pointer.reportId) ? pointer.reportId : null;
  } catch {
    return null;
  }
}

export function createMarketResearchController({ request, storage, onChange = () => {} }) {
  let currentReport = null;
  let viewedReport = null;
  let attempt = null;
  let retry = null;
  let sequence = 0;
  let restoreStarted = false;
  let storageNotice = null;

  const isLoading = () => attempt?.status === 'loading';
  const isHistory = () => viewedReport?.identity.id !== currentReport?.identity.id;
  function snapshot() {
    const busy = isLoading();
    return {
      currentReport, viewedReport, attempt, busy, storageNotice, isHistory: isHistory(),
      canRefresh: !busy && Boolean(currentReport) && !isHistory(),
      canReadPrevious: !busy && Boolean(viewedReport?.identity.previousReportId),
      canReturnToCurrent: !busy && isHistory(),
      canRetryRead: !busy && Boolean(retry)
    };
  }

  const emit = () => onChange(snapshot());

  function withStorage(operation) {
    try {
      return operation(storage());
    } catch {
      storageNotice = '浏览器会话存储不可用，刷新后可能无法恢复本次报告。';
      return null;
    }
  }

  function isDuplicate(fields) {
    return isLoading() && attempt.method === 'POST' && sameInput(attempt.input, marketDraftInput(fields));
  }

  async function execute(intent) {
    retry = null;
    const { kind, method, targetReportId = null, input = null } = intent;
    const started = { kind, method, targetReportId, input, sequence: ++sequence, status: 'loading',
      error: null, fromCache: null, requestUsage: null, reportId: null, retries: intent.retries === true };
    attempt = started;
    emit();
    try {
      const data = method === 'POST' ? await request(endpoint, method, input)
        : await request(endpoint + '/' + encodeURIComponent(targetReportId), method);
      if (sequence !== started.sequence) return;
      const { report, fromCache = null, requestUsage = null } = readResponse(data, intent);
      viewedReport = report;
      if (method === 'POST' || kind === 'restore' || kind === 'linked') currentReport = report;
      if (method === 'POST') {
        withStorage((store) => store.setItem(marketReportSessionKey,
          JSON.stringify({ schemaVersion: 1, reportId: report.identity.id })));
      }
      attempt = { ...started, status: 'succeeded', fromCache, requestUsage, reportId: report.identity.id };
    } catch (error) {
      if (sequence !== started.sequence) return;
      const failure = describeError(error);
      if (kind === 'restore' && failure.status === 404) {
        withStorage((store) => {
          if (parsePointer(store.getItem(marketReportSessionKey)) === targetReportId) store.removeItem(marketReportSessionKey);
        });
      }
      if (method === 'GET') retry = intent;
      attempt = { ...started, status: 'failed', error: failure };
    }
    emit();
  }

  return {
    snapshot, isDuplicate,
    submit(fields) {
      const input = marketDraftInput(fields);
      if (!marketInputIssue(input) && !isDuplicate(input)) return execute({ kind: 'submit', method: 'POST', input });
    },
    refresh() {
      if (snapshot().canRefresh) return execute({ kind: 'refresh', method: 'POST', input: { ...reportInput(currentReport), refresh: true } });
    },
    restore() {
      if (restoreStarted || sequence > 0) return;
      restoreStarted = true;
      const saved = withStorage((store) => store.getItem(marketReportSessionKey));
      const targetReportId = parsePointer(saved);
      if (targetReportId) return execute({ kind: 'restore', method: 'GET', targetReportId });
      if (saved !== null) storageNotice = '保存的市场简报指针无法识别。';
      if (storageNotice) emit();
    },
    openSavedReport(reportId) {
      if (!isMarketReportId(reportId)) return;
      return execute({ kind: 'linked', method: 'GET', targetReportId: reportId });
    },
    readPrevious() {
      if (!snapshot().canReadPrevious) return;
      const { identity } = viewedReport;
      return execute({ kind: 'previous', method: 'GET', targetReportId: identity.previousReportId,
        expected: { ...identity, version: identity.version - 1 } });
    },
    returnToCurrent() {
      if (!snapshot().canReturnToCurrent) return;
      const { identity } = currentReport;
      return execute({ kind: 'return', method: 'GET', targetReportId: identity.id, expected: identity });
    },
    retryRead() {
      if (snapshot().canRetryRead) return execute({ ...retry, retries: true });
    }
  };
}
