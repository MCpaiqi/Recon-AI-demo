const emptyValues = new Set(['', 'n/a', 'na', 'none', 'null', 'unknown', '未知', '未公开', '无']);

function cleanText(value, fallback = '') {
  if (typeof value !== 'string') return fallback;
  const cleaned = value.trim();
  return emptyValues.has(cleaned.toLowerCase()) ? fallback : cleaned;
}

function cleanUrl(value) {
  const cleaned = cleanText(value);
  if (!cleaned) return null;
  const candidate = /^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned.replace(/^\/+/, '')}`;
  try {
    const url = new URL(candidate);
    return ['http:', 'https:'].includes(url.protocol) && url.hostname.includes('.') ? url.href : null;
  } catch {
    return null;
  }
}

function cleanEmail(value) {
  const cleaned = cleanText(value).toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleaned) ? cleaned : null;
}

function cleanPhone(value) {
  const cleaned = cleanText(value);
  const digits = cleaned.replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 16 ? cleaned : null;
}

export function normalizeProspect(item, index = 0) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
  const name = cleanText(item.name) || cleanText(item.companyName) || cleanText(item.company);
  if (!name) return null;
  const website = cleanUrl(item.website || item.officialWebsite || item.url || item.domain);
  const linkedin = cleanUrl(item.linkedin || item.linkedinUrl || item.linkedIn);
  const whatsapp = cleanPhone(item.whatsapp || item.whatsappPhone || item.phone);
  const email = cleanEmail(item.email || item.businessEmail || item.contactEmail);
  const fitScore = Math.max(0, Math.min(100, Number(item.fitScore ?? item.score) || 0));
  const qualificationTier = ['verified', 'probable', 'exploratory'].includes(item.qualificationTier)
    ? item.qualificationTier
    : 'exploratory';
  return {
    ...item,
    name,
    type: cleanText(item.type, '潜在客户'),
    market: cleanText(item.market, '目标市场'),
    website,
    linkedin,
    whatsapp,
    email,
    fitScore,
    qualificationTier,
    signal: cleanText(item.signal, '正在关注相关品类机会'),
    reason: cleanText(item.reason, '与目标客户画像和产品方向匹配'),
    nextAction: cleanText(item.nextAction, '核验公开信息后发送定制化选品卡'),
    channel: cleanText(item.channel, '采购 / 品类团队'),
    description: cleanText(item.description),
    country: cleanText(item.country),
    headquarters: cleanText(item.headquarters),
    contactStatus: cleanText(item.contactStatus, linkedin || whatsapp || email ? '待核验' : '未发现公开联系方式'),
    sourceNotes: cleanText(item.sourceNotes),
    color: ['lime', 'cyan', 'amber', 'violet', 'rose'].includes(item.color) ? item.color : ['lime', 'cyan', 'amber', 'violet', 'rose'][index % 5]
  };
}

export function normalizeProspects(result) {
  const items = Array.isArray(result) ? result : result?.items;
  if (!Array.isArray(items)) return null;
  const normalized = items.map(normalizeProspect).filter(Boolean);
  return normalized.length ? normalized : null;
}

export function normalizeProspectDetails(result, base = {}) {
  const details = result?.details || result;
  return normalizeProspect({ ...base, ...(details && typeof details === 'object' ? details : {}) });
}
