import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runSearchQueries } from '../../src/lead-discovery/acquisition/search-runner.js';

const broadQuery = { stage: 'broad', language: 'en', query: 'Vietnam electrical companies' };

function runSearch(providers, queries = [broadQuery]) {
  return runSearchQueries({ queries, providers, country: { country: 'VN' }, evidenceOrigin: 'fixture' });
}

test('search limits each query while retaining distinct pages on the same website', async () => {
  let requestedLimit;
  const result = await runSearch([{
    name: 'fixture-search',
    sourceType: 'search_engine',
    async search(_query, options) {
      requestedLimit = options.limit;
      return [
        { title: 'Alpha products', url: 'https://alpha.example/products', snippet: 'Electrical distributor' },
        { title: 'Alpha contact', url: 'https://alpha.example/contact', snippet: 'Company profile' },
        ...Array.from({ length: 9 }, (_, index) => ({
          title: `Company ${index + 1}`,
          url: `https://company-${index + 1}.example/`,
          snippet: 'Vietnam electrical company'
        }))
      ];
    }
  }]);

  assert.equal(requestedLimit, 10, 'discovery should request ten organic results per query');
  assert.equal(result.results.length, 10, 'the per-query result limit applies before document grouping');
  assert.deepEqual(result.results.slice(0, 2).map(({ hits }) => hits.map(({ url, title, snippet }) => [url, title, snippet])), [
    [['https://alpha.example/products', 'Alpha products', 'Electrical distributor']],
    [['https://alpha.example/contact', 'Alpha contact', 'Company profile']]
  ]);
  assert.ok(!result.results.some(({ url }) => url === 'https://company-9.example/'));
});

test('a shared fetch document retains each observed URL, snippet, and query context', async () => {
  const contactQuery = { stage: 'contact', language: 'vi', query: 'Alpha liên hệ' };
  const observations = [
    { url: 'https://alpha.example/products#stock', title: 'Alpha products', snippet: 'Electrical distributor' },
    { url: 'https://alpha.example/products#contact', title: 'Alpha contact', snippet: 'Sales contacts' }
  ];
  const result = await runSearch([{
    name: 'fixture-search',
    async search(query) { return query === broadQuery.query ? [observations[0]] : [observations[1]]; }
  }], [broadQuery, contactQuery]);

  assert.equal(result.results.length, 1);
  const [{ hits, sources }] = result.results;
  assert.deepEqual(hits.map(({ url, title, snippet }) => ({ url, title, snippet })), observations);
  assert.deepEqual(sources.map(({ sourceUrl, query, language, stage }) => ({ sourceUrl, query, language, stage })), [
    { ...broadQuery, sourceUrl: observations[0].url }, { ...contactQuery, sourceUrl: observations[1].url }
  ]);
  assert.notEqual(hits[0].evidence.id, hits[1].evidence.id);
  assert.deepEqual(result.searchObservations.map(({ evidenceRecordId, retrievedAt }) => [evidenceRecordId, retrievedAt]),
    hits.map(({ evidence, retrievedAt }) => [evidence.id, retrievedAt]));
  for (const { url, title, snippet, retrievedAt, evidence } of hits) {
    assert.equal(evidence.sourceUrl, url);
    assert.equal(evidence.title, title);
    assert.equal(evidence.excerpt, snippet);
    assert.equal(evidence.origin, 'fixture');
    assert.equal(evidence.provider, 'fixture-search');
    assert.equal(evidence.retrievedAt, retrievedAt);
    assert.ok(Number.isFinite(Date.parse(retrievedAt)));
  }
});

test('an identical URL keeps two independent provider observations', async () => {
  const url = 'https://alpha.example/products';
  const result = await runSearch([{
    name: 'fixture-1', async search() { return [{
      url, title: 'Alpha products', sourceRecordId: 'row-2024', retrievedAt: '2024-10-05T02:30:00-04:00'
    }]; }
  }, {
    name: 'fixture-2', async search() { return [{ url, title: 'Alpha catalog' }]; }
  }]);
  assert.equal(result.results.length, 1);
  assert.deepEqual(result.results[0].hits.map(({ evidence }) => [evidence.provider, evidence.title]), [
    ['fixture-1', 'Alpha products'], ['fixture-2', 'Alpha catalog']
  ]);
  assert.equal(result.results[0].hits[0].evidence.sourceRecordId, 'row-2024');
  assert.equal(result.results[0].hits[0].evidence.retrievedAt, '2024-10-05T02:30:00-04:00');
  assert.notEqual(result.results[0].hits[0].evidence.id, result.results[0].hits[1].evidence.id);
});

test('document grouping preserves paths, query parameters, schemes, and subdomains', async () => {
  const urls = [
    'https://directory.example/company-a',
    'https://directory.example/company-b',
    'https://directory.example/company?company=a',
    'https://directory.example/company?company=b',
    'https://directory.example/Company-a',
    'https://directory.example/company-a/',
    'https://www.directory.example/company-a',
    'https://m.directory.example/company-a',
    'http://directory.example/company-a'
  ];
  const result = await runSearch([{
    async search() { return urls.map((url) => ({ url, title: 'Company profile' })); }
  }]);
  assert.deepEqual(result.results.map(({ url }) => url), urls);
});

test('search retains the valid hit and reports rejected links as a retrieval gap', async () => {
  const url = 'https://alpha.example/company';
  const result = await runSearch([{
    async search() {
      return [url, 'alpha.example/company', 'ftp://alpha.example/company', 'javascript:alert(1)', 'not-a-url']
        .map((link) => ({ link, title: 'Alpha LLC' }));
    }
  }]);
  assert.deepEqual(result.results.map(({ hits }) => hits.map((hit) => hit.url)), [[url]]);
  assert.equal(result.successfulCalls, 1);
  assert.deepEqual(result.warnings.map(({ code, providerErrorCode }) => [code, providerErrorCode]),
    [['SEARCH_PROVIDER_ERROR', 'SEARCH_INVALID_RESULT']]);
  assert.equal(result.queryExecutions[0].resultCount, 5);
  assert.equal(result.queryExecutions[0].status, 'succeeded');
});

test('an informational Provider warning does not become a retrieval gap', async () => {
  const result = await runSearch([{ async search(_query, { onWarning }) {
    onWarning({ code: 'SEARCH_LOCALE_FALLBACK' });
    return [];
  } }]);
  assert.equal(result.queryExecutions[0].errorCode, 'SEARCH_LOCALE_FALLBACK');
  assert.equal(result.queryExecutions[0].status, 'succeeded');
  assert.deepEqual(result.warnings, []);
});
