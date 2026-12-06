import { contactHref, safeExternalUrl } from './discovery-model.js';

export const isRunId = (id) => typeof id === 'string' && /^[A-Za-z0-9-]{1,100}$/.test(id);
export const isCompanyId = (id) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,160}$/.test(id);
export const isDossierId = (id) => typeof id === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);
export const isDossierOrigin = (origin) => ['live', 'fixture'].includes(origin);
export const isDossierVersion = (version) => Number.isSafeInteger(version) && version > 0;

const isRecordId = (id) => typeof id === 'string' && /^[a-z0-9_.:-]{1,160}$/i.test(id);
const scalar = (value) => typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value) ? value : null;
const pick = (item, fields) => Object.fromEntries(fields.map((key) => [key, scalar(item?.[key])]));
const texts = (items) => Array.isArray(items) ? items.filter((item) => typeof item === 'string') : [];
const invalid = () => { throw new Error('档案响应的结构或证据引用不一致。'); };
const list = (items) => Array.isArray(items) ? items : invalid();
const date = (value) => value === null || (typeof value === 'string' && Number.isFinite(Date.parse(value)));

function references(ids, allowed, required = false) {
  if (list(ids).some((id) => !allowed.has(id)) || (required && !ids.length)) invalid();
  return [...new Set(ids)];
}

function projectEvidence(records, origin) {
  const byId = new Map();
  for (const item of list(records)) {
    if (!isRecordId(item?.id) || ![origin, 'user'].includes(item.origin)
      || !/^[a-z][a-z0-9_-]{0,79}$/.test(item.sourceType ?? '')
      || !['retrievedAt', 'publishedAt', 'eventAt'].every((key) => date(item[key]))) invalid();
    const record = pick(item, ['id', 'sourceType', 'title', 'excerpt', 'provider', 'sourceRecordId',
      'origin', 'retrievedAt', 'publishedAt', 'eventAt', 'sourceUrl']);
    const existing = byId.get(record.id);
    if (existing && Object.keys(record).some((key) => existing[key] !== record[key])) invalid();
    byId.set(record.id, record);
  }
  for (const record of byId.values()) record.sourceUrl = safeExternalUrl(record.sourceUrl);
  return byId;
}

const reviewFields = ['reviewStatus', 'reviewedAt', 'reviewedBy', 'reviewNote'];
function projectHs(item, evidence) {
  return item == null ? null : {
    ...pick(item, ['code', 'country', 'description', 'level', 'confidence', 'reason', 'source', 'authoritative',
      'candidateIndex', 'globalHs6', 'mappingStatus', ...reviewFields]),
    evidenceRecordIds: references(item.evidenceRecordIds, evidence)
  };
}

export function toCompanyDossierView(dossier) {
  if (!isDossierId(dossier?.id) || !isDossierVersion(dossier.version) || dossier.schemaVersion !== 1
    || !isRunId(dossier.runId) || !isCompanyId(dossier.companyId) || !isDossierOrigin(dossier.evidenceOrigin)
    || !(dossier.previousDossierId === null || (isDossierId(dossier.previousDossierId) && dossier.previousDossierId !== dossier.id))
    || !['complete', 'partial', 'empty', 'unavailable'].includes(dossier.resultStatus)
    || typeof dossier.inputHash !== 'string' || !/^[a-f0-9]{64}$/.test(dossier.inputHash)
    || !dossier.generatedAt || !date(dossier.generatedAt)) invalid();

  const evidenceById = projectEvidence(dossier.evidenceRecords, dossier.evidenceOrigin);
  const companyEvidenceIds = references(dossier.companyEvidenceIds, evidenceById);
  const companyIds = new Set(companyEvidenceIds);
  const scopeIds = new Set([...companyIds, ...[...evidenceById.values()]
    .filter(({ sourceType }) => sourceType === 'hs_tariff_database').map(({ id }) => id)]);
  const facts = list(dossier.facts).map((item) => {
    if (!item || typeof item.field !== 'string' || !item.field.trim() || !date(item.verifiedAt)
      || !['unknown', 'inferred', 'supported', 'conflicting'].includes(item.status)
      || (item.status === 'unknown' ? item.value !== null : scalar(item.value) === null || item.value === '')) invalid();
    return { ...pick(item, ['field', 'value', 'status', 'verifiedAt']),
      evidenceIds: references(item.evidenceIds, companyIds, ['supported', 'conflicting'].includes(item.status)) };
  });
  const contacts = list(dossier.contacts).map((item) => {
    if (!isRecordId(item?.id) || !['email', 'phone', 'whatsapp', 'linkedin'].includes(item.type)
      || typeof item.value !== 'string' || !item.value.trim() || !date(item.observedAt)
      || !['observed', 'unverified', 'conflicting'].includes(item.status)) invalid();
    return { ...pick(item, ['id', 'type', 'value', 'status', 'observedAt']), href: contactHref(item.type, item.value),
      evidenceIds: references(item.evidenceIds, companyIds, ['observed', 'conflicting'].includes(item.status)) };
  });
  const dimension = (claim, statuses, allowed) => {
    if (!statuses.includes(claim?.status)) invalid();
    return { ...pick(claim, ['status', 'relation']), reasonCodes: texts(claim.reasonCodes),
      evidenceIds: references(claim.evidenceIds, allowed, ['supported', 'matched', 'mismatched', 'conflicting'].includes(claim.status)) };
  };
  const { scopeAssessment: scope, identityProfile: identity, context, sourceSnapshot, budgetUsage: budget } = dossier;
  const entry = (item, allowed) => ({
    ...pick(item, ['code', 'field', 'message', 'text', 'queryId', 'provider', 'retrievedAt']),
    sourceUrl: safeExternalUrl(item?.sourceUrl),
    evidenceIds: references(item?.evidenceIds, allowed)
  });
  return {
    ...pick(dossier, ['id', 'version', 'previousDossierId', 'schemaVersion', 'runId', 'companyId', 'inputHash',
      'evidenceOrigin', 'generatedAt', 'resultStatus']),
    context: {
      product: context?.product == null ? null : pick(context.product, ['originalName', 'normalizedName', 'description', 'category', 'material', 'application']),
      targetCountry: context?.targetCountry == null ? null : pick(context.targetCountry, ['country', 'name']),
      targetCompanyTypes: context?.targetCompanyTypes == null ? null : texts(context.targetCompanyTypes),
      hsCandidates: list(context?.hsCandidates).map((item) => item == null ? null : {
        ...projectHs(item, evidenceById), globalHsCode: projectHs(item.globalHsCode, evidenceById),
        countryHsCode: projectHs(item.countryHsCode, evidenceById)
      })
    },
    sourceSnapshot: {
      leads: list(sourceSnapshot?.leads).map((item) => ({
        ...pick(item, ['id', 'companyId', 'leadScore', 'tier', 'qualificationTier', ...reviewFields]),
        scoreBreakdown: item?.scoreBreakdown == null ? null : pick(item.scoreBreakdown, ['productRelevance', 'hsCodeRelevance',
          'importActivity', 'companyType', 'countryMatch', 'websiteQuality', 'contactAvailability', 'recency', 'sourceReliability'])
      })),
      hsReviews: list(sourceSnapshot?.hsReviews).map((item) => projectHs(item, evidenceById))
    },
    facts, contacts, companyEvidenceIds, evidenceById, evidenceRecords: [...evidenceById.values()],
    identityProfile: {
      names: texts(identity?.names), identifiers: texts(identity?.identifiers), officialDomains: texts(identity?.officialDomains),
      evidenceIds: references(identity?.evidenceIds, companyIds)
    },
    scopeAssessment: {
      identity: dimension(scope?.identity, ['supported', 'conflicting', 'unknown'], companyIds),
      country: dimension(scope?.country, ['matched', 'mismatched', 'conflicting', 'unknown'], companyIds),
      product: dimension(scope?.product, ['matched', 'mismatched', 'conflicting', 'unknown'], scopeIds)
    },
    matchReasons: list(dossier.matchReasons).map((item) => entry(item, scopeIds)),
    uncertainties: list(dossier.uncertainties).map((item) => entry(item, scopeIds)),
    reasons: list(dossier.reasons).map((item) => entry({ evidenceIds: [], ...item }, evidenceById)),
    searchObservations: list(dossier.searchObservations).map((item) => entry(item, evidenceById)),
    queryPlan: list(dossier.queryPlan).map((item) => pick(item, ['id', 'query', 'purpose', 'researchPurpose', 'language'])),
    queryExecutions: list(dossier.queryExecutions).map((item) => pick(item, ['queryId', 'provider', 'status', 'reason', 'errorCode',
      'httpStatus', 'resultCount', 'startedAt', 'completedAt', 'durationMs'])),
    budgetUsage: {
      ...pick(budget, ['allocationId', 'trigger', 'startedAt', 'deadlineAt', 'searchCalls']),
      limits: pick(budget?.limits, ['maxSearchCalls', 'maxPageRequests', 'activeTimeoutMs', 'pageConcurrency', 'perHostConcurrency']),
      used: pick(budget?.used, ['search', 'page']), reasons: texts(budget?.reasons),
      documentPlan: list(budget?.documentPlan).map((item) => ({
        ...pick(item, ['purpose', 'status', 'reason', 'httpStatus', 'retrievedAt']), sourceUrl: safeExternalUrl(item?.sourceUrl),
        finalUrl: safeExternalUrl(item?.finalUrl)
      }))
    }
  };
}
