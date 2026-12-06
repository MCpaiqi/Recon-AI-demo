import { isDeepStrictEqual } from 'node:util';
import { describeDataset, digest } from './contract.js';
import { publicationCatalog, publicationNotesFor } from './publication-review.js';
import { auditEnvelope } from './records.js';

const profile = describeDataset();

export function catalogFingerprint(catalog) {
  return catalog?.complete ? digest([catalog.identity, catalog.flags]) : null;
}

export function consistentCatalogs(before, after) {
  if (before && after) {
    for (const field of [...Object.keys(before.identity), ...Object.keys(before.flags)]) {
      const left = before.identity[field] ?? before.flags[field];
      const right = after.identity[field] ?? after.flags[field];
      if (left != null && right != null && left !== right) return 'changed_catalog';
    }
  }
  const first = catalogFingerprint(before);
  return first && first === catalogFingerprint(after) ? 'stable' : 'unknown';
}

export function trendStepAllowed(step, state, frozenFingerprint) {
  if (step.role === 'before') return true;
  if (!state?.before?.complete) return false;
  if (step.role === 'metadata') {
    return step.query.period !== '2024' || catalogFingerprint(state.before) !== frozenFingerprint;
  }
  if (step.role === 'statistics') {
    return state.metadataConfirmed === true || (step.query.period === '2024' &&
      catalogFingerprint(state.before) === frozenFingerprint);
  }
  return state.statisticsCompleted === true;
}

export function observeTrendStep(step, previous, result, evidenceOrigin) {
  const state = { ...previous };
  if (!['ok', 'empty'].includes(result.acquisitionStatus) || result.httpStatus !== 200 ||
    result.evidenceOrigin !== evidenceOrigin || !isDeepStrictEqual(result.request, emittedRequest(step)) ||
    !Buffer.isBuffer(result.rawResponse) || result.provenance?.datasetId !== profile.datasetId ||
    result.provenance.queryHash !== step.queryHash || result.provenance.responseSha256 !== digest(result.rawResponse)) return state;

  const parsed = auditEnvelope(result.rawResponse, Number(step.params.maxRecords ?? 10));
  if (parsed.businessError) return state;
  const source = { parsed, request: step, provenance: result.provenance };
  // The sealed trend plan used the original unsigned checksum gate for its reservations and skips.
  if (step.role === 'before') state.before = publicationCatalog(source, { signedChecksum: false });
  if (step.role === 'metadata') {
    const notes = publicationNotesFor(source, state.before);
    state.metadataConfirmed = notes.status === 'confirmed' && notes.selected.partnerRole === 'origin' &&
      notes.selected.importValuation === 'CIF';
  }
  if (step.role === 'statistics') state.statisticsCompleted = true;
  return state;
}

export function emittedRequest({ number, role, condition, state, reservedAt, ...request }) {
  return request;
}
