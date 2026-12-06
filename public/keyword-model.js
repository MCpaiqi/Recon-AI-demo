function cleanText(value) {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
}

function uniqueStrings(value, limit = 12) {
  const items = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[,;\n]/) : [];
  const seen = new Set();
  return items.map(cleanText).filter((item) => {
    const key = item.toLowerCase();
    if (!item || !/[\p{L}\p{N}]/u.test(item) || /[\u3400-\u9fff]/.test(item) || seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, limit);
}

function normalizeConfidence(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.max(0, Math.min(1, value > 1 ? value / 100 : value));
  const normalized = cleanText(value).toLowerCase();
  if (['high', '高', '高置信'].includes(normalized)) return 0.9;
  if (['medium', '中', '中等', '中置信'].includes(normalized)) return 0.65;
  if (['low', '低', '低置信'].includes(normalized)) return 0.35;
  return 0.5;
}

function normalizeHsCodes(value) {
  const items = Array.isArray(value) ? value : value ? [value] : [];
  const seen = new Set();
  return items.map((item) => {
    const source = typeof item === 'object' && item ? item : { code: item };
    const code = cleanText(source.code || source.hsCode || source.hs_code).replace(/\D/g, '').slice(0, 10);
    return {
      code,
      description: cleanText(source.description || source.label || source.name) || 'Classification requires product verification',
      confidence: normalizeConfidence(source.confidence ?? source.score),
      note: cleanText(source.note || source.reason || source.rationale)
    };
  }).filter((item) => {
    if (item.code.length < 4 || seen.has(item.code)) return false;
    seen.add(item.code);
    return true;
  }).slice(0, 5);
}

export function normalizeKeywordPlan(value) {
  if (!value || typeof value !== 'object') return null;
  const primaryKeywords = uniqueStrings(value.primaryKeywords || value.primary_keywords || value.keywords, 10);
  const longTailKeywords = uniqueStrings(value.longTailKeywords || value.long_tail_keywords || value.longTail, 12);
  const buyerIntentKeywords = uniqueStrings(value.buyerIntentKeywords || value.buyer_keywords || value.buyerKeywords || value.purchaseKeywords, 12);
  const hsCodes = normalizeHsCodes(value.hsCodes || value.hs_codes || value.hsCode || value.hs_code);
  if (!primaryKeywords.length) return null;
  return {
    productName: cleanText(value.productName || value.product_name || value.product),
    primaryKeywords,
    longTailKeywords,
    buyerIntentKeywords,
    hsCodes,
    rationale: cleanText(value.rationale || value.summary || value.classificationNote)
  };
}
