import { describeDataset, digest, maxRecords, scope } from './contract.js';
import { decimal, numberText, parseTradeJson } from './decimal.js';

const dataset = describeDataset();
const classificationVersions = Object.freeze({ H5: 'HS 2017', H6: 'HS 2022' });
const rowDimensions = [
  'typeCode', 'freqCode', 'period', 'reporterCode', 'partnerCode',
  'flowCode', 'cmdCode', 'partner2Code', 'customsCode', 'motCode'
];
const sliceFields = [...rowDimensions, 'mosCode', 'refYear', 'recordNature', 'convertedClassification'];
const measureFields = {
  primaryValue: { kind: 'money', valuation: 'unknown' },
  cifvalue: { kind: 'money', valuation: 'CIF' },
  fobvalue: { kind: 'money', valuation: 'FOB' },
  qty: { kind: 'quantity', unit: 'qtyUnitCode', estimate: 'isQtyEstimated' },
  altQty: { kind: 'quantity', unit: 'altQtyUnitCode', estimate: 'isAltQtyEstimated' },
  netWgt: { kind: 'weight', estimate: 'isNetWgtEstimated' },
  grossWgt: { kind: 'weight', estimate: 'isGrossWgtEstimated' }
};

function code(value, pattern) {
  const text = numberText(value) ?? (typeof value === 'string' ? value : null);
  return text && pattern.test(text) && !/[\r\n]/.test(text) ? text : null;
}

function flag(value) {
  return typeof value === 'boolean' ? value : null;
}

function timestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,7})?(?:Z|[+-]\d\d:\d\d)?$/.test(value) ||
      /[\r\n]/.test(value) || !Number.isFinite(Date.parse(value))) return null;
  // The catalog may omit the zone. Preserve its literal instead of assigning a local zone.
  return value;
}

function identifier(value) {
  return code(value, /^(0|[1-9][0-9]{0,31})$/);
}

function releaseFields(row, signedChecksum) {
  return {
    datasetCode: identifier(row.datasetCode),
    datasetChecksum: signedChecksum ? code(row.datasetChecksum, /^(?:0|-?[1-9][0-9]{0,31})$/) :
      identifier(row.datasetChecksum),
    firstReleased: timestamp(row.firstReleased),
    lastReleased: timestamp(row.lastReleased)
  };
}

function basicDimensions(row) {
  return {
    typeCode: code(row.typeCode, /^[CS]$/),
    freqCode: code(row.freqCode, /^[AM]$/),
    reporterCode: identifier(row.reporterCode),
    period: code(row.period, /^\d{4,6}$/),
    classificationCode: code(row.classificationCode, /^H[0-9]$/),
    classificationSearchCode: code(row.classificationSearchCode, /^HS$/),
    isOriginalClassification: flag(row.isOriginalClassification)
  };
}

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && numberText(value) === null;
}

export function auditEnvelope(bytes, limit = maxRecords) {
  const envelope = parseTradeJson(bytes);
  if (!object(envelope)) throw new SyntaxError('Invalid trade envelope');
  const businessError = (Object.hasOwn(envelope, 'statusCode') && identifier(envelope.statusCode) !== '200') || ['error', 'errors'].some((field) =>
    Object.hasOwn(envelope, field) && envelope[field] !== '' && envelope[field] !== null
  );
  if (businessError) return { businessError: true };
  if (!Array.isArray(envelope.data)) throw new SyntaxError('Missing trade data array');
  const sourceCount = identifier(envelope.count);
  const observedRows = envelope.data.length;
  const anomalies = [];
  if (Object.hasOwn(envelope, 'count') && sourceCount === null) anomalies.push('invalid_count');
  if (sourceCount !== null && BigInt(sourceCount) !== BigInt(observedRows)) anomalies.push('count_mismatch');
  const paginationIndicated = envelope.hasMore === true ||
    ['next', 'nextLink', 'nextPage', 'nextCursor', '@odata.nextLink'].some((key) =>
      Object.hasOwn(envelope, key) && envelope[key] !== null && envelope[key] !== '');
  const boundReached = observedRows >= limit || (sourceCount !== null && BigInt(sourceCount) >= BigInt(limit));
  if (paginationIndicated) anomalies.push('pagination_indicated');
  return {
    data: envelope.data, sourceCount, observedRows, paginationIndicated, boundReached, anomalies,
    declaredPartitionRows: null,
    partitionCoverage: observedRows && (paginationIndicated || boundReached ||
      (sourceCount !== null && BigInt(sourceCount) > BigInt(observedRows))) ? 'partial' : 'unknown'
  };
}

function scopedCatalogRow(row, query) {
  return row.typeCode === query.typeCode && row.freqCode === query.freqCode &&
    row.reporterCode === query.reporterCode && row.period === query.period &&
    row.classificationSearchCode === query.classificationSearchCode &&
    Object.hasOwn(classificationVersions, row.classificationCode) && row.isOriginalClassification === true;
}

export function normalizeAvailability(rows, request, provenance, coverage, { signedChecksum = true } = {}) {
  const entries = rows.flatMap((row, index) => object(row) ? [{
    ...basicDimensions(row), ...releaseFields(row, signedChecksum),
    datasetRows: identifier(row.totalRecords),
    location: '/data/' + index, evidenceId: digest([provenance.evidenceId, index])
  }] : []);
  const matches = entries.filter((row) => scopedCatalogRow(row, request.query) &&
    row.datasetCode && row.lastReleased);
  const distinct = new Set(matches.map((row) => digest([row.datasetCode, row.classificationCode, row.lastReleased, row.datasetChecksum])));
  const usable = distinct.size === 1 && coverage.anomalies.length === 0 && !coverage.boundReached;
  return {
    entries,
    availabilityVerification: usable ? 'available' : rows.length ? 'unconfirmed' : 'empty',
    release: usable ? matches[0] : null
  };
}

// Publication notes are a separate official metadata source. This parser does not obtain them.
export function parsePublicationNotes(bytes, availability) {
  const release = availability?.release;
  if (!release || availability.availabilityVerification !== 'available') return null;
  const parsed = auditEnvelope(bytes);
  if (parsed.businessError || parsed.anomalies.length || parsed.boundReached) return null;
  const matching = parsed.data.flatMap((datasetRow) => object(datasetRow) &&
    identifier(datasetRow.datasetCode) === release.datasetCode && Array.isArray(datasetRow.notes) ? datasetRow.notes : []);
  const notes = matching.filter((note) => object(note) && identifier(note.datasetCode) === release.datasetCode &&
    identifier(note.reporterCode) === release.reporterCode && identifier(note.period) === release.period &&
    note.typeCode === release.typeCode && note.freqCode === release.freqCode &&
    note.classificationCode === release.classificationCode &&
    timestamp(note.publicationDate)?.slice(0, 10) === release.lastReleased.slice(0, 10));
  if (notes.length !== 1) return null;
  const [note] = notes;
  const tradeSystem = { General: 'general', Special: 'special' }[code(note.tradeSystem, /^(General|Special)$/)];
  const partnerRole = { Origin: 'origin', Consignment: 'consignment' }[code(note.importPartnerCountry, /^(Origin|Consignment)$/)];
  const importValuation = code(note.importValuation, /^(CIF|FOB)$/);
  if (typeof tradeSystem !== 'string' || typeof partnerRole !== 'string' || importValuation === null) return null;
  const responseSha256 = digest(bytes);
  return {
    tradeSystem, partnerRole, importValuation, datasetCode: release.datasetCode,
    classificationCode: release.classificationCode, reporterCode: release.reporterCode, period: release.period,
    publicationDate: note.publicationDate, releaseDate: release.lastReleased, sourceUrl: dataset.metadataUrl, responseSha256,
    evidenceId: digest([dataset.metadataUrl, responseSha256])
  };
}

function measuresFor(row, evidenceId) {
  const values = Object.fromEntries(Object.entries(measureFields).map(([field, spec]) => {
    const raw = numberText(row[field]) ?? (typeof row[field] === 'string' ? row[field] : null);
    const parsed = decimal(raw);
    const estimated = flag(row[spec.estimate]);
    const unitCode = spec.unit ? code(row[spec.unit], /^(?:-1|[0-9]{1,4})$/) : null;
    const usableUnit = spec.kind !== 'quantity' || (unitCode !== null && Number(unitCode) > 0);
    let availability = 'present';
    if (row.isSuppressed === true) availability = 'suppressed';
    else if (row[field] == null || raw === '') availability = 'missing';
    else if (parsed === null || parsed.startsWith('-')) availability = 'invalid';
    else if (parsed === '0' || !usableUnit) availability = 'unknown';
    return [field, {
      kind: spec.kind, valuation: spec.valuation ?? null, currency: spec.kind === 'money' ? dataset.currency : null,
      unit: spec.kind === 'weight' ? 'kg' : unitCode,
      estimated: estimated === null ? 'unknown' : estimated ? 'yes' : 'no',
      rawType: !Object.hasOwn(row, field) ? 'absent' : row[field] === null ? 'null' : numberText(row[field]) !== null ? 'number' : typeof row[field],
      rawLiteral: raw === '' || (raw !== null && raw.length <= 140 && /^-?[0-9.eE+-]+$/.test(raw)) ? raw : null,
      value: availability === 'present' ? parsed : null, availability, evidenceId: digest([evidenceId, field]), field
    }];
  }));
  const { primaryValue, cifvalue, fobvalue } = values;
  if (primaryValue.availability === 'unknown' && decimal(primaryValue.rawLiteral) === '0' &&
      [cifvalue, fobvalue].every((measure) => measure.availability === 'missing' ||
        (measure.availability === 'unknown' && decimal(measure.rawLiteral) === '0'))) {
    primaryValue.availability = 'confirmed_zero';
    primaryValue.value = '0';
  }
  for (const measure of [cifvalue, fobvalue]) {
    if (measure.availability === 'unknown' && decimal(measure.rawLiteral) === '0' &&
        primaryValue.availability === 'confirmed_zero') {
      measure.availability = 'confirmed_zero';
      measure.value = '0';
    }
  }
  if (primaryValue.value !== null) {
    if (primaryValue.value === cifvalue.value && primaryValue.value !== '0') primaryValue.valuation = 'CIF';
    else if (primaryValue.value === fobvalue.value && primaryValue.value !== '0' &&
      cifvalue.availability !== 'present') primaryValue.valuation = 'FOB';
  }
  return values;
}

export function matchesRequestedSlice(record) {
  return record.dimensions.aggrLevel === '6' &&
    sliceFields.every((field) => !record.rejected.includes(field) && !record.pending.includes(field));
}

export function normalizeRecord(row, index, request, provenance, release, notes, { signedChecksum = true } = {}) {
  if (!object(row)) return { rejected: ['invalid_row'], location: '/data/' + index };
  const dimensions = {
    ...basicDimensions(row),
    partnerCode: code(row.partnerCode, /^-?\d{1,6}$/), flowCode: code(row.flowCode, /^[A-Z]{1,4}$/),
    cmdCode: code(row.cmdCode, /^[0-9]{2,12}$/), partner2Code: code(row.partner2Code, /^-?\d{1,6}$/),
    customsCode: code(row.customsCode, /^(?:C\d\d|-1)$/), motCode: code(row.motCode, /^-?\d{1,6}$/), mosCode: code(row.mosCode, /^-?\d{1,6}$/),
    aggrLevel: identifier(row.aggrLevel),
    recordNature: row.isMirror === true ? 'mirror' : 'reported'
  };
  const { partnerMode, partnerCodes } = request.query;
  const rejected = rowDimensions.filter((field) => {
    if (dimensions[field] === null) return false;
    if (field !== 'partnerCode' || !partnerMode) return dimensions[field] !== request.query[field];
    return partnerMode === 'all_detail' ? !/^(0|[1-9][0-9]{0,5})$/.test(dimensions.partnerCode) :
      !partnerCodes.includes(dimensions.partnerCode);
  });
  const pending = rowDimensions.filter((field) => dimensions[field] === null);
  if (dimensions.aggrLevel !== null && dimensions.aggrLevel !== '6') rejected.push('aggrLevel');
  if (dimensions.mosCode !== null && dimensions.mosCode !== '0') rejected.push('mosCode');
  if (dimensions.mosCode === null) pending.push('mosCode');
  if (dimensions.recordNature === 'mirror') rejected.push('recordNature');
  if (dimensions.isOriginalClassification === false) rejected.push('convertedClassification');
  if (dimensions.isOriginalClassification === null) pending.push('isOriginalClassification');
  if (dimensions.classificationSearchCode === null) pending.push('classificationSearchCode');
  if (!Object.hasOwn(classificationVersions, dimensions.classificationCode)) pending.push('classificationVersion');
  if (row.refYear != null && identifier(row.refYear) !== request.query.period) rejected.push('refYear');

  const actualRelease = releaseFields(row, signedChecksum);
  const releaseApplies = release && release.classificationCode === dimensions.classificationCode &&
    release.reporterCode === dimensions.reporterCode && release.period === dimensions.period &&
    dimensions.isOriginalClassification === true;
  if (releaseApplies && actualRelease.datasetCode && actualRelease.datasetCode !== release.datasetCode) rejected.push('datasetCode');
  if (releaseApplies && actualRelease.datasetChecksum && release.datasetChecksum &&
      actualRelease.datasetChecksum !== release.datasetChecksum) rejected.push('datasetChecksum');
  if (releaseApplies && actualRelease.lastReleased && actualRelease.lastReleased !== release.lastReleased) rejected.push('releaseDate');

  const notesApply = releaseApplies && notes && notes.datasetCode === release.datasetCode &&
    notes.classificationCode === dimensions.classificationCode && notes.reporterCode === dimensions.reporterCode &&
    notes.period === dimensions.period && notes.releaseDate === release.lastReleased;
  dimensions.tradeSystem = notesApply ? notes.tradeSystem : null;
  dimensions.partnerRole = notesApply ? notes.partnerRole : null;
  if (!dimensions.partnerRole) pending.push('partnerRole');
  if (!dimensions.tradeSystem) pending.push('tradeSystem');
  const releaseConfirmed = releaseApplies && actualRelease.datasetCode === release.datasetCode &&
    (actualRelease.lastReleased === release.lastReleased ||
      (actualRelease.datasetChecksum !== null && actualRelease.datasetChecksum === release.datasetChecksum));
  const evidenceId = digest([provenance.evidenceId, index]);
  const measures = measuresFor(row, evidenceId);
  const statisticalValuation = notesApply ? notes.importValuation : null;
  if (statisticalValuation && measures.primaryValue.valuation === 'unknown' &&
    measures.primaryValue.availability === 'confirmed_zero') measures.primaryValue.valuation = statisticalValuation;
  const quality = { isReported: flag(row.isReported), isAggregate: flag(row.isAggregate), isLeaf: flag(row.isLeaf) };
  const logicalKey = digest([dataset.datasetId, dimensions]);
  const normalizedValues = Object.entries(measures).map(([field, value]) => [
    field, value.value, value.unit, value.currency, value.valuation, value.availability, value.estimated
  ]);
  const recordVersionId = digest([logicalKey, actualRelease, statisticalValuation, normalizedValues, quality]);
  return {
    datasetId: dataset.datasetId, scope: {
      ...scope, classificationVersion: classificationVersions[dimensions.classificationCode] ?? null
    },
    dimensions, actualRelease, statisticalValuation,
    candidateReleaseEvidenceId: releaseApplies ? release.evidenceId : null,
    publicationNotesEvidenceId: notesApply ? notes.evidenceId : null,
    confirmedReleaseId: releaseConfirmed ? digest([dataset.datasetId, release.datasetCode, release.lastReleased, release.datasetChecksum]) : null,
    logicalKey, recordVersionId, evidenceId, location: '/data/' + index, quality, measures, rejected, pending,
    verification: rejected.length ? 'rejected' : pending.length ? 'unconfirmed' : 'verified'
  };
}
