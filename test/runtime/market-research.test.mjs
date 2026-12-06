import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { surveyedParagraph } from '../market-research/fixtures.mjs';
import { withFixtureServer } from './fixture-server.mjs';

const api = '/api/market-research';
const vnInput = { product: '不锈钢厨房水槽', country: 'VN', horizon: '未来 90 天' };
const saInput = { product: '办公家具', country: 'SA' };
const vnReading = 'In 2024, Vietnam imports of stainless steel kitchen sinks totaled USD 1.2 million.';
const saReading = 'In 2023, Saudi Arabia retail sales of office furniture totaled SAR 2.5 million.';
const filename = (directory, report) => path.join(directory, 'market', 'fixture', report.inputHash, report.id + '.json');
const domains = { stats: 'https://market-statistics.invalid/pages/', channels: 'https://market-channels.invalid/pages/' };

async function withMarketUpstream(options, verify) {
  const state = { trace: [], failSearch: false, businessError: false, partialQuery: false, holdModel: false };
  const upstream = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const send = (status, body, type = 'application/json') => {
      res.writeHead(status, { 'Content-Type': type, Connection: 'close' });
      res.end(type === 'application/json' ? JSON.stringify(body) : body);
    };
    if (url.pathname === '/search') {
      const country = url.searchParams.get('gl');
      state.trace.push({ type: 'search', country });
      if (state.failSearch) return send(503, { error: 'private fixture error detail' });
      if (state.businessError || (state.partialQuery && state.trace.filter(({ type }) => type === 'search').length === 3)) {
        return send(200, { error: 'private business error detail' });
      }
      const snippet = country === 'vn' ? vnReading : saReading;
      return send(200, { search_metadata: { status: 'Success' }, organic_results: [
        { link: domains.stats + country + '/redirect', title: 'Fixture statistics desk', snippet },
        { link: domains.channels + country + '/channel', title: 'Fixture trade group' }
      ] });
    }
    if (url.pathname.startsWith('/pages/')) {
      state.trace.push({ type: 'page', path: url.pathname });
      if (url.pathname.endsWith('/redirect')) {
        res.writeHead(302, { Location: url.pathname.replace('/redirect', '/statistic') });
        return res.end();
      }
      const vn = url.pathname.includes('/vn/');
      const statistic = url.pathname.endsWith('/statistic');
      const publisher = statistic ? 'Fixture Statistics Bureau' : 'Fixture Channel Association';
      const text = statistic ? (vn ? vnReading : saReading) : (vn
        ? 'Vietnam retailers list stainless steel kitchen sinks in specialist showrooms.'
        : 'In Saudi Arabia, office furniture appears in independent specialist retail catalogs.');
      return send(200, '<html><body><p>Publisher: ' + publisher + '</p>' + surveyedParagraph(text) + '</body></html>', 'text/html');
    }
    if (url.pathname.startsWith('/v1/')) {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const payload = JSON.parse(raw);
      const chat = Boolean(payload.messages);
      const prompt = (payload.input || payload.messages)[1].content;
      const input = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1));
      state.trace.push({ type: 'model', country: input.input.country.code, path: url.pathname });
      if (state.holdModel) {
        res.once('close', () => { state.modelConnectionClosed = true; });
        return;
      }
      if (!chat && input.input.country.code === 'VN') return send(503, { error: 'fixture protocol fallback' });
      const [{ factId }] = input.observations;
      const synthesis = { selectedFactIds: [factId], summaryFactIds: [factId], analysis: [] };
      return send(200, chat ? { choices: [{ message: { content: JSON.stringify(synthesis) } }] } : { output_text: JSON.stringify(synthesis) });
    }
    return send(404, {});
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  try {
    const origin = 'http://127.0.0.1:' + upstream.address().port;
    return await withFixtureServer({ market: { upstream: origin, ...options } }, (server) => verify(server, state));
  } finally {
    const closed = once(upstream, 'close');
    upstream.close();
    upstream.closeAllConnections?.();
    await closed;
  }
}

const post = (server, body, route = api, headers = {}) => server.request(route,
  { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

test('loopback POST → file → GET → restart GET, and failed refresh leaves the old report untouched', async (t) => {
  await withMarketUpstream({}, async (server, state) => {
    const { directory, get, restart } = server;
    const protectedPaths = ['fixture-run.json', 'index.json', 'dossiers/fixture-dossier.json', 'batches/fixture-batch.json'];
    for (const [index, relative] of protectedPaths.entries()) {
      const file = path.join(directory, relative);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, Buffer.from([index, 0, 255, 2]));
    }
    const snapshots = await Promise.all(protectedPaths.map((relative) => fs.readFile(path.join(directory, relative))));
    const response = await post(server, vnInput, api, { Origin: server.baseUrl });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('access-control-allow-origin'), server.baseUrl);
    const first = await response.json();
    assert.equal(first.ok, true);
    assert.equal(first.report.resultStatus, 'complete');
    assert.equal(first.report.modelMode, 'openai');
    assert.equal(first.report.recipeVersion, 'market-report-v14');
    assert.deepEqual(first.report.modelExecutions.map(({ validation }) => validation), [
      { json: 'not_run', business: 'not_run', rejectionCode: null },
      { json: 'parsed', business: 'accepted', rejectionCode: null }
    ]);
    assert.deepEqual({ ...first.requestUsage, activeDurationMs: 0 }, { search: 6, page: 3, modelRequests: 2, activeDurationMs: 0 });
    assert.deepEqual(first.report.facts.find(({ numeric }) => numeric).numeric,
      { measure: 'import_value', rawValue: '1.2', scale: 1000000, unit: 'currency', currency: 'USD', geography: 'Vietnam',
        productOrHs: 'stainless steel kitchen sinks', period: '2024', valueKind: 'observed', coverage: 'reported_aggregate', basis: 'source_reported' });
    for (const [type, key] of [['search', 'search'], ['page', 'page'], ['model', 'modelRequests']]) {
      assert.equal(state.trace.filter((entry) => entry.type === type).length, first.requestUsage[key]);
    }
    const original = await fs.readFile(filename(directory, first.report));
    assert.deepEqual(JSON.parse(original), first.report);
    assert.deepEqual((await get(api + '/' + first.report.id)).report, first.report);
    const traceSize = state.trace.length;
    const duplicate = await (await post(server, { ...vnInput, country: 'Việt Nam' })).json();
    assert.equal(duplicate.fromCache, true);
    assert.deepEqual(duplicate.report, first.report);
    assert.deepEqual(duplicate.requestUsage, { search: 0, page: 0, modelRequests: 0, activeDurationMs: 0 });
    await restart();
    assert.deepEqual((await get(api + '/' + first.report.id)).report, first.report);
    assert.equal(state.trace.length, traceSize);

    state.failSearch = true;
    const refreshed = await (await post(server, { ...vnInput, refresh: true })).json();
    assert.equal(refreshed.report.resultStatus, 'unavailable');
    assert.equal(refreshed.report.version, 2);
    assert.equal(refreshed.report.previousReportId, first.report.id);
    assert.deepEqual(refreshed.report.facts, []);
    assert.deepEqual(refreshed.report.evidenceRecords, []);
    assert.equal(refreshed.report.queryExecutions[0].httpStatus, 503);
    assert.equal(refreshed.requestUsage.modelRequests, 0);
    const traceAfterRefresh = state.trace.length;
    assert.equal((await (await post(server, vnInput)).json()).report.id, refreshed.report.id);
    assert.deepEqual((await get(api + '/' + refreshed.report.id)).report, refreshed.report);
    assert.deepEqual((await get(api + '/' + first.report.id)).report, first.report);
    assert.equal(state.trace.length, traceAfterRefresh);
    assert.deepEqual(await fs.readFile(filename(directory, first.report)), original);
    assert.deepEqual(await Promise.all(protectedPaths.map((relative) => fs.readFile(path.join(directory, relative)))), snapshots);
    t.diagnostic(JSON.stringify({ v1: first.report.id, status: first.report.resultStatus, mode: first.report.modelMode,
      usage: first.requestUsage, v2: refreshed.report.id, refreshStatus: refreshed.report.resultStatus, refreshUsage: refreshed.requestUsage }));
  });
});

test('two concurrent markets isolate valid numbers and Responses/Chat receipts', async () => {
  await withMarketUpstream({}, async (server, state) => {
    const requests = [vnInput, saInput, vnInput].map((input) => post(server, input).then((res) => res.json()));
    const [vn, sa, duplicate] = await Promise.all(requests);
    assert.equal(vn.report.id, duplicate.report.id);
    assert.notEqual(vn.report.inputHash, sa.report.inputHash);
    assert.equal(sa.report.facts.find(({ numeric }) => numeric).numeric.currency, 'SAR');
    assert.equal(vn.report.facts.find(({ numeric }) => numeric).numeric.currency, 'USD');
    assert.equal(vn.report.budgetUsage.modelRequests, 2);
    assert.equal(sa.report.budgetUsage.modelRequests, 1);
    assert.equal(state.trace.filter(({ type }) => type === 'search').length, 12);
    assert.equal(state.trace.filter(({ type }) => type === 'model').length, 3);
    assert.equal(Number(vn.fromCache) + Number(duplicate.fromCache), 1);
  });
});

test('validation, unknown country, no-store GETs, 429 and legacy route use no Provider calls', async () => {
  await withMarketUpstream({ rateLimit: 1 }, async (server, state) => {
    for (const body of [{ ...vnInput, refresh: 'false' }, { ...vnInput, country: '' }, { ...vnInput, budget: {} },
      { ...vnInput, signal: null }, { ...vnInput, horizon: null }, [], null]) {
      assert.equal((await post(server, body)).status, 400);
    }
    assert.equal((await post(server, { ...vnInput, product: 'a'.repeat(65536) })).status, 413);
    assert.equal((await server.request(api + '/bad-id')).status, 400);
    assert.equal((await server.request(api + '/a86a0580-99a3-42e8-9a11-de104a96ca39')).status, 404);
    const unknown = await (await post(server, { ...vnInput, country: '火星市场' }, api, { Origin: 'https://foreign.fixture.invalid' })).json();
    assert.equal(unknown.report.resultStatus, 'unavailable');
    assert.equal(unknown.report.input.country.code, null);
    assert.equal((await (await post(server, { ...vnInput, country: '火星市场' })).json()).fromCache, true);
    const blocked = await post(server, vnInput);
    assert.equal(blocked.status, 429);
    assert.equal(blocked.headers.get('retry-after'), '60');
    const legacy = await (await post(server, { product: vnInput.product, market: '美国' }, '/api/research')).json();
    assert.equal(legacy.ok, true);
    assert.equal(legacy.mode, 'local');
    assert.equal(legacy.report.resultStatus, 'unavailable');
    assert.equal(state.trace.length, 0);
  });
});

test('HTTP 200 Provider errors and material query failures remain distinct from zero hits', async () => {
  await withMarketUpstream({}, async (server, state) => {
    state.partialQuery = true;
    const partial = await (await post(server, vnInput)).json();
    assert.equal(partial.report.coverage.independentBodySources, 2);
    assert.equal(partial.report.resultStatus, 'partial');
    assert.ok(partial.report.queryExecutions.some(({ status, httpStatus, errorCode }) =>
      status === 'failed' && httpStatus === 200 && errorCode === 'SERPAPI_BUSINESS_ERROR'));
    state.businessError = true;
    const failed = await (await post(server, { ...vnInput, refresh: true })).json();
    assert.equal(failed.report.resultStatus, 'unavailable');
    assert.equal(failed.report.reasons.some(({ code }) => code === 'MARKET_NO_SEARCH_RESULTS'), false);
    assert.equal(failed.requestUsage.search, 6);
  });
});

test('client disconnect during a real loopback model request saves collected evidence and stops fallback', async () => {
  await withMarketUpstream({}, async (server, state) => {
    state.holdModel = true;
    const raw = JSON.stringify(vnInput);
    const request = http.request(new URL(api, server.baseUrl), { method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(raw) } });
    request.on('error', () => {});
    request.end(raw);
    const wait = async (predicate) => {
      for (let i = 0; i < 100; i++) {
        const found = await predicate();
        if (found) return found;
        await delay(30);
      }
      assert.fail('Timed out waiting for local fixture state');
    };
    await wait(() => state.trace.some(({ type }) => type === 'model'));
    request.destroy();
    await wait(() => state.modelConnectionClosed);
    const root = path.join(server.directory, 'market', 'fixture');
    const saved = await wait(async () => {
      const [scope] = await fs.readdir(root).catch(() => []);
      return scope && (await fs.readdir(path.join(root, scope))).find((name) => name.endsWith('.json'));
    });
    const { report } = await server.get(api + '/' + saved.slice(0, -5));
    assert.equal(report.resultStatus, 'partial');
    assert.equal(report.collectionState, 'cancelled');
    assert.equal(report.facts.find(({ numeric }) => numeric).value, 1.2);
    assert.equal(report.modelExecutions[0].status, 'cancelled');
    assert.deepEqual(report.modelExecutions[0].validation, { json: 'not_run', business: 'not_run', rejectionCode: null });
    assert.equal(state.trace.filter(({ type }) => type === 'model').length, 1);
  });
});

test('HTTP publication and corrupt-read errors return sanitized 500 responses', async () => {
  await withMarketUpstream({}, async (server, state) => {
    const first = await (await post(server, vnInput)).json();
    const saved = filename(server.directory, first.report);
    await fs.writeFile(saved, '{broken');
    const before = state.trace.length;
    for (const res of [await server.request(api + '/' + first.report.id), await post(server, vnInput)]) {
      assert.equal(res.status, 500);
      assert.deepEqual(await res.json(), { ok: false, code: 'MARKET_REPORT_STORAGE_ERROR',
        error: 'Could not complete the market report operation' });
    }
    assert.equal(state.trace.length, before);
    await fs.writeFile(saved, JSON.stringify(first.report));
    const fixture = path.join(server.directory, 'market', 'fixture');
    const retired = fixture + '-retired';
    await fs.rename(fixture, retired);
    await fs.writeFile(fixture, 'occupied');
    const failed = await post(server, saInput);
    assert.equal(failed.status, 500);
    assert.equal((await failed.json()).ok, false);
    await fs.unlink(fixture);
    await fs.rename(retired, fixture);
    assert.equal((await server.get(api + '/' + first.report.id)).report.id, first.report.id);
  });
});
