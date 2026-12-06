import assert from 'node:assert/strict';
import test from 'node:test';
import { Readable } from 'node:stream';
import { HttpPageFetcher } from '../../src/lead-discovery/acquisition/page-fetcher.js';

const entry = 'https://www.example.com/products';
const destination = 'https://trade.example.com/kitchen';
const lookup = async () => [{ address: '93.184.216.34', family: 4 }];

function response(statusCode, headers, body = '') {
  return Object.assign(Readable.from([body]), { statusCode, headers });
}

test('the page transport gate runs before each actual HTTP hop and can stop a redirect', async () => {
  const trace = [];
  const fetcher = new HttpPageFetcher({
    dnsLookup: lookup,
    beforeTransport({ url }) {
      trace.push(['reserve', url]);
      if (url === destination) throw Object.assign(new Error('No remaining transport allowance'), { code: 'h3_transport_denied' });
      return true;
    },
    request: async (url) => {
      trace.push(['request', url.href]);
      return response(302, { location: destination });
    }
  });
  await assert.rejects(() => fetcher.fetch(entry), { code: 'h3_transport_denied' });
  assert.deepEqual(trace, [['reserve', entry], ['request', entry], ['reserve', destination]]);
});

test('address security and deadline checks take precedence over a page send', async () => {
  const blocked = new HttpPageFetcher({
    dnsLookup: async () => [{ address: '198.18.0.42', family: 4 }],
    beforeTransport: () => assert.fail('DNS must pass before reserving a transport'),
    request: () => assert.fail('DNS failure must prevent the request')
  });
  await assert.rejects(() => blocked.fetch(entry), /private network/i);

  let now = 100;
  const expired = new HttpPageFetcher({
    dnsLookup: lookup,
    beforeTransport: () => { now = 200; return true; },
    request: () => assert.fail('the clock exceeded the deadline during pre-send work')
  });
  await assert.rejects(() => expired.fetch(entry, { deadlineAt: 150, clock: () => now }), { code: 'deadline_exceeded' });

  const unconfirmed = new HttpPageFetcher({
    dnsLookup: lookup,
    beforeTransport: () => undefined,
    request: () => assert.fail('an approval callback must confirm the reservation')
  });
  await assert.rejects(() => unconfirmed.fetch(entry), { code: 'PAGE_TRANSPORT_DENIED' });
});
