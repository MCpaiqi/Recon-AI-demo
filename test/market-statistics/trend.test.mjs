import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildTradeRequest, createAnnualTradeQuery } from '../../src/market-statistics/contract.js';
import { annualGrowth, sharePointChange, twoYearGrowth } from '../../src/market-statistics/decimal.js';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { digest } from '../../src/market-statistics/contract.js';
import { StatisticsRepository } from '../../src/market-statistics/statistics-repository.js';
import { UnComtradeProvider } from '../../src/market-statistics/providers/un-comtrade-provider.js';
import { openAuthorizedTradeOperation, prepareSaTrendPlan } from '../../src/market-statistics/request-plan.js';
import { requestTradeData } from '../../src/market-statistics/transport.js';
import { analyzeAnnualPublication } from '../../src/market-statistics/trend-annual.js';
import { analyzeSaTradeFixtures } from '../../src/market-statistics/trend-analysis.js';
import { observeTrendStep, trendStepAllowed } from '../../src/market-statistics/trend-release.js';
import { envelope, key, operation, reply, syntheticRow, usagePolicy } from './fixture.mjs';

test('the Saudi query normalizes distinct explicit partners and bounds detailed annual slices', () => {
  const request = buildTradeRequest('statistics', createAnnualTradeQuery({ year: 2022, mode: 'explicit', partners: ['156', '0'] }));
  assert.match(request.url, /partnerCode=0%2C156/);
  assert.deepEqual(request.query.partnerCodes, ['0', '156']);
  assert.equal(buildTradeRequest('statistics', createAnnualTradeQuery({ year: 2024, mode: 'all_detail' })).params.maxRecords, '500');
  assert.throws(() => createAnnualTradeQuery({ year: 2023, mode: 'all_detail' }));
  assert.throws(() => createAnnualTradeQuery({ country: 'VN', year: 2024, mode: 'world' }));
  assert.throws(() => createAnnualTradeQuery({ year: 2024, mode: 'explicit', partners: ['156', '156'] }));
  assert.throws(() => buildTradeRequest('statistics', { ...request.query, country: 'VN' }));
});

test('trend arithmetic uses exact signed rounding, two intervals and unrounded shares', () => {
  assert.equal(annualGrowth('9007199254740993000', '9907919180215092300'), '10.00');
  assert.equal(annualGrowth('1000', '749.95'), '-25.00');
  assert.equal(twoYearGrowth('100', '121'), '10.00');
  assert.equal(twoYearGrowth('100', '81'), '-10.00');
  assert.equal(twoYearGrowth('100', '100'), '0.00');
  assert.equal(twoYearGrowth('100', '0'), '-100.00');
  assert.equal(twoYearGrowth('1', '1.0001000025'), '0.00');
  assert.equal(twoYearGrowth('1', '1.0003000225'), '0.02');
  assert.equal(sharePointChange('200', '1000', '250', '1000'), '5.00');
  assert.equal(sharePointChange('2', '3', '1', '3'), '-33.33');
});


const date = (seconds) => new Date(Date.UTC(2026, 11, 6, 0, 0, seconds)).toISOString();
const generatedAt = date(59);
const analyze = (years) => analyzeSaTradeFixtures(years, { policy: usagePolicy, generatedAt });

async function yearFixture(year, { world = '1000', china = '200', edition = 'H6', statsChanges = {},
  metadataChanges = {}, afterChanges = {}, add = [], envelopeFields = {}, direct = false } = {}) {
  const base = {
    datasetCode: '682' + year, reporterCode: 682, period: year, freqCode: 'A',
    typeCode: 'C', classificationCode: edition
  };
  const released = (year + 1) + '-07-01T00:00:00Z';
  const catalog = { ...base, classificationSearchCode: 'HS', isOriginalClassification: true, datasetChecksum: 323232,
    firstReleased: released, lastReleased: released, totalRecords: 50000 };
  const note = { ...base, tradeSystem: 'General', importPartnerCountry: 'Origin', importPartner2Country: 'N/A',
    importValuation: 'CIF', currency: 'SAR', publicationDate: released, ...metadataChanges };
  const row = (code, value, changes = {}) => syntheticRow(code, value, {
    ...base, datasetCode: direct ? catalog.datasetCode : undefined,
    datasetChecksum: direct ? catalog.datasetChecksum : undefined, lastReleased: direct ? released : undefined,
    isLeaf: true, isAggregate: code === 0, isReported: code !== 0, ...changes
  });
  const data = [row(0, world, statsChanges.world), row(156, china, statsChanges.china),
    ...add.map(([code, value, changes]) => row(code, value, changes))];
  const queries = [];
  let time = 1;
  const bodies = [envelope([catalog]), envelope([{ ...base, notes: [note] }]),
    envelope(data, envelopeFields), envelope([{ ...catalog, ...afterChanges }])];
  const provider = new UnComtradeProvider({ apiKey: key, transport: ({ url }) => {
    queries.push(url);
    return reply(bodies.shift());
  } });
  const op = operation();
  const q = createAnnualTradeQuery({ year });
  const stats = createAnnualTradeQuery(year === 2024 ? { year, mode: 'all_detail' } :
    { year, mode: 'explicit', partners: ['0', '156'] });
  const results = {};
  for (const [step, fn, query] of [['before', 'fetchAvailability', q], ['metadata', 'fetchPublicationMetadata', q],
    ['statistics', 'fetchStatistics', stats], ['after', 'fetchAvailability', q]]) {
    const result = await provider[fn](query, op);
    assert.equal(result.acquisitionStatus, 'ok');
    result.provenance.retrievedAt = date(time + 1);
    results[step] = { result, archiveId: digest([year, step, result.provenance.responseSha256]),
      reservedAt: date(time), completedAt: date(time + 2) };
    time += 5;
  }
  assert.equal(queries.length, 4);
  return results;
}

test('production provider preserves separate v2 annual rows, origin scope and decimal field evidence', async () => {
  const sources = await yearFixture(2022, { world: '1000.000000000000000001', china: '250.000000000000000001' });
  const rows = sources.statistics.result.statistics;
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map(({ dimensions }) => dimensions.partnerCode), ['0', '156']);
  assert.equal(rows[0].measures.cifvalue.rawLiteral, '1000.000000000000000001');
  const actual = analyze({ 2022: sources }).annual[0];
  assert.equal(actual.world.value, '1000.000000000000000001');
  assert.equal(actual.chinaShare.value, '25.00');
  assert.equal(actual.chinaShare.status, 'available_with_limitations');
  assert.equal(actual.chinaShare.records[0].confirmedReleaseId, null);
  assert.equal(actual.chinaShare.records[1].fieldEvidenceId, rows[0].measures.cifvalue.evidenceId);
  assert.equal(actual.releaseEvidence.evidence.before.archiveId, sources.before.archiveId);
  assert.equal(actual.releaseEvidence.evidence.after.archiveId, sources.after.archiveId);
});

test('computes yearly changes, two-interval CAGR and percentage point movement with the weakest proof', async () => {
  const result = analyze({
    2022: await yearFixture(2022, { world: '1000', china: '200', direct: true }),
    2023: await yearFixture(2023, { world: '1100', china: '220', direct: true }),
    2024: await yearFixture(2024, { world: '1210', china: '302.5' })
  });
  assert.deepEqual(result.yoy.map((entry) => entry.world.value), ['10.00', '10.00']);
  assert.equal(result.yoy[0].world.status, 'available');
  assert.equal(result.cagr.world.value, '10.00');
  assert.equal(result.cagr.world.status, 'available_with_limitations');
  assert.equal(result.cagr.intervals, 2);
  assert.equal(result.cagr.world.records.length, 3);
  assert.equal(result.yoy[1].chinaShareChange.unit, 'percentage_points');
  assert.equal(result.yoy[1].chinaShareChange.value, '5.00');
});

test('a missing year is never imputed; an actual zero is retained and base-zero blocks comparison', async () => {
  const n = await yearFixture(2022, { world: '100', china: '10' });
  const zero = await yearFixture(2023, { world: '0', china: '0' });
  const end = await yearFixture(2024, { world: '0', china: '0' });
  const gap = analyze({ 2022: n, 2024: end });
  assert.equal(gap.annual[1].world.reason, 'SLICE_NOT_RUN');
  assert.equal(gap.yoy[1].world.reason, 'MISSING_VERIFIED_YEAR');
  assert.equal(gap.cagr.world.reason, 'MISSING_VERIFIED_YEAR');
  const full = analyze({ 2022: n, 2023: zero, 2024: end });
  assert.equal(full.annual[2].world.value, '0');
  assert.equal(full.yoy[0].world.value, '-100.00');
  assert.equal(full.cagr.world.value, '-100.00');
  assert.equal(full.yoy[1].world.reason, 'ZERO_BASE_YEAR');
  assert.equal(full.annual[2].chinaShare.reason, 'ZERO_DENOMINATOR');
});

test('HS edition, trade system, origin, valuation and unsynchronized releases block unsafe comparison', async () => {
  const different = analyze({
    2022: await yearFixture(2022, { edition: 'H5' }),
    2023: await yearFixture(2023),
    2024: await yearFixture(2024, { metadataChanges: { tradeSystem: 'Special' } })
  });
  assert.deepEqual(different.yoy.map((year) => year.world.reason), ['CROSS_YEAR_SCOPE_MISMATCH', 'CROSS_YEAR_SCOPE_MISMATCH']);
  assert.equal(different.cagr.world.reason, 'CROSS_YEAR_SCOPE_MISMATCH');
  const incompatible = await yearFixture(2024, { statsChanges: { china: { currency: 'SAR', importValuation: 'FOB' } } });
  assert.equal(analyze({ 2024: incompatible }).annual[2].chinaShare.status, 'not_calculable');
  const otherRole = await yearFixture(2023, { metadataChanges: { importPartnerCountry: 'Consignment' } });
  assert.equal(analyze({ 2023: otherRole }).annual[1].chinaShare.status, 'not_calculable');
  const changed = await yearFixture(2023, { afterChanges: { datasetChecksum: 741 } });
  assert.equal(analyze({ 2023: changed }).annual[1].world.reason, 'CHANGED_CATALOG');
});

test('all partners retains groups, special/unknown codes and ties while keeping nationwide ranking unavailable', async () => {
  const sources = await yearFixture(2024, { add: [
    [840, '200'], [276, '200'], [899, '20'], [490, '100'], [837, '99'], [999999, '98']
  ], envelopeFields: { hasMore: true } });
  const result = analyze({ 2024: sources }).partnerStructure;
  assert.equal(result.status, 'observed_subset');
  assert.equal(result.coverage.observedRows, 8);
  assert.equal(result.coverage.sourceCount, '8');
  assert.equal(result.coverage.authoritativePartitionRows, null);
  assert.equal(result.coverage.partitionCoverage, 'partial');
  assert.equal(result.nationalRanking.reason, 'PARTITION_COMPLETENESS_UNPROVEN');
  assert.deepEqual(result.ranked.map(({ code, share }) => [code, share.value]),
    [['156', '20.00'], ['276', '20.00'], ['840', '20.00']]);
  assert.deepEqual(result.observations.map((row) => row.category),
    ['world', 'country_or_area', 'country_or_area', 'country_or_area',
      'unallocated_or_confidential', 'group_or_region', 'other_special', 'unknown']);
  assert.equal(result.observedCountryAreaSubtotal, '600');
  assert.equal(result.worldLessObservedCountryAreaSubtotal, '400');
});

test('duplicate rows do not add to totals and conflicting same-release values and geographic aliases are excluded', async () => {
  const result = analyze({ 2024: await yearFixture(2024, { world: '1000',
    add: [[156, '201'], [276, '250'], [276, '250'], [840, '240'], [842, '240'], [392, '800']]
  }) });
  const structure = result.partnerStructure;
  assert.equal(result.annual[2].china.reason, 'CONFLICTING_RECORDS');
  assert.equal(structure.coverage.duplicateRows, 1);
  assert.deepEqual(structure.ambiguousAliases, ['USA']);
  assert.deepEqual(structure.ranked.map((row) => row.code), ['392', '276']);
  assert.equal(structure.worldLessObservedCountryAreaSubtotal, '-50');
  assert.equal(structure.ranked[0].share.value, '80.00');
  const excessive = analyze({ 2024: await yearFixture(2024, { china: '1001' }) });
  assert.equal(excessive.annual[2].chinaShare.reason, 'NUMERATOR_EXCEEDS_WORLD');
});

test('year-scoped metadata gates cannot be skipped, and an exact frozen catalog skips only 2024 metadata', async () => {
  const sources = await yearFixture(2022);
  const step = (role) => ({ ...sources[role].result.request, role, number: 1, state: 'not_run', reservedAt: null });
  const before = observeTrendStep(step('before'), {}, sources.before.result, 'fixture');
  assert.equal(trendStepAllowed(step('statistics'), before, ''), false);
  assert.equal(trendStepAllowed(step('metadata'), before, ''), true);
  const confirmed = observeTrendStep(step('metadata'), before, sources.metadata.result, 'fixture');
  assert.equal(trendStepAllowed(step('statistics'), confirmed, ''), true);
  const otherRole = await yearFixture(2022, { metadataChanges: { importPartnerCountry: 'Consignment' } });
  const unsupported = observeTrendStep(step('metadata'), before, otherRole.metadata.result, 'fixture');
  assert.equal(trendStepAllowed(step('statistics'), unsupported, ''), false);
  assert.equal(trendStepAllowed(step('after'), confirmed, ''), false);
  const complete = observeTrendStep(step('statistics'), confirmed, sources.statistics.result, 'fixture');
  assert.equal(trendStepAllowed(step('after'), complete, ''), true);
  const current = await yearFixture(2024);
  const currentStep = { ...current.before.result.request, role: 'before' };
  const currentBefore = observeTrendStep(currentStep, {}, current.before.result, 'fixture');
  const fingerprint = digest([currentBefore.before.identity, currentBefore.before.flags]);
  const metadata = { ...current.metadata.result.request, role: 'metadata' };
  const statistics = { ...current.statistics.result.request, role: 'statistics' };
  assert.equal(trendStepAllowed(metadata, currentBefore, fingerprint), false);
  assert.equal(trendStepAllowed(statistics, currentBefore, fingerprint), true);
  assert.equal(trendStepAllowed(statistics, currentBefore, 'different'), false);
});

test('native transport refuses altered query shape before network and old approval cannot claim a new plan', async () => {
  const canonical = buildTradeRequest('statistics', createAnnualTradeQuery({ year: 2024, mode: 'all_detail' })).url;
  for (const url of [canonical.replace('500', '501'), canonical + '&period=2022', canonical.replace('682', '704'),
    canonical.replace('partnerCode=all', 'partnerCode=156%2C124'), canonical + '&aggregateBy=6']) {
    await assert.rejects(requestTradeData({ url, method: 'GET', signal: new AbortController().signal }),
      { code: 'security_blocked' });
  }
  assert.throws(() => prepareSaTrendPlan({ baseline: { status: 'available' } }), /original evidence replay/);
  await assert.rejects(openAuthorizedTradeOperation({ directory: os.tmpdir(), approvedPlanSha256: 'invalid' }), /plan hash/);
});

test('rejects fabricated live evidence, mismatched normalized values and policy bypasses; analysis storage is separate', async () => {
  const fixture = await yearFixture(2024);
  const changed = structuredClone(fixture);
  for (const role of Object.keys(changed)) changed[role].result.rawResponse = fixture[role].result.rawResponse;
  changed.statistics.result.statistics[0].measures.cifvalue.value = '99999';
  assert.throws(() => analyze({ 2024: changed }), /match replay/);
  const result = analyze({ 2024: fixture });
  fixture.statistics.result.evidenceOrigin = 'live';
  assert.throws(() => analyze({ 2024: fixture }), /mixed/);
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'recon-sa-analysis-'));
  try {
    const repo = new StatisticsRepository({ directory, evidenceOrigin: 'fixture' });
    const id = await repo.saveAnalysis(result, usagePolicy);
    assert.deepEqual(await new StatisticsRepository({ directory, evidenceOrigin: 'fixture' }).readAnalysis(id, { policy: usagePolicy }), result);
    await assert.rejects(repo.readDerived(id, { policy: usagePolicy }), { code: 'ENOENT' });
    await assert.rejects(repo.readAnalysis(id, { policy: usagePolicy, use: 'userExport' }), { code: 'policy_blocked' });
    await assert.rejects(new StatisticsRepository({ directory, evidenceOrigin: 'live' }).saveAnalysis(result, usagePolicy), /Invalid derived/);
    await fs.writeFile(path.join(repo.analysisDirectory, id + '.json'), '{}');
    await assert.rejects(repo.readAnalysis(id, { policy: usagePolicy }), /hash mismatch/);
  } finally {
    assert.equal(path.dirname(directory), path.resolve(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('recon-sa-analysis-'));
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('same-release 2024 conflicts are not accepted and revised releases retain their own comparison state', async () => {
  const historical = analyzeAnnualPublication(2024, await yearFixture(2024), null);
  const stock = await yearFixture(2024);
  const before = observeTrendStep({ ...stock.before.result.request, role: 'before' }, {}, stock.before.result, 'fixture').before;
  const baseline = { catalogs: { before }, records: { world: historical.records['0'], china: historical.records['156'] } };
  const same = analyzeAnnualPublication(2024, stock, baseline);
  assert.equal(same.baselineComparison.status, 'same_catalog');
  assert.deepEqual(same.baselineComparison.checkedCodes, ['0', '156']);
  const differentAmounts = await yearFixture(2024, { china: '201' });
  const conflict = analyzeAnnualPublication(2024, differentAmounts, baseline);
  assert.equal(conflict.baselineComparison.status, 'same_release_conflict');
  assert.equal(conflict.records['156'], undefined);
  assert.equal(conflict.records['0'].amount.value, '1000');
  const duplicate = await yearFixture(2024, { add: [[156, '201']] });
  assert.deepEqual(analyzeAnnualPublication(2024, duplicate, baseline).baselineComparison.conflicts, ['156']);
  const distinctCatalog = { ...baseline, catalogs: { before: { ...before, identity: { ...before.identity, datasetChecksum: '999' } } } };
  const change = analyzeAnnualPublication(2024, differentAmounts, distinctCatalog);
  assert.equal(change.baselineComparison.status, 'changed_catalog');
  assert.equal(change.records['156'].amount.value, '201');
});

test('the bounded partner response reports its actual cap and does not extrapolate extra rows', async () => {
  const more = Array.from({ length: 500 }, (_, index) => [7000 + index, '1']);
  const source = await yearFixture(2024, { add: more });
  const result = analyze({ 2024: source }).partnerStructure;
  assert.equal(result.coverage.observedRows, 502);
  assert.equal(result.coverage.maxRecords, 500);
  assert.equal(result.coverage.boundReached, true);
  assert.equal(result.observations.length, 500);
  assert.equal(result.nationalRanking.status, 'not_calculable');
});
