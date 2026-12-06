export function identifyCompanyName({ html, searchTitle, website } = {}) {
  for (const match of String(html || '').matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const names = [];
      walkJson(JSON.parse(decodeEntities(match[1])), (value) => {
        const types = Array.isArray(value?.['@type']) ? value['@type'] : [value?.['@type']];
        if (types.some((type) => ['Organization', 'Corporation', 'LocalBusiness'].includes(type))) {
          const name = cleanText(value?.name);
          if (name) names.push(name);
        }
      });
      if (names.length) return { name: names[0], confidence: 1, source: 'structured_data' };
    } catch { /* Ignore malformed structured data and try lower-confidence signals. */ }
  }

  const openGraphName = metaContent(html, 'og:site_name');
  if (openGraphName) return { name: openGraphName, confidence: 0.95, source: 'open_graph' };

  const footerName = footerCompanyName(html);
  if (footerName) return { name: footerName, confidence: 0.85, source: 'footer' };

  const titleName = titleCompanyName(html, searchTitle, website);
  if (titleName) return { name: titleName, confidence: 0.7, source: 'title' };

  const cleanSearchTitle = cleanText(searchTitle);
  if (cleanSearchTitle && !isNoiseName(cleanSearchTitle)) {
    return { name: cleanSearchTitle, confidence: 0.3, source: 'search_title' };
  }
  const domainName = domainCompanyName(website);
  return { name: domainName, confidence: domainName ? 0.2 : 0, source: domainName ? 'domain' : 'unavailable' };
}

function domainCompanyName(website) {
  const ignoredSubdomains = new Set(['www', 'm', 'en', 'vi', 'es', 'ar', 'shop', 'store']);
  return (website?.hostname || '').toLowerCase().split('.').find((part) => part && !ignoredSubdomains.has(part)) || '';
}

function titleCompanyName(html, searchTitle, website) {
  const pageTitle = cleanText(String(html || '').match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1]);
  const domainToken = website?.hostname?.toLowerCase().replace(/^www\./, '').split('.')[0].replace(/[^a-z0-9]+/g, '') || '';
  const candidates = [pageTitle, cleanText(searchTitle)]
    .flatMap((value) => value.split(/\s+[|–—-]\s+/))
    .map(cleanText)
    .filter(Boolean);
  let best = null;
  for (const candidate of candidates) {
    const normalized = candidate.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    const compact = normalized.replace(/[^a-z0-9]+/g, '');
    let score = 0;
    if (/\b(?:company|co\.?|ltd\.?|limited|jsc|corp\.?|corporation|inc\.?|llc|group|technology)\b/i.test(candidate)) score += 4;
    if (/\b(?:công ty|cổ phần|tnhh)\b/i.test(candidate)) score += 4;
    if (domainToken.length >= 4 && (compact.includes(domainToken) || domainToken.includes(compact))) score += 3;
    if (isNoiseName(candidate)) score -= 10;
    if (!best || score > best.score) best = { candidate, score };
  }
  return best?.score > 0 ? best.candidate : '';
}

function isNoiseName(value) {
  return /(?:just a moment|access denied|truy cập bị chặn|price list|bảng giá|top\s*\d+|\d+\s+results?|market report|catalogue|login|sign in)/i.test(cleanText(value));
}

function footerCompanyName(html) {
  for (const match of String(html || '').matchAll(/<footer\b[^>]*>([\s\S]*?)<\/footer>/gi)) {
    const text = cleanText(match[1]);
    const copyright = text.match(/(?:©|\(c\)|copyright)\s*(?:\d{4}(?:\s*[-–]\s*\d{4})?\s*)?(.+?)(?:\.?\s+all rights|$)/i)?.[1];
    if (copyright) return cleanText(copyright).replace(/[.·|\-–—]+$/, '').trim();
  }
  return '';
}

function metaContent(html, property) {
  for (const tag of String(html || '').matchAll(/<meta\b[^>]*>/gi)) {
    const attributes = Object.fromEntries([...tag[0].matchAll(/([\w:-]+)=["']([^"']*)["']/g)].map((match) => [match[1].toLowerCase(), match[2]]));
    if ((attributes.property || attributes.name || '').toLowerCase() === property.toLowerCase()) return cleanText(attributes.content);
  }
  return '';
}

function walkJson(value, visitor) {
  if (!value || typeof value !== 'object') return;
  visitor(value);
  for (const child of Object.values(value)) {
    if (Array.isArray(child)) child.forEach((item) => walkJson(item, visitor));
    else walkJson(child, visitor);
  }
}

function cleanText(value) {
  return decodeEntities(String(value || '')).replace(/<[^>]+>/g, ' ').trim().replace(/\s+/g, ' ');
}

function decodeEntities(value) {
  return String(value || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>');
}
