import crypto from 'node:crypto';

export const HS_EVIDENCE_TYPES = Object.freeze([
  'tariff_database',
  'country_mapping',
  'product_description',
  'llm',
  'manual'
]);

const evidenceTypes = new Set(HS_EVIDENCE_TYPES);

export function createHsEvidence(value, options = {}) {
  const type = cleanText(value?.type);
  if (!evidenceTypes.has(type)) throw new Error(`Invalid HS evidence type: ${type || 'missing'}`);
  const source = cleanText(value?.source);
  if (!source) throw new Error('HS evidence source is required');
  const retrievedAt = normalizeTimestamp(value?.retrievedAt, options.now);
  return {
    id: cleanText(value?.id) || crypto.randomUUID(),
    type,
    source,
    sourceUrl: normalizeUrl(value?.sourceUrl),
    retrievedAt,
    description: cleanText(value?.description),
    confidence: normalizeConfidence(value?.confidence)
  };
}

export function evidenceReliability(evidence) {
  const reliability = {
    tariff_database: 0.95,
    manual: 0.9,
    country_mapping: 0.65,
    product_description: 0.55,
    llm: 0.45
  }[evidence?.type] || 0;
  return reliability * normalizeConfidence(evidence?.confidence);
}

function normalizeTimestamp(value, now) {
  const date = value ? new Date(value) : now instanceof Date ? now : new Date();
  if (Number.isNaN(date.getTime())) throw new Error('Invalid HS evidence retrievedAt');
  return date.toISOString();
}

function normalizeUrl(value) {
  const url = cleanText(value);
  if (!url) return '';
  try {
    const parsed = new URL(url);
    return ['http:', 'https:'].includes(parsed.protocol) ? parsed.href : '';
  } catch {
    return '';
  }
}

function normalizeConfidence(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.max(0, Math.min(1, number > 1 ? number / 100 : number));
}

function cleanText(value) {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
}
