import assert from 'node:assert/strict';
import test from 'node:test';
import { aggregateImporterRecords } from '../../src/lead-discovery/acquisition/importer-aggregator.js';
import { createEvidence } from '../../src/evidence/evidence-record.js';

const records = [
  shipment('ABC CO., LTD', '2026-01-10', 'supplier-a', 'CN', '732410', 100, 'USD', 'row-1'),
  shipment('ABC COMPANY LIMITED', '2026-03-18', 'supplier-b', 'TH', '73241010', 200, 'USD', 'row-2'),
  shipment('ABC CO LTD', '2026-07-22', 'supplier-a', 'CN', '732410', 300, 'USD', 'row-3')
];
const [importer] = aggregateImporterRecords(records);

assert.equal(importer.companyName, 'ABC CO., LTD');
assert.deepEqual(importer.aliases.sort(), ['ABC CO LTD', 'ABC CO., LTD', 'ABC COMPANY LIMITED'].sort());
assert.equal(importer.country, 'VN');
assert.equal(importer.shipmentCount, 3);
assert.equal(importer.firstImportDate, '2026-01-10');
assert.equal(importer.lastImportDate, '2026-07-22');
assert.equal(importer.supplierCount, 2);
assert.deepEqual(importer.hsCodes.sort(), ['732410', '73241010']);
assert.deepEqual(importer.originCountries.sort(), ['CN', 'TH']);
assert.equal(importer.totalValue, 600);
assert.deepEqual(importer.currencies, ['USD']);
assert.equal(importer.sourceRecords.length, 3);
assert.equal(importer.dataStatus, 'confirmed');

const [unknown] = aggregateImporterRecords([{
  importerName: 'Unknown Activity Ltd', importerNameKey: 'unknown activity', importerCountry: 'VN',
  exporterName: null, hsCode: null, productDescription: null, shipmentDate: null,
  value: null, currency: null, originCountry: null, sourceRecordId: null, sourceUrl: null, raw: {}
}]);
assert.equal(unknown.shipmentCount, null);
assert.equal(unknown.supplierCount, null);
assert.equal(unknown.dataStatus, 'unknown');

const [zero] = aggregateImporterRecords([{
  importerName: 'Confirmed Zero Ltd', importerNameKey: 'confirmed zero', importerCountry: 'VN',
  aggregate: true, shipmentCount: 0, supplierCount: 0, dataStatus: 'confirmed_zero', raw: {}
}]);
assert.equal(zero.shipmentCount, 0);
assert.equal(zero.dataStatus, 'confirmed_zero');

const [mixedAggregate] = aggregateImporterRecords([
  { ...shipment('Mixed Ltd', '2026-07-22', 'supplier-a', 'CN', '732410', 100, 'USD', 'detail-1'), importerNameKey: 'mixed' },
  {
    importerName: 'Mixed Ltd', importerNameKey: 'mixed', importerCountry: 'VN', aggregate: true,
    shipmentCount: 37, supplierCount: 8, totalValue: 10000, currencies: ['USD'], dataStatus: 'confirmed',
    ...boundImporterIdentity('Mixed Ltd', 'aggregate', 'abc'),
    raw: {}
  }
]);
assert.equal(mixedAggregate.shipmentCount, 37);
assert.equal(mixedAggregate.supplierCount, 8);
assert.equal(mixedAggregate.totalValue, 10000);

const [multiCurrency] = aggregateImporterRecords([
  { ...shipment('Currency Ltd', '2026-07-22', 'supplier-a', 'CN', '732410', 100, 'USD', 'currency-1'), importerNameKey: 'currency' },
  { ...shipment('Currency Ltd', '2026-07-23', 'supplier-b', 'CN', '732410', 200, 'VND', 'currency-2'), importerNameKey: 'currency' }
]);
assert.equal(multiCurrency.totalValue, null, 'values in different currencies must not be added');

const duplicate = { ...shipment('Duplicate Ltd', '2026-07-22', 'supplier-a', 'CN', '732410', 100, 'USD', 'duplicate-1'), importerNameKey: 'duplicate' };
const [deduplicated] = aggregateImporterRecords([duplicate, { ...duplicate }]);
assert.equal(deduplicated.shipmentCount, 1);
assert.equal(deduplicated.totalValue, 100);
assert.equal(deduplicated.sourceRecords.length, 1);

const noIdDuplicate = { ...duplicate, sourceRecordId: null, sourceUrl: null };
const [fingerprintDeduplicated] = aggregateImporterRecords([noIdDuplicate, { ...noIdDuplicate }]);
assert.equal(fingerprintDeduplicated.shipmentCount, 1);

const [unknownCurrency] = aggregateImporterRecords([
  { ...shipment('Unknown Currency Ltd', '2026-07-22', 'supplier-a', 'CN', '732410', 100, 'USD', 'known-currency'), importerNameKey: 'unknown currency' },
  { ...shipment('Unknown Currency Ltd', '2026-07-23', 'supplier-b', 'CN', '732410', 200, null, 'unknown-currency'), importerNameKey: 'unknown currency' }
]);
assert.equal(unknownCurrency.totalValue, null);

test('same named importers with different supported organization IDs keep their own shipment rows', () => {
  const first = shipment('Atlas Imports Ltd', '2026-07-22', 'supplier-a', 'CN', '732410', 100, 'USD', 'atlas-1', 'atlas-hanoi');
  const second = shipment('Atlas Imports Ltd', '2026-07-23', 'supplier-b', 'CN', '732410', 200, 'USD', 'atlas-2', 'atlas-hcmc');
  const result = aggregateImporterRecords([first, second]);
  assert.deepEqual(result.map(({ sourceRecords }) => sourceRecords.map(({ sourceRecordId }) => sourceRecordId)), [['atlas-1'], ['atlas-2']]);
});

test('unknown identity keeps same-country, same-name shipment rows available independently', () => {
  const first = shipment('Atlas Imports Ltd', '2026-07-22', 'supplier-a', 'CN', '732410', 100, 'USD', 'atlas-1', null);
  const second = shipment('Atlas Imports Ltd', '2026-07-23', 'supplier-b', 'CN', '732410', 200, 'USD', 'atlas-2', null);
  const result = aggregateImporterRecords([first, second]);
  assert.deepEqual(result.map(({ shipmentCount }) => shipmentCount), [1, 1]);
});

test('the same supported organization ID can combine differently named importer aliases', () => {
  const first = shipment('Atlas Imports Ltd', '2026-07-22', 'supplier-a', 'CN', '732410', 100, 'USD', 'atlas-1', 'atlas');
  const second = shipment('Metal Works Distribution', '2026-07-23', 'supplier-b', 'CN', '732410', 200, 'USD', 'atlas-2', 'atlas');
  first.importerNameKey = 'atlas imports';
  second.importerNameKey = 'metal works distribution';
  const result = aggregateImporterRecords([first, second]);
  assert.equal(result.length, 1);
  assert.equal(result[0].shipmentCount, 2);
  assert.equal(result[0].totalValue, 300);
});

test('a row that could describe either explicitly different importer stays independent regardless of order', () => {
  const records = [
    shipment('Atlas Imports Ltd', '2026-07-21', 'supplier-a', 'CN', '732410', 100, 'USD', 'atlas-1', 'atlas-hanoi'),
    shipment('Atlas Imports Ltd', '2026-07-22', 'supplier-b', 'CN', '732410', 200, 'USD', 'atlas-2', null),
    shipment('Atlas Imports Ltd', '2026-07-23', 'supplier-c', 'CN', '732410', 300, 'USD', 'atlas-3', 'atlas-hcmc')
  ];
  for (const { identityProfile, evidenceRecords } of records) {
    identityProfile.officialDomains = ['atlas-imports.example'];
    evidenceRecords[0].excerpt += ' · https://atlas-imports.example/';
  }
  for (const rows of [records, [...records].reverse()]) {
    const result = aggregateImporterRecords(rows);
    assert.deepEqual(result.map(({ sourceRecords }) => sourceRecords.map(({ sourceRecordId }) => sourceRecordId)).sort(),
      [['atlas-1'], ['atlas-2'], ['atlas-3']]);
  }
});

function shipment(importerName, shipmentDate, exporterName, originCountry, hsCode, value, currency, sourceRecordId, organizationId = 'abc') {
  return {
    importerName,
    importerNameKey: 'abc',
    importerCountry: 'VN',
    exporterName,
    exporterCountry: originCountry,
    hsCode,
    productDescription: 'stainless steel sink',
    shipmentDate,
    quantity: null,
    quantityUnit: null,
    value,
    currency,
    originCountry,
    source: 'fixture-api',
    sourceType: 'trade_data',
    sourceRecordId,
    sourceUrl: `https://trade.example/record/${sourceRecordId}`,
    retrievedAt: '2026-08-13T00:00:00.000Z',
    ...boundImporterIdentity(importerName, sourceRecordId, organizationId),
    raw: { sourceRecordId }
  };
}

function boundImporterIdentity(importerName, sourceRecordId, organizationId) {
  const record = createEvidence({
    id: `ev_${sourceRecordId}`,
    sourceType: 'trade_data',
    origin: 'fixture',
    sourceUrl: `https://trade.example/record/${sourceRecordId}`,
    provider: 'fixture-api',
    sourceRecordId,
    excerpt: [importerName, organizationId].filter(Boolean).join(' · ')
  });
  return {
    identityProfile: {
      names: [importerName],
      identifiers: organizationId ? [`organization:fixture-api:${organizationId}`] : [],
      evidenceIds: [record.id]
    },
    evidenceRecords: [record]
  };
}

console.log('lead discovery trade data aggregation: pass');
