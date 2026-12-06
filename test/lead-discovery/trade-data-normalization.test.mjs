import assert from 'node:assert/strict';
import { normalizeTradeRecord } from '../../src/lead-discovery/acquisition/importer-normalizer.js';

const raw = {
  importerName: '  ABC CO., LTD  ',
  importerCountry: 'vn',
  exporterName: 'Steel Supplier Limited',
  exporterCountry: 'cn',
  hsCode: '7324.10',
  productDescription: '  Stainless   steel sink ',
  shipmentDate: '2026/07/22',
  quantity: '1,250.5',
  quantityUnit: ' kg ',
  value: '18,900.25',
  currency: 'usd',
  source: 'fixture-csv',
  sourceType: 'trade_data',
  sourceRecordId: 'row-1',
  sourceUrl: '',
  raw: { buyer_name: 'ABC CO., LTD' }
};

const normalized = normalizeTradeRecord(raw, { defaultCountry: 'VN', retrievedAt: '2026-08-13T00:00:00.000Z' });
assert.equal(normalized.importerName, 'ABC CO., LTD');
assert.equal(normalized.importerNameKey, 'abc');
assert.equal(normalized.importerCountry, 'VN');
assert.equal(normalized.hsCode, '732410');
assert.equal(normalized.shipmentDate, '2026-07-22');
assert.equal(normalized.quantity, 1250.5);
assert.equal(normalized.quantityUnit, 'KG');
assert.equal(normalized.value, 18900.25);
assert.equal(normalized.currency, 'USD');
assert.deepEqual(normalized.raw, { buyer_name: 'ABC CO., LTD' });

assert.equal(normalizeTradeRecord({ hsCode: '732410' }), null, 'a record without importer identity must be invalid');
assert.equal(normalizeTradeRecord({ importerName: 'ABC', hsCode: 'bad' }).hsCode, null);
assert.equal(normalizeTradeRecord({ importerName: 'ABC', quantity: 'unknown' }).quantity, null);

const countryAlias = normalizeTradeRecord({ importerName: 'ABC', importerCountry: 'Vietnam' }, {
  defaultCountry: 'VN', countryAliases: ['Vietnam', 'Viet Nam']
});
assert.equal(countryAlias.importerCountry, 'VN');

console.log('lead discovery trade data normalization: pass');
