import assert from 'node:assert/strict';
import { createLeadDiscoveryEngine } from '../../src/lead-discovery/index.js';

const calls = [];
const aiProvider = {
  async generateJson({ task }) {
    if (task === 'product_concept') return { category: 'sink', material: ['stainless steel'], application: ['kitchen'], synonyms: [] };
    if (task === 'product_vocabulary') return { vi: ['chậu rửa inox'], en: ['stainless steel sink'] };
    if (task === 'global_hs_candidates') return [{ code: '732410', description: 'Stainless steel sinks', confidence: 0.9, reason: 'match', source: 'test' }];
    return null;
  }
};

const dataProvider = {
  name: 'fixture-trade-data',
  metadata: { sourceType: 'api', reliability: 0.9 },
  async findImporters(input) {
    calls.push(`trade:${input.country}`);
    return [{
      companyName: 'Verified Vietnam Importer Ltd',
      country: 'Vietnam',
      website: 'https://verified-importer.vn/',
      companyType: 'importer',
      hsCodes: ['732410'],
      hsCodeMatch: true,
      productDescription: 'stainless steel kitchen sink',
      importActivity: true,
      shipmentCount: 37,
      supplierCount: 12,
      lastImportDate: '2026-07-20',
      sourceUrl: 'https://trade.example/importers/verified-vietnam-importer'
    }];
  }
};

const searchProvider = {
  name: 'fixture-search',
  sourceType: 'search_engine',
  async search() {
    calls.push('search');
    return [];
  }
};

const engine = await createLeadDiscoveryEngine({
  aiProvider,
  evidenceOrigin: 'fixture',
  dataProviders: [dataProvider],
  searchProviders: [searchProvider],
  repository: { async saveRun(run) { return run; } },
  maxSearchQueries: 1
});

const result = await engine.discover({ product: { name: '不锈钢厨房水槽' }, country: 'VN' });

assert.equal(calls[0], 'trade:VN');
assert.equal(calls[1], 'search');
assert.equal(result.leads.length, 1);
const company = result.companies.find((candidate) => candidate.id === result.leads[0].companyId);
assert.ok(company, 'Lead must reference a separately persisted Company');
assert.equal(company.importActivity, true);
assert.equal(company.shipmentCount, 37);
assert.equal(company.supplierCount, 12);
assert.equal(company.tradeDataStatus, 'confirmed');
assert.ok(company.sources.some((source) => source.providerSourceType === 'api'));
assert.equal(result.leads[0].scoreBreakdown.importActivity, 20);
assert.ok(result.leads[0].sources.some((source) => source.sourceType === 'trade_data'));

console.log('lead discovery trade data priority: pass');
