import assert from 'node:assert/strict';
import test from 'node:test';
import { createCountryRegistry } from '../../src/lead-discovery/country-registry.js';
import { readCatalogEntries } from '../../src/market-research/catalog-page.js';
import { JsonMarketReportRepository } from '../../src/market-research/json-report-repository.js';
import { idReferenceMarketRecipeVersion, sourceScopedMarketRecipeVersion } from '../../src/market-research/recipe.js';
import { validateMarketReport } from '../../src/market-research/report-model.js';
import { researchMarket } from '../../src/market-research/service.js';
import { rankMarketDocuments } from '../../src/market-research/source-priority.js';
import { date, numericSentence, withMarketDirectory } from './fixtures.mjs';

const product = '不锈钢厨房水槽';
const sa = { country: 'SA', name: 'Saudi Arabia', searchDomainSuffix: '.sa' };
const saInput = { product, country: { code: 'SA', name: sa.name } };
const vnInput = { product, country: { code: 'VN', name: 'Vietnam' } };

function candidate(url, title, snippet = '', stage = 'industry') {
  return { url, hits: [{ title, snippet }], sources: [{ stage }] };
}

function selectionByUrl(candidates, recipeVersion) {
  return new Map(rankMarketDocuments(candidates, saInput, sa, [sa], recipeVersion)
    .map(({ index, selection }) => [candidates[index].url, selection]));
}

test('an official food waste hit loses its original-source boost and drops below the bounded shortlist', () => {
  // This title and snippet are the R3.2 SA doc_8 search observation. Other candidates are synthetic.
  const foodPage = candidate('https://flwp.gfsa.gov.sa/', 'لتدوم',
    "'لتدوم' هو أحد برامج الهيئة العامة للأمن الغذائي، يهدف إلى توحيد جهود تقليل الفقد والهدر الغذائي في المملكة من خلال تمكين الأفراد و القطاعات المختلفة من تسجيل ...");
  const generic = candidate('https://guide.example/', 'Saudi Arabia building materials guide');
  const subjects = Array.from({ length: 11 }, (_, index) =>
    candidate('https://business-' + index + '.example/', 'Stainless steel kitchen sinks in Saudi Arabia'));
  const rows = [foodPage, generic, ...subjects];
  const prior = selectionByUrl(rows, idReferenceMarketRecipeVersion);
  const updated = selectionByUrl(rows, sourceScopedMarketRecipeVersion);
  assert.deepEqual(prior.get(foodPage.url), {
    rank: 12, score: 7, reasons: ['target_domain', 'possible_original'], selected: true
  });
  assert.deepEqual(updated.get(foodPage.url), {
    rank: 13, score: 2, reasons: ['target_domain'], selected: false
  });
  assert.equal(updated.get(generic.url).rank, 12);
});

test('the ranking retains original-source signals for product and commodity statistics, with ambiguous leads still eligible', () => {
  const rows = [
    candidate('https://products.gov.sa/sinks', 'Saudi Arabia stainless steel kitchen sink official statistics', '', 'statistics'),
    candidate('https://trade.gov.sa/commodity', 'Saudi Arabia trade statistics: imports by commodity', '', 'statistics'),
    candidate('https://trade.gov.sa/sinks', 'Saudi Arabia kitchen sinks import statistics', '', 'statistics'),
    candidate('https://trade.gov.sa/index', 'Saudi Arabia statistical yearbook', '', 'statistics'),
    candidate('https://trade.gov.sa/furniture', 'Saudi Arabia office furniture official statistics', '', 'statistics')
  ];
  const result = selectionByUrl(rows, sourceScopedMarketRecipeVersion);
  for (const { url } of rows.slice(0, 3)) assert.ok(result.get(url).reasons.includes('possible_original'), url);
  const uncertain = result.get(rows[3].url);
  assert.equal(uncertain.selected, true);
  assert.ok(uncertain.reasons.includes('intent_match'));
  assert.equal(uncertain.reasons.includes('possible_original'), false);
  assert.equal(result.get(rows[4].url).reasons.includes('possible_original'), false);
});

test('the market-report headings recorded in R3.2 VN doc_13 never become v13 catalog entries', () => {
  const savedTitles = [
    'Global Stainless Steel Kitchen Sink Market Size, Growth Analysis & Forecast 2026-2034',
    'Stainless Steel Kitchen Sink Market Snapshot',
    'Stainless Steel Kitchen Sink Market Overview',
    'AI Integration in the Stainless Steel Kitchen Sink Market'
  ];
  // The archive preserves headings, not full HTML. This is a minimal synthetic DOM with the exact saved text.
  const html = '<main>' + savedTitles.map((title) => '<h2>' + title.replaceAll('&', '&amp;') + '</h2>').join('') + '</main>';
  const url = 'https://www.verifiedmarketreports.com/product/stainless-steel-kitchen-sink-market/';
  assert.deepEqual(readCatalogEntries(html, url, vnInput, idReferenceMarketRecipeVersion).map(({ title }) => title), savedTitles);
  assert.deepEqual(readCatalogEntries(html, url, vnInput, sourceScopedMarketRecipeVersion), []);
});

test('catalog extraction keeps real product title shapes alongside research labels', () => {
  const html = '<main><ul><li><a href="/research">Stainless steel kitchen sink industry forecast</a></li></ul>' +
    '<div><a href="/research/zh">全球不锈钢厨房水槽市场分析</a></div>' +
    '<h2>Global Series Stainless Steel Kitchen Sink Model G1</h2>' +
    '<ul><li><a href="/products/model-a42">Chậu rửa chén inox âm bàn A42</a></li></ul>' +
    '<div><a href="/products/compact">Compact stainless steel kitchen sink</a></div>' +
    '<h2>Stainless steel kitchen sink model A42 for the Vietnam market</h2></main>';
  assert.deepEqual(readCatalogEntries(html, 'https://catalog.example/', vnInput, sourceScopedMarketRecipeVersion), [
    { title: 'Global Series Stainless Steel Kitchen Sink Model G1', productUrl: null, context: 'heading' },
    { title: 'Chậu rửa chén inox âm bàn A42', productUrl: 'https://catalog.example/products/model-a42', context: 'list_item' },
    { title: 'Compact stainless steel kitchen sink', productUrl: 'https://catalog.example/products/compact', context: 'product_link' },
    { title: 'Stainless steel kitchen sink model A42 for the Vietnam market', productUrl: null, context: 'heading' }
  ]);
});

test('persisted v13 catalog evidence excludes research headings and retains grounded product statistics', async () => {
  await withMarketDirectory(async (directory) => {
    const countryRegistry = await createCountryRegistry();
    const reportRepository = new JsonMarketReportRepository({ directory, evidenceOrigin: 'fixture' });
    const url = 'https://trade.example/statistics';
    const researchHeading = 'Stainless steel kitchen sink market overview';
    const productTitle = 'Stainless steel kitchen sink model A42';
    const html = '<main><h2>' + researchHeading + '</h2><p>Publisher: Fixture Statistics Office</p><p>' +
      numericSentence + '</p><h3>' + productTitle + '</h3></main>';
    const { report } = await researchMarket({ product, country: 'VN', horizon: 'Current public data' }, {
      countryRegistry, reportRepository, evidenceOrigin: 'fixture', budgetLimits: { maxSearchCalls: 1, maxModelRequests: 0 },
      searchProviders: [{ name: 'fixture', async search() { return [{ url, title: 'Vietnam import statistics' }]; } }],
      pageFetcher: { async fetch(requested) {
        assert.equal(requested, url);
        return { url, status: 200, html, retrievedAt: date, contentType: 'text/html' };
      } }
    });
    const [{ catalogEntries }] = report.sourceDocuments;
    assert.equal(catalogEntries.length, 1);
    const evidence = report.evidenceRecords.find(({ id }) => id === catalogEntries[0].evidenceId);
    assert.equal(evidence.excerpt, productTitle);
    assert.ok(report.facts.some(({ status, citations }) => status === 'supported' && citations[0].quote === numericSentence));
    assert.deepEqual(await reportRepository.getReport(report.id), report);
    evidence.excerpt = researchHeading;
    assert.throws(() => validateMarketReport(report), /catalog evidence/);
  });
});
