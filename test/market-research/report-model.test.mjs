import assert from 'node:assert/strict';
import test from 'node:test';
import { createCountryRegistry } from '../../src/lead-discovery/country-registry.js';
import { parseMarketResearchInput } from '../../src/market-research/service.js';
import { createMarketInputHash, buildMarketReportDraft, validateMarketReport } from '../../src/market-research/report-model.js';
import { collect, product } from './fixtures.mjs';

test('market input preserves specifications, resolves aliases and retains an unsupported market', async () => {
  const registry = await createCountryRegistry();
  const parse = (fields) => parseMarketResearchInput({ product: '  Stainless Steel 24-inch Sink  ', ...fields }, registry);
  assert.deepEqual(parse({ country: ' Việt Nam ' }).country, { raw: 'Việt Nam', code: 'VN', name: 'Vietnam' });
  assert.equal(parse({ country: 'VN' }).product, 'Stainless Steel 24-inch Sink');
  assert.deepEqual(parse({ country: '中东' }).country, { raw: '中东', code: null, name: null });
  for (const bad of [{ country: ' ' }, { country: 'VN', refresh: 'false' }, { country: 'VN', evidenceOrigin: 'live' }]) {
    assert.throws(() => parse(bad), { statusCode: 400 });
  }
  const scope = (country, evidenceOrigin = 'fixture') => createMarketInputHash(parse({ country }), { evidenceOrigin });
  assert.equal(scope('VN'), scope('Vietnam'));
  assert.notEqual(scope('VN'), scope('SA'));
  assert.notEqual(scope('VN'), scope('VN', 'live'));
});

test('a valid reference cannot change the source value, metric, geography, period, or currency', async () => {
  const draft = await collect();
  const report = { ...draft, id: 'bdf12132-92cc-4aa0-ab90-5cb276262a45', version: 1 };
  validateMarketReport(report);
  const fact = report.facts.find(({ numeric }) => numeric);
  assert.equal(fact.value, 1.2);
  assert.deepEqual(fact.numeric, { measure: 'import_value', rawValue: '1.2', scale: 1000000, unit: 'currency',
    currency: 'USD', geography: 'Vietnam', productOrHs: product, period: '2024', valueKind: 'observed',
    coverage: 'reported_aggregate', basis: 'source_reported' });
  for (const mutation of [
    (item) => { item.value = 12; },
    (item) => { item.numeric.period = '2026'; },
    (item) => { item.numeric.currency = 'SAR'; },
    (item) => { item.numeric.geography = 'Saudi Arabia'; },
    (item) => { item.numeric.measure = 'market_size'; },
    (item) => { item.citations[0].quote = 'USD 12 million'; }
  ]) {
    const copy = structuredClone(report);
    mutation(copy.facts.find(({ numeric }) => numeric));
    assert.throws(() => validateMarketReport(copy));
  }
});

test('two independent qualitative sources suffice only with a complete acquisition plan', async () => {
  const first = 'Vietnam retailers carry stainless steel kitchen sinks in specialist showrooms.';
  const second = 'In Vietnam, stainless steel kitchen sinks are listed by kitchen equipment wholesalers.';
  const rows = [{ text: first, surveyed: true }, { text: second, surveyed: true }];
  assert.equal((await collect({ rows })).resultStatus, 'complete');
  assert.equal((await collect({ rows, failQuery: 3 })).resultStatus, 'partial');
  const skipped = await collect({ rows: [...rows, { text: 'Fixture page' }], limits: { maxPageRequests: 2 } });
  assert.equal(skipped.coverage.independentBodySources, 2);
  assert.equal(skipped.resultStatus, 'partial');
  assert.equal(skipped.coverage.materialGaps.some((gap) => gap.reason === 'page_budget_exhausted'), true);
  assert.equal((await collect({ rows: [rows[0], { ...rows[1], host: 'one.example' }] })).resultStatus, 'partial');
  assert.equal((await collect({ rows: [{ ...rows[0], publisher: 'Central Desk, Ltd.' }, { ...rows[1], publisher: 'Central Desk' }] })).resultStatus, 'partial');
  assert.equal((await collect({ rows: [{ text: first, original: 'National Desk' }, { text: second, original: 'National Desk' }] })).resultStatus, 'partial');
  assert.equal((await collect({ rows: [rows[0], { text: second, original: 'https://one.example/fixture/0' }] })).resultStatus, 'partial');
  assert.equal((await collect({ rows: [{ text: first, publisher: null }, { text: second, publisher: null }] })).resultStatus, 'partial');
  assert.equal((await collect({ rows: [{ text: first, publisher: 'Unknown' }, { text: second }] })).resultStatus, 'partial');
  const duplicateChinese = '越南零售商经营不锈钢厨房水槽。';
  assert.equal((await collect({ rows: [{ text: duplicateChinese }, { text: duplicateChinese }] })).resultStatus, 'partial');
  assert.equal((await collect({ rows: [{ text: first }, { text: first }] })).resultStatus, 'partial');
  assert.equal((await collect({ rows: [{ text: first }, { text: 'Reprinted with permission. ' + second }] })).resultStatus, 'partial');
  assert.equal((await collect({ rows: [
    { text: first, original: 'Fixture Bureau — 2024 research' }, { text: second, original: 'Fixture Bureau' }
  ] })).resultStatus, 'partial');
  assert.equal((await collect({ rows: [{ text: 'Norway retailers sell wool hats.' }, { text: 'US factories make tiles.' }] })).resultStatus, 'unavailable');
});

test('broader geography, missing currency, forecasts and sample scope remain source-reported', async () => {
  const rows = [
    { text: 'In 2019, Southeast Asia imports of stainless steel kitchen sinks totaled USD 1.2 million.' },
    { text: 'In 2024, Vietnam imports of stainless steel kitchen sinks totaled 1.2 million.' },
    { text: 'In 2026, Vietnam imports of stainless steel kitchen sinks are forecast at SAR 1.8 million.' },
    { text: 'In 2024, Vietnam imports of all sanitary ware totaled USD 12 million.' },
    { text: 'In 2024, a sample of Vietnam imports of stainless steel kitchen sinks totaled USD 1.8 million.' }
  ];
  const report = await collect({ rows });
  const numbers = report.facts.filter(({ numeric }) => numeric);
  assert.ok(numbers.some(({ numeric }) => numeric.geography === 'Southeast Asia' && numeric.period === '2019'));
  assert.ok(numbers.some(({ numeric }) => numeric.productOrHs === 'all sanitary ware'));
  assert.ok(numbers.some(({ numeric }) => numeric.currency === null));
  assert.ok(numbers.some(({ numeric }) => numeric.valueKind === 'forecast' && numeric.period === '2026'));
  assert.ok(numbers.some(({ numeric }) => numeric.coverage === 'sample'));
  const more = await collect({ rows: [
    { text: 'Vietnam imported stainless steel kitchen sinks worth 1.2 million USD in 2024.' },
    { text: "Vietnam's 2024 imports of stainless steel kitchen sinks (HS 732410) reached USD 1.3 million." },
    { text: 'The following are hypothetical values. In 2026, Vietnam imports of stainless steel kitchen sinks totaled USD 42 million.' },
    { text: 'In 2024, Vietnam imports of stainless steel kitchen sinks totaled 1,2 million USD.' }
  ] });
  const readings = more.facts.filter(({ numeric }) => numeric);
  assert.deepEqual(readings.map(({ value }) => value), [1.2, 1.3]);
  assert.equal(readings[1].numeric.productOrHs, 'stainless steel kitchen sinks (HS 732410)');
  assert.equal(report.evidenceRecords.every(({ publishedAt }) => publishedAt === null), true);
});

test('sales abroad cannot establish a national observation', async () => {
  const foreign = await collect({ rows: [
    { text: 'Vietnam manufacturers sell stainless steel kitchen sinks exclusively overseas.' },
    { text: 'Vietnam factories only market stainless steel kitchen sinks for sale outside the country.' }
  ] });
  assert.equal(foreign.resultStatus, 'unavailable');
});

test('source-attested numeric product specifications stay attached to qualitative observations', async () => {
  const report = await collect({ targetProduct: '24-inch stainless steel kitchen sinks', rows: [
    { text: 'Vietnam specialist retailers carry 24-inch stainless steel kitchen sinks in showrooms.', surveyed: true },
    { text: 'In Vietnam, contractors find 24-inch stainless steel kitchen sinks in distribution catalogs.', surveyed: true }
  ] });
  assert.equal(report.resultStatus, 'complete');
  assert.equal(report.facts.length, 2);
  assert.equal(report.facts.some(({ numeric }) => numeric), false);
});

test('cross-block source qualifiers prevent a numerical illustration or forecast from becoming an observed fact', async () => {
  const qualified = await collect({ rows: [
    { text: 'Illustrative scenario only.</p><p>In 2024, Vietnam imports of stainless steel kitchen sinks totaled USD 1.2 million.' },
    { text: 'Forecast only.</p><p>In 2024, Vietnam imports of stainless steel kitchen sinks totaled VND 1.2 million.' }
  ] });
  assert.equal(qualified.resultStatus, 'unavailable');
  assert.equal(qualified.facts.some(({ numeric }) => numeric?.valueKind === 'observed'), false);
  assert.ok(qualified.evidenceRecords.some(({ excerpt }) => excerpt.includes('Forecast only.')));
});

test('different scale spellings of the same monetary unit are compared without changing displayed amounts', async () => {
  const rows = [ { text: 'In 2024, Vietnam imports of stainless steel kitchen sinks totaled USD 1.2 million.' },
    { text: 'In 2024, Vietnam imports of stainless steel kitchen sinks totaled USD 1800 thousand.' } ];
  const conflict = await collect({ rows });
  assert.equal(conflict.resultStatus, 'partial');
  assert.deepEqual(conflict.facts.filter(({ status }) => status === 'conflicting').map(({ value }) => value), [1.2, 1800]);
  rows[1].text = rows[1].text.replace('1800', '1200');
  const equal = await collect({ rows });
  assert.equal(equal.facts.some(({ status }) => status === 'conflicting'), false);
});

test('same-scope conflicts retain both readings, while different periods or currencies stay separate', async () => {
  const rows = [1.2, 1.8].map((value) => ({
    text: 'In 2024, Vietnam imports of stainless steel kitchen sinks totaled USD ' + value + ' million.'
  }));
  const report = await collect({ rows });
  assert.equal(report.resultStatus, 'partial');
  assert.deepEqual(report.facts.filter(({ status }) => status === 'conflicting').map(({ value }) => value), [1.2, 1.8]);
  assert.equal(report.coverage.materialGaps.some(({ code }) => code === 'MARKET_NUMERIC_CONFLICT'), true);
  rows[1].text = rows[1].text.replace('USD', 'VND');
  assert.equal((await collect({ rows })).facts.filter(({ status }) => status === 'conflicting').length, 0);
  rows[1].text = rows[1].text.replace('VND', 'USD').replace('2024', '2023');
  assert.equal((await collect({ rows })).facts.filter(({ status }) => status === 'conflicting').length, 0);
});

test('current reports validate persisted selection metadata and its search-candidate references', async () => {
  const draft = await collect();
  const report = { ...draft, id: 'bdf12132-92cc-4aa0-ab90-5cb276262a45', version: 1 };
  validateMarketReport(report);
  assert.equal(report.sourceDocuments.length, 2);
  assert.ok(report.sourceDocuments.every(({ selection }) => selection.selected));
  const mutations = [
    (copy) => { delete copy.sourceDocuments[0].selection; },
    (copy) => { copy.sourceDocuments[0].selection.rank = copy.sourceDocuments[1].selection.rank; },
    (copy) => { copy.sourceDocuments[0].selection.score = 10000; },
    (copy) => { copy.sourceDocuments[0].selection.score += 1; },
    (copy) => { copy.sourceDocuments[0].selection.reasons.push('NOT_A_SELECTION_SIGNAL'); },
    (copy) => { copy.sourceDocuments[0].selection.selected = false; },
    (copy) => { copy.searchObservations[0].documentId = copy.sourceDocuments[1].id; }
  ];
  for (const mutate of mutations) {
    const copy = structuredClone(report);
    mutate(copy);
    assert.throws(() => validateMarketReport(copy), /selection|search candidate/);
  }
});

test('current reports reject absent, forged, or inconsistent model validation receipts', async () => {
  const draft = await collect();
  const accepted = {
    attemptId: 'model_1', protocol: 'responses', status: 'succeeded', reason: null, httpStatus: 200,
    startedAt: draft.generatedAt, completedAt: draft.generatedAt, durationMs: 0,
    validation: { json: 'parsed', business: 'accepted', rejectionCode: null }
  };
  const report = { ...draft, id: 'bdf12132-92cc-4aa0-ab90-5cb276262a45', version: 1, modelMode: 'openai',
    modelExecutions: [accepted], budgetUsage: { ...draft.budgetUsage, modelRequests: 1 } };
  assert.equal(validateMarketReport(report), true);

  const provenFailures = [
    { reason: 'model_http_error', httpStatus: 503, validation: { json: 'not_run', business: 'not_run', rejectionCode: null } },
    { reason: 'model_invalid_json', httpStatus: 200, validation: { json: 'invalid', business: 'not_run', rejectionCode: null } },
    { reason: 'model_candidate_rejected', httpStatus: 200, validation: { json: 'parsed', business: 'rejected', rejectionCode: 'UNKNOWN_FACT_ID' } }
  ];
  for (const failure of provenFailures) {
    assert.equal(validateMarketReport({ ...report, modelMode: 'local_fallback',
      modelExecutions: [{ ...accepted, ...failure, status: 'failed' }] }), true);
  }

  const mutations = [
    (entry) => { delete entry.validation; },
    (entry) => { entry.validation.body = 'provider output'; },
    (entry) => { entry.rawResponse = 'provider output'; },
    (entry) => { entry.validation.json = 'invalid'; },
    (entry) => { entry.validation.business = 'not_run'; },
    (entry) => { entry.validation.rejectionCode = 'forgedReason'; },
    (entry) => { entry.httpStatus = 503; },
    (entry) => { entry.reason = 'model_http_error'; }
  ];
  for (const mutate of mutations) {
    const copy = structuredClone(report);
    mutate(copy.modelExecutions[0]);
    assert.throws(() => validateMarketReport(copy), /model execution validation/);
  }
  const rejected = { ...accepted, status: 'failed', reason: 'model_candidate_rejected',
    validation: { json: 'parsed', business: 'rejected', rejectionCode: 'forgedReason' } };
  assert.throws(() => validateMarketReport({ ...report, modelMode: 'local_fallback',
    modelExecutions: [rejected] }), /model execution validation/);
});
