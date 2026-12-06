import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'recon-h2-acceptance-'));
const screenshots = process.env.RECON_H3_SCREENSHOT_DIR ?? process.env.RECON_H2_SCREENSHOT_DIR;
const guardPath = path.join(directory, 'no-providers.cjs');
const violations = path.join(directory, 'provider-attempts.log');
const guard = [
  "const fs = require('node:fs');",
  "const block = () => { fs.appendFileSync(process.env.RECON_TEST_OUTBOUND_LOG, 'attempt\\n'); throw Error('Demo process may not call a network provider'); };",
  "globalThis.fetch = block;",
  "require('node:https').request = block;",
  "require('node:http').request = block;",
  "require('node:dns/promises').lookup = block;",
  "require('node:module').syncBuiltinESMExports();"
].join('\n');
await fs.writeFile(guardPath, guard);
const unusedEnv = path.join(directory, 'forbidden.env');
await fs.writeFile(unusedEnv, 'OPENAI_API_KEY=fixture-must-never-load\nSERPAPI_API_KEY=fixture-must-never-load\n');
const runtimeEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(PATH|PATHEXT|TEMP|TMP|TMPDIR|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|USERPROFILE|LOCALAPPDATA|APPDATA)$/i.test(key)));
const server = spawn(process.execPath, ['--require', guardPath, 'server.js', '--demo'], {
  cwd: root, env: {
    ...runtimeEnv, PORT: '0', RECON_TEST_OUTBOUND_LOG: violations, DOTENV_CONFIG_PATH: unusedEnv,
    OPENAI_API_KEY: 'fixture-env-must-not-be-used', SERPAPI_API_KEY: 'fixture-env-must-not-be-used',
    RECON_OUTREACH_MODEL_ENABLED: '1', LEAD_DISCOVERY_DATA_DIR: path.join(directory, 'must-not-be-used'),
    RECON_TRADE_ARCHIVE_ROOT: directory, RECON_TRADE_INTERNAL_TOKEN: 'a'.repeat(64)
  }, stdio: ['ignore', 'pipe', 'pipe']
});
const serverClosed = once(server, 'close');
const modulePath = process.env.RECON_PLAYWRIGHT_MODULE;
let browser;
const endpoint = {
  market: '/api/market-research/', discovery: '/api/lead-discovery', dossier: '/api/company-research',
  draft: '/api/outreach/draft', context: '/api/outreach/context'
};
const reply = (page, pathname, method = 'POST') => page.waitForResponse((r) =>
  new URL(r.url()).pathname === pathname && r.request().method() === method);
const visible = (page, selector) => page.locator(selector + ':visible').first();

async function readiness() {
  let stdout = '';
  return new Promise((resolve, reject) => {
    const deadline = setTimeout(() => reject(new Error('H2 demo server not ready')), 10000);
    server.stderr.setEncoding('utf8').on('data', process.stderr.write.bind(process.stderr));
    server.once('error', reject);
    server.once('exit', () => { clearTimeout(deadline); reject(new Error('H2 demo server exited')); });
    server.stdout.setEncoding('utf8').on('data', (chunk) => {
      stdout += chunk;
      const match = /Fixture demo: (http:\/\/127\.0\.0\.1:\d+)\/\?marketReport=([a-f0-9-]{36})#research/.exec(stdout);
      if (match) { clearTimeout(deadline); resolve({ origin: match[1], reportId: match[2] }); }
    });
  });
}

async function screenshot(page, selector, filename) {
  if (!screenshots) return;
  await fs.mkdir(screenshots, { recursive: true });
  await visible(page, selector).screenshot({ path: path.join(screenshots, filename), animations: 'disabled' });
}

async function jsonStatus(response, status) {
  assert.equal(response.status(), status);
  return response.json();
}

async function contextStatus(page, pathname, status, payload) {
  const response = payload ? await page.request.post(pathname, { data: payload }) : await page.request.get(pathname);
  return jsonStatus(response, status);
}

async function assertWidth(page) {
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
}

async function runViewport({ origin, reportId }, width) {
  const chromiumContext = await browser.newContext({
    baseURL: origin,
    viewport: { width, height: width === 390 ? 844 : 1000 },
    permissions: ['clipboard-read', 'clipboard-write']
  });
  const offsite = [];
  const writes = [];
  const pageErrors = [];
  await chromiumContext.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) { offsite.push(url.origin); return route.abort(); }
    await route.continue();
  });
  try {
    const page = await chromiumContext.newPage();
    page.setDefaultTimeout(8000);
    page.on('request', (request) => {
      if (request.method() !== 'GET') writes.push({ method: request.method(), path: new URL(request.url()).pathname });
    });
    page.on('pageerror', (error) => pageErrors.push(error.message));
    const health = await jsonStatus(await page.request.get(origin + '/api/health'), 200);
    assert.equal(health.demoMode, true);
    assert.equal(health.demoMarketReportId, reportId);
    assert.equal(health.mode, 'fixture');
    assert.equal(health.model, null);
    assert.equal(health.capabilities.tradeData.capabilityState, 'not_configured');

    await page.goto(origin);
    const demoBanner = page.getByRole('complementary', { name: '演示模式' });
    await demoBanner.waitFor();
    assert.match(await demoBanner.innerText(), /虚构企业与合成统计/);
    await assertWidth(page);
    await screenshot(page, '.page-wrap', 'h3-overview-' + width + '.png');
    await page.getByRole('link', { name: '进入示例工作流' }).click();
    await page.locator('[data-market-report-id="' + reportId + '"]').waitFor();
    await page.locator('[data-hackathon-trade][data-trade-mode="demo"] [data-trade-year="2022"]').waitFor();
    assert.match(await page.locator('[data-hackathon-trade]').innerText(), /合成数据/);
    assert.equal(await page.locator('.research-query-tools').evaluate((node) => node.open), false);
    assert.equal(await page.locator('#view-research [aria-current="step"]').innerText(), '市场分析');
    await assertWidth(page);
    await screenshot(page, '[data-hackathon-trade]', 'h3-statistics-' + width + '.png');
    assert.equal((await page.request.get(endpoint.market + reportId + '/trade-statistics?mode=internal',
      { headers: { Authorization: 'Bearer ' + 'a'.repeat(64) } })).status(), 503);

    const report = (await jsonStatus(await page.request.get(endpoint.market + reportId), 200)).report;
    assert.ok(report.previousReportId);
    await page.locator('[data-market-action="readPrevious"]').click();
    await page.locator('[data-market-report-id="' + report.previousReportId + '"]').waitFor();
    await visible(page, '[data-market-find-prospects]').click();
    await page.locator('#view-prospects.active').waitFor();
    await visible(page, '[data-h2-back-market]').waitFor();
    const form = page.locator('#prospect-form');
    assert.equal(await form.locator('[name="product"]').inputValue(), '不锈钢厨房水槽');
    assert.equal(await form.locator('[name="country"]').inputValue(), 'SA');
    assert.ok(!writes.length, 'Opening linked discovery must not start acquisition');
    const from = page.locator('[data-h2-context]');
    assert.match(await from.innerText(), /732410|候选/);
    assert.equal(await from.locator('[aria-current="step"]').innerText(), '潜客发现');

    const discovering = reply(page, endpoint.discovery);
    assert.equal(await form.locator('[name="hsCode"]').inputValue(), '');
    await form.locator('[name="targetCompanyType"]').selectOption('distributor');
    await form.evaluate((node) => { node.requestSubmit(); node.requestSubmit(); });
    const { run } = await jsonStatus(await discovering, 200);
    assert.equal(run.marketContext.marketReportId, report.previousReportId);
    assert.equal(run.country.country, 'SA');
    assert.ok(run.leads.length >= 5 && run.leads.length <= 10);
    await page.locator('.prospect-table-row').first().waitFor();
    assert.equal(await page.locator('.prospect-table-row .review-badge:visible').count(), run.leads.length);
    assert.equal(await page.locator('.table-company strong').evaluateAll((names) =>
      names.every((name) => name.scrollWidth <= name.clientWidth && name.scrollHeight <= name.clientHeight)), true);
    assert.equal(await page.locator('.prospect-table-scroll').evaluate((node) => node.scrollWidth <= node.clientWidth), true);
    await assertWidth(page);
    await screenshot(page, '#prospect-results', 'h3-prospects-' + width + '.png');

    const openCompany = async (company) => {
      const row = page.locator('.prospect-table-row[data-company-id="' + company + '"]');
      await row.locator('.row-detail-trigger').click();
    };
    const openResearch = () => visible(page, '[data-dossier-action="research"]').click();
    const first = run.leads[0].companyId;
    const second = run.leads.find(({ companyId }) => companyId !== first).companyId;
    await openCompany(first);
    const dossierResponse = reply(page, endpoint.dossier);
    await openResearch();
    const { dossier } = await jsonStatus(await dossierResponse, 200);
    assert.equal(dossier.companyId, first);
    assert.equal(dossier.evidenceOrigin, 'fixture');
    assert.equal(dossier.resultStatus, 'complete');
    await visible(page, '.js-company-dossier-body .dossier-heading').waitFor();
    assert.equal(await visible(page, '.js-company-dossier-body [aria-current="step"]').innerText(), '企业研究');
    await assertWidth(page);
    await screenshot(page, '.js-company-dossier-body .company-dossier', 'h3-dossier-' + width + '.png');
    await visible(page, '[data-outreach-open]').click();
    const panel = visible(page, '#outreach-panel');
    await panel.waitFor();
    assert.equal(await panel.locator('[aria-current="step"]').innerText(), '客户开发');
    assert.equal(await panel.locator('.outreach-supplier').evaluate((node) => node.open), false);
    await panel.locator('.outreach-supplier summary').click();
    await panel.locator('[name="specifications"]').waitFor();
    await panel.locator('.outreach-supplier summary').click();
    const ctx = new URLSearchParams({ marketReportId: report.previousReportId, discoveryRunId: run.id,
      companyId: first, dossierId: dossier.id });
    const { context } = await contextStatus(page, endpoint.context + '?' + ctx, 200);
    assert.equal(context.marketReportId, report.previousReportId);
    const mismatch = new URLSearchParams(ctx);
    mismatch.set('companyId', second);
    await contextStatus(page, endpoint.context + '?' + mismatch, 409);
    mismatch.set('companyId', first);
    mismatch.set('marketReportId', reportId);
    await contextStatus(page, endpoint.context + '?' + mismatch, 409);

    const drafting = reply(page, endpoint.draft);
    await panel.locator('[data-outreach-generate]').click();
    const { draft } = await jsonStatus(await drafting, 200);
    assert.equal(draft.generationMode, 'fixture');
    assert.match(draft.emailDraft.greeting, /Purchasing Team/i);
    const words = draft.emailDraft.body.trim().split(/\s+/u).length;
    assert.ok(words >= 80 && words <= 150, 'Demo email length is within the brief');
    assert.ok(!/ISO|certified|accredited/i.test(draft.emailDraft.body));
    const subject = panel.locator('[data-outreach-subject]');
    const body = panel.locator('[data-outreach-body]');
    await subject.waitFor();
    const exactBody = await body.inputValue();
    assert.match(exactBody, /stainless steel kitchen sink/i);
    const chosenName = run.companies.find(({ id }) => id === first).companyName;
    assert.ok(exactBody.includes(chosenName), 'The fixture email must be personalized to the verified organization');
    assert.equal(await panel.locator('[data-outreach-mode]').innerText(), '固定样本演示');
    await assertWidth(page);
    await screenshot(page, '#outreach-panel .outreach-email', 'h3-outreach-' + width + '.png');
    await subject.fill('Fixture supplier introduction');
    await body.fill(exactBody + '\n\nEdited in the demo.');
    const editedSubject = await subject.inputValue();
    const editedBody = await body.inputValue();
    for (const [part, expected] of [['subject', editedSubject], ['body', editedBody], ['full', editedSubject + '\n\n' + editedBody]]) {
      await panel.locator('[data-outreach-copy="' + part + '"]').click();
      await page.waitForFunction(async (value) => await navigator.clipboard.readText() === value, expected);
      assert.match(await panel.locator('[data-outreach-copy-status]').innerText(), /已复制/);
    }

    const expectedPosts = [endpoint.discovery, endpoint.dossier, endpoint.draft];
    if (width === 1440) {
      // A local API-response failure should preserve the confirmed draft and edits.
      await page.route('**' + endpoint.draft, async (route) => route.fulfill({
        status: 503, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'Fixture retry failure' })
      }), { times: 1 });
      await panel.locator('[data-outreach-generate]').click();
      await panel.getByText(/生成失败/).waitFor();
      assert.equal(await body.inputValue(), editedBody);
      expectedPosts.push(endpoint.draft);

      // Hold an actual fixture draft response, switch companies, then release it.
      let unblock, arrived, settled;
      const held = new Promise((r) => { unblock = r; });
      const reached = new Promise((r) => { arrived = r; });
      const responseSettled = new Promise((r) => { settled = r; });
      await page.route('**' + endpoint.draft, async (route) => {
        try {
          const response = await route.fetch();
          arrived();
          await held;
          await route.fulfill({ response }).catch(() => {});
        } finally { settled(); }
      }, { times: 1 });
      try {
        await panel.locator('[data-outreach-generate]').click();
        await reached;
        expectedPosts.push(endpoint.draft);
        await visible(page, '[data-outreach-close]').click();
        await visible(page, '#close-prospect-drawer').click();
        await openCompany(second);
        await page.route('**' + endpoint.dossier, (route) => route.fulfill({
          status: 503, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'Fixture dossier failure' })
        }), { times: 1 });
        await openResearch();
        await page.locator('.js-company-dossier-body:visible .dossier-error').filter({ hasText: '尚未确认到本次研究结果' }).first().waitFor();
        expectedPosts.push(endpoint.dossier);
        const secondResponse = reply(page, endpoint.dossier);
        await openResearch();
        const { dossier: another } = await jsonStatus(await secondResponse, 200);
        assert.equal(another.companyId, second);
        assert.equal(another.resultStatus, 'complete');
        expectedPosts.push(endpoint.dossier);
        await visible(page, '[data-outreach-open]').click();
        await visible(page, '#outreach-panel [data-outreach-generate]').waitFor();
        unblock();
        await responseSettled;
        const empty = visible(page, '#outreach-panel');
        assert.equal(await empty.locator('[data-outreach-subject]').isVisible(), false);
        const anotherDraft = reply(page, endpoint.draft);
        await empty.locator('[data-outreach-generate]').click();
        const { draft: alternate } = await jsonStatus(await anotherDraft, 200);
        assert.equal(alternate.companyId, second);
        assert.notEqual(alternate.emailDraft.body, exactBody);
        await empty.locator('[data-outreach-body]').waitFor();
        expectedPosts.push(endpoint.draft);
      } finally { unblock(); }
    }

    await page.reload();
    await page.locator('#view-prospects.active').waitFor();
    await page.locator('.prospect-table-row').first().waitFor();
    await visible(page, '#outreach-panel').waitFor();
    await visible(page, '[data-outreach-close]').click();
    await visible(page, '#close-prospect-drawer').click();
    await visible(page, '[data-h2-back-market]').click();
    await page.locator('[data-market-report-id="' + report.previousReportId + '"]').waitFor();
    await page.locator('[data-view="overview"]').click();
    await page.getByRole('link', { name: /已研究企业/ }).waitFor();
    await page.getByRole('link', { name: /潜客结果/ }).waitFor();
    await demoBanner.getByRole('link', { name: '返回示例市场报告' }).click();
    await page.locator('[data-market-report-id="' + reportId + '"]').waitFor();
    assert.deepEqual(offsite, []);
    assert.deepEqual(pageErrors, []);
    assert.deepEqual(writes.map(({ path }) => path), expectedPosts);
    console.log(JSON.stringify({ width, leads: run.leads.length, dossier: dossier.resultStatus, mode: draft.generationMode,
      previousReportRestored: true, editedAndCopied: true, fixtureRouteRecovered: true, pageOverflow: false, externalBrowserRequests: 0 }));
  } finally {
    await chromiumContext.close();
  }
}

try {
  const demo = await readiness();
  const { chromium } = await import(modulePath ? pathToFileURL(path.resolve(modulePath)).href : 'playwright');
  browser = await chromium.launch({ headless: true,
    args: ['--disable-background-networking', '--no-proxy-server',
      '--host-resolver-rules=EXCLUDE 127.0.0.1, EXCLUDE localhost, MAP * ~NOTFOUND'],
    ...(process.env.RECON_CHROMIUM_PATH ? { executablePath: process.env.RECON_CHROMIUM_PATH } : {}) });
  console.log('Chromium ' + browser.version());
  for (const width of [1440, 390]) await runViewport(demo, width);
  await assert.rejects(fs.stat(violations), { code: 'ENOENT' });
  await assert.rejects(fs.stat(path.join(directory, 'must-not-be-used')), { code: 'ENOENT' });
} finally {
  await browser?.close();
  server.kill();
  await serverClosed;
  assert.equal(path.dirname(directory), path.resolve(os.tmpdir()));
  assert.ok(path.basename(directory).startsWith('recon-h2-acceptance-'));
  await fs.rm(directory, { recursive: true, force: true });
}
