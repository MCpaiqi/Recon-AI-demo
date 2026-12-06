import { executeTradeDataProvider } from './trade-data-provider.js';
import { normalizeTradeRecord } from './importer-normalizer.js';
import { aggregateImporterRecords, aggregateTradeMetrics } from './importer-aggregator.js';
import { createTradeEvidence } from './trade-evidence.js';
import { tradeObservationIdentity } from './trade-observation.js';
import { tradeImporterToCompany, tradeRecordProvenance } from './trade-importer-company-adapter.js';
import { assessProductScope } from '../company/product-scope.js';
import { countryKey } from '../company/country-scope.js';
import { isEvidenceDate, mergeEvidenceRecords } from '../../evidence/evidence-record.js';
import { adaptTradeEvidence, evidenceLink } from '../../evidence/legacy-evidence-adapters.js';
import { isRunStop, waitForSignal } from '../../providers/operation-context.js';

export async function runTradeDataProviders({
  providers = [], country, hsCodes = [], productConcept = {}, productVocabulary = {},
  hsMappings = [], hsMappingEvidenceRecords = [], dateRange = null, limit = 50, evidenceOrigin, budget
}) {
  const configuredProviders = (Array.isArray(providers) ? providers : []).filter((provider) => provider?.searchImporters || provider?.findImporters);
  if (!configuredProviders.length) return unavailableResult('TRADE_DATA_PROVIDER_NOT_CONFIGURED');

  const warnings = [];
  const providerRuns = [];
  const normalizedRecords = [];
  const evidenceByRecord = new Map();
  const normalizedEvidenceByRecord = new Map();
  const identityByRecord = new Map();
  const targetMetricsByRecord = new Map();
  let invalidRecordCount = 0;
  let successfulProviderCount = 0;
  const query = {
    country: country.country,
    hsCodes: unique(hsCodes.flatMap((item) => [item.globalHsCode?.code, item.countryHsCode?.code])).map(digits).filter(Boolean),
    productKeywords: productKeywords(productConcept),
    productConcept,
    dateRange,
    limit
  };

  for (const provider of configuredProviders) {
    if (budget?.stopReason()) {
      budget.noteStop(budget.stopReason());
      break;
    }
    const startedAt = Date.now();
    try {
      const invoke = () => executeTradeDataProvider(provider, query, budget?.context);
      const response = await (provider.honorsDiscoverySignal ? invoke() : waitForSignal(budget?.signal, invoke));
      const sourceType = trustedProviderSourceType(provider, response.metadata.sourceType);
      const metadata = { ...response.metadata, sourceType };
      providerRuns.push({
        ...metadata,
        status: response.status,
        reason: response.reason,
        resultCount: response.results.length,
        durationMs: Date.now() - startedAt
      });
      if (response.status !== 'success') continue;
      successfulProviderCount += 1;
      if (response.metadata.pageFailure) {
        if (isRunStop(response.metadata.pageFailure)) budget?.noteStop(response.metadata.pageFailure.code);
        else warnings.push(normalizeWarning(response.metadata.pageFailure, provider));
      }
      for (const rawRecord of response.results.slice(0, limit)) {
        const record = normalizeTradeRecord({
          ...rawRecord,
          raw: rawRecord?.raw || rawRecord,
          source: rawRecord?.source || metadata.provider,
          retrievedAt: rawRecord?.retrievedAt || metadata.retrievedAt,
          providerSourceType: sourceType,
          providerId: metadata.provider,
          providerReliability: metadata.reliability
        }, {
          defaultCountry: country.country,
          countryAliases: [country.name, ...(country.countryAliases || [])],
          retrievedAt: metadata.retrievedAt,
          importerCountryValues: sourceType === 'csv' ? csvImporterCountries(rawRecord, provider) : undefined
        });
        if (!record) {
          invalidRecordCount += 1;
          continue;
        }
        const legacy = createTradeEvidence(record, metadata);
        const dateIssues = [];
        const retrievedAt = sourceDate(rawRecord?.retrievedAt || metadata.retrievedAt, legacy.retrievedAt, 'retrievedAt', dateIssues);
        const eventAt = sourceDate(rawRecord?.shipmentDate, legacy.shipmentDate, 'eventAt', dateIssues);
        const origin = sourceType === 'mock' ? 'fixture' : isDataSource(sourceType) ? evidenceOrigin : null;
        const normalized = adaptTradeEvidence(legacy, { origin, retrievedAt, eventAt });
        const provenance = tradeRecordProvenance(record, normalized);
        const productOptions = {
          productConcept, productVocabulary, hsMappings, evidenceOrigin,
          evidenceRecords: [...provenance.evidenceRecords, ...hsMappingEvidenceRecords]
        };
        const observation = assessTradeRecord(record, {
          country, origin: normalized?.origin ?? null, legacy, provenance, productOptions, retrievedAt, eventAt
        });
        const link = { ...evidenceLink(legacy, normalized), ...(dateIssues.length ? { dateIssues } : {}) };
        normalizedRecords.push(record);
        evidenceByRecord.set(record, legacy);
        identityByRecord.set(record, provenance);
        targetMetricsByRecord.set(record, observation.targetMetrics);
        normalizedEvidenceByRecord.set(record, { legacy, link, provenance, observation, retrievedAt });
      }
    } catch (error) {
      const normalizedError = normalizeWarning(error, provider);
      const stopped = budget?.stopReason() || (isRunStop(error) ? error.code : null);
      if (stopped) budget?.noteStop(stopped);
      else warnings.push(normalizedError);
      providerRuns.push({
        provider: provider.name || provider.constructor?.name || 'trade_data_provider',
        sourceType: provider.metadata?.sourceType || provider.sourceType || 'api',
        country: country.country,
        query,
        retrievedAt: new Date().toISOString(),
        total: null,
        hasMore: false,
        status: 'failed',
        reason: stopped || normalizedError.code,
        resultCount: 0,
        durationMs: Date.now() - startedAt
      });
    }
  }

  if (!successfulProviderCount) {
    return {
      ...unavailableResult(providerRuns.some((run) => run.status === 'failed')
        ? 'TRADE_DATA_PROVIDER_FAILED'
        : 'TRADE_DATA_PROVIDER_UNAVAILABLE'),
      warnings,
      providerRuns,
      invalidRecordCount
    };
  }

  const hasRealRecords = normalizedRecords.some((record) => isDataSource(record.providerSourceType));
  const hasLegacyRecords = normalizedRecords.some((record) => record.providerSourceType === 'legacy');
  const recordsForAggregation = hasRealRecords
    ? normalizedRecords.filter((record) => isDataSource(record.providerSourceType))
    : hasLegacyRecords
      ? normalizedRecords.filter((record) => record.providerSourceType === 'legacy')
    : normalizedRecords;
  const importers = aggregateImporterRecords(recordsForAggregation, { evidenceByRecord, identityByRecord, targetMetricsByRecord });
  const hsConfidenceByCode = confidenceByHsCode(hsCodes);
  const companies = importers.filter((importer) => evidenceOrigin !== 'live' || importer.dataStatus !== 'mock')
    .map((importer) => tradeImporterToCompany(importer, { country, hsConfidenceByCode, normalizedEvidenceByRecord }));
  const included = new Set(recordsForAggregation);
  const observations = normalizedRecords.map((record) => {
    const { observation } = normalizedEvidenceByRecord.get(record);
    return included.has(record) ? observation : { ...observation, legacyEvidenceId: null };
  });
  const usedMappings = new Set(observations.flatMap(({ product, targetMetrics }) => [
    ...product.evidenceIds, ...targetMetrics.flatMap(({ evidenceIds }) => evidenceIds)
  ]));
  return {
    status: hasRealRecords || !normalizedRecords.length ? 'success' : hasLegacyRecords ? 'legacy' : 'mock',
    reason: null,
    importers,
    evidence: uniqueEvidence(recordsForAggregation.map((record) => evidenceByRecord.get(record))),
    evidenceRecords: mergeEvidenceRecords(
      normalizedRecords.flatMap((record) => normalizedEvidenceByRecord.get(record).provenance.evidenceRecords),
      hsMappingEvidenceRecords.filter(({ id }) => usedMappings.has(id))
    ),
    evidenceLinks: recordsForAggregation.map((record) => normalizedEvidenceByRecord.get(record).link),
    companies,
    observations,
    warnings,
    providerRuns,
    invalidRecordCount
  };
}

function csvImporterCountries(raw, provider) {
  // The mapped field can contain a configured default, so use the original row fields.
  const columns = [provider.fieldMap?.importerCountry, provider.fieldMap?.addressCountry,
    'importerCountry', 'importer_country', 'buyer_country', 'country', 'addressCountry', 'address_country'];
  return columns.filter(Boolean).map((key) => raw?.raw?.[key]);
}

function trustedProviderSourceType(provider, reported) {
  const configured = provider.metadata?.sourceType || provider.sourceType;
  if (configured === 'mock' || reported === 'mock') return 'mock';
  if (configured === 'legacy' || reported === 'legacy') return 'legacy';
  return reported;
}

function isDataSource(sourceType) {
  return sourceType === 'api' || sourceType === 'csv';
}

function assessTradeRecord(record, { country, origin, legacy, provenance, productOptions, retrievedAt, eventAt }) {
  const facts = provenance.facts.filter(({ field }) => field === 'productMention' || field === 'tradeHsCode');
  const product = assessProductScope(facts, productOptions);
  const countryScope = assessImporterCountry(record, provenance.facts, country.country);
  const metricsAllowed = isDataSource(record.providerSourceType) && origin && countryScope.status === 'matched' && product.status === 'matched';
  const explicit = metricsAllowed ? provenance.metricParts.flatMap((part) => {
    const scope = assessProductScope(part.facts, productOptions);
    return part.metricsEvidenceId && exclusivelyInScope(part.facts, scope, productOptions)
      ? [tradeMetrics(part, [...scope.evidenceIds, part.metricsEvidenceId])] : [];
  }) : [];
  const wholeRow = metricsAllowed && exclusivelyInScope(facts, product, productOptions);
  const reportedMetrics = tradeMetrics(record, provenance.metricsEvidenceId ? [provenance.metricsEvidenceId] : []);
  const targetMetrics = explicit.length ? explicit : wholeRow
    ? [{ ...reportedMetrics, evidenceIds: unique([...reportedMetrics.evidenceIds, ...product.evidenceIds]) }] : [];
  return {
    provider: record.providerId,
    providerSourceType: record.providerSourceType,
    sourceRecordId: record.sourceRecordId,
    sourceUrl: record.sourceUrl,
    origin,
    retrievedAt,
    eventAt,
    legacyEvidenceId: legacy.id,
    evidenceIds: provenance.evidenceRecords.map(({ id }) => id),
    country: countryScope,
    product,
    reportedProducts: unique(facts.filter(({ field }) => field === 'productMention').map(({ value }) => value)),
    reportedHsCodes: unique(facts.filter(({ field }) => field === 'tradeHsCode').map(({ value }) => value)),
    reportedMetrics,
    reportedProductMetrics: provenance.metricParts.map((part) => ({
      products: unique(part.facts.filter(({ field }) => field === 'productMention').map(({ value }) => value)),
      hsCodes: unique(part.facts.filter(({ field }) => field === 'tradeHsCode').map(({ value }) => value)),
      productEvidenceIds: unique(part.facts.flatMap(({ evidenceIds }) => evidenceIds)),
      ...tradeMetrics(part, part.metricsEvidenceId ? [part.metricsEvidenceId] : [])
    })),
    metricScope: targetMetrics.length ? 'target_product' : metricsAllowed ? 'unallocated' : 'excluded',
    targetMetrics
  };
}

function assessImporterCountry(record, facts, targetCountry) {
  const codes = unique(record.importerCountries.map(({ code }) => code));
  return importerCountryAssessment(codes, facts, targetCountry);
}

function importerCountryAssessment(codes, facts, targetCountry) {
  const ids = unique(facts.filter(({ field, status }) =>
    ['importerCountry', 'reportedImporterCountry'].includes(field) && ['supported', 'conflicting'].includes(status))
    .flatMap(({ evidenceIds }) => evidenceIds));
  const status = !ids.length || !codes.length ? 'unknown'
    : codes.length > 1 ? 'conflicting' : codes[0] === targetCountry ? 'matched' : 'mismatched';
  const reason = status === 'conflicting' ? 'CONFLICT' : status.toUpperCase();
  return { status, relation: status === 'matched' ? 'importer_country' : null, evidenceIds: ids, reasonCodes: ['TRADE_IMPORTER_COUNTRY_' + reason] };
}

export function rescopeCompanyTrade(company, context) {
  if (!company.tradeDataStatus) return company;
  const ownRecords = new Map((company.evidenceRecords || []).map((record) => [record.id, record]));
  const options = { ...context, evidenceRecords: [...ownRecords.values(), ...context.hsMappingEvidenceRecords] };
  const latestRows = new Map();
  const observations = (company.tradeObservations || []).map((row) => {
    const ownIds = new Set((row.evidenceIds || []).filter((id) => {
      const record = ownRecords.get(id);
      return record?.sourceType === 'trade_data' && record.origin === row.origin;
    }));
    const facts = (company.facts || []).filter(({ status }) => ['supported', 'conflicting'].includes(status)).flatMap((fact) => {
      const evidenceIds = fact.evidenceIds.filter((id) => ownIds.has(id));
      return evidenceIds.length ? [{ ...fact, evidenceIds }] : [];
    });
    const productFacts = facts.filter(({ field }) => ['productMention', 'tradeHsCode'].includes(field));
    const codes = unique(facts.filter(({ field }) => field === 'importerCountry')
      .map(({ value }) => countryKey(value, context.country)));
    const country = importerCountryAssessment(codes, facts, countryKey(context.country.country, context.country));
    const product = assessProductScope(productFacts, options);
    const allowed = isDataSource(row.providerSourceType) && row.origin && country.status === 'matched' && product.status === 'matched';
    const explicit = allowed ? (row.reportedProductMetrics || []).flatMap((part) => {
      const partFacts = productFacts.filter(({ field, value, evidenceIds }) =>
        (field === 'productMention' ? part.products : part.hsCodes)?.includes(value)
        && (!part.productEvidenceIds || evidenceIds.some((id) => part.productEvidenceIds.includes(id))));
      const scope = assessProductScope(partFacts, options);
      return part.evidenceIds?.some((id) => ownIds.has(id)) && exclusivelyInScope(partFacts, scope, options)
        ? [{ ...part, evidenceIds: unique([...scope.evidenceIds, ...part.evidenceIds.filter((id) => ownIds.has(id))]) }] : [];
    }) : [];
    const reported = row.reportedMetrics;
    const whole = allowed && reported?.evidenceIds?.some((id) => ownIds.has(id)) && exclusivelyInScope(productFacts, product, options);
    const targetMetrics = explicit.length ? explicit : whole
      ? [{ ...reported, evidenceIds: unique([...reported.evidenceIds.filter((id) => ownIds.has(id)), ...product.evidenceIds]) }] : [];
    const key = tradeObservationIdentity(row);
    const order = Date.parse(row.retrievedAt) || 0;
    if (targetMetrics.length && (!latestRows.has(key) || latestRows.get(key).order <= order)) {
      latestRows.set(key, { order, targetMetrics });
    }
    return { ...row, country, product, targetMetrics, metricScope: targetMetrics.length ? 'target_product' : allowed ? 'unallocated' : 'excluded' };
  });
  const { dataStatus, ...metrics } = aggregateTradeMetrics([...latestRows.values()].flatMap(({ targetMetrics }) => targetMetrics));
  const tradeDataStatus = ['mock', 'legacy'].includes(company.tradeDataStatus) ? company.tradeDataStatus : dataStatus;
  return { ...company, ...metrics, tradeDataStatus, importActivity: tradeDataStatus === 'confirmed', tradeObservations: observations };
}

function exclusivelyInScope(facts, scope, options) {
  if (scope.status !== 'matched' || scope.reasonCodes.some((code) => ['PRODUCT_TEXT_MIXED', 'TRADE_HS_SCOPE_MIXED'].includes(code))) return false;
  const text = facts.filter(({ field, value }) => field === 'productMention' && value);
  const hs = facts.filter(({ field }) => field === 'tradeHsCode');
  // Whole-row totals require scope support for every independently reported product.
  if (text.length && !scope.reasonCodes.includes('PRODUCT_TEXT_MATCH')) return false;
  if (new Set(text.map(({ value }) => value)).size > 1
    && text.some((fact) => assessProductScope([fact], options).status !== 'matched')) return false;
  return new Set(hs.map(({ value }) => value)).size <= 1
    || hs.every((fact) => assessProductScope([fact], options).status === 'matched');
}

function tradeMetrics(record, evidenceIds) {
  const keys = ['aggregate', 'shipmentCount', 'supplierCount', 'firstImportDate', 'lastImportDate', 'shipmentDate',
    'quantity', 'quantityUnit', 'value', 'totalValue', 'currency', 'currencies', 'dataStatus', 'exporterName', 'exporterCountry',
    'suppliers', 'originCountry', 'originCountries'];
  return { ...Object.fromEntries(keys.map((key) => [key, record[key] ?? null])), evidenceIds };
}

function sourceDate(value, fallback, field, issues) {
  if (value == null || value === '') return isEvidenceDate(fallback) ? fallback : null;
  if (isEvidenceDate(value)) return value;
  if (typeof value === 'string') {
    // Allow the provider's date-only YYYY/M/D form without inventing a time.
    const calendar = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(value.trim());
    if (calendar) {
      const day = [calendar[1], calendar[2].padStart(2, '0'), calendar[3].padStart(2, '0')].join('-');
      if (isEvidenceDate(day)) return day;
    }
  }
  issues.push({ field, code: 'INVALID_SOURCE_DATE' });
  return null;
}

function unavailableResult(reason) {
  return {
    status: 'unavailable',
    reason,
    importers: [],
    evidence: [],
    evidenceRecords: [],
    evidenceLinks: [],
    companies: [],
    observations: [],
    warnings: [],
    providerRuns: [],
    invalidRecordCount: 0
  };
}

function normalizeWarning(error, provider) {
  return {
    code: error?.code || 'TRADE_DATA_PROVIDER_ERROR',
    provider: provider.name || provider.constructor?.name || 'trade_data_provider',
    httpStatus: error?.httpStatus ?? error?.status ?? null,
    message: error?.message || 'Trade Data Provider failed'
  };
}

export function confidenceByHsCode(hsCodes) {
  const values = new Map();
  for (const item of hsCodes) {
    for (const code of [item.globalHsCode?.code, item.countryHsCode?.code].filter(Boolean)) {
      values.set(digits(code), Math.max(values.get(digits(code)) || 0, normalizeRatio(item.confidence)));
    }
  }
  return values;
}

function productKeywords(productConcept) {
  return unique([
    productConcept.category,
    ...(productConcept.material || []),
    ...(productConcept.application || []),
    ...(productConcept.synonyms || [])
  ]);
}

function normalizeRatio(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.min(1, number > 1 ? number / 100 : number)) : 0;
}

function unique(value) {
  const values = Array.isArray(value) ? value : value ? [value] : [];
  return [...new Set(values.map((item) => String(item || '').trim()).filter(Boolean))];
}

function digits(value) {
  return String(value || '').replace(/\D/g, '');
}

function uniqueEvidence(values) {
  const seen = new Set();
  return values.filter((item) => item?.id && !seen.has(item.id) && seen.add(item.id));
}
