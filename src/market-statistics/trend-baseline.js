import { isDeepStrictEqual } from 'node:util';
import { deriveSaPublication, loadSaPublicationSources } from './publication-review.js';
import { verifyTradePlan } from './request-plan.js';
import { StatisticsRepository } from './statistics-repository.js';
import { catalogFingerprint } from './trend-release.js';

const approved = Object.freeze({
  originalRunId: '82f92153-491d-4c7f-a70d-6a09db059b44',
  originalPlanSha256: '1ea5b9a65bbb2456ca018066f5f7b1c82d1574dbb3c751e81422d579773d23ee',
  supplementRunId: 'b4250c41-ddd7-41e1-8a79-5de20e7e8c99',
  supplementPlanSha256: '931810c3f5902ae05b6ad812d079ac94611a42f7689abfe5323cae0b1c1322c1',
  derivedArchiveId: 'b05c36727b9efb36da40e6d536d6e89d9ba242a51a51fc04cc9902491891321e'
});
const baselines = new WeakMap();

export async function loadFrozenSaTrendBaseline({ originalDirectory, supplementDirectory, policy }) {
  const [original, supplement] = await Promise.all([
    verifyTradePlan(originalDirectory, approved.originalPlanSha256),
    verifyTradePlan(supplementDirectory, approved.supplementPlanSha256)
  ]);
  if (original.plan.runId !== approved.originalRunId || supplement.plan.runId !== approved.supplementRunId ||
    supplement.plan.frozenEvidence?.planSha256 !== approved.originalPlanSha256) throw new Error('Frozen Saudi trade plans mismatch');
  const sources = await loadSaPublicationSources({
    originalDirectory, supplementDirectory, planSha256: approved.supplementPlanSha256, policy
  });
  const repo = new StatisticsRepository({ directory: supplementDirectory, evidenceOrigin: 'live' });
  const saved = await repo.readDerived(approved.derivedArchiveId, { policy, use: 'derivativeAnalysis' });
  const review = deriveSaPublication(sources, { policy, generatedAt: saved.generatedAt });
  if (!isDeepStrictEqual(saved, review) || review.releaseEvidence.level !== 'observed_stable_catalog' ||
    review.metrics.chinaShare.status !== 'available_with_limitations' ||
    !Object.values(review.records).every(({ dimensions, confirmedReleaseId, amount }) =>
      confirmedReleaseId === null && dimensions.classificationCode === 'H6' && dimensions.tradeSystem === 'general' &&
      dimensions.partnerRole === 'origin' && amount?.currency === 'USD' && amount.valuation === 'CIF')) {
    throw new Error('Frozen Saudi publication review failed');
  }
  const binding = Object.freeze({ ...approved, catalogFingerprint: catalogFingerprint(review.catalogs.before) });
  baselines.set(binding, review);
  return binding;
}

export function verifiedBaselineReview(binding) {
  if (!baselines.has(binding)) throw new Error('Saudi baseline requires original evidence replay');
  return structuredClone(baselines.get(binding));
}

export function validateSaTrendBinding(binding) {
  return Object.keys(binding ?? {}).length === Object.keys(approved).length + 1 &&
    Object.entries(approved).every(([key, value]) => binding[key] === value) &&
    /^[a-f0-9]{64}$/.test(binding.catalogFingerprint ?? '');
}
