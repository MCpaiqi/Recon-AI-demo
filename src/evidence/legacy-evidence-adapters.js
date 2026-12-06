import { createHash } from 'node:crypto';
import { createEvidence, safeEvidenceUrl } from './evidence-record.js';

export function adaptHsEvidence(legacy, { origin, retrievedAt = legacy?.retrievedAt } = {}) {
  if (!legacy?.id || !origin || (legacy.type === 'llm' && origin !== 'fixture')) return null;
  return legacyRecord('hs', legacy.id, {
    sourceType: 'hs_' + legacy.type,
    sourceUrl: legacy.type === 'llm' ? null : safeEvidenceUrl(legacy.sourceUrl),
    provider: legacy.source,
    excerpt: legacy.description,
    sourceRecordId: legacy.type === 'manual' ? legacy.id : null,
    retrievedAt,
    origin
  });
}

export function adaptTradeEvidence(legacy, { origin, retrievedAt = legacy?.retrievedAt, eventAt = legacy?.shipmentDate } = {}) {
  if (!legacy?.id || !origin) return null;
  return legacyRecord('trade', legacy.id, {
    sourceType: 'trade_data',
    sourceUrl: safeEvidenceUrl(legacy.sourceUrl),
    title: legacy.companyName,
    excerpt: legacy.productDescription,
    provider: legacy.source,
    sourceRecordId: legacy.sourceRecordId,
    retrievedAt,
    eventAt,
    origin: legacy.providerSourceType === 'mock' ? 'fixture' : origin
  });
}

export function evidenceLink(legacy, record) {
  return { legacyId: legacy.id, evidenceRecordId: record?.id ?? null, origin: record?.origin ?? null };
}

export function linkHsCandidate(candidate, links) {
  if (!candidate) return candidate;
  const legacyIds = new Set(candidate.evidenceIds || []);
  const evidenceRecordIds = links.filter(({ legacyId, evidenceRecordId }) => legacyIds.has(legacyId) && evidenceRecordId)
    .map(({ evidenceRecordId }) => evidenceRecordId);
  return { ...candidate, evidenceRecordIds: [...new Set([...(candidate.evidenceRecordIds || []), ...evidenceRecordIds])] };
}

export function mergeLegacyTradeHistory(...companies) {
  const evidence = new Map();
  const links = new Map();
  for (const company of companies) {
    for (const record of company.legacyTradeEvidence || []) {
      if (!evidence.has(record.id)) evidence.set(record.id, record);
    }
    for (const link of company.legacyTradeLinks || []) {
      const key = JSON.stringify([link.legacyId, link.evidenceRecordId]);
      if (!links.has(key)) links.set(key, link);
    }
  }
  return { legacyTradeEvidence: [...evidence.values()], legacyTradeLinks: [...links.values()] };
}

function legacyRecord(namespace, legacyId, value) {
  const digest = createHash('sha256').update(JSON.stringify([legacyId, value])).digest('hex').slice(0, 32);
  return createEvidence({ ...value, id: 'ev_' + namespace + '_' + digest });
}
