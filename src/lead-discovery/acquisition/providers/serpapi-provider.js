import { checkedCapability, httpFailureState, initialCapability } from '../../../providers/capability-state.js';
import { createOperationContext, isRunStop, stopError, upstreamStop } from '../../../providers/operation-context.js';

export class SerpApiSearchProvider {
  honorsDiscoverySignal = true;
  tracksSearchTransport = true;

  constructor({ apiKey, endpoint = 'https://serpapi.com/search.json' } = {}) {
    if (!apiKey) throw new Error('SerpAPI key is required');
    this.apiKey = apiKey;
    this.endpoint = endpoint;
    this.name = 'serpapi';
    this.sourceType = 'search_engine';
    this.status = initialCapability(true);
  }

  async search(query, options = {}) {
    const stopped = upstreamStop(options);
    if (stopped) throw stopped;
    const url = new URL(this.endpoint);
    url.searchParams.set('engine', 'google');
    url.searchParams.set('q', query);
    url.searchParams.set('api_key', this.apiKey);
    url.searchParams.set('num', String(Math.max(1, Math.min(10, Number(options.limit) || 5))));
    if (options.language) url.searchParams.set('hl', options.language);
    if (options.country) url.searchParams.set('gl', options.country.toLowerCase());
    const denied = options.beforeSearchRequest?.();
    if (denied) throw stopError(denied);
    const active = createOperationContext(options, 20000);
    let response;
    try {
      response = await fetch(url, { signal: active.signal, ...(options.beforeSearchRequest ? { redirect: 'error' } : {}) });
      if (options.beforeSearchRequest) active.checkDeadline();
      if (!response.ok) {
        const state = httpFailureState(response.status);
        const code = state === 'rate_limited' ? 'SERPAPI_RATE_LIMITED' : 'SERPAPI_HTTP_ERROR';
        active.abort();
        throw searchError(code, 'SerpAPI 请求失败（HTTP ' + response.status + '）。', state, response.status);
      }
      const payload = await response.json().catch((error) => {
        if (error instanceof SyntaxError) return null;
        throw error;
      });
      if (options.beforeSearchRequest) active.checkDeadline();
      const { results, warning } = readOrganicResults(payload, response.status);
      options.onResultCount?.(Array.isArray(payload?.organic_results) ? payload.organic_results.length : results.length, response.status);
      this.status = checkedCapability(warning?.capabilityState || 'ready', response.status);
      if (warning) options.onWarning?.(warning);
      return results;
    } catch (error) {
      const cause = active.signal.aborted ? active.signal.reason : error;
      if (isRunStop(cause)) {
        const capabilityState = response && !response.ok ? httpFailureState(response.status)
          : cause.code === 'deadline_exceeded' ? 'timeout' : 'error';
        this.status = checkedCapability(capabilityState, response?.status);
        throw searchError(cause.code, 'Search stopped.', capabilityState, response?.status);
      }
      const failure = error instanceof SerpApiError ? error
        : cause?.name === 'TimeoutError' ? searchError('SERPAPI_TIMEOUT', 'SerpAPI 请求超时。', 'timeout', response?.status)
        : searchError('SERPAPI_CONNECTION_ERROR', '无法连接 SerpAPI。');
      this.status = checkedCapability(failure.capabilityState, failure.httpStatus);
      throw failure;
    } finally {
      active.dispose();
    }
  }
}

function readOrganicResults(payload, httpStatus) {
  const status = payload?.search_metadata?.status;
  const organicResults = payload?.organic_results;
  const message = payload?.error;
  // SerpApi documents this error field on successful, fully empty searches.
  const confirmedEmpty = status === 'Success'
    && payload?.search_information?.organic_results_state === 'Fully empty'
    && (organicResults === undefined || (Array.isArray(organicResults) && !organicResults.length));
  if (confirmedEmpty && (!message || message === "Google hasn't returned any results for this query.")) return { results: [] };

  if (message || (status && status !== 'Success')) {
    if (typeof message === 'string' && /rate limit|too many requests|run out of searches|quota|search limit/i.test(message)) {
      throw searchError('SERPAPI_RATE_LIMITED', 'SerpAPI 搜索额度耗尽或触发限流。', 'rate_limited', httpStatus);
    }
    if (typeof message === 'string' && /invalid api key|api key is invalid|unauthorized/i.test(message)) {
      throw searchError('SERPAPI_AUTH_ERROR', 'SerpAPI 拒绝了搜索凭证。', 'error', httpStatus);
    }
    throw searchError('SERPAPI_BUSINESS_ERROR', 'SerpAPI 返回业务错误（HTTP ' + httpStatus + '）。', 'error', httpStatus);
  }
  if (Array.isArray(organicResults)) {
    const valid = organicResults.filter((item) => isOrganicLink(item?.link));
    if (valid.length || !organicResults.length) {
      return {
        results: valid.map((item) => ({ title: item.title, url: item.link, snippet: item.snippet })),
        warning: valid.length < organicResults.length
          ? searchError('SERPAPI_INVALID_RESULT', 'SerpAPI 的部分结果缺少有效链接，已保留可用结果。', 'error', httpStatus)
          : null
      };
    }
  }
  throw searchError('SERPAPI_INVALID_RESPONSE', 'SerpAPI 返回的搜索结果格式无效。', 'error', httpStatus);
}

function isOrganicLink(value) {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value.trim())) return false;
  try {
    return new URL(value).hostname.includes('.');
  } catch {
    return false;
  }
}

class SerpApiError extends Error {}

function searchError(code, message, capabilityState = 'error', httpStatus = null) {
  return Object.assign(new SerpApiError(message), { code, capabilityState, httpStatus });
}

