import { cleanEvidenceText, createContact, createEvidence, createFact, mergeCompanyEvidence, safeEvidenceUrl } from '../../evidence/evidence-record.js';
import { mergeCompanyIdentityProfiles, scopedTradeTaxIdentifier } from '../company/company-identity.js';
import { assessCompanyWebsite } from '../company/website-identity.js';

export function tradeImporterToCompany(importer, { country, providerMetadata = {}, hsConfidenceByCode = new Map(),
  normalizedEvidenceByRecord = new Map() } = {}) {
  const sourceRecords = Array.isArray(importer?.sourceRecords) ? importer.sourceRecords : [];
  const providerSourceTypes = new Set(sourceRecords.map((record) => record.providerSourceType || providerMetadata.sourceType).filter(Boolean));
  const mockOnly = providerSourceTypes.size > 0 && [...providerSourceTypes].every((sourceType) => sourceType === 'mock');
  const legacyOnly = providerSourceTypes.size > 0 && [...providerSourceTypes].every((sourceType) => sourceType === 'legacy');
  const tradeDataStatus = mockOnly ? 'mock' : legacyOnly ? 'legacy' : importer.dataStatus;
  const importActivity = !mockOnly && !legacyOnly && importer.dataStatus === 'confirmed';
  const observations = sourceRecords.map((record) => normalizedEvidenceByRecord.get(record)).filter(Boolean);
  const tradeObservations = observations.map(({ observation }) => observation);
  const scopedRows = observations.filter(({ observation }) => observation.product.status === 'matched' && ['api', 'csv'].includes(observation.providerSourceType));
  const hsCodeRelevance = Math.max(0, ...scopedRows.flatMap(({ observation, provenance }) => {
    if (!observation.product.reasonCodes.includes('TRADE_HS_SCOPE_MATCH')) return [];
    return provenance.facts.filter(({ field, evidenceIds }) =>
      field === 'tradeHsCode' && evidenceIds.some((id) => observation.product.evidenceIds.includes(id)))
      .map(({ value }) => hsConfidenceByCode.get(value) || 0);
  }));
  const roles = scopedRows.filter(({ observation }) => observation.country.status === 'matched')
    .flatMap(({ provenance }) => provenance.facts.filter(({ field, status }) => field === 'companyType' && status === 'supported')
      .map(({ value }) => value)).filter((role) => role !== 'unknown');
  const providedCompanyType = sourceRecords.find((record) => record.companyType && record.companyType !== 'unknown')?.companyType || null;
  const declaredImporter = observations.some(({ observation, provenance }) => ['api', 'csv'].includes(observation.providerSourceType)
    && provenance.facts.some(({ field, status, value }) => field === 'companyType' && status === 'supported' && value === 'importer'));
  const companyType = mockOnly || legacyOnly ? 'unknown'
    : roles[0] || (importActivity ? 'importer' : providedCompanyType || (declaredImporter ? 'importer' : 'unknown'));
  const website = sourceRecords.find((record) => record.website)?.website || null;
  const email = unique(sourceRecords.flatMap((record) => record.email || []));
  const phone = unique(sourceRecords.flatMap((record) => record.phone || []));
  const whatsapp = unique(sourceRecords.flatMap((record) => record.whatsapp || []));
  const linkedin = sourceRecords.find((record) => record.linkedin)?.linkedin || null;
  const sources = uniqueSources(sourceRecords.map((record) => {
    const observed = normalizedEvidenceByRecord.get(record);
    return {
      sourceType: (record.providerSourceType || providerMetadata.sourceType) === 'mock' ? 'mock' : 'trade_data',
      providerSourceType: record.providerSourceType || providerMetadata.sourceType || 'api',
      provider: record.source || providerMetadata.provider || 'trade_data_provider',
      sourceRecordId: record.sourceRecordId || null,
      sourceUrl: record.sourceUrl || null,
      discoveredAt: observed ? observed.retrievedAt : record.retrievedAt || null
    };
  }));
  const discoveredAt = latestDate(...sources.map((source) => source.discoveredAt));
  const provenanceByRow = sourceRecords.map((record) =>
    normalizedEvidenceByRecord.get(record)?.provenance || tradeRecordProvenance(record));
  const provenance = mergeCompanyEvidence(...provenanceByRow);
  return {
    companyName: importer.companyName,
    aliases: importer.aliases || [],
    country: importer.country === country?.country ? country.name : importer.country,
    city: sourceRecords.find((record) => record.city)?.city || '',
    address: sourceRecords.find((record) => record.address)?.address || '',
    website,
    domain: website ? new URL(website).hostname.replace(/^www\./, '') : '',
    email,
    phone,
    whatsapp,
    linkedin,
    facebook: sourceRecords.find((record) => record.facebook)?.facebook || null,
    productKeywords: importer.products || [],
    hsCodes: importer.hsCodes || [],
    companyType,
    sourceUrls: unique(sourceRecords.map((record) => record.sourceUrl)),
    sources,
    importActivity,
    tradeDataStatus,
    shipmentCount: importer.shipmentCount,
    supplierCount: importer.supplierCount,
    firstImportDate: importer.firstImportDate,
    lastImportDate: importer.lastImportDate,
    suppliers: importer.suppliers || [],
    originCountries: importer.originCountries || [],
    totalValue: importer.totalValue,
    currencies: importer.currencies || [],
    evidenceIds: importer.evidenceIds || [],
    legacyTradeEvidence: observations.map(({ legacy }) => legacy),
    legacyTradeLinks: observations.map(({ link }) => link),
    identityProfile: mergeCompanyIdentityProfiles(...provenanceByRow),
    tradeObservations,
    ...provenance,
    evidence: {
      productRelevance: scopedRows.length ? 0.7 : 0,
      hsCodeRelevance,
      importActivity,
      tradeDataStatus,
      shipmentCount: importer.shipmentCount,
      lastImportDate: importer.lastImportDate,
      companyType,
      countryMatch: tradeObservations.length
        ? tradeObservations.some(({ country: scope }) => scope.status === 'matched') && Boolean(importer.country)
        : !country?.country || importer.country === country.country || importer.country === country.name,
      websiteQuality: 0,
      contacts: { email, phone, whatsapp, linkedin },
      discoveredAt,
      sources,
      evidenceIds: importer.evidenceIds || []
    }
  };
}

export function tradeRecordProvenance(record, evidence) {
  const evidenceRecords = evidence ? [evidence] : [];
  const bound = Boolean(evidence?.provider && (evidence.sourceRecordId || evidence.sourceUrl));
  const provider = record.providerId || evidence?.provider;
  const evidenceFor = (value) => {
    if (!bound || !value) return null;
    if (evidence.provider === provider && evidence.excerpt === cleanEvidenceText(value)) return evidence;
    const item = createEvidence({ ...evidence, id: undefined, excerpt: value, provider });
    evidenceRecords.push(item);
    return item;
  };
  const fact = (field, value, observed = value) => createFact(field, value ?? null, evidenceFor(observed));
  const importerCountries = (record.importerCountries || []).map(({ value, code }) =>
    fact(code ? 'importerCountry' : 'reportedImporterCountry', code || value, value));
  const knownImporterCountries = new Set((record.importerCountries || []).map(({ code }) => code).filter(Boolean));
  if (knownImporterCountries.size > 1) {
    for (const item of importerCountries) if (item.field === 'importerCountry' && item.status === 'supported') item.status = 'conflicting';
  }
  const companyName = createFact('companyName', record.importerName, bound ? evidence : null);
  const aliases = (record.importerNames || []).filter((name) => name !== record.importerName).map((name) => fact('companyAlias', name));
  const organization = record.importerOrganizationId && fact('importerOrganizationId', record.importerOrganizationId);
  const taxId = record.importerTaxId && fact('importerTaxId', record.importerTaxId);
  const reportedTaxCountry = record.reportedImporterTaxCountry || record.importerTaxCountry;
  const taxCountry = reportedTaxCountry && fact(record.importerTaxCountry ? 'importerTaxCountry' : 'reportedImporterTaxCountry',
    record.importerTaxCountry || reportedTaxCountry, 'Reported tax jurisdiction: ' + reportedTaxCountry);
  // Preserve the existing rule for fresh rows without a declared tax jurisdiction, and cite the value actually used.
  const scope = reportedTaxCountry ? record.importerTaxCountry : record.importerCountry;
  const taxIdentifier = scopedTradeTaxIdentifier(record.importerTaxId, scope);
  const scopedTax = taxIdentifier && fact('importerScopedTaxId', taxIdentifier, [
    'Reported tax ID: ' + record.importerTaxId,
    reportedTaxCountry ? 'Reported tax jurisdiction: ' + reportedTaxCountry
      : 'No separate tax jurisdiction reported; importer country: ' + record.importerCountry
  ].join(' | '));
  const profileUrl = record.importerProfileUrl && fact('importerProfileUrl', record.importerProfileUrl);
  const websiteUrl = safeEvidenceUrl(record.website);
  const isLikelyOfficial = websiteUrl && (record.importerNames || [record.importerName])
    .some((name) => assessCompanyWebsite(new URL(websiteUrl), name).isLikelyOfficial);
  const website = fact(isLikelyOfficial ? 'website' : 'reportedWebsite', record.website);
  const productFacts = tradeProductFacts(record, evidenceFor);
  const metricParts = (record.productMetrics || []).map((metrics) => ({
    ...metrics,
    facts: tradeProductFacts(metrics, evidenceFor),
    metricsEvidenceId: evidenceFor(metricExcerpt(metrics))?.id || null
  }));
  const metricsEvidenceId = evidenceFor(metricExcerpt(record))?.id || null;
  const facts = [
    companyName, ...aliases, ...[organization, taxId, taxCountry, scopedTax, profileUrl].filter(Boolean), website,
    ...importerCountries,
    fact('exporterCountry', record.exporterCountry),
    fact('originCountry', record.originCountry),
    fact('city', record.city),
    fact('address', record.address),
    fact('companyType', record.companyType || (record.importerRoleDeclared ? 'importer' : null)),
    ...productFacts, ...metricParts.flatMap((part) => part.facts)
  ];
  if (!facts.some(({ field }) => field === 'importerCountry')) facts.push(createFact('importerCountry', null));
  if (!facts.some(({ field }) => field === 'productMention')) facts.push(createFact('productMention', null));
  const contacts = Object.entries({
    email: record.email || [], phone: record.phone || [], whatsapp: record.whatsapp || [],
    linkedin: record.linkedin ? [record.linkedin] : []
  }).flatMap(([type, values]) => values.map((value) => createContact(type, value, evidenceFor(value), {
    observed: bound && usableTradeContact(type, value)
  })));
  const identifiers = [];
  if (organization?.status === 'supported' && provider) {
    identifiers.push('organization:' + encodeURIComponent(provider) + ':' + encodeURIComponent(organization.value));
  }
  if (scopedTax?.status === 'supported') identifiers.push(scopedTax.value);
  const identityFacts = [companyName, ...aliases, organization, taxId, taxCountry, scopedTax, profileUrl, ...(isLikelyOfficial ? [website] : [])]
    .filter((item) => item?.status === 'supported');
  const identityProfile = {
    names: [companyName, ...aliases].filter(({ status }) => status === 'supported').map(({ value }) => value),
    identifiers,
    profileUrls: profileUrl?.status === 'supported' ? [profileUrl.value] : [],
    officialDomains: isLikelyOfficial && website.status === 'supported' ? [new URL(website.value).hostname] : [],
    evidenceIds: unique(identityFacts.flatMap(({ evidenceIds }) => evidenceIds))
  };
  return { companyName: record.importerName, evidenceRecords, facts, contacts, identityProfile, productFacts, metricParts, metricsEvidenceId };
}

function tradeProductFacts(record, evidenceFor) {
  const products = unique([record.productDescription, ...(record.products || [])]);
  return [
    ...products.map((value) => createFact('productMention', value, evidenceFor(value))),
    ...(record.hsObservations || []).map(({ code, value }) => createFact('tradeHsCode', code, evidenceFor(value)))
  ];
}

function metricExcerpt(record) {
  const values = ['shipmentCount', 'supplierCount', 'totalValue', 'value', 'currency', 'quantity', 'quantityUnit',
    'shipmentDate', 'firstImportDate', 'lastImportDate']
    .filter((key) => record[key] != null).map((key) => key + '=' + record[key]);
  if (record.dataStatus && record.dataStatus !== 'unknown') values.push('dataStatus=' + record.dataStatus);
  if (!values.length) return '';
  return [record.productDescription, ...(record.products || []), record.hsCode, ...values].filter(Boolean).join(' | ');
}

function usableTradeContact(type, value) {
  if (type === 'email') return /^[a-z0-9._%+'-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(value);
  if (type === 'linkedin') {
    const href = safeEvidenceUrl(value);
    return Boolean(href && /^https?:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/company\/[a-z0-9_.%-]+(?:[/?#]|$)/i.test(href));
  }
  const length = value.replace(/\D/g, '').length;
  return /^\+?[\d\s().-]+$/.test(value) && length >= 7 && length <= 16;
}

function unique(values) {
  return [...new Set((Array.isArray(values) ? values : []).filter(Boolean))];
}

function uniqueSources(values) {
  const seen = new Set();
  return values.filter((source) => {
    const key = `${source.providerSourceType}|${source.provider}|${source.sourceRecordId || ''}|${source.sourceUrl || ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function latestDate(...values) {
  return values.filter(Boolean).sort().at(-1) || null;
}
