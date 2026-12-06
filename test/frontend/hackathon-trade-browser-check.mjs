import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createCountryRegistry } from '../../src/lead-discovery/country-registry.js';
import { JsonMarketReportRepository } from '../../src/market-research/json-report-repository.js';
import { researchMarket } from '../../src/market-research/service.js';
import { withMarketDirectory } from '../market-research/fixtures.mjs';

const modulePath = process.env.RECON_PLAYWRIGHT_MODULE;
const { chromium } = await import(modulePath ? pathToFileURL(path.resolve(modulePath)).href : 'playwright');
const browser = await chromium.launch({
  headless: true,
  ...(process.env.RECON_CHROMIUM_PATH ? { executablePath: process.env.RECON_CHROMIUM_PATH } : {})
});
const repo = fileURLToPath(new URL('../../', import.meta.url));
const outputDirectory = process.env.RECON_H1_SCREENSHOT_DIR;
const officialRoot = process.env.RECON_H1_OPT_IN_ARCHIVE_ROOT;
const internalToken = randomBytes(32).toString('hex');
const api = '/api/market-research/';
const trade = (id) => api + id + '/trade-statistics';
const deepLink = (id) => '/?marketReport=' + id + '#research';
const noBudget = { maxSearchCalls: 0, maxPageRequests: 0, maxModelRequests: 0 };
const product = '不锈钢厨房水槽';
const panel = (page) => page.locator('[data-hackathon-trade]');
const year = (page, period) => panel(page).locator('[data-trade-year="' + period + '"]');
const texts = async (locator, pattern) => assert.match(await locator.innerText(), pattern);

async function startServer({ directory, reportDirectory, internalRoot, fixture }, run) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(PATH|PATHEXT|TEMP|TMP|TMPDIR|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|USERPROFILE|LOCALAPPDATA|APPDATA)$/i.test(key)));
  const child = spawn(process.execPath, ['server.js'], {
    cwd: repo, env: {
      ...env, PORT: '0', DOTENV_CONFIG_PATH: path.join(directory, 'unused.env'), RECON_EVIDENCE_FIXTURE: fixture ? '1' : '',
      RECON_USERS_FILE: path.join(directory, 'users.json'), LEAD_DISCOVERY_DATA_DIR: path.join(directory, 'runs'),
      MARKET_RESEARCH_DATA_DIR: reportDirectory, MARKET_RESEARCH_MAX_SEARCH_CALLS: '0',
      MARKET_RESEARCH_MAX_PAGE_REQUESTS: '0', MARKET_RESEARCH_MAX_MODEL_REQUESTS: '0',
      RECON_TRADE_ARCHIVE_ROOT: internalRoot ?? '', RECON_TRADE_INTERNAL_TOKEN: internalRoot ? internalToken : ''
    }, stdio: ['ignore', 'pipe', 'pipe']
  });
  const closed = once(child, 'close');
  let stdout = '';
  const stderr = [];
  child.stderr.setEncoding('utf8').on('data', (chunk) => stderr.push(chunk));
  try {
    const port = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Market report server startup timed out')), 10000);
      child.on('error', reject);
      child.once('exit', () => { clearTimeout(timeout); reject(new Error('Market report server exited before readiness')); });
      child.stdout.setEncoding('utf8').on('data', (chunk) => {
        stdout += chunk;
        const found = /Recon AI running at http:\/\/localhost:(\d+)/.exec(stdout);
        if (found) { clearTimeout(timeout); resolve(found[1]); }
      });
    });
    await run('http://127.0.0.1:' + port);
    assert.ok(!stderr.join('').includes(internalToken), 'Internal token must stay out of logs');
  } finally {
    child.kill();
    await closed;
  }
}

async function withPage(origin, width, run) {
  const context = await browser.newContext({ viewport: { width, height: width > 500 ? 1000 : 844 }, deviceScaleFactor: 1 });
  const out = [];
  const writes = [];
  await context.route('**/*', async (route) => {
    const request = route.request();
    if (new URL(request.url()).origin !== origin) {
      out.push(request.url());
      return route.abort();
    }
    if (request.method() !== 'GET') {
      writes.push(request.method());
      return route.abort();
    }
    await route.continue();
  });
  try {
    const page = await context.newPage();
    await run(page);
    assert.deepEqual(out, [], 'Page attempted an external HTTP request');
    assert.deepEqual(writes, [], 'Read-only acceptance unexpectedly issued a write');
  } finally {
    await context.close();
  }
}

async function screenshot(page, name) {
  if (!outputDirectory) return;
  await fs.mkdir(outputDirectory, { recursive: true });
  const stickyChrome = page.locator('.sidebar, .topbar');
  // Keep layout the same while cropping a mobile section taller than the viewport.
  const styles = page.viewportSize().width < 500 ? await stickyChrome.evaluateAll((nodes) => nodes.map((node) => {
    const old = node.getAttribute('style');
    node.style.setProperty('visibility', 'hidden', 'important');
    return old;
  })) : null;
  try {
    await panel(page).screenshot({ path: path.join(outputDirectory, name + '.png'), animations: 'disabled' });
  } finally {
    if (styles) await stickyChrome.evaluateAll((nodes, old) => nodes.forEach((node, index) => {
      if (old[index] === null) node.removeAttribute('style');
      else node.setAttribute('style', old[index]);
    }), styles);
  }
}

async function checkResponsive(page) {
  const dimensions = await panel(page).evaluate((el) => ({
    area: el.getBoundingClientRect().right,
    contents: el.scrollWidth,
    client: el.clientWidth,
    viewport: document.documentElement.clientWidth
  }));
  assert.ok(dimensions.area <= dimensions.viewport + 1, 'Trade section exceeds viewport');
  assert.ok(dimensions.contents <= dimensions.client + 2, 'Trade content overflows horizontally');
}

async function openReport(page, origin, reportId) {
  await page.goto(origin + deepLink(reportId));
  await page.locator('[data-market-report-id="' + reportId + '"]').waitFor();
}

const req = (page, path, bearer) => page.evaluate(async ({ path, bearer }) => {
  const response = await fetch(path, { headers: bearer ? { Authorization: 'Bearer ' + bearer } : {} });
  return { status: response.status, body: await response.json(), cache: response.headers.get('cache-control') };
}, { path, bearer });

async function checkDemo() {
  await withMarketDirectory(async (directory) => {
    const reportDirectory = path.join(directory, 'saved');
    const reportRepository = new JsonMarketReportRepository({ directory: reportDirectory, evidenceOrigin: 'fixture' });
    const countryRegistry = await createCountryRegistry();
    const deps = { evidenceOrigin: 'fixture', countryRegistry, reportRepository, searchProviders: [], budgetLimits: noBudget };
    const generate = (input) => researchMarket(input, deps);
    const initial = (await generate({ country: 'SA', product })).report;
    const latest = (await generate({ country: 'SA', product, refresh: true })).report;
    const otherCountry = (await generate({ country: 'VN', product })).report;
    const otherProduct = (await generate({ country: 'SA', product: '办公家具' })).report;
    assert.equal(latest.previousReportId, initial.id);
    await startServer({ directory, reportDirectory, fixture: true }, async (origin) => {
      for (const width of [1440, 390]) await withPage(origin, width, async (page) => {
        await openReport(page, origin, latest.id);
        await page.locator('[data-hackathon-trade][data-trade-mode="demo"]').waitFor();
        await year(page, 2022).waitFor();
        await texts(panel(page), /演示/);
        await texts(year(page, 2023), /待补|缺失|年度缺口/);
        assert.doesNotMatch(await panel(page).innerText(), /UN Comtrade|GASTAT/);
        await checkResponsive(page);
        await screenshot(page, 'public-demo-' + width);
        const blocked = await req(page, trade(latest.id) + '?mode=internal', internalToken);
        assert.equal(blocked.status, 503);
        assert.equal(blocked.body.statistics, undefined);
        const result = await req(page, trade(latest.id));
        assert.equal(result.body.statistics.mode, 'demo');
        assert.equal(result.body.statistics.reportId, latest.id);
        for (const report of [otherCountry, otherProduct]) assert.equal((await req(page, trade(report.id))).body.statistics, null);
        await page.locator('[data-market-action="readPrevious"]').click();
        await page.locator('[data-market-report-id="' + initial.id + '"]').waitFor();
        await year(page, 2022).waitFor();
        const reread = await req(page, trade(initial.id));
        assert.equal(reread.body.statistics.reportId, initial.id);
        await page.reload();
        await page.locator('[data-market-report-id="' + latest.id + '"]').waitFor();
        await year(page, 2022).waitFor();
        await openReport(page, origin, otherCountry.id);
        await year(page, 2022).waitFor({ state: 'hidden' });
        await openReport(page, origin, otherProduct.id);
        await year(page, 2022).waitFor({ state: 'hidden' });
      });
    });
  });
}

async function checkInternal() {
  if (!officialRoot) return false;
  const reports = path.join(officialRoot, 'market-acceptance', 'm3-3-r3-2-2026-12-05', 'reports');
  const sa = 'af661d4e-c3cf-403c-96cb-fe5a4de73f53';
  const vn = '2af769eb-b7bb-415c-b7c4-df022223725b';
  await withMarketDirectory(async (directory) => {
    await startServer({ directory, reportDirectory: reports, internalRoot: officialRoot }, async (origin) => {
      for (const width of [1440, 390]) await withPage(origin, width, async (page) => {
        await openReport(page, origin, sa);
        await year(page, 2022).waitFor();
        await texts(panel(page), /演示/);
        assert.equal((await req(page, trade(sa) + '?mode=internal')).status, 401);
        const bad = await req(page, trade(sa) + '?mode=internal', 'b'.repeat(64));
        assert.equal(bad.status, 401);
        await page.locator('[data-trade-internal]').click();
        await page.locator('[data-trade-token]').fill('b'.repeat(64));
        await page.locator('[data-trade-token-form] button[type="submit"]').click();
        await page.locator('[data-hackathon-trade][data-trade-status="unauthorized"]').waitFor();
        await texts(panel(page), /令牌无效/);
        await page.locator('[data-market-report-id="' + sa + '"]').waitFor();
        assert.equal(await year(page, 2022).count(), 0, 'Unauthorized mode must not show stale or synthetic values');
        await page.locator('[data-trade-token]').fill(internalToken);
        await page.locator('[data-trade-token-form] button[type="submit"]').click();
        await page.locator('[data-hackathon-trade][data-trade-mode="internal"]').waitFor();
        await texts(year(page, 2023), /待补|缺失|年度缺口/);
        await texts(year(page, 2024), /历史快照/);
        await texts(panel(page), /HTTP 400/);
        const detail = year(page, 2022).locator('[data-trade-source-details="2022"] summary');
        await detail.click();
        await texts(year(page, 2022), /GASTAT/);
        await texts(year(page, 2022), /UN Comtrade/);
        await checkResponsive(page);
        await screenshot(page, 'internal-local-only-' + width);
        const internal = await req(page, trade(sa) + '?mode=internal', internalToken);
        assert.equal(internal.status, 200);
        assert.equal(internal.cache, 'private, no-store');
        const amount = internal.body.statistics.years[0].world.value;
        const rendered = await year(page, 2022).locator('[data-trade-value="world"] data').getAttribute('value');
        assert.ok(amount && rendered === amount, 'Exact archived amount must reach the authorized display');
        assert.equal(internal.body.statistics.years[1].world.value, null);
        assert.equal(internal.body.statistics.years[2].source, 'historical_r2');
        assert.equal(internal.body.statistics.partners.httpStatus, 400);
        assert.equal((await req(page, trade(vn) + '?mode=internal', internalToken)).body.statistics, null);
        const demo = await req(page, trade(sa), internalToken);
        assert.equal(demo.body.statistics.mode, 'demo');
        assert.equal(demo.body.statistics.analysisId, undefined);
        await page.reload();
        await page.locator('[data-hackathon-trade][data-trade-mode="demo"]').waitFor();
        assert.doesNotMatch(await panel(page).innerText(), /GASTAT|HTTP 400/);
      });
    });
  });
  return true;
}

try {
  console.log('Chromium', browser.version());
  await checkDemo();
  console.log('Public demo, mismatches, history, refresh and zero external requests passed at 1440px and 390px');
  const checked = await checkInternal();
  console.log(checked ? 'Authorized internal archive, missing year, historical snapshot and HTTP failure passed at both widths' :
    'Internal archived data test not run (set RECON_H1_OPT_IN_ARCHIVE_ROOT to enable)');
} finally {
  await browser.close();
}
