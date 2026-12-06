import { companyIdentityProfile, matchCompanyIdentity } from '../company/company-identity.js';
import { unorderedTradeValues } from './trade-observation.js';

export function aggregateImporterRecords(records, {
  evidenceByRecord = new Map(), identityByRecord = new Map(), targetMetricsByRecord
} = {}) {
  const rows = [];
  const seenRecords = new Set();
  for (const record of Array.isArray(records) ? records : []) {
    if (!record?.importerName) continue;
    const recordIdentity = tradeRecordIdentity(record);
    if (seenRecords.has(recordIdentity)) continue;
    seenRecords.add(recordIdentity);
    const identity = identityByRecord.get(record) || record;
    const profile = companyIdentityProfile(identity);
    const order = [profile.identifiers.length ? 0 : profile.profileUrls.length ? 1 : profile.officialDomains.length ? 2 : 3,
      profile.identifiers, profile.profileUrls, profile.officialDomains, profile.names, recordIdentity];
    rows.push({ record, identity, order: JSON.stringify(order) });
  }
  const groupByRow = groupImporterRows(rows);
  const importers = new Map();
  for (const { record } of rows) {
    const group = groupByRow.get(record);
    const importer = importers.get(group) || createImporter(record);
    importers.set(group, importer);
    mergeRecord(importer, record, evidenceByRecord);
  }
  return [...importers.values()].map((importer) => {
    for (const metric of distinctShipmentMetrics(importer.sourceRecords, targetMetricsByRecord)) mergeMetrics(importer, metric);
    return finalizeImporter(importer);
  });
}

function groupImporterRows(rows) {
  const groupByRow = new Map();
  const groups = [];
  // Establish corroborated identities before matching rows that could fit more than one.
  for (const { record, identity } of [...rows].sort((left, right) => left.order.localeCompare(right.order))) {
    const matches = groups.filter((members) => {
      const decisions = members.map((other) => matchCompanyIdentity(other, identity).decision);
      return decisions.includes('same') && !decisions.includes('different');
    });
    const group = matches.length === 1 ? matches[0] : [];
    if (matches.length !== 1) groups.push(group);
    group.push(identity);
    groupByRow.set(record, group);
  }
  return groupByRow;
}

function distinctShipmentMetrics(records, targetMetricsByRecord) {
  const entries = new Map();
  for (const record of records) {
    const metrics = targetMetricsByRecord ? targetMetricsByRecord.get(record) || [] : [record];
    if (!metrics.length) continue;
    const key = record.sourceRecordId
      ? JSON.stringify([record.providerSourceType, record.providerId || record.source, record.sourceRecordId])
      : record;
    const previous = entries.get(key);
    const order = JSON.stringify([record.retrievedAt || '', tradeRecordIdentity(record)]);
    if (!previous || previous.order < order) entries.set(key, { order, metrics });
  }
  return [...entries.values()].flatMap(({ metrics }) => metrics);
}

export function aggregateTradeMetrics(metrics) {
  const importer = createImporter({});
  for (const metric of metrics) mergeMetrics(importer, metric);
  const { shipmentCount, supplierCount, totalValue, firstImportDate, lastImportDate, suppliers, originCountries, currencies, dataStatus } = finalizeImporter(importer);
  return { shipmentCount, supplierCount, totalValue, firstImportDate, lastImportDate, suppliers, originCountries, currencies, dataStatus };
}

function createImporter(record) {
  return {
    companyName: record.importerName,
    aliases: [],
    country: record.importerCountry || null,
    hsCodes: [],
    products: [],
    shipmentCount: null,
    firstImportDate: null,
    lastImportDate: null,
    supplierCount: null,
    suppliers: [],
    originCountries: [],
    totalValue: null,
    currencies: [],
    sourceRecords: [],
    evidenceIds: [],
    sources: ['trade_data'],
    dataStatus: 'unknown',
    providerSourceTypes: [],
    _importerCountries: [],
    _detailShipmentCount: 0,
    _detailValueTotal: 0,
    _hasDetailValue: false,
    _hasValueWithoutCurrency: false,
    _explicitShipmentCount: null,
    _explicitSupplierCount: null,
    _explicitTotalValue: null
  };
}

function mergeRecord(importer, record, evidenceByRecord) {
  addMany(importer.aliases, record.importerNames || [record.importerName]);
  addMany(importer.hsCodes, [record.hsCode, ...(record.hsCodes || [])]);
  for (const part of [record, ...(record.productMetrics || [])]) {
    addMany(importer.products, [part.productDescription, ...(part.products || [])]);
    addMany(importer.hsCodes, (part.hsObservations || []).map(({ code }) => code));
  }
  add(importer.providerSourceTypes, record.providerSourceType);
  addMany(importer._importerCountries, record.importerCountries?.map(({ code }) => code) || [record.importerCountry]);
  importer.sourceRecords.push(record);
  const evidence = evidenceByRecord.get(record) || evidenceByRecord.get(record.sourceRecordId);
  if (evidence?.id) add(importer.evidenceIds, evidence.id);
}

function mergeMetrics(importer, record) {
  addMany(importer.suppliers, [record.exporterName, ...(record.suppliers || [])]);
  addMany(importer.originCountries, [record.originCountry, record.exporterCountry, ...(record.originCountries || [])]);
  addMany(importer.currencies, [record.currency, ...(record.currencies || [])]);
  importer.firstImportDate = earliestDate(importer.firstImportDate, record.shipmentDate, record.firstImportDate);
  importer.lastImportDate = latestDate(importer.lastImportDate, record.shipmentDate, record.lastImportDate);

  const provesShipment = Boolean(!record.aggregate && record.shipmentDate);
  if (provesShipment) importer._detailShipmentCount += 1;
  if (record.aggregate && record.shipmentCount != null) {
    importer._explicitShipmentCount = Math.max(importer._explicitShipmentCount ?? 0, record.shipmentCount);
  }
  if (record.aggregate && record.supplierCount != null) {
    importer._explicitSupplierCount = Math.max(importer._explicitSupplierCount ?? 0, record.supplierCount);
  }
  if (record.value != null && !record.aggregate) {
    importer._detailValueTotal += record.value;
    importer._hasDetailValue = true;
    if (!record.currency) importer._hasValueWithoutCurrency = true;
  }
  if (record.aggregate && record.totalValue != null) {
    importer._explicitTotalValue = Math.max(importer._explicitTotalValue ?? 0, record.totalValue);
  }
  if (record.dataStatus === 'confirmed_zero' && importer.dataStatus === 'unknown') importer.dataStatus = 'confirmed_zero';
  if (provesShipment || (record.aggregate && record.shipmentCount > 0) || record.dataStatus === 'confirmed') {
    importer.dataStatus = 'confirmed';
  }
}

function finalizeImporter(importer) {
  const shipmentCount = nullableMax(importer._detailShipmentCount || null, importer._explicitShipmentCount);
  const supplierCount = nullableMax(importer.suppliers.length || null, importer._explicitSupplierCount);
  const totalValue = importer.currencies.length === 1 && !importer._hasValueWithoutCurrency
    ? nullableMax(importer._hasDetailValue ? importer._detailValueTotal : null, importer._explicitTotalValue)
    : null;
  const { _importerCountries, _detailShipmentCount, _detailValueTotal, _hasDetailValue, _hasValueWithoutCurrency, _explicitShipmentCount,
    _explicitSupplierCount, _explicitTotalValue, ...result } = importer;
  const mockOnly = result.providerSourceTypes.length > 0 && result.providerSourceTypes.every((value) => value === 'mock');
  const legacyOnly = result.providerSourceTypes.length > 0 && result.providerSourceTypes.every((value) => value === 'legacy');
  return {
    ...result,
    country: _importerCountries.length === 1 ? _importerCountries[0] : null,
    sources: mockOnly ? ['mock'] : legacyOnly ? ['legacy'] : ['trade_data'],
    dataStatus: mockOnly ? 'mock' : legacyOnly ? 'legacy' : result.dataStatus,
    shipmentCount,
    supplierCount,
    totalValue
  };
}

function add(values, value) {
  if (value && !values.includes(value)) values.push(value);
}

function addMany(values, additions) {
  for (const value of additions) add(values, value);
}

function earliestDate(...values) {
  return values.filter(Boolean).sort().at(0) || null;
}

function latestDate(...values) {
  return values.filter(Boolean).sort().at(-1) || null;
}

function nullableMax(...values) {
  const numbers = values.filter((value) => value !== null && value !== undefined && Number.isFinite(Number(value))).map(Number);
  return numbers.length ? Math.max(...numbers) : null;
}

function tradeRecordIdentity(record) {
  const providerId = record.providerId || record.source || '';
  return JSON.stringify([
    providerId,
    record.sourceRecordId,
    record.sourceUrl,
    record.importerOrganizationId,
    record.importerTaxId,
    record.importerTaxCountry,
    Boolean(record.reportedImporterTaxCountry),
    record.importerProfileUrl,
    record.identityProfile?.identifiers,
    record.importerCountry,
    record.importerCountries,
    record.importerName,
    record.importerNameKey,
    record.importerNames,
    record.website,
    record.exporterName,
    record.exporterCountry,
    record.hsCode,
    unorderedTradeValues(record.hsCodes),
    record.productDescription,
    unorderedTradeValues(record.products),
    record.shipmentDate,
    record.quantity,
    record.quantityUnit,
    record.value,
    record.currency,
    unorderedTradeValues(record.currencies),
    record.originCountry,
    unorderedTradeValues(record.originCountries),
    unorderedTradeValues(record.suppliers),
    record.aggregate,
    record.shipmentCount,
    record.supplierCount,
    record.totalValue,
    record.firstImportDate,
    record.lastImportDate,
    record.dataStatus,
    (record.productMetrics || []).map((part) => JSON.stringify({ ...part,
      products: unorderedTradeValues(part.products), hsObservations: unorderedTradeValues(part.hsObservations),
      suppliers: unorderedTradeValues(part.suppliers), originCountries: unorderedTradeValues(part.originCountries),
      currencies: unorderedTradeValues(part.currencies) })).sort()
  ]);
}
