import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { checkedCapability, httpFailureState, initialCapability } from '../../../providers/capability-state.js';
import { createOperationContext, isRunStop, stopError, upstreamStop } from '../../../providers/operation-context.js';

export class SerpApiSearchProvider {
  honorsDiscoverySignal = true;
  tracksSearchTransport = true;

  constructor({ apiKey, endpoint = 'https://serpapi.com/search.json', cacheTtlMs = 0, cacheFile = null, clock = Date.now } = {}) {
    if (!apiKey) throw new Error('SerpAPI key is required');
    this.apiKey = apiKey;
    this.endpoint = endpoint;
    this.name = 'serpapi';
    this.sourceType = 'search_engine';
    this.status = initialCapability(true);
    this.cacheTtlMs = Number.isFinite(Number(cacheTtlMs)) && Number(cacheTtlMs) > 0 ? Math.floor(Number(cacheTtlMs)) : 0;
    this.cacheFile = cacheFile ? path.resolve(cacheFile) : null;
    this.clock = typeof clock === 'function' ? clock : Date.now;
    this.cacheEntries = new Map();
    this.cacheLoaded = false;
    this.cacheWriteChain = Promise.resolve();
  }

  async search(query, options = {}) {
    const stopped = upstreamStop(options);
    if (stopped) throw stopped;
    const limit = Math.max(1, Math.min(10, Number(options.limit) || 5));
    const language = options.language ? String(options.language).trim().toLowerCase() : '';
    const country = options.country ? String(options.country).trim().toLowerCase() : '';
    const cacheKey = this.cacheTtlMs > 0
      ? buildCacheKey({ endpoint: this.endpoint, query, country, language, limit })
      : null;

    if (cacheKey && !options.bypassCache) {
      const cached = await this.readCache(cacheKey);
      if (cached) {
        options.onResultCount?.(cached.resultCount, cached.httpStatus);
        this.status = checkedCapability('ready', cached.httpStatus);
        return cached.results.map((item) => ({ ...item }));
      }
    }

    const url = new URL(this.endpoint);
    url.searchParams.set('engine', 'google');
    url.searchParams.set('q', query);
    url.searchParams.set('api_key', this.apiKey);
    url.searchParams.set('num', String(limit));
    if (options.language) url.searchParams.set('hl', options.language);
    if (country) url.searchParams.set('gl', country);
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
      const resultCount = Array.isArray(payload?.organic_results) ? payload.organic_results.length : results.length;
      options.onResultCount?.(resultCount, response.status);
      this.status = checkedCapability(warning?.capabilityState || 'ready', response.status);
      if (warning) options.onWarning?.(warning);
      if (cacheKey && !warning) {
        const now = this.clock();
        const retrievedAt = new Date(now).toISOString();
        const stamped = results.map((item) => ({ ...item, retrievedAt }));
        await this.writeCache(cacheKey, {
          query: normalizeCacheQuery(query),
          country,
          language,
          limit,
          cachedAt: now,
          retrievedAt,
          httpStatus: response.status,
          resultCount,
          results: stamped
        });
        return stamped.map((item) => ({ ...item }));
      }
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

  async ensureCacheLoaded() {
    if (this.cacheLoaded) return;
    this.cacheLoaded = true;
    if (!this.cacheFile) return;
    try {
      const raw = await fs.readFile(this.cacheFile, 'utf8');
      const parsed = JSON.parse(raw);
      const entries = parsed?.entries && typeof parsed.entries === 'object' ? parsed.entries : {};
      const now = this.clock();
      for (const [key, entry] of Object.entries(entries)) {
        if (isValidCacheEntry(entry) && now - entry.cachedAt < this.cacheTtlMs) {
          this.cacheEntries.set(key, entry);
        }
      }
    } catch {
      // Missing or unreadable cache falls back cleanly to live requests.
    }
  }

  async readCache(cacheKey) {
    await this.ensureCacheLoaded();
    const entry = this.cacheEntries.get(cacheKey);
    if (!entry) return null;
    if (this.clock() - entry.cachedAt >= this.cacheTtlMs) {
      this.cacheEntries.delete(cacheKey);
      return null;
    }
    return entry;
  }

  async writeCache(cacheKey, entry) {
    await this.ensureCacheLoaded();
    const now = this.clock();
    for (const [key, existing] of this.cacheEntries.entries()) {
      if (now - existing.cachedAt >= this.cacheTtlMs) this.cacheEntries.delete(key);
    }
    this.cacheEntries.set(cacheKey, entry);
    if (!this.cacheFile) return;
    const snapshot = JSON.stringify({
      version: 1,
      updatedAt: new Date(now).toISOString(),
      entries: Object.fromEntries(this.cacheEntries)
    }, null, 2);
    this.cacheWriteChain = this.cacheWriteChain.then(async () => {
      try {
        await fs.mkdir(path.dirname(this.cacheFile), { recursive: true });
        const tmpFile = `${this.cacheFile}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
        await fs.writeFile(tmpFile, snapshot, 'utf8');
        await fs.rename(tmpFile, this.cacheFile);
      } catch {
        // Disk cache write failure should never fail a completed search.
      }
    });
    await this.cacheWriteChain;
  }
}

function normalizeCacheQuery(query) {
  return String(query || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

function buildCacheKey({ endpoint, query, country, language, limit }) {
  const payload = JSON.stringify({
    endpoint: String(endpoint || '').trim(),
    query: normalizeCacheQuery(query),
    country,
    language,
    limit
  });
  return crypto.createHash('sha256').update(payload).digest('hex');
}

function isValidCacheEntry(entry) {
  return Boolean(
    entry
    && typeof entry === 'object'
    && Number.isFinite(entry.cachedAt)
    && Number.isSafeInteger(entry.resultCount)
    && entry.resultCount >= 0
    && Number.isInteger(entry.httpStatus)
    && Array.isArray(entry.results)
  );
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

