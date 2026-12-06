import assert from 'node:assert/strict';
import test from 'node:test';
import { createLeadDiscoveryEngine } from '../../src/lead-discovery/index.js';
import { createProviderResponse } from '../../src/lead-discovery/acquisition/trade-data-provider.js';

const aiProvider = {
  async generateJson({ task }) {
    if (task === 'product_concept') return { category: 'sink', material: ['stainless steel'], application: ['kitchen'], synonyms: [] };
    if (task === 'product_vocabulary') return { vi: ['chậu rửa inox'], en: ['stainless steel sink'] };
    if (task === 'global_hs_candidates') return [{ code: '732410', description: 'Stainless steel sinks', confidence: 0.9, reason: 'match', source: 'test' }];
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
        title: 'Vietnam stainless steel sink market report',
        url: 'https://market-insights.example/vietnam-sink-report',
        snippet: 'Vietnam stainless steel sink demand and product trends.'
      }];
    }
  }],
  pageFetcher: {
    async fetch(url) {
      return {
        url,
        status: 200,
        contentType: 'text/html',
        html: '<html><head><title>Vietnam stainless steel sink market report</title></head><body><h1>Vietnam stainless steel sink market report</h1><p>Vietnam kitchen sink product trends and market growth.</p></body></html>'
      };
    }
  },
  repository: { async saveRun(run) { return run; } },
  maxSearchQueries: 5
});

const result = await engine.discover({ product: { name: '不锈钢厨房水槽' }, country: 'VN' });

assert.deepEqual(result.companies, [], 'an article page must not be modeled as a Company');
assert.deepEqual(result.leads, [], 'keyword presence alone must not create a Lead');
assert.ok(result.filteredLeadCount >= 1);

const aboutUsEngine = await createLeadDiscoveryEngine({
  aiProvider,
  searchProviders: [{
    name: 'fixture-search',
    sourceType: 'search_engine',
    async search() {
      return [{
        title: 'Global Sink Imports LLC',
        url: 'https://globalsinkimports.com/about',
        snippet: 'Importer and distributor of stainless steel sinks.'
      }];
    }
  }],
  pageFetcher: {
    async fetch(url) {
      return {
        url,
        status: 200,
        contentType: 'text/html',
        html: '<html><head><title>Global Sink Imports LLC</title></head><body><h1>About Us</h1><p>Importer and distributor of stainless steel sinks.</p></body></html>'
      };
    }
  },
  repository: { async saveRun(run) { return run; } },
  maxSearchQueries: 1
});
const aboutUsResult = await aboutUsEngine.discover({ product: { name: 'stainless steel kitchen sink' }, country: 'US' });
assert.equal(aboutUsResult.leads.length, 1, 'plausible companies with incomplete country evidence should remain visible');
assert.equal(aboutUsResult.leads[0].qualificationTier, 'exploratory');
assert.equal(aboutUsResult.leads[0].evidence.countryMatch, false, 'the phrase About Us must not be treated as United States country evidence');

const scopeName = 'Sino Sink Supply Ltd';
const scopeUrl = 'https://sinosinksupply.example/products';
const mainAddress = { '@type': 'PostalAddress', streetAddress: '12 Factory Road', addressLocality: 'Shanghai', addressCountry: 'China' };
const localAddress = { '@type': 'PostalAddress', streetAddress: '22 Market Road', addressLocality: 'Hanoi', addressCountry: 'Vietnam' };
const localOffice = { '@type': 'Organization', name: scopeName + ' Vietnam Office', address: localAddress,
  description: 'Vietnam operating office distributing stainless steel kitchen sinks.' };

async function discoverScope({ address = mainAddress, department, extra = '', name = scopeName, url = scopeUrl,
  product = 'stainless steel kitchen sink', provider = aiProvider,
  content = 'We export to Vietnam. We distribute stainless steel kitchen sinks.' } = {}) {
  const organization = { '@context': 'https://schema.org', '@type': 'Organization', name, url, address, department };
  const html = '<title>' + name + '</title><script type="application/ld+json">' + JSON.stringify(organization)
    + '</script><body><h1>' + name + '</h1><p>' + content + '</p>' + extra + '</body>';
  const engine = await createLeadDiscoveryEngine({
    aiProvider: provider, evidenceOrigin: 'fixture', maxSearchQueries: 1,
    searchProviders: [{ name: 'fixture-search', async search() { return [{ title: name, url, snippet: content }]; } }],
    pageFetcher: { async fetch(url) { return { url, status: 200, html, retrievedAt: '2025-02-07T12:30:00Z' }; } }
  });
  return engine.discover({ product, country: 'VN', targetCompanyTypes: ['distributor'] });
}

test('export-market evidence does not convert a China location into a Vietnam qualification', async () => {
  const run = await discoverScope();
  const [company] = run.companies;
  const [lead] = run.leads;
  assert.notEqual(lead.qualificationTier, 'verified');
  assert.equal(company.facts.find(({ field }) => field === 'country').value, 'China');
  const market = company.facts.find(({ field, value }) => field === 'exportMarket' && value === 'Vietnam');
  assert.equal(market?.status, 'supported');
  assert.match(run.evidenceRecords.find(({ id }) => id === market.evidenceIds[0]).excerpt, /export to Vietnam/i);
  assert.equal(company.scopeAssessment.country.status, 'mismatched');
  assert.equal(company.scopeAssessment.country.relation, null);
  assert.equal(lead.evidence.countryMatch, false);
});

test('a Vietnam operating office can qualify without replacing a China headquarters', async () => {
  const run = await discoverScope({ department: localOffice });
  const [company] = run.companies;
  const [lead] = run.leads;
  assert.equal(lead.qualificationTier, 'verified', JSON.stringify(company.scopeAssessment));
  assert.equal(lead.reviewStatus, 'pending');
  assert.equal(company.facts.find(({ field }) => field === 'country').value, 'China');
  assert.equal(company.facts.find(({ field }) => field === 'officeCountry')?.value, 'Vietnam');
  assert.equal(company.scopeAssessment.country.status, 'matched');
  assert.equal(company.scopeAssessment.country.relation, 'office');
  assert.equal(company.scopeAssessment.product.status, 'matched');
  assert.deepEqual(lead.scopeAssessment, company.scopeAssessment);
  const records = new Map(run.evidenceRecords.map((record) => [record.id, record]));
  for (const dimension of ['identity', 'country', 'product']) {
    const ids = company.scopeAssessment[dimension].evidenceIds;
    assert.ok(ids.length && ids.every((id) => records.get(id)?.origin === 'fixture'));
  }
});

test('different declared headquarters countries retain both sources and block qualification', async () => {
  const run = await discoverScope({ address: [mainAddress, localAddress] });
  const [company] = run.companies;
  assert.notEqual(run.leads[0].qualificationTier, 'verified');
  assert.equal(company.scopeAssessment.country.status, 'conflicting');
  assert.deepEqual(company.facts.filter(({ field, status }) => field === 'country' && status === 'conflicting')
    .map(({ value }) => value).sort(), ['China', 'Vietnam']);
  assert.ok(company.scopeAssessment.country.evidenceIds.length >= 2);
});

test('materials, site role and a candidate HS code do not confirm the requested product', async () => {
  const run = await discoverScope({ address: localAddress,
    content: 'Distributor of stainless steel equipment for kitchens. HS 732410.' });
  assert.notEqual(run.leads[0].qualificationTier, 'verified');
  assert.equal(run.companies[0].scopeAssessment.product.status, 'unknown');
  assert.equal(run.leads[0].evidence.hsCodeRelevance, 0);
});

test('trade eligibility cannot join one row’s country to another row with unknown country', async () => {
  const trade = { importerName: 'Separated Importer Ltd', importerOrganizationId: 'separated-org', companyType: 'importer',
    website: 'https://separated.example/', dataStatus: 'confirmed', shipmentCount: 20 };
  const engine = await createLeadDiscoveryEngine({ aiProvider, evidenceOrigin: 'fixture', dataProviders: [{
    name: 'fixture-trade', async searchImporters(query) {
      const items = [
        { sourceRecordId: 'local-socks', importerCountry: 'VN', productDescription: 'cotton socks' },
        { sourceRecordId: 'unlocated-sinks', productDescription: 'stainless steel kitchen sinks' }
      ];
      return createProviderResponse({ query, provider: this.name, sourceType: 'api',
        results: items.map((item) => ({ ...trade, ...item, sourceUrl: 'https://trade.example/' + item.sourceRecordId })) });
    }
  }] });
  const run = await engine.discover({ product: 'stainless steel kitchen sink', country: 'VN' });
  const [company] = run.companies;
  assert.notEqual(company.qualificationTier, 'verified');
  assert.equal(company.shipmentCount, null);
  assert.ok(company.facts.some(({ field, status, value }) => field === 'productMention' && status === 'supported'
    && value === 'stainless steel kitchen sinks'));
  assert.ok(company.scopeAssessment.product.reasonCodes.includes('PRODUCT_COUNTRY_LINK_UNSUPPORTED'));
});

test('a foreign contact block and an explicit role denial cannot qualify the page owner', async () => {
  const run = await discoverScope({ address: localAddress, content:
    'Our products include stainless steel kitchen sinks for lab research. We are not an importer or distributor.',
  extra: '<section><h2>Contact for Beta Distribution Ltd</h2><p>Beta Distribution Ltd is an importer and distributor.</p>'
    + '<a href="mailto:foreign@beta-dist.example">Beta email</a></section>' });
  const [company] = run.companies;
  const [lead] = run.leads;
  assert.equal(company.scopeAssessment.country.status, 'matched');
  assert.equal(company.scopeAssessment.product.status, 'matched');
  assert.notEqual(lead.qualificationTier, 'verified');
  assert.equal(company.companyType, 'unknown');
  assert.deepEqual(company.email, ['foreign@beta-dist.example'], 'legacy flat channel remains compatible');
  assert.equal(lead.scoreBreakdown.contactAvailability, 0);
});

test('an office selling chairs is separate from the headquarters providing the requested sinks', async () => {
  const run = await discoverScope({ content: 'Our Vietnam office sells chairs. We distribute stainless steel kitchen sinks exclusively from our headquarters in China.' });
  const [company] = run.companies;
  assert.ok(company.facts.some(({ field, value }) => field === 'officeCountry' && value === 'Vietnam'));
  assert.equal(company.scopeAssessment.country.relation, null);
  assert.equal(company.scopeAssessment.product.status, 'matched');
  assert.notEqual(company.qualificationTier, 'verified');
});

test('ISO and visible country aliases denote the same headquarters', async () => {
  const run = await discoverScope({ address: { ...localAddress, addressCountry: 'VN' },
    content: 'We are headquartered in Vietnam. We distribute stainless steel kitchen sinks.' });
  const [company] = run.companies;
  assert.equal(company.scopeAssessment.country.status, 'matched');
  assert.equal(company.scopeAssessment.country.relation, 'location');
  assert.equal(company.qualificationTier, 'verified');
  assert.ok(company.facts.filter(({ field, status }) => field === 'country' && status === 'supported').length >= 2);
});

const officeClauseFixture = {
  name: 'Alpha Supplies Ltd', url: 'https://alphasupplies.example/products', product: 'stainless steel kitchen sinks',
  provider: { async generateJson(request) {
    return request.task === 'product_vocabulary'
      ? { vi: ['chậu rửa inox'], en: ['stainless steel kitchen sinks'] } : aiProvider.generateJson(request);
  } }
};

for (const [label, content] of [
  ['coordinated offices', 'We are a distributor. Our Vietnam office sells chairs, and our China office distributes stainless steel kitchen sinks.'],
  ['separate sentences', 'We are a distributor. Our Vietnam office sells chairs. Our China office distributes stainless steel kitchen sinks.']
]) {
  test('M1.2 C one office cannot borrow the other office’s products with ' + label, async () => {
    const run = await discoverScope({ ...officeClauseFixture, content });
    assert.equal(run.companies.length, 1);
    const [company] = run.companies;
    const [lead] = run.leads;
    assert.equal(lead.companyId, company.id);
    assert.equal(company.country, 'China');
    assert.equal(company.scopeAssessment.country.status, 'unknown');
    assert.equal(company.scopeAssessment.country.relation, null);
    assert.equal(company.scopeAssessment.product.status, 'matched');
    assert.equal(company.scopeAssessment.eligibleForVerified, false);
    assert.notEqual(lead.qualificationTier, 'verified');
    const offices = company.facts.filter(({ field }) => field === 'officeCountry').map(({ value }) => value).sort();
    assert.deepEqual(offices, ['China', 'Vietnam']);
    assert.ok(!company.facts.some(({ field, value, status }) => field === 'officeOperatingCountry' && value === 'Vietnam' && status === 'supported'));
    assert.ok(company.facts.some(({ field, value }) => field === 'productMention' && value === 'chairs'));
    assert.ok(company.facts.some(({ field, value }) => field === 'productMention' && value === 'stainless steel kitchen sinks'));
  });
}

test('M1.2 C an explicit Vietnamese sink office still qualifies alongside the China headquarters', async () => {
  const run = await discoverScope({ ...officeClauseFixture,
    content: 'We are a distributor. Our Vietnam office distributes stainless steel kitchen sinks. Our China office sells chairs.' });
  const [company] = run.companies;
  assert.equal(company.country, 'China');
  assert.equal(company.scopeAssessment.country.relation, 'office');
  assert.equal(company.scopeAssessment.product.status, 'matched');
  assert.equal(run.leads[0].qualificationTier, 'verified');
  const reference = company.facts.find(({ field, value }) => field === 'officeOperatingCountry' && value === 'Vietnam');
  assert.match(run.evidenceRecords.find(({ id }) => reference.evidenceIds.includes(id)).excerpt, /Vietnam office distributes stainless steel kitchen sinks/);
});

test('M1.2 C a structured branch with chairs stays distinct from a structured sink branch', async () => {
  const run = await discoverScope({ ...officeClauseFixture, content: 'We are a distributor of stainless steel kitchen sinks.',
    department: [
      { '@type': 'Organization', name: 'Vietnam Office', address: localAddress, description: 'This office sells chairs.' },
      { '@type': 'Organization', name: 'China Office', address: mainAddress, description: 'This office distributes stainless steel kitchen sinks.' }
    ] });
  const [company] = run.companies;
  assert.equal(company.country, 'China');
  assert.equal(company.scopeAssessment.country.status, 'unknown');
  assert.notEqual(company.qualificationTier, 'verified');
  assert.deepEqual(company.facts.filter(({ field }) => field === 'officeOperatingCountry').map(({ value }) => value), ['China']);
});

console.log('lead discovery company qualification: pass');
