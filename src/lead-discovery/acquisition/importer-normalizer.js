import { safeEvidenceUrl } from '../../evidence/evidence-record.js';

const companySuffixTokens = new Set([
  'co', 'company', 'corp', 'corporation', 'inc', 'incorporated', 'ltd', 'limited',
  'llc', 'plc', 'jsc', 'joint', 'stock'
]);

export function normalizeTradeRecord(value, {
  defaultCountry = '', countryAliases = [], retrievedAt = new Date().toISOString(), importerCountryValues
} = {}) {
  if (!value || typeof value !== 'object') return null;
  const importerName = cleanText(value.importerName || value.companyName || value.name);
  if (!importerName) return null;
  const raw = value.raw && typeof value.raw === 'object' && !Array.isArray(value.raw)
    ? { ...value.raw }
    : { ...value };
  const countryContext = { defaultCountry, countryAliases };
  const importerCountries = unique(importerCountryValues ?? [value.importerCountry, value.addressCountry || value.address?.addressCountry, value.country])
    .map((reportedValue) => ({ value: reportedValue, code: countryCode(reportedValue, countryContext) }));
  const importerCodes = [...new Set(importerCountries.map(({ code }) => code).filter(Boolean))];
  const reportedImporterTaxCountry = cleanText(value.importerTaxCountry) || cleanText(value.taxCountry) || null;
  const hsObservations = normalizeHsObservations(value);
  return {
    importerName,
    importerNameKey: normalizeCompanyName(importerName),
    importerRoleDeclared: Boolean(cleanText(value.importerName)),
    importerCountry: importerCodes.length === 1 ? importerCodes[0] : null,
    importerCountries,
    importerNames: unique([importerName, value.importerLegalName || value.legalName, ...list(value.importerAliases), ...list(value.aliases)]),
    importerOrganizationId: identifier(value.importerOrganizationId ?? value.organizationId ?? value.importerId),
    importerTaxId: identifier(value.importerTaxId ?? value.taxId),
    importerProfileUrl: normalizeUrl(value.importerProfileUrl || value.companyProfileUrl),
    importerTaxCountry: countryCode(reportedImporterTaxCountry, countryContext),
    reportedImporterTaxCountry,
    hsCode: normalizeHsCode(value.hsCode),
    hsObservations,
    productDescription: productText(value.productDescription) || productText(value.description) || null,
    source: cleanText(value.source) || null,
    sourceType: 'trade_data',
    sourceRecordId: cleanText(value.sourceRecordId) || null,
    sourceUrl: normalizeUrl(value.sourceUrl),
    retrievedAt: normalizeDateTime(value.retrievedAt) || retrievedAt,
    providerSourceType: cleanText(value.providerSourceType) || null,
    providerId: cleanText(value.providerId) || null,
    providerReliability: nullableNumber(value.providerReliability),
    ...normalizeTradeMetrics(value),
    products: unique([...list(value.products), ...list(value.productKeywords)], productText),
    hsCodes: [...new Set(hsObservations.map(({ code }) => code))],
    productMetrics: list(value.productMetrics).filter((item) => item && typeof item === 'object' && !Array.isArray(item)).map((item) => ({
      ...normalizeTradeMetrics({ ...item, aggregate: true }),
      productDescription: productText(item.productDescription) || productText(item.description) || productText(item.product) || null,
      products: unique([...list(item.products), ...list(item.productKeywords)], productText),
      hsCode: normalizeHsCode(item.hsCode),
      hsObservations: normalizeHsObservations(item)
    })),
    website: normalizeUrl(value.website),
    email: unique(value.email),
    phone: unique(value.phone),
    whatsapp: unique(value.whatsapp),
    linkedin: normalizeUrl(value.linkedin),
    facebook: normalizeUrl(value.facebook),
    companyType: cleanText(value.companyType) || null,
    city: cleanText(value.city) || null,
    address: cleanText(value.address) || null,
    raw
  };
}

export function normalizeImporterNameKey(value) {
  return normalizeCompanyName(value);
}

function normalizeTradeMetrics(value) {
  const shipmentCount = nullableNonNegativeInteger(value.shipmentCount);
  const supplierCount = nullableNonNegativeInteger(value.supplierCount);
  const totalValue = nullableNumber(value.totalValue);
  const dataStatus = normalizeDataStatus(value.dataStatus);
  return {
    aggregate: Boolean(value.aggregate || shipmentCount !== null || supplierCount !== null || totalValue !== null),
    shipmentDate: normalizeDate(value.shipmentDate),
    quantity: nullableNumber(value.quantity),
    quantityUnit: upperText(value.quantityUnit),
    value: nullableNumber(value.value),
    currency: normalizeCurrency(value.currency),
    exporterName: cleanText(value.exporterName) || null,
    exporterCountry: normalizeCountry(value.exporterCountry),
    originCountry: normalizeCountry(value.originCountry),
    shipmentCount,
    supplierCount,
    firstImportDate: normalizeDate(value.firstImportDate),
    lastImportDate: normalizeDate(value.lastImportDate),
    dataStatus: dataStatus === 'unknown' && value.importActivity === true ? 'confirmed' : dataStatus,
    suppliers: unique(value.suppliers),
    originCountries: unique(value.originCountries).map(normalizeCountry).filter(Boolean),
    currencies: unique(value.currencies).map(normalizeCurrency).filter(Boolean),
    totalValue
  };
}

function normalizeHsObservations(value) {
  return [...new Set([value.hsCode, ...list(value.hsCodes)].map(identifier).filter(Boolean))]
    .map((reportedValue) => ({ code: normalizeHsCode(reportedValue), value: reportedValue }))
    .filter(({ code }) => code);
}

function normalizeCompanyName(value) {
  return cleanText(value)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .split(' ')
    .filter((token) => token && !companySuffixTokens.has(token))
    .join(' ')
    .trim();
}

function normalizeCountry(value, { defaultCountry = '', countryAliases = [] } = {}) {
  const cleaned = cleanText(value);
  if (!cleaned) return null;
  const comparable = normalizeComparableText(cleaned);
  if (defaultCountry && [defaultCountry, ...countryAliases].some((alias) => normalizeComparableText(alias) === comparable)) {
    return String(defaultCountry).toUpperCase();
  }
  return /^[a-z]{2}$/i.test(cleaned) ? cleaned.toUpperCase() : cleaned;
}

let countryCodesByName;
const countryNames = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });

function countryCode(value, context) {
  const cleaned = normalizeCountry(value, context);
  if (!cleaned) return null;
  if (/^[A-Z]{2}$/.test(cleaned)) return cleaned !== 'ZZ' && countryNames.of(cleaned) ? cleaned : null;
  if (!countryCodesByName) {
    countryCodesByName = new Map();
    const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    for (const first of letters) {
      for (const second of letters) {
        const code = first + second;
        const name = countryNames.of(code);
        if (name && code !== 'ZZ') countryCodesByName.set(normalizeComparableText(name), code);
      }
    }
  }
  return countryCodesByName.get(normalizeComparableText(cleaned)) || null;
}

function normalizeHsCode(value) {
  const code = String(value || '').replace(/[.\s-]/g, '');
  return /^\d{6,12}$/.test(code) ? code : null;
}

function normalizeDate(value) {
  if (!value) return null;
  const calendarDate = String(value).trim().match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (calendarDate) {
    const [, year, month, day] = calendarDate;
    const normalized = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
    const validation = new Date(`${normalized}T00:00:00.000Z`);
    return !Number.isNaN(validation.getTime()) && validation.toISOString().slice(0, 10) === normalized
      ? normalized
      : null;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
}

function normalizeDateTime(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function nullableNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(String(value).replace(/,/g, ''));
  return Number.isFinite(number) ? number : null;
}

function nullableNonNegativeInteger(value) {
  const number = nullableNumber(value);
  return number === null ? null : Math.max(0, Math.floor(number));
}

function normalizeCurrency(value) {
  const currency = upperText(value);
  return currency && /^[A-Z]{3}$/.test(currency) ? currency : null;
}

function upperText(value) {
  return cleanText(value).toUpperCase() || null;
}

function normalizeUrl(value) {
  return safeEvidenceUrl(value);
}

function normalizeDataStatus(value) {
  return ['confirmed', 'confirmed_zero', 'unknown'].includes(value) ? value : 'unknown';
}

function unique(value, normalize = cleanText) {
  return [...new Set(list(value).map(normalize).filter(Boolean))];
}

function list(value) {
  return Array.isArray(value) ? value : value == null ? [] : [value];
}

function identifier(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : cleanText(value);
}

function cleanText(value) {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
}

function productText(value) {
  // Preserve list boundaries in source descriptions and product labels.
  return typeof value === 'string' ? value.trim().replace(/[^\S\r\n\u2028\u2029]+/gu, ' ') : '';
}

function normalizeComparableText(value) {
  return cleanText(value).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}
