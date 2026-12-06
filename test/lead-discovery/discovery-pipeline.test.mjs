import assert from 'node:assert/strict';
import test from 'node:test';
import { createLeadDiscoveryEngine } from '../../src/lead-discovery/index.js';
import { runSearchQueries } from '../../src/lead-discovery/acquisition/search-runner.js';
import { extractCompany } from '../../src/lead-discovery/company/company-extractor.js';
import { createEvidence, createFact } from '../../src/evidence/evidence-record.js';

const aiProvider = {
  async generateJson({ task }) {
    if (task === 'product_concept') return {
      category: 'stainless steel sanitary ware',
      material: ['stainless steel'],
      application: ['kitchen'],
      specifications: [],
      synonyms: ['stainless steel kitchen sink']
    };
    if (task === 'product_vocabulary') return {
      vi: ['chậu rửa inox', 'chậu rửa bát inox'],
      en: ['stainless steel sink', 'kitchen sink']
    };
    if (task === 'global_hs_candidates') return [{
      code: '732410',
      description: 'Sinks and wash basins, of stainless steel',
      confidence: 0.9,
      reason: 'Material and kitchen application match.',
      source: 'ai_assisted_classification'
    }];
    throw new Error(`Unexpected AI task: ${task}`);
  }
};

const searchCalls = [];
const searchProvider = {
  name: 'fixture-search',
  sourceType: 'search_engine',
  async search(query, options) {
    searchCalls.push({ query, options });
    return [{
      title: 'Viet Sink Import Export Co., Ltd | Chậu rửa inox',
      url: 'https://www.vietsink.vn/products/kitchen-sinks',
      snippet: 'Vietnam importer and distributor of stainless steel kitchen sinks. HS 732410.'
    }];
  }
};

const pageFetcher = {
  async fetch(url) {
    return {
      url,
      status: 200,
      contentType: 'text/html',
      html: `
        <html><head><title>Viet Sink Import Export Co., Ltd</title>
          <script type="application/ld+json">{"@type":"Organization","address":{"@type":"PostalAddress","streetAddress":"12 Nguyen Hue","addressLocality":"Ho Chi Minh City","addressCountry":"Vietnam"}}</script>
        </head>
        <body>
          <h1>Viet Sink Import Export Co., Ltd</h1>
          <p>Nhà nhập khẩu và nhà phân phối chậu rửa inox tại Vietnam.</p>
          <p>Stainless steel kitchen sinks · HS code 732410</p>
          <a href="mailto:sales@vietsink.vn">sales@vietsink.vn</a>
          <a href="tel:+842812345678">+84 28 1234 5678</a>
          <p>Telephone: +84 28 8765 4321</p>
          <p>Registration number: 2031234455</p>
          <a href="https://wa.me/84901234567">WhatsApp</a>
          <a href="https://www.linkedin.com/company/viet-sink/">LinkedIn</a>
        </body></html>`
    };
  }
};

let savedRun = null;
const repository = {
  async saveRun(run) {
    savedRun = structuredClone(run);
    return run;
  }
};

const engine = await createLeadDiscoveryEngine({
  aiProvider,
  countryHsProviders: [{
    name: 'fixture-official-tariff',
    authoritative: true,
    async mapHsCodes() {
      return [{ globalHs6: '732410', countryHsCode: '73241010', confidence: 0.95 }];
    }
  }],
  searchProviders: [searchProvider],
  pageFetcher,
  evidenceOrigin: 'fixture',
  repository,
  maxSearchQueries: 6
});

const result = await engine.discover({
  product: { name: '不锈钢厨房水槽', description: '厨房用不锈钢水槽' },
  country: 'VN',
  targetCompanyTypes: ['importer', 'distributor']
});

assert.equal(result.status, 'completed');
assert.equal(searchCalls.length, 6);
assert.ok(searchCalls.some((call) => call.options.language === 'vi'));
assert.ok(searchCalls.some((call) => call.options.language === 'en'));
assert.ok(searchCalls.some((call) => call.options.stage === 'broad'));
assert.ok(searchCalls.some((call) => call.options.stage === 'b2b'));
assert.ok(searchCalls.some((call) => call.options.stage === 'hs'));
assert.equal(result.leads.length, 1, 'duplicate search hits from one domain must resolve to one company lead');
assert.equal(result.companies.length, 1);
assert.equal(result.companies[0].companyName, 'Viet Sink Import Export Co., Ltd');
assert.equal(result.companies[0].domain, 'vietsink.vn');
assert.equal(result.companies[0].city, 'Ho Chi Minh City');
assert.match(result.companies[0].address, /12 Nguyen Hue/);
assert.deepEqual(result.companies[0].email, ['sales@vietsink.vn']);
assert.deepEqual(result.companies[0].whatsapp, ['+84901234567']);
assert.equal(result.companies[0].companyType, 'importer');
assert.equal(result.leads[0].companyId, result.companies[0].id);
assert.equal('company' in result.leads[0], false, 'Lead must reference a separately persisted Company');
assert.equal(result.leads[0].qualificationTier, 'verified', JSON.stringify(result.leads[0].scopeAssessment));
assert.equal(result.leads[0].scoreBreakdown.hsCodeRelevance, 0, 'candidate HS alone contributes no points');
assert.ok(result.leads[0].sources.some((source) => source.sourceType === 'search_engine'));
assert.ok(result.leads[0].sources.some((source) => source.sourceType === 'company_website'));
assert.ok(result.leads[0].sources.every((source) => source.sourceUrl && source.discoveredAt));
assert.equal(result.leads[0].reviewStatus, 'pending');
assert.equal(savedRun.id, result.id);
assert.equal(savedRun.leads.length, 1);
assert.equal(savedRun.companies.length, 1);
const company = result.companies[0];
const evidenceById = new Map(result.evidenceRecords.map((item) => [item.id, item]));
assert.ok(company.evidenceRecordIds.length);
assert.deepEqual(result.leads[0].evidenceRecordIds, company.evidenceRecordIds);
for (const [field, value] of [['country', 'Vietnam'], ['city', 'Ho Chi Minh City'], ['address', '12 Nguyen Hue, Ho Chi Minh City, Vietnam']]) {
  const fact = company.facts.find((item) => item.field === field && item.value === value);
  assert.equal(fact?.status, 'supported', field + ' ' + JSON.stringify(company.facts));
  assert.ok(evidenceById.get(fact.evidenceIds[0]).excerpt.includes(value));
  assert.equal(fact.verifiedAt, null);
}
assert.deepEqual(savedRun.evidenceRecords, result.evidenceRecords);
assert.ok(result.leads[0].evidence.productRelevance > 0);
const visiblePhone = company.contacts.find(({ value, type }) => value === '+84 28 8765 4321' && type === 'phone');
assert.equal(visiblePhone?.status, 'observed');
assert.match(evidenceById.get(visiblePhone.evidenceIds[0]).excerpt, /Telephone: \+84 28 8765 4321/);
assert.equal(company.contacts.find(({ value }) => value === '2031234455')?.status, 'unverified');

const target = engine.countryRegistry.get('VN').config;
const redirectedSearch = await runSearchQueries({
  providers: [{ async search() { return [{
    url: 'https://alpha.example/products', title: 'Alpha LLC', snippet: 'Alpha LLC supplies turbines.'
  }]; } }],
  queries: [{ stage: 'broad', language: 'en', query: 'turbines' }], country: target, evidenceOrigin: 'fixture'
});
const redirectedCompany = extractCompany({
  searchResult: redirectedSearch.results[0],
  page: { url: 'https://beta.example/stationery', status: 200, html: '<title>Beta LLC</title><p>Stationery and paper</p>' },
  country: target, productVocabulary: { en: ['turbines'] }, hsCodes: [], evidenceOrigin: 'fixture'
});
assert.equal(redirectedCompany.companyName, 'Beta LLC');
assert.ok(redirectedCompany.evidenceRecords.some(({ sourceUrl }) => sourceUrl === 'https://beta.example/stationery'));
assert.ok(!redirectedCompany.facts.some(({ value, status }) => value === 'turbines' && status === 'supported'));

const secondResult = await engine.discover({
  product: { name: '不锈钢厨房水槽', description: '厨房用不锈钢水槽' },
  country: 'VN',
  targetCompanyTypes: ['importer', 'distributor']
});
assert.equal(secondResult.companies[0].id, result.companies[0].id, 'Company identity should remain stable across discovery runs');

test('a shared directory keeps both subjects and IDs under reversed search order', async () => {
  const directory = [
    ['https://directory.example/company-a', 'Alpha Sink Supply Ltd', 'sales@alpha-scope.example'],
    ['https://directory.example/company-b', 'Beta Sink Supply Ltd', 'sales@beta-scope.example']
  ];
  const expected = new Map(directory.map(([url, name, email]) => [name, { url, email }]));
  const fetches = [];
  const discovery = await createLeadDiscoveryEngine({
    aiProvider, evidenceOrigin: 'fixture', maxSearchQueries: 2,
    searchProviders: [{ name: 'fixture-directory', async search(_query, { stage }) {
      return stage === 'contact' ? [] : directory.map(([url, title]) => ({ url, title,
        snippet: 'Vietnam distributor of stainless steel kitchen sinks' }));
    } }],
    pageFetcher: { async fetch(url) {
      fetches.push(url);
      const [, name, email] = directory.find(([entry]) => entry === url);
      const organization = { '@context': 'https://schema.org', '@type': 'Organization', '@id': url + '#org', name, url,
        address: { '@type': 'PostalAddress', addressCountry: 'Vietnam' } };
      return { url, status: 200, retrievedAt: '2025-02-07T12:30:00Z', html: '<title>' + name + '</title>'
        + '<script type="application/ld+json">' + JSON.stringify(organization) + '</script><body><h1>' + name
        + '</h1><p>Vietnam distributor of stainless steel kitchen sinks.</p><a href="mailto:' + email + '">Email</a></body>' };
    } }
  });
  const discover = () => discovery.discover({ product: 'stainless steel kitchen sink', country: 'VN' });
  const first = await discover();
  assert.equal(first.companies.length, 2);
  assert.equal(new Set(first.companies.map(({ id }) => id)).size, 2);
  assert.equal(first.leads.length, 2);
  assert.deepEqual(fetches.slice().sort(), directory.map(([url]) => url).sort(), 'two unique documents are fetched once each');
  for (const item of first.companies) {
    const { url, email } = expected.get(item.companyName);
    const contact = item.contacts.find(({ value }) => value === email);
    assert.equal(contact?.status, 'observed');
    assert.equal(first.evidenceRecords.find(({ id }) => contact.evidenceIds.includes(id))?.sourceUrl, url);
    assert.equal(first.leads.filter(({ companyId }) => companyId === item.id).length, 1);
  }
  const idsByName = (run) => Object.fromEntries(run.companies.map(({ companyName, id }) => [companyName, id]));
  directory.reverse();
  assert.deepEqual(idsByName(await discover()), idsByName(first));

  const historical = first.companies.map((company) => ({ ...company, id: 'legacy-shared-directory',
    evidence: first.leads.find(({ companyId }) => companyId === company.id).evidence,
    evidenceRecords: first.evidenceRecords.filter(({ id }) => company.evidenceRecordIds.includes(id)) }));
  const withIndex = await createLeadDiscoveryEngine({ aiProvider, evidenceOrigin: 'fixture', companyIndex: {
    async findCandidates() { return historical; }, async upsert() {}
  } });
  const rediscover = () => withIndex.discover({ product: 'stainless steel kitchen sink', country: 'VN' });
  assert.deepEqual(idsByName(await rediscover()), idsByName(first), 'a historical ID shared by two subjects is unsafe to reuse');
  historical.reverse();
  assert.deepEqual(idsByName(await rediscover()), idsByName(first));
});

test('same-name organization profiles stay independent even when they cite the same group site', async () => {
  const targets = ['trading', 'distribution'].map((path) => ({ url: 'https://acmegroup.example/' + path,
    declared: 'https://acme-' + path + '.example/', title: 'Acme Ltd',
    country: path === 'trading' ? 'Vietnam' : null, product: path === 'trading' ? 'cotton socks' : 'stainless steel kitchen sinks' }));
  const makePages = (shareSite) => targets.map((item) => {
    const { url, declared, title, country, product } = item;
    const subject = { '@type': 'Organization', '@id': url + '#company',
      url: shareSite ? 'https://acmegroup.example/' : declared, name: title,
      ...(country && { address: { '@type': 'PostalAddress', addressCountry: country } }) };
    const graph = { '@context': 'https://schema.org', '@graph': [{ '@type': 'ProfilePage', url, mainEntity: { '@id': subject['@id'] } }, subject] };
    return { ...item, html: '<title>Acme Ltd</title><script type="application/ld+json">' + JSON.stringify(graph)
      + '</script><body><h1>Acme Ltd</h1><p>We distribute ' + product + '.</p></body>' };
  });
  for (const shareSite of [false, true]) {
    const pages = makePages(shareSite);
    const directory = await createLeadDiscoveryEngine({ aiProvider, evidenceOrigin: 'fixture', maxSearchQueries: 1,
      searchProviders: [{ async search(_query, { stage }) { return stage === 'contact' ? [] : pages; } }],
      pageFetcher: { async fetch(url) { return { url, status: 200, html: pages.find((item) => item.url === url).html }; } }
    });
    const run = await directory.discover({ product: 'stainless steel kitchen sink', country: 'VN' });
    assert.equal(run.companies.length, 2, 'same group site: ' + shareSite);
    assert.equal(new Set(run.companies.map(({ id }) => id)).size, 2);
    assert.ok(run.companies.every(({ qualificationTier, identityProfile }) => qualificationTier !== 'verified'
      && (shareSite || !identityProfile.officialDomains.includes('acmegroup.example'))));
  }
});

test('fixture identity metadata from the index cannot bridge two independent live sites', async () => {
  const name = 'Acme Works Ltd';
  const urls = ['https://acmeworks-a.example/', 'https://acmeworks-b.example/'];
  const configuration = {
    aiProvider, evidenceOrigin: 'live', maxSearchQueries: 1,
    searchProviders: [{ async search(_query, { stage }) { return stage === 'contact' ? [] : urls.map((url) => ({ url, title: name })); } }],
    pageFetcher: { async fetch(url) {
      const local = url === urls[0];
      const org = { '@type': 'Organization', name, url,
        ...(local && { address: { '@type': 'PostalAddress', addressCountry: 'Vietnam' } }) };
      return { url, status: 200, html: '<title>' + name + '</title><script type="application/ld+json">' + JSON.stringify(org)
        + '</script><body><h1>' + name + '</h1><p>We distribute ' + (local ? 'cotton socks' : 'stainless steel kitchen sinks') + '.</p></body>' };
    } }
  };
  const request = { product: 'stainless steel kitchen sink', country: 'VN' };
  const baseRun = await (await createLeadDiscoveryEngine(configuration)).discover(request);
  assert.equal(baseRun.companies.length, 2);
  const fixture = createEvidence({ origin: 'fixture', sourceType: 'trade_data', sourceUrl: 'https://fixture.example/bridge',
    sourceRecordId: 'fixture-bridge', provider: 'fixture', excerpt: name + ' · ' + urls.join(' ') });
  const liveBefore = createEvidence({ origin: 'live', sourceType: 'company_website', sourceUrl: urls[0], excerpt: name });
  for (const extra of [[], [liveBefore]]) {
    const cached = { id: 'fixture-identity-bridge', companyName: name, country: 'Vietnam', companyType: 'importer',
      identityProfile: { names: [name], officialDomains: urls.map((url) => new URL(url).hostname), profileUrls: [],
        identifiers: [], evidenceIds: [fixture.id, ...extra.map(({ id }) => id)] },
      evidenceRecords: [fixture, ...extra], facts: [createFact('companyName', name, extra[0] || fixture),
        ...(extra.length ? [createFact('website', urls[0], extra[0])] : [])],
      evidence: { countryMatch: true, productRelevance: 1, companyNameConfidence: 1 } };
    const index = { async findCandidates() { return [cached]; }, async upsert() {} };
    const run = await (await createLeadDiscoveryEngine({ ...configuration, companyIndex: index })).discover(request);
    assert.deepEqual(run.companies.map(({ id }) => id).sort(), baseRun.companies.map(({ id }) => id).sort());
    assert.ok(run.companies.every(({ qualificationTier }) => qualificationTier !== 'verified'));
    assert.ok(run.companies.every(({ evidenceRecordIds }) => !evidenceRecordIds.includes(fixture.id)));
  }
});

function scopedIdentityPage({ url, name, country, organizationId, website, profile = false, taxID, sameAs,
  product, content = product ? 'We distribute ' + product + '.' : '', email, contactHeading }) {
  const organization = { '@type': 'Organization', '@id': organizationId, name, url: website, taxID, sameAs,
    ...(country && { address: (Array.isArray(country) ? country : [country]).map((addressCountry) =>
      ({ '@type': 'PostalAddress', addressCountry })) }) };
  const graph = { '@context': 'https://schema.org', '@graph': [organization, ...(profile
    ? [{ '@type': 'ProfilePage', url, mainEntity: { '@id': organizationId } }] : [])] };
  const link = email ? '<a href="mailto:' + email + '">Sales contact</a>' : '';
  const contact = contactHeading ? '<section><h2>Contact ' + name + '</h2>' + link + '</section>' : link;
  const html = '<title>' + name + '</title><script type="application/ld+json">' + JSON.stringify(graph)
    + '</script><body><h1>' + name + '</h1>' + (content ? '<p>' + content + '</p>' : '')
    + contact + '</body>';
  return { url, title: name, html, email };
}

async function discoverIdentityPages(pages, { provider = aiProvider, supplement, initialSearchOnly = false } = {}) {
  const fixture = await createLeadDiscoveryEngine({ aiProvider: provider, evidenceOrigin: 'fixture', maxSearchQueries: 1,
    searchProviders: [{ async search(_query, { stage }) {
      if (['company', 'contact'].includes(stage) && supplement) return [supplement];
      if (stage === 'contact' || (initialSearchOnly && stage === 'company')) return [];
      return pages;
    } }],
    pageFetcher: { async fetch(url) { return { url, status: 200, retrievedAt: '2025-02-07T12:30:00Z',
      html: [...pages, ...(supplement ? [supplement] : [])].find((page) => page.url === url).html }; } }
  });
  return fixture.discover({ product: 'stainless steel kitchen sink', country: 'VN' });
}

function assertSeparateIdentityPages(run, pages) {
  assert.equal(run.companies.length, pages.length);
  assert.equal(new Set(run.companies.map(({ id }) => id)).size, pages.length);
  assert.equal(run.leads.length, pages.length);
  const evidence = new Map(run.evidenceRecords.map((record) => [record.id, record]));
  return new Map(pages.map(({ email, url }) => {
    const company = run.companies.find(({ contacts }) => contacts.some(({ value }) => value === email));
    assert.ok(company, email);
    assert.deepEqual(company.contacts.map(({ value }) => value), [email]);
    assert.equal(company.contacts[0].status, 'observed');
    assert.equal(company.contacts[0].observedAt, '2025-02-07T12:30:00Z');
    assert.ok(company.contacts[0].evidenceIds.every((id) => evidence.get(id).sourceUrl === url && evidence.get(id).origin === 'fixture'));
    const leads = run.leads.filter(({ companyId }) => companyId === company.id);
    assert.equal(leads.length, 1);
    assert.deepEqual(leads[0].scopeAssessment, company.scopeAssessment);
    return [email, company];
  }));
}

for (const fragment of ['', '#company']) {
  test('M1.2 A explicit group profiles stay separate ' + (fragment ? 'with' : 'without') + ' fragments', async () => {
    const host = 'https://acmegroup.example/';
    const pages = [['trading', 'Vietnam', 'industrial goods'], ['distribution', null, 'stainless steel kitchen sinks']]
      .map(([folder, country, product]) => scopedIdentityPage({ url: host + folder, name: 'Acme Ltd', country,
        website: host, organizationId: host + folder + fragment, profile: true, product, email: folder + '@acmegroup.example' }));
    const run = await discoverIdentityPages(pages);
    const companies = assertSeparateIdentityPages(run, pages);
    const trading = companies.get('trading@acmegroup.example');
    const distribution = companies.get('distribution@acmegroup.example');
    assert.equal(trading.scopeAssessment.country.status, 'matched');
    assert.notEqual(trading.scopeAssessment.product.status, 'matched');
    assert.equal(distribution.scopeAssessment.country.status, 'unknown');
    assert.equal(distribution.scopeAssessment.product.status, 'matched');
    assert.ok(run.leads.every(({ qualificationTier }) => qualificationTier !== 'verified'));
    const reversed = assertSeparateIdentityPages(await discoverIdentityPages([...pages].reverse()), pages);
    for (const [email, company] of companies) assert.equal(reversed.get(email).id, company.id);
  });
}

test('M1.2 A one organization can combine product and contact documents with a common organization URL', async () => {
  const website = 'https://alpineprofile.example/';
  const common = { name: 'Alpine Profile Ltd', organizationId: website + '#organization', website, profile: true };
  const products = scopedIdentityPage({ ...common, url: website + 'products', country: 'Vietnam', product: 'stainless steel kitchen sinks' });
  const contact = scopedIdentityPage({ ...common, url: website + 'contact', email: 'sales@alpineprofile.example' });
  const run = await discoverIdentityPages([contact, products]);
  assert.equal(run.companies.length, 1);
  const [company] = run.companies;
  assert.equal(run.leads[0].companyId, company.id);
  assert.equal(company.qualificationTier, 'verified');
  const evidence = new Map(run.evidenceRecords.map((record) => [record.id, record]));
  assert.ok(company.scopeAssessment.product.evidenceIds.some((id) => evidence.get(id).sourceUrl === products.url));
  assert.ok(company.contacts.some(({ value, evidenceIds }) => value === contact.email
    && evidenceIds.every((id) => evidence.get(id).sourceUrl === contact.url)));
});

for (const [label, countries] of [
  ['country names', ['China', 'Vietnam']], ['ISO codes', ['CN', 'VN']],
  ['missing and unrecognized jurisdictions', [null, 'Unrecognized Region']],
  ['contradictory jurisdictions', [['CN', 'VN'], ['Vietnam', 'China']]]
]) {
  test('M1.2 B equal tax text cannot merge independent companies with ' + label, async () => {
    const pages = ['alpha', 'beta'].map((key, index) => {
      const url = 'https://' + key + '.example/';
      return scopedIdentityPage({ url, website: url, name: (index ? 'Beta' : 'Alpha') + ' LLC', country: countries[index],
        taxID: '12345678', product: 'stainless steel kitchen sinks', email: 'sales@' + key + '.example' });
    });
    const run = await discoverIdentityPages(pages);
    const companies = assertSeparateIdentityPages(run, pages);
    for (const company of companies.values()) assert.ok(run.evidenceRecords.some(({ id, excerpt }) =>
      company.identityProfile.evidenceIds.includes(id) && excerpt.includes('Organization.taxID: 12345678')));
    if (['country names', 'ISO codes'].includes(label)) {
      assert.ok(companies.get('sales@alpha.example').identityProfile.identifiers.includes('tax:cn:12345678'));
      assert.ok(companies.get('sales@beta.example').identityProfile.identifiers.includes('tax:vn:12345678'));
    }
  });
}

test('M1.2 B the same organization tax jurisdiction survives full, ISO and supported alias spelling', async () => {
  const pages = ['Vietnam', 'VN', 'Viet Nam'].map((country, index) => {
    const website = 'https://harbour-supply-' + (index + 1) + '.example/';
    return scopedIdentityPage({ url: website, website, name: 'Harbour Supply Ltd',
      country, taxID: '12345678', product: 'stainless steel kitchen sinks', email: 'sales@harbour-supply-' + (index + 1) + '.example' });
  });
  const run = await discoverIdentityPages(pages);
  assert.equal(run.companies.length, 1);
  const [company] = run.companies;
  assert.deepEqual(company.identityProfile.identifiers, ['tax:vn:12345678']);
  assert.equal(run.leads[0].companyId, company.id);
  assert.equal(company.scopeAssessment.country.status, 'matched');
  assert.equal(company.qualificationTier, 'verified');
  assert.deepEqual(company.contacts.map(({ value }) => value).sort(), pages.map(({ email }) => email).sort());
});

const nodeIdentityProvider = { async generateJson({ task }) {
  if (task === 'product_concept') return { category: 'sink', material: ['stainless steel'], application: ['kitchen'] };
  if (task === 'product_vocabulary') return { en: ['stainless steel kitchen sink'] };
  if (task === 'global_hs_candidates') return [];
  return null;
} };

for (const [form, separator] of [['fragment', '#'], ['path', '/']]) {
  test('R1 distinct organization ' + form + ' identifiers stay separate across profile documents', async (t) => {
    const website = 'https://acmegroup.example/';
    const rows = [['trading', 'Vietnam', 'industrial goods'], ['distribution', null, 'stainless steel kitchen sinks']];
    const pages = rows.map(([folder, country, product]) => scopedIdentityPage({
      url: website + folder, name: 'Acme Ltd', country, website, product, profile: true, contactHeading: true,
      organizationId: website + 'organizations' + separator + folder, email: folder + '@acmegroup.example'
    }));
    const options = { provider: nodeIdentityProvider };
    const run = await discoverIdentityPages(pages, options);
    t.diagnostic(JSON.stringify(run.companies.map(({ id, contacts, scopeAssessment, qualificationTier }) => ({
      id, emails: contacts.map(({ value }) => value), country: scopeAssessment.country.status,
      product: scopeAssessment.product.status, qualificationTier
    }))));
    const companies = assertSeparateIdentityPages(run, pages);
    const reversed = assertSeparateIdentityPages(await discoverIdentityPages([...pages].reverse(), options), pages);
    const evidence = new Map(run.evidenceRecords.map((record) => [record.id, record]));
    for (const [index, { email, url }] of pages.entries()) {
      const company = companies.get(email);
      const profile = website + 'organizations' + separator + rows[index][0];
      assert.ok(company.identityProfile.profileUrls.includes(profile));
      assert.equal(company.id, reversed.get(email).id);
      assert.equal(company.scopeAssessment.country.status, index ? 'unknown' : 'matched');
      assert.equal(company.scopeAssessment.product.status === 'matched', index === 1);
      assert.notEqual(company.qualificationTier, 'verified');
      assert.ok(company.facts.some(({ field, value }) => field === 'productMention' && value === rows[index][2]));
      assert.ok(company.evidenceRecordIds.every((id) => evidence.get(id).sourceUrl === url));
    }
  });
}

test('R1 a shared external-to-page organization URI keeps Alpine products and contacts together', async () => {
  const website = 'https://alpine.example/';
  const common = { name: 'Alpine Ltd', website, organizationId: website + 'entities#company', profile: true };
  const products = scopedIdentityPage({ ...common, url: website + 'products', country: 'Vietnam', product: 'stainless steel kitchen sinks' });
  const contact = scopedIdentityPage({ ...common, url: website + 'contact', email: 'sales@alpine.example', contactHeading: true });
  const options = { provider: nodeIdentityProvider };
  const run = await discoverIdentityPages([products, contact], options);
  const reversed = await discoverIdentityPages([contact, products], options);
  assert.equal(run.companies.length, 1);
  assert.equal(reversed.companies.length, 1);
  const [company] = run.companies;
  assert.equal(reversed.companies[0].id, company.id);
  assert.equal(run.leads[0].companyId, company.id);
  assert.equal(company.qualificationTier, 'verified');
  assert.equal(company.scopeAssessment.product.status, 'matched');
  assert.equal(company.scopeAssessment.country.status, 'matched');
  const evidence = new Map(run.evidenceRecords.map((record) => [record.id, record]));
  assert.ok(company.scopeAssessment.product.evidenceIds.every((id) => evidence.get(id).sourceUrl === products.url));
  assert.ok(company.contacts.some(({ value, evidenceIds }) => value === contact.email
    && evidenceIds.every((id) => evidence.get(id).sourceUrl === contact.url)));
});

test('R1 a group contact reached through an unscoped tax number cannot enrich distinct profiles', async () => {
  const website = 'https://acmegroup.example/';
  const common = { name: 'Acme Ltd', website, taxID: '12345678' };
  const pages = ['trading', 'distribution'].map((path) => scopedIdentityPage({ ...common,
    url: website + path, organizationId: website + path + '#company', profile: true,
    product: 'stainless steel kitchen sinks', email: path + '@acmegroup.example', contactHeading: true }));
  const supplement = scopedIdentityPage({ ...common, url: website, email: 'desk@acmegroup.example', contactHeading: true });
  const run = await discoverIdentityPages(pages, { provider: nodeIdentityProvider, supplement });
  const companies = assertSeparateIdentityPages(run, pages);
  const groupEvidence = run.evidenceRecords.filter(({ sourceUrl }) => sourceUrl === website);
  assert.ok(groupEvidence.some(({ excerpt }) => excerpt.includes(supplement.email)), 'the actual group page was fetched');
  for (const company of companies.values()) {
    assert.ok(groupEvidence.every(({ id }) => !company.evidenceRecordIds.includes(id)));
  }
  assert.equal(run.warnings.filter(({ reasonCodes = [] }) => reasonCodes.includes('IDENTITY_AMBIGUOUS_ENRICHMENT_TARGETS')).length, 2);
});

const alpineSite = 'https://alpine.example/';
const alpineOrganization = alpineSite + 'entities#company';
const alpineDirectory = 'https://suppliers.example/alpine';
const alpineDirectoryOrganization = alpineDirectory + '#organization';
const alpineEmail = 'sales@alpine.example';
const linkedProfileOptions = { provider: nodeIdentityProvider, initialSearchOnly: true };

function alpineProfiles({ officialCitation, directoryCitation, conflictingTaxIds } = {}) {
  const common = { name: 'Alpine Ltd', website: alpineSite, profile: true };
  return [scopedIdentityPage({ ...common, url: alpineSite + 'products', country: 'Vietnam',
    organizationId: alpineOrganization, sameAs: officialCitation, taxID: conflictingTaxIds?.[0],
    content: 'We are a distributor. We distribute stainless steel kitchen sinks.' }),
  scopedIdentityPage({ ...common, url: alpineDirectory, country: conflictingTaxIds ? 'Vietnam' : undefined,
    organizationId: alpineDirectoryOrganization, sameAs: directoryCitation, taxID: conflictingTaxIds?.[1],
    content: 'We are a distributor.', email: alpineEmail, contactHeading: true })];
}

test('Identity merge joins a cited directory organization to its own official product page', async (t) => {
  const [products, directory] = alpineProfiles({ officialCitation: alpineDirectoryOrganization });
  const run = await discoverIdentityPages([products, directory], linkedProfileOptions);
  t.diagnostic(JSON.stringify(run.companies.map(({ id, qualificationTier, contacts, identityProfile }) => ({
    id, qualificationTier, emails: contacts.map(({ value }) => value), profiles: identityProfile.organizationProfileUrls
  }))));
  assert.equal(run.companies.length, 1);
  assert.equal(run.leads.length, 1);
  const [company] = run.companies;
  assert.equal(run.leads[0].companyId, company.id);
  assert.deepEqual(run.leads[0].scopeAssessment, company.scopeAssessment);
  assert.equal(run.leads[0].qualificationTier, 'verified');
  assert.equal(company.scopeAssessment.country.status, 'matched');
  assert.equal(company.scopeAssessment.product.status, 'matched');
  assert.deepEqual(company.identityProfile.organizationProfileUrls, [alpineOrganization, alpineDirectoryOrganization]);
  const records = new Map(run.evidenceRecords.map((record) => [record.id, record]));
  const hasSource = (id, url) => records.get(id)?.sourceUrl === url && records.get(id).origin === 'fixture'
    && records.get(id).retrievedAt === '2025-02-07T12:30:00Z';
  assert.ok(company.scopeAssessment.product.evidenceIds.every((id) => hasSource(id, products.url)));
  const [contact] = company.contacts;
  assert.deepEqual(company.contacts.map(({ value, status }) => [value, status]), [[alpineEmail, 'observed']]);
  assert.equal(contact.observedAt, '2025-02-07T12:30:00Z');
  assert.ok(contact.evidenceIds.length && contact.evidenceIds.every((id) => hasSource(id, directory.url)));
  assert.ok(company.identityProfile.evidenceIds.some((id) => hasSource(id, products.url)
    && records.get(id).excerpt.includes('Organization.sameAs') && records.get(id).excerpt.includes(alpineDirectoryOrganization)));
  assert.ok(company.identityProfile.evidenceIds.some((id) => hasSource(id, directory.url)
    && records.get(id).excerpt.includes('Organization.url') && records.get(id).excerpt.includes(alpineSite)));
  const reversed = await discoverIdentityPages([directory, products], linkedProfileOptions);
  assert.deepEqual(reversed.companies.map(({ id }) => id), [company.id]);
  assert.deepEqual(reversed.leads.map(({ companyId }) => companyId), [company.id]);
  assert.deepEqual(reversed.companies[0].contacts.map(({ value }) => value), [alpineEmail]);
});

for (const [reason, declarations] of [
  ['a shared site alone', {}],
  ['a link to another node in the directory document', { officialCitation: alpineDirectory + '#other' }],
  ['a link only from the directory', { directoryCitation: alpineOrganization }],
  ['conflicting tax IDs in the same jurisdiction', { officialCitation: alpineDirectoryOrganization, conflictingTaxIds: ['12345678', '87654321'] }]
]) {
  test('Identity merge keeps candidates separate with ' + reason, async () => {
    const [products, directory] = alpineProfiles(declarations);
    const run = await discoverIdentityPages([products, directory], linkedProfileOptions);
    assert.equal(run.companies.length, 2);
    assert.equal(run.leads.length, 2);
    assert.equal(new Set(run.companies.map(({ id }) => id)).size, 2);
    const evidence = new Map(run.evidenceRecords.map((record) => [record.id, record]));
    for (const [uri, url, contacts] of [[alpineOrganization, products.url, []], [alpineDirectoryOrganization, directory.url, [alpineEmail]]]) {
      const company = run.companies.find(({ identityProfile }) => identityProfile.organizationProfileUrls.includes(uri));
      assert.ok(company);
      assert.deepEqual(company.contacts.map(({ value }) => value), contacts);
      assert.ok(company.evidenceRecordIds.every((id) => evidence.get(id)?.sourceUrl === url));
      assert.equal(run.leads.filter(({ companyId }) => companyId === company.id).length, 1);
    }
  });
}

console.log('lead discovery pipeline: pass');
