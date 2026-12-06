import { findMarketProduct } from '../market-research/product-lexicon.js';
import { annualYears, scope } from './contract.js';

const productId = 'stainless_steel_kitchen_sink';
const scopeSummary = { code: scope.code, label: scope.label, scopeRelation: scope.scopeRelation };
const missing = (reason) => ({ value: null, status: 'not_calculable', reason });
const synthetic = (value) => ({ value, status: 'available', reason: null });
const identity = ({ reportId, ...context }, mode) => ({ mode, reportId, scope: scopeSummary, context });
const unavailableGrowth = () => missing('MISSING_VERIFIED_YEAR');

export function matchedTradeContext(report) {
  const { product, country } = report.input ?? {};
  if (country?.code !== 'SA' || typeof product !== 'string' || findMarketProduct(product)?.id !== productId) return null;
  return { reportId: report.id, countryCode: 'SA', productId, product };
}

export function demoTradeProjection(context) {
  const numbers = [['1250000.00', '312500.00', '25.00'], null, ['1600000.00', '352000.00', '22.00']];
  return {
    ...identity(context, 'demo'), usage: 'synthetic_demo',
    years: annualYears.map((year, index) => {
      const sample = numbers[index];
      return {
        year, source: sample ? 'synthetic' : 'missing',
        world: sample ? synthetic(sample[0]) : missing('SLICE_NOT_RUN'),
        china: sample ? synthetic(sample[1]) : missing('SLICE_NOT_RUN'),
        share: sample ? synthetic(sample[2]) : missing('WORLD_SLICE_NOT_RUN'),
        yoy: index === 0 ? missing('NO_PREVIOUS_YEAR') : unavailableGrowth(),
        releaseEvidenceLevel: 'synthetic', records: [], sourceDetails: null
      };
    }),
    partners: { status: 'unavailable', httpStatus: null },
    cagr: unavailableGrowth(), sharePointChange: unavailableGrowth()
  };
}

const metric = ({ value, status, reason }) => ({ value, status, reason });

function evidence(entry) {
  const release = entry.releaseEvidence;
  const historical = Boolean(release.evidence?.oldCatalog);
  const references = [entry.world, entry.china].flatMap(({ records }) => records);
  if (!references.length) return { source: 'missing', records: [], sourceDetails: null };
  const first = references[0];
  const records = references.map((record) => ({
    partnerCode: record.dimensions.partnerCode, archiveId: record.archiveId, location: record.location,
    field: record.field, fieldEvidenceId: record.fieldEvidenceId, retrievedAt: historical
      ? release.evidence[record.dimensions.partnerCode === '0' ? 'world' : 'china'].retrievedAt
      : release.evidence.statistics.retrievedAt
  }));
  return {
    source: historical ? 'historical_r2' : 'current_run', records,
    sourceDetails: {
      publisher: 'UN Comtrade', reportingAuthority: 'GASTAT', classification: first.dimensions.classificationCode,
      valuation: first.valuation, currency: first.currency, tradeSystem: first.dimensions.tradeSystem,
      partnerRole: first.dimensions.partnerRole, confirmedReleaseId: release.confirmedReleaseId,
      collectionTime: records[0].retrievedAt
    }
  };
}

// Accepts only the server-replayed analysis selected by the archive reader.
export function internalTradeProjection(context, analysisId, analysis, partnerHttpStatus) {
  if (analysis.evidenceOrigin !== 'live' || analysis.usage !== 'internal_research' ||
    analysis.country !== context.countryCode || analysis.scope.code !== scope.code ||
    analysis.scope.scopeRelation !== scope.scopeRelation || analysis.annual.length !== annualYears.length ||
    analysis.annual.some((entry, index) => entry.year !== annualYears[index])) {
    throw new Error('Invalid internal trade analysis scope');
  }
  return {
    ...identity(context, 'internal'), usage: 'internal_research', analysisId,
    years: analysis.annual.map((entry, index) => ({
      year: entry.year, ...evidence(entry), world: metric(entry.world), china: metric(entry.china),
      share: metric(entry.chinaShare), yoy: index === 0 ? missing('NO_PREVIOUS_YEAR') : metric(analysis.yoy[index - 1].world),
      releaseEvidenceLevel: entry.releaseEvidence.level
    })),
    partners: { status: 'failed', httpStatus: partnerHttpStatus },
    cagr: metric(analysis.cagr.world), sharePointChange: metric(analysis.yoy.at(-1).chinaShareChange)
  };
}
