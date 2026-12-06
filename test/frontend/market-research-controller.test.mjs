import assert from 'node:assert/strict';
import test from 'node:test';
import { createMarketResearchController, marketReportSessionKey as key } from '../../public/market-research-controller.js';
import { collect, product } from '../market-research/fixtures.mjs';

const endpoint = '/api/market-research';
const base = await collect({ rows: [] });
const form = { product, country: 'VN' };
const id = (number) => 'bdf12132-92cc-4aa0-ab90-' + String(number).padStart(12, '0');
const report = (number, version = 1, previousReportId = null, extra = {}) => ({
  ...structuredClone(base), id: id(number), version, previousReportId, ...extra
});
const v1 = report(1);
const v2 = report(2, 2, v1.id);
const v3 = report(3, 3, v2.id);
const legacy = report(8, 1, null, { recipeVersion: 'market-report-v8', inputHash: '8'.repeat(64) });
const currentId = (controller) => controller.snapshot().currentReport?.identity.id;
const viewedId = (controller) => controller.snapshot().viewedReport?.identity.id;
const read = (report) => ({ ok: true, report });
const usage = { search: 6, page: 2, modelRequests: 0, activeDurationMs: 80 };
const zero = { search: 0, page: 0, modelRequests: 0, activeDurationMs: 0 };
const post = (report, fromCache = false) => ({ ...read(report), fromCache, requestUsage: fromCache ? zero : usage });
const httpError = (status, retryAfter) => Object.assign(new Error('fixture failure'), { status, retryAfter });
const pointer = (reportId) => JSON.stringify({ schemaVersion: 1, reportId });

function setup(saved, blocked = false) {
  const calls = [];
  const changes = [];
  const values = new Map(saved ? [[key, saved]] : []);
  const controller = createMarketResearchController({
    storage() {
      if (blocked) throw new Error('storage denied');
      return {
        getItem: (name) => values.get(name) ?? null,
        setItem: (name, value) => values.set(name, value),
        removeItem: (name) => values.delete(name)
      };
    },
    request(url, method, body) {
      return new Promise((resolve, reject) => calls.push({ url, method, body, resolve, reject }));
    },
    onChange: (snapshot) => changes.push(snapshot)
  });
  return { controller, calls, values, changes };
}

test('latest intent owns report, pointer and busy state for late successes, failures and same-input reentry', async () => {
  const { controller, calls, values, changes } = setup();
  const input = { ...form, horizon: ' ' };
  const a = controller.submit(input);
  controller.submit({ ...form, product: '  ' + product });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].body, form);
  input.country = 'SA';
  const b = controller.submit(input);
  calls[0].resolve(post(v1));
  await a;
  assert.equal(controller.snapshot().attempt.status, 'loading');
  assert.equal(controller.snapshot().attempt.input.country, 'SA');
  assert.equal(currentId(controller), undefined);
  assert.equal(values.has(key), false);
  const sa = report(4, 1, null, { input: { ...v1.input, country: { raw: 'SA', name: 'Saudi Arabia', code: 'SA' } } });
  calls[1].resolve(post(sa));
  await b;
  assert.equal(currentId(controller), sa.id);
  const later = controller.submit(form);
  const latest = controller.submit({ ...form, horizon: '2027' });
  calls[3].resolve(post(v2, true));
  await latest;
  const length = changes.length;
  calls[2].reject(httpError(429, '9'));
  await later;
  assert.equal(changes.length, length);
  assert.equal(values.get(key), pointer(v2.id));
  assert.deepEqual(controller.snapshot().attempt.requestUsage, zero);
});

test('HTTP 200 unavailable is a snapshot and failures retain the existing report with unconfirmed usage', async () => {
  const { controller, calls, values } = setup();
  const submit = controller.submit(form);
  calls[0].resolve(post({ ...v1, resultStatus: 'partial' }));
  await submit;
  const refresh = controller.refresh();
  assert.deepEqual(calls[1].body, { ...form, horizon: v1.input.horizon, refresh: true });
  calls[1].resolve(post(v2));
  await refresh;
  assert.equal(controller.snapshot().viewedReport.resultStatus, 'unavailable');
  assert.equal(values.get(key), pointer(v2.id));
  const errors = [
    [httpError(429, '12'), 'http'],
    [new TypeError('failed to fetch'), 'network'],
    [Object.assign(new Error('invalid json'), { code: 'INVALID_JSON', status: 200 }), 'response']
  ];
  for (const [error, kind] of errors) {
    const pending = controller.refresh();
    calls.at(-1).reject(error);
    await pending;
    assert.equal(controller.snapshot().attempt.error.kind, kind);
    assert.equal(controller.snapshot().attempt.error.retryAfter, error.retryAfter ?? null);
    assert.equal(controller.snapshot().attempt.requestUsage, null);
    assert.equal(currentId(controller), v2.id);
    assert.equal(viewedId(controller), v2.id);
    assert.equal(values.get(key), pointer(v2.id));
  }
  const invalid = controller.submit(form);
  calls.at(-1).resolve({ ...post(v3), requestUsage: { search: 0 } });
  await invalid;
  assert.equal(controller.snapshot().attempt.error.kind, 'response');
  assert.equal(viewedId(controller), v2.id);
  const malformed = controller.submit(form);
  calls.at(-1).resolve(post({ ...v3, facts: [{ id: '\ud800' }] }));
  await malformed;
  assert.equal(controller.snapshot().attempt.error.kind, 'response');
  assert.equal(viewedId(controller), v2.id);
  assert.equal(values.get(key), pointer(v2.id));
});

test('rejects invalid lengths while permitting trimmed input and suppressing the explicit default duplicate', async () => {
  const { controller, calls } = setup();
  for (const input of [{ ...form, country: ' ' }, { ...form, country: 'X'.repeat(81) },
    { ...form, product: 'X'.repeat(201) }, { ...form, horizon: 'X'.repeat(81) }]) controller.submit(input);
  assert.equal(calls.length, 0);
  const pending = controller.submit({ ...form, product: '  ' + 'X'.repeat(200) + '  ' });
  controller.submit({ ...form, product: 'X'.repeat(200), horizon: '当前公开资料' });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].body, { ...form, product: 'X'.repeat(200) });
  calls[0].resolve(post(v1));
  await pending;
});

test('history uses viewed previous and exact return while session always retains current', async () => {
  const { controller, calls, values } = setup();
  const create = controller.submit(form);
  calls[0].resolve(post(v3));
  await create;
  for (const [method, target] of [['readPrevious', v2], ['readPrevious', v1], ['returnToCurrent', v3]]) {
    const pending = controller[method]();
    const call = calls.at(-1);
    assert.deepEqual([call.url, call.method, call.body], [endpoint + '/' + target.id, 'GET', undefined]);
    call.resolve(read(target));
    await pending;
    assert.equal(viewedId(controller), target.id);
    assert.equal(currentId(controller), v3.id);
    assert.equal(values.get(key), pointer(v3.id));
    assert.equal(controller.snapshot().attempt.requestUsage, null);
    assert.equal(controller.snapshot().attempt.fromCache, null);
  }
  const pending = controller.readPrevious();
  calls.at(-1).reject(httpError(404));
  await pending;
  assert.equal(viewedId(controller), v3.id);
  const retry = controller.retryRead();
  assert.equal(calls.at(-1).url, endpoint + '/' + v2.id);
  assert.equal(calls.at(-1).method, 'GET');
  calls.at(-1).resolve(read(v2));
  await retry;
  assert.equal(viewedId(controller), v2.id);
  await controller.refresh();
  assert.equal(calls.length, 6);
});

test('restore is idempotent, read-only and removes only an owned 404 pointer', async () => {
  const { controller, calls, values } = setup(pointer(v1.id));
  const pending = controller.restore();
  controller.restore();
  assert.equal(calls.length, 1);
  calls[0].reject(httpError(503));
  await pending;
  assert.equal(values.get(key), pointer(v1.id));
  const retry = controller.retryRead();
  assert.deepEqual([calls[1].url, calls[1].method], [endpoint + '/' + v1.id, 'GET']);
  calls[1].reject(httpError(404));
  await retry;
  assert.equal(values.has(key), false);
  await controller.restore();
  assert.equal(calls.length, 2);
  const race = setup(pointer(v1.id));
  const old = race.controller.restore();
  const latest = race.controller.submit(form);
  race.calls[1].resolve(post(v2));
  await latest;
  race.calls[0].reject(httpError(404));
  await old;
  assert.equal(race.values.get(key), pointer(v2.id));
  assert.equal(viewedId(race.controller), v2.id);
  const replaced = setup(pointer(v1.id));
  const stale = replaced.controller.restore();
  replaced.values.set(key, pointer(v3.id));
  replaced.calls[0].reject(httpError(404));
  await stale;
  assert.equal(replaced.values.get(key), pointer(v3.id));
});

test('draft and response identity remain separate, including old recipe refresh and denied storage', async () => {
  const { controller, calls } = setup(pointer(legacy.id));
  const restore = controller.restore();
  calls[0].resolve(read(legacy));
  await restore;
  assert.equal(currentId(controller), legacy.id);
  assert.equal(controller.snapshot().currentReport.identity.recipeVersion, 'market-report-v8');
  const refresh = controller.refresh();
  assert.deepEqual(calls[1].body, { ...form, horizon: legacy.input.horizon, refresh: true });
  calls[1].resolve(post(v1));
  await refresh;
  await controller.readPrevious();
  assert.equal(currentId(controller), v1.id);
  assert.equal(calls.length, 2);
  const denied = setup(null, true);
  await denied.controller.restore();
  const unknown = denied.controller.submit({ ...form, country: ' 无法识别市场 ', horizon: '' });
  assert.equal(denied.calls[0].body.country, '无法识别市场');
  assert.equal(Object.hasOwn(denied.calls[0].body, 'horizon'), false);
  denied.calls[0].resolve(post(v3));
  await unknown;
  assert.ok(denied.controller.snapshot().storageNotice);
  for (const invalid of [v1, { ...v2, inputHash: 'a'.repeat(64) },
    { ...v2, recipeVersion: legacy.recipeVersion }, { ...v2, evidenceOrigin: 'live' }, { ...v2, version: 1, previousReportId: null }]) {
    const previous = denied.controller.readPrevious();
    denied.calls.at(-1).resolve(read(invalid));
    await previous;
    assert.equal(viewedId(denied.controller), v3.id);
    assert.equal(denied.controller.snapshot().attempt.error.kind, 'response');
  }
  const goBack = denied.controller.retryRead();
  denied.calls.at(-1).resolve(read(v2));
  await goBack;
  assert.equal(viewedId(denied.controller), v2.id);
});
