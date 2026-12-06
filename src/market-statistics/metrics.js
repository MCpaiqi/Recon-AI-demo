import { describeDataset, permits } from './contract.js';
import { compareDecimals, percentage } from './decimal.js';

const scope = describeDataset().scope;
const unavailable = (reason) => ({ status: 'not_calculable', reason });

function pickSlice(results, partnerCode) {
  const matches = results.filter((result) => result.request?.query?.partnerCode === partnerCode);
  const usable = matches.filter((result) => result.acquisitionStatus === 'ok' && result.directSliceUsable);
  const records = usable.flatMap((result) => result.statistics).filter((record) => record.verification === 'verified');
  const competing = matches.filter((result) => result.acquisitionStatus === 'ok')
    .flatMap((result) => result.statistics).filter((record) => record.verification === 'verified');
  if (new Set(competing.map((record) => record.recordVersionId)).size > 1) return { reason: 'CONFLICTING_RECORDS' };
  if (records.length === 0) return { reason: matches.length ? 'UNVERIFIED_SLICE' : 'SLICE_NOT_RUN' };
  return { record: records[0] };
}

export function tradeRecordAmount(record) {
  if (!record.statisticalValuation) return null;
  const key = record.statisticalValuation === 'CIF' ? 'cifvalue' : 'fobvalue';
  const measure = record.measures[key];
  if (measure?.value == null || !['present', 'confirmed_zero'].includes(measure.availability) ||
    !measure.currency || measure.valuation !== record.statisticalValuation) return null;
  return {
    value: measure.value, currency: measure.currency, valuation: measure.valuation,
    recordVersionId: record.recordVersionId, field: key, evidenceId: measure.evidenceId, availability: measure.availability,
    estimated: measure.estimated, location: record.location + '/' + key
  };
}

export function comparableTradeRows(world, partner) {
  const fields = [
    'reporterCode', 'period', 'typeCode', 'freqCode', 'cmdCode', 'classificationCode', 'isOriginalClassification',
    'flowCode', 'partner2Code', 'customsCode', 'motCode', 'mosCode', 'tradeSystem', 'partnerRole', 'recordNature'
  ];
  return world.datasetId === partner.datasetId && fields.every((field) =>
    world.dimensions[field] !== null && world.dimensions[field] === partner.dimensions[field]);
}

export function calculateTradeMetrics({ country, results, policy }) {
  const noMetrics = (reason) => ({ annualImport: unavailable(reason), chinaShare: unavailable(reason) });
  if (!permits(policy, 'derivativeAnalysis')) return noMetrics('TERMS_RESTRICTED');
  const market = results.filter((result) => result.request?.query?.country === country);
  if (new Set(market.map((result) => result.evidenceOrigin)).size > 1) return noMetrics('MIXED_EVIDENCE_ORIGINS');
  const world = pickSlice(market, '0');
  if (!world.record) return noMetrics('WORLD_' + world.reason);
  const total = tradeRecordAmount(world.record);
  if (!total) return noMetrics('WORLD_AMOUNT_UNAVAILABLE');
  const evidenceOrigin = market[0].evidenceOrigin;
  const annualImport = {
    status: 'available', evidenceOrigin, title: 'HS 732410 不锈钢水槽及洗面盆进口额',
    country, period: world.record.dimensions.period, scope, amount: total, dimensions: world.record.dimensions,
    confirmedReleaseId: world.record.confirmedReleaseId, algorithm: 'annual-reported-world-v1'
  };
  const result = (reason) => ({ annualImport, chinaShare: unavailable(reason) });
  const china = pickSlice(market, '156');
  if (!china.record) return result('CHINA_' + china.reason);
  if (!comparableTradeRows(world.record, china.record)) return result('DIMENSION_MISMATCH');
  if (world.record.confirmedReleaseId === null ||
    world.record.confirmedReleaseId !== china.record.confirmedReleaseId) return result('RELEASE_NOT_COMPARABLE');
  const part = tradeRecordAmount(china.record);
  if (!part) return result('CHINA_AMOUNT_UNAVAILABLE');
  if (part.currency !== total.currency || part.valuation !== total.valuation) return result('VALUATION_OR_CURRENCY_MISMATCH');
  if (compareDecimals(total.value, '0') <= 0) return result('ZERO_DENOMINATOR');
  if (compareDecimals(part.value, total.value) > 0) return result('NUMERATOR_EXCEEDS_WORLD');
  return {
    annualImport,
    chinaShare: {
      status: 'available', evidenceOrigin, value: percentage(part.value, total.value), unit: 'percent',
      numerator: part, denominator: total, confirmedReleaseId: world.record.confirmedReleaseId,
      scope, country, period: world.record.dimensions.period, partnerRole: china.record.dimensions.partnerRole,
      partitionCoverage: 'unknown', algorithm: 'same-release-china-per-world-half-even-2-v1'
    }
  };
}
