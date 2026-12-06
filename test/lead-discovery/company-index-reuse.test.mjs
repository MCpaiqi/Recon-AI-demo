import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createLeadDiscoveryEngine } from '../../src/lead-discovery/index.js';
import { JsonCompanyIndex } from '../../src/lead-discovery/storage/json-company-index.js';
import { createProviderResponse } from '../../src/lead-discovery/acquisition/trade-data-provider.js';
import { deduplicateCompanies } from '../../src/lead-discovery/company/company-deduplicator.js';
import { isPlausibleCompanyCandidate } from '../../src/lead-discovery/company/company-qualifier.js';

const temporaryDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'lead-company-index-'));
const companyIndex = new JsonCompanyIndex({ file: path.join(temporaryDirectory, 'companies.json') });
const aiProvider = {
  async generateJson({ task }) {
    if (task === 'product_concept') return { category: 'electrical wiring devices', material: [], application: ['buildings'], synonyms: [] };
    if (task === 'product_vocabulary') return { vi: ['công tắc ổ cắm'], en: ['wall switch socket'] };
    if (task === 'global_hs_candidates') return [{ code: '853650', description: 'Electrical switches', confidence: 0.8, reason: 'match', source: 'test' }];
    return null;
  }
};
const repository = { async saveRun(run) { return run; } };

try {
  const firstEngine = await createLeadDiscoveryEngine({
    aiProvider,
    companyIndex,
    repository,
    maxSearchQueries: 1,
    searchProviders: [{
      name: 'fixture-search',
      sourceType: 'search_engine',
      async search() {
        return [{
          title: 'Viet Switch Distribution JSC',
          url: 'https://vietswitch.vn/',
          snippet: 'Vietnam distributor of wall switch socket and low-voltage wiring devices.'
        }];
      }
    }],
    pageFetcher: {
      async fetch(url) {
        return {
          url,
          status: 200,
          contentType: 'text/html',
          html: '<html><head><meta property="og:site_name" content="Viet Switch Distribution JSC"></head><body><address>Ho Chi Minh City, Vietnam</address><p>Vietnam distributor of wall switch socket and low-voltage wiring devices.</p><a href="mailto:sales@vietswitch.vn">sales@vietswitch.vn</a></body></html>'
        };
      }
    }
  });
  const first = await firstEngine.discover({ product: { name: 'wall switch socket' }, country: 'VN', targetCompanyTypes: ['distributor'] });
  assert.equal(first.companies.length, 1);

  const secondEngine = await createLeadDiscoveryEngine({
    aiProvider,
    companyIndex,
    repository,
    searchProviders: []
  });
  const second = await secondEngine.discover({ product: { name: 'wall switch socket' }, country: 'VN', targetCompanyTypes: ['distributor'] });

  assert.equal(second.reusedCompanyCount, 1);
  assert.equal(second.companies.length, 1, 'a later discovery run should reuse a matching indexed company');
  assert.equal(second.leads.length, 1);
  assert.ok(second.leads[0].sources.some((source) => source.sourceType === 'company_index'));
} finally {
  await fs.rm(temporaryDirectory, { recursive: true, force: true });
}

// These rows retain the office observations and evidence IDs from real runs on 340fa9b.
const legacyOfficeIndex = JSON.parse(await fs.readFile(new URL('../fixtures/m1-2-office-index.json', import.meta.url), 'utf8'));
const sinkName = 'stainless steel kitchen sinks';
const officeName = 'Alpha Supplies Ltd';
const officeUrl = 'https://alphasupplies.example/products';
const doubtfulText = 'We are a distributor. Our Vietnam office sells chairs, and our China office distributes stainless steel kitchen sinks.';
const provedText = 'We are a distributor. Our Vietnam office distributes stainless steel kitchen sinks. Our China office sells chairs.';
const officeProvider = { async generateJson({ task }) {
  if (task === 'product_concept') return { category: 'sink' };
  if (task === 'product_vocabulary') return { en: [sinkName], vi: [sinkName] };
  if (task === 'global_hs_candidates') return [];
  return null;
} };

async function discoverOffice({ oldCompany, content, retrievedAt = '2025-02-07T12:30:00Z' }) {
  const directory = oldCompany ? await fs.mkdtemp(path.join(os.tmpdir(), 'lead-office-index-')) : null;
  const organization = { '@context': 'https://schema.org', '@type': 'Organization', name: officeName,
    url: 'https://alphasupplies.example/', address: { '@type': 'PostalAddress', addressCountry: 'China' } };
  try {
    let index;
    if (directory) {
      const file = path.join(directory, 'companies.json');
      await fs.writeFile(file, JSON.stringify({ version: 1, companies: [oldCompany] }), 'utf8');
      index = new JsonCompanyIndex({ file });
    }
    const engine = await createLeadDiscoveryEngine({ aiProvider: officeProvider, companyIndex: index,
      repository, evidenceOrigin: 'fixture', maxSearchQueries: 1,
      searchProviders: content ? [{ name: 'fixture-search', async search() {
        return [{ url: officeUrl, title: officeName, snippet: content }];
      } }] : [],
      pageFetcher: { async fetch(url) {
        return { url, status: 200, retrievedAt, html: '<title>' + officeName + '</title><script type="application/ld+json">'
          + JSON.stringify(organization) + '</script><body><h1>' + officeName + '</h1><p>' + content + '</p></body>' };
      } }
    });
    return await engine.discover({ product: sinkName, country: 'VN', targetCompanyTypes: ['distributor'] });
  } finally {
    if (directory) await fs.rm(directory, { recursive: true, force: true });
  }
}

function assertOfficeCandidate(run, reused) {
  assert.equal(run.reusedCompanyCount, reused);
  assert.equal(run.companies.length, 1);
  assert.equal(run.leads.length, 1);
  const [company] = run.companies;
  const [lead] = run.leads;
  assert.equal(lead.companyId, company.id);
  assert.deepEqual(lead.scopeAssessment, company.scopeAssessment);
  assert.equal(company.country, 'China');
  assert.equal(company.scopeAssessment.product.status, 'matched');
  for (const office of ['China', 'Vietnam']) {
    assert.ok(company.facts.some(({ field, value, status }) => field === 'officeCountry' && value === office && status === 'supported'));
  }
  return company;
}

function retainedOfficeEvidence(run, oldCompany) {
  const fact = oldCompany.facts.find(({ field, value }) => field === 'officeOperatingCountry' && value === 'Vietnam');
  const [id] = fact.evidenceIds;
  const oldRecord = oldCompany.evidenceRecords.find((record) => record.id === id);
  assert.equal(oldRecord.retrievedAt, '2025-02-07T12:30:00Z');
  assert.deepEqual(run.evidenceRecords.find((record) => record.id === id), oldRecord);
  const [company] = run.companies;
  assert.ok(company.facts.some(({ field, value, status, evidenceIds }) => field === fact.field && value === fact.value
    && status === fact.status && evidenceIds.includes(id)));
  return id;
}

test('R2 a rediscovery rechecks which office the old product evidence actually supports', async (t) => {
  const cold = await discoverOffice({ content: doubtfulText });
  assert.equal(assertOfficeCandidate(cold, 0).scopeAssessment.country.status, 'unknown');
  const run = await discoverOffice({ oldCompany: legacyOfficeIndex.disputed, content: doubtfulText });
  const company = assertOfficeCandidate(run, 1);
  const oldEvidenceId = retainedOfficeEvidence(run, legacyOfficeIndex.disputed);
  t.diagnostic(JSON.stringify({ reusedCompanyCount: run.reusedCompanyCount, companyId: company.id, country: company.country,
    scope: company.scopeAssessment.country, tier: company.qualificationTier, oldEvidenceId }));
  assert.equal(company.scopeAssessment.country.status, 'unknown');
  assert.equal(company.scopeAssessment.country.relation, null);
  assert.equal(company.scopeAssessment.eligibleForVerified, false);
  assert.notEqual(run.leads[0].qualificationTier, 'verified');
  assert.ok(!company.scopeAssessment.country.evidenceIds.includes(oldEvidenceId));
  assert.ok(company.facts.some(({ field, value }) => field === 'productMention' && value === 'chairs'));
});

test('R2 valid office activity stays verified in fresh and cached discoveries', async () => {
  const fresh = await discoverOffice({ content: provedText });
  const cached = await discoverOffice({ oldCompany: legacyOfficeIndex.valid });
  for (const [run, reused] of [[fresh, 0], [cached, 1]]) {
    const company = assertOfficeCandidate(run, reused);
    assert.equal(company.scopeAssessment.country.status, 'matched');
    assert.equal(company.scopeAssessment.country.relation, 'office');
    assert.equal(run.leads[0].qualificationTier, 'verified');
  }
  const oldEvidenceId = retainedOfficeEvidence(cached, legacyOfficeIndex.valid);
  assert.ok(cached.companies[0].scopeAssessment.country.evidenceIds.includes(oldEvidenceId));
});

test('R2 new office-specific activity can qualify alongside an ambiguous older observation', async () => {
  const retrievedAt = '2025-02-09T12:00:00Z';
  const run = await discoverOffice({ oldCompany: legacyOfficeIndex.disputed, content: provedText, retrievedAt });
  const company = assertOfficeCandidate(run, 1);
  const oldEvidenceId = retainedOfficeEvidence(run, legacyOfficeIndex.disputed);
  assert.equal(company.scopeAssessment.country.status, 'matched');
  assert.equal(company.scopeAssessment.country.relation, 'office');
  assert.equal(run.leads[0].qualificationTier, 'verified');
  assert.ok(!company.scopeAssessment.country.evidenceIds.includes(oldEvidenceId));
  assert.ok(run.evidenceRecords.some(({ id, retrievedAt: observed, excerpt }) => company.scopeAssessment.country.evidenceIds.includes(id)
    && observed === retrievedAt && excerpt.includes('Vietnam office distributes stainless steel kitchen sinks')));
});

async function withTemporaryIndex(check) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'recon-m13-index-'));
  try {
    return await check(new JsonCompanyIndex({ file: path.join(directory, 'companies.json') }));
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

test('M1.3 A | old query terms cannot qualify a different product or refresh evidence', () => withTemporaryIndex(async (index) => {
  const old = structuredClone(legacyOfficeIndex.valid);
  const snippet = { ...old.evidenceRecords[0], id: 'old-search-snippet', sourceType: 'search_snippet', provider: 'fixture-search' };
  old.evidenceRecords.push(snippet);
  // v1 could keep the first wrapper source across reads while refreshing the score timestamp again.
  old.evidence.discoveredAt = '2026-12-02T10:00:00Z';
  old.evidence.sources = [
    { sourceType: 'search_engine', sourceUrl: officeUrl, discoveredAt: '2025-02-07T12:30:00Z', evidenceRecordId: snippet.id },
    { sourceType: 'company_index', sourceUrl: officeUrl, discoveredAt: '2026-12-01T10:00:00Z' }
  ];
  old.sources = old.evidence.sources;
  await fs.writeFile(index.file, JSON.stringify({ version: 1, companies: [old] }));
  const returned = {
    findCandidates: (request) => index.findCandidates({ ...request, productTerms: [sinkName] }),
    upsert: (companies, request) => index.upsert(companies, request)
  };
  const engine = await createLeadDiscoveryEngine({
    aiProvider: { async generateJson({ task, input }) {
      if (task === 'product_concept') return { category: input?.originalName || 'fasteners' };
      if (task === 'product_vocabulary') return { en: ['steel bolts'], vi: ['steel bolts'] };
      return [];
    } },
    companyIndex: returned, evidenceOrigin: 'fixture'
  });
  const bolts = await engine.discover({ product: 'steel bolts', country: 'VN' });
  const sinks = await engine.discover({ product: sinkName, country: 'VN' });
  const repeated = await engine.discover({ product: sinkName, country: 'VN' });
  assert.equal(bolts.reusedCompanyCount, 1);
  assert.equal(bolts.leads[0].scoreBreakdown.productRelevance, 0);
  assert.equal(bolts.leads[0].scoreBreakdown.hsCodeRelevance, 0);
  assert.equal(bolts.leads[0].evidence.productHint, false);
  assert.equal(sinks.leads[0].qualificationTier, 'verified');
  for (const run of [bolts, sinks, repeated]) {
    assert.equal(run.leads[0].evidence.discoveredAt, '2025-02-07T12:30:00Z');
    assert.equal(run.leads[0].scoreBreakdown.recency, 0);
    assert.equal(run.leads[0].scoreBreakdown.sourceReliability, 2);
    assert.ok(!run.companies[0].facts.some(({ value }) => value === 'steel bolts'));
    for (const evidence of old.evidenceRecords) assert.deepEqual(run.evidenceRecords.find(({ id }) => id === evidence.id), evidence);
  }
}));

test('M1.3 A | same trade entity survives the second discovery and historical rows are rescoped', () => withTemporaryIndex(async (companyIndex) => {
  const genericAi = { async generateJson({ task }) {
    if (task === 'product_concept') return {};
    if (task === 'product_vocabulary') return {};
    return [];
  } };
  const row = { importerName: 'Harbour Supply Ltd', importerCountry: 'VN', importerOrganizationId: 'harbour',
    website: 'https://harboursupply.example/', retrievedAt: '2025-02-09T22:14:00+07:00', currency: 'USD' };
  const rows = [
    { ...row, sourceRecordId: 'sinks', productDescription: sinkName, shipmentDate: '2025-02-01', value: 50 },
    { ...row, sourceRecordId: 'socks', productDescription: 'cotton socks', shipmentDate: '2025-02-02', value: 70 },
    { ...row, sourceRecordId: 'mixed', productDescription: sinkName + '. Cotton socks.',
      shipmentCount: 100, totalValue: 5000 }
  ].map((item) => ({ ...item, sourceUrl: 'https://trade.example/' + item.sourceRecordId }));
  let count = 0;
  const dataProvider = { name: 'harbour-trade', async searchImporters(query) {
    count += 1;
    return createProviderResponse({ query, provider: this.name, sourceType: 'api', results: count <= 2 ? rows : [] });
  } };
  const engine = await createLeadDiscoveryEngine({ aiProvider: genericAi, dataProviders: [dataProvider], companyIndex,
    evidenceOrigin: 'fixture' });
  const first = await engine.discover({ product: sinkName, country: 'VN' });
  const second = await engine.discover({ product: sinkName, country: 'VN' });
  const third = await engine.discover({ product: 'cotton socks', country: 'VN' });
  assert.equal(first.companies.length, 1);
  assert.equal(second.companies.length, 1);
  assert.equal(third.companies.length, 1);
  assert.equal(second.reusedCompanyCount, 1);
  for (const run of [first, second, third]) {
    assert.equal(run.companies[0].id, first.companies[0].id);
    assert.equal(run.companies[0].shipmentCount, 1);
    assert.equal(run.companies[0].tradeObservations.find(({ sourceRecordId }) => sourceRecordId === 'mixed').metricScope, 'unallocated');
  }
  assert.equal(second.companies[0].totalValue, 50);
  assert.equal(third.companies[0].totalValue, 70);
  assert.equal(third.companies[0].tradeObservations.find(({ sourceRecordId }) => sourceRecordId === 'sinks').metricScope, 'excluded');
  assert.deepEqual(third.leads[0].tradeData.evidenceIds, second.leads[0].tradeData.evidenceIds);
}));

test('M1.3 A | fixture and live index writes of one identity stay separate', () => withTemporaryIndex(async (index) => {
  const fixture = structuredClone(legacyOfficeIndex.valid);
  const live = structuredClone(fixture);
  live.evidenceRecords = live.evidenceRecords.map((record) => ({ ...record, origin: 'live' }));
  const request = { productTerms: [sinkName], country: 'Vietnam', countryCode: 'VN' };
  await index.upsert([fixture], { ...request, evidenceOrigin: 'fixture' });
  assert.deepEqual(await index.findCandidates({ ...request, evidenceOrigin: 'live' }), []);
  await Promise.all([
    new JsonCompanyIndex({ file: index.file }).upsert([live], { ...request, evidenceOrigin: 'live' }),
    index.upsert([fixture], { ...request, evidenceOrigin: 'fixture' })
  ]);
  for (const origin of ['live', 'fixture']) {
    const matches = await index.findCandidates({ ...request, evidenceOrigin: origin });
    assert.equal(matches.length, 1);
    assert.ok(matches[0].evidenceRecords.every((record) => record.origin === origin));
  }
  const mixed = structuredClone(live);
  mixed.evidenceRecords.push({ ...fixture.evidenceRecords[0], id: 'fixture-email' });
  mixed.contacts = [{ id: 'contact-fixture', type: 'email', status: 'observed', value: 'fixture@alphasupplies.example',
    evidenceIds: ['fixture-email'], observedAt: '2025-02-07T12:30:00Z' }];
  mixed.email = ['fixture@alphasupplies.example'];
  await index.upsert([mixed], { ...request, evidenceOrigin: 'live' });
  const liveRows = await index.findCandidates({ ...request, evidenceOrigin: 'live' });
  assert.equal(liveRows.length, 1);
  assert.ok(!liveRows[0].contacts?.some(({ id }) => id === 'contact-fixture'));
  assert.ok(!liveRows[0].email?.includes('fixture@alphasupplies.example'));
}));

test('M1.3 A | an orphan fixture trade row cannot enter live results behind live evidence', () => withTemporaryIndex(async (index) => {
  const old = structuredClone(legacyOfficeIndex.valid);
  old.evidenceRecords = old.evidenceRecords.map((record) => ({ ...record, origin: 'live' }));
  const userEvidence = { ...old.evidenceRecords[0], id: 'user-contact-evidence', origin: 'user' };
  old.evidenceRecords.push(userEvidence);
  old.contacts = [{ id: 'historical-user-contact', type: 'email', status: 'observed', value: 'sales@alphasupplies.example',
    evidenceIds: [userEvidence.id], observedAt: userEvidence.retrievedAt }];
  old.sources = [
    { sourceType: 'company_website', sourceUrl: officeUrl },
    { sourceType: 'trade_data', sourceUrl: 'https://fixture.example/trade', evidenceRecordId: 'fixture-row-only' }
  ];
  old.evidence.sources = old.sources;
  old.tradeDataStatus = 'confirmed';
  old.tradeObservations = [{ origin: 'fixture', provider: 'fixture-trade', providerSourceType: 'api',
    evidenceIds: ['fixture-row-only'], sourceUrl: 'https://fixture.example/trade', reportedMetrics: { shipmentCount: 99 } }];
  await fs.writeFile(index.file, JSON.stringify({ version: 1, companies: [old] }));
  const engine = await createLeadDiscoveryEngine({ aiProvider: officeProvider, companyIndex: index, evidenceOrigin: 'live' });
  const run = await engine.discover({ product: sinkName, country: 'VN' });
  assert.ok(!JSON.stringify(run).includes('fixture-row-only'));
  assert.ok(!JSON.stringify(run).includes('https://fixture.example/trade'));
  assert.equal(run.leads[0].scoreBreakdown.sourceReliability, 4);
  assert.equal(run.companies[0].contacts[0].id, 'historical-user-contact');
  assert.deepEqual(run.evidenceRecords.find(({ id }) => id === userEvidence.id), userEvidence);
}));

test('M1.3 A | role-based recall recognizes an office without legacy hints and preserves export uncertainty', () => withTemporaryIndex(async (index) => {
  const local = structuredClone(legacyOfficeIndex.valid);
  delete local.evidence.indexCountryHint;
  const exporter = structuredClone(local);
  const name = 'Beta Export Supply Ltd';
  exporter.id = 'historical-exporter';
  exporter.companyName = name;
  exporter.website = 'https://beta.example/';
  exporter.identityProfile = undefined;
  exporter.evidenceRecords = exporter.evidenceRecords.map((record) => ({ ...record, id: 'beta-' + record.id,
    title: name, sourceUrl: exporter.website }));
  exporter.facts = exporter.facts.filter(({ field }) => !['officeOperatingCountry'].includes(field))
    .filter(({ field, value }) => field !== 'officeCountry' || value === 'Vietnam')
    .map((fact) => ({ ...fact, field: fact.field === 'officeCountry' ? 'exportMarket' : fact.field,
      value: fact.field === 'companyName' ? name : fact.field === 'website' ? exporter.website : fact.value,
      evidenceIds: fact.evidenceIds.map((id) => 'beta-' + id) }));
  await fs.writeFile(index.file, JSON.stringify({ version: 1, companies: [local, exporter, {
    id: 'legacy-unproved', companyName: 'Legacy Listing', companyType: 'distributor',
    country: 'VN', indexTerms: [sinkName], qualificationTier: 'verified', shipmentCount: 55, totalValue: 6000,
    tradeDataStatus: 'confirmed', evidence: { productHint: true, productRelevance: 1, hsCodeRelevance: 1 }
  }] }));
  const engine = await createLeadDiscoveryEngine({ aiProvider: officeProvider, companyIndex: index, evidenceOrigin: 'fixture' });
  const run = await engine.discover({ product: sinkName, country: 'VN' });
  assert.equal(run.reusedCompanyCount, 3);
  const companies = new Map(run.companies.map((company) => [company.companyName, company]));
  assert.equal(companies.get(officeName).scopeAssessment.country.relation, 'office');
  assert.equal(companies.get(name).scopeAssessment.country.status, 'mismatched');
  assert.ok(companies.get(name).scopeAssessment.country.reasonCodes.includes('COUNTRY_MARKET_ONLY'));
  const legacy = companies.get('Legacy Listing');
  assert.equal(legacy.qualificationTier, 'exploratory');
  assert.equal(legacy.shipmentCount ?? null, null);
  assert.equal(legacy.totalValue ?? null, null);
}));

test('M1.3 A | explicit low name confidence remains a rejection after identity merge', () => {
  const unscored = structuredClone(legacyOfficeIndex.valid);
  delete unscored.evidence.companyNameConfidence;
  const low = { ...unscored, evidence: { ...unscored.evidence, companyNameConfidence: 0.1 } };
  const [merged] = deduplicateCompanies([unscored, low]);
  assert.equal(merged.evidence.companyNameConfidence, 0.1);
  assert.equal(isPlausibleCompanyCandidate(merged), false);
});

test('M1.3 A | different same-day shipments without source IDs survive cache reuse', () => withTemporaryIndex(async (companyIndex) => {
  let calls = 0;
  const engine = await createLeadDiscoveryEngine({
    aiProvider: officeProvider, evidenceOrigin: 'fixture', companyIndex,
    dataProviders: [{ name: 'report-fixture', async searchImporters(query) {
      const results = ++calls === 1 ? ['Alpha', 'Beta'].map((name, index) => ({
        importerName: 'Harbour Supply Ltd', importerCountry: 'VN', importerOrganizationId: 'harbour',
        website: 'https://harboursupply.example/', exporterName: name,
        productDescription: sinkName, currency: 'USD', shipmentDate: '2025-02-01',
        value: index ? 70 : 50, sourceUrl: 'https://trade.example/shared-report', retrievedAt: '2025-02-09'
      })) : [];
      return createProviderResponse({ query, provider: this.name, sourceType: 'api', results });
    } }]
  });
  const input = { product: sinkName, country: 'VN' };
  for (const run of [await engine.discover(input), await engine.discover(input), await engine.discover(input)]) {
    const [company] = run.companies;
    assert.equal(company.shipmentCount, 2);
    assert.equal(company.totalValue, 120);
    assert.equal(company.supplierCount, 2);
    assert.equal(company.tradeObservations.length, 2);
  }
}));

test('M1.3 A | cached mixed trade rows allocate only the newly requested explicit part', () => withTemporaryIndex(async (companyIndex) => {
  const genericAi = { async generateJson({ task }) {
    if (task === 'product_concept' || task === 'product_vocabulary') return {};
    return [];
  } };
  let populated = false;
  const engine = await createLeadDiscoveryEngine({ aiProvider: genericAi, evidenceOrigin: 'fixture', companyIndex,
    dataProviders: [{ name: 'allocation-fixture', async searchImporters(query) {
      const results = populated ? [] : [{
        importerName: 'Harbour Supply Ltd', importerCountry: 'VN', importerOrganizationId: 'harbour',
        website: 'https://harboursupply.example/', sourceRecordId: 'mixed-explicit',
        sourceUrl: 'https://trade.example/mixed-explicit', retrievedAt: '2025-02-09',
        productDescription: sinkName + '. Cotton socks.', shipmentCount: 100, totalValue: 5000, currency: 'USD',
        productMetrics: [{ productDescription: sinkName, shipmentCount: 3, totalValue: 150, currency: 'USD' },
          { productDescription: 'cotton socks', shipmentCount: 4, totalValue: 90, currency: 'USD' }]
      }];
      populated = true;
      return createProviderResponse({ query, provider: this.name, sourceType: 'api', results });
    } }]
  });
  const first = await engine.discover({ product: sinkName, country: 'VN' });
  const second = await engine.discover({ product: 'cotton socks', country: 'VN' });
  assert.equal(first.companies[0].shipmentCount, 3);
  assert.equal(first.companies[0].totalValue, 150);
  assert.equal(second.companies[0].shipmentCount, 4);
  assert.equal(second.companies[0].totalValue, 90);
  const [observation] = second.tradeData.observations;
  assert.equal(observation.reportedMetrics.shipmentCount, 100);
  assert.deepEqual(observation.targetMetrics.map(({ shipmentCount }) => shipmentCount), [4]);
  assert.equal(observation.retrievedAt, '2025-02-09');
}));

console.log('lead discovery company index reuse: pass');
