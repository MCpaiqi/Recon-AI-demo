import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLeadDiscoveryEngine } from '../../src/lead-discovery/index.js';
import { enrichCompaniesFromSearch } from '../../src/lead-discovery/acquisition/company-enrichment-runner.js';
import { runSearchQueries } from '../../src/lead-discovery/acquisition/search-runner.js';
import { extractCompany } from '../../src/lead-discovery/company/company-extractor.js';
import { generateCompanyEnrichmentQueries } from '../../src/lead-discovery/query/query-generator.js';
import { createEvidence } from '../../src/evidence/evidence-record.js';

const country = { country: 'VN', name: 'Vietnam', countryAliases: ['Vietnam', 'VN'], cities: ['Ho Chi Minh City'] };
const productVocabulary = { en: ['stainless steel sink', 'cotton socks'] };
const acquiredAt = '2025-09-12T08:00:05+07:00';

const aiProvider = {
  async generateJson({ task }) {
    if (task === 'product_concept') return { category: 'sink', material: ['stainless steel'], application: ['kitchen'], synonyms: [] };
    if (task === 'product_vocabulary') return { vi: ['chậu rửa inox'], en: ['stainless steel sink'] };
    if (task === 'global_hs_candidates') return [{ code: '732410', description: 'Stainless steel sinks', confidence: 0.9, reason: 'match', source: 'test' }];
    return null;
  }
};

const searchProvider = {
  name: 'fixture-search',
  sourceType: 'search_engine',
  async search(_query, options) {
    if (options.stage === 'company') {
      return [{ title: 'Emerging Sink Vietnam', url: 'https://emergingsink.vn/', snippet: 'Official company website' }];
    }
    if (['contact'].includes(options.stage)) return [];
    return [
      { title: 'Emerging Sink Trading Co., Ltd', url: 'https://directory.example/emerging-trading', snippet: 'Vietnam importer of stainless steel sinks' },
      { title: 'Emerging Sink Co., Ltd', url: 'https://directory.example/emerging', snippet: 'Vietnam distributor of stainless steel sinks' }
    ];
  }
};

const fetchedUrls = [];
const pageFetcher = {
  async fetch(url) {
    fetchedUrls.push(url);
    if (url.includes('emergingsink.vn')) {
      return organizationPage(url, {
        name: 'Emerging Sink Vietnam', legalName: 'Emerging Sink Co., Ltd', alternateName: 'Emerging Sink Trading Co., Ltd',
        taxID: 'EMERGING-001', url: 'https://emergingsink.vn/'
      }, '<address>12 Nguyen Hue, Ho Chi Minh City, Vietnam</address><p>Vietnam importer and distributor of stainless steel sinks.</p>'
        + '<a href="mailto:sales@emergingsink.vn">sales@emergingsink.vn</a>');
    }
    const name = url.includes('trading') ? 'Emerging Sink Trading Co., Ltd' : 'Emerging Sink Co., Ltd';
    return organizationPage(url, { name, taxID: 'EMERGING-001', url: 'https://emergingsink.vn/' },
      '<p>Vietnam importer and distributor of stainless steel sinks.</p>');
  }
};

const engine = await createLeadDiscoveryEngine({
  aiProvider,
  searchProviders: [searchProvider],
  pageFetcher,
  repository: { async saveRun(run) { return run; } },
  maxSearchQueries: 5,
  evidenceOrigin: 'fixture'
});

test('the normal discovery path enriches an official site with a corroborated identifier and aliases', async () => {
  const result = await engine.discover({ product: { name: 'stainless steel sink' }, country: 'VN' });

  assert.ok(fetchedUrls.some((url) => url.includes('emergingsink.vn')), 'plausible candidates must reach official-site enrichment before qualification');
  assert.equal(result.companies.length, 1, 'the directory and website describe the same organization');
  assert.equal(result.leads.length, 1);
  assert.equal(result.companies[0].domain, 'emergingsink.vn');
  assert.deepEqual(result.companies[0].email, ['sales@emergingsink.vn']);
});

test('the fetched subject takes precedence over the expected company and a stale search title', async () => {
  const sourceUrl = 'https://alpha.example/catalog';
  const pageUrl = 'https://beta.example/stationery';
  const discovery = await runSearchQueries({
    queries: [{ stage: 'company', language: 'en', query: 'Alpha Corporation', companyName: 'Alpha Corporation' }],
    providers: [{ name: 'fixture-search', async search() { return [
      { url: sourceUrl, title: 'Alpha Corporation', snippet: 'Alpha Corporation distributes cotton socks.' }
    ]; } }],
    country,
    evidenceOrigin: 'fixture'
  });
  const data = {
    searchResult: discovery.results[0], country, productVocabulary, hsCodes: [], evidenceOrigin: 'fixture',
    page: { url: pageUrl, status: 200, retrievedAt: acquiredAt,
      html: '<title>Beta Supplies</title><h1>Beta Supplies</h1><p>Beta Supplies sells stationery.</p>' }
  };

  for (const expectedCompanyName of ['Alpha Corporation', undefined]) {
    const company = extractCompany({ ...data, expectedCompanyName });
    assert.equal(company.companyName, 'Beta Supplies');
    assert.ok(company.evidence.companyNameConfidence < 1);
    assert.deepEqual(company.productKeywords, [], 'the Alpha search excerpt must not supply Beta scoring inputs');
    const name = company.facts.find(({ field }) => field === 'companyName');
    assert.equal(name.status, 'supported');
    assert.deepEqual(company.evidenceRecords.filter(({ id }) => name.evidenceIds.includes(id)).map(({ sourceUrl }) => sourceUrl), [pageUrl]);
    assert.ok(company.evidenceRecords.some((record) => record.sourceUrl === sourceUrl));
  }
});

test('the fetched company heading identifies the subject of a page without a title', () => {
  const url = 'https://beta.example/contact';
  const result = extractCompany({
    searchResult: { url, title: 'Alpha Corporation', snippet: 'Alpha Corporation distributes cotton socks.', sources: [] },
    page: { url, status: 200, retrievedAt: acquiredAt, html: '<h1>Beta LLC</h1><p>Beta LLC sells stationery.</p>' },
    country, productVocabulary, hsCodes: [], evidenceOrigin: 'fixture'
  });

  assert.equal(result.companyName, 'Beta LLC');
  assert.deepEqual(result.productKeywords, []);
  const name = result.facts.find(({ field }) => field === 'companyName');
  assert.equal(name.status, 'supported');
  assert.ok(result.evidenceRecords.some(({ id, sourceUrl, excerpt }) => name.evidenceIds.includes(id)
    && sourceUrl === url && excerpt.includes('Beta LLC')));
});

test('a directory profile exposes the actual organization and supported subject values', () => {
  const url = 'https://directory.example/company-a';
  const orgId = `${url}#organization`;
  const result = extractCompany({
    searchResult: { url, title: 'Directory publisher', snippet: '', sources: [{ sourceType: 'b2b_directory' }] },
    page: {
      url, status: 200, retrievedAt: acquiredAt, provider: 'fixture-directory', sourceRecordId: 'profile-a',
      html: '<title>Alpha LLC | Directory Publisher</title><h1>Alpha LLC</h1>'
        + '<script type="application/ld+json">' + JSON.stringify({ '@graph': [
          { '@type': 'Organization', '@id': 'https://directory.example/#publisher', name: 'Directory Publisher' },
          { '@type': 'ProfilePage', url, mainEntity: { '@id': orgId } },
          { '@type': 'Organization', '@id': orgId, name: 'Alpha LLC', legalName: 'Alpha Export LLC',
            alternateName: 'Alpha Exports', identifier: 'A42' }
        ] }) + '</script>'
        + '<section><h2>Contact Alpha LLC</h2><a href="mailto:orders@alpha.example">Alpha LLC email</a></section>'
    },
    country, productVocabulary, hsCodes: [], evidenceOrigin: 'fixture'
  });

  assert.equal(result.companyName, 'Alpha LLC');
  assert.equal(result.website, null);
  assert.deepEqual(result.identityProfile.names, ['Alpha LLC', 'Alpha Export LLC', 'Alpha Exports']);
  assert.deepEqual(result.identityProfile.identifiers, ['organization:directory.example:A42']);
  assert.ok(result.identityProfile.profileUrls.includes(orgId));
  assert.deepEqual(result.identityProfile.officialDomains, []);
  for (const id of result.identityProfile.evidenceIds) {
    const record = result.evidenceRecords.find((evidence) => evidence.id === id);
    assert.equal(record?.sourceUrl, url);
    assert.equal(record?.retrievedAt, acquiredAt);
    assert.equal(record?.provider, 'fixture-directory');
    assert.equal(record?.sourceRecordId, 'profile-a');
  }
  assert.ok(result.identityProfile.evidenceIds.length > 0);
  assert.equal(result.contacts.find(({ value }) => value === 'orders@alpha.example')?.status, 'observed');
});

test('one shared query routes two homonymous organizations by their corroborated identities', async () => {
  const firstUrl = 'https://twin.example/contact';
  const secondUrl = 'https://twin.vn/contact';
  const targets = [
    candidate('Twin LLC', { candidateRef: 'twin-a', identifiers: ['tax:TWIN-001'] }),
    candidate('Twin LLC', { candidateRef: 'twin-b', identifiers: ['tax:TWIN-002'] })
  ];
  const calls = { queries: [], pages: [] };
  const result = await enrich(targets, [
    { url: firstUrl, title: 'Twin LLC' }, { url: `${firstUrl}#address`, title: 'Twin LLC address' },
    { url: secondUrl, title: 'Twin LLC' }
  ], (url) => {
    const second = url === secondUrl;
    const email = second ? 'second@twin.vn' : 'first@twin.example';
    return organizationPage(url, { name: 'Twin LLC', taxID: second ? 'TWIN-002' : 'TWIN-001', url },
      `<a href="mailto:${email}">Twin LLC email</a>`);
  }, calls);

  assert.deepEqual(calls.queries, ['"Twin LLC" Vietnam website']);
  assert.deepEqual(result.companies.map(({ email }) => email), [['first@twin.example'], ['second@twin.vn']]);
  assert.deepEqual(calls.pages, [firstUrl, secondUrl]);
  assert.deepEqual(result.companies[0].evidenceRecords.filter(({ sourceType }) => sourceType === 'search_snippet')
    .map(({ sourceUrl }) => sourceUrl), [firstUrl, `${firstUrl}#address`]);
  assert.equal(result.companies[1].evidenceRecords.filter(({ sourceType }) => sourceType === 'search_snippet').length, 1);
});

test('a wrong-subject redirect retains its evidence and leaves the target unchanged', async () => {
  const original = candidate('Alpha LLC', { identifiers: ['tax:ALPHA-001'] });
  const result = await enrich([structuredClone(original)], [
    { url: 'https://alpha.example/contact', title: 'Alpha LLC', snippet: 'Contact Alpha LLC.' }
  ], () => organizationPage('https://beta.example/contact', { name: 'Beta LLC', taxID: 'BETAB-001' },
    '<address>12 Beta Road, Ho Chi Minh City, Vietnam</address><p>Distributor of cotton socks.</p>'
    + '<a href="mailto:sales@beta.example">Beta LLC sales email</a>'));

  const alpha = result.companies.find(({ companyName }) => companyName === 'Alpha LLC');
  assert.deepEqual(alpha, original);
  const betaEvidence = result.evidenceRecords.filter(({ sourceUrl }) => sourceUrl === 'https://beta.example/contact');
  assert.ok(betaEvidence.some(({ excerpt }) => /Beta LLC/.test(excerpt)));
  const rejection = result.warnings.find(({ decision }) => decision === 'different');
  assert.ok(rejection?.reasonCodes.length, 'the retained observation must have an identity mismatch reason');
  assert.ok(rejection.evidenceIds.some((id) => betaEvidence.some((evidence) => evidence.id === id)));
  const [search] = result.searchObservations;
  assert.equal(search.query, '"Alpha LLC" Vietnam website');
  assert.ok(result.evidenceRecords.some(({ id, sourceUrl }) => id === search.evidenceRecordId && sourceUrl === search.sourceUrl));
  assert.ok(!result.warnings.some(({ code }) => code === 'SEARCH_PROVIDER_ERROR'));
});

test('same name without identity corroboration leaves website and contact unassigned', async () => {
  const original = candidate('Alpha LLC');
  const url = 'https://alpha.example/contact';
  const result = await enrich([structuredClone(original)], [{ url, title: 'Alpha LLC' }],
    () => organizationPage(url, { name: 'Alpha LLC' }, '<a href="mailto:office@alpha.example">Alpha LLC email</a>'));

  const target = result.companies.find(({ companyName }) => companyName === 'Alpha LLC');
  assert.deepEqual(target, original);
  assert.ok(result.evidenceRecords.some(({ excerpt }) => excerpt.includes('office@alpha.example')));
  assert.ok(result.warnings.some(({ decision, reasonCodes }) => decision === 'unknown' && reasonCodes.length > 0));
});

test('one page cannot enrich multiple targets whose organization identifiers conflict', async () => {
  const original = [
    candidate('Twin LLC', { identifiers: ['tax:TWIN-001'], officialDomains: ['twin.example'] }),
    candidate('Twin LLC', { identifiers: ['tax:TWIN-002'], officialDomains: ['twin.example'] })
  ];
  const url = 'https://twin.example/contact';
  const result = await enrich(structuredClone(original), [{ url, title: 'Twin LLC' }],
    () => organizationPage(url, { name: 'Twin LLC' }, '<a href="mailto:desk@twin.example">Twin LLC email</a>'));

  assert.deepEqual(result.companies, original);
  assert.equal(result.warnings.filter(({ decision, reasonCodes }) => decision === 'unknown'
    && reasonCodes.includes('IDENTITY_AMBIGUOUS_ENRICHMENT_TARGETS')).length, 2);
  assert.ok(result.evidenceRecords.some(({ excerpt }) => excerpt.includes('desk@twin.example')));
});

function candidate(companyName, { candidateRef, identifiers = [], officialDomains = [] } = {}) {
  const evidenceRecords = identifiers.length ? [createEvidence({
    sourceUrl: `https://directory.example/${identifiers[0].split(':').at(-1)}`,
    sourceType: 'company_website', title: companyName, excerpt: [companyName, ...identifiers, ...officialDomains].join(' · '),
    retrievedAt: acquiredAt, origin: 'fixture'
  })] : [];
  return {
    ...(candidateRef ? { candidateRef } : {}), companyName, country: '', city: '', address: '', domain: '', website: null,
    email: [], phone: [], whatsapp: [], linkedin: null, companyType: 'unknown', productKeywords: [], hsCodes: [],
    sources: [], sourceUrls: [], evidenceRecords, facts: [], contacts: [],
    identityProfile: { names: [companyName], identifiers, profileUrls: [], officialDomains,
      evidenceIds: evidenceRecords.map(({ id }) => id) }
  };
}

function organizationPage(url, organization, body = '') {
  return {
    url, status: 200, contentType: 'text/html', retrievedAt: acquiredAt,
    html: `<title>${organization.name}</title><script type="application/ld+json">`
      + JSON.stringify({ '@type': 'Organization', ...organization }) + `</script><h1>${organization.name}</h1>${body}`
  };
}

function enrich(companies, docs, getPage, calls = { queries: [], pages: [] }) {
  return enrichCompaniesFromSearch({
    companies, queries: generateCompanyEnrichmentQueries(companies, country, 1), country, productVocabulary,
    hsCodes: [], evidenceOrigin: 'fixture',
    providers: [{ name: 'fixture-search', async search(query) { calls.queries.push(query); return docs; } }],
    pageFetcher: { async fetch(url) { calls.pages.push(url); return getPage(url); } }
  });
}
