import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { withFixtureServer } from './fixture-server.mjs';
import { surveyedParagraph } from '../market-research/fixtures.mjs';
import { createMarketInputHash, marketRecipeVersion } from '../../src/market-research/report-model.js';

const api = '/api/market-research';
const numeric = 'In 2024, Saudi Arabia imports of office furniture totaled SAR 2.4 million.';
const qualitativeA = 'Saudi Arabia retailers carry office furniture in specialist showrooms.';
const qualitativeB = 'In Saudi Arabia, office furniture is listed by equipment wholesalers.';
const urls = ['https://market-statistics.invalid/pages/source-a', 'https://market-channels.invalid/pages/source-b'];
const publishers = ['Review Statistics Bureau', 'Review Channel Association'];
const numbers = (report) => report.facts.filter(({ numeric }) => numeric);

async function acquireAndRead(t, name, rows, { country = 'SA', product = 'office furniture', historicalRecipe } = {}) {
  const trace = [];
  const upstream = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://localhost');
    trace.push({ path: url.pathname, host: request.headers['x-fixture-host'] || null });
    if (url.pathname === '/search') {
      response.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' });
      response.end(JSON.stringify({ search_metadata: { status: 'Success' }, organic_results:
        urls.map((link, i) => ({ link, title: publishers[i], snippet: '' })) }));
      return;
    }
    const index = urls.findIndex((target) => new URL(target).pathname === url.pathname);
    if (index >= 0) {
      response.writeHead(200, { 'Content-Type': 'text/html', Connection: 'close' });
      response.end(`<html><body><p>Publisher: ${publishers[index]}</p>${rows[index]}</body></html>`);
      return;
    }
    response.writeHead(500, { 'Content-Type': 'application/json', Connection: 'close' });
    response.end(JSON.stringify({ error: 'Unexpected review fixture request' }));
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  try {
    const origin = 'http://127.0.0.1:' + upstream.address().port;
    return await withFixtureServer({ market: { upstream: origin, maxModelRequests: 0 } }, async (server) => {
      const baseline = historicalRecipe
        ? await fs.readFile(new URL('../market-research/fixtures/' + historicalRecipe + '.json', import.meta.url)) : null;
      const historical = baseline && JSON.parse(baseline);
      const legacyPath = historical && path.join(server.directory, 'market', 'fixture', historical.inputHash, historical.id + '.json');
      if (historical) {
        await fs.mkdir(path.dirname(legacyPath), { recursive: true });
        await fs.writeFile(legacyPath, baseline);
        assert.deepEqual((await server.get(api + '/' + historical.id)).report, historical);
        assert.equal(trace.length, 0);
      }
      const input = { product, country };
      const post = () => server.request(api, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
      const response = await post();
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      const result = await response.json();
      assert.equal(result.ok, true);
      assert.equal(result.fromCache, false);
      const report = result.report;
      const filename = path.join(server.directory, 'market', 'fixture', report.inputHash, report.id + '.json');
      const original = await fs.readFile(filename);
      assert.deepEqual(JSON.parse(original), report);
      assert.deepEqual((await server.get(api + '/' + report.id)).report, report);
      const cached = await (await post()).json();
      assert.equal(cached.fromCache, true);
      assert.deepEqual(cached.report, report);
      assert.deepEqual(cached.requestUsage, { search: 0, page: 0, modelRequests: 0, activeDurationMs: 0 });
      await server.restart();
      assert.deepEqual((await server.get(api + '/' + report.id)).report, report);
      assert.deepEqual(await fs.readFile(filename), original);
      if (historical) {
        assert.equal(historical.recipeVersion, historicalRecipe);
        assert.equal(report.recipeVersion, marketRecipeVersion);
        if (historicalRecipe === 'market-report-v1') {
          assert.deepEqual(numbers(historical).map(({ status }) => status), ['supported', 'supported']);
        } else {
          assert.equal(historical.resultStatus, historicalRecipe === 'market-report-v13' ? 'complete' : 'partial');
          assert.deepEqual(numbers(historical), []);
        }
        assert.equal(report.version, 1);
        assert.equal(report.previousReportId, null);
        assert.notEqual(report.inputHash, historical.inputHash);
        assert.deepEqual((await server.get(api + '/' + historical.id)).report, historical);
        assert.deepEqual(await fs.readFile(legacyPath), baseline);
      }
      assert.equal(trace.filter(({ path }) => path === '/search').length, 6);
      assert.equal(trace.filter(({ path }) => path.startsWith('/pages/')).length, 2);
      assert.equal(trace.length, 8);
      assert.equal(report.modelMode, 'local');
      assert.deepEqual({ ...result.requestUsage, activeDurationMs: 0 }, { search: 6, page: 2, modelRequests: 0, activeDurationMs: 0 });
      t.diagnostic(JSON.stringify({ name, postDiskGetRestartIdentical: true, resultStatus: report.resultStatus,
        independentBodySources: report.coverage.independentBodySources, materialGaps: report.coverage.materialGaps,
        numbers: numbers(report).map(({ status, value, numeric }) => ({ status, value, ...numeric })),
        originalSources: report.sourceDocuments.map(({ originalSource, originalSourceUrl }) => ({ originalSource, originalSourceUrl })),
        historicalRoundTripEqual: Boolean(historical), trace }));
      return report;
    });
  } finally {
    const closed = once(upstream, 'close');
    upstream.close();
    upstream.closeAllConnections?.();
    await closed;
  }
}

test('HTTP control: unqualified number plus independent source remains complete through persistence', async (t) => {
  const report = await acquireAndRead(t, 'control', [surveyedParagraph(numeric), surveyedParagraph(qualitativeB)]);
  assert.equal(report.resultStatus, 'complete');
  assert.equal(report.coverage.independentBodySources, 2);
  assert.equal(numbers(report)[0].status, 'supported');
  assert.equal(numbers(report)[0].numeric.coverage, 'reported_aggregate');
});

test('HTTP R1: an explicit hypothetical qualifier cannot publish a supported numeric fact', async (t) => {
  const report = await acquireAndRead(t, 'r1-hypothetical', [
    `<p>All figures below are hypothetical.</p><p>${numeric}</p>`, `<p>${qualitativeB}</p>`
  ]);
  assert.equal(numbers(report).some(({ status }) => status === 'supported'), false,
    'The numeric claim is explicitly hypothetical in the source and must not be adopted as supported.');
  const limitation = report.evidenceRecords.find(({ excerpt }) => excerpt === 'All figures below are hypothetical.');
  assert.ok(limitation && report.sourceDocuments[0].evidenceContext.some(({ evidenceId }) => evidenceId === limitation.id));
  assert.equal(report.facts.some(({ value }) => value === qualitativeB), true);
  assert.equal(report.resultStatus, 'partial');
});

test('HTTP R2: two republications of the same linked original cannot publish complete coverage', async (t) => {
  const report = await acquireAndRead(t, 'r2-original-link', [
    `<p>Original source: <a href="https://origin-bureau.example/report">Original market report</a></p><p>${qualitativeA}</p>`,
    `<p>Original source: <a href="https://origin-bureau.example/report">Annual trade briefing</a></p><p>${qualitativeB}</p>`
  ]);
  assert.equal(report.facts.length, 2, 'Keep both acquired observations for review.');
  assert.ok(report.coverage.independentBodySources < 2, 'Both documents explicitly cite the same original URL.');
  assert.deepEqual(report.sourceDocuments.map(({ originalSourceUrl }) => originalSourceUrl),
    ['https://origin-bureau.example/report', 'https://origin-bureau.example/report']);
  assert.equal(report.resultStatus, 'partial');
});

test('HTTP R3: country aliases cannot hide a same-scope numerical conflict', async (t) => {
  const report = await acquireAndRead(t, 'r3-country-alias', [
    '<p>In 2024, United States imports of office furniture totaled USD 2.4 million.</p>',
    '<p>In 2024, USA imports of office furniture totaled USD 3.6 million.</p>'
  ], { country: 'US', historicalRecipe: 'market-report-v1' });
  assert.deepEqual(numbers(report).map(({ value }) => value), [2.4, 3.6]);
  assert.equal(numbers(report).every(({ status }) => status === 'conflicting'), true,
    'Already-recognized aliases of one target country must use the same comparison scope.');
  assert.ok(report.coverage.materialGaps.some(({ code }) => code === 'MARKET_NUMERIC_CONFLICT'));
  assert.equal(report.resultStatus, 'partial');
});

test('HTTP R1-A: closure of a section does not disconnect the adjacent denial', async (t) => {
  const report = await acquireAndRead(t, 'r1a-closed-section', [
    '<section><p>' + numeric + '</p></section><p>This figure is not correct.</p>', '<p>' + qualitativeB + '</p>'
  ]);
  assert.equal(report.resultStatus, 'partial');
  assert.deepEqual(numbers(report), []);
  assert.ok(report.facts.some(({ value }) => value === qualitativeB));
  assert.ok(report.evidenceRecords.some(({ excerpt }) => excerpt === numeric));
});

test('HTTP R1-B: a same-paragraph denial leaves the earlier independent reading intact', async (t) => {
  const earlier = 'In 2023, Saudi Arabia imports of office furniture totaled SAR 3.6 million.';
  const report = await acquireAndRead(t, 'r1b-paragraph-spill', [
    surveyedParagraph(earlier) + '<p>' + numeric + ' This figure is not correct.</p>', surveyedParagraph(qualitativeB)
  ], { historicalRecipe: 'market-report-v2' });
  assert.equal(report.resultStatus, 'complete');
  assert.deepEqual(numbers(report).map(({ value, citations }) => [value, citations.map(({ quote }) => quote)]), [[3.6, [earlier]]]);
});

test('HTTP R2-A: the original source survives an inline line break', async (t) => {
  const url = 'https://origin-bureau.example/report';
  const prefix = '<p>Original source:<br><a href="' + url + '">';
  const report = await acquireAndRead(t, 'r2a-label-break', [
    prefix + 'Market report</a></p><p>' + qualitativeA + '</p>',
    prefix + 'Annual briefing</a></p><p>' + qualitativeB + '</p>'
  ]);
  assert.equal(report.resultStatus, 'partial');
  assert.equal(report.coverage.independentBodySources, 1);
  assert.equal(report.facts.length, 2);
  assert.ok(report.sourceDocuments.every(({ isReproduction, originalSourceUrl }) => isReproduction && originalSourceUrl === url));
});

test('HTTP R2-B: later body links are not original report identities', async (t) => {
  const markup = (href, observation) => '<p>Original source: Unidentified market report. See <a href="' + href
    + '">our privacy policy</a>.</p><p>' + observation + '</p>';
  const report = await acquireAndRead(t, 'r2b-unrelated-link', [
    markup('https://privacy-first.example/policy', qualitativeA), markup('https://privacy-second.example/policy', qualitativeB)
  ]);
  assert.equal(report.resultStatus, 'partial');
  assert.equal(report.coverage.independentBodySources, 0);
  assert.equal(report.facts.length, 2);
  assert.ok(report.sourceDocuments.every(({ isReproduction, originalSourceUrl }) => isReproduction && originalSourceUrl === null));
});

test('HTTP R2-C: multiple source values with abbreviation punctuation remain unresolved', async (t) => {
  const report = await acquireAndRead(t, 'r2c-multiple-sources', [qualitativeA, qualitativeB].map((observation, index) =>
    '<p>Original source: <a href="https://original-' + (index + 1) + '.example/report">Research ' + (index + 1) + ' Ltd.</a>'
      + ' and <a href="https://common-original.example/report">Common market report</a></p><p>' + observation + '</p>'));
  assert.equal(report.resultStatus, 'partial');
  assert.equal(report.coverage.independentBodySources, 0);
  assert.deepEqual(report.coverage.materialGaps, []);
  assert.deepEqual(report.facts.map(({ value }) => value), [qualitativeA, qualitativeB]);
  assert.ok(report.sourceDocuments.every(({ isReproduction, originalSourceUrl }) => isReproduction && originalSourceUrl === null));
});

test('HTTP R2-D: whitespace before source punctuation preserves independent direct targets', async (t) => {
  const targets = ['https://first-original.example/report', 'https://second-original.example/report'];
  const report = await acquireAndRead(t, 'r2d-spaced-period', [qualitativeA, qualitativeB].map((observation, index) =>
    '<p>Original source: <a href="' + targets[index] + '">Research bureau ' + (index + 1)
      + '</a> . See <a href="https://ordinary.example/help">our methods</a>.</p><p>' + observation + '</p>'));
  assert.equal(report.resultStatus, 'complete');
  assert.equal(report.coverage.independentBodySources, 2);
  assert.deepEqual(report.sourceDocuments.map(({ originalSourceUrl }) => originalSourceUrl), targets);
  assert.deepEqual(report.facts.map(({ value }) => value), [qualitativeA, qualitativeB]);
});

for (const [punctuation, inside] of [['outside', false], ['inside', true]]) {
  test('HTTP R2-E: ' + punctuation + ' punctuation preserves cited market sentences in the same paragraph', async (t) => {
    const targets = ['https://first-original.example/report', 'https://second-original.example/report'];
    const bodies = [qualitativeA, qualitativeB];
    const rows = bodies.map((body, index) => {
      const anchor = '<a href="' + targets[index] + '">Market bulletin' + (inside ? '.</a>' : '</a>.');
      return '<p>Original source: ' + anchor + ' ' + body + '</p>';
    });
    const report = await acquireAndRead(t, 'r2e-' + punctuation, rows);
    assert.deepEqual(report.sourceDocuments.map(({ originalSource, originalSourceUrl }) => [originalSource, originalSourceUrl]),
      targets.map((url) => ['Market bulletin', url]));
    assert.equal(report.resultStatus, 'complete');
    assert.equal(report.coverage.independentBodySources, 2);
    assert.deepEqual(report.coverage.materialGaps, []);
    const facts = report.facts.map(({ value, citations, status, applicability }) =>
      [value, citations.map(({ quote }) => quote), status, applicability.country]);
    assert.deepEqual(facts, bodies.map((body) => [body, [body], 'supported', 'target']));
  });
}

for (const connector of ['and also', 'And also']) {
  test('HTTP R2-C: ' + connector + ' keeps both source candidates unresolved through persistence', async (t) => {
    const bodies = [qualitativeA, qualitativeB];
    const rows = bodies.map((body, index) =>
      '<p>Original source: <a href="https://original-' + index + '.example/report">Trade bureau.</a> <em>'
      + connector + '</em> <a href="https://shared-original.example/report">Shared bulletin</a></p><p>' + body + '</p>');
    const report = await acquireAndRead(t, 'r2c-' + connector, rows);
    assert.equal(report.resultStatus, 'partial');
    assert.equal(report.coverage.independentBodySources, 0);
    assert.deepEqual(report.coverage.materialGaps, []);
    assert.ok(report.sourceDocuments.every(({ originalSourceUrl }) => originalSourceUrl === null));
    const facts = report.facts.map(({ value, citations, status, applicability }) =>
      [value, citations.map(({ quote }) => quote), status, applicability.country]);
    assert.deepEqual(facts, bodies.map((body) => [body, [body], 'supported', 'target']));
  });
}

test('HTTP R2-E: a linked product in the same paragraph preserves the market sentence after restart', async (t) => {
  const bodies = [qualitativeA, qualitativeB];
  const targets = ['https://first-original.example/report', 'https://second-original.example/report'];
  const rows = bodies.map((body, index) => {
    const source = '<a href="' + targets[index] + '">Market bulletin.</a>';
    const sentence = body.replace('office furniture', '<a href="https://ordinary.example/catalog">office furniture</a>');
    return '<p>Original source: ' + source + ' ' + sentence + '</p>';
  });
  const report = await acquireAndRead(t, 'r2e-linked-body', rows);
  assert.equal(report.resultStatus, 'complete');
  assert.equal(report.coverage.independentBodySources, 2);
  assert.deepEqual(report.coverage.materialGaps, []);
  assert.deepEqual(report.sourceDocuments.map(({ originalSourceUrl }) => originalSourceUrl), targets);
  const facts = report.facts.map(({ value, citations, status, applicability }) =>
    [value, citations.map(({ quote }) => quote), status, applicability.country]);
  assert.deepEqual(facts, bodies.map((body) => [body, [body], 'supported', 'target']));
});

test('HTTP R2-C: a candidate report topic remains attribution only after restart', async (t) => {
  const bodies = [qualitativeA, qualitativeB];
  const subject = ' on Saudi Arabia office furniture.';
  const rows = bodies.map((body, index) =>
    '<p>Original source: <a href="https://first-' + index + '.example/report">Research Ltd.</a> And also '
    + '<a href="https://shared-original.example/report">Shared market bulletin</a>' + subject + '</p><p>' + body + '</p>');
  const report = await acquireAndRead(t, 'r2c-candidate-topic', rows);
  assert.equal(report.resultStatus, 'partial');
  assert.equal(report.coverage.independentBodySources, 0);
  assert.deepEqual(report.coverage.materialGaps, []);
  for (const { originalSourceUrl, attributionEvidenceIds } of report.sourceDocuments) {
    assert.equal(originalSourceUrl, null);
    assert.ok(report.evidenceRecords.some(({ id, excerpt }) => attributionEvidenceIds.includes(id)
      && excerpt === 'Original source: Research Ltd. And also Shared market bulletin' + subject));
  }
  const facts = report.facts.map(({ value, citations, status, applicability }) =>
    [value, citations.map(({ quote }) => quote), status, applicability.country]);
  assert.deepEqual(facts, bodies.map((body) => [body, [body], 'supported', 'target']));
});

test('HTTP R2-E: a coordinated market sentence and original URL survive persistence', async (t) => {
  const bodies = ['And also ' + qualitativeA, 'And also ' + qualitativeB.replace(/^In /, 'in ')];
  const targets = ['https://first-original.example/report', 'https://second-original.example/report'];
  const rows = bodies.map((body, index) => {
    const source = '<a href="' + targets[index] + '">Market briefing.</a>';
    const sentence = body.replace('office furniture', '<a href="https://ordinary.example/catalog">office furniture</a>');
    return '<p>Original source: ' + source + ' ' + sentence + '</p>';
  });
  const report = await acquireAndRead(t, 'r2e-coordinated-body', rows);
  assert.equal(report.resultStatus, 'complete');
  assert.equal(report.coverage.independentBodySources, 2);
  assert.deepEqual(report.coverage.materialGaps, []);
  assert.deepEqual(report.sourceDocuments.map(({ originalSourceUrl }) => originalSourceUrl), targets);
  const facts = report.facts.map(({ value, citations, status, applicability }) =>
    [value, citations.map(({ quote }) => quote), status, applicability.country]);
  assert.deepEqual(facts, bodies.map((body) => [body, [body], 'supported', 'target']));
});

test('v3–v12 snapshots remain exact while v14 refresh stays within its recipe chain', async () => {
  await withFixtureServer({ market: { upstream: 'http://127.0.0.1:1', maxSearchCalls: 0, maxPageRequests: 0, maxModelRequests: 0 } }, async (server) => {
    const input = { product: '不锈钢厨房水槽', country: 'VN', horizon: '未来 90 天' };
    const post = async (refresh = false) => {
      const response = await server.request(api, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...input, refresh }) });
      assert.equal(response.status, 200);
      return response.json();
    };
    const { report: seed } = await post();
    await fs.unlink(path.join(server.directory, 'market', 'fixture', seed.inputHash, seed.id + '.json'));
    const legacyBytes = await fs.readFile(new URL('../market-research/fixtures/market-report-v11.json', import.meta.url));
    const localizedV11 = JSON.parse(legacyBytes);
    assert.deepEqual(localizedV11.input, seed.input);
    assert.equal(localizedV11.recipeVersion, 'market-report-v11');
    assert.equal(localizedV11.modelMode, 'openai');
    assert.equal(localizedV11.facts[0].status, 'supported');
    assert.equal(localizedV11.sourceDocuments[0].catalogEntries.length, 1);
    const snapshots = [];
    const seedSnapshot = async (historical, snapshot) => {
      const filename = path.join(server.directory, 'market', 'fixture', historical.inputHash, historical.id + '.json');
      await fs.mkdir(path.dirname(filename), { recursive: true });
      await fs.writeFile(filename, snapshot);
      assert.deepEqual((await server.get(api + '/' + historical.id)).report, historical);
      snapshots.push({ historical, filename, snapshot });
    };
    await seedSnapshot(localizedV11, legacyBytes);
    const v12Bytes = await fs.readFile(new URL('../market-research/fixtures/market-report-v12.json', import.meta.url));
    const archivedV12 = JSON.parse(v12Bytes);
    assert.deepEqual(archivedV12.input, seed.input);
    assert.equal(archivedV12.recipeVersion, 'market-report-v12');
    assert.equal(archivedV12.sourceDocuments[0].isReproduction, true);
    assert.deepEqual(archivedV12.modelExecutions[0].validation, { json: 'parsed', business: 'accepted', rejectionCode: null });
    await seedSnapshot(archivedV12, v12Bytes);
    for (let version = 3; version <= 10; version++) {
      const historical = { ...seed, id: 'a1467630-37a0-4f3a-beb6-63421fe622' + String(version).padStart(2, '0'),
        recipeVersion: 'market-report-v' + version };
      historical.inputHash = createMarketInputHash(historical.input, historical);
      await seedSnapshot(historical, Buffer.from(JSON.stringify(historical, null, 2) + '\n'));
    }
    const created = await post();
    assert.equal(created.fromCache, false);
    const initial = created.report;
    assert.equal(initial.recipeVersion, 'market-report-v14');
    assert.equal(initial.version, 1);
    assert.ok(snapshots.every(({ historical }) => initial.inputHash !== historical.inputHash));
    assert.equal(initial.previousReportId, null);

    const { report: refreshed } = await post(true);
    assert.equal(refreshed.version, 2);
    assert.equal(refreshed.previousReportId, initial.id);
    assert.equal(refreshed.inputHash, initial.inputHash);
    await server.restart();
    const cached = await post();
    assert.equal(cached.fromCache, true);
    assert.equal(cached.report.id, refreshed.id);
    assert.deepEqual(cached.requestUsage, { search: 0, page: 0, modelRequests: 0, activeDurationMs: 0 });
    for (const report of [initial, refreshed]) {
      assert.deepEqual((await server.get(api + '/' + report.id)).report, report);
    }
    for (const { historical, filename, snapshot } of snapshots) {
      assert.deepEqual((await server.get(api + '/' + historical.id)).report, historical);
      assert.deepEqual(await fs.readFile(filename), snapshot);
    }
  });
});

test('a frozen falsely complete v13 report remains exact while the same input starts a partial v14 series', async (t) => {
  const archive = JSON.parse(await fs.readFile(new URL('../market-research/fixtures/market-report-v13.json', import.meta.url), 'utf8'));
  assert.equal(archive.resultStatus, 'complete');
  assert.equal(archive.coverage.independentBodySources, 2);
  assert.ok(archive.sourceDocuments.every(({ evidenceAttribution }) => evidenceAttribution[0].kind === 'first_party'));
  const quotes = archive.facts.map(({ citations }) => citations[0].quote);
  const report = await acquireAndRead(t, 'v13-frozen-source-inflation', quotes.map((quote) => '<p>' + quote + '</p>'),
    { historicalRecipe: archive.recipeVersion, product: archive.input.product });
  assert.deepEqual(report.input, archive.input);
  assert.equal(report.recipeVersion, 'market-report-v14');
  assert.equal(report.version, 1);
  assert.equal(report.previousReportId, null);
  assert.notEqual(report.inputHash, archive.inputHash);
  assert.equal(report.resultStatus, 'partial');
  assert.equal(report.coverage.independentBodySources, 0);
  assert.deepEqual(report.facts.map(({ citations }) => citations[0].quote), quotes);
  assert.ok(report.sourceDocuments.every(({ evidenceAttribution }) =>
    evidenceAttribution.some(({ kind, subject }) => kind === 'third_party' && subject === 'Hinox')));
});
