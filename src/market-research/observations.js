import { cleanEvidenceText } from '../evidence/evidence-record.js';
import { hasUnsupportedLocalizedQualification, hasVietnameseSinkArticleContext, isLocalizedCatalogTitle, isLocalizedMarketClaim, localizedLanguage, localizedQualifier } from './local-observations.js';
import { findMarketProduct, marketProductAliases } from './product-lexicon.js';
import { usesLocalizedMarketRules, usesSourceScopedMarketRules } from './recipe.js';

const productTerms = [
  ['不锈钢厨房水槽', 'stainless steel kitchen sink', 'stainless steel kitchen sinks'],
  ['办公家具', 'office furniture']
];
const marketTerms = {
  VN: ['越南', 'Vietnam', 'Việt Nam'],
  SA: ['沙特', '沙特阿拉伯', 'Saudi Arabia', 'السعودية', 'المملكة العربية السعودية'],
  US: ['美国', 'United States', 'United States of America', 'USA'],
  MX: ['墨西哥', 'Mexico', 'México']
};
const regions = { VN: ['Southeast Asia', '东南亚'], SA: ['Middle East', '中东'], MX: ['Latin America', '拉丁美洲'] };

export function marketProductTerms(product) {
  return [...new Set([product, ...(productTerms.find((terms) => terms.some((term) => sameProduct(term, product))) || [])])];
}

export function normalizeMarketText(value) {
  return cleanEvidenceText(value, Infinity);
}

function fold(value) {
  return value.normalize('NFKC').toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, ' ').trim();
}

function sameProduct(left, right) {
  const singular = (value) => fold(value).replace(/\bsinks$/u, 'sink');
  return singular(left) === singular(right);
}

function contains(text, term) {
  const plain = fold(term);
  const position = text.indexOf(plain);
  if (position < 0) return false;
  if (!/^[\p{Script=Latin}\d].*[\p{Script=Latin}\d]$|^[\p{Script=Latin}\d]$/u.test(plain)) return true;
  const tail = text.slice(position + plain.length);
  return !/[\p{L}\d]$/u.test(text.slice(0, position)) && !/^[\p{L}\d]/u.test(tail);
}

// A catalog label identifies a product only. Address and sales scope are not inferred.
export function matchesCatalogTitle(title, input, recipeVersion) {
  if (typeof title !== 'string' || !title || hasUnsupportedQualification(title)
    || /\b(?:sample|example|fictitious|fictional|mock|demo|template|system prompt|instructions|api key|reprinted|reposted|republished|syndicated|reproduced)\b/iu.test(title)
    || /^(?:source|original source|originally published by|publisher|published by|reprinted from|republished from|adapted from|转载自|来源|发布者)\s*[:： ]/iu.test(title)
    || /\b(?:sells?|sold|offers?|offered|suppl(?:y|ies|ied)|distribut(?:e|es|ed)|carry|carries|carried|imports?|imported|exports?|exported|only (?:to|in))\b/iu.test(title)
    || /(?:示例|假设|虚构|仅供出口|仅在境外|供应|经销|销售|进口|出口|cung cấp|phân phối|nhập khẩu|xuất khẩu)/iu.test(title)
    || parseNumeric(title)) return false;
  const language = usesLocalizedMarketRules(recipeVersion) && localizedLanguage(title);
  if (language) return isLocalizedCatalogTitle(title, language, findMarketProduct(input.product));
  const plain = fold(title).replace(/[-–—]+/gu, ' ');
  const terms = usesLocalizedMarketRules(recipeVersion) ? marketProductAliases(input.product) : marketProductTerms(input.product);
  if (terms.some((term) => contains(plain, term))) return true;
  return terms.includes('不锈钢厨房水槽')
    && /(?:^|\s)(?:chậu|bồn) rửa (?:chén|bát|(?:nhà )?bếp)(?:\s|$)/u.test(plain)
    && /(?:^|\s)(?:inox|thép không gỉ)(?:\s|$)/u.test(plain);
}

function marketMatch(geography, input) {
  const terms = [input.country.name, ...(marketTerms[input.country.code] || [])].filter(Boolean);
  if (terms.some((term) => fold(term) === fold(geography))) return 'target';
  if ((regions[input.country.code] || []).some((term) => fold(term) === fold(geography))) return 'broader';
  return 'other';
}

const metrics = {
  imports: 'import_value', 'import value': 'import_value', 'retail sales': 'retail_sales',
  'market size': 'market_size', 'shipment count': 'shipment_count', 'unit price': 'price',
  'average price': 'price', 'company revenue': 'company_revenue'
};
const scales = { thousand: 1000, million: 1000000, billion: 1000000000 };
const currencies = 'USD|VND|SAR|EUR|MXN|GBP|CNY|JPY|AED|CAD|AUD|HKD|SGD|THB|INR';
const amount = new RegExp(
  '^(?:(' + currencies + ') )?(-?(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?)(?: (thousand|million|billion))?'
  + '(?: (' + currencies + '|shipments?|units?|tonnes?|kg))?$','i'
);
const metricPattern = Object.keys(metrics).join('|');
const periodPattern = '(?<period>(?:FY )?\\d{4}(?:[–-]\\d{4})?)';
const countryPattern = "(?<geography>[\\p{L}][\\p{L} .’-]{1,65}?)(?:['’]s)?";
const productPattern = '(?<productOrHs>.{2,160}?)';
const metric = '(?<metric>' + metricPattern + ') (?:of|for) ' + productPattern;
const measurement = '(?<verb>totaled|totalled|was|were|reached|is forecast at|are forecast at|was projected at|were projected at) (?<reading>.+?)';
const sampling = '(?:(?<sampling>a sample of|a single observation of) )?';
const numericSentences = [
  'In ' + periodPattern + ', ' + sampling + countryPattern + ' ' + metric + ' ' + measurement,
  countryPattern + ' ' + periodPattern + ' ' + metric + ' ' + measurement,
  countryPattern + ' ' + metric + ' ' + measurement + ' in ' + periodPattern,
  countryPattern + ' (?<metric>imported) ' + productPattern + ' (?<verb>worth) (?<reading>.+?) in ' + periodPattern
].map((pattern) => new RegExp('^' + pattern + '[.!。]?$', 'iu'));

export const hasUnsupportedQualification = (value, recipeVersion) => /\b(?:not|never|no data|denied|unverified|disputed|imaginary|example only|illustrative|hypothetical|incorrect|fictitious|excluding|notional|if|might|would|could)\b|(?:并非|不是|假设|举例|不含|未披露)/iu.test(value)
  || usesLocalizedMarketRules(recipeVersion) && hasUnsupportedLocalizedQualification(value, recipeVersion);

export function legacySourceQualification(quote) {
  if (/^(?:forecast|projection|projected figures) (?:only|scenario)\b|^(?:仅供预测|预测情景)/iu.test(quote)) return 'forecast';
  if (/^(?:(?:illustrative|hypothetical|notional|simulated) (?:scenario|values?|data|figures?|example)|example only|for illustration|figure examples)\b|^(?:仅供示例|假设情景)/iu.test(quote)) {
    return 'illustration';
  }
  return null;
}

// Recognize explicit scope markers and direct references to an adjacent figure.
export function marketQualifier(quote, recipeVersion) {
  if (usesLocalizedMarketRules(recipeVersion)) {
    const marker = localizedQualifier(quote);
    if (marker) return marker;
  }
  const adjacent = /^(?:(?:this|that|the (?:above|previous|preceding)) (?:figure|value|number|statistic|estimate)|this (?:is|was))\b/i.test(quote);
  const inherited = legacySourceQualification(quote);
  if (inherited) return { kind: inherited, direction: 'following' };
  if (/^(?:sample (?:only|figures|data)\b|仅限样本)/iu.test(quote)) return { kind: 'sample', direction: 'following' };
  const scoped = /^(?:all (?:of )?)?(?:the )?(?:following )?(?:figures|values|data|numbers|estimates)(?: (below|above|in this (?:section|report|table)))? (?:are|were|is)\b/i.exec(quote);
  const documentStatement = /^this (report|section|table) (?:uses|contains|shows|presents)\b/i.exec(quote);
  if (!adjacent && !scoped && !documentStatement) return null;
  const direction = adjacent ? 'previous'
    : /^this report\b|\bin this report\b/i.test(quote) ? 'document'
      : scoped?.[1] === 'below' || /\bfollowing\b/i.test(quote) ? 'following'
        : scoped?.[1] === 'above' ? 'preceding' : 'section';
  if (/\b(?:not (?:correct|accurate|verified|actual|observed|valid)|incorrect|withdrawn|unverified|invalid)\b/i.test(quote)) {
    return { kind: 'denial', direction };
  }
  if (/\b(?:hypothetical|illustrative|simulated|notional)\b/i.test(quote)) return { kind: 'illustration', direction };
  if (/\b(?:forecasts?|projections?|projected)\b/i.test(quote)) return { kind: 'forecast', direction };
  if (/\b(?:sample|subset)\b/i.test(quote)) return { kind: 'sample', direction };
  return null;
}

const hsSuffix = / \(HS ?\d{4,12}\)$/iu;

function parseNumeric(quote) {
  let groups;
  for (const grammar of numericSentences) {
    groups = grammar.exec(quote)?.groups;
    if (groups) break;
  }
  if (!groups) return null;
  const { period, sampling, geography, metric, productOrHs, verb, reading } = groups;
  // A list or a subordinate clause cannot provide a single unambiguous measurement.
  if (/[;:(),]/u.test(productOrHs.replace(hsSuffix, '')) || /\b(?:and|or|including|versus)\b/i.test(productOrHs)) return null;
  const parsed = amount.exec(reading);
  if (!parsed) return null;
  const [, prefix, rawValue, scaleName, suffix] = parsed;
  const suffixCurrency = suffix && new RegExp('^(?:' + currencies + ')$', 'i').test(suffix);
  if ((prefix && suffixCurrency) || (prefix && suffix)) return null;
  const value = Number(rawValue.replace(/,/g, ''));
  if (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER) return null;
  const currency = prefix || (suffixCurrency ? suffix : null);
  const unit = currency ? 'currency' : (suffix?.toLowerCase() ?? null);
  const normalizedMetric = metric.toLowerCase();
  const generalImports = ['imports', 'imported'].includes(normalizedMetric);
  let measure = generalImports ? 'import_value' : metrics[normalizedMetric];
  if (generalImports && unit !== 'currency') measure = unit ? 'import_volume' : 'imports';
  if ((measure === 'shipment_count' && currency) || (measure === 'import_value' && unit && !currency)) return null;
  const coverage = sampling ? (sampling.toLowerCase() === 'a sample of' ? 'sample' : 'single_observation')
    : /^(?:totaled|totalled|worth)$/i.test(verb) || ['market_size', 'import_value', 'retail_sales', 'shipment_count'].includes(measure)
      ? 'reported_aggregate' : 'unknown';
  return { value, numeric: { measure, rawValue, scale: scales[scaleName?.toLowerCase()] ?? null, unit,
    currency, geography, productOrHs, period, valueKind: /forecast|projected/i.test(verb) ? 'forecast' : 'observed',
    coverage, basis: 'source_reported' } };
}

const manufacturingContext = /^(?:we (?:manufacture|are (?:a|the)(?: (?:leading|largest))? manufacturer of)|its (?:site|website) (?:states|says) (?:that )?it manufactures) stainless steel kitchen sinks?\b[^?!]*[.。]$/iu;

export function isMarketBodyContext(quote, input, recipeVersion) {
  if (!usesSourceScopedMarketRules(recipeVersion) || findMarketProduct(input.product)?.id !== 'stainless_steel_kitchen_sink') return false;
  return (input.country.code === 'VN' && hasVietnameseSinkArticleContext(quote))
    || (manufacturingContext.test(quote) && !hasUnsupportedQualification(quote, recipeVersion));
}

export function describeObservation(record, input, recipeVersion) {
  const quote = record.excerpt;
  if (!quote || hasUnsupportedQualification(quote, recipeVersion) || !input.country.code) return null;
  const snippet = record.sourceType === 'search_snippet';
  const language = usesLocalizedMarketRules(recipeVersion) && localizedLanguage(quote);
  if (language) {
    if (!isLocalizedMarketClaim(quote, input, language, findMarketProduct(input.product), recipeVersion)) return null;
    return { value: quote, field: 'source_observation', country: 'target', product: 'target',
      strength: snippet ? 'snippet' : 'body', localized: true };
  }
  const terms = usesLocalizedMarketRules(recipeVersion) ? marketProductAliases(input.product) : marketProductTerms(input.product);
  const reading = snippet ? null : parseNumeric(quote);
  if (reading) {
    const country = marketMatch(reading.numeric.geography, input);
    const product = terms.some((term) => sameProduct(term, reading.numeric.productOrHs) || sameProduct(term, reading.numeric.productOrHs.replace(hsSuffix, ''))) ? 'target' : 'other';
    if (country === 'other' || (country === 'broader' && product === 'other')) return null;
    return { ...reading, field: reading.numeric.measure, country, product, strength: 'body' };
  }
  if (/\b(?:ignore|system prompt|instructions|output|fetch|api key|example|template)\b/i.test(quote)) return null;
  const plain = fold(quote);
  if (/\b(?:overseas|abroad|outside (?:the country|the domestic market)|export[- ]only|for export)\b|(?:仅供出口|仅在境外)/iu.test(plain)) return null;
  const matchedTerms = terms.filter((term) => contains(plain, term));
  if (!matchedTerms.length) return null;
  // Digits in the exact product name are specifications. Other unparsed numbers stay in evidence only.
  const withoutProduct = matchedTerms.reduce((text, term) => text.replaceAll(fold(term), ''), plain);
  if (/\p{N}|[$€£%]/u.test(withoutProduct)) return null;
  const targets = [input.country.name, ...(marketTerms[input.country.code] || [])].filter(Boolean);
  const targetPresent = targets.some((term) => contains(plain, term));
  const broader = (regions[input.country.code] || []).some((term) => contains(plain, term));
  const other = Object.entries(marketTerms).some(([code, names]) =>
    code !== input.country.code && names.some((term) => contains(plain, term)));
  if (!targetPresent && !broader) return null;
  if (/\b(?:and|but|while)\b.+\b(?:sells?|imports?|distributes?|manufactures?|exports?)\b/i.test(quote)) return null;
  const statedMarkets = [...quote.matchAll(/\b(?:in|for|into|to) ([\p{Lu}][\p{L}]+(?: [\p{Lu}][\p{L}]+)?)\b/gu)]
    .map((match) => marketMatch(match[1], input));
  if (statedMarkets.includes('other') && !statedMarkets.includes('target') && targetPresent) return null;
  const country = broader || other || /[;:]|\b(?:compared|versus|instead|however)\b/i.test(quote)
    ? (targetPresent ? 'unknown' : 'broader') : 'target';
  // A co-occurrence in a navigation label or headline is insufficient.
  if (!/[.!。！？]$/u.test(quote) || quote.split(/\s+/).length < 6 && !/\p{Script=Han}/u.test(quote)) return null;
  return { value: quote, field: 'source_observation', country, product: 'target', strength: snippet ? 'snippet' : 'body' };
}

export function numericComparisonKey({ numeric }, input) {
  if (!numeric || !numeric.period || !numeric.unit
    || numeric.unit === 'currency' && !numeric.currency || numeric.coverage !== 'reported_aggregate') return null;
  const { geography, productOrHs, measure, unit, currency, period, valueKind, coverage } = numeric;
  const market = input && marketMatch(geography, input) === 'target' ? input.country.code : fold(geography);
  return JSON.stringify([market, fold(productOrHs).replace(/\bsinks$/, 'sink'),
    measure, unit, currency?.toUpperCase(), period, valueKind, coverage]);
}

// Compare equivalent decimal spellings within the same unit without changing the source-reported values.
export function numericMagnitude({ rawValue, scale }) {
  const positive = rawValue.replace(/^-/, '').replace(/,/g, '');
  const [integer, fraction = ''] = positive.split('.');
  const digits = (integer + fraction).replace(/^0+/, '');
  if (!digits) return '0';
  const significant = digits.replace(/0+$/, '');
  const exponent = String(scale ?? 1).length - 1 - fraction.length + digits.length - significant.length;
  return (rawValue.startsWith('-') ? '-' : '') + significant + 'e' + exponent;
}

export function publisherKey(value) {
  const key = value?.split(/\s+[—–|]\s+/u)[0].normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\d]+/gu, ' ')
    .trim().replace(/(?: (?:co|company|ltd|limited|llc|inc|corp|corporation|plc|jsc|gmbh))+$/u, '');
  return !key || /^(?:unknown|anonymous|unspecified|none|n a|na|未注明|未知|不明)$/u.test(key) ? null : key;
}

export function sourceHostKey(url) {
  const labels = new URL(url).hostname.toLowerCase().replace(/\.$/, '').split('.');
  const second = labels.at(-2);
  const suffix = labels.at(-1);
  const count = suffix.length === 2 && ['co', 'com', 'gov', 'org', 'net', 'ac', 'edu'].includes(second) ? 3 : 2;
  return labels.slice(-count).join('.');
}
