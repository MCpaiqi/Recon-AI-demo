import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createTradeEvidence, createTradeEvidenceSet } from '../../src/lead-discovery/acquisition/trade-evidence.js';
import { runTradeDataProviders } from '../../src/lead-discovery/acquisition/trade-data-runner.js';
import { assessProductScope } from '../../src/lead-discovery/company/product-scope.js';
import { createProviderResponse } from '../../src/lead-discovery/acquisition/trade-data-provider.js';
import { CsvTradeDataProvider } from '../../src/lead-discovery/acquisition/providers/csv-trade-data-provider.js';
import { createLeadDiscoveryEngine } from '../../src/lead-discovery/index.js';
import { LocalLeadDiscoveryAiProvider } from '../../src/lead-discovery/ai/local-ai-provider.js';
import { JsonLeadRepository } from '../../src/lead-discovery/storage/json-lead-repository.js';
import { createEvidence } from '../../src/evidence/evidence-record.js';

const record = {
  importerName: 'ABC CO., LTD',
  hsCode: '732410',
  productDescription: 'stainless steel sink',
  shipmentDate: '2026-07-22',
  value: 18900,
  currency: 'USD',
  source: 'fixture-api',
  sourceType: 'trade_data',
  sourceRecordId: 'api-37',
  sourceUrl: 'https://trade.example/records/api-37',
  retrievedAt: '2026-08-13T00:00:00.000Z'
};
const evidence = createTradeEvidence(record, { provider: 'fixture-api', sourceType: 'api', reliability: 0.9 });
assert.match(evidence.id, /^trade_/);
assert.equal(evidence.type, 'import_activity');
assert.equal(evidence.companyName, 'ABC CO., LTD');
assert.equal(evidence.sourceRecordId, 'api-37');
assert.equal(evidence.sourceUrl, 'https://trade.example/records/api-37');
assert.equal(evidence.confidence, 0.9);

const aggregateEvidence = createTradeEvidence({ ...record, shipmentCount: 37, supplierCount: 8 }, {
  provider: 'fixture-api', sourceType: 'api', reliability: 0.9
});
assert.equal(aggregateEvidence.shipmentCount, 37);
assert.equal(aggregateEvidence.supplierCount, 8);

const evidenceSet = createTradeEvidenceSet([record, { ...record, sourceRecordId: 'api-38' }], {
  provider: 'fixture-api', sourceType: 'api', reliability: 0.9
});
assert.equal(evidenceSet.length, 2);
assert.notEqual(evidenceSet[0].id, evidenceSet[1].id);

const country = { country: 'VN', name: 'Vietnam' };
for (const [retrievedAt, expectedTime] of [
  ['2024-11-09', '2024-11-09'], ['2025-02-09T22:14:00+07:00', '2025-02-09T22:14:00+07:00'], ['invalid-source-time', null]
]) {
  const result = await runTradeDataProviders({
    country, evidenceOrigin: 'fixture',
    providers: [{
      async searchImporters(query) {
        return createProviderResponse({ query, retrievedAt, provider: 'fixture-api', sourceType: 'api', results: [{
          importerName: 'Fixture Importer', importerCountry: 'VN', sourceRecordId: 'fixture-row-1',
          email: ['contact@fixture-importer.example'], shipmentDate: '2025-02-07T12:30:00+07:00'
        }] });
      }
    }]
  });
  assert.equal(result.evidenceRecords[0].retrievedAt, expectedTime);
  assert.equal(result.evidenceRecords[0].eventAt, '2025-02-07T12:30:00+07:00');
  if (expectedTime === null) assert.deepEqual(result.evidenceLinks[0].dateIssues, [{ field: 'retrievedAt', code: 'INVALID_SOURCE_DATE' }]);
  const [company] = result.companies;
  const location = company.facts.find(({ field }) => field === 'importerCountry');
  assert.equal(location.value, 'VN');
  assert.equal(location.status, 'supported');
  const [email] = company.contacts;
  assert.equal(email.status, 'observed');
  assert.equal(email.observedAt, expectedTime);
  assert.equal(company.evidenceRecords.find(({ id }) => id === email.evidenceIds[0]).excerpt, email.value);
}

test('a CSV country default can retrieve a row without establishing the importer country', async () => {
  const csv = await runTradeDataProviders({
    country, evidenceOrigin: 'fixture',
    providers: [new CsvTradeDataProvider({ csv: 'importer,hs\nFixture CSV Importer,732410', defaultCountry: 'VN' })]
  });
  assert.equal(csv.companies[0].country, null);
  assert.equal(csv.companies[0].facts.find(({ field }) => field === 'importerCountry').status, 'unknown');
  assert.equal(csv.observations[0].country.status, 'unknown');
});

console.log('lead discovery trade evidence: pass');

const productValues = ['stainless steel kitchen sink', 'bathroom sink'];
for (const [label, productFields, expected] of [
  ['products only', { products: productValues }, productValues],
  ['productKeywords only', { productKeywords: productValues }, productValues],
  ['both product arrays', { products: [productValues[0]], productKeywords: [productValues[1]] }, productValues],
  ['description plus array', { productDescription: 'bathroom sink', products: productValues }, productValues],
  ['no products', {}, []]
]) {
  test('C preserves actual provider product facts through the JSON repository: ' + label, async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'recon-trade-products-'));
    try {
      const sourceRecordId = 'aggregate-sink-row-1';
      const retrievedAt = '2025-02-09T22:14:00+07:00';
      const repository = new JsonLeadRepository({ directory });
      const engine = await createLeadDiscoveryEngine({
        aiProvider: new LocalLeadDiscoveryAiProvider(), repository, evidenceOrigin: 'fixture',
        dataProviders: [{
          async searchImporters(query) {
            return createProviderResponse({ provider: 'fixture-products-api', sourceType: 'api', query, results: [{
              importerName: 'Aggregate Sink Importer Ltd', importerCountry: 'VN', source: 'Customs office', sourceRecordId, retrievedAt,
              sourceUrl: 'https://trade.example/rows/aggregate-sink-row-1', website: 'https://aggregate-sink.example/',
              email: ['sales@aggregate-sink.example'], hsCodes: ['732410'], companyType: 'importer',
              shipmentCount: 8, dataStatus: 'confirmed', shipmentDate: '2025-02-07T12:30:00+07:00', ...productFields
            }] });
          }
        }]
      });
      const run = await engine.discover({ product: 'stainless steel kitchen sink', country: 'VN' });
      const saved = await repository.getRun(run.id);
      assert.deepEqual(saved, run);
      const [company] = saved.companies;
      assert.deepEqual([...company.productKeywords].sort(), [...expected].sort());
      const products = company.facts.filter(({ field }) => field === 'productMention');
      assert.deepEqual(products.filter(({ status }) => status === 'supported').map(({ value }) => value).sort(), [...expected].sort());
      if (expected.length === 0) {
        assert.deepEqual(products, [{ field: 'productMention', value: null, status: 'unknown', evidenceIds: [], verifiedAt: null }]);
      } else {
        assert.ok(products.every(({ status }) => status === 'supported'));
        for (const item of products) {
          assert.ok(item.evidenceIds.length);
          for (const id of item.evidenceIds) {
            assert.ok(company.evidenceRecordIds.includes(id));
            const evidence = saved.evidenceRecords.find((record) => record.id === id);
            assert.equal(evidence?.sourceRecordId, sourceRecordId);
            assert.equal(evidence.excerpt, item.value);
            assert.equal(evidence.sourceUrl, 'https://trade.example/rows/aggregate-sink-row-1');
            assert.equal(evidence.provider, 'fixture-products-api');
            assert.equal(evidence.origin, 'fixture');
            assert.equal(evidence.retrievedAt, retrievedAt);
            assert.equal(evidence.eventAt, '2025-02-07T12:30:00+07:00');
          }
        }
      }
      assert.equal(saved.leads[0].companyId, company.id);
      assert.deepEqual(saved.leads[0].tradeData.evidenceIds, company.evidenceIds);
      assert.ok(company.evidenceIds.every((id) => saved.tradeData.evidence.some((item) => item.id === id)));
      assert.equal(saved.tradeData.evidence.find(({ id }) => id === company.evidenceIds[0]).source, 'Customs office');
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  });
}

const discoveryInput = {
  country,
  evidenceOrigin: 'fixture',
  productConcept: {
    originalName: 'stainless steel kitchen sink', category: 'stainless steel sanitary ware',
    material: ['stainless steel'], application: ['kitchen'], synonyms: ['stainless steel sink']
  },
  productVocabulary: { en: ['stainless steel kitchen sinks', 'kitchen sink'], vi: ['chậu rửa chén inox'] },
  hsCodes: [{ globalHsCode: { code: '732410' }, confidence: 0.95 }]
};

function shipment(sourceRecordId, fields = {}) {
  return {
    importerName: 'Harbour Supply Ltd',
    importerOrganizationId: 'harbour-supply',
    importerCountry: 'VN',
    exporterCountry: 'CN',
    originCountry: 'TH',
    shipmentDate: '2025-02-07',
    sourceRecordId,
    sourceUrl: `https://trade.example/rows/${sourceRecordId}`,
    ...fields
  };
}

function providerFor(rows, name = 'fixture-scope-api', sourceType = 'api') {
  return {
    async searchImporters(query) {
      return createProviderResponse({ provider: name, query, sourceType, retrievedAt: '2025-02-09', results: rows });
    }
  };
}

function mappingFor(productDescription, { origin = 'fixture', code = '732410', id = 'ev_test_scope_tariff' } = {}) {
  const evidenceRecord = createEvidence({
    id, origin, sourceType: 'hs_country_provider', sourceUrl: 'https://tariff.example/schedule',
    provider: 'fixture-tariff-schedule', excerpt: code + ' ' + productDescription
  });
  return {
    hsMappings: [{ code, productDescription, evidenceIds: [evidenceRecord.id] }],
    hsMappingEvidenceRecords: [evidenceRecord]
  };
}

for (const [description, fields, expected] of [
  ['does not infer importer country from exporter or origin', { importerCountry: null }, 'unknown'],
  ['treats a provider country placeholder as unknown', { importerCountry: 'N/A' }, 'unknown'],
  ['does not treat another explicitly stated importer country as the market', { importerCountry: 'CA' }, 'mismatched'],
  ['preserves contradictory declarations for the same importer country role', { addressCountry: 'CN' }, 'conflicting'],
  ['accepts the importer country independently of exporter and origin', {}, 'matched']
]) {
  test(description, async () => {
    const row = shipment('country-case', { productDescription: 'chậu rửa chén inox', ...fields });
    const result = await runTradeDataProviders({ ...discoveryInput, providers: [providerFor([row])] });
    assert.equal(result.status, 'success');
    assert.equal(result.invalidRecordCount, 0);
    assert.equal(result.companies[0].shipmentCount, expected === 'matched' ? 1 : null);
    const [observation] = result.observations;
    assert.equal(observation.country.status, expected);
    assert.equal(observation.country.relation, expected === 'matched' ? 'importer_country' : null);
    assert.equal(observation.product.status, 'matched');
    if (expected === 'unknown') {
      assert.equal(result.companies[0].facts.find(({ field }) => field === 'importerCountry').status, 'unknown');
    }
    if (expected === 'conflicting') {
      const evidence = new Map(result.evidenceRecords.map((item) => [item.id, item]));
      assert.deepEqual(observation.country.evidenceIds.map((id) => evidence.get(id)?.excerpt).sort(), ['CN', 'VN']);
      assert.deepEqual(result.companies[0].facts.filter(({ field }) => field === 'importerCountry')
        .map(({ value, status }) => [value, status]).sort(), [['CN', 'conflicting'], ['VN', 'conflicting']]);
    }
  });
}

for (const [label, fields, expected, mapping] of [
  ['keeps unrelated explicit products visible', { productDescription: 'cotton socks' }, 'mismatched'],
  ['treats material and application alone as insufficient', { productDescription: 'stainless steel kitchen accessories' }, 'unknown'],
  ['accepts a specific localized product without HS', { productKeywords: ['chậu rửa chén inox'] }, 'matched'],
  ['does not convert a candidate HS into supporting evidence', { hsCode: '732410' }, 'unknown'],
  ['uses a bound, specific tariff mapping with the actual source HS', { hsCode: '732410' }, 'matched',
    mappingFor('Stainless steel kitchen sinks')],
  ['does not apply a broader code by prefix', { hsCode: '73241099' }, 'unknown',
    mappingFor('Stainless steel kitchen sinks')],
  ['does not use a mapping whose cited evidence is unavailable', { hsCode: '732410' }, 'unknown',
    { ...mappingFor('Stainless steel kitchen sinks'), hsMappingEvidenceRecords: [] }],
  ['does not apply a broad sink and wash basin classification to a specific kitchen sink', { hsCode: '732410' }, 'unknown',
    mappingFor('Sinks and wash basins, of stainless steel')],
  ['retains conflict between explicit products and a trusted tariff mapping', { hsCode: '732410', productDescription: 'cotton socks' }, 'conflicting',
    mappingFor('Stainless steel kitchen sinks')],
  ['retains conflict when stated goods specify a different material', { hsCode: '732410', productDescription: 'plastic kitchen sink' }, 'conflicting',
    mappingFor('Stainless steel kitchen sinks')],
  ['retains reverse conflict when a mapped HS is explicitly incompatible', { hsCode: '732410', productDescription: 'stainless steel kitchen sinks' }, 'conflicting',
    mappingFor('Cotton socks')]
]) {
  test(label, async () => {
    const result = await runTradeDataProviders({
      ...discoveryInput, ...mapping, providers: [providerFor([shipment('product-case', fields)])]
    });
    assert.equal(result.invalidRecordCount, 0);
    assert.equal(result.companies[0].importActivity, expected === 'matched');
    const [observation] = result.observations;
    assert.equal(observation.product.status, expected);
    assert.match(observation.legacyEvidenceId, /^trade_/);
    const byId = new Map(result.evidenceRecords.map((item) => [item.id, item]));
    assert.ok(observation.evidenceIds.every((id) => byId.get(id)?.sourceRecordId === 'product-case'));
    if (expected === 'mismatched') {
      assert.ok(result.companies[0].facts.some(({ field, value, status }) =>
        field === 'productMention' && value === fields.productDescription && status === 'supported'));
    }
    if (mapping && ['matched', 'conflicting'].includes(expected)) {
      const references = observation.product.evidenceIds.map((id) => byId.get(id));
      assert.ok(references.some((item) => item?.sourceRecordId === 'product-case' && item.excerpt === fields.hsCode));
      assert.ok(references.some((item) => item?.sourceUrl === 'https://tariff.example/schedule'));
      if (fields.productDescription) {
        assert.ok(references.some((item) => item?.sourceRecordId === 'product-case' && item.excerpt === fields.productDescription));
      }
    }
  });
}

for (const [description, expected] of [
  ['stainless steel kitchen sinks and ceramic floor tiles', { product: 'matched', scope: 'unallocated', count: null }],
  ['stainless steel kitchen sinks / garden benches', { product: 'matched', scope: 'unallocated', count: null }],
  ['stainless steel kitchen sinks, bamboo cutting boards', { product: 'matched', scope: 'unallocated', count: null }],
  ['stainless steel kitchen sinks with drain covers and garden benches with weather covers',
    { product: 'matched', scope: 'unallocated', count: null }],
  ['chậu rửa chén inox và gạch lát sàn', { product: 'matched', scope: 'unallocated', count: null }],
  ['stainless steel kitchen sink replacement drain covers only', { product: 'mismatched', scope: 'excluded', count: null }],
  ['stainless steel kitchen sink, replacement drain covers only', { product: 'mismatched', scope: 'excluded', count: null }],
  ['replacement drain covers for stainless steel kitchen sinks', { product: 'mismatched', scope: 'excluded', count: null }],
  ['cast iron kitchen sinks', { product: 'mismatched', scope: 'excluded', count: null }],
  ['cast iron double bowl kitchen sinks', { product: 'mismatched', scope: 'excluded', count: null }],
  ['kitchen sinks made of copper', { product: 'mismatched', scope: 'excluded', count: null }],
  ['replacement stainless steel kitchen sinks', { product: 'matched', scope: 'target_product', count: 100 }],
  ['stainless steel kitchen sinks with drain covers and mounting clips', { product: 'matched', scope: 'target_product', count: 100 }],
  ['stainless steel kitchen sinks with drain covers and 4 mounting clips', { product: 'matched', scope: 'target_product', count: 100 }],
  ['stainless steel kitchen sinks without drain covers', { product: 'matched', scope: 'target_product', count: 100 }],
  ['chậu rửa chén, inox', { product: 'matched', scope: 'target_product', count: 100 }],
  ['stainless steel kitchen sinks, single bowl', { product: 'matched', scope: 'target_product', count: 100 }],
  ['stainless steel kitchen sinks and stainless steel kitchen sinks with drain boards', { product: 'matched', scope: 'target_product', count: 100 }]
]) {
  test('keeps target metrics consistent with the reported goods: ' + description, async () => {
    const result = await runTradeDataProviders({
      ...discoveryInput,
      providers: [providerFor([shipment('reported-scope-row', { productDescription: description, shipmentCount: 100 })])]
    });
    assert.equal(result.invalidRecordCount, 0);
    assert.equal(result.companies[0].shipmentCount, expected.count);
    assert.equal(result.companies[0].importActivity, expected.scope === 'target_product');
    const [observation] = result.observations;
    assert.equal(observation.product.status, expected.product);
    assert.equal(observation.metricScope, expected.scope);
    assert.equal(observation.reportedMetrics.shipmentCount, 100);
    assert.deepEqual(observation.reportedProducts, [description]);
  });
}

test('uses the cited website excerpt to distinguish requested products from parts', () => {
  const source = createEvidence({
    sourceType: 'company_website', sourceUrl: 'https://fixture-shop.example/products', origin: 'fixture',
    excerpt: 'We distribute replacement drain covers for stainless steel kitchen sinks.'
  });
  const result = assessProductScope([{
    field: 'productMention', value: 'stainless steel kitchen sink', status: 'supported', evidenceIds: [source.id]
  }], { ...discoveryInput, evidenceRecords: [source] });
  assert.equal(result.status, 'mismatched');
  assert.deepEqual(result.evidenceIds, [source.id]);
});

for (const [description, expected] of [
  ['Kitchen sinks, of stainless steel', 'matched'],
  ['Stainless steel kitchen sink replacement covers', 'mismatched'],
  ['Stainless steel kitchen sinks / garden benches', 'unknown']
]) {
  test('keeps the meaning of the complete mapped tariff description: ' + description, async () => {
    const result = await runTradeDataProviders({
      ...discoveryInput, ...mappingFor(description),
      providers: [providerFor([shipment('mapped-description-row', { hsCode: '732410' })])]
    });
    assert.equal(result.observations[0].product.status, expected);
    assert.equal(result.companies[0].shipmentCount, expected === 'matched' ? 1 : null);
  });
}

test('a category-only mapping does not verify a product with known material and use', async () => {
  const result = await runTradeDataProviders({
    ...discoveryInput,
    productConcept: { originalName: 'stainless steel kitchen sink', category: 'sink' },
    ...mappingFor('Sinks'),
    providers: [providerFor([shipment('generic-tariff-case', { hsCode: '732410' })])]
  });
  assert.equal(result.companies[0].importActivity, false);
  assert.equal(result.observations[0].product.status, 'unknown');
});

test('a matched HS code cannot allocate the total for independently reported goods', async () => {
  const description = 'Kitchen sinks. Ceramic floor tiles.';
  const result = await runTradeDataProviders({
    ...discoveryInput, ...mappingFor('Stainless steel kitchen sinks'),
    providers: [providerFor([shipment('mixed-description-hs-row', {
      hsCode: '732410', productDescription: description, shipmentCount: 100, totalValue: 5000, currency: 'USD'
    })])]
  });
  const [observation] = result.observations;
  assert.equal(observation.product.status, 'matched');
  assert.deepEqual(observation.reportedProducts, [description]);
  assert.equal(observation.metricScope, 'unallocated');
  assert.deepEqual(observation.targetMetrics, []);
  assert.equal(result.companies[0].shipmentCount, null);
  assert.equal(result.companies[0].totalValue, null);
});

test('generic vocabulary terms alone do not prove a specific product', async () => {
  const result = await runTradeDataProviders({
    ...discoveryInput,
    productConcept: { originalName: 'stainless steel kitchen sink', category: 'sink' },
    productVocabulary: { en: ['stainless steel', 'kitchen', 'stainless steel kitchen sinks'] },
    providers: [providerFor([shipment('generic-vocabulary-case', { productDescription: 'stainless steel kitchen accessories' })])]
  });
  assert.equal(result.companies[0].importActivity, false);
  assert.equal(result.observations[0].product.status, 'unknown');
});

test('only the matching shipment for the same proved importer contributes target metrics', async () => {
  const result = await runTradeDataProviders({
    ...discoveryInput,
    providers: [providerFor([
      shipment('sink-shipment', { productDescription: 'stainless steel kitchen sink', exporterName: 'Metal Works', value: 100, currency: 'USD' }),
      shipment('sock-shipment', {
        productDescription: 'cotton socks', exporterName: 'Sock Works', value: 900, currency: 'USD', shipmentDate: '2026-09-07'
      })
    ])]
  });
  assert.equal(result.companies.length, 1);
  assert.equal(result.companies[0].shipmentCount, 1);
  assert.equal(result.companies[0].supplierCount, 1);
  assert.equal(result.companies[0].lastImportDate, '2025-02-07');
  assert.equal(result.companies[0].totalValue, 100);
  assert.deepEqual(result.observations.map(({ sourceRecordId, metricScope }) => [sourceRecordId, metricScope]),
    [['sink-shipment', 'target_product'], ['sock-shipment', 'excluded']]);
  assert.deepEqual(result.companies[0].tradeObservations, result.observations);
  assert.deepEqual(result.companies[0].evidenceIds, result.evidence.map(({ id }) => id));
});

test('multiple observations of one provider shipment do not count the shipment twice', async () => {
  const first = shipment('repeated-source-id', { productDescription: 'stainless steel kitchen sink' });
  const result = await runTradeDataProviders({
    ...discoveryInput,
    providers: [providerFor([first, { ...first, productDescription: 'stainless steel kitchen sinks' }])]
  });
  assert.equal(result.companies[0].shipmentCount, 1);
  assert.equal(result.observations.length, 2);
  assert.deepEqual(result.observations.flatMap(({ reportedProducts }) => reportedProducts).sort(),
    ['stainless steel kitchen sink', 'stainless steel kitchen sinks']);
});

test('different supported codes in a mixed aggregate can describe different products', async () => {
  const sink = mappingFor('Stainless steel kitchen sinks');
  const socks = mappingFor('Cotton socks', { code: '611595', id: 'ev_test_socks_schedule' });
  const result = await runTradeDataProviders({
    ...discoveryInput,
    hsMappings: [...sink.hsMappings, ...socks.hsMappings],
    hsMappingEvidenceRecords: [...sink.hsMappingEvidenceRecords, ...socks.hsMappingEvidenceRecords],
    providers: [providerFor([shipment('mixed-codes-row', {
      hsCodes: ['732410', '611595'], products: ['stainless steel kitchen sinks', 'cotton socks'], shipmentCount: 100
    })])]
  });
  assert.equal(result.observations[0].product.status, 'matched');
  assert.equal(result.observations[0].metricScope, 'unallocated');
  assert.equal(result.companies[0].shipmentCount, null);
});

for (const [label, productMetrics, expected] of [
  ['keeps unallocated company totals out of target metrics', undefined, { count: null, value: null, scope: 'unallocated', active: false }],
  ['uses only the explicitly allocated target product totals', [
    { productDescription: 'stainless steel kitchen sinks', shipmentCount: 7, totalValue: 250, currency: 'USD' },
    { productDescription: 'cotton socks', shipmentCount: 93, totalValue: 9750, currency: 'USD' }
  ], { count: 7, value: 250, scope: 'target_product', active: true }]
]) {
  test(label, async () => {
    const result = await runTradeDataProviders({
      ...discoveryInput,
      providers: [providerFor([shipment('mixed-aggregate-row', {
        products: ['stainless steel kitchen sinks', 'cotton socks'], productMetrics,
        shipmentCount: 100, supplierCount: 10, totalValue: 10000, currencies: ['USD']
      })])]
    });
    const [company] = result.companies;
    assert.equal(company.shipmentCount, expected.count);
    assert.equal(company.supplierCount, null);
    assert.equal(company.totalValue, expected.value);
    assert.equal(company.lastImportDate, null);
    assert.equal(company.importActivity, expected.active);
    const [observation] = result.observations;
    assert.equal(observation.product.status, 'matched');
    assert.equal(observation.metricScope, expected.scope);
    assert.equal(observation.reportedMetrics.shipmentCount, 100);
    assert.equal(observation.reportedMetrics.totalValue, 10000);
    if (expected.active) {
      const evidence = new Map(result.evidenceRecords.map((item) => [item.id, item]));
      assert.ok(observation.targetMetrics[0].evidenceIds.some((id) => evidence.get(id)?.excerpt.includes('shipmentCount=7')));
    }
  });
}

test('live aggregation preserves excluded fixture diagnostics without adding their activity', async () => {
  const result = await runTradeDataProviders({
    ...discoveryInput, evidenceOrigin: 'live',
    providers: [
      providerFor([shipment('live-row', { importerCountry: null })], 'live-api'),
      providerFor([shipment('mock-row', { productDescription: 'stainless steel kitchen sinks', shipmentCount: 100 })], 'mock-api', 'mock')
    ]
  });
  assert.equal(result.companies[0].shipmentCount, null);
  assert.equal(result.companies[0].importActivity, false);
  assert.equal(result.companies[0].tradeObservations.length, 1);
  assert.deepEqual(result.evidence.map(({ sourceRecordId }) => sourceRecordId), ['live-row']);
  const mock = result.observations.find(({ sourceRecordId }) => sourceRecordId === 'mock-row');
  assert.equal(mock.origin, 'fixture');
  assert.equal(mock.metricScope, 'excluded');
  const byId = new Map(result.evidenceRecords.map((item) => [item.id, item]));
  assert.ok(mock.evidenceIds.length > 0);
  assert.ok(mock.evidenceIds.every((id) => byId.get(id)?.origin === 'fixture'));
});

test('mock-only trade in a live run remains diagnostic evidence, without an identity candidate', async () => {
  const mockRow = shipment('mock-only-row', { productDescription: 'stainless steel kitchen sinks', shipmentCount: 100 });
  const result = await runTradeDataProviders({
    ...discoveryInput,
    evidenceOrigin: 'live',
    providers: [providerFor([mockRow], 'mock-api', 'mock')]
  });
  assert.equal(result.status, 'mock');
  assert.deepEqual(result.companies, []);
  assert.deepEqual(result.observations.map(({ sourceRecordId, origin, metricScope }) => [sourceRecordId, origin, metricScope]),
    [['mock-only-row', 'fixture', 'excluded']]);
});

function fixedProductAi(productConcept, productVocabulary) {
  return {
    async generateJson({ task }) {
      if (task === 'product_concept') return productConcept;
      if (task === 'product_vocabulary') return productVocabulary;
      if (task === 'global_hs_candidates') return [];
      return null;
    }
  };
}

for (const [furniture, expectedMatch] of [
  ['garden furniture', false], ['office furniture', true], ['garden furniture for customers near our office', false]
]) {
  test('D1 compares the requested office use to website goods: ' + furniture, async () => {
    const companyName = 'Riyadh Contract Furnishings Ltd';
    const url = 'https://riyadhcontractfurnishings.example/products';
    const description = `We are a distributor of ${furniture}.`;
    const organization = {
      '@context': 'https://schema.org', '@type': 'Organization', name: companyName,
      url: 'https://riyadhcontractfurnishings.example/', address: {
        '@type': 'PostalAddress', streetAddress: '24 Market Road', addressLocality: 'Riyadh', addressCountry: 'Saudi Arabia'
      }
    };
    const engine = await createLeadDiscoveryEngine({
      aiProvider: fixedProductAi({ category: 'furniture', synonyms: [] }, { en: ['office furniture'] }),
      evidenceOrigin: 'fixture', maxSearchQueries: 1,
      searchProviders: [{ name: 'fixture-search', async search() { return [{ title: companyName, url, snippet: description }]; } }],
      pageFetcher: { async fetch() {
        return { url, status: 200, html: `<title>${companyName}</title><script type="application/ld+json">`
          + JSON.stringify(organization) + `</script><body><h1>${companyName}</h1><p>${description}</p></body>` };
      } }
    });
    const run = await engine.discover({ product: 'office furniture', country: 'SA', targetCompanyTypes: ['distributor'] });
    assert.equal(run.companies.length, 1);
    assert.equal(run.leads.length, 1);
    const [company] = run.companies;
    const [lead] = run.leads;
    assert.equal(lead.companyId, company.id);
    assert.deepEqual(lead.scopeAssessment, company.scopeAssessment);
    assert.equal(company.scopeAssessment.identity.status, 'supported');
    assert.equal(company.scopeAssessment.country.status, 'matched');
    const fact = company.facts.find(({ field, value }) => field === 'productMention' && value === furniture);
    assert.equal(fact?.status, 'supported');
    assert.ok(fact.evidenceIds.some((id) => run.evidenceRecords.some((item) => item.id === id
      && item.sourceUrl === url && item.origin === 'fixture' && item.excerpt.includes(description))));
    assert.deepEqual({
      productMatched: company.scopeAssessment.product.status === 'matched',
      eligible: company.scopeAssessment.eligibleForVerified,
      verified: lead.qualificationTier === 'verified'
    }, { productMatched: expectedMatch, eligible: expectedMatch, verified: expectedMatch });
  });
}

const followupSinkConcept = {
  category: 'stainless steel kitchen sinks', material: ['stainless steel'], application: ['kitchen'],
  synonyms: ['stainless steel kitchen sink', 'kitchen sink']
};

for (const { label, description, productMetrics, matched, count, value, scope } of [
  { label: 'D2 excludes material belonging to an included accessory',
    description: 'ceramic kitchen sinks with stainless steel drain covers', matched: false, count: null, value: null, scope: 'excluded' },
  { label: 'D2 excludes a material the source explicitly denies',
    description: 'Kitchen sinks made of plastic, not stainless steel.', matched: false, count: null, value: null, scope: 'excluded' },
  { label: 'D2 excludes goods the source explicitly denies importing',
    description: 'No stainless steel kitchen sinks are imported.', matched: false, count: null, value: null, scope: 'excluded' },
  { label: 'D2 excludes a negated material modifier',
    description: 'non-stainless steel kitchen sinks', matched: false, count: null, value: null, scope: 'excluded' },
  { label: 'D2 preserves a full target product with an included accessory',
    description: 'stainless steel kitchen sinks with drain covers', matched: true, count: 100, value: 5000, scope: 'target_product' },
  { label: 'E leaves a comma-separated total unallocated',
    description: 'Stainless steel kitchen sinks, ceramic floor tiles', matched: true, count: null, value: null, scope: 'unallocated' },
  { label: 'E leaves a period-separated total unallocated',
    description: 'Stainless steel kitchen sinks. Ceramic floor tiles.', matched: true, count: null, value: null, scope: 'unallocated' },
  { label: 'E leaves a newline-separated total unallocated',
    description: 'Stainless steel kitchen sinks\nCeramic floor tiles', matched: true, count: null, value: null, scope: 'unallocated' },
  { label: 'E leaves an ideographic-period-separated total unallocated',
    description: 'stainless steel kitchen sinks。ceramic floor tiles', matched: true, count: null, value: null, scope: 'unallocated' },
  { label: 'E assigns the whole total for one complete target product',
    description: 'Stainless steel kitchen sinks', matched: true, count: 100, value: 5000, scope: 'target_product' },
  { label: 'E assigns only the explicitly allocated target metrics',
    description: 'Stainless steel kitchen sinks. Ceramic floor tiles.', matched: true, count: 3, value: 150, scope: 'target_product',
    productMetrics: [
      { productDescription: 'Stainless steel kitchen sinks', shipmentCount: 3, totalValue: 150, currency: 'USD' },
      { productDescription: 'Ceramic floor tiles', shipmentCount: 97, totalValue: 4850, currency: 'USD' }
    ] }
]) {
  test(label, async () => {
    const row = shipment('m12-followup-row', {
      importerOrganizationId: 'harbour-review', productDescription: description, productMetrics,
      shipmentCount: 100, totalValue: 5000, currency: 'USD'
    });
    const engine = await createLeadDiscoveryEngine({
      aiProvider: fixedProductAi(followupSinkConcept, { en: ['stainless steel kitchen sink', 'kitchen sink'] }),
      evidenceOrigin: 'fixture', dataProviders: [providerFor([row])]
    });
    const run = await engine.discover({ product: 'stainless steel kitchen sink', country: 'VN' });
    assert.equal(run.companies.length, 1);
    assert.equal(run.leads.length, 1);
    const [company] = run.companies;
    const [lead] = run.leads;
    assert.equal(lead.companyId, company.id);
    assert.deepEqual(lead.scopeAssessment, company.scopeAssessment);
    assert.equal(company.scopeAssessment.identity.status, 'supported');
    assert.equal(company.scopeAssessment.country.status, 'matched');
    assert.equal(run.tradeData.status, 'success');
    assert.equal(run.tradeData.invalidRecordCount, 0);
    assert.equal(run.tradeData.providerRuns.length, 1);
    assert.equal(run.tradeData.providerRuns[0].status, 'success');
    assert.equal(run.tradeData.observations.length, 1);
    const [observation] = run.tradeData.observations;
    assert.equal(observation.sourceRecordId, row.sourceRecordId);
    assert.equal(observation.sourceUrl, row.sourceUrl);
    assert.equal(observation.origin, 'fixture');
    assert.equal(observation.reportedMetrics.shipmentCount, 100);
    assert.equal(observation.reportedMetrics.totalValue, 5000);
    assert.equal(observation.reportedMetrics.currency, 'USD');
    assert.equal(run.tradeData.importers[0].sourceRecords[0].raw.productDescription, description);
    assert.deepEqual({
      companyProductMatched: company.scopeAssessment.product.status === 'matched',
      rowProductMatched: observation.product.status === 'matched',
      eligible: company.scopeAssessment.eligibleForVerified,
      verified: lead.qualificationTier === 'verified',
      metricScope: observation.metricScope,
      shipmentCount: company.shipmentCount,
      totalValue: company.totalValue,
      importActivity: company.importActivity,
      leadsShipmentCount: lead.tradeData.shipmentCount,
      activityScored: lead.scoreBreakdown.importActivity > 0,
      targetMetrics: observation.targetMetrics.map(({ shipmentCount, totalValue, currency }) => [shipmentCount, totalValue, currency])
    }, {
      companyProductMatched: matched, rowProductMatched: matched, eligible: matched, verified: matched, metricScope: scope,
      shipmentCount: count, totalValue: value, importActivity: count !== null,
      leadsShipmentCount: count, activityScored: count !== null,
      targetMetrics: count === null ? [] : [[count, value, 'USD']]
    });
    assert.ok(observation.reportedProducts.includes(description));
    assert.equal(run.tradeData.evidence.find(({ id }) => id === observation.legacyEvidenceId)?.productDescription, description);
    const fact = company.facts.find(({ field, value }) => field === 'productMention' && value === description);
    assert.equal(fact?.status, 'supported');
    const sourceLink = run.evidenceLinks.trade.find(({ legacyId }) => legacyId === observation.legacyEvidenceId);
    assert.ok(fact.evidenceIds.includes(sourceLink?.evidenceRecordId));
    assert.ok(fact.evidenceIds.some((id) => run.evidenceRecords.some((item) => item.id === id
      && item.excerpt === description.replace(/\s+/g, ' ') && item.origin === 'fixture' && item.sourceRecordId === row.sourceRecordId)));
    if (productMetrics) {
      assert.deepEqual(observation.reportedProductMetrics.map(({ products, shipmentCount, totalValue }) =>
        [products[0], shipmentCount, totalValue]), productMetrics.map((part) => [part.productDescription, part.shipmentCount, part.totalValue]));
      assert.ok(observation.targetMetrics[0].evidenceIds.some((id) =>
        run.evidenceRecords.some((item) => item.id === id && item.excerpt.includes('shipmentCount=3'))));
    }
  });
}

for (const [description, productStatus, qualificationTier, metricScope, shipmentCount, totalValue] of [
  ['Kitchen sinks made of stainless steel', 'matched', 'verified', 'target_product', 100, 5000],
  ['Kitchen sinks with stainless steel bodies', 'matched', 'verified', 'target_product', 100, 5000],
  ['Stainless steel kitchen sinks with no overflow hole', 'matched', 'verified', 'target_product', 100, 5000],
  ['Stainless steel kitchen sinks (no overflow hole)', 'matched', 'verified', 'target_product', 100, 5000],
  ['We do not import cotton socks or stainless steel kitchen sinks.', 'mismatched', 'exploratory', 'excluded', null, null]
]) {
  test('R3 assesses trade descriptions and preserves their source: ' + description, async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'recon-trade-scope-regression-'));
    try {
      const repository = new JsonLeadRepository({ directory });
      const provider = 'scope-regression-api';
      const retrievedAt = '2025-02-09T22:14:00+07:00';
      const row = {
        importerName: 'Harbour Supply Ltd', importerOrganizationId: 'harbour-review', importerCountry: 'VN',
        sourceRecordId: 'scope-regression-row', sourceUrl: 'https://trade.example/rows/scope-regression-row',
        productDescription: description, shipmentCount: 100, totalValue: 5000, currency: 'USD'
      };
      const engine = await createLeadDiscoveryEngine({
        aiProvider: fixedProductAi(followupSinkConcept, { en: ['stainless steel kitchen sink', 'kitchen sink'] }),
        repository, evidenceOrigin: 'fixture',
        dataProviders: [{
          async searchImporters(query) {
            return createProviderResponse({ provider, sourceType: 'api', query, retrievedAt, results: [row] });
          }
        }]
      });
      const discovered = await engine.discover({ product: 'stainless steel kitchen sink', country: 'VN' });
      const run = await repository.getRun(discovered.id);
      assert.deepEqual(run, discovered);
      assert.equal(run.companies.length, 1);
      assert.equal(run.leads.length, 1);
      assert.equal(run.tradeData.observations.length, 1);
      const [company] = run.companies;
      const [lead] = run.leads;
      const [observation] = run.tradeData.observations;
      assert.equal(lead.companyId, company.id);
      assert.deepEqual(lead.scopeAssessment, company.scopeAssessment);
      assert.equal(company.scopeAssessment.identity.status, 'supported');
      assert.equal(company.scopeAssessment.country.status, 'matched');
      assert.equal(run.tradeData.status, 'success');
      assert.equal(run.tradeData.invalidRecordCount, 0);

      assert.deepEqual(run.tradeData.importers[0].sourceRecords[0].raw, row);
      assert.deepEqual(observation.reportedProducts, [description]);
      assert.deepEqual([observation.reportedMetrics.shipmentCount, observation.reportedMetrics.totalValue,
        observation.reportedMetrics.currency], [100, 5000, 'USD']);
      assert.deepEqual([observation.provider, observation.providerSourceType, observation.sourceRecordId,
        observation.sourceUrl, observation.origin, observation.retrievedAt],
      [provider, 'api', row.sourceRecordId, row.sourceUrl, 'fixture', retrievedAt]);

      const legacy = run.tradeData.evidence.find(({ id }) => id === observation.legacyEvidenceId);
      const sourceLink = run.evidenceLinks.trade.find(({ legacyId }) => legacyId === legacy?.id);
      const source = run.evidenceRecords.find(({ id }) => id === sourceLink?.evidenceRecordId);
      assert.ok(lead.tradeData.evidenceIds.includes(legacy?.id));
      assert.equal(legacy?.productDescription, description);
      assert.deepEqual([source?.excerpt, source?.provider, source?.sourceRecordId, source?.sourceUrl,
        source?.origin, source?.retrievedAt, source?.eventAt],
      [description, provider, row.sourceRecordId, row.sourceUrl, 'fixture', retrievedAt, null]);
      const fact = company.facts.find(({ field, value }) => field === 'productMention' && value === description);
      assert.equal(fact?.status, 'supported');
      assert.ok(fact.evidenceIds.includes(source.id));

      assert.deepEqual({
        companyProduct: company.scopeAssessment.product.status,
        rowProduct: observation.product.status,
        eligible: company.scopeAssessment.eligibleForVerified,
        companyTier: company.qualificationTier,
        leadTier: lead.qualificationTier,
        metricScope: observation.metricScope,
        companyShipmentCount: company.shipmentCount,
        leadShipmentCount: lead.tradeData.shipmentCount,
        companyTotalValue: company.totalValue,
        importActivity: company.importActivity,
        importActivityScored: lead.scoreBreakdown.importActivity > 0,
        targetMetrics: observation.targetMetrics.map(({ shipmentCount, totalValue, currency }) => [shipmentCount, totalValue, currency])
      }, {
        companyProduct: productStatus, rowProduct: productStatus, eligible: qualificationTier === 'verified',
        companyTier: qualificationTier, leadTier: qualificationTier, metricScope, companyShipmentCount: shipmentCount,
        leadShipmentCount: shipmentCount, companyTotalValue: totalValue, importActivity: shipmentCount !== null,
        importActivityScored: shipmentCount !== null, targetMetrics: shipmentCount === null ? [] : [[shipmentCount, totalValue, 'USD']]
      });
      assert.ok(company.scopeAssessment.product.evidenceIds.includes(source.id));
      assert.ok(observation.product.evidenceIds.includes(source.id));
      for (const metric of observation.targetMetrics) {
        assert.ok(metric.evidenceIds.includes(source.id));
        assert.ok(metric.evidenceIds.some((id) => run.evidenceRecords.some((item) => item.id === id
          && item.sourceRecordId === row.sourceRecordId && item.excerpt.includes('shipmentCount=100'))));
      }
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  });
}

for (const [productDescription, productStatus, metricScope] of [
  ['Kitchen sinks with a body made of stainless steel', 'matched', 'target_product'],
  ['Kitchen sinks with stainless steel body covers', 'unknown', 'excluded'],
  ['Stainless steel kitchen sinks with ceramic bodies', 'mismatched', 'excluded'],
  ['Kitchen sinks made of stainless steel (no mounting holes)', 'matched', 'target_product'],
  ['No cotton socks or stainless steel kitchen sinks are imported.', 'mismatched', 'excluded'],
  ['We import neither cotton socks nor stainless steel kitchen sinks.', 'mismatched', 'excluded'],
  ['We do not import cotton socks, and we import stainless steel kitchen sinks.', 'matched', 'unallocated'],
  ['We do not import cotton socks. Stainless steel kitchen sinks.', 'matched', 'unallocated'],
  ['Cotton socks with no plastic clips or stainless steel kitchen sinks.', 'matched', 'unallocated']
]) {
  test('R3 respects the object of each clause: ' + productDescription, async () => {
    const result = await runTradeDataProviders({
      ...discoveryInput,
      providers: [providerFor([shipment('product-clause-row', { productDescription, shipmentCount: 100 })])]
    });
    const [observation] = result.observations;
    assert.equal(observation.product.status, productStatus);
    assert.equal(observation.metricScope, metricScope);
  });
}
