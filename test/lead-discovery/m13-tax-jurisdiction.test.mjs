import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createLeadDiscoveryEngine } from '../../src/lead-discovery/index.js';
import { JsonCompanyIndex } from '../../src/lead-discovery/storage/json-company-index.js';
import { runTradeDataProviders } from '../../src/lead-discovery/acquisition/trade-data-runner.js';
import { createProviderResponse } from '../../src/lead-discovery/acquisition/trade-data-provider.js';
import { companyIdentityProfile, createCompanyId, matchCompanyIdentity } from '../../src/lead-discovery/company/company-identity.js';
import { deduplicateCompanies } from '../../src/lead-discovery/company/company-deduplicator.js';
import { isolateIndexedCompany } from '../../src/lead-discovery/storage/indexed-company.js';
import { createEvidence } from '../../src/evidence/evidence-record.js';
import { extractCompany } from '../../src/lead-discovery/company/company-extractor.js';

const product = 'stainless steel kitchen sinks';
const country = { country: 'VN', name: 'Vietnam', countryAliases: ['Vietnam', 'Viet Nam'] };
const timestamp = '2025-02-09T12:00:00Z';
const aiProvider = { async generateJson({ task, input }) {
  return task === 'product_vocabulary' ? { en: [input.productConcept.originalName], vi: [input.productConcept.originalName] }
    : task === 'global_hs_candidates' ? [] : {};
} };
const provider = (rows) => ({ name: 'index-review-offline', async searchImporters(query) {
  return createProviderResponse({ provider: this.name, query, sourceType: 'api', retrievedAt: timestamp, results: rows });
} });
const baseRow = { importerName: 'Harbour Supply Ltd', importerCountry: 'VN', importerTaxId: '12345678',
  sourceRecordId: 'live-shipment', productDescription: product, shipmentDate: '2025-02-01',
  retrievedAt: timestamp, value: 50, currency: 'USD' };

async function fullCompany(row, evidenceOrigin) {
  const run = await runTradeDataProviders({ providers: [provider([row])], country, evidenceOrigin,
    productConcept: { originalName: product }, productVocabulary: { en: [product] }, hsCodes: [] });
  assert.equal(run.companies.length, 1);
  const company = run.companies[0];
  company.id = createCompanyId(company);
  return company;
}
async function withIndex(fn) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'recon-m13-r1-review-'));
  try { await fn(new JsonCompanyIndex({ file: path.join(directory, 'index.json') })); }
  finally { await fs.rm(directory, { recursive: true, force: true }); }
}

for (const taxCountry of ['VN', 'SG']) {
  test('mixed-origin tax identity survives with declared tax jurisdiction ' + taxCountry, async (t) => withIndex(async (index) => {
    const row = { ...baseRow, importerTaxCountry: taxCountry };
    const live = await fullCompany(row, 'live');
    const fixture = await fullCompany({ ...row, sourceRecordId: 'fixture-shipment' }, 'fixture');
    const [mixed] = deduplicateCompanies([live, fixture]);
    await fs.writeFile(index.file, JSON.stringify({ version: 1, companies: [mixed] }));
    const recalled = await index.findCandidates({ countryCode: 'VN', productTerms: [product], evidenceOrigin: 'live' });
    const engine = await createLeadDiscoveryEngine({ aiProvider, companyIndex: index, evidenceOrigin: 'live', dataProviders: [provider([row])] });
    const run = await engine.discover({ product, country: 'VN' });
    t.diagnostic(JSON.stringify({ expectedIdentity: companyIdentityProfile(live).identifiers,
      recalledIdentity: recalled.map((company) => companyIdentityProfile(company).identifiers),
      companyIds: run.companies.map(({ id }) => id), leadTiers: run.leads.map(({ qualificationTier }) => qualificationTier),
      shipmentCounts: run.companies.map(({ shipmentCount }) => shipmentCount) }));
    assert.equal(run.companies.length, 1, 'the same retained source row must not become two companies');
    assert.deepEqual(companyIdentityProfile(recalled[0]).identifiers, companyIdentityProfile(live).identifiers);
    assert.equal(run.companies[0].id, live.id);
    assert.equal(run.leads.length, 1);
    assert.equal(run.companies[0].shipmentCount, 1);
    assert.equal(run.companies[0].totalValue, 50);
    assert.ok(run.evidenceRecords.every(({ origin }) => origin !== 'fixture'));
    const taxFact = recalled[0].facts.find(({ field }) => field === 'importerScopedTaxId');
    assert.equal(taxFact.value, companyIdentityProfile(live).identifiers[0]);
    for (const id of taxFact.evidenceIds) {
      const evidence = run.evidenceRecords.find((item) => item.id === id);
      assert.equal(evidence.sourceRecordId, row.sourceRecordId);
      assert.equal(evidence.retrievedAt, timestamp);
      assert.equal(evidence.origin, 'live');
    }
  }));
}

test('removing an unrelated fixture observation preserves an already fully live tax profile', async (t) => {
  const live = await fullCompany({ ...baseRow, importerTaxCountry: 'SG' }, 'live');
  const foreign = createEvidence({ sourceType: 'search_snippet', sourceUrl: 'https://search.example/fixture',
    title: 'Unrelated prior fixture observation', excerpt: 'fixture only', origin: 'fixture', retrievedAt: timestamp });
  const mixed = { ...live, id: 'historical-harbour-sg', evidenceRecords: [...live.evidenceRecords, foreign] };
  const retained = isolateIndexedCompany(mixed, 'live');
  t.diagnostic(JSON.stringify({ before: companyIdentityProfile(live).identifiers,
    after: companyIdentityProfile(retained).identifiers, match: matchCompanyIdentity(retained, live).decision }));
  assert.deepEqual(companyIdentityProfile(retained).identifiers, companyIdentityProfile(live).identifiers);
  assert.equal(matchCompanyIdentity(retained, live).decision, 'same');
  assert.equal(retained.id, mixed.id);
});

function webCompany({ name = 'Harbour Supply Ltd', uri = 'https://directory.example/company/harbour#organization', origin = 'live',
  taxID = '12345678', website = 'https://harboursupply.example/' } = {}) {
  const url = uri.split('#')[0];
  const organization = { '@type': 'Organization', '@id': uri, name, url: website, taxID,
    address: { '@type': 'PostalAddress', addressCountry: 'Vietnam' }, description: 'We distribute stainless steel kitchen sinks.' };
  const graph = [{ '@type': 'ProfilePage', '@id': url, mainEntity: { '@id': uri } }, organization];
  const html = '<title>' + name + '</title><h1>' + name + '</h1><script type="application/ld+json">'
    + JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }) + '</script><p>We distribute stainless steel kitchen sinks.</p>';
  return extractCompany({ searchResult: { title: name, url, hits: [], sources: [] },
    page: { url, status: 200, html, retrievedAt: timestamp }, country,
    productVocabulary: { en: [product] }, hsCodes: [], evidenceOrigin: origin });
}

test('ordinary current-format web profile survives mixed-origin removal', () => {
  const live = webCompany();
  const fixture = webCompany({ origin: 'fixture' });
  const [mixed] = deduplicateCompanies([live, fixture]);
  const retained = isolateIndexedCompany(mixed, 'live');
  for (const field of ['identifiers', 'profileUrls', 'organizationProfileUrls', 'officialDomains']) {
    assert.deepEqual(companyIdentityProfile(retained)[field], companyIdentityProfile(live)[field], field);
  }
  assert.equal(matchCompanyIdentity(retained, live).decision, 'same');
});

test('two retained live country assertions are not promoted when fixture evidence is removed', async () => {
  const live = await fullCompany(baseRow, 'live');
  const conflictingLive = await fullCompany({ ...baseRow, importerCountry: 'CN', importerTaxCountry: 'VN', sourceRecordId: 'second-live-shipment' }, 'live');
  const fixture = await fullCompany({ ...baseRow, importerCountry: 'SG', importerTaxCountry: 'VN', sourceRecordId: 'fixture-shipment' }, 'fixture');
  const [mixed] = deduplicateCompanies([live, conflictingLive, fixture]);
  const retained = isolateIndexedCompany(mixed, 'live');
  const countries = retained.facts.filter(({ field }) => field === 'importerCountry').map(({ value }) => value).sort();
  assert.deepEqual(countries, ['CN', 'VN']);
  assert.ok(retained.evidenceRecords.every(({ origin }) => origin === 'live'));
});

test('a legacy mixed company cannot use the importer country to reconstruct a missing tax jurisdiction', async () => {
  const live = await fullCompany({ ...baseRow, importerTaxCountry: 'SG' }, 'live');
  const fixture = await fullCompany({ ...baseRow, importerTaxCountry: 'SG', sourceRecordId: 'fixture-shipment' }, 'fixture');
  const [mixed] = deduplicateCompanies([live, fixture]);
  const newFields = new Set(['importerScopedTaxId', 'importerTaxCountry']);
  const removedIds = new Set(mixed.facts.filter(({ field }) => newFields.has(field)).flatMap(({ evidenceIds }) => evidenceIds));
  const legacy = {
    ...mixed,
    facts: mixed.facts.filter(({ field }) => !newFields.has(field)),
    evidenceRecords: mixed.evidenceRecords.filter(({ id }) => !removedIds.has(id)),
    identityProfile: { ...mixed.identityProfile, identifiers: [...mixed.identityProfile.identifiers, 'tax:vn:12345678'],
      evidenceIds: mixed.identityProfile.evidenceIds.filter((id) => !removedIds.has(id)) },
    tradeObservations: mixed.tradeObservations.map((row) => ({ ...row,
      evidenceIds: row.evidenceIds.filter((id) => !removedIds.has(id)) }))
  };
  const retained = isolateIndexedCompany(legacy, 'live');
  assert.ok(retained.facts.some(({ field, value }) => field === 'importerTaxId' && value === '12345678'));
  assert.ok(retained.facts.some(({ field, value }) => field === 'importerCountry' && value === 'VN'));
  assert.deepEqual(companyIdentityProfile(retained).identifiers, []);
  assert.equal(matchCompanyIdentity(retained, live).decision, 'unknown');
  assert.equal(matchCompanyIdentity(retained, await fullCompany(baseRow, 'live')).decision, 'unknown');
});

test('equal tax numbers in different jurisdictions do not collapse adjacent source rows', async () => {
  const source = { ...baseRow, sourceRecordId: null, sourceUrl: 'https://trade.example/all-buyers' };
  const rows = [{ ...source, importerTaxCountry: 'SG' }, { ...source, importerTaxCountry: 'VN' }];
  const engine = await createLeadDiscoveryEngine({ aiProvider, evidenceOrigin: 'live', dataProviders: [provider(rows)] });
  const run = await engine.discover({ product, country: 'VN' });
  assert.equal(run.companies.length, 2);
  assert.equal(run.leads.length, 2);
  assert.deepEqual(run.companies.map(({ identityProfile }) => identityProfile.identifiers[0]).sort(),
    ['tax:sg:12345678', 'tax:vn:12345678']);
  assert.equal(matchCompanyIdentity(...run.companies.map((company) => ({
    ...company, evidenceRecords: run.evidenceRecords.filter(({ id }) => company.evidenceRecordIds.includes(id))
  }))).decision, 'unknown');
});

test('discarded fixture evidence cannot provide a scoped identifier for a live row', async () => {
  const row = { ...baseRow, importerOrganizationId: 'same-organization' };
  const live = await fullCompany({ ...row, importerTaxId: null }, 'live');
  const fixture = await fullCompany({ ...row, importerTaxCountry: 'SG', sourceRecordId: 'fixture-shipment' }, 'fixture');
  const [mixed] = deduplicateCompanies([live, fixture]);
  const retained = isolateIndexedCompany(mixed, 'live');
  assert.deepEqual(companyIdentityProfile(retained).identifiers, companyIdentityProfile(live).identifiers);
  assert.ok(!retained.facts.some(({ field }) => field === 'importerScopedTaxId' || field === 'importerTaxCountry'));
});

test('an unrecognized declared tax jurisdiction remains separate from the known importer country', async () => {
  const company = await fullCompany({ ...baseRow, importerTaxCountry: 'Not a jurisdiction' }, 'live');
  assert.deepEqual(companyIdentityProfile(company).identifiers, []);
  const location = company.facts.find(({ field }) => field === 'importerCountry');
  const reported = company.facts.find(({ field }) => field === 'reportedImporterTaxCountry');
  assert.equal(location.value, 'VN');
  assert.equal(reported.value, 'Not a jurisdiction');
  assert.equal(reported.status, 'supported');
});
