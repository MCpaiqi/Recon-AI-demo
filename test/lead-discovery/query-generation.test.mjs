import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLeadDiscoveryEngine } from '../../src/lead-discovery/index.js';
import { generateCompanyEnrichmentQueries } from '../../src/lead-discovery/query/query-generator.js';

const aiProvider = {
  async generateJson({ task }) {
    if (task === 'product_concept') return {
      category: 'stainless steel sanitary ware',
      material: ['stainless steel'],
      application: ['kitchen'],
      synonyms: ['stainless steel kitchen sink']
    };
    if (task === 'product_vocabulary') return {
      vi: ['chậu rửa inox', 'chậu rửa bát inox'],
      en: ['stainless steel sink', 'kitchen sink']
    };
    if (task === 'global_hs_candidates') return [{
      code: '732410',
      description: 'Sinks and wash basins, of stainless steel',
      confidence: 0.88,
      reason: 'Product function and material match.',
      source: 'ai_assisted_classification'
    }];
    throw new Error(`Unexpected AI task: ${task}`);
  }
};

const engine = await createLeadDiscoveryEngine({
  aiProvider,
  searchProviders: [],
  repository: { async saveRun(run) { return run; } }
});

const result = await engine.discover({
  product: { name: '不锈钢厨房水槽' },
  country: 'VN',
  targetCompanyTypes: ['importer', 'distributor']
});

assert.ok(result.searchQueries.some((item) =>
  item.stage === 'b2b' && item.language === 'vi' && item.query === '"chậu rửa inox" "nhà nhập khẩu"'
));
assert.ok(result.searchQueries.some((item) =>
  item.stage === 'b2b' && item.language === 'en' && item.query === '"stainless steel sink" Vietnam importer'
));
assert.ok(result.searchQueries.some((item) =>
  item.stage === 'hs' && item.query.includes('732410') && item.query.includes('Vietnam')
));
assert.ok(result.searchQueries.some((item) => item.stage === 'hs' && item.query.includes('HS CODE 732410')));
assert.ok(result.searchQueries.some((item) => item.stage === 'hs' && item.productTerm === 'stainless steel sink'));
assert.ok(result.searchQueries.some((item) => item.stage === 'broad' && item.language === 'vi'));
assert.ok(result.searchQueries.some((item) =>
  item.stage === 'industry'
  && item.language === 'en'
  && item.companyType === 'supplier'
  && item.query === 'stainless steel sink Vietnam supplier'
));
assert.ok(result.searchQueries.some((item) =>
  item.stage === 'site'
  && item.language === 'vi'
  && item.query.startsWith('site:.vn ')
  && !item.query.includes('"')
));
assert.equal(new Set(result.searchQueries.map((item) => item.query.toLocaleLowerCase())).size, result.searchQueries.length);
assert.ok(result.searchQueries.length <= 80, 'expanded query matrix should remain bounded');

const enrichmentQueries = generateCompanyEnrichmentQueries([{
  companyName: 'Viet Sink Import Export Co., Ltd',
  website: null,
  email: [],
  whatsapp: [],
  linkedin: null
}], result.country);
assert.ok(enrichmentQueries.some((item) => item.stage === 'company' && item.query.includes('website')));
assert.ok(enrichmentQueries.some((item) => item.stage === 'contact' && item.query.includes('email')));
assert.ok(enrichmentQueries.some((item) => item.stage === 'contact' && item.query.includes('WhatsApp')));
assert.ok(enrichmentQueries.some((item) => item.stage === 'contact' && item.query.includes('LinkedIn')));

test('enrichment query deduplication retains every target for shared query text', () => {
  const targets = [
    { candidateRef: 'twin-a', companyName: 'Twin LLC', email: ['sales@twin.example'] },
    { candidateRef: 'twin-b', companyName: 'Twin LLC' }
  ];
  const queries = generateCompanyEnrichmentQueries(targets, result.country, 4);

  assert.equal(queries.length, 4);
  assert.equal(queries.filter(({ query }) => query === '"Twin LLC" Vietnam website').length, 1);
  assert.deepEqual(queries.find(({ stage }) => stage === 'company')?.candidateRefs, ['twin-a', 'twin-b']);
  assert.deepEqual(queries.find(({ contactType }) => contactType === 'email')?.candidateRefs, ['twin-b']);
});

console.log('lead discovery query generation: pass');
