import { findMarketProduct, foldMarketSearchText, marketProductAliases } from './product-lexicon.js';
import { usesSourceScopedMarketRules } from './recipe.js';

export const marketDocumentLimit = 12;
export const marketSelectionScoreMin = -32;
export const marketSelectionScoreMax = 32;
const weights = {
  target_product: 10, target_market: 6, target_domain: 2, intent_match: 3, possible_original: 5,
  other_market: -9, other_product: -10, secondary_source: -5, duplicate_search_text: -5,
  new_host: 3, new_intent: 2
};
export const marketSelectionReasonCodes = Object.freeze(Object.keys(weights));

const countryAliases = {
  VN: ['越南', 'Việt Nam', 'فيتنام'], SA: ['沙特', '沙特阿拉伯', 'المملكة العربية السعودية', 'Ả Rập Xê Út'],
  US: ['美国', 'Hoa Kỳ', 'الولايات المتحدة'], MX: ['墨西哥', 'المكسيك'],
  CN: ['China', '中国', 'Trung Quốc', 'الصين'], TH: ['Thailand', '泰国', 'Thái Lan', 'تايلاند'],
  IN: ['India', '印度', 'Ấn Độ', 'الهند'], AE: ['United Arab Emirates', '阿联酋', 'الإمارات العربية المتحدة']
};
const contrastingProducts = {
  stainless_steel_kitchen_sink: [...marketProductAliases('office furniture'), 'bathroom sink', 'bathroom sinks', 'bathroom basin',
    'bathroom basins', 'bathroom faucets', 'bathtub filters', 'chậu rửa mặt', 'lavabo', 'مغسلة حمام', 'أحواض الحمام', '浴室洗手盆'],
  office_furniture: [...marketProductAliases('stainless steel kitchen sink'), 'home furniture', 'outdoor furniture', 'bedroom furniture',
    'nội thất gia đình', 'nội thất phòng ngủ', 'أثاث منزلي', 'أثاث غرف النوم', '家用家具', '卧室家具']
};
const intentTerms = {
  statistics: ['statistics', 'imports', 'import value', 'import statistics', 'customs', 'statistical yearbook',
    'thống kê', 'nhập khẩu', 'hải quan', 'niên giám', 'إحصاءات', 'إحصائيات', 'الواردات', 'الجمارك', '进口统计', '海关'],
  industry: ['industry report', 'industry research', 'trade association', 'market report', 'market survey', 'sector report',
    'báo cáo ngành', 'hiệp hội', 'khảo sát thị trường', 'تقرير القطاع', 'دراسة السوق', 'جمعية تجارية', '行业报告', '行业协会'],
  channels: ['wholesale', 'retail', 'distribution', 'distributors', 'suppliers', 'showrooms', 'distributor', 'retailers',
    'phân phối', 'bán buôn', 'bán lẻ', 'قنوات التوزيع', 'التوزيع', 'الجملة', 'التجزئة', 'موزعون', '渠道', '批发', '经销']
};
const commodityStatistics = ['imports by commodity', 'imports by product', 'imports by HS code', 'merchandise trade by commodity',
  'nhập khẩu theo mặt hàng', 'الواردات حسب السلعة', '按商品分类的进口'];
const productStatisticsCategories = {
  stainless_steel_kitchen_sink: ['kitchen sink', 'kitchen sinks', 'chậu rửa chén', 'chậu rửa bát', 'bồn rửa chén', 'bồn rửa bát',
    'حوض مطبخ', 'أحواض المطابخ', '厨房水槽', '厨用水槽'],
  office_furniture: ['furniture', 'nội thất', 'الأثاث', '家具']
};
const originalTerms = ['official statistics', 'statistical yearbook', 'customs authority', 'our survey', 'our own survey',
  'our original report', 'first party dataset', 'trade association', 'thống kê chính thức', 'niên giám thống kê', 'hải quan',
  'khảo sát của chúng tôi', 'hiệp hội công bố', 'الإحصاءات الرسمية', 'الهيئة العامة للإحصاء', 'هيئة الزكاة والضريبة والجمارك',
  'استطلاعنا', 'دراستنا', '官方统计', '统计年鉴', '本机构调查'];
const secondaryTerms = ['reprinted', 'republished', 'syndicated', 'aggregator', 'search directory', 'data reseller',
  'đăng lại', 'tổng hợp từ', 'إعادة نشر', 'معاد نشره', 'منقول عن', '转载', '汇编'];

const folded = (terms) => [...new Set(terms.map(foldMarketSearchText).filter(Boolean))];
const originalMarkers = folded(originalTerms);
const secondaryMarkers = folded(secondaryTerms);
const intentMarkers = Object.entries(intentTerms).map(([intent, terms]) => [intent, folded(terms)]);
const contains = (text, terms) => terms.some((term) => /\p{Script=Han}/u.test(term)
  ? text.includes(term) : (' ' + text + ' ').includes(' ' + term + ' '));
export const marketSelectionScore = (reasons) => reasons.reduce((score, reason) => score + weights[reason], 0);

function marketNames(configs) {
  const names = new Map(Object.entries(countryAliases));
  for (const config of configs) {
    const aliases = [config.name, ...(config.countryAliases ?? []).filter((alias) => alias !== config.country)];
    names.set(config.country, [...(names.get(config.country) ?? []), ...aliases]);
  }
  return names;
}

function searchSignals({ title, snippet }, stage, host, context) {
  const heading = foldMarketSearchText(title.slice(0, 500));
  const excerpt = foldMarketSearchText(snippet.slice(0, 1500));
  const text = [heading, excerpt].join(' ').trim();
  const productMatch = contains(text, context.product);
  const countryMatch = contains(text, context.targetMarket);
  const intents = intentMarkers.filter(([, markers]) => contains(text, markers)).map(([intent]) => intent);
  const intent = intents.includes(stage) ? stage : intents[0] ?? null;
  const secondary = contains(text, secondaryMarkers);
  const otherProduct = contains(text, context.otherProducts) && (!productMatch || !contains(heading, context.product));
  const relevantStatistics = context.sourceScoped && intents.includes('statistics') && contains(text, context.statisticsCategories);
  const originalEligible = !context.sourceScoped || (!otherProduct && (productMatch || relevantStatistics));
  const reasons = [];
  if (productMatch) reasons.push('target_product');
  if (countryMatch) reasons.push('target_market');
  if (host.endsWith(context.suffix)) reasons.push('target_domain');
  if (intent) reasons.push('intent_match');
  if (originalEligible && !secondary && (/(?:^|\.)gov(?:\.[a-z]{2})?$/u.test(host) || contains(text, originalMarkers))) {
    reasons.push('possible_original');
  }
  if (contains(text, context.otherMarkets) || !countryMatch && context.otherSuffixes.some((suffix) => host.endsWith(suffix))) {
    reasons.push('other_market');
  }
  if (otherProduct) reasons.push('other_product');
  if (secondary) reasons.push('secondary_source');
  return { reasons, score: marketSelectionScore(reasons), intent,
    fingerprint: heading && excerpt.length >= 40 ? JSON.stringify([heading, excerpt]) : null };
}

function relevantForFirstPass({ reasons }) {
  return reasons.includes('target_product') && (reasons.includes('target_market') || reasons.includes('target_domain'))
    && !reasons.some((reason) => ['other_market', 'other_product', 'duplicate_search_text'].includes(reason));
}

// Results already share the search runner's documentKey. Rank those unique URLs without moving their observation IDs.
export function rankMarketDocuments(results, input, config, configs, recipeVersion) {
  const names = marketNames(configs);
  const otherMarkets = [...names].filter(([code]) => code !== config.country);
  const productId = findMarketProduct(input.product)?.id;
  const sourceScoped = usesSourceScopedMarketRules(recipeVersion);
  const context = {
    sourceScoped,
    product: folded(marketProductAliases(input.product)),
    otherProducts: folded(contrastingProducts[productId] ?? []),
    statisticsCategories: sourceScoped ? folded([...commodityStatistics, ...(productStatisticsCategories[productId] ?? [])]) : [],
    targetMarket: folded(names.get(config.country) ?? [config.name]),
    otherMarkets: folded(otherMarkets.flatMap(([, aliases]) => aliases)),
    suffix: config.searchDomainSuffix || '.' + config.country.toLowerCase(),
    otherSuffixes: otherMarkets.map(([code]) => '.' + code.toLowerCase())
  };
  const candidates = results.map((result, index) => {
    const host = new URL(result.url).hostname.toLowerCase().replace(/\.$/u, '').replace(/^www\./u, '');
    const signals = result.hits.map((hit, position) => searchSignals(hit, result.sources[position].stage, host, context));
    const best = signals.sort((left, right) => right.score - left.score)[0];
    return { ...best, index, host, fingerprints: signals.map(({ fingerprint }) => fingerprint).filter(Boolean) };
  });

  // Prefer the strongest discovery hit when multiple URLs repeat the same title and substantial snippet.
  const fingerprints = new Set();
  for (const candidate of [...candidates].sort((left, right) => right.score - left.score || left.index - right.index)) {
    if (fingerprints.has(candidate.fingerprint)) {
      candidate.reasons.push('duplicate_search_text');
      candidate.score += weights.duplicate_search_text;
    }
    for (const fingerprint of candidate.fingerprints) fingerprints.add(fingerprint);
  }

  // Give distinct hosts with relevant candidates a first pass, then fill by score.
  // With no relevant matches, only equally strongest candidates participate in the first pass.
  const relevant = candidates.filter(relevantForFirstPass);
  const highestScore = Math.max(...candidates.map(({ score }) => score));
  const firstPass = relevant.length ? relevant : candidates.filter(({ score }) => score === highestScore);
  const firstPassCandidates = new Set(firstPass.map(({ index }) => index));
  const firstPassHosts = new Set(firstPass.map(({ host }) => host));
  const pending = new Map(candidates.map((candidate) => [candidate.index, candidate]));
  const intents = new Set();
  const ranking = [];
  while (pending.size) {
    let next;
    for (const candidate of pending.values()) {
      if (firstPassHosts.size && (!firstPassCandidates.has(candidate.index) || !firstPassHosts.has(candidate.host))) continue;
      const diversity = [];
      if (firstPassHosts.size) diversity.push('new_host');
      if (candidate.intent && !intents.has(candidate.intent)) diversity.push('new_intent');
      const score = candidate.score + marketSelectionScore(diversity);
      if (!next || score > next.score) next = { ...candidate, reasons: [...candidate.reasons, ...diversity], score };
    }
    pending.delete(next.index);
    firstPassHosts.delete(next.host);
    if (next.intent) intents.add(next.intent);
    const rank = ranking.length + 1;
    ranking.push({ index: next.index, selection: { rank, score: next.score, reasons: next.reasons, selected: rank <= marketDocumentLimit } });
  }
  return ranking;
}
