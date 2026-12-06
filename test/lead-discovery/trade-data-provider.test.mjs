import assert from 'node:assert/strict';
import { TradeDataProviderRegistry } from '../../src/lead-discovery/acquisition/trade-data-provider-registry.js';
import { executeTradeDataProvider } from '../../src/lead-discovery/acquisition/trade-data-provider.js';
import { MockTradeDataProvider } from '../../src/lead-discovery/acquisition/providers/mock-trade-data-provider.js';
import { CsvTradeDataProvider } from '../../src/lead-discovery/acquisition/providers/csv-trade-data-provider.js';
import { ApiTradeDataProvider } from '../../src/lead-discovery/acquisition/providers/api-trade-data-provider.js';

const query = {
  country: 'VN',
  hsCodes: ['732410'],
  productKeywords: ['stainless steel sink'],
  dateRange: null,
  limit: 10
};

const mock = new MockTradeDataProvider({
  name: 'fixture-mock',
  records: [{ importerName: 'Fixture Importer Ltd', importerCountry: 'VN', sourceRecordId: 'mock-1' }]
});
const mockResult = await executeTradeDataProvider(mock, query);
assert.equal(mockResult.status, 'success');
assert.equal(mockResult.results.length, 1);
assert.equal(mockResult.metadata.provider, 'fixture-mock');
assert.equal(mockResult.metadata.sourceType, 'mock');
assert.ok(mockResult.metadata.reliability < 0.5);

const legacyResult = await executeTradeDataProvider({
  name: 'legacy-fixture',
  async findImporters(input) {
    assert.deepEqual(input.globalHsCodes, ['732410']);
    return [{ companyName: 'Legacy Importer', sourceUrl: 'https://trade.example/legacy' }];
  }
}, query);
assert.equal(legacyResult.status, 'success');
assert.equal(legacyResult.metadata.interfaceVersion, 'legacy-findImporters');
assert.equal(legacyResult.metadata.sourceType, 'legacy');
assert.equal(legacyResult.results[0].companyName, 'Legacy Importer');

const registry = new TradeDataProviderRegistry();
registry.register(mock);
assert.equal(registry.get('fixture-mock'), mock);
assert.deepEqual(registry.list().map((provider) => provider.name), ['fixture-mock']);
assert.throws(() => registry.register(mock), /already registered/i);

const csv = new CsvTradeDataProvider({
  name: 'fixture-csv',
  defaultCountry: 'VN',
  csv: 'buyer_name,hscode,shipment_date,record_id\n"CSV Importer, Ltd",732410,2026-07-22,csv-1',
  fieldMap: {
    importerName: 'buyer_name',
    hsCode: 'hscode',
    shipmentDate: 'shipment_date',
    sourceRecordId: 'record_id'
  }
});
const csvResult = await csv.searchImporters(query);
assert.equal(csvResult.status, 'success');
assert.equal(csvResult.results[0].importerName, 'CSV Importer, Ltd');
assert.equal(csvResult.results[0].raw.buyer_name, 'CSV Importer, Ltd');
assert.equal(csvResult.results[0].sourceRecordId, 'csv-1');
assert.equal(csvResult.metadata.sourceType, 'csv');

const missingDimensionsCsv = new CsvTradeDataProvider({ csv: 'importer,shipment_date\nUnscoped Importer,2026-07-22' });
assert.deepEqual((await missingDimensionsCsv.searchImporters(query)).results, []);

const filteredCsv = new CsvTradeDataProvider({
  csv: 'importer,country,hs_code,shipment_date\nVN Match,VN,732410,2026-07-01\nWrong Country,US,732410,2026-07-01\nWrong HS,VN,999999,2026-07-01'
});
const filteredCsvResult = await filteredCsv.searchImporters(query);
assert.deepEqual(filteredCsvResult.results.map((record) => record.importerName), ['VN Match']);
assert.equal(filteredCsvResult.results[0].sourceRecordId, 'csv-trade-data:row:2');

const descriptionCsv = new CsvTradeDataProvider({
  csv: 'importer,country,description\nText Only Importer,VN,stainless steel kitchen sink'
});
assert.equal((await descriptionCsv.searchImporters(query)).results[0]?.productDescription, 'stainless steel kitchen sink',
  'a concrete description remains available when the row does not report an HS code');

const unavailableApi = new ApiTradeDataProvider({ name: 'unconfigured-api' });
const unavailableResult = await unavailableApi.searchImporters(query);
assert.equal(unavailableResult.status, 'unavailable');
assert.equal(unavailableResult.reason, 'TRADE_DATA_PROVIDER_NOT_CONFIGURED');
assert.deepEqual(unavailableResult.results, []);

const requestedUrls = [];
const configuredApi = new ApiTradeDataProvider({
  name: 'configured-fixture-api',
  endpoint: 'https://api.trade.example/importers',
  apiKey: 'test-only-placeholder',
  timeoutMs: 100,
  retry: 0,
  pagination: { maxPages: 2 },
  transport: async ({ url, headers }) => {
    requestedUrls.push(url.href);
    assert.equal(headers.authorization, 'Bearer test-only-placeholder');
    return requestedUrls.length === 1
      ? { body: { rows: [{ buyer: 'API Importer 1' }], nextPage: 2 } }
      : { body: { rows: [{ buyer: 'API Importer 2' }], nextPage: null } };
  },
  responseMapper(body) {
    return {
      results: body.rows.map((row) => ({ importerName: row.buyer, raw: row })),
      nextPage: body.nextPage,
      total: 2
    };
  }
});
const apiResult = await configuredApi.searchImporters(query);
assert.equal(apiResult.status, 'success');
assert.equal(apiResult.results.length, 2);
assert.equal(apiResult.metadata.hasMore, false);
assert.equal(requestedUrls.length, 2);
assert.match(requestedUrls[0], /country=VN/);

await assert.rejects(
  () => new ApiTradeDataProvider({ endpoint: 'http://127.0.0.1/private', apiKey: 'x' }).searchImporters(query),
  /HTTPS|private network/i
);

let timeoutAttempts = 0;
const timeoutApi = new ApiTradeDataProvider({
  endpoint: 'https://api.trade.example/importers',
  apiKey: 'x',
  timeoutMs: 20,
  retry: 1,
  transport: async () => {
    timeoutAttempts += 1;
    return await new Promise(() => {});
  }
});
await assert.rejects(() => timeoutApi.searchImporters(query), (error) => error.code === 'TRADE_DATA_TIMEOUT');
assert.equal(timeoutAttempts, 2);

const invalidJsonApi = new ApiTradeDataProvider({
  endpoint: 'https://api.trade.example/importers', apiKey: 'x', retry: 0,
  transport: async () => ({ body: '<html>not json</html>' })
});
await assert.rejects(() => invalidJsonApi.searchImporters(query), (error) => error.code === 'TRADE_DATA_RESPONSE_INVALID');

console.log('lead discovery trade data providers: pass');
