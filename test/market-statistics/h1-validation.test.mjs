import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createAnnualTradeQuery, digest } from '../../src/market-statistics/contract.js';
import { UnComtradeProvider } from '../../src/market-statistics/providers/un-comtrade-provider.js';
import { auditEnvelope, normalizeRecord } from '../../src/market-statistics/records.js';
import { StatisticsRepository } from '../../src/market-statistics/statistics-repository.js';
import { analyzeSaTradeArchives, analyzeSaTradeFixtures, verifySaTradeAnalysis } from '../../src/market-statistics/trend-analysis.js';
import { envelope, key, operation, reply, syntheticRow, usagePolicy } from './fixture.mjs';

const v1 = 'market-trade-analysis-v1';
const v2 = 'market-trade-analysis-v2';
const date = (second) => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();
const analyze = (years, validationVersion = v2) => analyzeSaTradeFixtures(years, {
  policy: usagePolicy, generatedAt: date(59), validationVersion
});

async function withTemporaryAnalysisRepository(evidenceOrigin, run) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'recon-h1-analysis-'));
  try {
    return await run(new StatisticsRepository({ directory, evidenceOrigin }));
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

function dimensions(year) {
  return { datasetCode: '682' + year, reporterCode: 682, period: year, typeCode: 'C', freqCode: 'A',
    classificationCode: 'H6' };
}

function catalog(year) {
  const released = (year + 1) + '-07-01T00:00:00Z';
  return { ...dimensions(year), classificationSearchCode: 'HS', isOriginalClassification: true,
    datasetChecksum: 12345, totalRecords: 50000, firstReleased: released, lastReleased: released };
}

function annualRow(year, code, amount, changes = {}) {
  return syntheticRow(code, amount, { ...dimensions(year), isLeaf: true, isAggregate: code === 0,
    datasetCode: undefined, datasetChecksum: undefined, lastReleased: undefined, ...changes });
}

async function annualSources(year, { fields, added = [], checksum = '12345', rowRelease = {} } = {}) {
  const entry = catalog(year);
  const catalogBody = envelope([{ ...entry, datasetChecksum: 'TOKEN' }]).replace('"TOKEN"', checksum);
  const notes = envelope([{ ...dimensions(year), notes: [{ ...dimensions(year), tradeSystem: 'General',
    importPartnerCountry: 'Origin', importPartner2Country: 'N/A', importValuation: 'CIF', currency: 'SAR',
    publicationDate: entry.lastReleased }] }]);
  const statistics = envelope([annualRow(year, 0, '100', rowRelease), annualRow(year, 156, '20', rowRelease), ...added], fields);
  const bodies = [catalogBody, notes, statistics, catalogBody];
  const provider = new UnComtradeProvider({ apiKey: key, transport: () => reply(bodies.shift()) });
  const fixtureOperation = operation();
  const query = createAnnualTradeQuery({ year });
  const statsQuery = createAnnualTradeQuery(year === 2024 ? { year, mode: 'all_detail' } :
    { year, mode: 'explicit', partners: ['0', '156'] });
  const results = {};
  for (const [index, [name, method, scope]] of [
    ['before', 'fetchAvailability', query], ['metadata', 'fetchPublicationMetadata', query],
    ['statistics', 'fetchStatistics', statsQuery], ['after', 'fetchAvailability', query]
  ].entries()) {
    const result = await provider[method](scope, fixtureOperation);
    assert.equal(result.acquisitionStatus, 'ok');
    result.provenance.retrievedAt = date(index * 4 + 1);
    results[name] = { archiveId: digest([name, result.provenance.responseSha256]), result,
      reservedAt: date(index * 4), completedAt: date(index * 4 + 2) };
  }
  return results;
}

test('dataset checksums retain exact bounded canonical signed tokens while other identifiers stay unsigned', async () => {
  const cases = [
    ['-113304547', '-113304547'], ['0', '0'], ['"-12345"', '-12345'],
    ['-12345678901234567890123456789012', '-12345678901234567890123456789012'],
    ['-123456789012345678901234567890123', null], ['-0', null], ['"+123"', null], ['"-0123"', null],
    [JSON.stringify('-1' + String.fromCodePoint(10)), null], ['-1e2', null], ['-1.0', null], ['true', null]
  ];
  for (const [literal, expected] of cases) {
    const sources = await annualSources(2023, { checksum: literal });
    assert.equal(sources.before.result.release.datasetChecksum, expected, literal);
  }
  for (const field of ['datasetCode', 'reporterCode']) {
    const body = envelope([{ ...catalog(2023), [field]: -123, datasetChecksum: -456 }]);
    const provider = new UnComtradeProvider({ apiKey: key, transport: () => reply(body) });
    const response = await provider.fetchAvailability(createAnnualTradeQuery({ year: 2023 }), operation());
    assert.equal(response.availabilityEntries[0][field], null);
    assert.equal(response.availabilityEntries[0].datasetChecksum, '-456');
    assert.equal(response.availabilityVerification, 'unconfirmed');
  }
});

test('v2 uses a signed catalog checksum and preserves direct row release evidence', async () => {
  const sources = await annualSources(2023, { checksum: '-113304547',
    rowRelease: { datasetCode: '6822023', datasetChecksum: -113304547 } });
  const result = analyze({ 2023: sources });
  assert.equal(result.schemaVersion, v2);
  assert.equal(result.acquisition[1].release.catalogs.before.identity.datasetChecksum, '-113304547');
  assert.equal(result.acquisition[1].release.evidence.before.archiveId, sources.before.archiveId);
  assert.equal(result.annual[1].world.releaseEvidenceLevel, 'direct_row_release');
  assert.equal(result.annual[1].chinaShare.value, '20.00');
});

test('v2 replays signed catalog evidence without rewriting a stored legacy statistic', async () => {
  const current = await annualSources(2023, { checksum: '-113304547',
    rowRelease: { datasetCode: '6822023', datasetChecksum: -113304547 } });
  const { result } = current.statistics;
  result.statistics = auditEnvelope(result.rawResponse).data.map((row, index) => normalizeRecord(
    row, index, result.request, result.provenance, null, null, { signedChecksum: false }));
  const legacyDigest = digest(result.statistics);
  const historical = analyze({ 2023: current }, v1);
  const revised = analyze({ 2023: current }, v2);
  assert.equal(historical.annual[1].world.status, 'not_calculable');
  assert.equal(historical.acquisition[1].release.catalogFingerprint, null);
  assert.equal(revised.annual[1].world.value, '100');
  assert.equal(revised.annual[1].world.releaseEvidenceLevel, 'direct_row_release');
  assert.equal(revised.annual[1].world.records[0].recordVersionId, result.statistics[0].recordVersionId);
  assert.equal(digest(result.statistics), legacyDigest);
});

for (const [issue, opts] of [
  ['count_mismatch', { fields: { count: 3 } }],
  ['pagination_indicated', { fields: { hasMore: true } }],
  ['bound_reached', { added: Array.from({ length: 8 }, () => annualRow(2022, 0, '100')) }],
  ['extra_slice', { added: [annualRow(2022, 840, '10')] }],
  ['extra_slice', { added: [annualRow(2022, 156, '10', { cmdCode: '732490' })] }],
  ['invalid_count', { fields: { count: 'invalid' } }]
]) {
  test('v2 quarantines an explicit slice with ' + issue + (opts.added?.[0]?.cmdCode === '732490' ? ' in another commodity' : ''), async () => {
    const sources = await annualSources(2022, opts);
    const later = await annualSources(2023);
    const result = analyze({ 2022: sources, 2023: later });
    const acquisition = result.acquisition[0];
    assert.ok(acquisition.coverage.explicitSliceIssues.includes(issue));
    assert.equal(acquisition.acquisitionStatus, 'ok');
    assert.ok(acquisition.observations.some(({ code, location }) => code === '0' && location === '/data/0'));
    assert.equal(acquisition.release.evidence.statistics.responseSha256, digest(sources.statistics.result.rawResponse));
    assert.equal(result.annual[0].world.reason, 'EXPLICIT_SLICE_QUARANTINED');
    assert.equal(result.annual[0].china.reason, 'EXPLICIT_SLICE_QUARANTINED');
    for (const metric of [result.annual[0].world, result.annual[0].china, result.annual[0].chinaShare]) {
      assert.equal(metric.status, 'not_calculable');
      assert.equal(metric.value, null);
      assert.deepEqual(metric.records, []);
    }
    assert.equal(result.yoy[0].world.reason, 'MISSING_VERIFIED_YEAR');
    assert.equal(result.yoy[0].chinaShareChange.reason, 'MISSING_VERIFIED_YEAR');
    assert.equal(result.cagr.world.reason, 'MISSING_VERIFIED_YEAR');
    assert.equal(analyze({ 2022: sources }, v1).annual[0].world.value, '100');
  });
}

test('v2 keeps per-partner conflicts and the all-detail subset rule', async () => {
  const explicit = await annualSources(2022, { added: [annualRow(2022, 156, '24')] });
  const detailed = await annualSources(2024, {
    fields: { hasMore: true }, added: [annualRow(2024, 840, '10')]
  });
  const result = analyze({ 2022: explicit, 2024: detailed });
  assert.deepEqual(result.acquisition[0].coverage.conflictingPartnerCodes, ['156']);
  assert.deepEqual(result.acquisition[0].coverage.explicitSliceIssues, []);
  assert.equal(result.annual[0].world.value, '100');
  assert.equal(result.annual[0].china.reason, 'CONFLICTING_RECORDS');
  assert.equal(result.annual[0].chinaShare.reason, 'PARTNER_CONFLICTING_RECORDS');
  assert.equal(result.partnerStructure.status, 'observed_subset');
  assert.equal(result.partnerStructure.coverage.partitionCoverage, 'partial');
  assert.equal(result.partnerStructure.nationalRanking.status, 'not_calculable');
  assert.deepEqual(result.partnerStructure.ranked.map(({ code }) => code), ['156', '840']);
});

test('analysis storage keeps v1 and v2 separately addressable and enforces usage', () =>
  withTemporaryAnalysisRepository('fixture', async (repository) => {
    const sources = { 2022: await annualSources(2022) };
    const old = analyze(sources, v1);
    const current = analyze(sources, v2);
    assert.throws(() => analyze(sources, 'market-trade-analysis-v3'), /Unsupported trade analysis/);
    const oldId = await repository.saveAnalysis(old, usagePolicy);
    const currentId = await repository.saveAnalysis(current, usagePolicy);
    assert.notEqual(oldId, currentId);
    assert.deepEqual(await repository.readAnalysis(oldId, { policy: usagePolicy }), old);
    assert.deepEqual(await repository.readAnalysis(currentId, { policy: usagePolicy, validationVersion: v2 }), current);
    await assert.rejects(repository.readAnalysis(currentId, { policy: usagePolicy }), { code: 'ENOENT' });
    await assert.rejects(repository.readAnalysis(currentId, {
      policy: usagePolicy, validationVersion: v2, use: 'userExport'
    }), { code: 'policy_blocked' });
  }));

const historicalRoot = process.env.RECON_H1_TEST_HISTORICAL_ROOT;
test('original live v1 verifies and a separate v2 analysis can be saved and deeply replayed', { skip: !historicalRoot }, () =>
  withTemporaryAnalysisRepository('live', async (isolated) => {
    const trend = path.join(historicalRoot, 'm3-4-3-sa-trend-2026-12-06');
    const sources = {
      originalDirectory: path.join(historicalRoot, 'm3-4-2-registered-r1-2026-12-06'),
      supplementDirectory: path.join(historicalRoot, 'm3-4-2-sa-metadata-r2-2026-12-06'),
      sourceRun: {
        directory: trend,
        planSha256: '0a5590e84a9aacd0eb8b3b4749d565836f0739eae5259790844c7299870a3fe6',
        authorizationSha256: '398ee63d4a858b406b0a3252130568eb6d56ddf17370f9238a675f44500570c8',
        archiveIds: {
          1: 'eee48a466e441a782c47783bdf3c1ec7aaaaf3cab3b764df932d232b3a44362f',
          2: '274251ad0cec5889a4881b56087ee03f3e706495da0a791c8bb12eeccced044d',
          3: 'f48e295df2ab98c67ceeb63e4ce6f776fba3a79691a91cb934e2611c85976fad',
          4: '4ddc5713c1c35502d25054932fbb5a8c2d075443e4e9cd612697c7fb87c6901a',
          5: 'e0a2dda04b4fd2d3afbb30b5631ee4d65661fe3c574ec11ff90d4d1327f33543',
          9: '4c0d47980d08f017910cbbf8403f5ecceeabc1c9144fef17d4f9db1b4f6af2ad'
        }
      },
      policy: usagePolicy
    };
    const oldRepository = new StatisticsRepository({ directory: trend, evidenceOrigin: 'live' });
    const oldId = 'ccd6994b0a6ab9efc9aae790a150fbf77a0e64620f021970794244753b1330cf';
    const legacy = await verifySaTradeAnalysis(oldId, oldRepository, sources);
    assert.equal(legacy.schemaVersion, v1);
    assert.equal(legacy.acquisition[1].release.catalogFingerprint, null);
    const currentSources = { ...sources, validationVersion: v2 };
    const current = await analyzeSaTradeArchives({ ...currentSources, generatedAt: date(59) });
    assert.equal(current.schemaVersion, v2);
    assert.equal(current.acquisition[1].release.catalogs.before.identity.datasetChecksum, '-113304547');
    assert.equal(current.acquisition[1].release.level, 'unknown');
    assert.equal(current.annual[1].world.reason, 'SLICE_NOT_RUN');
    assert.equal(current.annual[0].world.status, 'available_with_limitations');
    assert.equal(current.annual[2].world.status, 'available_with_limitations');
    assert.equal(current.gaps.nationwidePartnerCoverage, 'not_proven');
    const currentId = await isolated.saveAnalysis(current, usagePolicy);
    const verified = await verifySaTradeAnalysis(currentId, isolated, currentSources);
    assert.equal(digest(verified), digest(current));
    const changed = { ...current, gaps: { ...current.gaps, yearsWithoutWorld: [] } };
    const changedId = await isolated.saveAnalysis(changed, usagePolicy);
    await assert.rejects(verifySaTradeAnalysis(changedId, isolated, currentSources), /verified source replay/);
  }));
