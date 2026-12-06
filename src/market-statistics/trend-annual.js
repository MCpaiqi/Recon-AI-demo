import { isDeepStrictEqual } from 'node:util';
import { buildTradeRequest, createAnnualTradeQuery } from './contract.js';
import { comparableTradeRows } from './metrics.js';
import { classifyTradePartner } from './partner-codes.js';
import { capturePublicationSource, publicationCatalog, publicationNotesFor, readPublicationSource,
  reviewPublicationRow } from './publication-review.js';
import { matchesRequestedSlice } from './records.js';
import { catalogFingerprint, consistentCatalogs } from './trend-release.js';

function sourceFor(name, source, kind, options) {
  return source ? readPublicationSource(source, name, buildTradeRequest(kind, createAnnualTradeQuery(options))) : null;
}

function catalogObservation(catalog) {
  if (!catalog) return null;
  const { identity, flags, complete, evidenceId, location } = catalog;
  return { identity, flags, complete, evidenceId, location };
}

export function analyzeAnnualPublication(year, inputs, baseline, { revised = false } = {}) {
  const before = sourceFor('before', inputs.before, 'availability', { year });
  const after = sourceFor('after', inputs.after, 'availability', { year });
  const metadata = sourceFor('metadata', inputs.metadata, 'metadata', { year });
  const statistics = sourceFor('statistics', inputs.statistics, 'statistics', year === 2024
    ? { year, mode: 'all_detail' } : { year, mode: 'explicit', partners: ['0', '156'] });
  const sources = Object.fromEntries(Object.entries({ before, metadata, statistics, after }).filter(([, entry]) => entry));
  const evidence = Object.fromEntries(Object.entries(sources).map(([key, source]) => [key, capturePublicationSource(source)]));
  if (new Set(Object.values(sources).map((source) => source.archiveId)).size !== Object.keys(sources).length) {
    throw new Error('Distinct annual request archives required');
  }

  const validation = { signedChecksum: revised };
  const pre = before && publicationCatalog(before, validation);
  const post = after && publicationCatalog(after, validation);
  const fingerprint = catalogFingerprint(pre);
  const reuse = year === 2024 && !metadata && baseline && fingerprint && fingerprint === catalogFingerprint(baseline.catalogs.before);
  const notes = metadata ? publicationNotesFor(metadata, pre) : reuse ? baseline.metadata : null;
  if (reuse) evidence.metadata = baseline.evidence.metadata;
  const bookend = consistentCatalogs(pre, post);
  const chronology = Boolean(before && statistics && after && before.completedAt < statistics.reservedAt &&
    statistics.completedAt < after.reservedAt && (reuse || (metadata && before.completedAt < metadata.reservedAt &&
    metadata.completedAt < statistics.reservedAt)));
  const stable = bookend === 'stable' && chronology && notes?.status === 'confirmed';
  const limits = statistics?.parsed;
  const scopedRows = new Map();
  const conflicting = new Set();
  let duplicateRows = 0;
  const observations = [];
  const explicit = revised && statistics?.request.query.partnerMode === 'explicit';
  const explicitSliceIssues = explicit ? [...limits.anomalies] : [];
  let extraSlice = false;

  if (statistics) {
    const cap = Number(statistics.request.params.maxRecords);
    if (statistics.result.statistics?.length !== Math.min(limits.observedRows, cap)) {
      throw new Error('Trade archive omits normalized response rows');
    }
    for (const [index] of limits.data.slice(0, cap).entries()) {
      const original = statistics.result.statistics?.[index];
      if (!original?.dimensions) {
        if (explicit) extraSlice = true;
        observations.push({ location: '/data/' + index, category: 'unknown', status: 'unconfirmed' });
        continue;
      }
      const record = reviewPublicationRow(statistics, index, pre, notes?.selected, validation);
      const code = record.dimensions.partnerCode;
      const partner = classifyTradePartner(code);
      const ref = { code, ...partner, location: record.location, recordEvidenceId: record.originalEvidenceId,
        originalVersionId: record.originalVersionId, status: record.status, rejected: record.rejected, pending: record.pending };
      observations.push(ref);
      if (explicit && !matchesRequestedSlice(record)) extraSlice = true;
      if (code === null || record.rejected.length) continue;
      const old = scopedRows.get(code);
      if (old) {
        if (old.originalVersionId !== record.originalVersionId) conflicting.add(code);
        else duplicateRows++;
      } else {
        scopedRows.set(code, record);
      }
    }
  }
  if (explicit && limits.boundReached) explicitSliceIssues.push('bound_reached');
  if (extraSlice) explicitSliceIssues.push('extra_slice');

  const records = {};
  const release = { level: bookend === 'changed_catalog' ? bookend : stable ? 'observed_stable_catalog' : 'unknown',
    catalogFingerprint: fingerprint, metadataMatch: notes?.selected?.matchBasis ?? null, chronology,
    confirmedReleaseId: null, transactionSnapshotGuaranteed: false, evidence };
  if (revised) release.catalogs = { before: catalogObservation(pre), after: catalogObservation(post) };
  for (const [code, record] of scopedRows) {
    if (explicitSliceIssues.length || conflicting.has(code) || bookend === 'changed_catalog' || !record.amount || record.status !== 'verified' ||
      record.dimensions.partnerRole !== 'origin' || record.amount.currency !== 'USD' || record.amount.valuation !== 'CIF' ||
      record.quality.isLeaf !== true ||
      (notes?.status !== 'confirmed') ||
      (code === '0' && record.quality.isAggregate !== true) ||
      (code !== '0' && classifyTradePartner(code).category === 'country_or_area' && record.quality.isAggregate !== false)) continue;
    if (!record.confirmedReleaseId && !stable) continue;
    records[code] = { ...record, releaseEvidenceLevel: record.confirmedReleaseId ? 'direct_row_release' : release.level };
  }
  const directIds = Object.values(records).map((record) => record.confirmedReleaseId);
  if (directIds.length && directIds[0] && directIds.every((id) => id === directIds[0])) {
    release.level = 'direct_row_release';
    release.confirmedReleaseId = directIds[0];
  }

  const baselineComparison = { status: 'not_run', checkedCodes: [], conflicts: [] };
  if (year === 2024 && baseline && fingerprint && scopedRows.size) {
    baselineComparison.status = fingerprint === catalogFingerprint(baseline.catalogs.before) ? 'same_catalog' : 'changed_catalog';
    if (baselineComparison.status === 'same_catalog') {
      for (const [code, previous] of [['0', baseline.records.world], ['156', baseline.records.china]]) {
        if (conflicting.has(code)) {
          baselineComparison.conflicts.push(code);
          continue;
        }
        const current = records[code];
        if (!current) continue;
        baselineComparison.checkedCodes.push(code);
        if (!comparableTradeRows(previous, current) || !isDeepStrictEqual(
          [previous.amount.value, previous.amount.currency, previous.amount.valuation],
          [current.amount.value, current.amount.currency, current.amount.valuation])) {
          baselineComparison.conflicts.push(code);
          delete records[code];
        }
      }
      if (baselineComparison.conflicts.length) baselineComparison.status = 'same_release_conflict';
    }
  }

  return { year, records, release, baselineComparison, observations,
    acquisitionStatus: statistics?.result.acquisitionStatus ?? 'not_run',
    coverage: { observedRows: limits?.observedRows ?? null, sourceCount: limits?.sourceCount ?? null,
      maxRecords: statistics ? Number(statistics.request.params.maxRecords) : null,
      boundReached: limits?.boundReached ?? null, paginationIndicated: limits?.paginationIndicated ?? null,
      authoritativePartitionRows: null, duplicateRows, conflictingPartnerCodes: [...conflicting],
      anomalies: limits?.anomalies ?? [],
      partitionCoverage: limits?.partitionCoverage ?? 'unknown',
      ...(revised ? { explicitSliceIssues } : {}) } };
}
