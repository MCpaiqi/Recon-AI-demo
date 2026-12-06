import { createHsEvidence } from './hs-evidence.js';

export async function classifyGlobalHs(productConcept, suppliedHsCode, aiProvider) {
  return (await classifyGlobalHsWithEvidence(productConcept, suppliedHsCode, aiProvider)).candidates;
}

export async function classifyGlobalHsWithEvidence(productConcept, suppliedHsCode, aiProvider, options = {}) {
  const supplied = normalizeHsCode(suppliedHsCode);
  const generated = await aiProvider.generateJson({
    task: 'global_hs_candidates',
    input: { productConcept, suppliedHsCode: supplied || null }
  });
  const candidates = Array.isArray(generated) ? generated : generated?.candidates;
  const evidence = [];
  const normalized = (Array.isArray(candidates) ? candidates : []).map((candidate) => {
    const normalizedCandidate = normalizeCandidate(candidate);
    if (!normalizedCandidate) return null;
    const item = createHsEvidence({
      type: options.generatedEvidenceType === 'product_description' ? 'product_description' : 'llm',
      source: normalizedCandidate.source,
      sourceUrl: cleanText(candidate?.sourceUrl),
      description: normalizedCandidate.reason,
      confidence: normalizedCandidate.confidence
    }, options);
    evidence.push(item);
    return { ...normalizedCandidate, evidenceIds: [item.id] };
  }).filter(Boolean);
  const suppliedGlobalHs6 = supplied.length >= 6 ? supplied.slice(0, 6) : '';
  if (suppliedGlobalHs6 && !normalized.some((candidate) => candidate.code === suppliedGlobalHs6)) {
    const reason = `Derived from user-supplied code ${supplied} and requires classification review.`;
    const item = createHsEvidence({
      type: 'manual',
      source: 'user_input',
      description: reason,
      confidence: 0.5
    }, options);
    evidence.push(item);
    normalized.unshift({
      code: suppliedGlobalHs6,
      level: 'HS6',
      country: null,
      description: 'Global HS6 derived from user supplied code',
      confidence: 0.5,
      reason,
      source: 'user_input',
      evidenceIds: [item.id]
    });
  }
  return { candidates: normalized, evidence };
}

function normalizeCandidate(value) {
  const code = normalizeHsCode(value?.code);
  const reason = cleanText(value?.reason);
  if (code.length !== 6 || !reason) return null;
  return {
    code,
    level: 'HS6',
    country: null,
    description: cleanText(value.description),
    confidence: normalizeConfidence(value.confidence),
    reason,
    source: cleanText(value.source) || 'ai_assisted_classification'
  };
}

function normalizeHsCode(value) {
  return String(value || '').replace(/\D/g, '').slice(0, 10);
}

function normalizeConfidence(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.max(0, Math.min(1, number > 1 ? number / 100 : number));
}

function cleanText(value) {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
}
