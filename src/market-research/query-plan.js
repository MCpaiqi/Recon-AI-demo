import { findMarketProduct } from './product-lexicon.js';

const englishIntents = {
  statistics: 'imports public statistics', industry: 'industry report', channels: 'wholesale distribution'
};
const fallbackIntents = {
  statistics: 'trade statistics customs', industry: 'trade association market survey', channels: 'retail distribution channels'
};
const localizedQueries = {
  VN: { language: 'vi', country: 'Việt Nam', intents: {
    statistics: 'thống kê nhập khẩu', industry: 'báo cáo ngành hiệp hội', channels: 'kênh phân phối bán buôn'
  } },
  SA: { language: 'ar', country: 'المملكة العربية السعودية', intents: {
    statistics: 'إحصاءات الواردات', industry: 'تقرير القطاع جمعية تجارية', channels: 'قنوات التوزيع تجارة الجملة'
  } }
};

function queries(product, country, language, intents) {
  return Object.entries(intents).map(([stage, terms]) => ({ stage, language, query: [product, country, terms].join(' ') }));
}

export function planMarketQueries(product, config) {
  const known = findMarketProduct(product);
  const english = known?.terms.en ?? product;
  const local = localizedQueries[config.country];
  const localTerm = local?.language === config.primaryLanguage && known?.terms[local.language];
  return {
    queries: [...queries(english, config.name, 'en', englishIntents),
      ...(localTerm ? queries(localTerm, local.country, local.language, local.intents)
        : queries(english, config.name, 'en', fallbackIntents))],
    limited: !known || config.primaryLanguage !== 'en' && !localTerm
  };
}
