import assert from 'node:assert/strict';
import { createTradeUsagePolicy } from '../src/market-statistics/contract.js';
import { calculateTradeMetrics } from '../src/market-statistics/metrics.js';
import { deriveSaPublication, loadSaPublicationSources } from '../src/market-statistics/publication-review.js';
import { StatisticsRepository } from '../src/market-statistics/statistics-repository.js';

async function main() {
  const [mode, originalDirectory, supplementDirectory, planSha256, id] = process.argv.slice(2);
  assert.ok((mode === 'save' && !id) || (mode === 'verify' && id),
    'Usage: save|verify originalDirectory supplementDirectory planSha256 [derivedArtifactId]');
  const policy = createTradeUsagePolicy({ retainRecords: true, retainRawResponse: true, cache: false });
  const sources = await loadSaPublicationSources({ originalDirectory, supplementDirectory, planSha256, policy });
  const original = calculateTradeMetrics({ country: 'SA', policy, results: [sources.world.result, sources.china.result] });
  const repo = new StatisticsRepository({ directory: supplementDirectory, evidenceOrigin: 'live' });
  const previously = id ? await repo.readDerived(id, { policy, use: 'derivativeAnalysis' }) : null;
  const review = deriveSaPublication(sources, { policy, generatedAt: previously?.generatedAt });
  if (previously) assert.deepEqual(review, previously);
  const archiveId = id ?? await repo.saveDerived(review, policy);
  assert.deepEqual(await repo.readDerived(archiveId, { policy }), review);
  console.log(JSON.stringify({
    mode, archiveId, historicalStatus: original.annualImport.reason ?? original.annualImport.status,
    historicalShare: original.chinaShare.reason ?? original.chinaShare.status, release: review.releaseEvidence.level,
    catalogWindowMs: review.releaseEvidence.catalogWindowMs, catalogChanges: review.releaseEvidence.changedFields,
    matchBasis: review.metadata.selected?.matchBasis ?? null, noteLocation: review.metadata.selected?.location ?? null,
    notesCandidateCount: review.metadata.candidates.length,
    tradeSystem: review.metadata.selected?.tradeSystem ?? null, partnerRole: review.metadata.selected?.partnerRole ?? null,
    valuation: review.metadata.selected?.importValuation ?? null,
    reporterCurrency: review.metadata.selected?.fields.currency ?? null,
    scopes: Object.fromEntries(Object.entries(review.records).map(([key, record]) => [key, {
      status: record.status, scopeConfirmed: record.scopeConfirmed, valueConfirmed: record.valueConfirmed,
      confirmedReleaseId: record.confirmedReleaseId, pending: record.pending, rejected: record.rejected,
      grossWeightStatus: record.measures?.grossWgt.availability,
      grossWeightEstimated: record.measures?.grossWgt.estimated,
      grossWeightIsNumericZero: /^0(?:\.0+)?$/.test(record.measures?.grossWgt.rawLiteral ?? ''),
      legacyFlagPresent: record.legacyEstimationFlagEvidenceId != null
    }])),
    metrics: Object.fromEntries(Object.entries(review.metrics).map(([key, value]) =>
      [key, { status: value.status, reason: value.reason ?? null, algorithm: value.algorithm ?? null }])),
    tradeHttpRequests: 0
  }));
}

main().catch((error) => {
  console.error(String(error.message));
  process.exitCode = 1;
});
