import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { registerFixtureReviewer, withFixtureServer } from '../runtime/fixture-server.mjs';

const api = '/api/market-research';
const reportApi = /^\/api\/market-research(?:\/[^/]+)?$/;
const key = 'recon-ai:last-market-report:v1';
const modulePath = process.env.RECON_PLAYWRIGHT_MODULE;
const { chromium } = await import(modulePath ? pathToFileURL(path.resolve(modulePath)).href : 'playwright');
const browser = await chromium.launch({
  headless: true,
  ...(process.env.RECON_CHROMIUM_PATH ? { executablePath: process.env.RECON_CHROMIUM_PATH } : {})
});
console.log('Browser version:', browser.version());

const product = 'stainless steel kitchen sinks';
const catalogTitle = 'Chậu rửa bát inox lắp âm';
const localizedPath = '/pages/vn/localized';
const localizedUrl = 'https://market-channels.invalid' + localizedPath;
const localizedObservation = 'Tại Việt Nam, các nhà phân phối cung cấp chậu rửa chén inox qua các đại lý địa phương.';
const declaredOriginalUrl = 'https://market-bulletin.invalid/original-report';
const thirdPartyObservation = 'Hinox supplies stainless steel kitchen sinks in Vietnam.';
const originalSurvey = '<p>We collected the following observations in our original survey.</p>';
const missing = 'bdf12132-92cc-4aa0-ab90-123456789012';
const vn = { product, country: 'VN', horizon: 'Future 90 days' };
const sa = { product, country: 'SA' };
const saved = (reportId) => ({ schemaVersion: 1, reportId });
const body = (fields) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(fields) });
const file = (directory, report) => path.join(directory, 'market', 'fixture', report.inputHash, report.id + '.json');
const market = (page) => page.locator('#view-research');
const field = (page, name) => market(page).locator('[name="' + name + '"]');
const action = (page, name) => market(page).locator('[data-market-action="' + name + '"]');
const reportBody = (page) => market(page).locator('[data-market-report-id]');
const status = (page) => market(page).locator('#market-status');
const readUrl = (report) => api + '/' + report.id;
const traceCounts = (trace) => Object.fromEntries(['search', 'page', 'model'].map((kind) => [kind, trace.filter((value) => value === kind).length]));

async function withUpstream(check) {
  const state = { trace: [], mode: 'normal', searchNumber: 0 };
  const upstream = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const send = (status, value, contentType = 'application/json') => {
      res.writeHead(status, { 'Content-Type': contentType, Connection: 'close' });
      res.end(typeof value === 'string' ? value : JSON.stringify(value));
    };
    if (url.pathname === '/search') {
      state.trace.push('search');
      state.searchNumber += 1;
      if (state.mode === 'empty') return send(200, { search_metadata: { status: 'Success' }, organic_results: [] });
      if (state.mode === 'gap' && state.searchNumber === 3) return send(503, {});
      if (state.mode === 'localized') return send(200, {
        search_metadata: { status: 'Success' }, organic_results: [{ link: localizedUrl, title: 'Fixture localized source' }]
      });
      const country = url.searchParams.get('gl');
      const hits = [
        { link: 'https://market-statistics.invalid/pages/' + country + '/stats/' + 'long'.repeat(70),
          title: 'Fixture statistics <img src=x>', snippet: country === 'vn' && state.mode !== 'catalog' ? 'Vietnam retailers sell stainless steel kitchen sinks.' : '' },
        { link: 'https://market-channels.invalid/pages/' + country + '/channels', title: 'Fixture channel association' }
      ];
      return send(200, { search_metadata: { status: 'Success' }, organic_results: ['single', 'catalog'].includes(state.mode) ? hits.slice(0, 1) : hits });
    }
    if (url.pathname.startsWith('/pages/')) {
      state.trace.push('page');
      if (url.pathname === localizedPath) return send(200,
        '<head><link rel="canonical" href="' + localizedUrl + '"><meta property="og:site_name" content="Fixture Localized Source"></head>'
        + '<header><a href="/"><img alt="Fixture Localized Source logo"></a></header>'
        + '<main><p>Publisher: Fixture Localized Source</p>' + originalSurvey + '<p>' + localizedObservation + '</p>'
        + '<table><tr><td>Fixture technical specifications</td></tr></table>'
        + '<p>Those tables are reproduced on this page as Fixture Localized Source supplied them.</p>'
        + '<article><a href="/never-fetch-product"><h2>' + catalogTitle + '</h2></a></article></main>', 'text/html');
      if (state.mode === 'catalog') return send(200, '<nav>Fixture navigation</nav><main><article>' +
        '<a href="/never-fetch-product"><div><h2>' + catalogTitle + '</h2></div></a></article></main>', 'text/html');
      const stats = url.pathname.includes('/stats/');
      const vietnam = url.pathname.includes('/vn/');
      const place = vietnam ? 'Vietnam' : 'Saudi Arabia';
      const currency = vietnam ? 'USD' : 'SAR';
      const period = vietnam ? '2024' : '2023';
      const reading = 'In ' + period + ', ' + place + ' imports of ' + product + ' totaled ' + currency + ' ' + (stats ? '2.4' : '3.4') + ' million.';
      const evidence = stats ? reading
        : 'Fixture Channel Association sells stainless steel kitchen sinks in ' + place + ' through specialist showrooms with display counters, installation consultations, '
          + 'product demonstrations, information on compatible worktops, and appointments for buyers to inspect the finishes in person.';
      const origin = stats
        ? (state.mode === 'mixed_attribution' ? '<p>Original source: <a href="' + declaredOriginalUrl + '">Market Bulletin</a></p>' : originalSurvey)
        : '';
      const extra = state.mode === 'scope'
        ? (stats ? '<section><h2>Sample only.</h2><p>In 2022, Vietnam imports of stainless steel kitchen sinks totaled USD 0 million.</p></section>'
          + '<section><h2>Forecast only.</h2><p>In 2026, Vietnam imports of stainless steel kitchen sinks are forecast at USD 1.8 million.</p></section>'
          : originalSurvey + '<p>' + reading + '</p>')
        : state.mode === 'mixed_attribution' && !stats ? '<p>' + thirdPartyObservation + '</p>' : '';
      return send(200, '<p>Publisher: ' + (stats ? 'Fixture Statistics Bureau' : 'Fixture Channel Association')
        + '</p>' + origin + '<p>' + evidence + '</p>' + extra, 'text/html');
    }
    if (url.pathname.startsWith('/v1/')) state.trace.push('model');
    return send(500, {});
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  try {
    return await withFixtureServer({ market: { upstream: 'http://127.0.0.1:' + upstream.address().port,
      maxModelRequests: 0, rateLimit: 60 } }, (server) => check(server, state));
  } finally {
    const closed = once(upstream, 'close');
    upstream.close();
    await closed;
  }
}

async function withPage(baseUrl, width, check) {
  const context = await browser.newContext({ viewport: { width, height: 900 } });
  try {
    await context.route('**/*', (route) => new URL(route.request().url()).origin === baseUrl ? route.continue() : route.abort());
    const page = await context.newPage();
    page.setDefaultTimeout(5500);
    const requests = [];
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('request', (entry) => {
      const url = new URL(entry.url()).pathname;
      if (reportApi.test(url) || url === '/api/research' || entry.method() === 'PATCH') {
        requests.push({ url, method: entry.method(), body: entry.postDataJSON() });
      }
    });
    await check(page, requests);
    assert.deepEqual(errors, []);
    assert.ok(!requests.some(({ url }) => url === '/api/research'));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  } finally {
    await context.close();
  }
}

const openMarket = (page) => page.locator('[data-view="research"]').click();
const readPointer = (page) => page.evaluate((storageKey) => JSON.parse(sessionStorage.getItem(storageKey)), key);
const setPointer = (page, reportId) => page.evaluate(([storageKey, value]) => sessionStorage.setItem(storageKey, JSON.stringify(value)), [key, saved(reportId)]);
const waitReport = (page, report) => market(page).locator('[data-market-report-id="' + report.id + '"]').waitFor();
const waitStatus = (page, pattern) => status(page).filter({ hasText: pattern }).waitFor();
const matchesRequest = (method, route) => (request) => new URL(request.url()).pathname === route && request.method() === method;
const waitRequest = (page, method, route, operate) => Promise.all([
  page.waitForRequest(matchesRequest(method, route)), operate()
]);
const waitResponse = (page, method, route, operate) => {
  const matches = matchesRequest(method, route);
  return Promise.all([page.waitForResponse((response) => matches(response.request())), operate()]).then(([response]) => response);
};

async function fill(page, { product, country, horizon = '' }) {
  await field(page, 'product').fill(product);
  await field(page, 'country').fill(country);
  await field(page, 'horizon').fill(horizon);
}

async function submit(page, fields) {
  await fill(page, fields);
  const response = await waitResponse(page, 'POST', api, () => field(page, 'horizon').press('Enter'));
  const receipt = await response.json();
  assert.equal(response.status(), 200, JSON.stringify(receipt));
  await waitReport(page, receipt.report);
  return receipt;
}

async function assertCitations(page, report) {
  for (const fact of report.facts) {
    const card = reportBody(page).locator('[data-market-fact-id="' + fact.id + '"]');
    assert.equal(await card.locator('blockquote').count(), fact.citations.length);
    if (fact.citations.length) {
      const disclosure = card.locator('details');
      assert.equal(await disclosure.evaluate((element) => element.open), false);
      await disclosure.locator('summary').click();
    }
    for (const [index, { evidenceId, quote }] of fact.citations.entries()) {
      const evidence = report.evidenceRecords.find(({ id }) => id === evidenceId);
      assert.equal(await card.locator('blockquote').nth(index).textContent(), quote);
      const reference = card.locator('[data-market-citation="' + evidenceId + '"]');
      const link = reference.getByRole('link', { name: evidence.sourceUrl, exact: true });
      assert.equal(await link.getAttribute('href'), evidence.sourceUrl);
      assert.match(await link.getAttribute('rel'), /noopener noreferrer/);
      assert.ok((await reference.textContent()).includes(evidence.retrievedAt));
    }
  }
}

async function officialMarketApiAndCitations(server, state, width) {
  await withPage(server.baseUrl, width, async (page, requests) => {
    await page.goto(server.baseUrl);
    await openMarket(page);
    await market(page).locator('[data-market-example]').first().click();
    assert.equal(await field(page, 'country').inputValue(), 'VN');
    assert.equal(await field(page, 'product').evaluate((element) => element === document.activeElement), true);
    await market(page).locator('[data-market-example]').first().press('Enter');
    assert.equal(await field(page, 'product').evaluate((element) => element.matches(':focus-visible') && getComputedStyle(element).outlineStyle === 'solid'), true);
    await page.locator('[data-view="overview"]').click();
    await openMarket(page);
    assert.deepEqual(requests, []);

    const traceStart = state.trace.length;
    const first = await submit(page, vn);
    assert.deepEqual(requests[0], { url: api, method: 'POST', body: vn });
    assert.equal(first.report.resultStatus, 'complete');
    assert.equal(first.report.coverage.independentBodySources, 2);
    assert.deepEqual(traceCounts(state.trace.slice(traceStart)), { search: 6, page: 2, model: 0 });
    assert.match(await reportBody(page).innerText(), /VN.*Vietnam|Vietnam.*VN/s);
    assert.match(await reportBody(page).innerText(), /Future 90 days/);
    assert.match(await reportBody(page).innerText(), /2024/);
    assert.match(await reportBody(page).innerText(), /1000000/);
    assert.match(await reportBody(page).innerText(), /固定样本/);
    assert.equal(await reportBody(page).locator('img').count(), 0);
    await assertCitations(page, first.report);
    assert.match(await reportBody(page).innerText(), /Fixture Statistics Bureau/);
    assert.ok(first.report.facts.some(({ citations }) => citations.some(({ quote }) => quote.length > 160)));
    const citation = reportBody(page).locator('[data-market-citation]').first();
    const jump = citation.locator('a[href^="#"]');
    await jump.focus();
    await jump.press('Enter');
    assert.equal(await reportBody(page).locator('[data-market-evidence-id]:focus').count(), 1);
    assert.equal(await reportBody(page).evaluate((element) => element.scrollWidth <= element.clientWidth), true);

    state.mode = 'single';
    const second = await submit(page, sa);
    assert.deepEqual(requests.at(-1).body, sa);
    assert.notEqual(second.report.id, first.report.id);
    assert.equal(second.report.resultStatus, 'partial');
    assert.match(await reportBody(page).innerText(), /Saudi Arabia/);
    assert.match(await reportBody(page).innerText(), /SAR/);
    assert.match(await reportBody(page).innerText(), /2023/);
    const reportText = (await reportBody(page).locator('.market-report-header, .market-section').allInnerTexts()).join(' ');
    assert.doesNotMatch(reportText, /Future 90 days|USD/);
    await assertCitations(page, second.report);
    if (width === 1440) {
      state.mode = 'gap';
      state.searchNumber = 0;
      const gap = await submit(page, { ...vn, horizon: 'Coverage gap' });
      assert.equal(gap.report.resultStatus, 'partial');
      assert.equal(gap.report.coverage.independentBodySources, 2);
      assert.match(await reportBody(page).innerText(), /搜索未完整执行/);

      state.mode = 'scope';
      const scoped = await submit(page, { ...vn, horizon: 'Numeric scope' });
      assert.ok(scoped.report.facts.some(({ status }) => status === 'conflicting'));
      assert.ok(scoped.report.facts.some(({ numeric }) => numeric?.valueKind === 'forecast'));
      assert.ok(scoped.report.facts.some(({ numeric, citations }) => numeric?.coverage === 'sample' && citations.length > 1));
      assert.match(await reportBody(page).innerText(), /预测/);
      assert.match(await reportBody(page).innerText(), /样本/);
      assert.match(await reportBody(page).innerText(), /来源读数冲突/);
      await assertCitations(page, scoped.report);
    }

    const beforeUnknown = state.trace.length;
    const unknown = await submit(page, { product: 'UnbrokenProduct'.repeat(10), country: '火星市场' });
    assert.equal(unknown.report.resultStatus, 'unavailable');
    assert.equal(requests.at(-1).body.country, '火星市场');
    assert.equal(state.trace.length, beforeUnknown);
    assert.match(await reportBody(page).innerText(), /火星市场/);
    assert.match(await reportBody(page).innerText(), /目标国家暂未配置.*MARKET_UNSUPPORTED/s);
  });
  console.log('official_market_api_and_citations', width + 'px');
}

async function cacheRefreshHistoryAndRestore(server, state, width) {
  return withPage(server.baseUrl, width, async (page, requests) => {
    const input = { ...vn, horizon: 'Workflow ' + width };
    state.mode = 'normal';
    await page.goto(server.baseUrl);
    await openMarket(page);
    const { report: first } = await submit(page, input);
    const original = await fs.readFile(file(server.directory, first));
    assert.deepEqual(JSON.parse(original), first);
    assert.deepEqual((await server.get(readUrl(first))).report, first);

    const beforeCache = state.trace.length;
    const cache = await submit(page, input);
    assert.deepEqual(cache.report, first);
    assert.deepEqual(cache.requestUsage, { search: 0, page: 0, modelRequests: 0, activeDurationMs: 0 });
    assert.equal(state.trace.length, beforeCache);
    await waitStatus(page, /读取已保存简报/);
    assert.match(await reportBody(page).innerText(), /报告生成用量/);
    const exactTime = first.generatedAt;

    const refresh = () => action(page, 'refresh').press('Enter');
    await page.route('**' + api, (route) => route.abort('failed'), { times: 1 });
    await refresh();
    await waitStatus(page, /网络连接失败/);
    assert.match(await status(page).innerText(), /用量未确认/);
    await waitReport(page, first);
    assert.deepEqual(await readPointer(page), saved(first.id));
    const beforeFailures = state.trace.length;
    const hostileError = '<img src=x onerror=alert(1)>';
    await page.route('**' + api, (route) => route.fulfill({
      status: 429, headers: { 'Retry-After': '27' }, json: { ok: false, error: hostileError }
    }), { times: 1 });
    await refresh();
    await waitStatus(page, /27 秒/);
    assert.ok((await status(page).textContent()).includes(hostileError));
    assert.equal(await status(page).locator('img').count(), 0);
    await fill(page, { product: '', country: '' });
    await market(page).getByText(/表单已修改/).waitFor();
    assert.equal(state.trace.length, beforeFailures);
    await waitReport(page, first);

    await field(page, 'country').fill('未提交草稿');
    await market(page).getByText(/表单已修改/).waitFor();
    state.mode = 'empty';
    const response = await waitResponse(page, 'POST', api, refresh);
    const { report: current, requestUsage } = await response.json();
    assert.deepEqual(requests.at(-1).body, { ...input, refresh: true });
    assert.equal(requestUsage.search, 6);
    assert.equal(requestUsage.page, 0);
    assert.equal(current.resultStatus, 'unavailable');
    assert.equal(current.previousReportId, first.id);
    await waitReport(page, current);
    assert.deepEqual(await readPointer(page), saved(current.id));
    state.mode = 'normal';

    const readOnlyTrace = state.trace.length;
    await page.route('**' + readUrl(first), (route) => route.fulfill({ status: 404, json: { ok: false } }), { times: 1 });
    const missingResponse = await waitResponse(page, 'GET', readUrl(first), () => action(page, 'readPrevious').click());
    assert.equal(missingResponse.status(), 404);
    await waitStatus(page, /找不到指定报告/);
    await waitReport(page, current);
    await waitResponse(page, 'GET', readUrl(first), () => action(page, 'retryRead').click());
    await waitReport(page, first);
    await reportBody(page).getByText('报告标识', { exact: true }).click();
    assert.match(await reportBody(page).innerText(), new RegExp(exactTime.replace('.', '\\.')));
    assert.equal(await field(page, 'country').inputValue(), '未提交草稿');
    assert.deepEqual(await readPointer(page), saved(current.id));
    await waitStatus(page, /本次未采集/);
    assert.doesNotMatch(await status(page).innerText(), /本次请求用量/);
    await waitResponse(page, 'GET', readUrl(current), () => action(page, 'returnToCurrent').click());
    await waitReport(page, current);

    await action(page, 'readPrevious').click();
    await waitReport(page, first);
    const beforeReload = requests.length;
    if (width === 1440) await server.restart();
    await page.reload();
    await openMarket(page);
    await waitReport(page, current);
    assert.equal(await field(page, 'country').inputValue(), '');
    await page.locator('[data-view="overview"]').click();
    await openMarket(page);
    assert.deepEqual(requests.slice(beforeReload), [{ url: readUrl(current), method: 'GET', body: null }]);
    assert.deepEqual((await server.get(readUrl(current))).report, current);
    assert.deepEqual((await server.get(readUrl(first))).report, first);
    assert.deepEqual(await fs.readFile(file(server.directory, first)), original);
    assert.equal(state.trace.length, readOnlyTrace);
  }).then(() => console.log('cache_refresh_history_and_restore', width + 'px'));
}

function latch() {
  let release;
  const promise = new Promise((resolve) => { release = resolve; });
  return { promise, release };
}

async function latestQueryAndLateRestore(server, state) {
  await withPage(server.baseUrl, 1440, async (page, requests) => {
    const finishRestore = latch();
    const holdPost = latch();
    const old = { ...vn, horizon: 'Old request' };
    const newer = { ...sa, horizon: 'Latest request' };
    await page.route('**' + api + '/' + missing, async (route) => {
      await finishRestore.promise;
      await route.fulfill({ status: 404, json: { ok: false } });
    }, { times: 1 });
    await page.route('**' + api, async (route) => {
      if (route.request().postDataJSON().horizon !== old.horizon) return route.continue();
      const actual = await route.fetch();
      await holdPost.promise;
      await route.fulfill({ response: actual });
    });
    await page.goto(server.baseUrl);
    await setPointer(page, missing);
    await waitRequest(page, 'GET', api + '/' + missing, () => openMarket(page));
    await fill(page, old);
    await waitRequest(page, 'POST', api, () => field(page, 'horizon').press('Enter'));
    await field(page, 'horizon').press('Enter');
    assert.equal(requests.filter(({ method }) => method === 'POST').length, 1);

    const { report: current } = await submit(page, newer);
    const releaseResponse = (method, url, release) => waitResponse(page, method, url, release).then((response) => response.finished());
    await releaseResponse('POST', api, holdPost.release);
    await releaseResponse('GET', api + '/' + missing, finishRestore.release);
    await waitReport(page, current);
    assert.deepEqual(await readPointer(page), saved(current.id));
    assert.equal(await field(page, 'horizon').inputValue(), newer.horizon);
    assert.equal(await market(page).locator('#market-report-body[aria-busy="true"]').count(), 0);
    assert.equal(requests.filter(({ method }) => method === 'POST').length, 2);

    await setPointer(page, missing);
    await page.reload();
    await openMarket(page);
    await waitStatus(page, /找不到指定报告/);
    assert.equal(await readPointer(page), null);
    assert.equal(requests.at(-1).method, 'GET');

    const baseline = await fs.readFile(new URL('../market-research/fixtures/market-report-v2.json', import.meta.url));
    const legacy = JSON.parse(baseline);
    const legacyFile = file(server.directory, legacy);
    await fs.mkdir(path.dirname(legacyFile), { recursive: true });
    await fs.writeFile(legacyFile, baseline);
    await setPointer(page, legacy.id);
    await page.reload();
    await openMarket(page);
    await waitReport(page, legacy);
    assert.deepEqual((await server.get(readUrl(legacy))).report, legacy);
    await reportBody(page).getByText('报告标识', { exact: true }).click();
    assert.match(await reportBody(page).innerText(), /market-report-v2/);
    const legacyRefresh = await waitResponse(page, 'POST', api, () => action(page, 'refresh').click());
    const { report: newRecipe } = await legacyRefresh.json();
    assert.notEqual(newRecipe.recipeVersion, legacy.recipeVersion);
    assert.notEqual(newRecipe.inputHash, legacy.inputHash);
    assert.equal(newRecipe.version, 1);
    assert.equal(newRecipe.previousReportId, null);
    await waitReport(page, newRecipe);
    assert.deepEqual(await fs.readFile(legacyFile), baseline);
    assert.ok(state.trace.length > 0);
  });
  console.log('latest_query_and_late_restore 1440px');
}

async function catalogEvidenceReadback(server, state, width) {
  state.mode = 'catalog';
  const { report } = await server.get(api, body(vn));
  const [document] = report.sourceDocuments;
  const [catalog] = document.catalogEntries;
  assert.equal(report.recipeVersion, 'market-report-v14');
  assert.equal(report.resultStatus, 'unavailable');
  assert.equal(report.coverage.independentBodySources, 0);
  assert.equal(new URL(catalog.productUrl).pathname, '/never-fetch-product');
  assert.deepEqual(traceCounts(state.trace), { search: 6, page: 1, model: 0 });
  await withPage(server.baseUrl, width, async (page, requests) => {
    await page.goto(server.baseUrl);
    await setPointer(page, report.id);
    await openMarket(page);
    await waitReport(page, report);
    const article = reportBody(page);
    assert.equal(await article.locator('[data-market-fact-id]').count(), 0);
    await article.getByText('证据原文', { exact: true }).click();
    const item = article.locator('[data-market-evidence-id="' + catalog.evidenceId + '"]');
    await item.waitFor({ state: 'visible' });
    assert.equal(await item.locator('blockquote').innerText(), catalogTitle);
    assert.equal(await item.locator('a[target="_blank"]').getAttribute('href'), document.finalUrl);
    assert.deepEqual(requests.map(({ method, url }) => [method, url]), [['GET', readUrl(report)]]);
    assert.deepEqual(traceCounts(state.trace), { search: 6, page: 1, model: 0 });
  });
  console.log('catalog_evidence_readback ' + width + 'px');
}

async function localizedEvidenceAndHistoricalReadback(server, state, width) {
  state.mode = 'localized';
  const { report, requestUsage } = await server.get(api, body(vn));
  assert.equal(report.facts.length, 1, 'A localized target-market statement should support one observation');
  const [fact] = report.facts;
  assert.deepEqual(fact.citations.map(({ quote }) => quote), [localizedObservation]);
  assert.equal(fact.status, 'supported');
  assert.equal(report.recipeVersion, 'market-report-v14');
  assert.equal(report.resultStatus, 'partial');
  assert.equal(report.coverage.independentBodySources, 1);
  assert.equal(requestUsage.page, 1);
  const [document] = report.sourceDocuments;
  const [catalog] = document.catalogEntries;
  assert.equal(document.publisherContext.corroboration.kind, 'home_logo');
  assert.equal(document.isReproduction, false);
  assert.equal(document.originalSource, 'Fixture Localized Source');
  assert.ok(document.evidenceAttribution.some(({ evidenceId, kind }) => evidenceId === fact.evidenceIds[0] && kind === 'first_party'));
  assert.equal(catalog.marketApplicability, 'unknown');
  assert.equal(document.finalUrl, localizedUrl);
  const acquisitionTrace = state.trace.slice();
  assert.deepEqual(traceCounts(acquisitionTrace), { search: 6, page: 1, model: 0 });

  // Frozen from the v10 application using the same loopback document and a one-search budget.
  const archived = await fs.readFile(new URL('../market-research/fixtures/market-report-v10-localized.json', import.meta.url));
  const legacy = JSON.parse(archived);
  assert.equal(legacy.recipeVersion, 'market-report-v10');
  assert.equal(legacy.resultStatus, 'unavailable');
  assert.deepEqual(legacy.facts, []);
  assert.deepEqual(legacy.input, report.input);
  assert.notEqual(legacy.inputHash, report.inputHash);
  const raw = legacy.evidenceRecords.find(({ sourceUrl, excerpt }) => sourceUrl === localizedUrl && excerpt === localizedObservation);
  assert.equal(raw?.sourceType, 'public_page');
  const historicalFile = file(server.directory, legacy);
  await fs.mkdir(path.dirname(historicalFile), { recursive: true });
  await fs.writeFile(historicalFile, archived);

  await withPage(server.baseUrl, width, async (page, requests) => {
    await page.goto(server.baseUrl);
    await setPointer(page, legacy.id);
    const historicalResponse = await waitResponse(page, 'GET', readUrl(legacy), () => openMarket(page));
    assert.equal(historicalResponse.status(), 200);
    assert.deepEqual((await historicalResponse.json()).report, legacy);
    await waitReport(page, legacy);
    const article = reportBody(page);
    assert.equal(await article.locator('[data-market-fact-id]').count(), 0);
    await article.getByText('证据原文', { exact: true }).click();
    const rawCard = article.locator('[data-market-evidence-id="' + raw.id + '"]');
    await rawCard.waitFor({ state: 'visible' });
    assert.equal(await rawCard.locator('blockquote').textContent(), localizedObservation);
    assert.equal(await rawCard.locator('a[target="_blank"]').getAttribute('href'), localizedUrl);

    await setPointer(page, report.id);
    await page.reload();
    const currentResponse = await waitResponse(page, 'GET', readUrl(report), () => openMarket(page));
    assert.equal(currentResponse.status(), 200);
    assert.deepEqual((await currentResponse.json()).report, report);
    await waitReport(page, report);
    assert.equal(await article.locator('[data-market-fact-id]').count(), 1);
    await assertCitations(page, report);
    assert.match(await article.innerText(), /Fixture Localized Source/);
    assert.deepEqual(requests, [
      { url: readUrl(legacy), method: 'GET', body: null },
      { url: readUrl(report), method: 'GET', body: null }
    ]);
    assert.deepEqual(await fs.readFile(historicalFile), archived);
    assert.deepEqual(state.trace, acquisitionTrace);
  });
  console.log('localized_evidence_and_v10_history ' + width + 'px');
}

async function mixedEvidenceAttribution(server, state, width) {
  state.mode = 'mixed_attribution';
  await withPage(server.baseUrl, width, async (page) => {
    await page.goto(server.baseUrl);
    await openMarket(page);
    const { report } = await submit(page, vn);
    assert.equal(report.recipeVersion, 'market-report-v14');
    const channel = report.sourceDocuments.find(({ publisher }) => publisher === 'Fixture Channel Association');
    const [own] = channel.evidenceAttribution.filter(({ kind }) => kind === 'first_party');
    const thirdPartyEvidence = report.evidenceRecords.find(({ excerpt }) => excerpt === thirdPartyObservation);
    const thirdParty = channel.evidenceAttribution.find(({ evidenceId }) => evidenceId === thirdPartyEvidence?.id);
    assert.ok(own);
    assert.deepEqual(thirdParty, { evidenceId: thirdPartyEvidence.id, subject: 'Hinox', originalSource: null, originalSourceUrl: null, kind: 'third_party' });
    const statistics = report.sourceDocuments.find(({ publisher }) => publisher === 'Fixture Statistics Bureau');
    const reprint = statistics.evidenceAttribution.find(({ originalSourceUrl }) => originalSourceUrl === declaredOriginalUrl);
    assert.equal(reprint?.kind, 'reprint');

    const article = reportBody(page);
    await article.getByText('证据原文', { exact: true }).click();
    const evidence = ({ evidenceId }) => article.locator('[data-market-evidence-id="' + evidenceId + '"]');
    const value = (card, field) => card.getByText(field, { exact: true }).locator('..').locator('dd').innerText();
    assert.equal(await value(evidence(own), '引文归属'), '第一方披露');
    assert.equal(await value(evidence(own), '原始来源'), 'Fixture Channel Association');
    assert.equal(await value(evidence(thirdParty), '页面发布者'), 'Fixture Channel Association');
    assert.equal(await value(evidence(thirdParty), '陈述主体'), 'Hinox');
    assert.equal(await value(evidence(thirdParty), '引文归属'), '第三方陈述，原始来源未确认');
    assert.equal(await value(evidence(reprint), '原始来源声明'), 'Market Bulletin');
    const declaration = evidence(reprint).locator('p').filter({ hasText: '页面声明的原始链接' });
    assert.equal(await declaration.getByRole('link').getAttribute('href'), declaredOriginalUrl);
    assert.equal(await declaration.getByRole('link').getAttribute('rel'), 'noopener noreferrer');
    assert.equal(await article.getByText('已确认原始 URL', { exact: false }).count(), 0);
    assert.deepEqual(traceCounts(state.trace), { search: 6, page: 2, model: 0 });
    await assertCitations(page, report);
  });
  console.log('mixed_evidence_attribution ' + width + 'px');
}

async function lateMarketResultPreservesDiscoveryReview(receipt) {
  await withFixtureServer({ search: 'm21', trade: 'source_observations', authoritativeHs: true,
    budget: { maxSearchCalls: 1, maxPageRequests: 1 } }, async ({ baseUrl, get }) => {
    const { run } = await get('/api/lead-discovery', body({ product, country: 'VN', targetCompanyTypes: ['distributor'] }));
    const cookie = await registerFixtureReviewer(baseUrl);
    await withPage(baseUrl, 1560, async (page, requests) => {
      const [name, value] = cookie.split('=');
      await page.context().addCookies([{ name, value, url: baseUrl }]);
      await page.addInitScript((runId) => {
        localStorage.setItem('recon-ai:last-discovery-run:v1', JSON.stringify({ version: 1, runId }));
      }, run.id);
      const finish = latch();
      await page.route('**' + api, async (route) => {
        await finish.promise;
        await route.fulfill({ json: receipt });
      });
      await page.goto(baseUrl);
      await openMarket(page);
      await fill(page, vn);
      await waitRequest(page, 'POST', api, () => field(page, 'horizon').press('Enter'));
      await page.locator('[data-view="prospects"]').click();
      await page.locator('.prospect-table-row .row-detail-trigger').first().click();
      const review = page.locator('#prospect-inline-detail [data-review-kind="lead"] textarea');
      await review.fill('未保存的发现审核备注');
      await review.evaluate((element) => {
        element.focus();
        element.setSelectionRange(2, 7);
        window.marketTestReview = element;
      });
      await waitResponse(page, 'POST', api, finish.release);
      await page.waitForFunction((reportId) => Boolean(document.querySelector('[data-market-report-id="' + reportId + '"]')), receipt.report.id);
      assert.deepEqual(await review.evaluate((element) => ({
        same: window.marketTestReview === element, focused: document.activeElement === element, value: element.value,
        selection: [element.selectionStart, element.selectionEnd]
      })), { same: true, focused: true, value: '未保存的发现审核备注', selection: [2, 7] });
      assert.equal(requests.filter(({ method }) => method === 'PATCH').length, 0);
      assert.equal(await page.locator('#view-prospects').evaluate((element) => element.classList.contains('active')), true);
      assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('recon-ai:last-discovery-run:v1')).runId), run.id);
    });
  });
  console.log('late_market_result_preserves_discovery_review 1560px');
}

try {
  let receipt;
  for (const width of [1440, 390]) {
    await withUpstream(async (server, state) => {
      await officialMarketApiAndCitations(server, state, width);
      await cacheRefreshHistoryAndRestore(server, state, width);
      if (width === 1440) {
        await latestQueryAndLateRestore(server, state);
        receipt = await server.get(api, body(vn));
      }
    });
  }
  for (const width of [1440, 390]) await withUpstream((server, state) => localizedEvidenceAndHistoricalReadback(server, state, width));
  for (const width of [1440, 390]) await withUpstream((server, state) => catalogEvidenceReadback(server, state, width));
  for (const width of [1440, 390]) await withUpstream((server, state) => mixedEvidenceAttribution(server, state, width));
  await lateMarketResultPreservesDiscoveryReview(receipt);
} finally {
  await browser.close();
}
