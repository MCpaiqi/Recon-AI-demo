import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';

const upstream = new URL(process.env.RECON_MARKET_TEST_UPSTREAM);
if (upstream.protocol !== 'http:' || upstream.hostname !== '127.0.0.1') throw new Error('Market fixtures require a loopback upstream');
const domains = new Set(['market-statistics.invalid', 'market-channels.invalid']);
const realFetch = globalThis.fetch;
globalThis.fetch = (target, options) => {
  const url = new URL(target);
  if (url.hostname === 'serpapi.com') return realFetch(new URL('/search' + url.search, upstream), options);
  if (url.origin === upstream.origin && url.pathname.startsWith('/v1/')) return realFetch(url, options);
  throw new Error('Unexpected market fixture fetch');
};
dns.lookup = async (host) => {
  if (!domains.has(host)) throw new Error('Unexpected market fixture DNS lookup');
  return [{ address: '93.184.216.34', family: 4 }];
};
https.request = (target, _options, callback) => {
  const url = new URL(target);
  if (!domains.has(url.hostname) || !url.pathname.startsWith('/pages/')) throw new Error('Unexpected market fixture page request');
  return http.request(new URL(url.pathname, upstream), { headers: { 'X-Fixture-Host': url.hostname } }, callback);
};
process.env.RECON_EVIDENCE_FIXTURE = '1';
await import('../../server.js');
