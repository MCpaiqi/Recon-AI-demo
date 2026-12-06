import assert from 'node:assert/strict';
import test from 'node:test';
import { createHackathonTradeController } from '../../public/hackathon-trade-controller.js';
import { createMarketResearchController } from '../../public/market-research-controller.js';
import { readFile } from 'node:fs/promises';

const a = '10000000-0000-4000-8000-000000000001';
const b = '10000000-0000-4000-8000-000000000002';

const response = (data, status = 200) => new Response(JSON.stringify(data), { status });
const metric = (value) => ({ value, status: 'available', reason: null });

function statistics(reportId, mode = 'demo') {
  return { reportId, mode, scope: { code: '732410', label: '不锈钢水槽及洗面盆', scopeRelation: 'broader' },
    years: [{ year: 2022, source: mode === 'demo' ? 'synthetic' : 'current_run',
      world: metric('123456789.123456789'), china: metric('0'), share: metric('0'), yoy: metric(null),
      sourceDetails: null, records: [] }], partners: { status: 'unavailable', httpStatus: null },
    cagr: metric(null), sharePointChange: metric(null) };
}

function pendingRequests() {
  const calls = [];
  const controller = createHackathonTradeController({
    request: (url, init) => new Promise((resolve, reject) => calls.push({ url, init, resolve, reject }))
  });
  return { calls, controller };
}

test('loads only the viewed report, preserving exact strings and discarding a stale comparison', async () => {
  const { calls, controller } = pendingRequests();
  const first = controller.showReport(a);
  assert.equal(calls[0].url, '/api/market-research/' + a + '/trade-statistics');
  assert.equal(calls[0].init.headers, undefined);
  assert.equal(calls[0].init.cache, 'no-store');
  assert.equal(controller.snapshot().status, 'loading');
  assert.equal(controller.showReport(a), undefined);
  const second = controller.showReport(b);
  assert.equal(calls[0].init.signal.aborted, true);
  calls[1].resolve(response({ ok: true, statistics: statistics(b) }));
  await second;
  calls[0].resolve(response({ ok: true, statistics: statistics(a) }));
  await first;
  assert.equal(controller.snapshot().reportId, b);
  assert.equal(controller.snapshot().statistics.years[0].world.value, '123456789.123456789');
  assert.equal(controller.snapshot().statistics.years[0].china.value, '0');
});

test('requires an explicit token and clears internal state upon report navigation', async () => {
  const { calls, controller } = pendingRequests();
  const initial = controller.showReport(a);
  calls[0].resolve(response({ ok: true, statistics: statistics(a) }));
  await initial;
  assert.equal(controller.showInternal('  '), undefined);
  assert.equal(calls.length, 1);
  const internal = controller.showInternal(' test-token ');
  assert.equal(calls[1].url, '/api/market-research/' + a + '/trade-statistics?mode=internal');
  assert.equal(calls[1].init.headers.Authorization, 'Bearer test-token');
  assert.equal(calls[1].init.redirect, 'error');
  assert.equal(JSON.stringify(controller.snapshot()).includes('test-token'), false);
  assert.equal(controller.snapshot().statistics, null);
  const newer = controller.showReport(b);
  calls[1].resolve(response({ ok: true, statistics: statistics(a, 'internal') }));
  await internal;
  assert.equal(controller.snapshot().mode, 'demo');
  assert.equal(controller.snapshot().statistics, null);
  assert.equal(calls[2].init.headers, undefined);
  calls[2].resolve(response({ ok: true, statistics: null }));
  await newer;
  assert.equal(controller.snapshot().status, 'empty');
});

test('distinguishes private access failures from a null result and rejects mismatched responses', async () => {
  const replies = [
    response({ ok: true, statistics: statistics(b) }),
    response({ ok: false, error: 'test-token' }, 401),
    response({ ok: true, statistics: statistics(a) }),
    response({ ok: false }, 403),
    response({ ok: false }, 503),
    response({ ok: true, statistics: null })
  ];
  const controller = createHackathonTradeController({ request: () => replies.shift() });
  await controller.showReport(a);
  assert.equal(controller.snapshot().status, 'failed');
  await controller.showInternal('test-token');
  assert.equal(controller.snapshot().status, 'unauthorized');
  assert.equal(JSON.stringify(controller.snapshot()).includes('test-token'), false);
  await controller.showInternal('test-token');
  assert.equal(controller.snapshot().status, 'failed');
  await controller.showInternal('test-token');
  assert.equal(controller.snapshot().status, 'forbidden');
  await controller.showInternal('test-token');
  assert.equal(controller.snapshot().status, 'unavailable');
  await controller.showDemo();
  assert.equal(controller.snapshot().status, 'empty');
});

test('public comparison rejects real provenance and internal comparison rejects synthetic provenance', async () => {
  const invalidDemo = statistics(a);
  invalidDemo.years[0].records = [{ archiveId: 'internal-record' }];
  const invalidInternal = statistics(a, 'internal');
  invalidInternal.years[0].source = 'synthetic';
  const replies = [invalidDemo, invalidInternal].map((entry) => response({ ok: true, statistics: entry }));
  const controller = createHackathonTradeController({ request: () => replies.shift() });
  await controller.showReport(a);
  assert.equal(controller.snapshot().status, 'failed');
  assert.equal(controller.snapshot().statistics, null);
  await controller.showInternal('test-token');
  assert.equal(controller.snapshot().status, 'failed');
  assert.equal(controller.snapshot().statistics, null);
});

test('an explicit saved report link validates the ID, reads exactly once, and leaves the session pointer alone', async () => {
  const fixture = JSON.parse(await readFile(new URL('../market-research/fixtures/market-report-v13.json', import.meta.url), 'utf8'));
  const calls = [];
  const controller = createMarketResearchController({
    request: (...args) => {
      calls.push(args);
      return { ok: true, report: { ...fixture, id: a } };
    },
    storage() { assert.fail('deep link must not touch the report session pointer'); }
  });
  assert.equal(controller.openSavedReport('invalid'), undefined);
  assert.deepEqual(calls, []);
  await controller.openSavedReport(a);
  await controller.restore();
  assert.deepEqual(calls, [['/api/market-research/' + a, 'GET']]);
  assert.equal(controller.snapshot().currentReport.identity.id, a);
  assert.equal(controller.snapshot().viewedReport.identity.id, a);
  assert.equal(controller.snapshot().isHistory, false);
});
