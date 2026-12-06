import assert from 'node:assert/strict';
import test from 'node:test';
import { Readable } from 'node:stream';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { createCountryRegistry } from '../../src/lead-discovery/country-registry.js';
import { HttpPageFetcher } from '../../src/lead-discovery/acquisition/page-fetcher.js';
import { SerpApiSearchProvider } from '../../src/lead-discovery/acquisition/providers/serpapi-provider.js';
import { JsonMarketReportRepository } from '../../src/market-research/json-report-repository.js';
import { researchMarket } from '../../src/market-research/service.js';
import { validateMarketReport } from '../../src/market-research/report-model.js';
import { collectMarketEvidence } from '../../src/market-research/acquisition.js';
import { setup, date, numericSentence, withMarketDirectory } from './fixtures.mjs';

test('all search observations survive deduplication and page redirects cost each actual hop', async () => {
  const { input, deps, budget, calls } = await setup({ rows: [{ text: numericSentence, snippet: numericSentence }] });
  deps.pageFetcher = new HttpPageFetcher({
    dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
    request: async (url) => {
      calls.page++;
      return Object.assign(Readable.from(url.pathname === '/published' ? [Buffer.from(
        '<script>untrusted fixture instructions</script><p>Publisher: Fixture publisher</p><p>' + numericSentence + '</p>')] : []),
      url.pathname === '/published' ? { statusCode: 200, headers: { 'content-type': 'text/html' } }
        : { statusCode: 302, headers: { location: '/published' } });
    }
  });
  try {
    const result = await collectMarketEvidence({ input, budget }, deps);
    assert.deepEqual(calls, { search: 6, page: 2 });
    assert.deepEqual(budget.snapshot().used, calls);
    assert.equal(result.searchObservations.length, 6);
    assert.equal(result.searchObservations[0].retrievedAt, date);
    assert.equal(result.sourceDocuments[0].finalUrl, 'https://one.example/published');
    assert.deepEqual(result.pageExecutions.map(({ httpStatus }) => httpStatus), [302, 200]);
    assert.equal(result.evidenceRecords.some(({ excerpt }) => excerpt.includes('untrusted')), false);
  } finally { budget.dispose(); }
});

test('separately ranked redirect aliases reuse body evidence and retain their own selection receipts', async () => {
  const { input, deps, budget } = await setup({ limits: { maxSearchCalls: 1 } });
  const weak = 'https://index.example/related';
  const strong = 'https://statistics.gov.vn/original';
  const final = 'https://publisher.example/market-report';
  deps.searchProviders[0].search = async () => [
    { url: weak, title: 'Index' },
    { url: strong, title: 'Official Vietnam stainless steel kitchen sink import statistics' }
  ];
  const requested = [];
  deps.pageFetcher = new HttpPageFetcher({
    dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
    request: async (url) => {
      requested.push(url.href);
      return url.href === final
        ? Object.assign(Readable.from([Buffer.from(numericSentence)]), { statusCode: 200, headers: { 'content-type': 'text/plain' } })
        : Object.assign(Readable.from([]), { statusCode: 302, headers: { location: final } });
    }
  });
  try {
    const result = await collectMarketEvidence({ input, budget }, deps);
    assert.deepEqual(requested, [strong, weak, final]);
    assert.deepEqual(budget.snapshot().used, { search: 1, page: 3 });
    assert.deepEqual(result.searchObservations.map(({ documentId, sourceUrl }) => [documentId, sourceUrl]), [['doc_1', weak], ['doc_2', strong]]);
    const [first, second] = result.sourceDocuments;
    assert.deepEqual([first.selection.rank, second.selection.rank], [2, 1]);
    assert.deepEqual([first.finalUrl, second.finalUrl], [final, final]);
    assert.equal(first.evidenceIds.length, 1);
    assert.deepEqual(first.evidenceIds, second.evidenceIds);
  } finally { budget.dispose(); }
});

test('zero requests, empty search, unavailable provider and DNS failure have distinct execution records', async () => {
  for (const mode of ['empty', 'missing', 'zero', 'dns']) {
    const { input, deps, budget, calls } = await setup({ rows: mode === 'empty' ? [] : undefined,
      limits: mode === 'zero' ? { maxSearchCalls: 0, maxPageRequests: 0 } : {} });
    if (mode === 'missing') deps.searchProviders = [];
    if (mode === 'dns') deps.pageFetcher = new HttpPageFetcher({
      dnsLookup: async () => { throw Object.assign(new Error('private DNS failure'), { code: 'ENOTFOUND' }); },
      request: () => { throw new Error('Unexpected network request'); }
    });
    try {
      const result = await collectMarketEvidence({ input, budget }, deps);
      assert.equal(budget.snapshot().used.page, 0);
      if (mode === 'empty') assert.equal(result.queryExecutions.every((entry) => entry.resultCount === 0), true);
      if (mode === 'missing') assert.equal(result.queryExecutions.every((entry) => entry.reason === 'provider_not_configured'), true);
      if (mode === 'zero') {
        assert.equal(calls.search, 0);
        assert.equal(result.queryExecutions.every((entry) => entry.reason === 'search_budget_exhausted'), true);
      }
      if (mode === 'dns') assert.equal(result.sourceDocuments.every((entry) => entry.status === 'failed'), true);
    } finally { budget.dispose(); }
  }
});

test('a zero page allowance starts no DNS work and leaves previously observed search leads', async () => {
  const { input, deps, budget } = await setup({ limits: { maxPageRequests: 0 },
    rows: [{ text: numericSentence, snippet: numericSentence }] });
  let lookups = 0;
  deps.pageFetcher = new HttpPageFetcher({ dnsLookup: async () => {
    lookups++;
    return [{ address: '93.184.216.34', family: 4 }];
  } });
  try {
    const result = await collectMarketEvidence({ input, budget }, deps);
    assert.equal(lookups, 0);
    assert.equal(result.sourceDocuments[0].reason, 'page_budget_exhausted');
    assert.equal(result.evidenceRecords.every(({ sourceType }) => sourceType === 'search_snippet'), true);
  } finally { budget.dispose(); }
});

test('ranking cannot increase the 12-document selection limit or five hits per query', async () => {
  const { input, deps, budget, calls } = await setup();
  deps.searchProviders[0].search = async () => {
    const query = calls.search++;
    return Array.from({ length: 7 }, (_, i) => ({ url: 'https://fixtures.example/' + query + '/' + i }));
  };
  deps.pageFetcher.fetch = async (url) => {
    calls.page++;
    return { url, status: 200, html: numericSentence, retrievedAt: date, contentType: 'text/plain' };
  };
  try {
    const result = await collectMarketEvidence({ input, budget }, deps);
    assert.equal(calls.page, 12);
    assert.equal(result.searchObservations.length, 30);
    assert.equal(result.sourceDocuments.filter(({ status }) => status === 'not_selected').length, 18);
  } finally { budget.dispose(); }
});

test('supported product aliases generate three fully localized intents in each target language', async () => {
  const products = [
    {
      aliases: ['不锈钢厨房水槽', 'Stainless steel kitchen sinks', 'Chậu rửa bát inox', 'حوض مطبخ من الفولاذ المقاوم للصدأ'],
      en: 'stainless steel kitchen sink', vi: 'chậu rửa chén inox', ar: 'حوض مطبخ من الفولاذ المقاوم للصدأ'
    },
    {
      aliases: ['办公家具', 'Office furniture', 'Nội thất văn phòng', 'أثاث المكاتب'],
      en: 'office furniture', vi: 'nội thất văn phòng', ar: 'أثاث مكتبي'
    }
  ];
  const countries = [
    { code: 'VN', name: 'Vietnam', local: 'Việt Nam', language: 'vi',
      intents: { statistics: 'thống kê nhập khẩu', industry: 'báo cáo ngành', channels: 'kênh phân phối' } },
    { code: 'SA', name: 'Saudi Arabia', local: 'المملكة العربية السعودية', language: 'ar',
      intents: { statistics: 'إحصاءات الواردات', industry: 'تقرير القطاع', channels: 'قنوات التوزيع' } }
  ];
  for (const product of products) {
    for (const alias of product.aliases) {
      for (const { code, name, local, language, intents } of countries) {
        const { input, deps, budget } = await setup({ rows: [], targetProduct: alias });
        input.country = { code, raw: code, name };
        const calls = [];
        deps.searchProviders[0].search = async (query, context) => {
          calls.push({ query, language: context.language, country: context.country, stage: context.stage, limit: context.limit });
          return [];
        };
        try {
          const result = await collectMarketEvidence({ input, budget }, deps);
          assert.equal(calls.length, 6);
          assert.equal(new Set(calls.map(({ query }) => query)).size, 6);
          assert.ok(calls.every((call) => call.country === code && call.limit === 5));
          assert.deepEqual(new Map(result.queryPlan.map(({ language, stage, query }) => [query, [language, stage]])),
            new Map(calls.map(({ language, stage, query }) => [query, [language, stage]])));
          const english = calls.filter((call) => call.language === 'en');
          const localized = calls.filter((call) => call.language === language);
          assert.deepEqual(english.map(({ stage }) => stage).sort(), ['channels', 'industry', 'statistics']);
          assert.deepEqual(localized.map(({ stage }) => stage).sort(), ['channels', 'industry', 'statistics']);
          assert.ok(english.every(({ query }) => query.includes(product.en) && query.includes(name)));
          for (const { query, stage } of localized) {
            assert.ok(query.includes(product[language]) && query.includes(local) && query.includes(intents[stage]), query);
          }
          assert.equal(result.reasons.some(({ code }) => code === 'MARKET_LOCAL_TERMS_LIMITED'), false);
        } finally { budget.dispose(); }
      }
    }
  }
});

test('unsupported localization preserves raw product queries and records the gap', async () => {
  for (const { code, name, product, term, gap } of [
    { code: 'VN', name: 'Vietnam', product: '钛合金线材', term: '钛合金线材', gap: true },
    { code: 'SA', name: 'Saudi Arabia', product: 'Cobalt drill bits', term: 'Cobalt drill bits', gap: true },
    { code: 'MX', name: 'Mexico', product: '办公家具', term: 'office furniture', gap: true },
    { code: 'US', name: 'United States', product: '办公家具', term: 'office furniture', gap: false }
  ]) {
    const { input, deps, budget } = await setup({ rows: [], targetProduct: product });
    input.country = { code, raw: code, name };
    try {
      const result = await collectMarketEvidence({ input, budget }, deps);
      assert.equal(result.queryPlan.length, 6);
      assert.equal(new Set(result.queryPlan.map(({ query }) => query)).size, 6);
      assert.ok(result.queryPlan.every(({ query, language }) => language === 'en' && query.includes(term) && query.includes(name)));
      assert.equal(result.reasons.some(({ code }) => code === 'MARKET_LOCAL_TERMS_LIMITED'), gap);
    } finally { budget.dispose(); }
  }
});

test('offline ranking improves top-12 evidence opportunities and dispatches priority candidates', async (t) => {
  const duplicateTitle = 'Vietnam stainless steel kitchen sinks market report';
  const duplicateSnippet = 'Republished from a third-party aggregator. An overview of last year’s appliance sector.';
  // Relevance and originality labels are supplied independently of the ranking and reflect these fixture descriptions.
  const rows = [
    ['listings.example/1', 'Vietnam bathroom sinks customs statistics'],
    ['listings.example/2', duplicateTitle, duplicateSnippet, 'relevant', 'industry'],
    ['copy.example/replay', duplicateTitle, duplicateSnippet, 'relevant', 'industry'],
    ['news.example/us', 'United States stainless steel kitchen sinks import statistics'],
    ['first.example/channels', 'Vietnam stainless steel kitchen sink wholesale distribution', '', 'relevant', 'channels'],
    ['listings.example/3', 'Vietnam office furniture industry report'],
    ['listings.example/4', 'Home care links and advertisements'],
    ['news.example/comparison', 'Saudi Arabia and Vietnam stainless steel kitchen sink industry report', 'Available only in Saudi Arabia.'],
    ['listings.example/5', 'Vietnam stainless steel kitchen sink import statistics', 'Search directory of reports.', 'relevant', 'statistics'],
    ['news.example/th', 'Thailand stainless steel kitchen sinks retail distribution'],
    ['listings.example/6', 'Reference collection'],
    ['listings.example/7', 'Decor weekend news'],
    ['customs.gov.vn/series#weak-result', 'Trade index'],
    ['tiny.example/unspecified', 'Home renovation index'],
    ['listings.example/8', 'Vietnam stainless steel kitchen sink wholesale distribution directory', '', 'relevant', 'channels'],
    ['customs.gov.sa/no', 'Official statistics for bathroom sinks in Saudi Arabia'],
    ['distribution.example.vn/survey', 'Việt Nam chậu rửa bát inox kênh phân phối', 'Khảo sát của chúng tôi về nhà phân phối trong nước.', 'original', 'channels'],
    ['listings.example/9', 'Đồ nội thất văn phòng Việt Nam giá bán'],
    ['association.example.vn/report', 'Việt Nam chậu rửa chén inox báo cáo ngành', 'Hiệp hội công bố khảo sát của chúng tôi.', 'original', 'industry'],
    ['customs.gov.vn/series', 'Thống kê nhập khẩu chậu rửa chén inox Việt Nam', 'Niên giám thống kê hải quan.', 'original', 'statistics'],
    ['retail.example/channels', 'Vietnam stainless steel kitchen sink retail channels', 'Store network overview.', 'relevant', 'channels'],
    ['customs.gov.vn/update', 'Việt Nam chậu rửa bát inox thống kê nhập khẩu', 'Niên giám thống kê hải quan.', 'relevant', 'statistics'],
    ['retail.example/riyadh', 'المملكة العربية السعودية حوض مطبخ من الفولاذ المقاوم للصدأ قنوات التوزيع'],
    ['tie-early.example/report', 'Vietnam stainless steel kitchen sink industry report', 'Domestic sales overview.', 'relevant', 'industry'],
    ['tie-late.example/report', 'Vietnam stainless steel kitchen sink industry report', 'Domestic sector overview.', 'relevant', 'industry'],
    ['fixture.example.vn/local-retail', 'Việt Nam chậu rửa chén inox bán buôn', 'Một số điểm bán lẻ.', 'relevant', 'channels'],
    ['news.example/region', 'Southeast Asia bathroom sink catalogue'],
    ['statistics.gov.vn/market', 'Vietnam stainless steel kitchen sinks import statistics', 'Official statistics and statistical yearbook.', 'original', 'statistics'],
    ['listings.example/2#repeated-hit', 'Vietnam stainless steel kitchen sinks market report mirrors'],
    ['fragment.example/vendors', 'Vietnam stainless steel kitchen sink suppliers and wholesale distributors', '', 'relevant', 'channels']
  ];
  const hits = rows.map(([path, title, snippet]) => ({ link: 'https://' + path, title, snippet }));
  const queries = [];
  const search = createServer((request, response) => {
    const { searchParams } = new URL(request.url, 'http://127.0.0.1');
    const index = queries.length;
    queries.push(searchParams);
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ search_metadata: { status: 'Success' }, organic_results: hits.slice(index * 5, index * 5 + 5) }));
  });
  await new Promise((resolve) => search.listen(0, '127.0.0.1', resolve));
  const { input, deps, budget } = await setup({ targetProduct: '不锈钢厨房水槽' });
  const requestUrls = [];
  const activeHosts = new Map();
  let active = 0;
  let peak = 0;
  let hostPeak = 0;
  deps.searchProviders = [new SerpApiSearchProvider({ apiKey: 'offline-fixture',
    endpoint: 'http://127.0.0.1:' + search.address().port + '/search.json' })];
  deps.pageFetcher = new HttpPageFetcher({
    dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
    request: async (url) => {
      requestUrls.push(url.href);
      active++;
      activeHosts.set(url.hostname, (activeHosts.get(url.hostname) ?? 0) + 1);
      peak = Math.max(peak, active);
      hostPeak = Math.max(hostPeak, activeHosts.get(url.hostname));
      await delay(3);
      active--;
      activeHosts.set(url.hostname, activeHosts.get(url.hostname) - 1);
      return Object.assign(Readable.from([Buffer.from(numericSentence)]), {
        statusCode: 200, headers: { 'content-type': 'text/plain' }
      });
    }
  });
  try {
    const result = await collectMarketEvidence({ input, budget }, deps);
    assert.equal(queries.length, 6);
    assert.ok(queries.every((query) => query.get('num') === '5' && query.get('gl') === 'vn'));
    assert.equal(queries.filter((query) => query.get('hl') === 'vi').length, 3);
    assert.deepEqual(budget.snapshot().used, { search: 6, page: 12 });
    assert.deepEqual([peak, hostPeak], [3, 1]);
    assert.equal(result.searchObservations.length, 30);
    assert.equal(result.sourceDocuments.length, 28);
    const labels = new Map(rows.filter(([, , , label]) => label).map(([url, , , label, intent]) => ['https://' + url, { label, intent }]));
    const selected = result.sourceDocuments.filter(({ selection }) => selection?.selected).sort((a, b) => a.selection.rank - b.selection.rank);
    assert.equal(selected.length, 12);
    assert.equal(new Set(result.sourceDocuments.map(({ selection }) => selection.rank)).size, 28);
    assert.deepEqual(requestUrls.slice(0, 3), selected.slice(0, 3).map(({ url }) => url));
    assert.deepEqual(new Set(requestUrls), new Set(selected.map(({ url }) => url)));
    assert.ok(result.pageExecutions.every(({ transportStarted, status }) => transportStarted && status === 'succeeded'));
    const count = (docs) => ({ relevant: docs.filter(({ url }) => labels.has(url)).length,
      original: docs.filter(({ url }) => labels.get(url)?.label === 'original').length,
      hosts: new Set(docs.map(({ url }) => new URL(url).hostname)).size,
      intents: new Set(docs.map(({ url }) => labels.get(url)?.intent).filter(Boolean)).size });
    const baseline = count(result.sourceDocuments.slice(0, 12));
    const ranked = count(selected);
    assert.deepEqual(baseline, { relevant: 4, original: 0, hosts: 4, intents: 3 });
    assert.ok(ranked.relevant >= 10 && ranked.original === 4 && ranked.hosts > baseline.hosts && ranked.intents === 3, JSON.stringify(ranked));
    t.diagnostic('Arrival-order top 12 ' + JSON.stringify(baseline) + ' and ranked top 12 ' + JSON.stringify(ranked));
    const byPath = (path) => result.sourceDocuments.find(({ url }) => url === 'https://' + path);
    assert.equal(byPath('customs.gov.vn/series').id, 'doc_13');
    assert.equal(result.searchObservations.filter(({ documentId }) => documentId === 'doc_13').length, 2);
    assert.equal(byPath('copy.example/replay').selection.reasons.includes('duplicate_search_text'), true);
    assert.equal(byPath('news.example/us').selection.reasons.includes('other_market'), true);
    assert.equal(byPath('listings.example/1').selection.reasons.includes('other_product'), true);
    assert.ok(byPath('customs.gov.vn/update').selection.score > byPath('retail.example/channels').selection.score);
    assert.ok(byPath('customs.gov.vn/update').selection.rank > byPath('retail.example/channels').selection.rank);
    assert.deepEqual(byPath('tie-early.example/report').selection.score, byPath('tie-late.example/report').selection.score);
    assert.ok(byPath('tie-early.example/report').selection.rank < byPath('tie-late.example/report').selection.rank);
  } finally {
    budget.dispose();
    await new Promise((resolve) => search.close(resolve));
  }
});

const catalogTitle = 'Chậu rửa chén inox âm bàn';
const englishCatalogTitle = 'Undermount stainless steel kitchen sink';
const targetProduct = '不锈钢厨房水槽';
const menu = '<nav>' + '<a href="/sale">Stainless steel kitchen sink</a>'.repeat(35) + '</nav>';
const noisyDeclarations = Array.from({ length: 10 }, (_, index) => '<p>Source: Archive copy ' + index + '</p>').join('');
const catalog = productCard(catalogTitle, '/products/inox') + productCard('Bathroom basin', '/products/basin')
  + productCard(englishCatalogTitle, '/products/undermount') + productCard(catalogTitle, '/products/duplicate');
const address = '<footer><p>Head office: Hanoi, Vietnam.</p></footer>';

function productCard(title, target) {
  return '<article class="product-card"><a href="' + target + '"><div><span></span><h3>' + title + '</h3></div></a></article>';
}

async function researchCatalog(rows, country = 'VN') {
  return withMarketDirectory(async (directory) => {
    const countryRegistry = await createCountryRegistry();
    const requested = [];
    const urls = new Map(rows.map(({ host, html, snippet }, index) => ['https://' + host + '/listing-' + index, { html, snippet }]));
    const repository = new JsonMarketReportRepository({ directory, evidenceOrigin: 'fixture' });
    const outcome = await researchMarket({ product: targetProduct, country, horizon: '当前公开资料', refresh: false }, {
      countryRegistry, evidenceOrigin: 'fixture', reportRepository: repository,
      budgetLimits: { maxSearchCalls: 1, maxModelRequests: 0 },
      searchProviders: [{ name: 'fixture', async search() {
        return [...urls].map(([url, { snippet }]) => ({ url, snippet, title: 'Fixture catalog' }));
      } }],
      pageFetcher: { async fetch(url) {
        requested.push(url);
        assert.ok(urls.has(url), 'Only search-result pages may be fetched');
        return { url: url + '/final', status: 200, html: urls.get(url).html, retrievedAt: date, contentType: 'text/html' };
      } }
    });
    assert.deepEqual(await repository.getReport(outcome.report.id), outcome.report);
    assert.deepEqual(requested.sort(), [...urls.keys()].sort());
    return outcome.report;
  });
}

function savedCatalog(report, document) {
  return (document.catalogEntries ?? []).map((entry) => {
    const evidence = report.evidenceRecords.find(({ id }) => id === entry.evidenceId);
    return { entry, evidence };
  });
}

test('structured catalog titles survive bounded selection and retain exact public-page evidence', async () => {
  const report = await researchCatalog([{ host: 'catalog.example',
    html: menu + '<main>' + noisyDeclarations + catalog +
      '<ul><li>Stainless steel kitchen sink double bowl</li></ul><h2>Stainless steel kitchen sink sample listing</h2></main>' + address }]);
  const [document] = report.sourceDocuments;
  const saved = savedCatalog(report, document);
  assert.deepEqual(saved.map(({ evidence }) => evidence.excerpt), [
    catalogTitle, englishCatalogTitle, 'Stainless steel kitchen sink double bowl'
  ]);
  assert.deepEqual(saved.map(({ entry }) => entry.productUrl), [
    'https://catalog.example/products/inox', 'https://catalog.example/products/undermount', null
  ]);
  assert.ok(saved.every(({ entry, evidence }) => entry.marketApplicability === 'unknown'
    && evidence.sourceUrl === document.finalUrl && evidence.retrievedAt === date
    && !document.evidenceIds.includes(evidence.id)));
  assert.deepEqual(saved.map(({ entry }) => entry.context), ['heading', 'heading', 'list_item']);
  assert.equal(document.url, 'https://catalog.example/listing-0');
  assert.equal(document.finalUrl, document.url + '/final');
  assert.equal(report.recipeVersion, 'market-report-v14');
  assert.equal(document.truncated, true);
  assert.equal(report.facts.length, 0);
  assert.equal(report.coverage.independentBodySources, 0);
  assert.equal(report.resultStatus, 'unavailable');
  assert.equal(report.modelMode, 'not_used');
});

test('catalog provenance and applicability are checked on historical reads', async () => {
  const report = await researchCatalog([{ host: 'catalog.example', html: '<main>' + catalog + '</main>' }]);
  for (const changes of [
    { marketApplicability: 'target' }, { productUrl: 'https://127.0.0.1/private' },
    { evidenceId: report.sourceDocuments[0].evidenceIds[0] ?? 'missing-evidence' }
  ]) {
    const tampered = structuredClone(report);
    Object.assign(tampered.sourceDocuments[0].catalogEntries[0], changes);
    assert.throws(() => validateMarketReport(tampered), /catalog/);
  }
});

test('unsafe links and unrelated, hidden, navigational or hypothetical product titles are excluded from market grounding', async () => {
  const unsafe = productCard(catalogTitle, 'http://127.0.0.1/dev') + productCard(englishCatalogTitle, 'https://name:key@example.com/private');
  const irrelevant = '<div role="navigation"><h2>Stainless steel kitchen sink from menu</h2></div>' +
    '<div hidden><div><h2>Stainless steel kitchen sink hidden</h2></div>' +
    '<p>In Vietnam, retailers sell stainless steel kitchen sinks through wholesale groups.</p></div>' +
    '<div aria-hidden="true"><h2>Stainless steel kitchen sink invisible</h2></div>' +
    '<script type="application/json">"<h3>Stainless steel kitchen sink from script</h3>"</script>' +
    '<h2>Example: stainless steel kitchen sink</h2><h2>We do not offer stainless steel kitchen sink products</h2>' +
    '<h2>Stainless steel kitchen sink catalogue for sale only in Saudi Arabia</h2>' +
    '<h2>Only shower accessories are sold.</h2>';
  const report = await researchCatalog([{ host: 'catalog.example', html: menu + '<main>' + irrelevant + unsafe + '</main>' + address }]);
  const items = savedCatalog(report, report.sourceDocuments[0]);
  assert.deepEqual(items.map(({ evidence }) => evidence.excerpt), [catalogTitle, englishCatalogTitle]);
  assert.deepEqual(items.map(({ entry }) => entry.productUrl), [null, null]);
  assert.equal(report.facts.length, 0);
  assert.equal(report.coverage.independentBodySources, 0);

  const unrelated = await researchCatalog([{ host: 'catalog.example', html: menu + '<main><h1>Bathtub filters</h1>' +
    '<p>We supply filters internationally.</p></main>' + address }]);
  assert.deepEqual(savedCatalog(unrelated, unrelated.sourceDocuments[0]), []);
  assert.equal(unrelated.resultStatus, 'unavailable');
});

test('export-only and wrong-country text cannot turn company catalog and geography into domestic supply', async () => {
  const vn = await researchCatalog([{ host: 'exporter.example', html: '<main>' + productCard(englishCatalogTitle, '/item') +
    '<p>Our Vietnam company exports stainless steel kitchen sinks only to Saudi Arabia.</p></main>' + address }]);
  assert.equal(savedCatalog(vn, vn.sourceDocuments[0]).length, 1);
  assert.equal(vn.facts.length, 0);
  assert.equal(vn.resultStatus, 'unavailable');

  const sa = await researchCatalog([{ host: 'sa-catalog.example', html: '<main>' + productCard(englishCatalogTitle, '/item') +
    '<p>Our Saudi Arabia branch sells stainless steel kitchen sinks only in United States.</p></main>' +
    '<footer>Riyadh, Saudi Arabia</footer>' }], 'SA');
  assert.equal(savedCatalog(sa, sa.sourceDocuments[0]).length, 1);
  assert.equal(sa.facts.length, 0);
  assert.equal(sa.coverage.independentBodySources, 0);
});

test('explicit supply remains a fact while same-owner product pages and reposts do not increase coverage', async () => {
  const item = productCard(englishCatalogTitle, '/item');
  const original = '<p>Publisher: Fixture Manufacturer</p><p>Vietnam retailers sell stainless steel kitchen sinks in appliance stores.</p>';
  const other = '<p>Publisher: Fixture Manufacturer</p><p>Vietnam dealers supply stainless steel kitchen sinks through local showrooms.</p>';
  const attribution = '<p>Original source: <a href="https://original.example/catalog">Fixture Manufacturer</a></p>';
  const report = await researchCatalog([
    { host: 'original.example', html: '<main>' + original + item + '</main>' },
    { host: 'brand-mirror.example', html: '<main>' + other + item + '</main>' },
    { host: 'repost-a.example', html: '<main>' + attribution + original + item + '</main>' },
    { host: 'repost-b.example', html: '<main>' + attribution + other + item + '</main>' }
  ]);
  assert.ok(report.sourceDocuments.every((document) => savedCatalog(report, document).length === 1));
  assert.ok(report.facts.some((fact) => fact.status === 'supported' && fact.applicability.country === 'target'));
  assert.equal(report.coverage.independentBodySources, 1);
  assert.equal(report.resultStatus, 'partial');
  assert.ok(report.sourceDocuments.slice(2).every(({ originalSourceUrl }) => originalSourceUrl === 'https://original.example/catalog'));
});

test('catalog extraction is bounded despite many related products', async () => {
  const products = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot'].map((label) =>
    productCard(label + ' stainless steel kitchen sink', '/' + label)).join('');
  const overlyLong = '<main><div>' + 'Useful information '.repeat(1800) + '</div>' + products + '</main>';
  const report = await researchCatalog([{ host: 'catalog.example', html: overlyLong }]);
  const saved = savedCatalog(report, report.sourceDocuments[0]);
  assert.deepEqual(saved.map(({ evidence }) => evidence.excerpt), [
    'Alpha stainless steel kitchen sink', 'Bravo stainless steel kitchen sink',
    'Charlie stainless steel kitchen sink', 'Delta stainless steel kitchen sink'
  ]);
  assert.equal(report.coverage.independentBodySources, 0);
  assert.equal(report.resultStatus, 'unavailable');
});


test('punctuated product labels, navigation and adjacent attribution cannot qualify as supply', async () => {
  const report = await researchCatalog([
    { host: 'catalog-a.example', snippet: 'Stainless steel kitchen sink Vietnam edition.',
      html: '<p>Publisher: Fixture Catalogue A</p>' +
      '<h2>Stainless steel kitchen sink Vietnam edition.</h2>' +
      '<h2>Stainless steel kitchen sink. Vietnam stainless steel kitchen sink showroom models.</h2>' },
    { host: 'catalog-b.example', html: '<p>Publisher: Fixture Catalogue B</p>' +
      '<ul><li>Stainless steel kitchen sink Vietnam collection.</li></ul>' +
      '<div class="menu"><h2>Stainless steel kitchen sink Vietnam menu product.</h2></div>' +
      '<p>Original source:</p><h2><a href="https://reference.example/doc">Stainless steel kitchen sink source index</a></h2>' +
      '<p>Hypothetical example.</p><h2>Stainless steel kitchen sink custom demonstration</h2>' },
    { host: 'catalog-c.example', html: '<p>Publisher: Fixture Catalogue C</p>' +
      '<div role="heading"><div>Stainless steel kitchen sink. Vietnam stainless steel kitchen sink fixture designs.</div></div>' },
    { host: 'catalog-d.example', html: '<p>Publisher: Fixture Catalogue D</p>' +
      '<div role="listitem">Stainless steel kitchen sink. Vietnam stainless steel kitchen sink display models.</div>' }
  ]);
  assert.deepEqual(report.facts, []);
  assert.equal(report.modelMode, 'not_used');
  assert.equal(report.coverage.independentBodySources, 0);
  assert.equal(report.resultStatus, 'unavailable');
  const titles = report.sourceDocuments.flatMap((doc) => savedCatalog(report, doc).map(({ evidence }) => evidence.excerpt));
  assert.deepEqual(titles, [
    'Stainless steel kitchen sink Vietnam edition.',
    'Stainless steel kitchen sink. Vietnam stainless steel kitchen sink showroom models.',
    'Stainless steel kitchen sink Vietnam collection.',
    'Stainless steel kitchen sink. Vietnam stainless steel kitchen sink fixture designs.',
    'Stainless steel kitchen sink. Vietnam stainless steel kitchen sink display models.'
  ]);
});
