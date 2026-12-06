import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMarketTradeAccess, handleMarketTradeRoute } from '../../src/http/market-trade-routes.js';

const reportId = 'd5c2f509-cfe5-4b7d-bcd3-cab93eaf135f';
const path = '/api/market-research/' + reportId + '/trade-statistics';
const token = 'a'.repeat(64);
const partnerReport = {
  id: reportId, input: { country: { code: 'SA' }, product: '不锈钢厨房水槽' }, evidenceOrigin: 'live'
};

function harness({ report = partnerReport, configured = true, broken = false } = {}) {
  let reads = 0;
  const access = createMarketTradeAccess(configured ? {
    RECON_TRADE_INTERNAL_TOKEN: token, RECON_TRADE_ARCHIVE_ROOT: process.cwd()
  } : {});
  const output = async (options = {}) => {
    const { url = path, method = 'GET', headers = {}, address = '127.0.0.1' } = options;
    const req = { url, method, socket: { remoteAddress: address, localPort: 3300 },
      headers: { host: '127.0.0.1:3300', ...headers } };
    let result;
    const handled = await handleMarketTradeRoute(req, {}, {
      reportRepository: { async getReport(id) { assert.equal(id, reportId); return report; } }, access,
      async loadInternal() { reads++; if (broken) throw new Error('private details'); return { mode: 'internal', marker: 'private' }; },
      sendJson(_res, status, body, headers) { result = { status, body, headers }; return true; }
    });
    return { handled, result };
  };
  return { output, reads: () => reads };
}

test('public trade projection is explicitly synthetic and bound to the requested saved report, without calling internal storage', async () => {
  const h = harness();
  const { result } = await h.output({ headers: { authorization: 'Bearer ' + token } });
  assert.equal(result.status, 200);
  assert.equal(result.body.statistics.mode, 'demo');
  assert.equal(result.body.statistics.reportId, reportId);
  assert.equal(result.body.statistics.context.productId, 'stainless_steel_kitchen_sink');
  assert.deepEqual(result.body.statistics.years.map((y) => [y.year, y.source]),
    [[2022, 'synthetic'], [2023, 'missing'], [2024, 'synthetic']]);
  assert.equal(result.body.statistics.years[1].world.value, null);
  assert.equal(result.body.statistics.years[0].sourceDetails, null);
  assert.equal(result.body.statistics.partners.httpStatus, null);
  assert.ok(!JSON.stringify(result.body).includes('private'));
  assert.equal(h.reads(), 0);
});

test('product, country, report identity and origin rules fail closed', async () => {
  for (const input of [{ product: '办公家具', country: { code: 'SA' } },
    { product: '不锈钢厨房水槽', country: { code: 'VN' } },
    { product: '不锈钢浴室水盆', country: { code: 'SA' } }]) {
    const h = harness({ report: { ...partnerReport, input } });
    assert.equal((await h.output()).result.body.statistics, null);
    assert.equal((await h.output({ url: path + '?mode=internal', headers: { authorization: 'Bearer ' + token } })).result.body.statistics, null);
    assert.equal(h.reads(), 0);
  }
  const mismatch = harness({ report: { ...partnerReport, id: 'wrong' } });
  assert.equal((await mismatch.output()).result.status, 404);
  const fixture = harness({ report: { ...partnerReport, evidenceOrigin: 'fixture' } });
  assert.equal((await fixture.output({ url: path + '?mode=internal', headers: { authorization: 'Bearer ' + token } })).result.body.statistics, null);
  assert.equal(fixture.reads(), 0);
});

test('internal access requires explicit mode, same origin, loopback and authorization; errors never fall back to demo', async () => {
  const h = harness();
  const url = path + '?mode=internal';
  const good = { authorization: 'Bearer ' + token };
  assert.equal((await h.output({ url })).result.status, 401);
  assert.equal((await h.output({ url, headers: { authorization: 'Bearer ' + 'b'.repeat(64) } })).result.status, 401);
  for (const request of [
    { address: '192.0.2.4' },
    { headers: { host: 'demo.invalid:3300' } },
    { headers: { origin: 'http://localhost:3300' } },
    { headers: { 'sec-fetch-site': 'same-site' } },
    { headers: { 'x-forwarded-host': '127.0.0.1:3300' } },
    { headers: { forwarded: 'for=127.0.0.1' } }
  ]) assert.equal((await h.output({ url, ...request, headers: { ...good, ...request.headers } })).result.status, 403);
  assert.equal(h.reads(), 0);
  const { result } = await h.output({ url, headers: good });
  assert.equal(result.status, 200);
  assert.equal(result.body.statistics.mode, 'internal');
  assert.equal(result.headers['Cache-Control'], 'private, no-store');
  assert.equal(h.reads(), 1);
  const absent = await harness({ configured: false }).output({ url, headers: good });
  assert.equal(absent.result.status, 503);
  const failure = await harness({ broken: true }).output({ url, headers: good });
  assert.equal(failure.result.status, 503);
  assert.ok(!JSON.stringify(failure).includes('private details'));
});

test('projection rejects request bodies, arbitrary paths and missing/duplicate query identities', async () => {
  const h = harness();
  assert.equal((await h.output({ method: 'POST' })).result.status, 405);
  assert.equal((await h.output({ url: path + '?mode=internal&mode=demo' })).result.status, 400);
  assert.equal((await h.output({ url: path + '?analysisId=untrusted' })).result.status, 400);
  assert.equal((await h.output({ url: path.replace(reportId, '%2e%2e') })).result.status, 400);
  assert.equal(h.reads(), 0);
});
