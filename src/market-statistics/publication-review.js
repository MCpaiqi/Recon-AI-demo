import fs from 'node:fs/promises';
import path from 'node:path';
import { buildTradeRequest, createTradeQuery, describeDataset, digest, permits } from './contract.js';
import { compareDecimals, numberText, percentage } from './decimal.js';
import { auditEnvelope, normalizeAvailability, normalizeRecord } from './records.js';
import { comparableTradeRows, tradeRecordAmount } from './metrics.js';
import { verifyTradePlan } from './request-plan.js';
import { StatisticsRepository } from './statistics-repository.js';

const profile = describeDataset();
const unavailable = (reason) => ({ status: 'not_calculable', reason });
const schemaVersion = 'sa-publication-review-v1';
const shaPattern = /^[0-9a-f]{64}$/;
const verifiedLiveSources = new WeakMap();
const types = {
  oldCatalog: ['availability', undefined],
  world: ['statistics', '0'],
  china: ['statistics', '156'],
  metadata: ['metadata', undefined],
  newCatalog: ['availability', undefined]
};
const catalogFields = ['reporterCode', 'period', 'typeCode', 'freqCode', 'classificationCode',
  'classificationSearchCode', 'isOriginalClassification', 'datasetCode', 'datasetChecksum',
  'firstReleased', 'lastReleased', 'datasetRows'];
const scopeFlags = ['isExtendedFlowCode', 'isExtendedPartnerCode', 'isExtendedPartner2Code',
  'isExtendedCmdCode', 'isExtendedCustomsCode', 'isExtendedMotCode'];
const noteFields = ['datasetCode', 'reporterCode', 'period', 'typeCode', 'freqCode', 'classificationCode',
  'tradeSystem', 'importPartnerCountry', 'importPartner2Country', 'importValuation', 'currency',
  'importConvFactor', 'publicationDate', 'publicationNote'];
const scalar = (value) => numberText(value) ?? (['string', 'boolean'].includes(typeof value) ? value : null);
const utc = (value) => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)
  ? Date.parse(value) : NaN;
const publicationDay = (value) => typeof value === 'string' &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,7})?(?:Z|[+-]\d\d:\d\d)?$/.test(value) &&
  Number.isFinite(Date.parse(value)) ? value.slice(0, 10) : null;
const clockBasis = (value) => /(?:Z|[+-]\d\d:\d\d)$/.exec(value)?.[0] ?? 'unspecified';

export function readPublicationSource(source, name, expected) {
  if (!expected) {
    const [kind, partner] = types[name];
    expected = buildTradeRequest(kind, createTradeQuery({ country: 'SA', partner }));
  }
  const result = source?.result;
  const provenance = result?.provenance;
  const id = source?.archiveId;
  if (typeof id !== 'string' || id.length !== 64 || !shaPattern.test(id) ||
    !result || !['live', 'fixture'].includes(result.evidenceOrigin) ||
    !['ok', 'empty'].includes(result.acquisitionStatus) || !Buffer.isBuffer(result.rawResponse) ||
    result.request?.url !== expected.url || result.request?.queryHash !== expected.queryHash ||
    provenance?.queryHash !== expected.queryHash || provenance.sourceUrl !== expected.url ||
    provenance.datasetId !== profile.datasetId || provenance.responseSha256 !== digest(result.rawResponse) ||
    provenance.responseBytes !== result.rawResponse.length) throw new Error('Invalid publication archive evidence: ' + name);
  const start = utc(source.reservedAt);
  const retrieved = utc(provenance.retrievedAt);
  const end = utc(source.completedAt);
  if (!(start <= retrieved && retrieved <= end)) throw new Error('Invalid publication evidence capture time: ' + name);
  const parsed = auditEnvelope(result.rawResponse, Number(expected.params.maxRecords ?? 10));
  if (parsed.businessError) throw new Error('Invalid publication evidence envelope: ' + name);
  return { ...source, provenance, request: expected, parsed };
}

export function publicationCatalog(source, { signedChecksum = false } = {}) {
  const { parsed, request, provenance } = source;
  const catalog = normalizeAvailability(parsed.data, request, provenance, parsed, { signedChecksum });
  // Each catalog request scopes to one country, one annual period and the original HS edition.
  if (catalog.availabilityVerification !== 'available' || parsed.sourceCount !== '1' || parsed.observedRows !== 1) return null;
  const release = catalog.release;
  const fields = Object.fromEntries(catalogFields.map((key) => [key, release[key]]));
  const flags = Object.fromEntries(scopeFlags.map((key) => [key, scalar(parsed.data[0][key])]));
  return { ...release, flags, identity: fields, complete: catalogFields.every((key) => fields[key] != null) };
}

export function publicationNotesFor(source, release) {
  const { parsed, provenance } = source;
  const candidates = parsed.data.flatMap((outer, row) =>
    Array.isArray(outer?.notes) ? outer.notes.map((note, index) => {
      const location = '/data/' + row + '/notes/' + index;
      return {
        outer: Object.fromEntries(['datasetCode', 'reporterCode', 'period', 'typeCode', 'freqCode'].map((key) => [key, scalar(outer[key])])),
        fields: Object.fromEntries(noteFields.map((key) => [key, scalar(note?.[key])])),
        location,
        fieldEvidence: Object.fromEntries(noteFields.map((key) => [key, digest([provenance.evidenceId, location, key])]))
      };
    }) : []);
  if (!release || parsed.anomalies.length || parsed.boundReached) return { status: 'unconfirmed', candidates };
  const datasetFields = ['datasetCode', 'reporterCode', 'period', 'typeCode', 'freqCode'];
  const sameDataset = candidates.filter(({ outer, fields }) => datasetFields.every((key) =>
    fields[key] === release[key] && outer[key] === release[key]) && fields.classificationCode === release.classificationCode);
  const onReleaseDay = sameDataset.filter(({ fields }) =>
    publicationDay(fields.publicationDate) !== null &&
    publicationDay(fields.publicationDate) === publicationDay(release.lastReleased) &&
    clockBasis(fields.publicationDate) === clockBasis(release.lastReleased));
  // First publication may have different catalog and notes timestamps. The same-day bridge is
  // limited to an unchanged first-release date and an explicit first-publication entry.
  if (onReleaseDay.length > 1) return { status: 'ambiguous', candidates };
  const [selected] = onReleaseDay;
  if (!selected) return { status: 'unconfirmed', candidates };
  const { fields } = selected;
  const exactTime = fields.publicationDate === release.lastReleased;
  if (!exactTime && !(release.firstReleased === release.lastReleased &&
    typeof fields.publicationNote === 'string' && /^New Data:/i.test(fields.publicationNote))) {
    return { status: 'unconfirmed', candidates };
  }
  const tradeSystem = { General: 'general', Special: 'special' }[fields.tradeSystem];
  const partnerRole = { Origin: 'origin', Consignment: 'consignment' }[fields.importPartnerCountry];
  if (typeof tradeSystem !== 'string' || typeof partnerRole !== 'string' ||
    !['CIF', 'FOB'].includes(fields.importValuation) || fields.importPartner2Country !== 'N/A' ||
    typeof fields.currency !== 'string' || !/^[A-Z]{3}$/.test(fields.currency)) {
    return { status: 'unconfirmed', candidates };
  }
  return {
    status: 'confirmed', candidates,
    selected: { ...selected, evidenceId: digest([provenance.evidenceId, selected.location]),
      tradeSystem, partnerRole, importValuation: fields.importValuation, releaseDate: release.lastReleased,
      datasetCode: fields.datasetCode, classificationCode: fields.classificationCode,
      reporterCode: fields.reporterCode, period: fields.period,
      matchBasis: exactTime ? 'dataset_and_release_timestamp' : 'same_dataset_and_first_publication_day' }
  };
}

function reviewRecord(source, release, notes) {
  const { parsed, request, provenance, result } = source;
  if (parsed.sourceCount !== '1' || parsed.observedRows !== 1 || parsed.anomalies.length ||
    parsed.boundReached || result.statistics?.length !== 1) {
    return { status: 'unconfirmed', reason: 'NON_UNIQUE_OR_INCOMPLETE_SLICE' };
  }
  return reviewPublicationRow(source, 0, release, notes);
}

function matchesArchivedRow(row, saved) {
  return saved && row.recordVersionId === saved.recordVersionId && row.logicalKey === saved.logicalKey &&
    row.evidenceId === saved.evidenceId && row.location === saved.location &&
    digest(row.measures) === digest(saved.measures) && digest(row.actualRelease) === digest(saved.actualRelease);
}

export function reviewPublicationRow(source, index, release, notes, { signedChecksum = false } = {}) {
  const { parsed, request, provenance, result } = source;
  const raw = parsed.data[index];
  const saved = result.statistics[index];
  // V2 can re-evaluate signed release fields even when the original archive used the unsigned reader.
  const archiveReaders = signedChecksum ? [true, false] : [false];
  if (!archiveReaders.some((signed) => matchesArchivedRow(
    normalizeRecord(raw, index, request, provenance, release, null, { signedChecksum: signed }), saved))) {
    throw new Error('Original statistic evidence does not match replay');
  }
  const row = normalizeRecord(raw, index, request, provenance, release, notes, { signedChecksum });
  const rejected = [...row.rejected];
  if (row.dimensions.aggrLevel !== '6') rejected.push('missingSixDigitAggregation');
  if (notes) {
    const declaredFields = {
      partnerRole: notes.partnerRole, importPartnerCountry: notes.partnerRole, tradeSystem: notes.tradeSystem,
      importValuation: notes.importValuation.toLowerCase(), currency: profile.currency.toLowerCase()
    };
    for (const [field, expected] of Object.entries(declaredFields)) {
      if (raw?.[field] != null && (typeof raw[field] !== 'string' || raw[field].toLowerCase() !== expected)) {
        rejected.push(field + 'Conflict');
      }
    }
  }

  const amount = row.verification === 'verified' && rejected.length === 0
    ? tradeRecordAmount({ ...row, recordVersionId: saved.recordVersionId }) : null;
  const valueConfirmed = Boolean(amount && row.measures.primaryValue.value === amount.value &&
    row.measures.primaryValue.currency === amount.currency);
  return {
    status: rejected.length ? 'rejected' : row.verification,
    archiveId: source.archiveId, location: saved.location, originalVersionId: saved.recordVersionId,
    originalLogicalKey: saved.logicalKey, originalEvidenceId: saved.evidenceId, datasetId: row.datasetId,
    dimensions: row.dimensions, quality: row.quality, measures: saved.measures,
    historicalStatus: saved.verification,
    legacyEstimationFlag: scalar(raw?.legacyEstimationFlag), actualRelease: row.actualRelease,
    legacyEstimationFlagEvidenceId: raw?.legacyEstimationFlag == null ? null : digest([provenance.evidenceId, saved.location, 'legacyEstimationFlag']),
    confirmedReleaseId: row.confirmedReleaseId, metadataEvidenceId: notes?.evidenceId ?? null,
    scopeConfirmed: rejected.length === 0 && row.pending.every((item) => ['partnerRole', 'tradeSystem'].includes(item)),
    valueConfirmed, rejected, pending: row.pending, amount: valueConfirmed ? amount : null
  };
}

export function capturePublicationSource(source) {
  return {
    archiveId: source.archiveId, evidenceId: source.provenance.evidenceId, queryHash: source.request.queryHash,
    url: source.request.url, responseSha256: source.provenance.responseSha256,
    retrievedAt: source.provenance.retrievedAt, reservedAt: source.reservedAt, completedAt: source.completedAt
  };
}

function sourceFingerprint(sources) {
  return digest(Object.keys(types).map((name) => {
    const { result: { rawResponse, ...snapshot }, ...source } = sources[name];
    return [name, source, snapshot, digest(rawResponse)];
  }));
}

export function deriveSaPublication(inputs, { policy, generatedAt = new Date().toISOString() } = {}) {
  if (!permits(policy, 'derivativeAnalysis')) throw new Error('Trade terms restrict derivative analysis');
  const sources = Object.fromEntries(Object.keys(types).map((key) => [key, readPublicationSource(inputs?.[key], key)]));
  const origin = sources.oldCatalog.result.evidenceOrigin;
  if (!Object.values(sources).every((source) => source.result.evidenceOrigin === origin) ||
    new Set(Object.values(sources).map((source) => source.archiveId)).size !== 5 || !Number.isFinite(utc(generatedAt))) {
    throw new Error('Invalid release evidence scope');
  }
  if (origin === 'live' && verifiedLiveSources.get(inputs) !== sourceFingerprint(inputs)) {
    throw new Error('Live publication evidence requires verified archives and request receipts');
  }
  const before = publicationCatalog(sources.oldCatalog);
  const after = publicationCatalog(sources.newCatalog);
  const metadata = publicationNotesFor(sources.metadata, before);
  const world = reviewRecord(sources.world, before, metadata.selected);
  const china = reviewRecord(sources.china, before, metadata.selected);
  const evidence = Object.fromEntries(Object.entries(sources).map(([key, source]) => [key, capturePublicationSource(source)]));
  const chronological = [
    evidence.oldCatalog.completedAt, evidence.world.reservedAt, evidence.world.completedAt,
    evidence.china.reservedAt, evidence.china.completedAt, evidence.metadata.reservedAt,
    evidence.metadata.completedAt, evidence.newCatalog.reservedAt
  ].every((value, index, times) => index === 0 || utc(times[index - 1]) < utc(value));
  const mismatches = before && after ? [...catalogFields, ...scopeFlags].filter((field) => {
    const oldValue = before.identity[field] ?? before.flags[field];
    const newValue = after.identity[field] ?? after.flags[field];
    return oldValue != null && newValue != null && oldValue !== newValue;
  }) : [];
  const comparableCatalog = before?.complete && after?.complete &&
    digest(before.identity) === digest(after.identity) && digest(before.flags) === digest(after.flags);
  const sameDirect = world.status === 'verified' && china.status === 'verified' &&
    world.confirmedReleaseId && world.confirmedReleaseId === china.confirmedReleaseId;
  let level = 'unknown';
  if (mismatches.length) level = 'changed_catalog';
  else if (sameDirect) level = 'direct_row_release';
  else if (comparableCatalog && chronological && metadata.status === 'confirmed') level = 'observed_stable_catalog';
  const releaseEvidence = {
    level, transactionSnapshotGuaranteed: false,
    confirmedReleaseId: level === 'direct_row_release' ? world.confirmedReleaseId : null,
    changedFields: mismatches, chronological, oldCatalogEvidenceId: before?.evidenceId ?? null,
    newCatalogEvidenceId: after?.evidenceId ?? null,
    metadataEvidenceId: metadata.selected?.evidenceId ?? null,
    catalogWindowMs: utc(evidence.newCatalog.retrievedAt) - utc(evidence.oldCatalog.retrievedAt),
    captures: { oldCatalog: evidence.oldCatalog, world: evidence.world, china: evidence.china, newCatalog: evidence.newCatalog },
    limitations: level === 'observed_stable_catalog' ? ['NO_UPSTREAM_ROW_SNAPSHOT_GUARANTEE'] : []
  };
  const metric = (record, algorithm) => record.amount
    ? { status: 'available', amount: record.amount, algorithm, archiveId: record.archiveId,
        releaseEvidenceLevel: level, metadataEvidenceId: metadata.selected.evidenceId }
    : unavailable('UNVERIFIED_SCOPE_OR_VALUATION');
  const annualImport = metric(world, 'sa-world-release-review-v1');
  const chinaImport = metric(china, 'sa-china-release-review-v1');
  const chinaShare = share(world, china, releaseEvidence);
  return {
    schemaVersion, generatedAt, country: 'SA', period: '2024', evidenceOrigin: origin, scope: profile.scope,
    usage: 'internal_research', evidence, metadata, catalogs: { before, after },
    records: { world, china }, releaseEvidence, metrics: { annualImport, chinaImport, chinaShare }
  };
}

function share(world, china, releaseEvidence) {
  const { level } = releaseEvidence;
  if (level === 'changed_catalog') return unavailable('CHANGED_CATALOG');
  if (!world.amount || !china.amount) return unavailable('UNVERIFIED_SCOPE_OR_VALUATION');
  if (!comparableTradeRows(world, china) || world.amount.currency !== china.amount.currency ||
    world.amount.valuation !== china.amount.valuation) return unavailable('DIMENSION_OR_VALUATION_MISMATCH');
  if (!['direct_row_release', 'observed_stable_catalog'].includes(level)) return unavailable('RELEASE_NOT_COMPARABLE');
  if (compareDecimals(world.amount.value, '0') <= 0) return unavailable('ZERO_DENOMINATOR');
  if (compareDecimals(china.amount.value, world.amount.value) > 0) return unavailable('NUMERATOR_EXCEEDS_WORLD');
  return {
    status: level === 'observed_stable_catalog' ? 'available_with_limitations' : 'available',
    value: percentage(china.amount.value, world.amount.value), unit: 'percent',
    numerator: china.amount, denominator: world.amount, releaseEvidence,
    confirmedReleaseId: releaseEvidence.confirmedReleaseId,
    algorithm: 'sa-china-per-world-half-even-2-v2'
  };
}

export async function loadSaPublicationSources({ originalDirectory, supplementDirectory, planSha256, policy }) {
  const updated = await verifyTradePlan(supplementDirectory, planSha256);
  const { plan } = updated;
  if (plan.schemaVersion !== 'trade-sa-publication-plan-v1' || !updated.executionStarted || updated.unconfirmed !== 0) {
    throw new Error('Invalid supplemental publication execution');
  }
  const read = async (directory, filename) => JSON.parse(await fs.readFile(path.join(directory, filename)));
  const original = await verifyTradePlan(originalDirectory, plan.frozenEvidence.planSha256);
  const summary = await read(supplementDirectory, 'run-summary.audit.json');
  const authorization = await read(supplementDirectory, 'authorization.audit.json');
  if (original.plan.schemaVersion !== 'trade-statistics-plan-v1' || !original.executionStarted || original.unconfirmed !== 0 ||
    original.plan.runId !== plan.frozenEvidence.runId ||
    summary.runId !== plan.runId || summary.planSha256 !== planSha256 ||
    authorization.runId !== plan.runId || authorization.planSha256 !== planSha256 ||
    authorization.runnerSha256 !== plan.runnerSha256 || authorization.authorizationSha256 !== plan.authorizationSha256) {
    throw new Error('Publication evidence is not bound to the execution plan');
  }
  const sources = {};
  for (const [name, directory, execution, number] of [
    ['oldCatalog', originalDirectory, original, 2], ['world', originalDirectory, original, 5],
    ['china', originalDirectory, original, 6], ['metadata', supplementDirectory, updated, 1],
    ['newCatalog', supplementDirectory, updated, 2]
  ]) {
    const ref = plan.frozenEvidence.archives[name] ?? summary.rows.find((row) => row.number === number);
    if (!ref?.archiveId) throw new Error('Publication archive unavailable: ' + name);
    const repo = new StatisticsRepository({ directory, evidenceOrigin: 'live' });
    const archive = await repo.read(ref.archiveId, { policy, use: 'derivativeAnalysis', includeRaw: true });
    const reserved = await read(directory, 'request-' + number + '.reserved.json');
    const receipt = await read(directory, 'request-' + number + '.result.json');
    if (receipt.httpStatus !== 200 || receipt.transportAttempts !== 1 ||
      receipt.queryHash !== execution.plan.requests[number - 1].queryHash ||
      receipt.queryHash !== archive.request.queryHash || receipt.responseSha256 !== ref.responseSha256 ||
      receipt.responseSha256 !== archive.provenance.responseSha256) {
      throw new Error('Publication archive does not match a completed authorized request');
    }
    sources[name] = { archiveId: ref.archiveId, result: archive, reservedAt: reserved.reservedAt, completedAt: receipt.completedAt };
  }
  verifiedLiveSources.set(sources, sourceFingerprint(sources));
  return sources;
}
