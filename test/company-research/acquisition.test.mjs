import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough, Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { createEvidence, createFact } from '../../src/evidence/evidence-record.js';
import { HttpPageFetcher } from '../../src/lead-discovery/acquisition/page-fetcher.js';
import { collectCompanyResearch } from '../../src/company-research/acquisition.js';
import { restoreResearchSource } from '../../src/company-research/source-company.js';
import { buildDossierDraft } from '../../src/company-research/dossier-model.js';
import { alpha, alphaId, extract, html, origin, observedAt, runFor, url } from './fixture.mjs';

export const contactUrl = new URL('/contact', url).href;
const oldEmail = '<a href="mailto:sales@alphasupplies.example">Sales</a>';
const phone = '<a href="tel:+84281234567">Telephone</a>';
const page = (sourceUrl, body = html(), status = 200) => ({ url: sourceUrl, html: body, status, retrievedAt: '2025-02-08T12:30:00Z' });
const provider = (search) => ({ name: 'fixture-search', search });
const collect = async (company, dependencies, { refresh = false, signal, previousDossier } = {}) => {
  const source = restoreResearchSource(runFor(company), company.id, { evidenceOrigin: origin });
  const acquisition = await collectCompanyResearch({ source, previousDossier, refresh, signal }, dependencies);
  return buildDossierDraft({ source, acquisition, previousDossier });
};

test('a saved URL and an observed email each still allow phone supplementation without a search provider', async () => {
  for (const contacts of ['', oldEmail]) {
    const source = alpha({ contacts });
    source.phone = ['+84289999999'];
    const requests = [];
    const dossier = await collect(source, { pageFetcher: { async fetch(link) {
      requests.push(link);
      return page(link, html({ contacts: oldEmail + (link === contactUrl ? phone : ''),
        extra: '<a href="/contact">Contact</a>' }));
    } } });
    assert.ok(requests.includes(contactUrl));
    assert.equal(dossier.resultStatus, 'complete');
    const direct = dossier.contacts.find(({ type }) => type === 'phone');
    assert.equal(direct.value, '+84281234567');
    assert.equal(dossier.evidenceRecords.find(({ id }) => id === direct.evidenceIds[0]).sourceUrl, contactUrl);
    assert.ok(!dossier.contacts.some(({ value }) => value === '+84289999999'));
    assert.equal(dossier.budgetUsage.used.search, 0);
  }
});

test('direct/contact and search aliases share one page fetch but preserve each query hit', async () => {
  const requests = [];
  const dossier = await collect(alpha({ statement: 'Welcome.', contacts: oldEmail }), {
    searchProviders: [provider(async () => [{ title: 'Alpha Supplies Ltd', url, snippet: 'Welcome.',
      retrievedAt: observedAt }])],
    pageFetcher: { async fetch(link) { requests.push(link); return page(link, html({ statement: 'Welcome.', contacts: oldEmail })); } }
  });
  assert.equal(requests.filter((link) => link === url).length, 1);
  assert.ok(dossier.searchObservations.length >= 2);
  assert.equal(new Set(dossier.searchObservations.map(({ queryId }) => queryId)).size, dossier.searchObservations.length);
  for (const { evidenceIds } of dossier.searchObservations) {
    assert.equal(dossier.evidenceRecords.find(({ id }) => id === evidenceIds[0]).retrievedAt, observedAt);
  }
});

test('real page scheduler meters six redirect hops and search runner meters three provider attempts', async () => {
  const requests = [];
  const searches = [];
  const pageFetcher = new HttpPageFetcher({
    dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
    request: async (target) => {
      requests.push(target.href);
      const n = Number(target.pathname.slice(1) || 0);
      return Object.assign(Readable.from([]), { statusCode: 302, headers: { location: '/' + (n + 1) } });
    }
  });
  const providers = Array.from({ length: 4 }, (_, i) => ({ name: 'fixture-' + i, async search(query) {
    searches.push(query);
    if (!i) throw Object.assign(new Error('fixture'), { code: 'SERPAPI_BUSINESS_ERROR', httpStatus: 200 });
    return [];
  } }));
  const dossier = await collect(alpha({ contacts: oldEmail }), { searchProviders: providers, pageFetcher,
    budgetLimits: { maxPageRequests: 60, maxSearchCalls: 30, pageConcurrency: 30, perHostConcurrency: 10 } });
  assert.equal(searches.length, 3);
  assert.equal(requests.length, 6);
  assert.deepEqual(dossier.budgetUsage.used, { search: 3, page: 6 });
  assert.equal(dossier.queryExecutions.find(({ status }) => status === 'failed').httpStatus, 200);
  assert.ok(dossier.queryExecutions.some(({ reason }) => reason === 'search_budget_exhausted'));
  assert.ok(dossier.budgetUsage.pageExecutions.some(({ reason }) => reason === 'page_budget_exhausted'));
  assert.equal(dossier.budgetUsage.perHostConcurrencyPeak, 1);
  assert.equal(dossier.resultStatus, 'partial');
});

test('absolute deadline bounds DNS, connection and body, and stops new calls', async () => {
  for (const stage of ['dns', 'connection', 'body']) {
    let calls = 0;
    let cancelled = false;
    const fetcher = new HttpPageFetcher({
      dnsLookup: async () => {
        if (stage === 'dns') await delay(55);
        return [{ address: '93.184.216.34', family: 4 }];
      },
      request: async (_target, { signal }) => {
        calls++;
        if (stage === 'connection') {
          return new Promise((resolve, reject) => signal.addEventListener('abort', () => {
            cancelled = true;
            reject(signal.reason);
          }, { once: true }));
        }
        const body = Object.assign(new PassThrough(), { statusCode: 200, headers: { 'content-type': 'text/html' } });
        body.once('close', () => { cancelled = true; });
        body.write('<title>Alpha Supplies Ltd</title>');
        return body;
      }
    });
    let searches = 0;
    const dossier = await collect(alpha(), { pageFetcher: fetcher, budgetLimits: { activeTimeoutMs: 30 },
      searchProviders: [provider(async () => { searches++; return []; })] });
    await delay(65);
    assert.ok(dossier.budgetUsage.reasons.includes('deadline_exceeded'), stage);
    assert.equal(calls, stage === 'dns' ? 0 : 1, stage);
    assert.equal(cancelled, stage !== 'dns', stage);
    assert.equal(searches, 0, stage);
    assert.equal(dossier.resultStatus, 'partial', stage);
  }
});

test('no matches, provider failure and missing configuration have distinct outcomes', async () => {
  const legacy = { id: alphaId, companyName: 'Alpha Supplies Ltd' };
  const noHits = await collect(legacy, { searchProviders: [provider(async () => [])] });
  assert.equal(noHits.resultStatus, 'empty');
  const failed = await collect(legacy, { searchProviders: [provider(async () => { throw new Error('fixture failure'); })] });
  assert.equal(failed.resultStatus, 'unavailable');
  assert.ok(failed.reasons.some(({ code }) => code === 'SEARCH_PROVIDER_ERROR'));
  const unconfigured = await collect(legacy, {});
  assert.equal(unconfigured.resultStatus, 'unavailable');
  assert.ok(unconfigured.reasons.some(({ code }) => code === 'SEARCH_PROVIDER_NOT_CONFIGURED'));
});

test('unrelated redirect content is diagnostic and supplies no company facts or contacts', async () => {
  const dossier = await collect(alpha(), { pageFetcher: { fetch: async () => page('https://beta.example/',
    html({ name: 'Beta LLC', location: 'China', contacts: '<a href="mailto:sales@beta.example">Sales</a>' })) },
    searchProviders: [provider(async () => [])] });
  assert.ok(dossier.reasons.some(({ code }) => code === 'PAGE_IDENTITY_UNRESOLVED'));
  assert.ok(!dossier.facts.some(({ value }) => value === 'Beta LLC' || value === 'China'));
  assert.deepEqual(dossier.contacts, []);
});

test('a saved search observation can be corroborated by the exact document, with no title fallback across redirects', async () => {
  const snippet = createEvidence({ sourceType: 'search_snippet', sourceUrl: url, title: 'Alpha Supplies Ltd',
    excerpt: 'Alpha Supplies Ltd importer', retrievedAt: observedAt, origin });
  const company = { id: alphaId, companyName: 'Alpha Supplies Ltd', evidenceRecords: [snippet], evidenceRecordIds: [snippet.id],
    facts: [createFact('companyName', 'Alpha Supplies Ltd', snippet)], contacts: [] };
  const deps = (finalUrl) => ({ pageFetcher: { async fetch() {
    return page(finalUrl, html({ contacts: oldEmail + phone }));
  } }, searchProviders: [provider(async () => [])] });
  const positive = await collect(company, deps(url));
  assert.equal(positive.resultStatus, 'complete');
  assert.ok(positive.contacts.some(({ type }) => type === 'phone'));
  const negative = await collect(company, deps('https://different-alpha.example/'));
  assert.deepEqual(negative.contacts, []);
  assert.equal(negative.scopeAssessment.identity.status, 'unknown');
});
test('a confirmed first contact document completes the optional phone lookup without a search provider', async () => {
  const company = { ...extract(html({ contacts: oldEmail }), contactUrl), id: alphaId };
  const dossier = await collect(company, { pageFetcher: { fetch: async (link) => page(link, html({ contacts: oldEmail })) } });
  assert.equal(dossier.resultStatus, 'complete');
  assert.equal(dossier.queryExecutions.length, 0);
  assert.match(dossier.uncertainties.find(({ field }) => field === 'phone').message, /sources checked/);
});
test('search titles cannot assign another company’s product claims to the selected website', async () => {
  const contacts = oldEmail + phone;
  const statement = 'We are a wholesale distributor.';
  const company = alpha({ contacts, statement });
  const research = (snippet) => collect(company, {
    searchProviders: [provider(async () => [{ title: 'Alpha Supplies Ltd', url, snippet, retrievedAt: observedAt }])],
    pageFetcher: { async fetch(link) { return page(link, html({ contacts, statement })); } }
  });
  const other = await research('Beta LLC sells stainless steel kitchen sinks.');
  assert.equal(other.scopeAssessment.product.status, 'unknown');
  assert.equal(other.resultStatus, 'partial');
  assert.ok(other.searchObservations.length);
  assert.ok(other.searchObservations.every((hit) => hit.evidenceIds.every((id) => !other.companyEvidenceIds.includes(id))));
  const own = await research('Alpha Supplies Ltd distributes stainless steel kitchen sinks.');
  assert.equal(own.scopeAssessment.product.status, 'matched');
  assert.equal(own.resultStatus, 'complete');
  assert.ok(own.scopeAssessment.product.evidenceIds.every((id) => own.companyEvidenceIds.includes(id)));
});

test('a saved run with no target country can still acquire an attributable page', async () => {
  const run = runFor(alpha({ contacts: oldEmail + phone }));
  delete run.country;
  const source = restoreResearchSource(run, alphaId, { evidenceOrigin: origin });
  const acquisition = await collectCompanyResearch({ source, refresh: true }, {
    searchProviders: [provider(async () => [])],
    pageFetcher: { async fetch(link) { return page(link, html({ contacts: oldEmail + phone })); } }
  });
  const dossier = buildDossierDraft({ source, acquisition });
  assert.equal(dossier.context.targetCountry, null);
  assert.equal(dossier.scopeAssessment.country.status, 'unknown');
  assert.equal(dossier.resultStatus, 'partial');
  assert.ok(dossier.facts.some(({ field, value }) => field === 'country' && value === 'Vietnam'));
});
test('remaining search documents are left alone once the outstanding evidence gaps are filled', async () => {
  const requests = [];
  const urls = ['/products/sinks', '/company/profile', '/company/operations'].map((route) => new URL(route, url).href);
  const dossier = await collect(alpha({ statement: 'Welcome.', contacts: oldEmail }), {
    budgetLimits: { maxPageRequests: 5, pageConcurrency: 1 },
    searchProviders: [provider(async () => urls.map((link) => ({ title: 'Alpha Supplies Ltd', url: link, snippet: 'Welcome.' })))],
    pageFetcher: { async fetch(link) {
      requests.push(link);
      if (link === url) return page(link, html({ statement: 'Welcome.', contacts: oldEmail }));
      if (link === urls[0]) return page(link, html({ contacts: oldEmail + phone }));
      return page(link, '', 404);
    } }
  });
  assert.equal(dossier.resultStatus, 'complete');
  assert.ok(requests.includes(urls[0]));
  assert.ok(!requests.includes(urls[1]) && !requests.includes(urls[2]));
  assert.deepEqual(dossier.budgetUsage.reasons, []);
});