import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { mergeCompanyEvidence, mergeEvidenceRecords, safeEvidenceUrl } from '../evidence/evidence-record.js';
import { shareDocumentFetches } from '../lead-discovery/acquisition/document-fetcher.js';
import { createPageScheduler } from '../lead-discovery/acquisition/page-scheduler.js';
import { createRunBudget } from '../lead-discovery/acquisition/run-budget.js';
import { documentKey, runSearchQueries } from '../lead-discovery/acquisition/search-runner.js';
import { countryKey } from '../lead-discovery/company/country-scope.js';
import { extractCompany } from '../lead-discovery/company/company-extractor.js';
import { companyIdentityProfile, matchCompanyIdentity, mergeCompanyIdentityProfiles } from '../lead-discovery/company/company-identity.js';
import { summarizeCompany } from './dossier-model.js';
import { snippetStatesCompanyActivity } from './source-company.js';

export const companyResearchBudgetDefaults = Object.freeze({
  maxSearchCalls: 3, maxPageRequests: 6, pageConcurrency: 3, perHostConcurrency: 1, activeTimeoutMs: 60000
});

export function effectiveCompanyResearchLimits(budgetLimits = {}) {
  return Object.fromEntries(Object.entries(companyResearchBudgetDefaults).map(([key, ceiling]) => {
    const value = budgetLimits[key];
    const minimum = key.endsWith('Concurrency') ? 1 : 0;
    return [key, Number.isSafeInteger(value) && value >= minimum ? Math.min(ceiling, value) : ceiling];
  }));
}

export async function collectCompanyResearch({ source, previousDossier, refresh = false, signal, attempt }, {
  searchProviders = [], pageFetcher, budgetLimits = {}, clock
}) {
  const limits = effectiveCompanyResearchLimits(attempt?.limits ?? budgetLimits);
  const budget = createRunBudget({ limits, signal, clock });
  const scheduler = createPageScheduler(budget);
  const wallStartedAt = performance.now();
  const activeStartedAt = budget.deadlineAt - limits.activeTimeoutMs;
  let cancelledAt;
  const captureCancellation = () => { cancelledAt = budget.now(); };
  if (attempt) budget.signal.addEventListener('abort', captureCancellation, { once: true });
  const usage = () => ({ ...budget.snapshot().used,
    activeDurationMs: Math.max(0, Math.min(cancelledAt ?? budget.now(), budget.deadlineAt) - activeStartedAt)
  });
  const allocationId = attempt?.association.allocationId ?? randomUUID();
  try {
    const result = await collect({ source, previousDossier, refresh, searchProviders,
      documents: pageFetcher?.fetch ? shareDocumentFetches(pageFetcher, budget, scheduler) : null, budget });
    if (attempt) attempt.usage = usage();
    return { ...result, budgetUsage: {
      ...budget.snapshot(), ...scheduler.snapshot(), allocationId, trigger: refresh ? 'explicit_refresh' : 'initial',
      ...(attempt && { batch: attempt.association, attemptUsage: attempt.usage, wallDurationMs: Math.round(performance.now() - wallStartedAt) }),
      previousDossierId: previousDossier?.id ?? null, documentPlan: result.documentPlan
    } };
  } finally {
    if (attempt) {
      attempt.usage ??= usage();
      budget.signal.removeEventListener('abort', captureCancellation);
    }
    scheduler.dispose();
    budget.dispose();
  }
}

async function collect({ source, previousDossier, refresh, searchProviders, documents, budget }) {
  const { scopeContext, context, evidenceOrigin } = source;
  const anchor = source.company;
  let company = structuredClone(anchor);
  let identityAnchor = anchor;
  const reasons = [];
  const diagnosticEvidence = [];
  const documentPlan = [];
  const tried = new Map();
  const extracted = new Map();
  let successfulLookups = 0;
  let freshObservation = false;
  let phoneLookupCompleted = false;
  let acquisitionIncomplete = false;

  const report = (code, message, details = {}) => reasons.push({ code, message, ...details });
  if (previousDossier?.runId === source.runId && previousDossier.companyId === source.companyId
    && previousDossier.evidenceOrigin === evidenceOrigin && Array.isArray(previousDossier.companyEvidenceIds)) {
    const ids = new Set(previousDossier.companyEvidenceIds);
    const previous = { facts: previousDossier.facts, contacts: previousDossier.contacts, identityProfile: previousDossier.identityProfile,
      evidenceRecords: previousDossier.evidenceRecords.filter((record) => ids.has(record.id)) };
    const identity = matchCompanyIdentity(anchor, previous);
    const sameDocument = identity.decision === 'unknown' && !companyIdentityProfile(anchor).names.length
      && previousDossier.scopeAssessment.identity.status === 'supported'
      && previousConfirmsSavedSearchDocument(anchor, previous, evidenceOrigin);
    if (identity.decision === 'same' || sameDocument) {
      if (sameDocument) identityAnchor = previous;
      const originalIds = new Set(company.evidenceRecords.map(({ id }) => id));
      const reused = previous.evidenceRecords.filter(({ id }) => !originalIds.has(id));
      if (reused.length) {
        company = combine(company, previous, scopeContext.country);
        report('PRIOR_OBSERVATIONS_RETAINED', 'Prior attributable observations were retained with their original times.',
          { retainedEvidenceCount: reused.length });
      }
    }
  }

  const extract = (searchResult, page) => extractCompany({
    searchResult, page, country: scopeContext.country, productVocabulary: scopeContext.productVocabulary,
    hsCodes: context.hsCandidates.filter(Boolean), evidenceOrigin, preserveContactObservations: true
  });
  const accept = (observation) => { company = combine(company, observation, scopeContext.country); freshObservation = true; };
  const needs = () => {
    const { coreComplete, observed } = summarizeCompany(company, scopeContext);
    return { core: !coreComplete, phone: !phoneLookupCompleted && !observed.some(({ type }) => type === 'phone') };
  };

  async function fetchDocument(item) {
    const existing = tried.get(item.url);
    if (existing) return existing;
    const row = { sourceUrl: item.url, purpose: item.purpose, status: 'pending', reason: null };
    documentPlan.push(row);
    const request = readDocument(item, row);
    tried.set(item.url, request);
    return request;
  }

  async function readDocument(item, row) {
    const stopped = budget.stopReason();
    if (stopped) {
      budget.noteStop(stopped);
      Object.assign(row, { status: 'skipped', reason: stopped });
      return null;
    }
    if (!documents) {
      Object.assign(row, { status: 'skipped', reason: 'page_fetcher_not_configured' });
      report('PAGE_FETCHER_NOT_CONFIGURED', 'The source document could not be checked because page fetching is not configured.', { sourceUrl: item.url });
      acquisitionIncomplete = true;
      return null;
    }
    let page;
    try {
      page = await documents.fetch(item.url);
      if (!page || page.status < 200 || page.status >= 300 || !safeEvidenceUrl(page.url)) {
        throw Object.assign(new Error('Unsuccessful source response'), { status: page?.status });
      }
    } catch (error) {
      const reason = error?.skipped ? error.code : budget.stopReason() || 'page_fetch_error';
      const httpStatus = Number.isInteger(error?.status) ? error.status : null;
      Object.assign(row, { status: error?.skipped ? 'skipped' : 'failed', reason, httpStatus });
      const absentOptionalPath = item.optional && [404, 410].includes(httpStatus);
      report(absentOptionalPath ? 'OPTIONAL_PAGE_NOT_FOUND' : 'PAGE_LOOKUP_INCOMPLETE', 'The source document did not provide a usable response.',
        { sourceUrl: item.url, reason, httpStatus });
      acquisitionIncomplete ||= !absentOptionalPath;
      return null;
    }
    const finalUrl = documentKey(safeEvidenceUrl(page.url));
    Object.assign(row, { status: 'succeeded', finalUrl, httpStatus: page.status });
    if (extracted.has(finalUrl)) {
      row.status = 'reused';
      return extracted.get(finalUrl);
    }
    successfulLookups++;
    const observation = extract({ url: finalUrl }, page);
    const identity = matchCompanyIdentity(identityAnchor, observation, { enrichmentObservation: observation });
    const corroboratedSearchDocument = identity.decision === 'unknown' && identityAnchor === anchor
      && !companyIdentityProfile(anchor).names.length && item.url === finalUrl
      && confirmsSavedSearchDocument(anchor, observation, finalUrl);
    if (corroboratedSearchDocument) identityAnchor = observation;
    const accepted = identity.decision === 'same' || corroboratedSearchDocument;
    if (accepted) {
      accept(observation);
    } else {
      const diagnostic = observation.evidenceRecords.slice(0, 1);
      diagnosticEvidence.push(...diagnostic);
      report('PAGE_IDENTITY_UNRESOLVED', 'The final document did not corroborate the selected company.',
        { sourceUrl: finalUrl, identityDecision: identity.decision, evidenceIds: diagnostic.map(({ id }) => id) });
    }
    const result = { page, accepted, finalUrl };
    extracted.set(finalUrl, result);
    if (!tried.has(finalUrl)) tried.set(finalUrl, Promise.resolve(result));
    return result;
  }

  if (refresh || needs().core || needs().phone) {
    const { urls, official } = directSources(company);
    const first = urls[0];
    if (first && documents) {
      const identity = await fetchDocument({ url: first, purpose: 'revisit', optional: false });
      if (identity?.accepted && purposeFor(identity.finalUrl) === 'contact') phoneLookupCompleted = true;
      const links = identity?.accepted ? pageLinks(identity.page, scopeContext.productVocabulary) : [];
      const planned = directPlan(first, urls, official, links);
      for (const item of planned) {
        const missing = needs();
        if (!missing.core && (!missing.phone || item.purpose !== 'contact') && !(refresh && !freshObservation)) continue;
        const result = await fetchDocument(item);
        if (item.purpose === 'contact' && result?.accepted) phoneLookupCompleted = true;
      }
    }
  }

  const missing = needs();
  const queries = selectQueries(anchor, context, missing, refresh && !freshObservation);
  if (!queries.length && (missing.core || missing.phone || (refresh && !freshObservation)) && !anchor.companyName) {
    report('SOURCE_NAME_UNKNOWN', 'The saved company lacks a name for a focused search.');
    acquisitionIncomplete = true;
  }
  const search = await runSearchQueries({ queries, providers: searchProviders, country: scopeContext.country, resultsPerQuery: 3,
    maxQueries: companyResearchBudgetDefaults.maxSearchCalls, evidenceOrigin, budget, phase: 'company_research', bypassCache: Boolean(refresh) });
  reasons.push(...search.warnings);
  successfulLookups += search.successfulCalls;
  if (search.queryExecutions.some(({ reason }) => reason === 'provider_not_configured')) {
    report('SEARCH_PROVIDER_NOT_CONFIGURED', 'A necessary focused search could not run because no search Provider is configured.');
  }
  const failedSearch = search.queryExecutions.some(({ status, reason }) => status !== 'succeeded' || reason);
  acquisitionIncomplete ||= failedSearch;

  // Search results share the direct phase's scheduler, transport budget and final-document cache.
  if (documents && search.results.length) {
    const links = [...new Set(search.results.map(({ url }) => documentKey(safeEvidenceUrl(url))).filter(Boolean))];
    const batchSize = budget.limits.pageConcurrency;
    for (let i = 0; i < links.length; i += batchSize) {
      const outstanding = needs();
      if (!outstanding.core && !outstanding.phone && !(refresh && !freshObservation)) {
        for (const sourceUrl of links.slice(i).filter((link) => !tried.has(link))) {
          documentPlan.push({ sourceUrl, purpose: 'search_result', status: 'skipped', reason: 'sufficient_evidence' });
        }
        break;
      }
      await Promise.all(links.slice(i, i + batchSize).map((url) => fetchDocument({ url, purpose: 'search_result', optional: false })));
    }
  }
  for (const result of search.results) {
    const observations = result.hits.map(({ evidence }) => evidence).filter(Boolean);
    diagnosticEvidence.push(...observations);
    const resultUrl = documentKey(safeEvidenceUrl(result.url));
    if (!resultUrl) continue;
    const document = await tried.get(resultUrl);
    if (document ? !document.accepted || document.finalUrl !== resultUrl : !directSources(company).urls.includes(resultUrl)) continue;
    const names = new Set(companyIdentityProfile(company).names.map(normalizeName));
    for (const hit of result.hits) {
      if (!hit.evidence) continue;
      const snippet = extract({ ...result, title: hit.title, snippet: hit.snippet, hits: [hit] }, null);
      const subject = snippet.facts.find(({ field, status, value }) =>
        field === 'companyName' && status === 'supported' && names.has(normalizeName(value)));
      if (!subject || !snippetStatesCompanyActivity(hit.evidence.excerpt, subject.value)) continue;
      const facts = snippet.facts.filter(({ field, status }) => field === 'productMention' && status === 'supported');
      if (facts.length) {
        accept({ facts, contacts: [], evidenceRecords: [hit.evidence] });
      }
    }
  }
  if (!documents && search.results.length && needs().core) {
    report('PAGE_FETCHER_NOT_CONFIGURED', 'Search results needing a subject check could not be fetched.');
    acquisitionIncomplete = true;
  }
  if (!failedSearch && search.queryExecutions.some(({ queryId }) =>
    search.queryPlan.some((query) => query.id === queryId && query.researchPurpose === 'phone'))) phoneLookupCompleted = true;
  const stop = budget.noteStop(budget.stopReason());
  for (const reason of budget.snapshot().reasons) report(reason.toUpperCase(), 'The research stage was limited by ' + reason + '.');
  acquisitionIncomplete ||= Boolean(stop) || budget.snapshot().reasons.length > 0;
  if (refresh && !freshObservation) {
    report('REFRESH_NO_NEW_OBSERVATION', 'The explicit refresh obtained no new attributable observation.');
    acquisitionIncomplete = true;
  }
  return { company, diagnosticEvidence: mergeEvidenceRecords(diagnosticEvidence), reasons, acquisitionIncomplete, successfulLookups,
    documentPlan, phoneLookupCompleted, queryPlan: search.queryPlan, queryExecutions: search.queryExecutions,
    searchObservations: search.searchObservations.filter(({ evidenceRecordId }) => evidenceRecordId).map((hit) => ({
      queryId: hit.queryId, provider: hit.provider, sourceUrl: safeEvidenceUrl(hit.sourceUrl), retrievedAt: hit.retrievedAt,
      evidenceIds: [hit.evidenceRecordId]
    })) };
}

function confirmsSavedSearchDocument(anchor, observation, url) {
  const names = new Set(companyIdentityProfile(observation).names.map(normalizeName));
  const snippetIds = new Set(anchor.evidenceRecords.filter((record) => record.sourceType === 'search_snippet'
    && documentKey(record.sourceUrl) === url).map(({ id }) => id));
  return anchor.facts.some(({ field, value, status, evidenceIds }) => field === 'companyName' && status === 'supported'
    && names.has(normalizeName(value)) && evidenceIds.some((id) => snippetIds.has(id)));
}

function previousConfirmsSavedSearchDocument(anchor, previous, origin) {
  const prior = new Map(previous.evidenceRecords.map((record) => [record.id, record]));
  const identity = companyIdentityProfile(previous);
  const pageIds = new Set(identity.evidenceIds);
  const identityNames = new Set(identity.names.map(normalizeName));
  // Recheck the current search observation and the previously accepted name on that exact document.
  const previousNamesByDocument = new Map();
  for (const fact of previous.facts) {
    if (fact.field !== 'companyName' || !['supported', 'conflicting'].includes(fact.status)) continue;
    const name = normalizeName(fact.value);
    if (!name) continue;
    for (const id of fact.evidenceIds) {
      const record = prior.get(id);
      if (!pageIds.has(id) || record?.origin !== origin || !['company_website', 'company_profile'].includes(record.sourceType)) continue;
      const key = documentKey(record.sourceUrl);
      if (!previousNamesByDocument.has(key)) previousNamesByDocument.set(key, new Set());
      previousNamesByDocument.get(key).add(name);
    }
  }
  const searchEvidence = new Map(anchor.evidenceRecords.filter((record) => record.origin === origin
    && record.sourceType === 'search_snippet' && isDeepStrictEqual(record, prior.get(record.id)))
    .map((record) => [record.id, documentKey(record.sourceUrl)]));
  return anchor.facts.some((fact) => {
    if (fact.field !== 'companyName' || fact.status !== 'supported') return false;
    const name = normalizeName(fact.value);
    if (!identityNames.has(name)) return false;
    return fact.evidenceIds.some((id) => {
      // Raw name variants remain in the dossier. The corroborating document must agree after normalization.
      const documentNames = previousNamesByDocument.get(searchEvidence.get(id));
      return documentNames?.size === 1 && documentNames.has(name);
    });
  });
}

function combine(left, right, country) {
  const acceptedContacts = [...left.contacts, ...right.contacts].filter(({ status }) => ['observed', 'conflicting'].includes(status));
  const contacts = [...new Map(acceptedContacts.map((contact) => [contact.id, contact])).values()];
  const merged = mergeCompanyEvidence({ ...left, contacts: [] }, { ...right, contacts: [] });
  const locations = merged.facts.filter(({ field, status }) => field === 'country' && ['supported', 'conflicting'].includes(status));
  const equivalentCountries = new Set(locations.map(({ value }) => countryKey(value, country))).size === 1
    && ![...left.facts, ...right.facts].some(({ field, status }) => field === 'country' && status === 'conflicting');
  if (equivalentCountries) {
    merged.facts = merged.facts.map((fact) => locations.includes(fact) ? { ...fact, status: 'supported' } : fact);
  }
  return { ...left, ...merged, contacts, identityProfile: mergeCompanyIdentityProfiles(left, right) };
}

function directSources(company) {
  const official = company.facts.filter(({ field, status }) => field === 'website' && status === 'supported')
    .map(({ value }) => documentKey(safeEvidenceUrl(value))).filter(Boolean);
  const urls = [...new Set([...official, ...company.hints, ...company.evidenceRecords
    .filter(({ sourceType }) => ['company_website', 'company_profile'].includes(sourceType)).map(({ sourceUrl }) => sourceUrl)]
    .map((value) => documentKey(safeEvidenceUrl(value))).filter(Boolean))];
  return { urls, official };
}

function directPlan(first, urls, official, links) {
  const site = official[0] && new URL(official[0]).origin;
  const candidates = [
    links.find(({ purpose }) => purpose === 'contact'),
    urls.filter((link) => link !== first).map((url) => ({ url, purpose: purposeFor(url) })).find(({ purpose }) => purpose === 'contact'),
    site ? { url: new URL('/contact', site).href, purpose: 'contact', optional: true } : null,
    ...links.filter(({ purpose }) => purpose !== 'contact'),
    site ? { url: new URL('/', site).href, purpose: 'homepage', optional: true } : null,
    ...urls.filter((link) => link !== first).map((url) => ({ url, purpose: purposeFor(url) })),
    site ? { url: new URL('/about', site).href, purpose: 'about', optional: true } : null
  ].filter(Boolean);
  const unique = new Map();
  for (const item of candidates) if (item.url !== first && !unique.has(item.url)) unique.set(item.url, item);
  return [...unique.values()].slice(0, 3);
}

function purposeFor(value) {
  const pathname = new URL(value).pathname;
  if (/(?:contact|lien-he|lienhe)/i.test(pathname)) return 'contact';
  if (/(?:about|gioi-thieu|company)/i.test(pathname)) return 'about';
  return 'business';
}

function pageLinks(page, vocabulary) {
  const base = new URL(page.url);
  const terms = Object.values(vocabulary).flat().map(normalizeName).filter(Boolean);
  const found = [];
  const html = String(page.html || '').replace(/<!--[\s\S]*?-->|<(script|style|template|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ');
  for (const [, href, label] of html.matchAll(/<a\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a\s*>/gi)) {
    let url;
    try { url = new URL(href, base); } catch { continue; }
    if (url.origin !== base.origin || !documentKey(url.href)) continue;
    const text = normalizeName(label.replace(/<[^>]+>/g, ' '));
    const purpose = purposeFor(url.href);
    if (purpose === 'business' && !/\/(?:products?|catalogue?)(?:\/|$)/i.test(url.pathname)
      && !terms.some((term) => text.includes(term))) continue;
    found.push({ url: documentKey(safeEvidenceUrl(url.href)), purpose });
  }
  return found.filter(({ url }) => url);
}

function selectQueries(company, { product, targetCountry }, missing, needsRefresh) {
  const name = companyIdentityProfile(company).names[0] || company.companyName;
  if (typeof name !== 'string' || !name.trim()) return [];
  const subject = '"' + name.replace(/["\r\n]/g, '').trim().slice(0, 180) + '"';
  const queries = [];
  const add = (researchPurpose, terms) => queries.push({ stage: 'company_research', language: 'en', researchPurpose,
    query: [subject, ...terms].filter(Boolean).join(' ') });
  if (missing.phone) add('phone', ['contact phone']);
  if (missing.core) {
    add('business', [product?.originalName, targetCountry?.name || targetCountry?.country, 'company']);
    add('identity', ['business profile official website']);
  }
  if (needsRefresh && !queries.length) add('refresh', ['official company contact']);
  return queries;
}

function normalizeName(value) {
  return String(value || '').normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}
