import { isMarketReportId } from './market-report-model.js';

const failureStates = { 401: 'unauthorized', 403: 'forbidden', 404: 'not-found', 503: 'unavailable' };
const decimal = /^-?\d+(?:\.\d+)?$/;
const verifiedSources = new Set(['current_run', 'historical_r2']);
const isMetric = (metric) => typeof metric?.status === 'string'
  && (metric.value === null || typeof metric.value === 'string' && decimal.test(metric.value));

function matchesStatistics(statistics, reportId, mode) {
  const { scope, years, partners, cagr, sharePointChange } = statistics ?? {};
  return statistics?.reportId === reportId && statistics.mode === mode
    && typeof scope?.code === 'string' && typeof scope.label === 'string'
    && Array.isArray(years) && years.length > 0 && new Set(years.map((entry) => entry?.year)).size === years.length
    && years.every((entry) => Number.isSafeInteger(entry?.year) && Array.isArray(entry.records)
      && [entry.world, entry.china, entry.share, entry.yoy].every(isMetric)
      && (mode === 'demo' ? ['synthetic', 'missing'].includes(entry.source) && entry.sourceDetails == null && entry.records.length === 0
        : entry.source === 'missing' || verifiedSources.has(entry.source)))
    && ['failed', 'unavailable'].includes(partners?.status) && isMetric(cagr) && isMetric(sharePointChange);
}

export function createHackathonTradeController({ request = fetch, onChange = () => {} } = {}) {
  let state = { reportId: null, mode: 'demo', status: 'idle', statistics: null };
  let pending = null;

  function update(reportId, mode, status, statistics = null) {
    state = { reportId, mode, status, statistics };
    onChange(state);
  }

  async function load(reportId, mode, token) {
    pending?.abort();
    const operation = new AbortController();
    pending = operation;
    update(reportId, mode, 'loading');

    const path = '/api/market-research/' + encodeURIComponent(reportId) + '/trade-statistics';
    const internal = mode === 'internal';
    const url = internal ? path + '?mode=internal' : path;
    try {
      const response = await request(url, {
        method: 'GET',
        cache: 'no-store',
        redirect: 'error',
        signal: operation.signal,
        ...(internal ? { headers: { Authorization: 'Bearer ' + token } } : {})
      });
      if (operation.signal.aborted) return;
      if (!response.ok) {
        update(reportId, mode, failureStates[response.status] ?? 'failed');
        return;
      }

      const data = await response.json();
      if (operation.signal.aborted) return;
      if (data?.ok === true && data.statistics === null) update(reportId, mode, 'empty');
      else if (data?.ok === true && matchesStatistics(data.statistics, reportId, mode)) {
        update(reportId, mode, 'ready', data.statistics);
      } else {
        update(reportId, mode, 'failed');
      }
    } catch {
      if (!operation.signal.aborted) update(reportId, mode, 'failed');
    } finally {
      if (pending === operation) pending = null;
    }
  }

  return {
    snapshot: () => state,
    showReport(reportId) {
      if (reportId === state.reportId) return;
      if (isMarketReportId(reportId)) return load(reportId, 'demo');
      pending?.abort();
      update(null, 'demo', 'idle');
    },
    showDemo() {
      if (state.reportId) return load(state.reportId, 'demo');
    },
    showInternal(secret) {
      const token = typeof secret === 'string' ? secret.trim() : '';
      if (state.reportId && token) return load(state.reportId, 'internal', token);
    }
  };
}
