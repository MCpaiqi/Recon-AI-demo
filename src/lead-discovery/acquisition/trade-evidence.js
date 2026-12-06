import crypto from 'node:crypto';

export function createTradeEvidence(record, providerMetadata = {}) {
  if (!record?.importerName) return null;
  const identity = [
    providerMetadata.provider,
    record.sourceRecordId,
    record.importerName,
    record.hsCode,
    record.shipmentDate,
    record.sourceUrl
  ].map((value) => String(value || '')).join('|');
  return {
    id: `trade_${crypto.createHash('sha256').update(identity).digest('hex').slice(0, 24)}`,
    type: 'import_activity',
    companyName: record.importerName,
    hsCode: record.hsCode || '',
    productDescription: record.productDescription || '',
    shipmentDate: record.shipmentDate || null,
    shipmentCount: record.shipmentCount ?? null,
    supplierCount: record.supplierCount ?? null,
    value: record.value ?? null,
    currency: record.currency || null,
    source: record.source || providerMetadata.provider || '',
    sourceType: 'trade_data',
    providerSourceType: providerMetadata.sourceType || '',
    sourceRecordId: record.sourceRecordId || null,
    sourceUrl: record.sourceUrl || null,
    retrievedAt: record.retrievedAt || new Date().toISOString(),
    confidence: normalizeRatio(providerMetadata.reliability)
  };
}

export function createTradeEvidenceSet(records, providerMetadata = {}) {
  return (Array.isArray(records) ? records : [])
    .map((record) => createTradeEvidence(record, providerMetadata))
    .filter(Boolean);
}

function normalizeRatio(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.min(1, number)) : 0;
}
