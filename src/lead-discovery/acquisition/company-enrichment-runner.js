import { runSearchQueries } from './search-runner.js';
import { extractCompany } from '../company/company-extractor.js';
import { matchCompanyIdentity, mergeCompanyIdentityProfiles } from '../company/company-identity.js';
import { companyEnrichmentRef } from '../query/query-generator.js';
import { mergeCompanyEvidence, mergeEvidenceRecords, safeEvidenceUrl } from '../../evidence/evidence-record.js';
import { isRunStop } from '../../providers/operation-context.js';
import { latestEvidenceTime } from '../storage/indexed-company.js';

export async function enrichCompaniesFromSearch({
  companies,
  queries,
  providers,
  country,
  pageFetcher,
  productVocabulary,
  hsCodes,
  evidenceOrigin,
  budget,
  maxQueries = 12
}) {
  if (!queries.length) return { companies, warnings: [], evidenceRecords: [], searchObservations: [], queryPlan: [], queryExecutions: [] };
  const acquisition = await runSearchQueries({ queries, providers, country, maxQueries, resultsPerQuery: 3,
    evidenceOrigin, budget, phase: 'enrichment' });
  const routing = companies.map((company, index) => ({ company, ref: companyEnrichmentRef(company, index) }));
  const warnings = [...acquisition.warnings];
  const evidenceRecords = acquisition.results.flatMap(({ hits }) => hits.map(({ evidence }) => evidence).filter(Boolean));

  const routed = acquisition.results.map((result) => ({ result, targets: routedTargets(result, routing) }))
    .filter(({ targets }) => targets.length && pageFetcher?.fetch);
  const pages = await Promise.allSettled(routed.map(({ result }) => Promise.resolve().then(() => pageFetcher.fetch(result.url))));
  for (const [index, { result, targets }] of routed.entries()) {
    const outcome = pages[index];
    if (outcome.status === 'rejected') {
      if (!outcome.reason?.skipped && !isRunStop(outcome.reason)) warnings.push({
        code: 'COMPANY_ENRICHMENT_FETCH_ERROR',
        sourceUrl: safeEvidenceUrl(result.url),
        companyName: targets[0].companyName,
        message: 'Company enrichment page fetch failed.'
      });
      continue;
    }
    const page = outcome.value;
    const observed = extractCompany({ searchResult: result, page, country, productVocabulary, hsCodes, evidenceOrigin });
    evidenceRecords.push(...observed.evidenceRecords);
    const identityOptions = { enrichmentObservation: observed };
    const checked = targets.map((target) => ({ target, match: matchCompanyIdentity(target, observed, identityOptions) }));
    const matched = checked.filter(({ match }) => match.decision === 'same');
    const ambiguities = matched.flatMap(({ target }, index) => matched.slice(0, index)
      .map(({ target: other }) => matchCompanyIdentity(target, other, identityOptions)).filter(({ decision }) => decision !== 'same'));
    const observedIds = observed.identityProfile.evidenceIds.length ? observed.identityProfile.evidenceIds
      : observed.evidenceRecords.map(({ id }) => id);
    for (const { target, match } of checked) {
      if (match.decision === 'same' && !ambiguities.length) {
        mergeMatchedCompany(target, observed);
      } else {
        const verdict = match.decision === 'same'
          ? { decision: 'unknown', reasonCodes: ['IDENTITY_AMBIGUOUS_ENRICHMENT_TARGETS'],
            evidenceIds: [...match.evidenceIds, ...ambiguities.flatMap(({ evidenceIds }) => evidenceIds)] } : match;
        warnings.push({
          code: 'COMPANY_ENRICHMENT_IDENTITY_UNRESOLVED',
          sourceUrl: safeEvidenceUrl(page?.url || result.url),
          companyName: target.companyName,
          observedCompanyName: observed.companyName || null,
          ...verdict,
          evidenceIds: uniqueStrings([...verdict.evidenceIds, ...observedIds]),
          message: verdict.decision === 'different'
            ? 'The fetched page describes a different company.' : 'The fetched page lacks evidence that it describes this company.'
        });
      }
    }
  }
  return { companies, warnings, evidenceRecords: mergeEvidenceRecords(evidenceRecords),
    searchObservations: acquisition.searchObservations, queryPlan: acquisition.queryPlan, queryExecutions: acquisition.queryExecutions };
}

function routedTargets(result, routing) {
  const refs = new Set();
  const legacyNames = new Set();
  for (const [index, hit] of result.hits.entries()) {
    if (hit.candidateRefs?.length) {
      for (const ref of hit.candidateRefs) refs.add(ref);
    } else {
      const name = normalizeName(result.sources[index]?.companyName);
      if (name) legacyNames.add(name);
    }
  }
  // A legacy query may name multiple companies. Their evidence still determines ownership.
  return routing.filter(({ company, ref }) => refs.has(ref) || legacyNames.has(normalizeName(company.companyName)))
    .map(({ company }) => company);
}

function mergeMatchedCompany(target, verified) {
  target.identityProfile = mergeCompanyIdentityProfiles(target, verified);
  Object.assign(target, mergeCompanyEvidence(target, verified));
  target.website ||= verified.website;
  target.domain ||= verified.domain;
  target.country ||= verified.country;
  target.city ||= verified.city;
  target.address ||= verified.address;
  target.linkedin ||= verified.linkedin;
  target.facebook ||= verified.facebook;
  if (target.companyType === 'unknown' && verified.companyType !== 'unknown') target.companyType = verified.companyType;
  for (const field of ['email', 'phone', 'whatsapp', 'sourceUrls', 'productKeywords', 'hsCodes']) {
    target[field] = uniqueStrings([...(target[field] || []), ...(verified[field] || [])]);
  }
  target.sources = uniqueSources([...(target.sources || []), ...(verified.sources || [])]);
  const left = target.evidence || {};
  const right = verified.evidence || {};
  target.evidence = {
    ...left,
    productRelevance: Math.max(left.productRelevance || 0, right.productRelevance || 0),
    hsCodeRelevance: Math.max(left.hsCodeRelevance || 0, right.hsCodeRelevance || 0),
    countryMatch: Boolean(left.countryMatch || right.countryMatch),
    websiteQuality: Math.max(left.websiteQuality || 0, right.websiteQuality || 0),
    websiteIdentityConfidence: Math.max(left.websiteIdentityConfidence || 0, right.websiteIdentityConfidence || 0),
    discoveredAt: latestEvidenceTime([left.discoveredAt, right.discoveredAt]),
    companyType: target.companyType,
    contacts: {
      email: target.email || [],
      phone: target.phone || [],
      whatsapp: target.whatsapp || [],
      linkedin: target.linkedin || null
    },
    sources: target.sources
  };
}

function normalizeName(value) {
  return String(value || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function uniqueStrings(values) {
  return [...new Set(values.filter(Boolean))];
}

function uniqueSources(values) {
  const seen = new Set();
  return values.filter((source) => {
    const key = source.evidenceRecordId || JSON.stringify([source.sourceType, source.sourceUrl, source.provider,
      source.sourceRecordId, source.query, source.retrievedAt]);
    if (!source.sourceUrl || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
