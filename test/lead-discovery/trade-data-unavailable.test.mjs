import assert from 'node:assert/strict';
import { runTradeDataProviders } from '../../src/lead-discovery/acquisition/trade-data-runner.js';
import { createLeadDiscoveryEngine } from '../../src/lead-discovery/index.js';

const baseInput = {
  country: { country: 'VN', name: 'Vietnam' },
  hsCodes: [{ globalHsCode: { code: '732410' }, countryHsCode: { code: '73241010' }, confidence: 0.88 }],
  productConcept: { category: 'stainless steel sink' }
};

const unavailable = await runTradeDataProviders({ providers: [], ...baseInput });
assert.equal(unavailable.status, 'unavailable');
assert.equal(unavailable.reason, 'TRADE_DATA_PROVIDER_NOT_CONFIGURED');
assert.deepEqual(unavailable.companies, []);
assert.deepEqual(unavailable.importers, []);

const failed = await runTradeDataProviders({
  ...baseInput,
  providers: [{ name: 'failed-provider', async searchImporters() { throw new Error('provider unavailable'); } }]
});
assert.equal(failed.status, 'unavailable');
assert.equal(failed.warnings[0].code, 'TRADE_DATA_PROVIDER_ERROR');

const untypedLegacy = await runTradeDataProviders({
  ...baseInput,
  providers: [{
    name: 'untyped-legacy',
    async findImporters() {
      return [{ companyName: 'Legacy Claimed Importer', importActivity: true, companyType: 'importer', shipmentCount: 10 }];
    }
  }]
});
assert.equal(untypedLegacy.status, 'legacy');
assert.equal(untypedLegacy.companies[0].tradeDataStatus, 'legacy');
assert.equal(untypedLegacy.companies[0].importActivity, false);
assert.equal(untypedLegacy.companies[0].companyType, 'unknown');

const empty = await runTradeDataProviders({
  ...baseInput,
  providers: [{
    name: 'empty-provider',
    metadata: { sourceType: 'api', reliability: 0.9 },
    async searchImporters() {
      return { status: 'success', results: [], metadata: { provider: 'empty-provider', sourceType: 'api', reliability: 0.9 } };
    }
  }]
});
assert.equal(empty.status, 'success');
assert.deepEqual(empty.companies, []);

const invalid = await runTradeDataProviders({
  ...baseInput,
  providers: [{
    name: 'invalid-record-provider',
    metadata: { sourceType: 'api', reliability: 0.9 },
    async searchImporters() {
      return { results: [{ hsCode: '732410', sourceRecordId: 'no-importer' }] };
    }
  }]
});
assert.equal(invalid.status, 'success');
assert.equal(invalid.invalidRecordCount, 1);
assert.deepEqual(invalid.importers, []);

const mockOnly = await runTradeDataProviders({
  ...baseInput,
  providers: [{
    name: 'mock-only',
    metadata: { sourceType: 'mock', reliability: 0.2 },
    async searchImporters() {
      return { results: [{ importerName: 'Mock Importer', shipmentDate: '2026-07-22', sourceRecordId: 'mock-1' }] };
    }
  }]
});
assert.equal(mockOnly.status, 'mock');
assert.equal(mockOnly.importers[0].dataStatus, 'mock');
assert.deepEqual(mockOnly.importers[0].sources, ['mock']);
assert.equal(mockOnly.companies[0].tradeDataStatus, 'mock');
assert.equal(mockOnly.companies[0].importActivity, false);
assert.equal(mockOnly.companies[0].companyType, 'unknown');
assert.equal(mockOnly.companies[0].sources[0].sourceType, 'mock');

const mockClaimingImporter = await runTradeDataProviders({
  ...baseInput,
  providers: [{
    name: 'mock-claiming-importer', metadata: { sourceType: 'mock', reliability: 0.2 },
    async searchImporters() {
      return { results: [{ importerName: 'Mock Claimed Importer', companyType: 'importer', shipmentDate: '2026-07-22' }] };
    }
  }]
});
assert.equal(mockClaimingImporter.companies[0].companyType, 'unknown');

const duplicateEvidence = await runTradeDataProviders({
  ...baseInput,
  providers: [{
    name: 'duplicate-evidence', metadata: { sourceType: 'api', reliability: 0.9 },
    async searchImporters() {
      const record = { importerName: 'Evidence Importer', shipmentDate: '2026-07-22', sourceRecordId: 'duplicate-evidence-1' };
      return { results: [record, { ...record }] };
    }
  }]
});
assert.equal(duplicateEvidence.evidence.length, 1);

const mixedSources = await runTradeDataProviders({
  ...baseInput,
  providers: [
    {
      name: 'mixed-mock', metadata: { sourceType: 'mock', reliability: 0.2 },
      async searchImporters() { return { results: [{ importerName: 'Mixed Importer', shipmentDate: '2026-07-22', sourceRecordId: 'mock-mixed-1' }] }; }
    },
    {
      name: 'mixed-api', metadata: { sourceType: 'api', reliability: 0.9 },
      async searchImporters() { return { results: [{ importerName: 'Mixed Importer', sourceRecordId: 'api-mixed-1' }] }; }
    }
  ]
});
assert.equal(mixedSources.status, 'success');
assert.equal(mixedSources.importers[0].shipmentCount, null, 'Mock shipments must not contaminate real-provider aggregation');
assert.equal(mixedSources.importers[0].dataStatus, 'unknown');
assert.ok(mixedSources.evidence.every((item) => item.providerSourceType !== 'mock'));

const engine = await createLeadDiscoveryEngine({
  aiProvider: {
    async generateJson({ task }) {
      if (task === 'product_concept') return { category: 'sink', material: ['stainless steel'], application: ['kitchen'], synonyms: [] };
      if (task === 'product_vocabulary') return { vi: ['bon rua inox'], en: ['stainless steel sink'] };
      if (task === 'global_hs_candidates') return [{ code: '732410', description: 'Stainless steel sinks', confidence: 0.9, reason: 'fixture match', source: 'test' }];
      return null;
    }
  },
  searchProviders: [{
    name: 'search-fixture',
    sourceType: 'search_engine',
    async search() {
      return [{ title: 'Search Only Sink Distributor Ltd', url: 'https://search-only.example/products', snippet: 'Vietnam distributor of stainless steel sinks' }];
    }
  }],
  pageFetcher: {
    async fetch(url) {
      return { url, status: 200, contentType: 'text/html', html: '<h1>Search Only Sink Distributor Ltd</h1><p>Vietnam distributor of stainless steel sinks.</p>' };
    }
  },
  repository: { async saveRun(run) { return run; } },
  maxSearchQueries: 1
});
const discovery = await engine.discover({ product: { name: 'stainless steel sink' }, country: 'VN' });
assert.equal(discovery.tradeData.status, 'unavailable');
assert.equal(discovery.tradeData.reason, 'TRADE_DATA_PROVIDER_NOT_CONFIGURED');
assert.ok(discovery.companies.length > 0, 'Web Search must continue when Trade Data is unavailable');
assert.equal(discovery.leads[0].tradeData.status, 'unavailable');
assert.equal(discovery.leads[0].tradeData.shipmentCount, null);
assert.equal(discovery.leads[0].evidence.shipmentCount, null);
assert.equal(discovery.leads[0].evidence.tradeDataStatus, 'unavailable');

console.log('lead discovery trade data unavailable behavior: pass');
