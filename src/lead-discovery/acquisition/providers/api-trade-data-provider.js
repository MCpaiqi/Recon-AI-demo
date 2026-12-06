import dns from 'node:dns/promises';
import https from 'node:https';
import net from 'node:net';
import { createProviderResponse, normalizeTradeDataQuery, TradeDataProviderError } from '../trade-data-provider.js';
import { createOperationContext, isRunStop, readAbortableResponse, upstreamStop, waitForSignal } from '../../../providers/operation-context.js';

export class ApiTradeDataProvider {
  honorsDiscoverySignal = true;

  constructor({
    name = 'api-trade-data', endpoint = '', apiKey = '', timeoutMs = 15000, retry = 1,
    maxResponseBytes = 2 * 1024 * 1024, maxRedirects = 2, pagination = {},
    responseMapper = defaultResponseMapper, transport = secureJsonTransport, reliability = 0.85,
    dnsLookup = dns.lookup, allowedHosts = []
  } = {}) {
    this.name = name;
    this.endpoint = endpoint;
    this.apiKey = apiKey;
    this.timeoutMs = Math.max(1, Math.min(60000, Number(timeoutMs) || 15000));
    this.retry = Math.max(0, Math.min(3, Number(retry) || 0));
    this.maxResponseBytes = Math.max(1024, Math.min(10 * 1024 * 1024, Number(maxResponseBytes) || 2 * 1024 * 1024));
    this.maxRedirects = Math.max(0, Math.min(5, Number(maxRedirects) || 0));
    this.pagination = { maxPages: Math.max(1, Math.min(20, Number(pagination.maxPages) || 1)) };
    this.responseMapper = responseMapper;
    this.transport = transport;
    this.dnsLookup = dnsLookup;
    this.allowedHosts = new Set((Array.isArray(allowedHosts) ? allowedHosts : []).map(normalizeHostname).filter(Boolean));
    this.metadata = { provider: name, sourceType: 'api', reliability: Math.max(0, Math.min(1, reliability)) };
  }

  async searchImporters(input, context) {
    const query = normalizeTradeDataQuery(input);
    if (!this.endpoint || !this.apiKey) return this.unavailable(query);
    const endpoint = validateEndpoint(this.endpoint);
    this.allowedHosts.add(normalizeHostname(endpoint.hostname));
    const results = [];
    let total = null;
    let nextPage = 1;
    let httpStatus = null;
    let pageFailure;

    for (let pageCount = 0; pageCount < this.pagination.maxPages && nextPage !== null; pageCount += 1) {
      const url = createQueryUrl(endpoint, query, nextPage);
      let response;
      try {
        response = await this.executeWithRetry({
          url,
          headers: { accept: 'application/json', authorization: `Bearer ${this.apiKey}` }
        }, context);
        const body = validateTransportBody(response?.body, this.maxResponseBytes);
        const mapped = this.responseMapper(body, { query, page: nextPage, response });
        if (!mapped || !Array.isArray(mapped.results)) {
          throw new TradeDataProviderError('TRADE_DATA_RESPONSE_INVALID', 'Trade Data response mapper must return a results array');
        }
        httpStatus = response.status ?? httpStatus;
        results.push(...mapped.results.slice(0, Math.max(0, query.limit - results.length)));
        if (Number.isFinite(Number(mapped.total))) total = Number(mapped.total);
        nextPage = mapped.nextPage === null || mapped.nextPage === undefined || results.length >= query.limit
          ? null
          : mapped.nextPage;
      } catch (error) {
        const failure = normalizeApiError(error);
        failure.status ??= response?.status;
        if (!results.length) throw failure;
        pageFailure = { code: failure.code, message: failure.message, httpStatus: failure.status ?? null };
        break;
      }
    }

    return createProviderResponse({
      results,
      provider: this.name,
      sourceType: 'api',
      reliability: this.metadata.reliability,
      query,
      total,
      hasMore: nextPage !== null,
      reason: pageFailure?.code,
      metadata: { httpStatus, ...(pageFailure && { pageFailure }) }
    });
  }

  unavailable(query) {
    return createProviderResponse({
      status: 'unavailable',
      reason: 'TRADE_DATA_PROVIDER_NOT_CONFIGURED',
      results: [],
      provider: this.name,
      sourceType: 'api',
      reliability: this.metadata.reliability,
      query
    });
  }

  async executeWithRetry(request, context) {
    let lastError;
    for (let attempt = 0; attempt <= this.retry; attempt += 1) {
      const stopped = upstreamStop(context);
      if (stopped) throw normalizeApiError(stopped);
      const active = createOperationContext(context, this.timeoutMs,
        () => new TradeDataProviderError('TRADE_DATA_TIMEOUT', 'Trade Data request timed out'));
      try {
        const invoke = () => this.transport({
          ...request,
          signal: active.signal,
          checkDeadline: active.checkDeadline,
          timeoutMs: Math.max(1, active.timeoutMs),
          maxResponseBytes: this.maxResponseBytes,
          maxRedirects: this.maxRedirects,
          allowedHosts: this.allowedHosts,
          dnsLookup: this.dnsLookup
        });
        return await (this.transport === secureJsonTransport ? invoke() : waitForSignal(active.signal, invoke));
      } catch (error) {
        lastError = normalizeApiError(error);
        if (!isRetryable(lastError) || attempt === this.retry) throw lastError;
      } finally {
        active.dispose();
      }
    }
    throw lastError;
  }
}

function createQueryUrl(endpoint, query, page) {
  const url = new URL(endpoint.href);
  url.searchParams.set('country', query.country);
  if (query.hsCodes.length) url.searchParams.set('hsCodes', query.hsCodes.join(','));
  if (query.productKeywords.length) url.searchParams.set('productKeywords', query.productKeywords.join(','));
  if (query.dateRange?.from) url.searchParams.set('dateFrom', query.dateRange.from);
  if (query.dateRange?.to) url.searchParams.set('dateTo', query.dateRange.to);
  url.searchParams.set('limit', String(query.limit));
  url.searchParams.set('page', String(page));
  return url;
}

function validateEndpoint(value) {
  let url;
  try { url = new URL(value); } catch { throw new TradeDataProviderError('TRADE_DATA_ENDPOINT_INVALID', 'Trade Data endpoint is invalid'); }
  if (url.protocol !== 'https:') throw new TradeDataProviderError('TRADE_DATA_ENDPOINT_INVALID', 'Trade Data endpoint must use HTTPS');
  const hostname = normalizeHostname(url.hostname);
  if (!hostname || hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local') || isPrivateAddress(hostname)) {
    throw new TradeDataProviderError('TRADE_DATA_ENDPOINT_PRIVATE', 'Trade Data endpoint must not use a private network address');
  }
  url.username = '';
  url.password = '';
  url.hash = '';
  return url;
}

async function secureJsonTransport({ url, headers, timeoutMs, maxResponseBytes, maxRedirects, allowedHosts, dnsLookup, signal, checkDeadline }) {
  let currentUrl = validateEndpoint(url);
  for (let redirectCount = 0; redirectCount <= maxRedirects; redirectCount += 1) {
    const hostname = normalizeHostname(currentUrl.hostname);
    if (!allowedHosts.has(hostname)) throw new TradeDataProviderError('TRADE_DATA_REDIRECT_BLOCKED', 'Trade Data redirect hostname is not allowed');
    checkDeadline();
    const address = await waitForSignal(signal, () => resolvePublicAddress(hostname, dnsLookup));
    checkDeadline();
    const response = await waitForSignal(signal, () => requestPinnedJson(currentUrl, { address, headers, timeoutMs, signal }),
      (late) => late?.destroy?.());
    const status = Number(response.statusCode || 0);
    try {
      checkDeadline();
      if ([301, 302, 303, 307, 308].includes(status)) {
        const location = headerValue(response.headers, 'location');
        response.destroy();
        if (!location || redirectCount === maxRedirects) {
          throw new TradeDataProviderError('TRADE_DATA_REDIRECT_LIMIT', 'Trade Data endpoint exceeded redirect limit');
        }
        currentUrl = validateEndpoint(new URL(location, currentUrl));
        continue;
      }
      if (status < 200 || status >= 300) {
        throw new TradeDataProviderError('TRADE_DATA_HTTP_ERROR', `Trade Data provider returned HTTP ${status}`);
      }
      const contentLength = Number(headerValue(response.headers, 'content-length') || 0);
      if (contentLength > maxResponseBytes) {
        throw new TradeDataProviderError('TRADE_DATA_RESPONSE_TOO_LARGE', 'Trade Data response exceeds size limit');
      }
      const contentType = headerValue(response.headers, 'content-type') || '';
      if (contentType && !/^application\/(?:[a-z0-9.+-]*\+)?json\b/i.test(contentType)) {
        throw new TradeDataProviderError('TRADE_DATA_RESPONSE_INVALID', 'Trade Data response is not JSON');
      }
      const text = await readAbortableResponse(response, signal, () => readLimitedText(response, maxResponseBytes));
      checkDeadline();
      return { status, headers: response.headers, body: parseJson(text) };
    } catch (error) {
      response.destroy();
      const failure = isRunStop(error) ? new TradeDataProviderError(error.code, 'Trade Data request stopped.') : normalizeApiError(error);
      failure.status ??= status;
      throw failure;
    }
  }
  throw new TradeDataProviderError('TRADE_DATA_REDIRECT_LIMIT', 'Trade Data endpoint exceeded redirect limit');
}

async function resolvePublicAddress(hostname, dnsLookup) {
  const family = net.isIP(hostname);
  const addresses = family ? [{ address: hostname, family }] : await dnsLookup(hostname, { all: true, verbatim: true });
  if (!addresses.length || addresses.some(({ address }) => isPrivateAddress(address))) {
    throw new TradeDataProviderError('TRADE_DATA_ENDPOINT_PRIVATE', 'Trade Data endpoint resolves to a private network address');
  }
  return addresses[0];
}

function requestPinnedJson(url, { address, headers, timeoutMs, signal }) {
  return new Promise((resolve, reject) => {
    const request = https.request(url, {
      method: 'GET',
      headers: { ...headers, 'user-agent': 'ReconAI-TradeData/1.0' },
      servername: url.hostname,
      lookup(_hostname, options, callback) {
        if (options?.all) callback(null, [address]);
        else callback(null, address.address, address.family || net.isIP(address.address));
      }
    }, resolve);
    const abort = () => request.destroy(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    request.once('close', () => signal.removeEventListener('abort', abort));
    request.setTimeout(timeoutMs, () => request.destroy(new TradeDataProviderError('TRADE_DATA_TIMEOUT', 'Trade Data request timed out')));
    request.once('error', reject);
    if (signal.aborted) abort();
    else request.end();
  });
}

async function readLimitedText(response, maxBytes) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response) {
    const buffer = Buffer.from(chunk);
    size += buffer.length;
    if (size > maxBytes) {
      response.destroy();
      throw new TradeDataProviderError('TRADE_DATA_RESPONSE_TOO_LARGE', 'Trade Data response exceeds size limit');
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function validateJsonBody(body) {
  if (typeof body === 'string') return parseJson(body);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new TradeDataProviderError('TRADE_DATA_RESPONSE_INVALID', 'Trade Data response must be a JSON object');
  }
  return body;
}

function validateTransportBody(body, maxBytes) {
  if (typeof body === 'string' && Buffer.byteLength(body, 'utf8') > maxBytes) {
    throw new TradeDataProviderError('TRADE_DATA_RESPONSE_TOO_LARGE', 'Trade Data response exceeds size limit');
  }
  if (body && typeof body === 'object') {
    let serialized;
    try { serialized = JSON.stringify(body); } catch {
      throw new TradeDataProviderError('TRADE_DATA_RESPONSE_INVALID', 'Trade Data response must be valid JSON');
    }
    if (Buffer.byteLength(serialized, 'utf8') > maxBytes) {
      throw new TradeDataProviderError('TRADE_DATA_RESPONSE_TOO_LARGE', 'Trade Data response exceeds size limit');
    }
  }
  return validateJsonBody(body);
}

function parseJson(text) {
  try {
    const value = JSON.parse(text);
    return validateJsonBody(value);
  } catch (error) {
    if (error instanceof TradeDataProviderError) throw error;
    throw new TradeDataProviderError('TRADE_DATA_RESPONSE_INVALID', 'Trade Data response contains invalid JSON');
  }
}

function defaultResponseMapper(body) {
  if (body?.error) throw new TradeDataProviderError('TRADE_DATA_BUSINESS_ERROR', '贸易数据服务返回业务错误。');
  if (!Array.isArray(body?.results)) {
    throw new TradeDataProviderError('TRADE_DATA_RESPONSE_INVALID', '贸易数据响应缺少有效的记录列表。');
  }
  return {
    results: body.results,
    nextPage: body.nextPage ?? null,
    total: body.total ?? null
  };
}

function normalizeApiError(error) {
  if (error instanceof TradeDataProviderError) return error;
  if (isRunStop(error)) return new TradeDataProviderError(error.code, 'Trade Data request stopped.');
  const normalized = new TradeDataProviderError('TRADE_DATA_PROVIDER_ERROR', 'Trade Data Provider request failed', { cause: error });
  return normalized;
}

function isRetryable(error) {
  return error.code === 'TRADE_DATA_TIMEOUT'
    || error.code === 'TRADE_DATA_PROVIDER_ERROR'
    || (error.code === 'TRADE_DATA_HTTP_ERROR' && (error.status === 429 || error.status >= 500));
}

function isPrivateAddress(value) {
  const address = normalizeHostname(value).split('%')[0];
  if (address.startsWith('::ffff:')) return isPrivateAddress(address.slice(7));
  if (net.isIP(address) === 4) {
    const [a, b] = address.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224
      || (a === 100 && b >= 64 && b <= 127)
      || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168)
      || (a === 198 && (b === 18 || b === 19));
  }
  if (net.isIP(address) === 6) {
    return address === '::' || address === '::1' || address.startsWith('fc') || address.startsWith('fd')
      || /^fe[89ab]/.test(address) || /^fe[c-f]/.test(address) || address.startsWith('ff') || address.startsWith('2001:db8:');
  }
  return false;
}

function normalizeHostname(value) {
  return String(value || '').toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '');
}

function headerValue(headers, name) {
  const value = headers?.[name];
  return Array.isArray(value) ? value[0] : value;
}
