export class LocalLeadDiscoveryAiProvider {
  constructor() {
    this.status = { state: 'local', protocol: null, httpStatus: null };
  }

  async generateJson({ task, input }) {
    const text = JSON.stringify(input || {}).toLowerCase();
    const isStainlessSink = /水槽|sink|chậu rửa|fregadero|حوض/.test(text)
      && /不锈钢|stainless|inox|acero inoxidable|الفولاذ المقاوم للصدأ|ستانلس/.test(text);
    if (task === 'product_concept') {
      return isStainlessSink ? {
        category: 'stainless steel sanitary ware',
        material: ['stainless steel'],
        application: ['kitchen washing'],
        specifications: [],
        synonyms: ['stainless steel kitchen sink']
      } : {
        category: '', material: [], application: [], specifications: [], synonyms: []
      };
    }
    if (task === 'product_vocabulary') {
      const languages = input?.languages || [];
      const known = {
        en: ['stainless steel kitchen sink', 'stainless steel sink', 'kitchen sink'],
        vi: ['chậu rửa bát inox', 'chậu rửa inox', 'bồn rửa chén inox'],
        ar: ['حوض مطبخ من الفولاذ المقاوم للصدأ', 'حوض مطبخ ستانلس ستيل'],
        es: ['fregadero de cocina de acero inoxidable', 'fregadero de acero inoxidable']
      };
      return Object.fromEntries(languages.map((language) => [language, isStainlessSink ? known[language] || [] : []]));
    }
    if (task === 'global_hs_candidates') {
      return isStainlessSink ? [{
        code: '732410',
        description: 'Sinks and wash basins, of stainless steel',
        confidence: 0.82,
        reason: 'Local curated rule matches stainless-steel kitchen sink material and function; manual confirmation is required.',
        source: 'local_curated_rule'
      }] : [];
    }
    return null;
  }
}
