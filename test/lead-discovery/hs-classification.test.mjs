import assert from 'node:assert/strict';
import { createLeadDiscoveryEngine } from '../../src/lead-discovery/index.js';

const aiProvider = {
  async generateJson({ task }) {
    if (task === 'product_concept') {
      return {
        category: 'stainless steel sanitary ware',
        material: ['stainless steel'],
        application: ['kitchen'],
        specifications: [],
        synonyms: ['stainless steel kitchen sink']
      };
    }
    if (task === 'product_vocabulary') {
      return {
        en: ['stainless steel kitchen sink', 'stainless steel sink'],
        vi: ['chậu rửa bát inox', 'chậu rửa inox']
      };
    }
    if (task === 'global_hs_candidates') {
      return [{
        code: '732410',
        description: 'Sinks and wash basins, of stainless steel',
        confidence: 0.88,
        reason: 'Material and kitchen sink function match heading 7324.10.',
        source: 'ai_assisted_classification'
      }];
    }
    throw new Error(`Unexpected AI task: ${task}`);
  }
};

const engine = await createLeadDiscoveryEngine({
  aiProvider,
  searchProviders: [],
  repository: { async saveRun(run) { return run; } }
});

const result = await engine.discover({
  product: {
    name: '不锈钢厨房水槽',
    description: '用于厨房洗涤的单槽不锈钢水槽'
  },
  country: 'VN'
});

assert.equal(result.product.originalName, '不锈钢厨房水槽');
assert.equal(result.product.hsCandidates[0].code, '732410');
assert.deepEqual(result.product.vocabulary.en, ['stainless steel kitchen sink', 'stainless steel sink']);
assert.deepEqual(result.product.vocabulary.vi, ['chậu rửa bát inox', 'chậu rửa inox']);
assert.equal(result.hsCodes[0].globalHsCode.code, '732410');
assert.equal(result.hsCodes[0].globalHsCode.level, 'HS6');
assert.equal(result.hsCodes[0].countryHsCode.code, '73241010');
assert.equal(result.hsCodes[0].countryHsCode.level, 'HS8');
assert.equal(result.hsCodes[0].countryHsCode.country, 'VN');
assert.equal(result.hsCodes[0].reviewStatus, 'proposed');
assert.match(result.hsCodes[0].reason, /人工|manual/i);
assert.deepEqual(result.leads, []);
assert.ok(result.warnings.some((warning) => warning.code === 'SEARCH_PROVIDER_UNAVAILABLE'));
assert.ok(result.warnings.some((warning) => warning.code === 'COUNTRY_HS_MAPPING_UNVERIFIED'));

const suppliedCountryCode = await engine.discover({
  product: { name: '不锈钢厨房水槽' },
  country: 'VN',
  hsCode: '7324.10.90'
});
assert.ok(suppliedCountryCode.hsCodes.every((item) => item.globalHsCode.code.length === 6));
assert.ok(suppliedCountryCode.hsCodes.some((item) => item.countryHsCode?.code === '73241090'));
assert.ok(suppliedCountryCode.hsCodes.some((item) => item.countryHsCode?.source === 'user_input'));

const authoritativeEngine = await createLeadDiscoveryEngine({
  aiProvider,
  searchProviders: [],
  countryHsProviders: [{
    name: 'official-vietnam-tariff',
    authoritative: true,
    async mapHsCodes() {
      return [{
        globalHs6: '732410',
        countryHsCode: '73241090',
        description: 'Other stainless-steel sinks',
        confidence: 0.95,
        sourceUrl: 'https://tariff.example/vn/73241090'
      }];
    }
  }],
  repository: { async saveRun(run) { return run; } }
});
const authoritativeResult = await authoritativeEngine.discover({ product: { name: '不锈钢厨房水槽' }, country: 'VN' });
assert.equal(authoritativeResult.hsCodes[0].countryHsCode.code, '73241090');
assert.equal(authoritativeResult.hsCodes[0].countryHsCode.authoritative, true);
assert.equal(authoritativeResult.warnings.some((warning) => warning.code === 'COUNTRY_HS_MAPPING_UNVERIFIED'), false);

console.log('lead discovery HS classification: pass');
