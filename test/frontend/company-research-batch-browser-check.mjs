import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { registerFixtureReviewer, withFixtureServer } from '../runtime/fixture-server.mjs';

const batchEndpoint = '/api/company-research-batches';
const dossierEndpoint = '/api/company-research';
const runEndpoint = '/api/lead-discovery/runs/';
const lastRunKey = 'recon-ai:last-discovery-run:v1';
const batchKey = 'recon-ai:company-research-batch:v1';
const pointersKey = 'recon-ai:company-dossier-pointers:v1';
const modulePath = process.env.RECON_PLAYWRIGHT_MODULE;
const { chromium } = await import(modulePath ? pathToFileURL(path.resolve(modulePath)).href : 'playwright');
const browser = await chromium.launch({ headless: true,
  ...(process.env.RECON_CHROMIUM_PATH ? { executablePath: process.env.RECON_CHROMIUM_PATH } : {}) });
const screenshots = process.env.RECON_BATCH_SCREENSHOTS || await fs.mkdtemp(path.join(os.tmpdir(), 'recon-m23-browser-'));
await fs.mkdir(screenshots, { recursive: true });
console.log('Browser version:', browser.version(), 'Screenshots:', screenshots);

const post = (body) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const input = { product: 'stainless steel kitchen sink', country: 'VN', targetCompanyTypes: ['distributor'] };
const settings = { search: 'm21', trade: 'source_observations', authoritativeHs: true,
  budget: { maxSearchCalls: 1, maxPageRequests: 1 }, research: { trace: true } };
const gated = () => {
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  return { pending, release };
};

async function open(page, baseUrl, runId, batchId) {
  await page.addInitScript(({ lastRunKey, batchKey, runId, batchId }) => {
    if (!localStorage.getItem(lastRunKey)) localStorage.setItem(lastRunKey, JSON.stringify({ version: 1, runId }));
    if (batchId && !sessionStorage.getItem(batchKey)) sessionStorage.setItem(batchKey, JSON.stringify({ schemaVersion: 1, batchId }));
  }, { lastRunKey, batchKey, runId, batchId });
  await page.goto(baseUrl);
  await page.locator('[data-view="prospects"]').click();
  await page.locator('.prospect-table-row').first().waitFor();
}

async function withPage(ctx, width, cookie, check) {
  const context = await browser.newContext({ viewport: { width, height: 900 } });
  try {
    if (cookie) {
      const [name, value] = cookie.split('=');
      await context.addCookies([{ name, value, url: ctx.baseUrl }]);
    }
    await context.route('**/*', (route) => new URL(route.request().url()).origin === ctx.baseUrl ? route.continue() : route.abort());
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    const calls = [];
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('request', (request) => calls.push({ url: new URL(request.url()).pathname, method: request.method(),
      payload: request.postData() ? request.postDataJSON() : null }));
    const action = (name) => page.locator('[data-batch-action="' + name + '"]');
    await check({ page, context, calls, action });
    assert.deepEqual(errors, []);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    assert.equal(calls.filter(({ url }) => url === '/api/prospect-details').length, 0);
  } finally {
    await context.close();
  }
}

async function verifyComplete(width) {
  await withFixtureServer(settings, async (ctx) => {
    const { run } = await ctx.get('/api/lead-discovery', post(input));
    if (width === 390) {
      const long = run.companies.find(({ companyName }) => !companyName.startsWith('Viet Sink'));
      long.companyName = 'Fixture Company ' + 'LongCompanyName'.repeat(18);
      await fs.writeFile(path.join(ctx.directory, run.id + '.json'), JSON.stringify(run));
    }
    const cookie = await registerFixtureReviewer(ctx.baseUrl);
    await withPage(ctx, width, cookie, async ({ page, calls, action }) => {
      await open(page, ctx.baseUrl, run.id);
      await page.locator('[data-prospect-check]').first().check();
      await page.locator('[data-prospect-check]').nth(1).check();
      const filter = page.locator('#prospect-search');
      await filter.fill('Viet Sink');
      await page.waitForFunction(() => document.querySelectorAll('.prospect-table-row').length === 1);
      const selectionBefore = calls.length;
      await page.locator('[data-prospect-action="research"]').focus();
      await page.keyboard.press('Enter');
      await page.getByRole('button', { name: '启动 2 家企业研究' }).waitFor();
      assert.equal(calls.slice(selectionBefore).find(({ url }) => url === batchEndpoint + '/preview').payload.targets.length, 2);
      assert.equal(calls.filter(({ url }) => url.endsWith('/run')).length, 0);
      if (width === 390) {
        assert.match(await page.locator('#company-research-batch').innerText(), /LongCompanyName/);
        const fits = await action('start').evaluate((button) => button.offsetHeight >= 40
          && button.scrollWidth <= button.clientWidth && button.scrollHeight <= button.clientHeight);
        assert.equal(fits, true);
      }

      const held = gated();
      const ready = gated();
      await page.route(/\/items\/[^/]+\/run$/, async (route) => {
        const response = await route.fetch();
        ready.release();
        await held.pending;
        await route.fulfill({ response });
      }, { times: 1 });
      await action('start').focus();
      await page.keyboard.press('Enter');
      await ready.pending;
      assert.equal(calls.filter(({ url }) => url.endsWith('/run')).length, 1);
      let note;
      try {
        if (width === 1560) {
          await filter.fill('');
          await page.locator('.prospect-table-row').nth(1).locator('button').click();
          note = page.locator('#prospect-inline-detail textarea[name="reviewNote"]');
          await note.fill('批次进行中保留我的审核输入');
          await note.evaluate((node) => {
            window.batchDraftNode = node;
            node.setSelectionRange(4, 4);
          });
          const research = page.locator('#prospect-inline-detail [data-dossier-action="research"]');
          assert.equal(await research.isDisabled(), true);
        }
      } finally {
        held.release();
      }
      await page.locator('#company-research-batch').getByText(/处理完毕 · 已处理 2\/2/).waitFor();
      assert.equal(calls.filter(({ url }) => url.endsWith('/run')).length, 2);
      assert.equal(await page.evaluate((key) => localStorage.getItem(key), pointersKey), null);
      if (note) {
        assert.equal(await note.evaluate((node) => window.batchDraftNode === node && document.activeElement === node
          && node.selectionStart === 4 && node.value === '批次进行中保留我的审核输入'), true);
      }

      await page.screenshot({ path: path.join(screenshots, width + '-batch.png') });
      const locator = await page.evaluate((key) => JSON.parse(sessionStorage.getItem(key)), batchKey);
      const { batch } = await ctx.get(batchEndpoint + '/' + locator.batchId);
      const editedCompany = note && await note.evaluate((node) => node.closest('form').dataset.companyId);
      const first = batch.items.find((item) => item.companyId !== editedCompany);
      const viewButton = action('view').and(page.locator('[data-item-id="' + first.id + '"]'));
      const exact = dossierEndpoint + '/' + first.dossier.dossierId;
      if (width === 1440) {
        await page.route('**' + exact, async (route) => {
          const response = await route.fetch();
          const original = await response.json();
          await route.fulfill({ response, json: { ...original, dossier: { ...original.dossier, version: original.dossier.version + 1 } } });
        }, { times: 2 });
      }
      if (note) {
        await viewButton.click();
        await page.getByRole('dialog').getByText('当前审核尚未保存').waitFor();
        await page.keyboard.press('Escape');
        assert.equal(await note.inputValue(), '批次进行中保留我的审核输入');
        assert.ok(!calls.some(({ url }) => url === exact));
        await viewButton.click();
        await page.getByRole('button', { name: '放弃未保存编辑并查看' }).click();
      } else {
        await viewButton.focus();
        await page.keyboard.press('Enter');
      }

      const detail = page.locator(width === 1560 ? '#prospect-inline-detail' : '#prospect-drawer-backdrop');
      if (width === 1440) {
        const retry = detail.getByRole('button', { name: '重新读取档案' });
        await retry.waitFor();
        assert.equal(await page.evaluate((key) => localStorage.getItem(key), pointersKey), null);
        const retried = page.waitForResponse((response) => new URL(response.url()).pathname === exact);
        await retry.click();
        await retried;
        await retry.waitFor();
        assert.equal(await page.evaluate((key) => localStorage.getItem(key), pointersKey), null);
        await retry.click();
      }
      await detail.locator('.js-company-dossier').getByText('v' + first.dossier.version, { exact: true }).waitFor();
      assert.deepEqual(calls.filter(({ url }) => url.startsWith(dossierEndpoint + '/')),
        Array.from({ length: width === 1440 ? 3 : 1 }, () => ({ url: exact, method: 'GET', payload: null })));
      assert.ok(!calls.some(({ method }) => method === 'PATCH'));
      assert.equal(await page.evaluate((key) => JSON.parse(localStorage.getItem(key)).lastAdopted.companyId, pointersKey), first.companyId);
      if (width !== 1560) await page.keyboard.press('Escape');
      const beforeReload = calls.length;
      await page.reload();
      await page.locator('[data-view="prospects"]').click();
      await page.locator('#company-research-batch').getByText(/已处理 2\/2/).waitFor();
      const batchReads = calls.slice(beforeReload).filter(({ url }) => url.startsWith(batchEndpoint));
      assert.deepEqual(batchReads, [{ url: batchEndpoint + '/' + batch.id, method: 'GET', payload: null }]);
      console.log('M23_BROWSER', JSON.stringify({ width, batchId: batch.id, runId: run.id, dossier: first.dossier, filterRetainedSelection: true,
        draftPreserved: Boolean(note), itemRequests: 2, reloadBatchRequests: batchReads.length }));
    });
  });
}

async function verifyStop() {
  await withFixtureServer({ ...settings, research: { trace: true, holdContact: true } }, async (ctx) => {
    const { run } = await ctx.get('/api/lead-discovery', post(input));
    const heldCompany = run.companies.find(({ companyName }) => companyName.startsWith('Viet Sink'));
    const heldIndex = run.leads.findIndex(({ companyId }) => companyId === heldCompany?.id);
    assert.ok(heldIndex >= 0, 'The stop fixture needs a Viet Sink lead with a held contact page');
    // Batch order follows the stored leads. Put the blocked company first regardless of table sort.
    const [heldLead] = run.leads.splice(heldIndex, 1);
    run.leads.unshift(heldLead);
    const nextLead = run.leads.find(({ companyId }) => companyId !== heldLead.companyId);
    assert.ok(nextLead, 'The stop fixture needs another company that can be skipped');
    await fs.writeFile(path.join(ctx.directory, run.id + '.json'), JSON.stringify(run));

    const tracePath = path.join(ctx.directory, 'research-trace.ndjson');
    const readTrace = async () => (await fs.readFile(tracePath, 'utf8')).trim().split('\n').map(JSON.parse);
    const before = (await readTrace()).length;
    const contactActivity = async () => (await readTrace()).slice(before)
      .filter(({ host, pathname }) => host === 'www.vietsink.vn' && pathname === '/contact')
      .map(({ kind }) => kind);

    await withPage(ctx, 1440, null, async ({ page, calls, action }) => {
      await open(page, ctx.baseUrl, run.id);
      for (const { id } of [heldLead, nextLead]) {
        await page.locator('.prospect-table-row[data-lead-id="' + id + '"] [data-prospect-check]').check();
      }
      await page.locator('[data-prospect-action="research"]').click();
      await page.getByRole('button', { name: '启动 2 家企业研究' }).waitFor();

      const postResponse = (url) => page.waitForResponse((response) =>
        response.request().method() === 'POST' && new URL(response.url()).pathname === url);
      const [created] = await Promise.all([postResponse(batchEndpoint), action('start').click()]);
      assert.equal(created.status(), 201);
      const { batch } = await created.json();
      assert.deepEqual(batch.items.map(({ primaryLeadId }) => primaryLeadId), [heldLead.id, nextLead.id]);
      const batchPath = batchEndpoint + '/' + batch.id;
      const itemPath = batchPath + '/items/' + batch.items[0].id + '/run';
      const stopPath = batchPath + '/stop';
      const dispatches = () => calls.filter(({ url }) => url.startsWith(batchEndpoint + '/')
        && (url.endsWith('/run') || url.endsWith('/stop'))).map(({ url, method }) => ({ url, method }));

      for (let attempt = 0; attempt < 100 && !(await contactActivity()).length; attempt++) await delay(25);
      assert.deepEqual(await contactActivity(), ['page'], 'The first item must still be waiting on its contact page');
      const { batch: active } = await ctx.get(batchPath);
      assert.equal(active.status, 'running');
      assert.deepEqual(active.items.map(({ status }) => status), ['running', 'pending']);
      const firstDispatch = { url: itemPath, method: 'POST' };
      assert.deepEqual(dispatches(), [firstDispatch]);

      const [stoppedRequest, finishedItem] = await Promise.all([
        postResponse(stopPath), postResponse(itemPath), action('stop').click()
      ]);
      assert.equal(stoppedRequest.status(), 200);
      assert.equal(finishedItem.status(), 200);
      const { batch: stopping } = await stoppedRequest.json();
      assert.equal(stopping.status, 'stopping');
      assert.deepEqual(stopping.items.map(({ status }) => status), ['running', 'skipped']);
      const { batch: stopped } = await finishedItem.json();
      assert.equal(stopped.status, 'stopped');
      assert.equal(stopped.items[0].terminationReason, 'batch_stopped');
      assert.equal(stopped.items[1].status, 'skipped');
      assert.equal(stopped.items[1].startedAt, null);
      assert.equal(stopped.items[1].terminationReason, 'batch_stopped');
      assert.deepEqual(await contactActivity(), ['page', 'page_cancelled']);

      await action('read').click();
      await page.locator('#company-research-batch').getByText(/已停止 · 已处理 2\/2/).waitFor();
      assert.deepEqual(dispatches(), [firstDispatch, { url: stopPath, method: 'POST' }]);
      console.log('M23_BROWSER', JSON.stringify({ width: 1440, stop: 'confirmed', itemRequests: 1,
        activeBeforeStop: active.items.map(({ status }) => status), contactCancelled: true,
        finalItems: stopped.items.map(({ status }) => status) }));
    });
  });
}

async function verifyCrossRun() {
  await withFixtureServer(settings, async (ctx) => {
    const { run: source } = await ctx.get('/api/lead-discovery', post(input));
    const { run: current } = await ctx.get('/api/lead-discovery', post(input));
    const lead = source.leads[0];
    const targets = [{ runId: source.id, companyId: lead.companyId, leadId: lead.id }];
    const { preview } = await ctx.get(batchEndpoint + '/preview', post({ targets }));
    const { randomUUID } = await import('node:crypto');
    const batchId = randomUUID();
    const { batch } = await (await ctx.request(batchEndpoint, post({ batchId, targets, quoteHash: preview.quoteHash }))).json();
    const { item } = await ctx.get(batchEndpoint + '/' + batch.id + '/items/' + batch.items[0].id + '/run', post({}));
    const cookie = await registerFixtureReviewer(ctx.baseUrl);
    await withPage(ctx, 1560, cookie, async ({ page, calls, action }) => {
      await open(page, ctx.baseUrl, current.id, batchId);
      await page.getByRole('button', { name: '打开本批发现结果并查看档案' }).waitFor();
      assert.ok(!calls.some(({ url }) => url === runEndpoint + source.id));
      const note = page.locator('#prospect-inline-detail textarea[name="reviewNote"]');
      await note.fill('原审核草稿');
      await action('view').click();
      await page.getByRole('button', { name: '留在当前结果' }).click();
      assert.equal(await note.inputValue(), '原审核草稿');

      const held = gated();
      const ready = gated();
      await page.route('**' + runEndpoint + source.id, async (route) => {
        const response = await route.fetch();
        ready.release();
        await held.pending;
        await route.fulfill({ response });
      }, { times: 1 });
      await action('view').click();
      await page.getByRole('button', { name: '放弃未保存编辑并查看' }).click();
      await ready.pending;
      const received = page.waitForResponse((response) => new URL(response.url()).pathname === runEndpoint + source.id);
      try {
        await note.fill('等待回读时更新审核草稿');
        await note.focus();
      } finally {
        held.release();
      }
      await received;
      assert.equal(await note.evaluate((node) => document.activeElement === node && node.value === '等待回读时更新审核草稿'), true);
      assert.equal(await page.locator('.prospect-table-row').first().getAttribute('data-run-id'), current.id);
      assert.ok(!calls.some(({ url }) => url.startsWith(dossierEndpoint + '/')));

      await action('view').click();
      await page.getByRole('button', { name: '放弃未保存编辑并查看' }).click();
      await page.locator('#prospect-inline-detail .js-company-dossier').getByText('v' + item.dossier.version, { exact: true }).waitFor();
      assert.equal(await page.locator('.prospect-table-row').first().getAttribute('data-run-id'), source.id);
      assert.equal(await page.evaluate((key) => JSON.parse(localStorage.getItem(key)).runId, lastRunKey), current.id);
      assert.deepEqual(calls.filter(({ url }) => url.startsWith(batchEndpoint)), [{ url: batchEndpoint + '/' + batchId, method: 'GET', payload: null }]);
      assert.ok(!calls.some(({ method }) => method === 'PATCH'));
      console.log('M23_BROWSER', JSON.stringify({ width: 1560, crossRun: true, lateNavigationCancelled: true, source: source.id, current: current.id }));
    });
  });
}

try {
  for (const width of [390, 1440, 1560]) await verifyComplete(width);
  await verifyStop();
  await verifyCrossRun();
} finally {
  await browser.close();
}
