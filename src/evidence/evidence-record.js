import { randomUUID } from 'node:crypto';

const origins = new Set(['live', 'user', 'fixture']);
const factStatuses = ['unknown', 'inferred', 'supported', 'conflicting'];
const contactStatuses = ['unverified', 'observed', 'conflicting'];
const contactTypes = new Set(['email', 'phone', 'whatsapp', 'linkedin']);
const singularFacts = new Set(['companyName', 'country', 'city', 'address']);
const dateFields = ['retrievedAt', 'publishedAt', 'eventAt'];
const evidenceFields = [
  'id', 'sourceUrl', 'sourceType', 'title', 'excerpt', ...dateFields, 'origin', 'provider', 'sourceRecordId'
];
export const EVIDENCE_EXCERPT_LIMIT = 320;

export function createEvidence(input) {
  requireObject(input, 'Evidence');
  const sourceUrl = input.sourceUrl == null ? null : safeEvidenceUrl(input.sourceUrl);
  if (input.sourceUrl != null && !sourceUrl) throw new Error('Invalid evidence sourceUrl');
  const record = {
    id: validId(input.id) ? input.id : 'ev_' + randomUUID(),
    sourceUrl,
    sourceType: cleanEvidenceText(input.sourceType, 80),
    title: cleanEvidenceText(input.title, 180),
    excerpt: cleanEvidenceText(input.excerpt, EVIDENCE_EXCERPT_LIMIT),
    retrievedAt: input.retrievedAt ?? null,
    publishedAt: input.publishedAt ?? null,
    eventAt: input.eventAt ?? null,
    origin: input.origin,
    provider: cleanEvidenceText(input.provider, 120) || null,
    sourceRecordId: cleanEvidenceText(input.sourceRecordId, 240) || null
  };
  validateEvidence(record);
  return record;
}

export function validateEvidence(record) {
  requireObject(record, 'Evidence');
  if (!validId(record.id)) throw new Error('Invalid evidence id');
  if (!origins.has(record.origin)) throw new Error('Invalid evidence origin');
  if (typeof record.sourceType !== 'string' || !/^[a-z][a-z0-9_-]{0,79}$/.test(record.sourceType)) throw new Error('Invalid evidence sourceType');
  if (record.sourceUrl !== null && !safeEvidenceUrl(record.sourceUrl)) throw new Error('Invalid evidence sourceUrl');
  for (const [field, limit] of [['title', 180], ['excerpt', EVIDENCE_EXCERPT_LIMIT], ['provider', 120], ['sourceRecordId', 240]]) {
    const value = record[field];
    if (value === null && (field === 'provider' || field === 'sourceRecordId')) continue;
    if (typeof value !== 'string' || value.length > limit) throw new Error('Invalid evidence ' + field);
  }
  for (const field of dateFields) validateDate(record[field], field);
  return true;
}

export function validateFact(record, evidenceRecords) {
  requireObject(record, 'Fact');
  if (typeof record.field !== 'string' || !record.field.trim()) throw new Error('Invalid fact field');
  if (!factStatuses.includes(record.status)) throw new Error('Invalid fact status');
  const validValue = (typeof record.value === 'string' && record.value.trim())
    || Number.isFinite(record.value) || typeof record.value === 'boolean';
  if (record.status === 'unknown' ? record.value !== null : !validValue) throw new Error('Invalid fact value for ' + record.status);
  validateDate(record.verifiedAt, 'verifiedAt');
  validateReferences(record, evidenceRecords, 'supported');
  return true;
}

export function validateContact(record, evidenceRecords) {
  requireObject(record, 'Contact');
  if (!validId(record.id)) throw new Error('Invalid contact id');
  if (!contactTypes.has(record.type)) throw new Error('Invalid contact type');
  if (typeof record.value !== 'string' || !record.value.trim()) throw new Error('Invalid contact value');
  if (!contactStatuses.includes(record.status)) throw new Error('Invalid contact status');
  validateDate(record.observedAt, 'observedAt');
  validateReferences(record, evidenceRecords, 'observed');
  return true;
}

export function safeEvidenceUrl(value) {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value.trim())) return null;
  try {
    const url = new URL(value);
    if (!url.hostname || url.username || url.password) return null;
    for (const key of [...url.searchParams.keys()]) {
      if (/^(?:api[-_]?key|access[-_]?token|authorization|token|secret|password)$/i.test(key)) url.searchParams.delete(key);
    }
    return url.href;
  } catch {
    return null;
  }
}

export function cleanEvidenceText(value, limit = EVIDENCE_EXCERPT_LIMIT) {
  return typeof value === 'string' ? value
    .replace(/<\/?[a-z][^>]*>/gi, ' ')
    .replace(/\b(authorization\s*:\s*(?:bearer|basic)\s+|(?:api[-_ ]?key|access[-_ ]?token)\s*[:=]\s*)[^\s"'<>]+/gi, '$1[redacted]')
    .trim().replace(/\s+/g, ' ').slice(0, limit) : '';
}

export function createFact(field, value, evidence = null) {
  return { field, value: value ?? null, status: value == null ? 'unknown' : evidence ? 'supported' : 'inferred',
    evidenceIds: evidence ? [evidence.id] : [], verifiedAt: null };
}

export function createContact(type, value, evidence = null, { observed = false } = {}) {
  return {
    id: 'contact_' + randomUUID(), type, value, evidenceIds: evidence ? [evidence.id] : [],
    status: evidence && observed ? 'observed' : 'unverified',
    observedAt: evidence && observed ? evidence.retrievedAt : null
  };
}

export function mergeEvidenceRecords(...groups) {
  const byId = new Map();
  for (const record of groups.flatMap((group) => group || [])) {
    validateEvidence(record);
    const previous = byId.get(record.id);
    if (previous && evidenceFields.some((field) => previous[field] !== record[field])) {
      throw new Error('Conflicting evidence ID: ' + record.id);
    }
    if (!previous) byId.set(record.id, Object.fromEntries(evidenceFields.map((field) => [field, record[field]])));
  }
  return [...byId.values()];
}

export function mergeCompanyEvidence(...companies) {
  const evidenceRecords = mergeEvidenceRecords(...companies.map((company) => company?.evidenceRecords));
  const evidence = new Map(evidenceRecords.map((record) => [record.id, record]));
  const facts = mergeValues(companies.flatMap((company) => company?.facts || []), {
    key: (fact) => JSON.stringify([fact.field, fact.value]), time: 'verifiedAt', statuses: factStatuses,
    validate: (fact) => validateFact(fact, evidence)
  });
  const knownFields = new Set(facts.filter(({ status }) => status !== 'unknown').map(({ field }) => field));
  const counts = new Map();
  for (const fact of facts) {
    if (singularFacts.has(fact.field) && ['supported', 'conflicting'].includes(fact.status)) {
      counts.set(fact.field, (counts.get(fact.field) || 0) + 1);
    }
  }
  return {
    evidenceRecords,
    evidenceRecordIds: evidenceRecords.map(({ id }) => id),
    facts: facts.filter(({ field, status }) => status !== 'unknown' || !knownFields.has(field)).map((fact) =>
      counts.get(fact.field) > 1 && fact.status === 'supported' ? { ...fact, status: 'conflicting' } : fact),
    contacts: mergeValues(companies.flatMap((company) => company?.contacts || []), {
      key: (contact) => JSON.stringify([contact.type, contact.value]), time: 'observedAt', statuses: contactStatuses,
      validate: (contact) => validateContact(contact, evidence)
    })
  };
}

export function retainCompanyFacts(facts = [], evidenceIds) {
  const retained = facts.flatMap((fact) => {
    const ids = (fact.evidenceIds || []).filter((id) => evidenceIds.has(id));
    return ids.length ? [{ ...fact, evidenceIds: ids }] : [];
  });
  const assertions = (values, field) => new Set(values.filter((fact) => fact.field === field
    && ['supported', 'conflicting'].includes(fact.status) && fact.evidenceIds?.length).map(({ value }) => value));
  return retained.map((fact) => fact.status === 'conflicting' && (singularFacts.has(fact.field) || fact.field === 'importerCountry')
    && assertions(facts, fact.field).size > 1 && assertions(retained, fact.field).size === 1
    ? { ...fact, status: 'supported' } : fact);
}

function mergeValues(records, { key, time, statuses, validate }) {
  const values = new Map();
  for (const record of records) {
    validate(record);
    const id = key(record);
    const previous = values.get(id);
    if (!previous) {
      values.set(id, { ...record, evidenceIds: [...record.evidenceIds] });
      continue;
    }
    values.set(id, {
      ...previous,
      status: statuses[Math.max(statuses.indexOf(previous.status), statuses.indexOf(record.status))],
      evidenceIds: [...new Set([...previous.evidenceIds, ...record.evidenceIds])],
      [time]: previous[time] ?? record[time]
    });
  }
  return [...values.values()];
}

function validateReferences(record, evidenceRecords, requiredStatus) {
  if (!Array.isArray(record.evidenceIds)) throw new Error('Invalid evidenceIds');
  if (record.status === requiredStatus && !record.evidenceIds.length) throw new Error(requiredStatus + ' requires evidenceIds');
  const byId = evidenceRecords instanceof Map ? evidenceRecords : new Map((evidenceRecords || []).map((item) => [item.id, item]));
  for (const id of record.evidenceIds) {
    if (!validId(id) || !byId.has(id)) throw new Error('Unknown evidence ID: ' + id);
  }
}

export function isEvidenceDate(value) {
  const match = typeof value === 'string' && /^(\d{4}-\d{2}-\d{2})(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,9})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d))?$/.exec(value);
  if (match && Number.isFinite(Date.parse(value))) {
    const day = new Date(match[1] + 'T00:00:00Z');
    return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === match[1];
  }
  return false;
}

function validateDate(value, field) {
  if (value !== null && !isEvidenceDate(value)) throw new Error('Invalid evidence date ' + field);
}

function validId(value) {
  return typeof value === 'string' && /^[a-z0-9_.:-]{1,160}$/i.test(value);
}

function requireObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(label + ' must be an object');
}
