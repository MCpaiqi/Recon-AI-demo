import { normalizeKeywordPlan } from './keyword-model.js';
import { countryKey } from './country-normalization.js';

const contactTypes = ['email', 'phone', 'whatsapp', 'linkedin'];
const scoreFields = [
  'productRelevance', 'hsCodeRelevance', 'importActivity', 'companyType', 'countryMatch',
  'websiteQuality', 'contactAvailability', 'recency', 'sourceReliability'
];
const evidenceOrigins = ['live', 'user', 'fixture'];
const colors = ['lime', 'cyan', 'amber', 'violet', 'rose'];

export function toDiscoveryView(run) {
  const runId = idOrNull(run?.id);
  const target = {
    country: textOrNull(run?.country?.country), name: textOrNull(run?.country?.name),
    countryAliases: textList(run?.country?.countryAliases)
  };
  const targetCountry = target.country;
  const market = target.name || targetCountry || '目标市场';
  const evidenceRecords = list(run?.evidenceRecords).filter((record) =>
    idOrNull(record?.id) && evidenceOrigins.includes(record.origin)).map(projectEvidence);
  const evidenceById = new Map(evidenceRecords.map((record) => [record.id, record]));
  const referenced = (values) => ids(values).filter((id) => evidenceById.has(id));
  const companies = new Map(list(run?.companies).filter(Boolean).map((company) => [company.id, company]));
  const hsCandidates = list(run?.hsCodes).flatMap((entry, candidateIndex) => entry ? [{
    candidateIndex,
    globalHsCode: projectHsCode(entry.globalHsCode, referenced),
    countryHsCode: projectHsCode(entry.countryHsCode, referenced),
    confidence: numberOrNull(entry.confidence),
    reason: textOrNull(entry.reason),
    evidenceIds: ids(entry.evidenceIds),
    evidenceRecordIds: referenced(entry.evidenceRecordIds),
    ...projectReview(entry, ['proposed', 'confirmed', 'rejected'])
  }] : []);

  return {
    runId, targetCountry, targetName: target.name, evidenceRecords, hsCandidates,
    productName: textOrNull(run?.product?.originalName) ?? textOrNull(run?.product?.name),
    requestedAt: textOrNull(run?.requestedAt), completedAt: textOrNull(run?.completedAt),
    queryPlan: projectRows(run?.queryPlan, (row) => ({
      id: idOrNull(row.id), phase: textOrNull(row.phase), stage: textOrNull(row.stage),
      query: textOrNull(row.query), purpose: textOrNull(row.purpose)
    })),
    queryExecutions: projectRows(run?.queryExecutions, (row) => ({
      queryId: idOrNull(row.queryId), phase: textOrNull(row.phase), stage: textOrNull(row.stage),
      provider: textOrNull(row.provider), attempt: numberOrNull(row.attempt),
      status: oneOf(row.status, ['succeeded', 'failed', 'skipped']),
      resultCount: numberOrNull(row.resultCount), reason: textOrNull(row.reason),
      errorCode: textOrNull(row.errorCode), httpStatus: numberOrNull(row.httpStatus),
      startedAt: textOrNull(row.startedAt), completedAt: textOrNull(row.completedAt),
      durationMs: numberOrNull(row.durationMs)
    })),
    budgetUsage: projectBudget(run?.budgetUsage),
    modelMode: oneOf(run?.modelMode, ['openai', 'local', 'local_fallback', 'mixed']),
    resultStatus: oneOf(run?.resultStatus, ['complete', 'partial', 'empty', 'unavailable']),
    reasons: list(run?.reasons).filter(Boolean).map((reason) => ({
      code: textOrNull(reason.code), message: textOrNull(reason.message),
      sourceUrl: safeExternalUrl(reason.sourceUrl), provider: textOrNull(reason.provider),
      providerErrorCode: textOrNull(reason.providerErrorCode), capabilityState: textOrNull(reason.capabilityState),
      httpStatus: numberOrNull(reason.httpStatus), companyName: textOrNull(reason.companyName), query: textOrNull(reason.query)
    })),
    keywordPlan: projectKeywordPlan(run, hsCandidates),
    prospects: list(run?.leads).flatMap((lead, index) => {
      const company = companies.get(lead?.companyId);
      const name = textOrNull(company?.companyName);
      return name ? [projectProspect({ company, lead, name, runId, target, market, referenced, index })] : [];
    })
  };
}

function projectRows(rows, project) {
  return Array.isArray(rows) ? rows.filter((row) => row && typeof row === 'object').map(project) : null;
}

function projectBudget(budget) {
  if (!budget || typeof budget !== 'object') return null;
  return {
    used: { search: numberOrNull(budget.used?.search), page: numberOrNull(budget.used?.page) },
    limits: {
      maxSearchCalls: numberOrNull(budget.limits?.maxSearchCalls),
      maxPageRequests: numberOrNull(budget.limits?.maxPageRequests),
      pageConcurrency: numberOrNull(budget.limits?.pageConcurrency),
      perHostConcurrency: numberOrNull(budget.limits?.perHostConcurrency),
      activeTimeoutMs: numberOrNull(budget.limits?.activeTimeoutMs)
    },
    reasons: textList(budget.reasons)
  };
}

function projectProspect({ company, lead, name, runId, target, market, referenced, index }) {
  const targetCountry = target.country;
  const evidenceRecordIds = referenced([...list(company.evidenceRecordIds), ...list(lead.evidenceRecordIds)]);
  const ownIds = new Set(evidenceRecordIds);
  const ownReferences = (values) => ids(values).filter((id) => ownIds.has(id));
  const facts = list(company.facts).filter((record) => textOrNull(record?.field)).map((record) => {
    const evidenceIds = ownReferences(record.evidenceIds);
    const value = scalarOrNull(record.value);
    const status = oneOf(record.status, ['supported', 'inferred', 'conflicting', 'unknown']);
    return {
      field: record.field, value,
      status: value === null ? 'unknown' : status === 'conflicting' ? status
        : status === 'supported' && evidenceIds.length ? 'supported' : 'inferred',
      evidenceIds, verifiedAt: textOrNull(record.verifiedAt)
    };
  });
  const countries = facts.filter(({ field }) => field === 'country');
  const groundedCountries = countries.filter(({ status }) => status === 'supported')
    .map(({ value }) => textOrNull(value)).filter(Boolean);
  const country = !countries.some(({ status }) => status === 'conflicting')
    && new Set(groundedCountries.map((value) => countryKey(value, target))).size === 1 ? groundedCountries[0] : null;
  const contacts = projectContacts(company, ownReferences);
  const first = (type) => contacts.find((contact) => contact.type === type && contact.href);
  const sources = projectSources([...list(company.sources), ...list(lead.sources)]);
  const sourceUrls = unique([...list(company.sourceUrls), ...sources.map(({ sourceUrl }) => sourceUrl)].map(safeExternalUrl).filter(Boolean));
  const leadScore = numberOrNull(lead.leadScore);
  const type = textOrNull(company.companyType) || '潜在客户';
  const review = projectReview(lead, ['pending', 'approved', 'rejected']);
  const scopeAssessment = projectScopeAssessment(company.scopeAssessment ?? lead.scopeAssessment, targetCountry, ownReferences);
  return {
    runId, companyId: idOrNull(lead.companyId), leadId: idOrNull(lead.id),
    name, type, website: safeExternalUrl(company.website), country, targetCountry, market, contacts, facts, sources, sourceUrls,
    email: first('email')?.value ?? null, phone: first('phone')?.value ?? null,
    whatsapp: first('whatsapp')?.value ?? null, linkedin: first('linkedin')?.href ?? null,
    evidenceRecordIds,
    identityProfile: projectIdentityProfile(company.identityProfile, ownReferences),
    scopeAssessment,
    evidence: projectScoringInput(lead.evidence),
    leadScore,
    fitScore: numberOrNull(lead.fitScore) ?? leadScore,
    qualificationTier: oneOf(lead.qualificationTier || company.qualificationTier, ['verified', 'probable', 'exploratory']) || 'exploratory',
    scoreBreakdown: Object.fromEntries(scoreFields.filter((field) => Number.isFinite(lead.scoreBreakdown?.[field]))
      .map((field) => [field, lead.scoreBreakdown[field]])),
    ...review,
    description: textOrNull(lead.description),
    signal: list(company.hsCodes).length ? '检索关联 HS ' + ids(company.hsCodes).join(' · ') : '经营范围待复核',
    reason: leadScore === null ? '本次未取得匹配评分。' : '可解释评分 ' + leadScore + '/100，来源 ' + sources.length + ' 条',
    nextAction: { approved: '已通过人工审核', rejected: '已被人工拒绝' }[review.reviewStatus] || '复核 HS 候选和企业来源',
    channel: type === 'importer' ? 'Import · Purchasing' : 'Procurement · Category team',
    contactStatus: contacts.length ? '联系方式待核验' : '本次未找到联系方式',
    color: colors[index % colors.length]
  };
}

function projectIdentityProfile(profile, referenced) {
  if (!profile || typeof profile !== 'object' || Array.isArray(profile)) return null;
  return {
    names: textList(profile.names),
    identifiers: textList(profile.identifiers),
    profileUrls: unique(list(profile.profileUrls).map(safeExternalUrl).filter(Boolean)),
    officialDomains: textList(profile.officialDomains),
    evidenceIds: referenced(profile.evidenceIds)
  };
}

function projectScopeAssessment(assessment, targetCountry, referenced) {
  if (!targetCountry || textOrNull(assessment?.targetCountry) !== targetCountry) return null;
  const matchStatuses = ['matched', 'mismatched', 'unknown', 'conflicting'];
  const identity = projectScopeCheck(assessment.identity, ['supported', 'unknown', 'conflicting'], referenced);
  const country = {
    ...projectScopeCheck(assessment.country, matchStatuses, referenced),
    relation: null
  };
  if (country.status === 'matched') {
    country.relation = oneOf(assessment.country.relation, ['location', 'office', 'importer_country']);
    if (!country.relation) country.status = 'unknown';
  }
  const product = projectScopeCheck(assessment.product, matchStatuses, referenced);
  return {
    targetCountry, identity, country, product,
    eligibleForVerified: assessment.eligibleForVerified === true && identity.status === 'supported'
      && country.status === 'matched' && product.status === 'matched'
  };
}

function projectScopeCheck(check, statuses, referenced) {
  const evidenceIds = referenced(check?.evidenceIds);
  return {
    status: (evidenceIds.length && oneOf(check?.status, statuses)) || 'unknown',
    evidenceIds,
    reasonCodes: textList(check?.reasonCodes)
  };
}

function projectContacts(company, referenced) {
  const records = [];
  const contactIds = new Set();
  const representedValues = new Set();
  for (const record of list(company.contacts)) {
    if (!contactTypes.includes(record?.type) || !textOrNull(record.value)) continue;
    const id = idOrNull(record.id);
    if (id && contactIds.has(id)) continue;
    if (id) contactIds.add(id);
    representedValues.add(contactKey(record.type, record.value));
    const evidenceIds = referenced(record.evidenceIds);
    const status = record.status === 'conflicting' ? 'conflicting'
      : record.status === 'observed' && evidenceIds.length ? 'observed' : 'unverified';
    records.push({
      id, type: record.type, value: record.value,
      evidenceIds, status, observedAt: status === 'unverified' ? null : textOrNull(record.observedAt),
      href: contactHref(record.type, record.value)
    });
  }
  for (const type of contactTypes) {
    for (const value of Array.isArray(company[type]) ? company[type] : [company[type]]) {
      if (!textOrNull(value)) continue;
      const key = contactKey(type, value);
      if (representedValues.has(key)) continue;
      representedValues.add(key);
      records.push({
        id: null, type, value, evidenceIds: [], status: 'unverified', observedAt: null, href: contactHref(type, value)
      });
    }
  }
  return records;
}

function contactKey(type, value) {
  return type + ':' + (type === 'email' ? value.toLowerCase() : value);
}

export function contactHref(type, value) {
  const cleaned = value.trim();
  if (type === 'linkedin') {
    const href = safeExternalUrl(cleaned);
    if (!href) return null;
    const url = new URL(href);
    return /^(?:[a-z]{2,3}\.)?linkedin\.com$/i.test(url.hostname) && /^\/company\/[a-z0-9_.%-]+\/?$/i.test(url.pathname)
      ? href : null;
  }
  if (type === 'email') {
    if (!/^[a-z0-9._%+'-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(cleaned)) return null;
    const [local, domain] = cleaned.split('@');
    return 'mailto:' + encodeURIComponent(local) + '@' + domain;
  }
  if (!/^\+?[\d\s().-]+$/.test(cleaned)) return null;
  const digits = cleaned.replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 16) return null;
  return type === 'whatsapp' ? 'https://wa.me/' + digits : 'tel:' + (cleaned.startsWith('+') ? '+' : '') + digits;
}

function projectEvidence(record) {
  return {
    id: record.id, sourceUrl: safeExternalUrl(record.sourceUrl), sourceType: textOrNull(record.sourceType),
    title: textOrNull(record.title), excerpt: textOrNull(record.excerpt),
    retrievedAt: textOrNull(record.retrievedAt), publishedAt: textOrNull(record.publishedAt), eventAt: textOrNull(record.eventAt),
    origin: record.origin, provider: textOrNull(record.provider), sourceRecordId: textOrNull(record.sourceRecordId)
  };
}

function projectSources(records) {
  const result = records.filter((source) => source && typeof source === 'object').map((source) => ({
    sourceType: textOrNull(source.sourceType), sourceUrl: safeExternalUrl(source.sourceUrl), discoveredAt: textOrNull(source.discoveredAt),
    provider: textOrNull(source.provider), providerSourceType: textOrNull(source.providerSourceType),
    sourceRecordId: textOrNull(source.sourceRecordId), query: textOrNull(source.query),
    companyName: textOrNull(source.companyName), language: textOrNull(source.language), stage: textOrNull(source.stage)
  }));
  const seen = new Set();
  return result.filter((source) => {
    const key = JSON.stringify(source);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function projectScoringInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const keys = [
    ...scoreFields, 'shipmentCount', 'lastImportDate', 'tradeDataStatus', 'websiteIdentityConfidence',
    'companyNameConfidence', 'companyNameSource', 'discoveredAt'
  ];
  const values = Object.fromEntries(keys.filter((key) => Object.hasOwn(input, key)).map((key) => [key, scalarOrNull(input[key])]));
  if (input.contacts) values.contacts = {
    email: ids(input.contacts.email), phone: ids(input.contacts.phone),
    whatsapp: ids(input.contacts.whatsapp), linkedin: textOrNull(input.contacts.linkedin)
  };
  if (input.sources) values.sources = projectSources(list(input.sources));
  if (input.evidenceIds) values.evidenceIds = ids(input.evidenceIds);
  return values;
}

function projectHsCode(code, referenced) {
  if (!textOrNull(code?.code)) return null;
  return {
    code: code.code, level: textOrNull(code.level), country: textOrNull(code.country),
    description: textOrNull(code.description), confidence: numberOrNull(code.confidence), reason: textOrNull(code.reason),
    source: textOrNull(code.source), sourceUrl: safeExternalUrl(code.sourceUrl), authoritative: code.authoritative === true,
    matchType: textOrNull(code.matchType), evidenceIds: ids(code.evidenceIds), evidenceRecordIds: referenced(code.evidenceRecordIds)
  };
}

function projectReview(record, statuses) {
  return {
    reviewStatus: oneOf(record.reviewStatus, statuses), reviewedAt: textOrNull(record.reviewedAt),
    reviewedBy: textOrNull(record.reviewedBy), reviewNote: textOrNull(record.reviewNote)
  };
}

function projectKeywordPlan(run, hsCandidates) {
  const vocabulary = run?.product?.vocabulary || {};
  const primaryLanguage = run?.country?.primaryLanguage;
  const localTerms = primaryLanguage && primaryLanguage !== 'en' ? list(vocabulary[primaryLanguage]) : [];
  return normalizeKeywordPlan({
    productName: run?.product?.originalName,
    primaryKeywords: vocabulary.en?.length ? vocabulary.en : localTerms,
    longTailKeywords: localTerms,
    buyerIntentKeywords: list(run?.searchQueries).filter((query) => query?.stage === 'b2b').map((query) => query.query),
    hsCodes: hsCandidates.flatMap(({ globalHsCode, countryHsCode }) => [globalHsCode, countryHsCode].filter(Boolean)),
    rationale: hsCandidates.map(({ reason }) => reason).filter(Boolean).join(' ')
  });
}

export function safeExternalUrl(value) {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value.trim())) return null;
  try {
    const url = new URL(value);
    if (!url.hostname.includes('.') || url.username || url.password) return null;
    for (const key of [...url.searchParams.keys()]) {
      if (/^(?:api[-_]?key|access[-_]?token|authorization|token|secret|password)$/i.test(key)) url.searchParams.delete(key);
    }
    return url.href;
  } catch {
    return null;
  }
}

function list(value) { return Array.isArray(value) ? value : []; }
function unique(values) { return [...new Set(values)]; }
function idOrNull(value) { return typeof value === 'string' && value.length ? value : null; }
function ids(values) { return unique(list(values).filter(idOrNull)); }
function numberOrNull(value) { return Number.isFinite(value) ? value : null; }
function textOrNull(value) { return typeof value === 'string' && value.trim() ? value.trim() : null; }
function textList(values) { return unique(list(values).map(textOrNull).filter(Boolean)); }
function scalarOrNull(value) { return typeof value === 'boolean' || Number.isFinite(value) ? value : textOrNull(value); }
function oneOf(value, values) { return values.includes(value) ? value : null; }
