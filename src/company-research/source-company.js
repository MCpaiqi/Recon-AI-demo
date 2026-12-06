import { mergeEvidenceRecords, retainCompanyFacts, safeEvidenceUrl, validateContact, validateFact } from '../evidence/evidence-record.js';
import { retainIdentityProfile } from '../lead-discovery/company/company-identity.js';

const productFields = ['originalName', 'normalizedName', 'description', 'category', 'material', 'application', 'specifications', 'synonyms', 'attributes'];
const countryFields = ['country', 'name', 'countryAliases', 'cities', 'buyerRoles', 'adjacentBuyerRoles', 'languages', 'searchDomains', 'googleDomains', 'googleDomain', 'gl', 'hl'];
const reviewFields = ['reviewStatus', 'reviewedAt', 'reviewedBy', 'reviewNote'];
const leadFields = ['id', 'companyId', 'leadScore', 'tier', 'scoreBreakdown', 'qualificationTier', ...reviewFields];

export function researchError(statusCode, code, message) {
  return Object.assign(new Error(message), { statusCode, researchCode: code });
}

export function restoreResearchSource(run, companyId, { evidenceOrigin }) {
  const candidates = (run.companies || []).filter(({ id }) => id === companyId);
  if (!candidates.length) throw researchError(404, 'COMPANY_NOT_FOUND', 'Company not found in the saved run');
  if (candidates.length > 1) throw researchError(409, 'DUPLICATE_COMPANY_ID', 'The saved run contains duplicate company IDs');
  try {
    return restore(run, candidates[0], evidenceOrigin);
  } catch (error) {
    throw researchError(409, 'INCONSISTENT_SOURCE_EVIDENCE', 'The saved company has inconsistent evidence: ' + error.message);
  }
}

function restore(run, original, evidenceOrigin) {
  const legacy = !['facts', 'contacts', 'identityProfile', 'scopeAssessment', 'tradeObservations'].some((key) => Object.hasOwn(original, key));
  const leads = (run.leads || []).filter(({ companyId }) => companyId === original.id);
  const companyIds = new Set(legacy ? (original.evidenceRecordIds || []) : references(original.evidenceRecordIds, 'company'));
  const hsCodes = (run.hsCodes || []).map(selectHsCandidate);
  const hsIds = new Set(hsCodes.flatMap((candidate) => candidate
    ? [candidate, candidate.globalHsCode, candidate.countryHsCode].flatMap((entry) => entry?.evidenceRecordIds || []) : []));
  const tradeLinks = (run.evidenceLinks?.trade || []).filter(({ legacyId }) => (original.evidenceIds || []).includes(legacyId));
  for (const { evidenceRecordId } of tradeLinks) {
    if (!legacy && evidenceRecordId != null && !companyIds.has(evidenceRecordId)) throw new Error('Trade link is outside its company');
  }
  const tradeRows = original.tradeObservations || [];
  const rowMappings = new Set(tradeRows.flatMap((row) => [row.product, ...(row.targetMetrics || [])]
    .flatMap((claim) => claim?.evidenceIds || [])));
  const records = mergeEvidenceRecords((run.evidenceRecords || []).filter((record) =>
    companyIds.has(record.id) || hsIds.has(record.id) || (rowMappings.has(record.id) && isTariffMapping(record))));
  const byId = new Map(records.map((record) => [record.id, record]));
  const ownerRecords = new Map(records.filter(({ id }) => companyIds.has(id)).map((record) => [record.id, record]));
  if (!legacy) {
    requireIds([...companyIds], ownerRecords, 'company');
    requireIds([...hsIds], byId, 'HS candidate');
  }
  // Finalized M1 companies can include tariff references used only by the product judgment.
  const mapping = (record) => record?.sourceType.startsWith('hs_');
  if ([...hsIds].some((id) => byId.has(id) && !mapping(byId.get(id)))) throw new Error('HS slot contains non-HS evidence');
  const own = new Map(records.filter((record) => companyIds.has(record.id) && !mapping(record)).map((record) => [record.id, record]));
  if (!legacy) {
    for (const fact of original.facts || []) validateFact(fact, own);
    for (const contact of original.contacts || []) validateContact(contact, own);
    if (original.identityProfile) requireIds(original.identityProfile.evidenceIds, own, 'identity');
    for (const candidate of [original, ...leads]) {
      if (candidate.evidenceRecordIds) requireIds(candidate.evidenceRecordIds, ownerRecords, 'company/lead');
      const scope = candidate.scopeAssessment;
      if (!scope) continue;
      requireIds(scope.identity?.evidenceIds, own, 'identity scope');
      requireIds(scope.country?.evidenceIds, own, 'country scope');
      requireIds(scope.product?.evidenceIds, ownerRecords, 'product scope');
    }
    const trade = new Map([...own].filter(([, record]) => record.sourceType === 'trade_data'));
    const tradeProduct = new Map([...trade, ...records.filter(isTariffMapping).map((record) => [record.id, record])]);
    for (const row of tradeRows) {
      requireIds(row.evidenceIds, trade, 'trade observation');
      if (row.country) requireIds(row.country.evidenceIds, trade, 'trade country');
      for (const claim of [row.product, ...(row.targetMetrics || [])]) {
        if (claim) requireIds(claim.evidenceIds, tradeProduct, 'trade product');
      }
    }
  }

  const reasons = [];
  if (legacy || (original.evidenceIds || []).some((id) => !tradeLinks.some((link) => link.legacyId === id && byId.has(link.evidenceRecordId)))) {
    reasons.push({ code: 'LEGACY_SOURCE_GAPS', message: 'Some legacy values or references have no attributable canonical evidence.' });
  }
  const allows = (record) => record.origin === evidenceOrigin || record.origin === 'user';
  const evidenceRecords = [...own.values()].filter(allows);
  if (evidenceRecords.length < own.size) reasons.push({ code: 'SOURCE_ORIGIN_FILTERED', message: 'Observations from another acquisition environment were excluded.' });
  const ids = new Set(evidenceRecords.map(({ id }) => id));
  const subjectNames = (original.facts || []).filter(({ field, status, evidenceIds }) =>
    field === 'companyName' && status === 'supported' && evidenceIds.some((id) => ids.has(id))).map(({ value }) => value);
  const facts = retainCompanyFacts((original.facts || []).map((fact) => {
    if (fact.field !== 'productMention') return fact;
    const evidenceIds = fact.evidenceIds.filter((id) => {
      const record = byId.get(id);
      return record?.sourceType !== 'search_snippet' || subjectNames.some((name) => snippetStatesCompanyActivity(record.excerpt, name));
    });
    return { ...fact, evidenceIds };
  }), ids);
  const contacts = (original.contacts || []).flatMap((contact) => {
    const evidenceIds = contact.evidenceIds.filter((id) => ids.has(id));
    if (!evidenceIds.length) return [];
    let { observedAt } = contact;
    if (observedAt && evidenceIds.length !== contact.evidenceIds.length) {
      const retainedTimes = [...new Set(evidenceIds.map((id) => byId.get(id).retrievedAt).filter(Boolean))];
      if (!retainedTimes.includes(observedAt)) observedAt = retainedTimes.length === 1 ? retainedTimes[0] : null;
    }
    return [{ ...contact, evidenceIds, observedAt }];
  });
  const identityProfile = retainIdentityProfile({ facts, evidenceRecords }, original.identityProfile);
  const tradeObservations = tradeRows.filter((row) => row.origin === evidenceOrigin
    && row.evidenceIds?.length && row.evidenceIds.every((id) => ids.has(id)));
  const canonicalLinks = tradeLinks.filter(({ evidenceRecordId }) => ids.has(evidenceRecordId));
  const sourceUrls = evidenceRecords.filter(({ sourceType }) => ['company_website', 'company_profile', 'search_snippet'].includes(sourceType))
    .map(({ sourceUrl }) => sourceUrl);
  const hints = [...new Set([...sourceUrls, ...(legacy ? [original.website, ...(original.sourceUrls || [])] : [])]
    .map(safeEvidenceUrl).filter(Boolean))].sort();
  const savedProduct = typeof run.product === 'string' ? { originalName: run.product } : run.product;
  const product = savedProduct ? { ...pick(savedProduct, productFields), vocabulary: selectVocabulary(savedProduct.vocabulary) } : null;
  const targetCountry = typeof run.country === 'string' ? { country: run.country } : run.country ? pick(run.country, countryFields) : null;
  const context = { product, targetCountry, hsCandidates: hsCodes,
    targetCompanyTypes: Array.isArray(run.targetCompanyTypes) ? run.targetCompanyTypes : null };
  if (context.targetCompanyTypes === null) reasons.push({ code: 'TARGET_COMPANY_TYPES_UNKNOWN', message: 'The saved run does not contain the requested company types.' });
  const sourceSnapshot = {
    leads: leads.map((lead) => pick(lead, leadFields)),
    hsReviews: hsCodes.flatMap((candidate, candidateIndex) => candidate && candidate.reviewStatus !== null
      ? [{ candidateIndex, ...pick(candidate, reviewFields), evidenceRecordIds: candidate.evidenceRecordIds.filter((id) => byId.has(id) && allows(byId.get(id))) }] : [])
  };
  const contextEvidence = records.filter((record) => mapping(record) && allows(record));
  const hsMappingEvidenceRecords = contextEvidence.filter((record) => isTariffMapping(record) && record.origin === evidenceOrigin);
  const hsMappings = hsMappingEvidenceRecords.map((record) => {
    const [code, description] = record.excerpt.split(/ · (.*)/s);
    return { code, productDescription: description, evidenceIds: [record.id] };
  });
  return structuredClone({
    runId: run.id, companyId: original.id, evidenceOrigin, context, sourceSnapshot, evidenceRecords, contextEvidence, reasons,
    company: { companyName: original.companyName ?? null, facts, contacts, identityProfile, evidenceRecords, tradeObservations, hints,
      legacyTradeLinks: canonicalLinks },
    scopeContext: { country: targetCountry || { country: null }, productConcept: product || {},
      productVocabulary: product?.vocabulary || {}, evidenceOrigin, hsMappings, hsMappingEvidenceRecords }
  });
}

export function snippetStatesCompanyActivity(excerpt, name) {
  if (typeof name !== 'string' || typeof excerpt !== 'string') return false;
  const words = name.normalize('NFKC').match(/[\p{L}\p{N}]+/gu);
  if (!words?.length) return false;
  const subject = new RegExp('^' + words.join('[^\\p{L}\\p{N}]+') + '[.,]?\\s+', 'iu');
  const text = excerpt.normalize('NFKC');
  if (!subject.test(text)) return false;
  const statement = text.replace(subject, '').replace(/[.!?]$/, '');
  // Only use a single explicit activity clause. The search title cannot identify the actor of the excerpt.
  return /^(?:distributes?|imports?|sells?|manufactures?|suppl(?:y|ies)|stocks?|wholesales?|offers?)\s/iu.test(statement)
    && !/[.!?;:。！？；]/u.test(statement) && !/\b(?:and|but|while|whereas)\b/iu.test(statement);
}

function isTariffMapping(record) {
  return record.sourceType === 'hs_tariff_database' && record.provider && record.sourceUrl
    && /^\d{6,12} · .+/.test(record.excerpt);
}

function selectVocabulary(vocabulary) {
  if (!vocabulary || typeof vocabulary !== 'object' || Array.isArray(vocabulary)) return null;
  return Object.fromEntries(Object.entries(vocabulary).filter(([, terms]) => Array.isArray(terms))
    .map(([language, terms]) => [language, terms.filter((term) => typeof term === 'string')]));
}

function selectHsCandidate(candidate) {
  if (!candidate) return null;
  const fields = ['code', 'confidence', 'description', 'source', 'globalHs6', 'countryHsCode', 'mappingStatus'];
  const select = (entry, keys) => entry ? { ...pick(entry, keys),
    evidenceRecordIds: entry.evidenceRecordIds || [], evidenceIds: entry.evidenceIds || [] } : null;
  return { ...select(candidate, [...fields.filter((key) => key !== 'countryHsCode'), ...reviewFields]),
    globalHsCode: select(candidate.globalHsCode, fields), countryHsCode: select(candidate.countryHsCode, fields) };
}

function pick(data, keys) {
  return Object.fromEntries(keys.map((key) => [key, data[key] ?? null]));
}

function references(ids, label) {
  if (!Array.isArray(ids)) throw new Error('Invalid ' + label + ' evidence references');
  return ids;
}

function requireIds(ids, records, label) {
  if (references(ids, label).some((id) => !records.has(id))) throw new Error('Unresolved or out-of-owner ' + label + ' evidence reference');
}
