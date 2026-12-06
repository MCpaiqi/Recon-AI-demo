import { lookup } from 'node:dns/promises';
import { request as httpsRequest } from 'node:https';
import { resolvePublicAddress } from '../lead-discovery/acquisition/page-fetcher.js';
import { waitForSignal } from '../providers/operation-context.js';
import { buildTradeRequest, createAnnualTradeQuery, createTradeQuery, describeDataset } from './contract.js';
import { maxResponseBytes } from './decimal.js';

const officialHost = 'comtradeapi.un.org';
const approvedPaths = new Map(Object.entries(describeDataset().paths).map(([kind, pathname]) => [pathname, kind]));

export function transportError(code) {
  return Object.assign(new Error(code), { code });
}

export async function requestTradeData({ url, method, headers, signal }) {
  const target = new URL(url);
  if (method !== 'GET' || target.origin !== 'https://' + officialHost ||
    target.username || target.password || target.hash || !approvedPaths.has(target.pathname) ||
    process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') throw transportError('security_blocked');
  const country = { 704: 'VN', 682: 'SA' }[target.searchParams.get('reporterCode')];
  const kind = approvedPaths.get(target.pathname);
  try {
    const partner = target.searchParams.get('partnerCode') ?? undefined;
    const year = Number(target.searchParams.get('period'));
    // Reconstruct the entire allowlisted URL, including duplicate and unexpected parameters.
    const query = year === 2024 && [undefined, '0', '156'].includes(partner)
      ? createTradeQuery({ country, partner })
      : createAnnualTradeQuery({ year, mode: !partner ? null : partner === 'all' ? 'all_detail' : 'explicit',
        partners: partner && partner !== 'all' ? partner.split(',') : undefined });
    if (buildTradeRequest(kind, query).url !== url) throw transportError('security_blocked');
  } catch {
    throw transportError('security_blocked');
  }
  let pinned;
  try {
    pinned = await waitForSignal(signal, () => resolvePublicAddress(officialHost, lookup, false));
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    if (typeof error?.code === 'string') throw transportError('transport_error');
    throw transportError('security_blocked');
  }
  return new Promise((resolve, reject) => {
    const request = httpsRequest(target, {
      method, headers, signal, agent: false, servername: officialHost, rejectUnauthorized: true,
      lookup(_hostname, options, callback) {
        if (options?.all) callback(null, [pinned]);
        else callback(null, pinned.address, pinned.family);
      }
    }, resolve);
    request.once('error', reject);
    request.end();
  });
}

export function responseHeader(response, name) {
  const value = response.headers?.[name];
  return typeof value === 'string' ? value : null;
}

export async function readTradeBody(response) {
  const length = responseHeader(response, 'content-length');
  if (length && /^\d{1,20}$/.test(length) && BigInt(length) > BigInt(maxResponseBytes)) {
    throw transportError('response_too_large');
  }
  const encoding = responseHeader(response, 'content-encoding');
  if (encoding !== null && encoding.toLowerCase() !== 'identity') throw transportError('unsupported_encoding');
  if (!/^application\/(?:[a-z0-9.+-]+\+)?json(?:[ \t]*;|$)/i.test(responseHeader(response, 'content-type') ?? '')) {
    throw transportError('invalid_response');
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > maxResponseBytes) throw transportError('response_too_large');
    chunks.push(buffer);
  }
  if (response.complete === false) throw transportError('transport_error');
  return Buffer.concat(chunks, bytes);
}

export function retryAfter(response, now = Date.now()) {
  const value = responseHeader(response, 'retry-after');
  if (value === null || value.length > 64 || /[\r\n]/.test(value)) return null;
  if (/^[0-9]{1,10}$/.test(value)) return { seconds: Number(value), at: null };
  if (!/^[A-Z][a-z]{2}, \d\d [A-Z][a-z]{2} \d{4} \d\d:\d\d:\d\d GMT$/.test(value)) return null;
  const at = Date.parse(value);
  if (!Number.isFinite(at)) return null;
  return { seconds: Math.max(0, Math.ceil((at - now) / 1000)), at: new Date(at).toISOString() };
}
