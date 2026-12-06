import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildTradeRequest, createTradeQuery, digest } from '../../src/market-statistics/contract.js';
import { auditEnvelope, normalizeRecord } from '../../src/market-statistics/records.js';
import { deriveSaPublication } from '../../src/market-statistics/publication-review.js';
import { StatisticsRepository } from '../../src/market-statistics/statistics-repository.js';
import { envelope, syntheticRow, usagePolicy } from './fixture.mjs';

const scope = { reporterCode: 682, period: 2024, typeCode: 'C', freqCode: 'A', classificationCode: 'H6' };
const released = '2025-07-30T20:44:50.66';
const release = {
  ...scope, datasetCode: '20682202401202100', datasetChecksum: 112233,
  classificationSearchCode: 'HS', isOriginalClassification: true, totalRecords: 200,
  firstReleased: released, lastReleased: released, isExtendedPartner2Code: false
};
const note = {
  ...scope, datasetCode: release.datasetCode, publicationDate: '2025-07-30T22:34:35.0849421',
  publicationNote: 'New Data: Synthetic first release.', tradeSystem: 'General', importPartnerCountry: 'Origin',
  importPartner2Country: 'N/A', importValuation: 'CIF', currency: 'SAR', importConvFactor: '0.26666666'
};
const date = (second) => new Date(Date.UTC(2026, 11, 6, 0, 0, second)).toISOString();
const generatedAt = date(50);
function wrap(kind, partner, data, second, edition = '') {
  const query = createTradeQuery({ country: 'SA', partner });
  const request = buildTradeRequest(kind, query);
  let raw = envelope(data);
  if (edition === 'world') raw = raw.replaceAll('"@world@"', '1000.000000000000000001');
  if (edition === 'china') raw = raw.replaceAll('"@china@"', '250.000000000000000001');
  const rawResponse = Buffer.from(raw);
  const provenance = {
    datasetId: 'un-comtrade:final:goods:annual:hs-as-reported',
    evidenceId: digest([kind, second, raw]), retrievedAt: date(second), queryHash: request.queryHash,
    sourceUrl: request.url, responseSha256: digest(rawResponse), responseBytes: rawResponse.length
  };
  const result = { request, provenance, rawResponse, acquisitionStatus: 'ok', evidenceOrigin: 'fixture' };
  const parsed = auditEnvelope(rawResponse);
  if (kind === 'statistics') result.statistics = parsed.data.map((row, index) => normalizeRecord(row, index, request, provenance));
  return { archiveId: digest([second, raw]), result, reservedAt: date(second-1), completedAt: date(second+1) };
}
function fixture({ old = {}, current = {}, notes = [note], outer = {}, world = {}, china = {},
  afterTime = 40 } = {}) {
  const stat = (partner, amount, changes) => ({
    ...syntheticRow(partner, amount), ...scope, datasetCode: undefined, datasetChecksum: undefined,
    lastReleased: undefined, isReported: partner !== 0, isAggregate: partner === 0, isLeaf: true,
    legacyEstimationFlag: 0, grossWgt: 0, isGrossWgtEstimated: false, ...changes
  });
  return {
    oldCatalog: wrap('availability', undefined, [{ ...release, ...old }], 3),
    world: wrap('statistics', '0', [stat(0, '@world@', world)], 10, 'world'),
    china: wrap('statistics', '156', [stat(156, '@china@', china)], 15, 'china'),
    metadata: wrap('metadata', undefined, [{ ...scope, datasetCode: release.datasetCode, notes, ...outer }], 25),
    newCatalog: wrap('availability', undefined, [{ ...release, ...current }], afterTime)
  };
}
const review = (sources = fixture(), policy = usagePolicy) => deriveSaPublication(sources, { policy, generatedAt });

test('realistic schema preserves precise amounts and accepts World aggregate under observed catalog limits', () => {
  const sources = fixture();
  const before = structuredClone(sources.world.result.statistics[0]);
  const result = review(sources);
  assert.equal(result.releaseEvidence.level, 'observed_stable_catalog');
  assert.equal(result.releaseEvidence.transactionSnapshotGuaranteed, false);
  assert.equal(result.records.world.confirmedReleaseId, null);
  assert.equal(result.records.china.confirmedReleaseId, null);
  assert.equal(result.records.world.quality.isReported, false);
  assert.equal(result.records.world.quality.isAggregate, true);
  assert.equal(result.records.world.measures.grossWgt.rawLiteral, '0');
  assert.equal(result.records.world.originalVersionId, before.recordVersionId);
  assert.equal(result.records.world.measures.cifvalue.evidenceId, before.measures.cifvalue.evidenceId);
  assert.deepEqual(sources.world.result.statistics[0], before);
  assert.equal(result.metrics.annualImport.amount.value, '1000.000000000000000001');
  assert.equal(result.metrics.chinaImport.amount.value, '250.000000000000000001');
  assert.equal(result.metrics.chinaShare.status, 'available_with_limitations');
  assert.equal(result.metrics.chinaShare.value, '25.00');
  assert.equal(result.metrics.chinaShare.confirmedReleaseId, null);
});

for (const difference of [
  { reporterCode: 704 }, { period: 2023 }, { classificationCode: 'H5' }, { datasetCode: '11' },
  { freqCode: 'M' }, { importPartner2Country: 'Origin' }, { publicationDate: '2025-07-31T00:00:00' }
]) test('keeps unmatched or unsupported note unconfirmed: ' + Object.keys(difference)[0], () => {
  const result = review(fixture({ notes: [{ ...note, ...difference }] }));
  assert.equal(result.releaseEvidence.level, 'unknown');
  assert.equal(result.metrics.annualImport.status, 'not_calculable');
  assert.equal(result.metrics.chinaImport.status, 'not_calculable');
});

test('wrong outer scope is rejected even if the nested note matches', () => {
  const result = review(fixture({ outer: { reporterCode: 704 } }));
  assert.equal(result.metrics.chinaShare.status, 'not_calculable');
});

test('time-zone mismatch and contradictory row currency are not treated as verified', () => {
  const zone = review(fixture({ notes: [{ ...note, publicationDate: note.publicationDate + 'Z' }] }));
  assert.equal(zone.releaseEvidence.level, 'unknown');
  const currency = review(fixture({ china: { currency: 'SAR' } }));
  assert.equal(currency.metrics.chinaShare.status, 'not_calculable');
  assert.ok(currency.records.china.rejected.includes('currencyConflict'));
});

test('filters clearly older notes and preserves multiple same-release candidates as conflict', () => {
  const valid = review(fixture({ notes: [{ ...note, publicationDate: '2025-07-29T21:00:00' }, note] }));
  assert.equal(valid.releaseEvidence.level, 'observed_stable_catalog');
  const conflict = review(fixture({ notes: [note, { ...note, importPartnerCountry: 'Consignment' }] }));
  assert.equal(conflict.metadata.status, 'ambiguous');
  assert.equal(conflict.metadata.candidates.length, 2);
  assert.equal(conflict.metrics.chinaShare.status, 'not_calculable');
});

for (const current of [
  { datasetChecksum: 112234 }, { lastReleased: '2025-08-01T02:00:00' }, { totalRecords: 201 },
  { isExtendedPartner2Code: true }
]) test('changed catalog blocks the share: ' + Object.keys(current)[0], () => {
  const result = review(fixture({ current }));
  assert.equal(result.releaseEvidence.level, 'changed_catalog');
  assert.equal(result.metrics.chinaShare.reason, 'CHANGED_CATALOG');
});

test('missing catalog token, overlapping capture and same-day revised release have no stable proof', () => {
  for (const sources of [
    fixture({ current: { datasetChecksum: undefined } }),
    fixture({ afterTime: 14 }),
    fixture({ old: { firstReleased: '2025-07-01T00:00:01' }, current: { firstReleased: '2025-07-01T00:00:01' } })
  ]) assert.equal(review(sources).releaseEvidence.level, 'unknown');
});

test('direct row versions stay strict and separate from limits', () => {
  const direct = { datasetCode: release.datasetCode, datasetChecksum: release.datasetChecksum, lastReleased: released };
  const result = review(fixture({ world: direct, china: direct }));
  assert.equal(result.releaseEvidence.level, 'direct_row_release');
  assert.equal(result.metrics.chinaShare.status, 'available');
  assert.equal(result.records.world.confirmedReleaseId, result.records.china.confirmedReleaseId);
  assert.ok(result.records.world.confirmedReleaseId);
  const conflict = review(fixture({ china: { ...direct, datasetChecksum: 667788 } }));
  assert.equal(conflict.metrics.chinaImport.status,'not_calculable');
  assert.equal(conflict.metrics.chinaShare.status,'not_calculable');
});

test('independent China amount works if World fails; partner role and valuation mismatches still block', () => {
  const result = review(fixture({ world: { cifvalue: null, fobvalue: 900 } }));
  assert.equal(result.metrics.chinaImport.status, 'available');
  assert.equal(result.metrics.annualImport.status, 'not_calculable');
  assert.equal(result.metrics.chinaShare.status, 'not_calculable');
  const role = review(fixture({ china: { partnerRole: 'consignment' } }));
  assert.equal(role.metrics.chinaImport.status, 'not_calculable');
  assert.equal(role.metrics.chinaShare.status, 'not_calculable');
});

test('digest, permission or value conflict cannot generate derived metrics', () => {
  const mismatch = fixture();
  mismatch.metadata.result.rawResponse = Buffer.from('{}');
  assert.throws(() => review(mismatch), /evidence/i);
  assert.throws(() => review(fixture(), {}), /terms/i);
  assert.equal(review(fixture({ china: { cifvalue: 1100, primaryValue: 1100 } })).metrics.chinaShare.reason, 'NUMERATOR_EXCEEDS_WORLD');
});

test('merely relabeling structured bytes cannot establish authenticated live evidence', () => {
  const sources = fixture();
  for (const source of Object.values(sources)) source.result.evidenceOrigin = 'live';
  assert.throws(() => review(sources), /verified archives and request receipts/);
});

test('reopens content-addressed derived archive, separate from sources, with access policy intact', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'recon-sa-derived-'));
  try {
    const result = review();
    const repo = new StatisticsRepository({ directory, evidenceOrigin: 'fixture' });
    const archiveId = await repo.saveDerived(result, usagePolicy);
    assert.equal(await repo.saveDerived(result, usagePolicy), archiveId);
    const unopened = new StatisticsRepository({ directory, evidenceOrigin: 'fixture' });
    assert.deepEqual(await unopened.readDerived(archiveId, { policy: usagePolicy }), result);
    await assert.rejects(unopened.readDerived(archiveId, { policy: usagePolicy, use: 'userExport' }), { code: 'policy_blocked' });
    await assert.rejects(unopened.read(archiveId, { policy: usagePolicy }), { code: 'ENOENT' });
    await assert.rejects(new StatisticsRepository({ directory, evidenceOrigin: 'live' }).saveDerived(result, usagePolicy));
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
