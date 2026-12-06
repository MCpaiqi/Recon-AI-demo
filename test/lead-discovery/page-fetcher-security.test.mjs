import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { HttpPageFetcher } from '../../src/lead-discovery/acquisition/page-fetcher.js';

const fetcher = new HttpPageFetcher();

await assert.rejects(() => fetcher.fetch('http://127.0.0.1:3000/private'), /private network/i);
await assert.rejects(() => fetcher.fetch('http://localhost:3000/private'), /private network/i);
await assert.rejects(() => fetcher.fetch('http://[ff02::1]/private'), /private network/i);
await assert.rejects(() => fetcher.fetch('http://[fec0::1]/private'), /private network/i);
await assert.rejects(() => fetcher.fetch('file:///etc/passwd'), /HTTP or HTTPS/i);

const fakeIpLookup = async () => [{ address: '198.18.0.42', family: 4 }];
await assert.rejects(
  () => new HttpPageFetcher({ dnsLookup: fakeIpLookup }).fetch('https://example.com/company'),
  /private network/i,
  'benchmark-network addresses must remain blocked unless TUN fake-IP support is explicitly enabled'
);

let fakeIpRequestedAddress = null;
const fakeIpFetcher = new HttpPageFetcher({
  allowTunFakeIp: true,
  dnsLookup: fakeIpLookup,
  request: async (_url, options) => {
    fakeIpRequestedAddress = options.address.address;
    const response = Readable.from(['<html>company reached through TUN fake IP</html>']);
    response.statusCode = 200;
    response.headers = { 'content-type': 'text/html' };
    return response;
  }
});
await fakeIpFetcher.fetch('https://example.com/company');
assert.equal(fakeIpRequestedAddress, '198.18.0.42');

await assert.rejects(
  () => new HttpPageFetcher({ allowTunFakeIp: true }).fetch('http://198.18.0.42/private'),
  /private network/i,
  'TUN compatibility must not allow direct requests to literal benchmark-network addresses'
);

await assert.rejects(
  () => new HttpPageFetcher({
    allowTunFakeIp: true,
    dnsLookup: async () => [{ address: '192.168.1.20', family: 4 }]
  }).fetch('https://internal.example/company'),
  /private network/i,
  'enabling TUN fake-IP support must not allow ordinary private-network ranges'
);

let dnsCalls = 0;
let requestedAddress = null;
const pinnedFetcher = new HttpPageFetcher({
  dnsLookup: async () => {
    dnsCalls += 1;
    return dnsCalls === 1
      ? [{ address: '93.184.216.34', family: 4 }]
      : [{ address: '127.0.0.1', family: 4 }];
  },
  request: async (_url, options) => {
    requestedAddress = options.address.address;
    const response = Readable.from(['<html>public company</html>']);
    response.statusCode = 200;
    response.headers = { 'content-type': 'text/html' };
    return response;
  }
});
await pinnedFetcher.fetch('https://example.com/company');
assert.equal(dnsCalls, 1, 'DNS must be resolved once per request and not again by the transport');
assert.equal(requestedAddress, '93.184.216.34', 'the validated public address must be pinned for the connection');

console.log('lead discovery page fetcher security: pass');
