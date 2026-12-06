import { createHash } from 'node:crypto';
import { isEvidenceDate, mergeEvidenceRecords, validateContact, validateFact } from '../evidence/evidence-record.js';
import { assessCompanyScope } from '../lead-discovery/company/company-scope.js';

const schemaVersion = 1;
const statuses = new Set(['complete', 'partial', 'empty', 'unavailable']);
const identityFields = new Set(['companyName', 'country', 'city', 'address', 'importerCountry']);

export function createResearchInputHash(source) {
  const { runId, companyId, evidenceOrigin, context, sourceSnapshot, company, contextEvidence } = source;
  const snapshot = {
    schemaVersion, runId, companyId, evidenceOrigin, context,
    leads: sorted(sourceSnapshot.leads), hsReviews: sourceSnapshot.hsReviews,
    company: {
      companyName: company.companyName, identityProfile: company.identityProfile, hints: company.hints,
      facts: sorted(company.facts), contacts: sorted(company.contacts), evidenceRecords: sorted(company.evidenceRecords),
      tradeObservations: sorted(company.tradeObservations.map(({ origin, providerSourceType, evidenceIds }) => ({ origin, providerSourceType, evidenceIds }))),
      legacyTradeLinks: sorted(company.legacyTradeLinks)
    },
    contextEvidence: sorted(contextEvidence)
  };
  return createHash('sha256').update(stable(snapshot)).digest('hex');
}

function sorted(items) {
  return items.map(stable).sort();
}

function stable(value) {
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().filter((key) => value[key] !== undefined)
      .map((key) => JSON.stringify(key) + ':' + stable(value[key])).join(',') + '}';
  }
  return JSON.stringify(value ?? null);
}

export function summarizeCompany(company, scopeContext) {
  const scopeAssessment = assessCompanyScope(company, scopeContext);
  if (!scopeContext.country.country) {
    scopeAssessment.country = { status: 'unknown', relation: null, evidenceIds: [], reasonCodes: ['TARGET_COUNTRY_UNKNOWN'] };
    scopeAssessment.eligibleForVerified = false;
  }
  const facts = company.facts.filter(({ status, evidenceIds }) => ['supported', 'conflicting'].includes(status) && evidenceIds.length);
  const observed = company.contacts.filter(({ status }) => status === 'observed');
  const role = facts.filter(({ field, status }) => ['businessRole', 'companyType'].includes(field) && status === 'supported');
  const hasTradeRole = scopeAssessment.country.relation === 'importer_country';
  const hasRole = role.length > 0 || hasTradeRole;
  const { identity, country, product } = scopeAssessment;
  const resolved = (dimension) => ['matched', 'mismatched'].includes(dimension.status) && dimension.evidenceIds.length > 0;
  const conflict = facts.some(({ field, status }) => identityFields.has(field) && status === 'conflicting')
    || company.contacts.some(({ status }) => status === 'conflicting');
  return { scopeAssessment, hasRole, role, observed, conflict, usable: facts.length > 0 || observed.length > 0 || identity.status === 'supported',
    coreComplete: identity.status === 'supported' && resolved(country) && resolved(product) && hasRole && observed.length > 0 && !conflict };
}

export function buildDossierDraft({ source, acquisition, previousDossier, generatedAt = new Date().toISOString() }) {
  const { company, acquisitionIncomplete, successfulLookups, queryPlan, queryExecutions, budgetUsage } = acquisition;
  const { scopeAssessment, hasRole, role, observed, conflict, usable, coreComplete } = summarizeCompany(company, source.scopeContext);
  const { identity, country, product } = scopeAssessment;
  const reasons = [...source.reasons, ...acquisition.reasons];
  const resultStatus = usable ? (coreComplete && !acquisitionIncomplete ? 'complete' : 'partial')
    : successfulLookups && !acquisitionIncomplete ? 'empty' : 'unavailable';
  const uncertainties = [];
  const gap = (code, field, message, evidenceIds = []) => uncertainties.push({ code, field, message, evidenceIds });
  if (identity.status !== 'supported') gap('IDENTITY_UNRESOLVED', 'identity', 'The selected organization needs further corroboration.', identity.evidenceIds);
  if (!hasRole) gap('BUSINESS_ROLE_UNKNOWN', 'businessRole', 'No supported business role was found.');
  if (!observed.length) gap('PUBLIC_CONTACTS_UNKNOWN', 'contacts', 'No attributable public business contact was found.');
  if (!observed.some(({ type }) => type === 'phone')) {
    const searched = acquisition.phoneLookupCompleted;
    gap('PUBLIC_PHONE_UNKNOWN', 'phone', searched ? 'No attributable public phone was found in the sources checked.' : 'Public phone remains unconfirmed.');
  }
  if (conflict) gap('CONFLICTING_OBSERVATIONS', 'facts', 'Observations conflict and require verification.',
    [...new Set([...company.facts, ...company.contacts].filter(({ status }) => status === 'conflicting').flatMap(({ evidenceIds }) => evidenceIds))]);
  for (const [field, dimension] of Object.entries({ country, product })) {
    if (!['matched', 'mismatched'].includes(dimension.status)) gap(field.toUpperCase() + '_UNRESOLVED', field,
      'The relationship requires more evidence.', dimension.evidenceIds);
  }
  for (const field of ['financials', 'credit', 'purchaseIntent']) gap('NOT_ESTABLISHED', field, 'Unknown in the available public evidence.');
  const matchReasons = [];
  const explain = (code, text, evidenceIds) => {
    if (evidenceIds.length) matchReasons.push({ code, text, evidenceIds: [...new Set(evidenceIds)] });
  };
  if (identity.status === 'supported') explain('IDENTITY_SUPPORTED', 'Sources identify the selected company.', identity.evidenceIds);
  if (hasRole) explain('BUSINESS_ROLE_SUPPORTED', 'Sources describe a business role or an importer relationship.',
    role.length ? role.flatMap(({ evidenceIds }) => evidenceIds) : country.evidenceIds);
  if (country.status === 'matched') explain('TARGET_COUNTRY_MATCHED', 'Sources support the target country relationship: ' + country.relation + '.', country.evidenceIds);
  if (country.status === 'mismatched') explain('TARGET_COUNTRY_MISMATCHED', 'Sources do not support a local operating relationship in the target country.', country.evidenceIds);
  if (product.status === 'matched') explain('PRODUCT_MATCHED', 'Sources support activity involving the requested product.', product.evidenceIds);
  if (product.status === 'mismatched') explain('PRODUCT_MISMATCHED', 'The documented products differ from the requested product.', product.evidenceIds);
  const evidenceRecords = mergeEvidenceRecords(company.evidenceRecords, acquisition.diagnosticEvidence, source.contextEvidence);
  const contextIds = new Set(evidenceRecords.map(({ id }) => id));
  const filterCandidate = (item) => item && { ...item, evidenceRecordIds: item.evidenceRecordIds.filter((id) => contextIds.has(id)) };
  const context = { ...source.context, hsCandidates: source.context.hsCandidates.map((item) => item && {
    ...filterCandidate(item), globalHsCode: filterCandidate(item.globalHsCode), countryHsCode: filterCandidate(item.countryHsCode)
  }) };
  return {
    schemaVersion, previousDossierId: previousDossier?.id ?? null, runId: source.runId, companyId: source.companyId,
    inputHash: createResearchInputHash(source), evidenceOrigin: source.evidenceOrigin, generatedAt, context,
    sourceSnapshot: source.sourceSnapshot, resultStatus, reasons, facts: company.facts, contacts: company.contacts,
    identityProfile: company.identityProfile, scopeAssessment, matchReasons, uncertainties, evidenceRecords,
    companyEvidenceIds: company.evidenceRecords.map(({ id }) => id), queryPlan, queryExecutions,
    searchObservations: acquisition.searchObservations || [], budgetUsage: { ...budgetUsage, previousDossierId: previousDossier?.id ?? null }
  };
}

export function validateDossier(dossier) {
  if (dossier.schemaVersion !== schemaVersion || !statuses.has(dossier.resultStatus)
    || !/^[a-f0-9]{64}$/.test(dossier.inputHash) || !isEvidenceDate(dossier.generatedAt)
    || !['live', 'fixture'].includes(dossier.evidenceOrigin)) throw new Error('Invalid dossier metadata');
  if (Object.hasOwn(dossier.budgetUsage ?? {}, 'batch')) {
    const { batch, allocationId, attemptUsage, used, limits, wallDurationMs } = dossier.budgetUsage;
    const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
    const count = (value, max) => Number.isSafeInteger(value) && value >= 0 && value <= max;
    if (!batch || Object.keys(batch).length !== 3
      || ![batch.batchId, batch.itemId, batch.allocationId].every((id) => typeof id === 'string' && uuid.test(id))
      || batch.allocationId !== allocationId || attemptUsage?.search !== used?.search || attemptUsage?.page !== used?.page
      || !count(attemptUsage?.search, limits?.maxSearchCalls) || !count(attemptUsage?.page, limits?.maxPageRequests)
      || !count(attemptUsage?.activeDurationMs, limits?.activeTimeoutMs) || !count(wallDurationMs, Number.MAX_SAFE_INTEGER)) {
      throw new Error('Invalid dossier batch association');
    }
  }
  const records = new Map(mergeEvidenceRecords(dossier.evidenceRecords).map((record) => [record.id, record]));
  const assertIds = (ids, within = records) => {
    if (!Array.isArray(ids) || ids.some((id) => !within.has(id))) throw new Error('Invalid dossier evidence reference');
  };
  assertIds(dossier.companyEvidenceIds);
  const companyRecords = new Map(dossier.companyEvidenceIds.map((id) => [id, records.get(id)]));
  for (const [, record] of records) {
    if (![dossier.evidenceOrigin, 'user'].includes(record.origin)) throw new Error('Incompatible dossier evidence origin');
  }
  for (const fact of dossier.facts) validateFact(fact, companyRecords);
  for (const contact of dossier.contacts) validateContact(contact, companyRecords);
  assertIds(dossier.identityProfile.evidenceIds, companyRecords);
  const { identity, country, product } = dossier.scopeAssessment;
  assertIds(identity.evidenceIds, companyRecords);
  assertIds(country.evidenceIds, companyRecords);
  const scopeRecords = new Map([...companyRecords, ...[...records].filter(([, record]) => record.sourceType === 'hs_tariff_database')]);
  for (const item of [product, ...dossier.matchReasons, ...dossier.uncertainties]) assertIds(item.evidenceIds, scopeRecords);
  for (const item of [...dossier.reasons, ...dossier.searchObservations]) {
    if (item.evidenceIds !== undefined) assertIds(item.evidenceIds);
  }
  for (const item of dossier.context.hsCandidates.flatMap((candidate) => candidate ? [candidate, candidate.globalHsCode, candidate.countryHsCode] : [])) {
    if (item) assertIds(item.evidenceRecordIds);
  }
  for (const review of dossier.sourceSnapshot.hsReviews) assertIds(review.evidenceRecordIds);
  return true;
}
