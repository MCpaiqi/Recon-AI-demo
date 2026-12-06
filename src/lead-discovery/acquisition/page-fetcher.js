import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { createOperationContext, readAbortableResponse, waitForSignal } from '../../providers/operation-context.js';
import { createPageScheduler } from './page-scheduler.js';
import { documentKey } from './search-runner.js';

const responseTimeouts = new WeakMap();

export class HttpPageFetcher {
  managesPageRequests = true;
  tracksPageTransport = true;

  constructor({
    timeoutMs = 15000,
    maxBytes = 1024 * 1024,
    maxRedirects = 5,
    allowTunFakeIp = false,
    dnsLookup = dns.lookup,
    beforeTransport,
    request = requestPinnedPage
  } = {}) {
    this.timeoutMs = timeoutMs;
    this.maxBytes = maxBytes;
    this.maxRedirects = maxRedirects;
    this.allowTunFakeIp = Boolean(allowTunFakeIp);
    this.dnsLookup = dnsLookup;
    this.beforeTransport = beforeTransport;
    this.request = request;
  }

  async fetch(url, options = {}) {
    let currentUrl = new URL(url);
    const { budget, pageScheduler, pageHops } = options;
    const ownScheduler = budget && !pageScheduler ? createPageScheduler(budget) : null;
    const scheduler = pageScheduler || ownScheduler;
    const context = budget?.context || options;
    const visited = new Set();
    try {
      for (let redirectCount = 0; redirectCount <= this.maxRedirects; redirectCount += 1) {
        const hostname = publicTarget(currentUrl);
        const key = documentKey(currentUrl.href);
        visited.add(key);
        let hop = pageHops?.get(key);
        if (!hop) {
          const request = (beforeTransport) => this.#fetchHop(currentUrl, hostname, context, beforeTransport);
          hop = scheduler ? scheduler.run(currentUrl, request) : request();
          pageHops?.set(key, hop);
        }
        const result = await hop;
        if (!result.redirect) return result;
        if (redirectCount === this.maxRedirects || visited.has(documentKey(result.redirect.href))) {
          throw Object.assign(new Error('Company page exceeded redirect limit'), { code: 'PAGE_REDIRECT_LIMIT', status: result.status });
        }
        currentUrl = result.redirect;
      }
    } finally {
      ownScheduler?.dispose();
    }
  }

  async #fetchHop(url, hostname, context, beforeTransport) {
    const timeoutError = () => Object.assign(new Error('Company page fetch timed out'), { code: 'ETIMEDOUT', name: 'TimeoutError' });
    const active = createOperationContext(context, this.timeoutMs, timeoutError);
    let response;
    let status;
    try {
      const address = await waitForSignal(active.signal, () => resolvePublicAddress(hostname, this.dnsLookup, this.allowTunFakeIp));
      active.checkDeadline();
      response = await waitForSignal(active.signal,
        () => {
          beforeTransport?.();
          if (this.beforeTransport && this.beforeTransport({ url: url.href }) !== true) {
            throw Object.assign(new Error('Page HTTP transport was not approved'), { code: 'PAGE_TRANSPORT_DENIED' });
          }
          active.checkDeadline();
          return this.request(url, { address, timeoutMs: Math.max(1, active.timeoutMs), signal: active.signal });
        },
        (late) => late?.destroy?.());
      status = Number(response.statusCode || 0);
      active.checkDeadline();
      const location = [301, 302, 303, 307, 308].includes(status) && headerValue(response.headers, 'location');
      if (location) {
        response.destroy?.();
        return { redirect: new URL(location, url), status };
      }
      const contentLength = Number(headerValue(response.headers, 'content-length') || 0);
      if (contentLength > this.maxBytes) throw new Error('Company page exceeds fetch size limit');
      const contentType = headerValue(response.headers, 'content-type') || '';
      if (contentType && !/^(text\/html|text\/plain|application\/xhtml\+xml)/i.test(contentType)) {
        throw new Error('Company page is not an HTML document');
      }
      const html = await readAbortableResponse(response, active.signal, () => readLimitedText(response, this.maxBytes));
      active.checkDeadline();
      return { url: url.href, status, contentType, html, retrievedAt: new Date().toISOString() };
    } catch (cause) {
      response?.destroy?.();
      const error = responseTimeouts.get(response) || cause;
      if (!status) throw error;
      throw Object.assign(new Error(error?.message, { cause: error }), { code: error?.code, name: error?.name || 'Error', status });
    } finally {
      active.dispose();
    }
  }
}

export function publicTarget(url) {
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Company pages must use HTTP or HTTPS');
  if (url.username || url.password) throw new Error('Company page URL cannot contain credentials');
  const hostname = url.hostname.toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '');
  if (!hostname || hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local')
    || (net.isIP(hostname) && isPrivateAddress(hostname))) {
    throw new Error('Company page resolves to a private network address');
  }
  return hostname;
}

export async function resolvePublicAddress(hostname, dnsLookup, allowTunFakeIp) {
  const literalAddressFamily = net.isIP(hostname);
  const addresses = literalAddressFamily
    ? [{ address: hostname, family: literalAddressFamily }]
    : await dnsLookup(hostname, { all: true, verbatim: true });
  const allowResolvedTunFakeIp = allowTunFakeIp && !literalAddressFamily;
  if (!addresses.length || addresses.some(({ address }) => isPrivateAddress(address, {
    allowTunFakeIp: allowResolvedTunFakeIp
  }))) {
    throw new Error('Company page resolves to a private network address');
  }
  return { address: addresses[0].address, family: addresses[0].family || net.isIP(addresses[0].address) };
}

function requestPinnedPage(url, { address, timeoutMs, signal }) {
  return new Promise((resolve, reject) => {
    const client = url.protocol === 'https:' ? https : http;
    let activeResponse;
    const request = client.request(url, {
      method: 'GET',
      headers: { 'User-Agent': 'ReconAI-LeadDiscovery/1.0 (+public-business-research)' },
      servername: url.hostname,
      lookup(_hostname, options, callback) {
        if (options?.all) callback(null, [address]);
        else callback(null, address.address, address.family);
      }
    }, (response) => {
      activeResponse = response;
      resolve(response);
    });
    const abort = () => request.destroy(signal.reason);
    signal?.addEventListener('abort', abort, { once: true });
    request.once('close', () => signal?.removeEventListener('abort', abort));
    request.setTimeout(timeoutMs, () => {
      const error = Object.assign(new Error('Company page fetch timed out'), { code: 'ETIMEDOUT' });
      // IncomingMessage can report a plain reset when the timer fires after headers.
      if (activeResponse) responseTimeouts.set(activeResponse, error);
      request.destroy(error);
    });
    request.once('error', reject);
    if (signal?.aborted) abort();
    else request.end();
  });
}

function isPrivateAddress(value, { allowTunFakeIp = false } = {}) {
  const address = String(value || '').toLowerCase().split('%')[0];
  if (address.startsWith('::ffff:')) return isPrivateAddress(address.slice(7), { allowTunFakeIp });
  if (net.isIP(address) === 4) {
    const [a, b] = address.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224
      || (a === 100 && b >= 64 && b <= 127)
      || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168)
      || (!allowTunFakeIp && a === 198 && (b === 18 || b === 19));
  }
  if (net.isIP(address) === 6) {
    return address === '::' || address === '::1'
      || address.startsWith('fc') || address.startsWith('fd')
      || /^fe[89ab]/.test(address)
      || /^fe[c-f]/.test(address)
      || address.startsWith('ff')
      || address.startsWith('2001:db8:');
  }
  return true;
}

function headerValue(headers, name) {
  const value = headers?.[name];
  return Array.isArray(value) ? value[0] : value;
}

async function readLimitedText(response, maxBytes) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response) {
    const buffer = Buffer.from(chunk);
    size += buffer.length;
    if (size > maxBytes) {
      response.destroy?.();
      throw new Error('Company page exceeds fetch size limit');
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}
