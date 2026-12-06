import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { toDiscoveryView } from '../../public/discovery-model.js';
import { createLeadDiscoveryEngine } from '../../src/lead-discovery/index.js';
import { LocalLeadDiscoveryAiProvider } from '../../src/lead-discovery/ai/local-ai-provider.js';
import { JsonLeadRepository } from '../../src/lead-discovery/storage/json-lead-repository.js';
import { createProviderResponse } from '../../src/lead-discovery/acquisition/trade-data-provider.js';

test('D projects both saved provider contact observations whose values only differ in case', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'recon-contact-observations-'));
  const rows = [
    { sourceRecordId: 'row-1', email: ['SALES@example.test'], retrievedAt: '2024-01-02T03:04:05Z' },
    { sourceRecordId: 'row-2', email: ['sales@example.test'], retrievedAt: '2025-06-07T08:09:10Z' }
  ];
  try {
    const repository = new JsonLeadRepository({ directory });
    const engine = await createLeadDiscoveryEngine({
      aiProvider: new LocalLeadDiscoveryAiProvider(), repository, evidenceOrigin: 'fixture',
      dataProviders: [{
        async searchImporters(query) {
          return createProviderResponse({ query, provider: 'fixture-contacts', sourceType: 'api', results: rows.map((row) => ({
            importerName: 'Observation Importer Ltd', importerOrganizationId: 'observation-importer-registry',
            importerCountry: 'VN', hsCodes: ['732410'], products: ['stainless steel kitchen sink'],
            sourceUrl: 'https://trade.example/importers/observations', ...row
          })) });
        }
      }]
    });
    const run = await engine.discover({ product: 'stainless steel kitchen sink', country: 'VN' });
    const saved = await repository.getRun(run.id);
    const original = structuredClone(saved);
    assert.equal(saved.companies.length, 1);
    const [company] = saved.companies;
    const observed = company.contacts.filter(({ type }) => type === 'email');
    assert.equal(observed.length, 2);
    assert.notEqual(observed[0].id, observed[1].id);
    const [prospect] = toDiscoveryView(saved).prospects;
    assert.deepEqual(prospect.contacts.map(({ href, ...contact }) => contact), observed);
    for (const contact of prospect.contacts) {
      const observation = saved.evidenceRecords.find(({ id }) => id === contact.evidenceIds[0]);
      const row = rows.find(({ sourceRecordId }) => sourceRecordId === observation.sourceRecordId);
      assert.equal(contact.observedAt, row.retrievedAt);
      assert.equal(contact.value, row.email[0]);
      assert.equal(observation.origin, 'fixture');
    }
    assert.deepEqual(saved, original);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

const origin = {
  id: 'fixture-page-1',
  sourceUrl: 'https://importer.example/contact',
  sourceType: 'company_website',
  title: 'Directory <company>',
  excerpt: 'Only the public contact link was read',
  origin: 'fixture',
  retrievedAt: '2025-06-02T13:15:20+07:00',
  publishedAt: '2025-05-05',
  eventAt: null,
  provider: null,
  sourceRecordId: null,
  authorization: 'never project this'
};
const contacts = [
  ['email', 'sales@importer.example'], ['email', 'orders@importer.example'],
  ['phone', '+84 28 1234 5678'], ['phone', '+84 28 8765 4321'],
  ['whatsapp', '+84901234567'], ['linkedin', 'https://www.linkedin.com/company/importer-fixture/']
].map(([type, value], index) => ({
  id: 'contact-' + index, type, value, status: 'observed', evidenceIds: [origin.id], observedAt: origin.retrievedAt
}));
const run = {
  id: 'run-1',
  country: { country: 'VN', name: 'Vietnam', primaryLanguage: 'vi' },
  product: { originalName: 'Kitchen sink', vocabulary: {} },
  modelMode: 'local_fallback', resultStatus: 'complete', reasons: [{ code: 'MODEL_LOCAL_FALLBACK', message: 'Used local rules' }],
  evidenceRecords: [origin, {
    ...origin, id: 'bad-url', sourceUrl: 'javascript:alert(1)', sourceType: 'search_snippet',
    excerpt: '<img src=x onerror=alert(1)>', retrievedAt: null
  }],
  hsCodes: [{ globalHsCode: { code: '732410', confidence: 0.8, evidenceIds: ['legacy-hs'] },
    countryHsCode: { code: '73241010', authoritative: false }, reviewStatus: 'rejected',
    reviewedAt: '2025-06-02T09:00Z', reviewedBy: 'reviewer', reviewNote: 'Fixture HS rejection',
    evidenceIds: ['legacy-hs'], evidenceRecordIds: [origin.id] }],
  companies: [
    { id: 'company-1', companyName: 'Public <Seller>', country: 'Vietnam', website: 'javascript:alert(1)',
      contacts, sourceUrls: [origin.sourceUrl, 'data:text/html,<script>'], sources: [{ sourceType: 'company_website', sourceUrl: origin.sourceUrl }],
      evidenceRecordIds: [origin.id],
      facts: [{ field: 'companyName', value: 'Public <Seller>', status: 'supported', evidenceIds: [origin.id], verifiedAt: '2025-06-04' },
        { field: 'country', value: null, status: 'unknown', evidenceIds: [], verifiedAt: null }], raw: { ignored: true } },
    { id: 'company-2', companyName: 'Legacy buyer', country: 'Vietnam', phone: ['+1 (202) 555-0142'], email: ['legacy@buyer.example'],
      sources: [{ sourceType: 'company_index', sourceUrl: 'https://buyer.example/' }] }
  ],
  leads: [
    { id: 'lead-1', companyId: 'company-1', leadScore: 0, qualificationTier: 'probable', scoreBreakdown: { countryMatch: 0 },
      evidence: { productRelevance: 0, discoveredAt: null }, evidenceRecordIds: [origin.id],
      reviewStatus: 'rejected', reviewedAt: '2025-06-02T09:03Z', reviewedBy: 'reviewer', reviewNote: 'Fixture lead rejection' },
    { id: 'lead-2', companyId: 'company-2', qualificationTier: 'exploratory' }
  ]
};

test('projection retains identities, every typed contact, review and independent times without changing the run', () => {
  const copy = structuredClone(run);
  const { runId, targetCountry, evidenceRecords, hsCandidates, prospects } = toDiscoveryView(run);
  const [newProspect, legacyProspect] = prospects;
  assert.equal(runId, run.id);
  assert.equal(targetCountry, 'VN');
  for (const prospect of prospects) assert.equal(prospect.targetCountry, 'VN');
  assert.deepEqual([newProspect.runId, newProspect.companyId, newProspect.leadId], [run.id, 'company-1', 'lead-1']);
  assert.equal(newProspect.country, null);
  assert.equal(legacyProspect.country, null);
  assert.equal(newProspect.reviewStatus, 'rejected');
  assert.equal(newProspect.reviewedBy, 'reviewer');
  assert.equal(newProspect.reviewNote, 'Fixture lead rejection');
  assert.equal(hsCandidates[0].reviewStatus, 'rejected');
  assert.equal(hsCandidates[0].reviewNote, 'Fixture HS rejection');
  assert.deepEqual(hsCandidates[0].evidenceIds, ['legacy-hs']);
  assert.deepEqual(hsCandidates[0].evidenceRecordIds, [origin.id]);
  assert.deepEqual(newProspect.contacts.map(({ type, value }) => [type, value]), contacts.map(({ type, value }) => [type, value]));
  assert.equal(newProspect.leadScore, 0);
  assert.equal(newProspect.fitScore, 0);
  assert.deepEqual(newProspect.scoreBreakdown, { countryMatch: 0 });
  assert.equal(newProspect.evidence.productRelevance, 0);
  assert.ok(!Array.isArray(newProspect.evidence));
  assert.equal(legacyProspect.leadScore, null);
  assert.equal(legacyProspect.fitScore, null);
  assert.equal(evidenceRecords[0].origin, 'fixture');
  assert.equal(evidenceRecords[0].retrievedAt, origin.retrievedAt);
  assert.equal(evidenceRecords[0].publishedAt, origin.publishedAt);
  assert.equal(evidenceRecords[0].eventAt, null);
  assert.equal(newProspect.facts[0].verifiedAt, '2025-06-04');
  assert.equal(newProspect.contacts[0].observedAt, origin.retrievedAt);
  assert.equal(legacyProspect.sources[0].discoveredAt, null);
  assert.deepEqual(run, copy);
});

test('legacy contacts are unverified, links are type-checked, and HS survives absent keywords', () => {
  const view = toDiscoveryView(run);
  const [fresh, legacy] = view.prospects;
  assert.equal(fresh.website, null);
  assert.equal(view.evidenceRecords[1].sourceUrl, null);
  assert.equal(view.evidenceRecords[0].authorization, undefined);
  assert.equal(fresh.raw, undefined);
  assert.deepEqual(fresh.sourceUrls, [origin.sourceUrl]);
  assert.equal(fresh.contacts[2].href, 'tel:+842812345678');
  assert.equal(fresh.contacts[4].href, 'https://wa.me/84901234567');
  assert.equal(legacy.whatsapp, null);
  assert.ok(legacy.contacts.every(({ status, observedAt, id }) => status === 'unverified' && observedAt === null && id === null));
  assert.equal(view.hsCandidates[0].countryHsCode.code, '73241010');
});

test('unknown and unsafe values cannot be promoted from a bare source URL or become executable links', () => {
  const bad = structuredClone(run);
  bad.companies[0].contacts = [
    { ...contacts[0], value: 'sales@importer.example?body=unsafe', evidenceIds: ['missing'] },
    { ...contacts[5], value: 'https://www.linkedin.com.evil.test/company/importer/', evidenceIds: [] }
  ];
  const model = toDiscoveryView(bad).prospects[0];
  assert.ok(model.contacts.every(({ href, status }) => href === null && status === 'unverified'));
  assert.deepEqual(model.contacts[0].evidenceIds, []);
});

const directoryRun = {
  id: 'directory-run',
  country: { country: 'VN', name: 'Vietnam' },
  evidenceRecords: [
    { ...origin, id: 'alpha-source', sourceUrl: 'https://directory.example/company-a' },
    { ...origin, id: 'alpha-office', sourceUrl: 'https://directory.example/company-a#office' },
    { ...origin, id: 'beta-source', sourceUrl: 'https://directory.example/company-b' }
  ],
  companies: [
    {
      id: 'company-beta', companyName: 'Beta Export Supply Ltd', domain: 'directory.example',
      website: 'https://directory.example/company-b', evidenceRecordIds: ['beta-source'],
      facts: [
        { field: 'country', value: 'CN', status: 'supported', evidenceIds: ['beta-source'] },
        { field: 'exportMarket', value: 'VN', status: 'supported', evidenceIds: ['beta-source'] },
        { field: 'productMention', value: 'cotton socks', status: 'supported', evidenceIds: ['beta-source'] }
      ],
      contacts: [{ id: 'beta-email', type: 'email', value: 'sales@beta-scope.example', status: 'observed',
        evidenceIds: ['beta-source'], observedAt: '2025-06-02T13:15:20+07:00' }],
      identityProfile: {
        names: ['Beta Export Supply Ltd'], identifiers: ['beta-group-id'], profileUrls: ['https://directory.example/company-b'],
        officialDomains: [], evidenceIds: ['beta-source']
      },
      scopeAssessment: {
        targetCountry: 'VN',
        identity: { status: 'supported', evidenceIds: ['beta-source'], reasonCodes: [] },
        country: { status: 'mismatched', relation: null, evidenceIds: ['beta-source'], reasonCodes: ['LOCATION_MISMATCH'] },
        product: { status: 'mismatched', evidenceIds: ['beta-source'], reasonCodes: ['PRODUCT_MISMATCH'] },
        eligibleForVerified: false
      }
    },
    {
      id: 'company-alpha', companyName: 'Alpha Sink Supply Ltd', domain: 'directory.example',
      website: 'https://directory.example/company-a', evidenceRecordIds: ['alpha-source', 'alpha-office'],
      facts: [
        { field: 'country', value: 'CN', status: 'supported', evidenceIds: ['alpha-source'] },
        { field: 'officeCountry', value: 'VN', status: 'supported', evidenceIds: ['alpha-office'] }
      ],
      contacts: [{ id: 'alpha-email', type: 'email', value: 'sales@alpha-scope.example', status: 'observed',
        evidenceIds: ['alpha-source'], observedAt: '2025-06-02T13:15:20+07:00' }],
      identityProfile: {
        names: ['Alpha Sink Supply Ltd'], identifiers: ['alpha-company-id'], profileUrls: ['https://directory.example/company-a'],
        officialDomains: ['alpha-scope.example'], evidenceIds: ['alpha-source']
      }
    }
  ],
  leads: [
    { id: 'lead-alpha', companyId: 'company-alpha', qualificationTier: 'verified', reviewStatus: 'pending',
      scopeAssessment: {
        targetCountry: 'VN',
        identity: { status: 'supported', evidenceIds: ['alpha-source'], reasonCodes: [] },
        country: { status: 'matched', relation: 'office', evidenceIds: ['alpha-office'], reasonCodes: ['OFFICE_MATCH'] },
        product: { status: 'matched', evidenceIds: ['alpha-source'], reasonCodes: [] },
        eligibleForVerified: true
      }
    },
    { id: 'lead-beta', companyId: 'company-beta', leadScore: 98, qualificationTier: 'probable', reviewStatus: 'rejected' }
  ]
};

test('directory prospects keep their ID, scoped facts and document observations for each company', () => {
  const original = structuredClone(directoryRun);
  const { prospects, evidenceRecords } = toDiscoveryView(directoryRun);
  assert.deepEqual(prospects.map(({ companyId, leadId, name, website }) => [companyId, leadId, name, website]), [
    ['company-alpha', 'lead-alpha', 'Alpha Sink Supply Ltd', 'https://directory.example/company-a'],
    ['company-beta', 'lead-beta', 'Beta Export Supply Ltd', 'https://directory.example/company-b']
  ]);
  const [alpha, beta] = prospects;
  assert.deepEqual(prospects.map(({ contacts: [contact] }) => [contact.id, contact.value, contact.evidenceIds, contact.observedAt]), [
    ['alpha-email', 'sales@alpha-scope.example', ['alpha-source'], '2025-06-02T13:15:20+07:00'],
    ['beta-email', 'sales@beta-scope.example', ['beta-source'], '2025-06-02T13:15:20+07:00']
  ]);
  assert.deepEqual(prospects.map(({ country }) => country), ['CN', 'CN']);
  assert.deepEqual(alpha.facts.find(({ field }) => field === 'officeCountry'), {
    field: 'officeCountry', value: 'VN', status: 'supported', evidenceIds: ['alpha-office'], verifiedAt: null
  });
  assert.deepEqual(beta.facts.find(({ field }) => field === 'exportMarket'), {
    field: 'exportMarket', value: 'VN', status: 'supported', evidenceIds: ['beta-source'], verifiedAt: null
  });
  assert.equal(beta.facts.find(({ field }) => field === 'productMention').status, 'supported');
  assert.deepEqual(evidenceRecords.map(({ id, origin, retrievedAt }) => [id, origin, retrievedAt]), [
    ['alpha-source', 'fixture', '2025-06-02T13:15:20+07:00'],
    ['alpha-office', 'fixture', '2025-06-02T13:15:20+07:00'],
    ['beta-source', 'fixture', '2025-06-02T13:15:20+07:00']
  ]);
  assert.deepEqual(alpha.scopeAssessment, {
    targetCountry: 'VN',
    identity: { status: 'supported', evidenceIds: ['alpha-source'], reasonCodes: [] },
    country: { status: 'matched', relation: 'office', evidenceIds: ['alpha-office'], reasonCodes: ['OFFICE_MATCH'] },
    product: { status: 'matched', evidenceIds: ['alpha-source'], reasonCodes: [] },
    eligibleForVerified: true
  });
  assert.deepEqual(beta.scopeAssessment, {
    targetCountry: 'VN',
    identity: { status: 'supported', evidenceIds: ['beta-source'], reasonCodes: [] },
    country: { status: 'mismatched', relation: null, evidenceIds: ['beta-source'], reasonCodes: ['LOCATION_MISMATCH'] },
    product: { status: 'mismatched', evidenceIds: ['beta-source'], reasonCodes: ['PRODUCT_MISMATCH'] },
    eligibleForVerified: false
  });
  assert.equal(alpha.reviewStatus, 'pending');
  assert.equal(beta.reviewStatus, 'rejected');
  assert.equal(beta.leadScore, 98);
  assert.deepEqual(directoryRun, original);
});

test('scope and identity projection allow only recognized fields and references owned by the company', () => {
  const fixture = structuredClone(directoryRun);
  const company = fixture.companies.find(({ id }) => id === 'company-alpha');
  const lead = fixture.leads.find(({ id }) => id === 'lead-alpha');
  company.identityProfile.names.push(null, { discarded: true });
  company.identityProfile.profileUrls.push(
    'data:text/plain,discard',
    'https://directory.example/company-a?token=discard&view=registry',
    'https://user:discard@directory.example/company-a'
  );
  company.identityProfile.evidenceIds.push('beta-source', 'unread', 'alpha-source');
  company.identityProfile.raw = 'not projected';
  lead.scopeAssessment.raw = 'not projected';
  lead.scopeAssessment.identity.evidenceIds.push('beta-source', 'unread');
  lead.scopeAssessment.country = {
    ...lead.scopeAssessment.country, status: 'approved', relation: 'service_market',
    evidenceIds: ['beta-source', 'unread'], raw: 'not projected'
  };
  lead.scopeAssessment.product = {
    ...lead.scopeAssessment.product, status: 'conflicting', evidenceIds: ['alpha-source', 'beta-source'],
    reasonCodes: ['PRODUCT_CONFLICT', 'PRODUCT_CONFLICT', 27]
  };

  const [alpha] = toDiscoveryView(fixture).prospects;
  assert.deepEqual(alpha.identityProfile, {
    names: ['Alpha Sink Supply Ltd'],
    identifiers: ['alpha-company-id'],
    profileUrls: ['https://directory.example/company-a', 'https://directory.example/company-a?view=registry'],
    officialDomains: ['alpha-scope.example'],
    evidenceIds: ['alpha-source']
  });
  assert.deepEqual(alpha.scopeAssessment, {
    targetCountry: 'VN',
    identity: { status: 'supported', evidenceIds: ['alpha-source'], reasonCodes: [] },
    country: { status: 'unknown', relation: null, evidenceIds: [], reasonCodes: ['OFFICE_MATCH'] },
    product: { status: 'conflicting', evidenceIds: ['alpha-source'], reasonCodes: ['PRODUCT_CONFLICT'] },
    eligibleForVerified: false
  });
});

test('scope cannot remain matched when its claimed support belongs to a different company', () => {
  const fixture = structuredClone(directoryRun);
  const { country } = fixture.leads[0].scopeAssessment;
  country.evidenceIds = ['beta-source'];
  const [alpha] = toDiscoveryView(fixture).prospects;
  assert.deepEqual(alpha.scopeAssessment?.country, {
    status: 'unknown', relation: null, evidenceIds: [], reasonCodes: ['OFFICE_MATCH']
  });
  assert.equal(alpha.scopeAssessment.eligibleForVerified, false);
});

test('M1.2 R4 discovery projects one China location from the two supported country spellings', async () => {
  const name = 'Alpha Supplies Ltd';
  const website = 'https://alphasupplies.example/';
  const content = 'We are a distributor of stainless steel kitchen sinks. We export to Vietnam.';
  const retrievedAt = '2025-02-07T12:30:00Z';
  const locations = new Map([['China', website + 'products'], ['中国', website + 'contact']]);
  const pages = new Map([...locations].map(([addressCountry, url]) => [url,
    '<title>' + name + '</title><script type="application/ld+json">' + JSON.stringify({
      '@context': 'https://schema.org', '@type': 'Organization', name, url: website,
      address: { '@type': 'PostalAddress', addressCountry }
    }) + '</script><body><h1>' + name + '</h1><p>' + content + '</p></body>'
  ]));
  const engine = await createLeadDiscoveryEngine({
    aiProvider: new LocalLeadDiscoveryAiProvider(), evidenceOrigin: 'fixture', maxSearchQueries: 1,
    searchProviders: [{ name: 'fixture-search', async search(_query, { stage }) {
      return stage === 'contact' ? [] : [...pages.keys()].map((url) => ({ title: name, url, snippet: content }));
    } }],
    pageFetcher: { async fetch(url) { return { url, status: 200, html: pages.get(url), retrievedAt }; } }
  });
  const discovered = await engine.discover({ product: 'stainless steel kitchen sinks', country: 'VN', targetCompanyTypes: ['distributor'] });
  assert.equal(discovered.companies.length, 1);
  assert.equal(discovered.leads.length, 1);
  const [company] = discovered.companies;
  assert.equal(company.country, '中国');
  assert.deepEqual([company.scopeAssessment.country.status, company.scopeAssessment.country.relation], ['mismatched', null]);
  assert.ok(company.scopeAssessment.country.reasonCodes.includes('COUNTRY_MARKET_ONLY'));
  assert.notEqual(discovered.leads[0].qualificationTier, 'verified');
  const original = structuredClone(discovered);
  const view = toDiscoveryView(discovered);
  const [prospect] = view.prospects;
  const evidence = new Map(view.evidenceRecords.map((record) => [record.id, record]));
  const countryFacts = prospect.facts.filter(({ field }) => field === 'country');
  assert.deepEqual(countryFacts, company.facts.filter(({ field }) => field === 'country'));
  assert.deepEqual(countryFacts.map(({ value }) => value).sort(), [...locations.keys()]);
  for (const { value, status, evidenceIds } of countryFacts) {
    assert.equal(status, 'supported');
    assert.deepEqual(evidenceIds.map((id) => {
      const { sourceUrl, origin, retrievedAt } = evidence.get(id);
      return [sourceUrl, origin, retrievedAt];
    }), [[locations.get(value), 'fixture', retrievedAt]]);
  }
  assert.equal(prospect.targetCountry, 'VN');
  assert.equal(prospect.country, '中国');
  assert.deepEqual(discovered, original);
});

test('equivalent country codes and names retain a supported location while conflicts stay unresolved', () => {
  for (const [alternateLocation, status, displayedLocation] of [
    ['China', 'supported', 'CN'], ['Singapore', 'supported', null], ['China', 'conflicting', null]
  ]) {
    const fixture = structuredClone(directoryRun);
    fixture.evidenceRecords.push({ ...origin, id: 'hq-source', excerpt: 'Headquartered in ' + alternateLocation });
    const company = fixture.companies.find(({ id }) => id === 'company-alpha');
    company.evidenceRecordIds.push('hq-source');
    company.facts.push({ field: 'country', value: alternateLocation, status, evidenceIds: ['hq-source'] });

    const [alpha] = toDiscoveryView(fixture).prospects;
    assert.equal(alpha.country, displayedLocation);
    assert.deepEqual(alpha.facts.filter(({ field }) => field === 'country').map(({ value }) => value), ['CN', alternateLocation]);
  }
});

test('a country claim without evidence owned by the company leaves its location unresolved', () => {
  const fixture = structuredClone(directoryRun);
  const company = fixture.companies.find(({ id }) => id === 'company-alpha');
  company.country = 'CN';
  company.facts.find(({ field }) => field === 'country').evidenceIds = ['beta-source', 'missing'];

  const [alpha] = toDiscoveryView(fixture).prospects;
  assert.equal(alpha.country, null);
  assert.deepEqual(alpha.facts.find(({ field }) => field === 'country'), {
    field: 'country', value: 'CN', status: 'inferred', evidenceIds: [], verifiedAt: null
  });
});

test('a historical verified tier and rejected review retain business IDs without a scope assessment', () => {
  const historical = structuredClone(run);
  historical.leads[0].qualificationTier = 'verified';
  const [prospect] = toDiscoveryView(historical).prospects;
  assert.deepEqual({
    runId: prospect.runId, companyId: prospect.companyId, leadId: prospect.leadId,
    qualificationTier: prospect.qualificationTier, reviewStatus: prospect.reviewStatus,
    scopeAssessment: prospect.scopeAssessment
  }, {
    runId: 'run-1', companyId: 'company-1', leadId: 'lead-1',
    qualificationTier: 'verified', reviewStatus: 'rejected', scopeAssessment: null
  });
});
