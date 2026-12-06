const excludedDomains = [
  'linkedin.com', 'facebook.com', 'instagram.com', 'youtube.com', 'tiktok.com',
  'alibaba.com', 'made-in-china.com', 'globalsources.com', 'yellowpages.com',
  'kompass.com', 'indiamart.com', 'tradeindia.com'
];

const companyNoise = new Set(['co', 'company', 'corp', 'corporation', 'inc', 'ltd', 'limited', 'llc', 'jsc', 'group', 'the']);
const articleIndicators = new Set(['blog', 'guide', 'insight', 'insights', 'market', 'news', 'report', 'reports', 'trend', 'trends', 'review']);

export function assessCompanyWebsite(url, companyName, sources = []) {
  if (!canBeCompanyWebsite(url) || sources.some((source) => source.sourceType === 'b2b_directory')) {
    return { isLikelyOfficial: false, confidence: 0 };
  }
  const hostname = url.hostname.toLowerCase().replace(/^www\./, '');
  const nameTokens = tokens(companyName).filter((token) => !companyNoise.has(token));
  const contentIndicators = nameTokens.filter((token) => articleIndicators.has(token)).length;
  if (!nameTokens.length || contentIndicators >= 2) return { isLikelyOfficial: false, confidence: 0.1 };
  const domainTokens = tokens(hostname.split('.')[0]);
  const joinedName = nameTokens.join('');
  const joinedDomain = domainTokens.join('');
  const overlap = domainTokens.filter((token) => nameTokens.includes(token)).length;
  const confidence = joinedName.includes(joinedDomain) || joinedDomain.includes(joinedName)
    ? 0.9
    : Math.min(0.8, overlap / Math.max(1, domainTokens.length));
  return { isLikelyOfficial: confidence >= 0.6, confidence };
}

export function canBeCompanyWebsite(url) {
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) return false;
  const host = url.hostname.toLowerCase();
  return !excludedDomains.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

function tokens(value) {
  return String(value || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

