import fs from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { tradeAnalysisSchema, tradeAnalysisSchemaV2, tradeAnalysisVersion } from './analysis-versions.js';
import { annualYears, permits, scope } from './contract.js';
import { annualGrowth, compareDecimals, percentage, sharePointChange, sumDecimals, twoYearGrowth } from './decimal.js';
import { comparableTradeRows } from './metrics.js';
import { classifyTradePartner, partnerCodeEvidence } from './partner-codes.js';
import { trendPlanSchema, verifyTradePlan } from './request-plan.js';
import { StatisticsRepository } from './statistics-repository.js';
import { analyzeAnnualPublication } from './trend-annual.js';
import { loadFrozenSaTrendBaseline, verifiedBaselineReview } from './trend-baseline.js';
import { catalogFingerprint, observeTrendStep, trendStepAllowed } from './trend-release.js';

export { tradeAnalysisSchema, tradeAnalysisSchemaV2 };
const algorithmVersion = 'sa-import-analysis-half-even-2-v1';
const sha256 = /^[a-f0-9]{64}$/;
const usage = 'internal_research';
const snapshotLimit = 'NO_UPSTREAM_ROW_SNAPSHOT_GUARANTEE';

function recordReference(record) {
  return {
    archiveId: record.archiveId, location: record.location, logicalKey: record.originalLogicalKey,
    recordVersionId: record.originalVersionId, evidenceId: record.originalEvidenceId, field: record.amount.field,
    fieldEvidenceId: record.amount.evidenceId, amount: record.amount.value, currency: record.amount.currency,
    valuation: record.amount.valuation, publicationNotesEvidenceId: record.metadataEvidenceId,
    releaseEvidenceLevel: record.releaseEvidenceLevel, confirmedReleaseId: record.confirmedReleaseId,
    dimensions: record.dimensions
  };
}

function metric(periods, unit, records, value, reason = null) {
  const evidenceLevel = !records.length ? 'unknown' : records.some((record) =>
    record.releaseEvidenceLevel === 'observed_stable_catalog') ? 'observed_stable_catalog' : 'direct_row_release';
  const limited = evidenceLevel === 'observed_stable_catalog';
  return {
    status: reason ? 'not_calculable' : limited ? 'available_with_limitations' : 'available',
    reason, algorithmVersion, periods, scope, usage, value: reason ? null : value, unit,
    comparable: !reason, releaseEvidenceLevel: evidenceLevel,
    records: records.map(recordReference), limitations: limited ? [snapshotLimit] : []
  };
}

function annualReason(annual, code) {
  if (annual.baselineComparison?.conflicts.includes(code) || annual.coverage?.conflictingPartnerCodes.includes(code)) {
    return 'CONFLICTING_RECORDS';
  }
  if (annual.acquisitionStatus === 'not_run') return 'SLICE_NOT_RUN';
  if (annual.coverage?.explicitSliceIssues?.length) return 'EXPLICIT_SLICE_QUARANTINED';
  if (annual.release.level === 'changed_catalog') return 'CHANGED_CATALOG';
  if (!annual.observations?.some((row) => row.code === code)) return 'SLICE_NOT_RETURNED';
  return 'UNVERIFIED_SCOPE_AMOUNT_OR_RELEASE';
}

function comparablePeriods(reference, candidate) {
  return comparableTradeRows(reference, { ...candidate, dimensions: {
    ...candidate.dimensions, period: reference.dimensions.period
  } }) && reference.amount.currency === candidate.amount.currency && reference.amount.valuation === candidate.amount.valuation;
}

function ratioReason(world, part) {
  if (!comparableTradeRows(world, part) || world.amount.currency !== part.amount.currency ||
    world.amount.valuation !== part.amount.valuation) return 'DIMENSION_OR_VALUATION_MISMATCH';
  if (world.confirmedReleaseId && part.confirmedReleaseId &&
    world.confirmedReleaseId !== part.confirmedReleaseId) return 'RELEASE_NOT_COMPARABLE';
  if (compareDecimals(world.amount.value, '0') <= 0) return 'ZERO_DENOMINATOR';
  if (compareDecimals(part.amount.value, world.amount.value) > 0) return 'NUMERATOR_EXCEEDS_WORLD';
  return null;
}

function valueMetric(annual, code) {
  const record = annual.records[code];
  return record ? metric([annual.year], 'USD', [record], record.amount.value) :
    metric([annual.year], 'USD', [], null, annualReason(annual, code));
}

function shareMetric(annual, code = '156') {
  const world = annual.records['0'];
  const part = annual.records[code];
  const missing = !world ? 'WORLD_' + annualReason(annual, '0') : !part ? 'PARTNER_' + annualReason(annual, code) : null;
  if (missing) return metric([annual.year], 'percent', [world, part].filter(Boolean), null, missing);
  const reason = ratioReason(world, part);
  return metric([annual.year], 'percent', [part, world],
    reason ? null : percentage(part.amount.value, world.amount.value), reason);
}

function growth(years, code) {
  const periods = years.map(({ year }) => year);
  const rows = years.map(({ records }) => records[code]);
  const usable = rows.filter(Boolean);
  if (usable.length !== years.length) return metric(periods, 'percent', usable, null, 'MISSING_VERIFIED_YEAR');
  const base = rows[0];
  const last = rows.at(-1);
  if (!rows.every((record) => comparablePeriods(base, record))) {
    return metric(periods, 'percent', rows, null, 'CROSS_YEAR_SCOPE_MISMATCH');
  }
  const value = years.length === 2 ? annualGrowth(base.amount.value, last.amount.value) :
    twoYearGrowth(base.amount.value, last.amount.value);
  return metric(periods, 'percent', rows, value, value === null ? 'ZERO_BASE_YEAR' : null);
}

function pointChange(previous, current) {
  const periods = [previous.year, current.year];
  const rows = [previous.records['156'], previous.records['0'], current.records['156'], current.records['0']];
  if (rows.some((record) => !record)) return metric(periods, 'percentage_points', rows.filter(Boolean), null, 'MISSING_VERIFIED_YEAR');
  if (!comparablePeriods(rows[1], rows[3])) return metric(periods, 'percentage_points', rows, null, 'CROSS_YEAR_SCOPE_MISMATCH');
  const reason = ratioReason(rows[1], rows[0]) ?? ratioReason(rows[3], rows[2]);
  return metric(periods, 'percentage_points', rows, reason ? null :
    sharePointChange(...rows.map((record) => record.amount.value)), reason);
}

function partnerStructure(annual) {
  const candidates = Object.entries(annual.records).flatMap(([code, record]) => {
    const partner = classifyTradePartner(code);
    return partner.category === 'country_or_area' ? [{ code, ...partner, record }] : [];
  });
  const codesByIso = new Map();
  for (const { iso3 } of candidates) codesByIso.set(iso3, (codesByIso.get(iso3) ?? 0) + 1);
  const ambiguousAliases = [...codesByIso].filter(([, count]) => count > 1).map(([iso3]) => iso3);
  const ordered = candidates.filter(({ iso3 }) => !ambiguousAliases.includes(iso3)).sort((a, b) =>
    compareDecimals(b.record.amount.value, a.record.amount.value) || Number(a.code) - Number(b.code));
  const world = annual.records['0'];
  const comparable = world && ordered.length > 0 && ordered.every(({ record }) => ratioReason(world, record) === null);
  const subtotal = ordered.length > 0 ? sumDecimals(ordered.map(({ record }) => record.amount.value)) : null;
  const difference = comparable ? sumDecimals([world.amount.value, '-' + subtotal]) : null;
  return {
    status: ordered.length ? 'observed_subset' : 'not_calculable',
    universe: 'returned_country_or_area_rows',
    nationalRanking: { status: 'not_calculable', reason: annual.acquisitionStatus === 'not_run' ?
      'ALL_DETAIL_NOT_RUN' : 'PARTITION_COMPLETENESS_UNPROVEN' },
    releaseEvidence: annual.release, partnerCodeEvidence, coverage: annual.coverage, ambiguousAliases,
    baselineComparison: annual.baselineComparison,
    observations: annual.observations, world: valueMetric(annual, '0'),
    ranked: ordered.map(({ code, iso3, record }, index) => ({
      observedRank: index + 1, code, iso3, amount: metric([annual.year], 'USD', [record], record.amount.value),
      share: shareMetric(annual, code)
    })),
    observedCountryAreaSubtotal: comparable ? subtotal : null, worldLessObservedCountryAreaSubtotal: difference,
    reconciliationMeaning: 'comparison_to_returned_usable_country_area_rows_only',
    limitations: ['NOT_A_NATIONAL_RANKING', 'RETURNED_COUNT_IS_NOT_AN_AUTHORITATIVE_PARTITION_TOTAL', 'NO_OTHER_COUNTRY_RESIDUAL']
  };
}

function historicalAnnual(baseline) {
  return { year: 2024, acquisitionStatus: 'ok', release: {
    ...baseline.releaseEvidence, catalogFingerprint: catalogFingerprint(baseline.catalogs.before), evidence: baseline.evidence
  }, records: {
    '0': { ...baseline.records.world, releaseEvidenceLevel: baseline.releaseEvidence.level },
    '156': { ...baseline.records.china, releaseEvidenceLevel: baseline.releaseEvidence.level }
  } };
}

function analyze({ years, baseline, binding, evidenceOrigin, generatedAt, references, policy, validationVersion }) {
  if (!permits(policy, 'derivativeAnalysis')) throw new Error('Trade terms restrict analysis');
  if (typeof generatedAt !== 'string' || !Number.isFinite(Date.parse(generatedAt)) ||
    new Date(generatedAt).toISOString() !== generatedAt) throw new Error('Invalid trade analysis timestamp');
  for (const [year, sources] of Object.entries(years)) {
    if (!annualYears.includes(Number(year)) || String(Number(year)) !== year ||
      Object.keys(sources).some((name) => !['before', 'metadata', 'statistics', 'after'].includes(name)) ||
      !Object.values(sources).every((source) => source.result?.evidenceOrigin === evidenceOrigin)) {
      throw new Error('Invalid or mixed trade analysis sources');
    }
  }
  const revised = validationVersion === tradeAnalysisSchemaV2;
  const acquired = annualYears.map((year) => analyzeAnnualPublication(year, years[year] ?? {}, baseline, { revised }));
  const latest = acquired.at(-1);
  const historical = baseline ? historicalAnnual(baseline) : null;
  const series = historical && !latest.baselineComparison.conflicts.length && !Object.keys(latest.records).length
    ? [acquired[0], acquired[1], historical] : acquired;
  const rows = series.map((annual) => ({
    year: annual.year, releaseEvidence: annual.release, acquisitionStatus: annual.acquisitionStatus,
    world: valueMetric(annual, '0'), china: valueMetric(annual, '156'), chinaShare: shareMetric(annual)
  }));
  return {
    schemaVersion: validationVersion, algorithmVersion, country: 'SA', scope, periods: annualYears,
    generatedAt, evidenceOrigin, usage, baseline: binding ?? null, references, annual: rows,
    acquisition: acquired.map(({ year, acquisitionStatus, release, coverage, observations }) =>
      ({ year, acquisitionStatus, release, coverage, observations })),
    yoy: series.slice(1).map((year, index) => ({ year: year.year,
      world: growth([series[index], year], '0'), china: growth([series[index], year], '156'),
      chinaShareChange: pointChange(series[index], year) })),
    cagr: { intervals: 2, world: growth(series, '0'), china: growth(series, '156') },
    partnerStructure: partnerStructure(latest),
    gaps: {
      yearsWithoutWorld: rows.filter(({ world }) => world.status === 'not_calculable').map(({ year }) => year),
      yearsWithoutChina: rows.filter(({ china }) => china.status === 'not_calculable').map(({ year }) => year),
      yearsWithoutChinaShare: rows.filter(({ chinaShare }) => chinaShare.status === 'not_calculable').map(({ year }) => year),
      nationwidePartnerCoverage: 'not_proven'
    },
    permission: { internalResearch: true, publicDisplay: false, sharedCache: false, userExport: false,
      commercialApi: false, thirdPartyModelTransfer: false }
  };
}

export function analyzeSaTradeFixtures(years, { policy, generatedAt = new Date().toISOString(),
  validationVersion = tradeAnalysisSchema } = {}) {
  return analyze({ years, policy, generatedAt, evidenceOrigin: 'fixture', references: null,
    validationVersion: tradeAnalysisVersion(validationVersion) });
}

async function loadAnnualArchives({ directory, planSha256, authorizationSha256, archiveIds, baseline, policy }) {
  const verified = await verifyTradePlan(directory, planSha256);
  if (verified.plan.schemaVersion !== trendPlanSchema || !isDeepStrictEqual(verified.plan.frozenEvidence, baseline) ||
    !verified.executionStarted || verified.unconfirmed !== 0 || !sha256.test(authorizationSha256 ?? '')) {
    throw new Error('Annual trade archives require a completed, approved execution');
  }
  const base = verified.plan.directory.realPath;
  const read = async (name, optional = false) => {
    try {
      return JSON.parse(await fs.readFile(path.join(base, name)));
    } catch (error) {
      if (optional && error.code === 'ENOENT') return null;
      throw error;
    }
  };
  const claim = await read('execution-claim.json');
  if (claim.authorizationSha256 !== authorizationSha256) throw new Error('Annual trade authorization mismatch');
  const repository = new StatisticsRepository({ directory: base, evidenceOrigin: 'live' });
  const years = {};
  const used = new Set();
  let stopped = false;
  let missingRequiredResult = false;
  let completedAt = null;
  for (const step of verified.plan.requests) {
    const prefix = 'request-' + step.number;
    const result = await read(prefix + '.result.json', true);
    const year = step.query.period;
    const annual = years[year] ??= { sources: {}, gate: {} };
    const allowed = trendStepAllowed(step, annual.gate, baseline.catalogFingerprint);
    if (!result) {
      if (allowed) missingRequiredResult = true;
      continue;
    }
    const reservation = await read(prefix + '.reserved.json');
    const reservedAt = Date.parse(reservation.reservedAt);
    const end = Date.parse(result.completedAt);
    if (stopped || missingRequiredResult || !allowed ||
      !(Date.parse(claim.startedAt) <= reservedAt && reservedAt <= end) ||
      (completedAt !== null && reservedAt - completedAt < verified.plan.budget.minIntervalMs) ||
      reservedAt - Date.parse(claim.startedAt) >= verified.plan.budget.activeLimitMs) {
      throw new Error('Annual trade receipt violates the sealed request sequence');
    }
    completedAt = end;
    if (!['ok', 'empty'].includes(result.acquisitionStatus)) {
      if (archiveIds[step.number] !== undefined) throw new Error('Trade archive mapped to a failed request');
      stopped = true;
      continue;
    }
    const archiveId = archiveIds[step.number];
    if (!sha256.test(archiveId ?? '') || used.has(archiveId) || result.httpStatus !== 200 || result.transportAttempts !== 1) {
      throw new Error('Annual trade receipt lacks a unique successful archive');
    }
    used.add(archiveId);
    const archived = await repository.read(archiveId, { policy, includeRaw: true, use: 'derivativeAnalysis' });
    if (archived.provenance.responseSha256 !== result.responseSha256 || archived.acquisitionStatus !== result.acquisitionStatus ||
      archived.httpStatus !== 200 || archived.transportAttempts !== 1 || archived.request.queryHash !== step.queryHash) {
      throw new Error('Trade archive and receipt mismatch');
    }
    annual.sources[step.role] = { archiveId, result: archived, reservedAt: reservation.reservedAt, completedAt: result.completedAt };
    annual.gate = observeTrendStep(step, annual.gate, archived, 'live');
    if (!(Date.parse(archived.provenance.retrievedAt) >= reservedAt && Date.parse(archived.provenance.retrievedAt) <= end)) {
      throw new Error('Trade archive capture lies outside the receipt');
    }
    if (step.role === 'before' && !('before' in annual.gate)) throw new Error('Invalid before-catalog archive');
  }
  if (used.size !== Object.keys(archiveIds).length) throw new Error('Unbound annual trade input');
  return Object.fromEntries(Object.entries(years).map(([year, annual]) => [year, annual.sources]));
}

export async function analyzeSaTradeArchives({ originalDirectory, supplementDirectory, sourceRun = null,
  policy, generatedAt = new Date().toISOString(), validationVersion = tradeAnalysisSchema }) {
  tradeAnalysisVersion(validationVersion);
  const binding = await loadFrozenSaTrendBaseline({ originalDirectory, supplementDirectory, policy });
  const baseline = verifiedBaselineReview(binding);
  const years = sourceRun ? await loadAnnualArchives({ ...sourceRun, baseline: binding, policy }) : {};
  const references = sourceRun ? { planSha256: sourceRun.planSha256, authorizationSha256: sourceRun.authorizationSha256,
    archiveIds: { ...sourceRun.archiveIds } } : null;
  return analyze({ years, baseline, binding, policy, generatedAt, evidenceOrigin: 'live', references, validationVersion });
}

export async function verifySaTradeAnalysis(id, repository, sources) {
  const saved = await repository.readAnalysis(id, { policy: sources.policy, validationVersion: sources.validationVersion });
  if (saved.evidenceOrigin !== 'live') throw new Error('Only live archive analysis is verified through this entry point');
  const replayed = await analyzeSaTradeArchives({ ...sources, generatedAt: saved.generatedAt });
  if (!isDeepStrictEqual(saved, replayed)) throw new Error('Trade analysis does not match the verified source replay');
  return replayed;
}
