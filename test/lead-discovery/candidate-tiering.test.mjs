import assert from 'node:assert/strict';
import { createLeadDiscoveryEngine } from '../../src/lead-discovery/index.js';

const aiProvider = {
  async generateJson({ task }) {
    if (task === 'product_concept') return { category: 'electrical wiring devices', material: [], application: ['buildings'], synonyms: [] };
    if (task === 'product_vocabulary') return { vi: ['công tắc ổ cắm'], en: ['wall switch socket'] };
    if (task === 'global_hs_candidates') return [{ code: '853650', description: 'Electrical switches', confidence: 0.8, reason: 'match', source: 'test' }];
    return null;
  }
};

const engine = await createLeadDiscoveryEngine({
  aiProvider,
  searchProviders: [{
    name: 'fixture-search',
    sourceType: 'search_engine',
    async search() {
      return [{
        title: 'Vietnam Electrical Solutions Co., Ltd',
        url: 'https://directory.example/vendors/vietnam-electrical-solutions',
        snippet: 'Vietnam distributor of wall switch socket and low-voltage electrical equipment.'
      }];
    }
  }],
  pageFetcher: {
    async fetch(url) {
      return {
        url,
        status: 200,
        contentType: 'text/html',
        html: '<html><head><title>Vietnam Electrical Solutions Co., Ltd</title></head><body><h1>Vietnam Electrical Solutions Co., Ltd</h1><p>Vietnam distributor of wall switch socket and low-voltage electrical equipment for buildings.</p></body></html>'
      };
    }
  },
  repository: { async saveRun(run) { return run; } },
  maxSearchQueries: 1
});

const result = await engine.discover({
  product: { name: 'wall switch socket' },
  country: 'VN',
  targetCompanyTypes: ['distributor']
});

assert.equal(result.companies.length, 1, 'plausible companies should remain visible when official-site verification is incomplete');
assert.equal(result.leads.length, 1);
assert.equal(result.companies[0].qualificationTier, 'probable');
assert.equal(result.leads[0].qualificationTier, 'probable');
assert.deepEqual(result.candidateTierCounts, { verified: 0, probable: 1, exploratory: 0 });

const fetchFailureEngine = await createLeadDiscoveryEngine({
  aiProvider,
  searchProviders: [{
    name: 'fixture-search',
    sourceType: 'search_engine',
    async search() {
      return [{
        title: 'Vietnam Electrical Solutions Co., Ltd',
        url: 'https://vietnam-electrical.example/products',
        snippet: 'Vietnam distributor of wall switch socket and low-voltage electrical equipment.'
      }];
    }
  }],
  pageFetcher: {
    async fetch() {
      throw new Error('HTTP 403');
    }
  },
  repository: { async saveRun(run) { return run; } },
  maxSearchQueries: 1
});

const fetchFailureResult = await fetchFailureEngine.discover({
  product: { name: 'wall switch socket' },
  country: 'VN',
  targetCompanyTypes: ['distributor']
});

assert.equal(fetchFailureResult.companies.length, 1, 'search evidence should remain as a candidate when the company page cannot be fetched');
assert.equal(fetchFailureResult.companies[0].qualificationTier, 'probable');
assert.ok(fetchFailureResult.warnings.some((warning) => warning.code === 'COMPANY_PAGE_FETCH_ERROR'));

console.log('lead discovery candidate tiering: pass');
