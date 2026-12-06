import assert from 'node:assert/strict';
import { deduplicateCompanies } from '../../src/lead-discovery/company/company-deduplicator.js';
import { tradeImporterToCompany } from '../../src/lead-discovery/acquisition/trade-importer-company-adapter.js';
import { createEvidence, createFact } from '../../src/evidence/evidence-record.js';

const importer = tradeImporterToCompany({
  companyName: 'ABC CO LTD',
  aliases: ['ABC CO LTD'],
  country: 'Vietnam',
  hsCodes: ['732410'],
  products: ['stainless steel sink'],
  shipmentCount: null,
  firstImportDate: null,
  lastImportDate: null,
  supplierCount: null,
  suppliers: [],
  originCountries: [],
  totalValue: null,
  currencies: [],
  sourceRecords: [{ source: 'fixture-csv', sourceUrl: null, sourceRecordId: 'csv-1' }],
  evidenceIds: ['trade_evidence_1'],
  sources: ['trade_data'],
  dataStatus: 'unknown'
}, {
  country: { country: 'VN', name: 'Vietnam' },
  providerMetadata: { provider: 'fixture-csv', sourceType: 'csv', reliability: 0.65 },
  hsConfidenceByCode: new Map([['732410', 0.88]])
});

const websiteCompany = {
  companyName: 'ABC COMPANY LIMITED',
  country: 'Vietnam',
  website: 'https://abc.vn/',
  domain: 'abc.vn',
  email: ['sales@abc.vn'],
  phone: [],
  whatsapp: [],
  sourceUrls: ['https://abc.vn/'],
  sources: [{ sourceType: 'company_website', sourceUrl: 'https://abc.vn/', discoveredAt: '2026-08-13T00:00:00.000Z' }],
  companyType: 'distributor',
  importActivity: false,
  shipmentCount: 0,
  supplierCount: 0,
  lastImportDate: null,
  evidenceIds: ['web_evidence_1'],
  evidence: {
    productRelevance: 0.9,
    hsCodeRelevance: 0.8,
    importActivity: false,
    shipmentCount: 0,
    companyType: 'distributor',
    countryMatch: true,
    sources: []
  }
};

function withRegistration(company, record) {
  const evidence = createEvidence({ origin: 'fixture', title: company.companyName,
    excerpt: company.companyName + ' · registration VN ABC-333', ...record });
  return { ...company, evidenceRecords: [evidence], facts: [createFact('companyName', company.companyName, evidence)],
    identityProfile: { names: [company.companyName], identifiers: ['registration:vn:abc-333'],
      profileUrls: [], officialDomains: [], evidenceIds: [evidence.id] } };
}

const importerCompany = withRegistration(importer, { sourceType: 'trade_data', sourceUrl: 'https://trade.example/abc',
  provider: 'fixture-csv', sourceRecordId: 'csv-1' });
const webCompany = withRegistration(websiteCompany, { sourceType: 'company_website', sourceUrl: 'https://abc.vn/' });

const [merged] = deduplicateCompanies([importerCompany, webCompany], {
  countryAliases: ['Vietnam', 'VN'],
  companySuffixes: ['Co., Ltd', 'Company Limited']
});
assert.equal(merged.website, 'https://abc.vn/');
assert.ok(merged.aliases.includes('ABC CO LTD'));
assert.ok(merged.aliases.includes('ABC COMPANY LIMITED'));
assert.deepEqual(merged.evidenceIds.sort(), ['trade_evidence_1', 'web_evidence_1']);
assert.equal(merged.shipmentCount, null, 'unknown trade data must not become confirmed zero');
assert.equal(merged.tradeDataStatus, 'unknown');
assert.ok(merged.sources.some((source) => source.providerSourceType === 'csv'));
assert.ok(merged.sources.some((source) => source.sourceType === 'company_website'));

const countryNameCompanies = deduplicateCompanies([
  { ...importer, companyName: 'ABC CO LTD', aliases: [] },
  { ...websiteCompany, companyName: 'ABC Vietnam Co., Ltd.', aliases: [] }
], {
  countryAliases: ['Vietnam', 'VN'],
  companySuffixes: ['Co., Ltd', 'Company Limited']
});
assert.equal(countryNameCompanies.length, 2, 'dropping a country word is no basis to merge a trade company with a website');

const [mockRealMerged] = deduplicateCompanies([
  { ...importerCompany, tradeDataStatus: 'mock', shipmentCount: 999 },
  { ...importerCompany, tradeDataStatus: 'confirmed', shipmentCount: 1 }
], {
  countryAliases: ['Vietnam', 'VN'],
  companySuffixes: ['Co., Ltd', 'Company Limited']
});
assert.equal(mockRealMerged.tradeDataStatus, 'confirmed');
assert.equal(mockRealMerged.shipmentCount, 1);

const [multiCurrencyCompany] = deduplicateCompanies([
  { ...importerCompany, currencies: ['USD'], totalValue: 100 },
  { ...importerCompany, currencies: ['VND'], totalValue: 200 }
], {
  countryAliases: ['Vietnam', 'VN'],
  companySuffixes: ['Co., Ltd', 'Company Limited']
});
assert.deepEqual(multiCurrencyCompany.currencies.sort(), ['USD', 'VND']);
assert.equal(multiCurrencyCompany.totalValue, null);

console.log('lead discovery company trade merge: pass');
