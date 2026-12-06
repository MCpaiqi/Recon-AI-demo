import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { registerFixtureReviewer, withFixtureServer } from '../runtime/fixture-server.mjs';

const endpoint = '/api/company-research';
const runEndpoint = '/api/lead-discovery/runs/';
const pointersKey = 'recon-ai:company-dossier-pointers:v1';
const lastRunKey = 'recon-ai:last-discovery-run:v1';
const modulePath = process.env.RECON_PLAYWRIGHT_MODULE;
const { chromium } = await import(modulePath ? pathToFileURL(path.resolve(modulePath)).href : 'playwright');
const browser = await chromium.launch({ headless: true,
  ...(process.env.RECON_CHROMIUM_PATH ? { executablePath: process.env.RECON_CHROMIUM_PATH } : {}) });
const screenshots = process.env.RECON_DOSSIER_SCREENSHOTS || await fs.mkdtemp(path.join(os.tmpdir(), 'recon-m22-browser-'));
await fs.mkdir(screenshots, { recursive: true });
console.log('Browser version:', browser.version(), 'Screenshots:', screenshots);

const body = (fields) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(fields) });
const input = { product: 'stainless steel kitchen sink', country: 'VN', targetCompanyTypes: ['distributor'] };
const file = (directory, id) => path.join(directory, 'dossiers', id + '.json');

function waitForResponse(page, method, url) {
  const pending = page.waitForResponse((response) => new URL(response.url()).pathname === url && response.request().method() === method);
  pending.catch(() => {});
  return pending;
}

async function getDossier(response) {
  const value = await response.json();
  assert.equal(response.status(), 200, JSON.stringify(value).slice(0, 480));
  assert.equal(value.ok, true);
  return value.dossier;
}

async function openPage(page, baseUrl) {
  await page.goto(baseUrl);
  await page.locator('[data-view="prospects"]').click();
  await page.locator('.prospect-table-row').first().waitFor();
}

async function withPage(baseUrl, width, check) {
  const context = await browser.newContext({ viewport: { width, height: 900 } });
  try {
    await context.route('**/*', (route) => new URL(route.request().url()).origin === baseUrl ? route.continue() : route.abort());
    const page = await context.newPage();
    page.setDefaultTimeout(4500);
    const requests = [];
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('request', (request) => {
      const url = new URL(request.url()).pathname;
      if (url.startsWith(endpoint) || url.startsWith(runEndpoint) || url === '/api/prospect-details') {
        requests.push({ url, method: request.method(), body: request.postDataJSON() });
      }
    });
    const detail = page.locator(width <= 1480 ? '#prospect-drawer-backdrop' : '#prospect-inline-detail');
    const panel = detail.locator('.js-company-dossier-body');
    const open = (companyId) => page.locator('.prospect-table-row[data-company-id="' + companyId + '"] button').click();
    await check({ page, panel, detail, open, requests });
    assert.deepEqual(errors, []);
    assert.ok(!requests.some(({ url }) => url === '/api/prospect-details'));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  } finally {
    await context.close();
  }
}

async function seed(page, run) {
  await page.addInitScript(({ key, runId }) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ version: 1, runId }));
  }, { key: lastRunKey, runId: run.id });
}

const dossierRequests = (requests) => requests.filter(({ url }) => url.startsWith(endpoint));
const action = (panel, name) => panel.getByRole('button', { name, exact: true });
const waitForVersion = (panel, revision) => panel.getByText('v' + revision, { exact: true }).waitFor();
async function assertContact(panel, dossier, type) {
  const observation = dossier.contacts.find((entry) => entry.type === type);
  assert.ok(observation);
  const displayed = panel.locator('[data-contact-id="' + observation.id + '"]');
  await displayed.getByText(observation.value, { exact: true }).waitFor();
  assert.match(await displayed.innerText(), new RegExp(observation.observedAt));
  const source = displayed.locator('details');
  await source.locator('summary').click();
  for (const id of observation.evidenceIds) {
    const record = dossier.evidenceRecords.find((item) => item.id === id);
    const evidence = source.locator('[data-evidence-id="' + id + '"]');
    await evidence.waitFor();
    if (record.retrievedAt) assert.ok((await evidence.innerText()).includes(record.retrievedAt));
  }
}

async function verifyPersistedWorkflow(width) {
  await withFixtureServer({ search: 'm21', trade: 'source_observations', authoritativeHs: true,
    budget: { maxSearchCalls: 1, maxPageRequests: 1 }, research: { failRefresh: true, failPublication: true, trace: true } },
  async ({ baseUrl, get, directory, restart }) => {
    const { run } = await get('/api/lead-discovery', body(input));
    const company = run.companies.find(({ companyName }) => companyName.startsWith('Viet Sink'));
    assert.ok(company);
    const lead = run.leads.find(({ companyId }) => companyId === company.id);
    const readOriginalBytes = () => Promise.all([fs.readFile(path.join(directory, run.id + '.json')),
      fs.readFile(path.join(directory, 'index.json'))]);
    const cookie = await registerFixtureReviewer(baseUrl);
    await get(runEndpoint + run.id + '/leads/' + lead.id, {
      ...body({ status: 'rejected', reviewNote: '原审核 <img src=x onerror=alert(1)>' }), method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: cookie }
    });
    const originalBytes = await readOriginalBytes();
    await withPage(baseUrl, width, async ({ page, panel, detail, open, requests }) => {
      await page.context().addCookies([{ name: cookie.split('=')[0], value: cookie.split('=')[1], url: baseUrl }]);
      await seed(page, run);
      await openPage(page, baseUrl);

      await page.locator('#prospect-sort-button').click();
      await page.locator('#prospect-search').fill('Viet Sink');
      await page.locator('[data-prospect-check]').first().check();
      assert.match(await page.locator('#prospect-select-count').innerText(), /1/);
      await page.locator('#prospect-search').clear();
      if (width <= 1480) {
        const trigger = page.locator('.prospect-table-row[data-company-id="' + company.id + '"] .row-detail-trigger');
        await trigger.press('Enter');
        const close = detail.locator('#close-prospect-drawer');
        await close.waitFor();
        assert.equal(await close.evaluate((element) => element === document.activeElement), true);
        await page.keyboard.press('Shift+Tab');
        assert.equal(await detail.evaluate((element) => element.contains(document.activeElement)), true);
        await page.keyboard.press('Escape');
        assert.equal(await trigger.evaluate((element) => element === document.activeElement), true);
      }
      await open(company.id);
      await panel.getByRole('heading', { name: '企业研究档案' }).waitFor();
      assert.deepEqual(dossierRequests(requests), []);

      let release;
      const gate = new Promise((resolve) => { release = resolve; });
      await page.route('**' + endpoint, async (route) => {
        try { await gate; await route.continue(); } catch { await route.abort().catch(() => {}); }
      }, { times: 1 });
      let result = waitForResponse(page, 'POST', endpoint);
      await action(panel, '研究这家公司').press('Enter');
      try {
        await panel.getByText('正在研究这家公司…').waitFor();
        assert.equal(await action(panel, '研究这家公司').isDisabled(), true);
        // Duplicate markup receives the same business-level lock.
        await page.locator('.js-company-dossier [data-dossier-action="research"]').evaluateAll((buttons) => {
          for (const button of buttons) button.click();
        });
        const review = detail.locator('.discovery-review-form[data-review-kind="lead"]');
        const note = review.locator('[name="reviewNote"]');
        await review.locator('[name="status"]').selectOption('approved');
        await note.fill('尚未保存的审核草稿');
        await note.focus();
        release();
        const first = await getDossier(await result);
        assert.equal(first.runId, run.id);
        assert.equal(first.companyId, company.id);
        assert.equal(first.version, 1);
        assert.equal(first.evidenceOrigin, 'fixture');
        await waitForVersion(panel, 1);
        assert.equal(await note.inputValue(), '尚未保存的审核草稿');
        assert.equal(await review.locator('[name="status"]').inputValue(), 'approved');
        assert.equal(await note.evaluate((element) => element === document.activeElement), true);
        assert.deepEqual(dossierRequests(requests), [{ url: endpoint, method: 'POST', body: {
          runId: run.id, companyId: company.id, refresh: false
        } }]);
        assert.deepEqual(await readOriginalBytes(), originalBytes);
        assert.deepEqual(JSON.parse(await fs.readFile(file(directory, first.id), 'utf8')), first);
        assert.ok(await panel.getByText('固定样本', { exact: true }).isVisible());
        assert.ok((await panel.innerText()).includes(first.generatedAt));
        await assertContact(panel, first, 'phone');
        await panel.getByText('生成依据', { exact: true }).click();
        await panel.getByText('原审核 <img src=x onerror=alert(1)>', { exact: true }).waitFor();
        assert.equal(await panel.locator('img').count(), 0);

        result = waitForResponse(page, 'POST', endpoint);
        await action(panel, '按当前结果获取').click();
        assert.deepEqual(await getDossier(await result), first);
        await waitForVersion(panel, 1);

        await fs.writeFile(path.join(directory, 'fail-publication'), '');
        result = waitForResponse(page, 'POST', endpoint);
        await action(panel, '重新采集').click();
        assert.equal((await result).status(), 500);
        await panel.getByText('尚未确认到本次研究结果。', { exact: true }).waitFor();
        await waitForVersion(panel, 1);
        await assert.rejects(fs.access(path.join(directory, 'fail-publication')), { code: 'ENOENT' });
        await fs.writeFile(path.join(directory, 'fail-refresh'), '');

        result = waitForResponse(page, 'POST', endpoint);
        await action(panel, '重新采集').click();
        const second = await getDossier(await result);
        assert.equal(second.version, 2);
        assert.equal(second.previousDossierId, first.id);
        assert.equal(second.resultStatus, 'partial');
        assert.deepEqual(second.contacts, first.contacts);
        assert.deepEqual(second.facts, first.facts);
        for (const id of new Set(first.contacts.flatMap(({ evidenceIds }) => evidenceIds))) {
          assert.deepEqual(second.evidenceRecords.find((record) => record.id === id), first.evidenceRecords.find((record) => record.id === id));
        }
        await waitForVersion(panel, 2);
        await panel.getByText('资料不完整', { exact: true }).waitFor();
        await assertContact(panel, second, 'phone');
        const sources = panel.getByText('来源和执行详情', { exact: true });
        await sources.click();
        const evidenceRows = second.companyEvidenceIds.map((id) => second.evidenceRecords.find((record) => record.id === id));
        const sharedUrl = evidenceRows.find(({ id, sourceUrl }) => sourceUrl &&
          evidenceRows.some((other) => other.id !== id && other.sourceUrl === sourceUrl));
        assert.ok(sharedUrl, 'expected separate evidence IDs on the same URL');
        for (const record of evidenceRows.filter(({ sourceUrl }) => sourceUrl === sharedUrl.sourceUrl)) {
          await panel.locator('[data-evidence-id="' + record.id + '"]:visible').last().waitFor();
        }
        const actionsFit = await panel.locator('[data-dossier-action]').evaluateAll((buttons) =>
          buttons.every((button) => button.offsetWidth >= 55 && button.offsetHeight >= 38));
        assert.equal(actionsFit, true, '档案按钮在当前视口应有完整文本与触控面积');
        await panel.getByRole('heading', { name: '企业研究档案' }).scrollIntoViewIfNeeded();
        await page.screenshot({ path: path.join(screenshots, width + '-dossier.png') });

        result = waitForResponse(page, 'GET', endpoint + '/' + first.id);
        await action(panel, '查看上一版').click();
        assert.deepEqual(await getDossier(await result), first);
        await waitForVersion(panel, 1);
        result = waitForResponse(page, 'GET', endpoint + '/' + second.id);
        await action(panel, '返回已知新版').click();
        assert.deepEqual(await getDossier(await result), second);
        await waitForVersion(panel, 2);
        assert.deepEqual(JSON.parse(await fs.readFile(file(directory, second.id), 'utf8')), second);
        assert.deepEqual(await readOriginalBytes(), originalBytes);

        await restart();
        await page.route('**' + endpoint + '/' + second.id, (route) => route.fulfill({ status: 500,
          json: { ok: false, code: 'DOSSIER_STORAGE_ERROR' } }), { times: 1 });
        result = waitForResponse(page, 'GET', endpoint + '/' + second.id);
        await openPage(page, baseUrl);
        assert.equal((await result).status(), 500);
        result = waitForResponse(page, 'GET', endpoint + '/' + second.id);
        await page.getByRole('button', { name: '重新读取上次档案' }).click();
        assert.deepEqual(await getDossier(await result), second);
        if (width <= 1480) {
          await page.getByRole('button', { name: '打开上次档案' }).waitFor();
          assert.ok(!(await detail.isVisible()));
          await page.getByRole('button', { name: '打开上次档案' }).click();
        }
        await waitForVersion(panel, 2);
        assert.ok((await panel.innerText()).includes(second.generatedAt));
        assert.deepEqual(await readOriginalBytes(), originalBytes);
        assert.equal(requests.filter(({ method }) => method === 'PATCH').length, 0);
        assert.equal(dossierRequests(requests).filter(({ method }) => method === 'POST').length, 4);
        assert.equal(dossierRequests(requests).filter(({ method }) => method === 'GET').length, 4);
        const pointer = await page.evaluate((key) => JSON.parse(localStorage.getItem(key)), pointersKey);
        assert.equal(pointer.lastAdopted.companyId, company.id);
        assert.equal(pointer.scopes[0].viewed.dossierId, second.id);
        console.log(JSON.stringify({ width, runId: run.id, companyId: company.id, versions: [first, second].map(({ id, version, generatedAt, resultStatus }) =>
          ({ id, version, generatedAt, resultStatus })), retainedContacts: second.contacts, sharedSourceUrl: sharedUrl.sourceUrl,
          post: 4, get: 4, patch: 0, oldDetail: 0, persisted: true, unchangedRunAndIndex: true }));
      } finally {
        release();
      }
    });
  });
}

async function deferResponse(page, routePath, action) {
  let accept, reject, release;
  const received = new Promise((resolve, fail) => { accept = resolve; reject = fail; });
  received.catch(() => {});
  const gate = new Promise((resolve) => { release = resolve; });
  await page.route('**' + routePath, async (route) => {
    try {
      const response = await route.fetch();
      accept(response);
      await gate;
      await route.fulfill({ response });
    } catch (error) {
      reject(error);
      await route.abort().catch(() => {});
    }
  }, { times: 1 });
  await action();
  return { response: await received, release };
}

async function verifyOwnershipAndSources() {
  await withFixtureServer({ search: 'm21', trade: 'm22_observations', authoritativeHs: true,
    budget: { maxSearchCalls: 1, maxPageRequests: 1 } }, async ({ baseUrl, get }) => {
    const { run } = await get('/api/lead-discovery', body(input));
    const a = run.companies.find(({ companyName }) => companyName.startsWith('Viet Sink'));
    const b = run.companies.find(({ companyName }) => companyName === 'Shared Source Importer Ltd');
    assert.ok(a && b);
    const cookie = await registerFixtureReviewer(baseUrl);
    await withPage(baseUrl, 1440, async ({ page, panel, detail, open, requests }) => {
      await page.context().addCookies([{ name: cookie.split('=')[0], value: cookie.split('=')[1], url: baseUrl }]);
      await seed(page, run);
      await openPage(page, baseUrl);
      await page.locator('#prospect-select-all').check();
      const count = run.leads.length;
      assert.match(await page.locator('#prospect-select-count').innerText(), new RegExp('已选 ' + count + ' 项'));
      const close = () => page.locator('#close-prospect-drawer').click();
      const untilReady = () => detail.getByText('审核已保存并回读。', { exact: true }).waitFor();
      async function review(company, status, reviewNote) {
        const route = runEndpoint + run.id + '/leads/' + run.leads.find(({ companyId }) => companyId === company.id).id;
        const patched = waitForResponse(page, 'PATCH', route);
        const form = detail.locator('[data-review-kind="lead"]');
        await form.locator('[name="status"]').selectOption(status);
        await form.locator('[name="reviewNote"]').fill(reviewNote);
        await form.getByRole('button', { name: '保存审核' }).click();
        const response = await patched;
        assert.ok(response.ok());
        assert.deepEqual(response.request().postDataJSON(), { status, reviewNote });
        await untilReady();
      }
      await open(a.id);
      await review(a, 'rejected', '审核发生在研究之前');
      assert.deepEqual(dossierRequests(requests), []);
      assert.match(await page.locator('#prospect-select-count').innerText(), new RegExp('已选 ' + count + ' 项'));

      let result = waitForResponse(page, 'POST', endpoint);
      const first = await deferResponse(page, endpoint, () => action(panel, '研究这家公司').click());
      try {
        assert.equal((await first.response.json()).dossier.companyId, a.id);
        await close();
        await open(b.id);
        const bResponse = page.waitForResponse((response) => response.url().endsWith(endpoint) && response.request().postDataJSON()?.companyId === b.id);
        await action(panel, '研究这家公司').click();
        const tradeDossier = await getDossier(await bResponse);
        assert.equal(tradeDossier.companyId, b.id);
        await waitForVersion(panel, 1);
        await panel.getByText('来源和执行详情', { exact: true }).click();
        const records = tradeDossier.evidenceRecords.filter(({ sourceType }) => sourceType === 'trade_data');
        const unlinked = records.find(({ sourceUrl }) => sourceUrl === null);
        assert.equal(unlinked.sourceRecordId, 'row-unlinked');
        const card = panel.locator('[data-evidence-id="' + unlinked.id + '"]:visible').last();
        assert.ok((await card.innerText()).includes(unlinked.sourceRecordId));
        assert.ok((await card.innerText()).includes(unlinked.eventAt));
        assert.ok((await card.innerText()).includes(unlinked.retrievedAt));
        assert.equal(await card.locator('a').count(), 0);
        const matchingUrl = records.filter(({ sourceUrl }) => sourceUrl?.endsWith('/observations'));
        assert.deepEqual(new Set(matchingUrl.map(({ sourceRecordId }) => sourceRecordId)), new Set(['row-1', 'row-2']));
        for (const record of matchingUrl) {
          const source = panel.locator('[data-evidence-id="' + record.id + '"]:visible').last();
          assert.ok((await source.innerText()).includes(record.eventAt));
        }
        await page.screenshot({ path: path.join(screenshots, '1440-trade-sources.png') });
        await close();
        await open(a.id);
        assert.equal(await action(panel, '研究这家公司').isDisabled(), true);
        const aFinished = page.waitForResponse((response) => response.url().endsWith(endpoint) && response.request().postDataJSON()?.companyId === a.id);
        first.release();
        const a1 = await getDossier(await aFinished);
        assert.deepEqual(await getDossier(await result), tradeDossier);
        await action(panel, '研究这家公司').waitFor();
        await page.waitForFunction(() => !document.querySelector('#prospect-drawer-backdrop [data-dossier-action="research"]').disabled);
        assert.equal(await panel.getByText('v1', { exact: true }).count(), 0);
        const pointer = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), pointersKey);
        assert.equal((await pointer()).lastAdopted.companyId, b.id);
        assert.equal(dossierRequests(requests).length, 2);

        result = waitForResponse(page, 'POST', endpoint);
        await action(panel, '研究这家公司').click();
        assert.deepEqual(await getDossier(await result), a1);
        await waitForVersion(panel, 1);

        result = waitForResponse(page, 'POST', endpoint);
        const pending = await deferResponse(page, endpoint, () => action(panel, '重新采集').click());
        try {
          const a2 = (await pending.response.json()).dossier;
          assert.equal(a2.version, 2);
          assert.equal(a2.sourceSnapshot.leads[0].reviewStatus, 'rejected');
          await review(a, 'approved', '研究响应回来之前更新');
          pending.release();
          assert.deepEqual(await getDossier(await result), a2);
          await panel.getByText('发现结果已更新。该档案保留生成时的发现快照。', { exact: true }).waitFor();
          await waitForVersion(panel, 1);
          assert.equal((await pointer()).scopes.find((entry) => entry.companyId === a.id).viewed.dossierId, a1.id);
          assert.equal(await detail.locator('[data-review-kind="lead"] [name="reviewNote"]').inputValue(), '研究响应回来之前更新');

          result = waitForResponse(page, 'POST', endpoint);
          await action(panel, '按当前结果获取').click();
          const a3 = await getDossier(await result);
          assert.equal(a3.version, 3);
          assert.equal(a3.sourceSnapshot.leads[0].reviewStatus, 'approved');
          assert.equal(a3.sourceSnapshot.leads[0].reviewNote, '研究响应回来之前更新');
          await waitForVersion(panel, 3);

          for (const [respond, message] of [
            [(route) => route.fulfill({ status: 429, headers: { 'Retry-After': '7' }, json: { ok: false, code: 'RESEARCH_RATE_LIMITED' } }),
              '研究请求过于频繁，请在 7 秒后重试。'],
            [(route) => route.fulfill({ status: 200, body: 'broken json' }), '服务返回的档案无法读取或与请求不符。'],
            [(route) => route.abort(), '尚未确认到本次研究结果。'],
            [(route) => route.fulfill({ status: 200, json: { ok: true, dossier: tradeDossier } }), '服务返回的档案无法读取或与请求不符。']
          ]) {
            await page.route('**' + endpoint, respond, { times: 1 });
            const prior = dossierRequests(requests).length;
            await action(panel, '重新采集').click();
            await panel.getByText(message, { exact: true }).waitFor();
            await waitForVersion(panel, 3);
            assert.equal((await pointer()).scopes.find((entry) => entry.companyId === a.id).viewed.dossierId, a3.id);
            assert.equal(dossierRequests(requests).length, prior + 1);
          }

          await page.route('**' + endpoint + '/' + a2.id, (route) => route.abort(), { times: 1 });
          await action(panel, '查看上一版').click();
          await panel.getByText('暂未能读取该档案。', { exact: true }).waitFor();
          await waitForVersion(panel, 3);
          result = waitForResponse(page, 'GET', endpoint + '/' + a2.id);
          await action(panel, '重新读取档案').click();
          assert.deepEqual(await getDossier(await result), a2);
          await waitForVersion(panel, 2);
          await panel.getByText('生成依据', { exact: true }).click();
          await panel.getByText('审核发生在研究之前', { exact: true }).waitFor();
          assert.equal((await pointer()).scopes.find((entry) => entry.companyId === a.id).newestKnown.dossierId, a3.id);

          await close();
          const restoreResponse = waitForResponse(page, 'GET', endpoint + '/' + a2.id);
          const lateRestore = await deferResponse(page, endpoint + '/' + a2.id, () => openPage(page, baseUrl));
          try {
            await open(b.id);
            // Inject only the read response used to exercise rendering of malformed source URLs and literal markup.
            const injected = structuredClone(tradeDossier);
            const literal = '<img src=x onerror="window.m22Executed=true">';
            injected.identityProfile.names.unshift(literal);
            injected.resultStatus = 'complete';
            injected.scopeAssessment.product = { status: 'mismatched', reasonCodes: ['PRODUCT_TEXT_MISMATCH'],
              evidenceIds: [matchingUrl[0].id] };
            const injectedSource = injected.evidenceRecords.find(({ id }) => id === unlinked.id);
            injectedSource.excerpt = literal;
            injectedSource.sourceUrl = 'https://user:password@example.test/credential';
            const cases = ['sales@source.example', 'SALES@SOURCE.EXAMPLE', 'sales@source.example'];
            const times = ['2025-06-08T08:09:10Z', null, '2025-06-08T08:09:10Z'];
            injected.contacts.push(...cases.map((value, index) => ({
              id: 'fixture-contact-' + index, type: 'email', value, status: 'observed', observedAt: times[index],
              evidenceIds: [index === 2 ? matchingUrl[0].id : unlinked.id]
            })));
            await page.route('**' + endpoint + '/' + injected.id, (route) =>
              route.fulfill({ status: 200, json: { ok: true, dossier: injected } }), { times: 1 });
            const bRead = waitForResponse(page, 'GET', endpoint + '/' + tradeDossier.id);
            await action(panel, '查看已保存档案').click();
            assert.deepEqual(await getDossier(await bRead), injected);
            await waitForVersion(panel, 1);
            lateRestore.release();
            assert.deepEqual(await getDossier(await restoreResponse), a2);
            await panel.getByText(literal, { exact: true }).first().waitFor();
            await panel.getByText('核心资料齐全', { exact: true }).waitFor();
            await panel.getByText('商品范围 · 不符', { exact: false }).waitFor();
            assert.equal(await panel.locator('img').count(), 0);
            assert.equal(await page.evaluate(() => window.m22Executed), undefined);
            for (const [index, value] of cases.entries()) {
              const observation = panel.locator('[data-contact-id="fixture-contact-' + index + '"]');
              await observation.getByText(value, { exact: true }).waitFor();
              assert.ok((await observation.innerText()).includes(times[index] ?? '未知'));
              await observation.locator('summary').click();
              const id = injected.contacts.find(({ id }) => id === 'fixture-contact-' + index).evidenceIds[0];
              const source = observation.locator('[data-evidence-id="' + id + '"]');
              await source.waitFor();
              if (id === unlinked.id) {
                assert.equal(await source.locator('a').count(), 0);
                await source.getByText(literal, { exact: true }).waitFor();
              }
            }
            assert.equal((await pointer()).lastAdopted.companyId, b.id);
            assert.deepEqual(dossierRequests(requests).slice(-2).map(({ method }) => method), ['GET', 'GET']);
          } finally {
            lateRestore.release();
          }
          console.log(JSON.stringify({ width: 1440, ownership: 'A → B → A and late recovery', review: ['rejected', 'approved'],
            noUrlTrade: { id: unlinked.id, sourceRecordId: unlinked.sourceRecordId, eventAt: unlinked.eventAt, retrievedAt: unlinked.retrievedAt },
            counts: Object.fromEntries(['POST', 'GET'].map((method) => [method, dossierRequests(requests).filter((item) => item.method === method).length])),
            patch: requests.filter(({ method }) => method === 'PATCH').length, oldDetail: 0 }));
        } finally {
          pending.release();
        }
      } finally {
        first.release();
      }
    });
  });
}

async function verifyDraftDuringStartupRead() {
  await withFixtureServer({ search: 'm21', budget: { maxSearchCalls: 1, maxPageRequests: 1 } }, async ({ baseUrl, get }) => {
    const { run } = await get('/api/lead-discovery', body(input));
    const cookie = await registerFixtureReviewer(baseUrl);
    await withPage(baseUrl, 1560, async ({ page, panel, detail, requests }) => {
      await page.context().addCookies([{ name: cookie.split('=')[0], value: cookie.split('=')[1], url: baseUrl }]);
      await seed(page, run);
      await openPage(page, baseUrl);
      const posted = waitForResponse(page, 'POST', endpoint);
      await action(panel, '研究这家公司').click();
      const saved = await getDossier(await posted);
      await waitForVersion(panel, 1);
      const url = endpoint + '/' + saved.id;

      const restoreResponse = waitForResponse(page, 'GET', url);
      const pending = await deferResponse(page, url, () => openPage(page, baseUrl));
      try {
        const review = detail.locator('[data-review-kind="lead"]');
        const note = review.locator('[name="reviewNote"]');
        const status = review.locator('[name="status"]');
        await status.selectOption('rejected');
        await note.fill('网页恢复期间输入的草稿');
        await note.focus();
        pending.release();
        assert.deepEqual(await getDossier(await restoreResponse), saved);
        await action(panel, '查看已保存档案').waitFor();
        assert.equal(await note.inputValue(), '网页恢复期间输入的草稿');
        assert.equal(await note.evaluate((element) => element === document.activeElement), true);

        const readResponse = waitForResponse(page, 'GET', url);
        const read = await deferResponse(page, url, () => action(panel, '查看已保存档案').click());
        try {
          await note.focus();
          read.release();
          assert.deepEqual(await getDossier(await readResponse), saved);
          await waitForVersion(panel, 1);
          assert.equal(await note.inputValue(), '网页恢复期间输入的草稿');
          assert.equal(await status.inputValue(), 'rejected');
          assert.equal(await note.evaluate((element) => element === document.activeElement), true);
        } finally {
          read.release();
        }
        assert.deepEqual(dossierRequests(requests).map(({ method }) => method), ['POST', 'GET', 'GET']);
        assert.equal(requests.filter(({ method }) => method === 'PATCH').length, 0);
        console.log(JSON.stringify({ width: 1560, startupReadDeferred: true, draftAndFocusPreserved: true, post: 1, get: 2, patch: 0, oldDetail: 0 }));
      } finally {
        pending.release();
      }
    });
  });
}

async function verifyCrossTabPointers() {
  await withFixtureServer({ search: 'm21', trade: 'm22_observations',
    budget: { maxSearchCalls: 1, maxPageRequests: 1 } }, async ({ baseUrl, get }) => {
    const { run } = await get('/api/lead-discovery', body(input));
    const a = run.companies.find(({ companyName }) => companyName.startsWith('Viet Sink'));
    const b = run.companies.find(({ companyName }) => companyName === 'Shared Source Importer Ltd');
    assert.ok(a && b);

    await withPage(baseUrl, 1560, async ({ page: fresh, panel, open, requests }) => {
      await seed(fresh, run);
      await openPage(fresh, baseUrl);
      await open(a.id);
      let response = waitForResponse(fresh, 'POST', endpoint);
      await action(panel, '研究这家公司').click();
      const v1 = await getDossier(await response);
      assert.equal(v1.companyId, a.id);
      await waitForVersion(panel, 1);

      const stale = await fresh.context().newPage();
      stale.setDefaultTimeout(4500);
      const oldPanel = stale.locator('#prospect-inline-detail .js-company-dossier-body');
      const oldCalls = [];
      const oldErrors = [];
      stale.on('pageerror', (error) => oldErrors.push(error.message));
      stale.on('request', (request) => {
        const url = new URL(request.url()).pathname;
        if (url.startsWith(endpoint) || url === '/api/prospect-details') oldCalls.push([request.method(), url]);
      });
      const oldOpen = (id) => stale.locator('.prospect-table-row[data-company-id="' + id + '"] button').click();
      const pointers = () => stale.evaluate((key) => JSON.parse(localStorage.getItem(key)), pointersKey);
      const pointerVersion = ({ id, version }) => ({ dossierId: id, version });
      const url = (dossier) => endpoint + '/' + dossier.id;
      const scopeFor = (value, company) => value.scopes.find(({ runId, companyId, evidenceOrigin }) =>
        runId === run.id && companyId === company.id && evidenceOrigin === 'fixture');

      // Leave the second page holding its initial v1 pointer and an enabled read action.
      await stale.route('**' + url(v1), (route) => route.fulfill({ status: 500, json: { ok: false } }), { times: 1 });
      await openPage(stale, baseUrl);
      await stale.getByRole('button', { name: '重新读取上次档案' }).waitFor();
      await oldOpen(a.id);
      await action(oldPanel, '查看已保存档案').waitFor();
      assert.deepEqual(scopeFor(await pointers(), a).viewed, pointerVersion(v1));

      response = waitForResponse(fresh, 'POST', endpoint);
      await action(panel, '重新采集').click();
      const v2 = await getDossier(await response);
      assert.equal(v2.previousDossierId, v1.id);
      await waitForVersion(panel, 2);
      await open(b.id);
      response = waitForResponse(fresh, 'POST', endpoint);
      await action(panel, '研究这家公司').click();
      const other = await getDossier(await response);
      assert.equal(other.companyId, b.id);
      await waitForVersion(panel, 1);
      const before = await pointers();
      assert.deepEqual(scopeFor(before, a).newestKnown, pointerVersion(v2));
      assert.deepEqual(scopeFor(before, b).viewed, pointerVersion(other));
      assert.equal(before.lastAdopted.companyId, b.id);

      response = waitForResponse(stale, 'GET', url(v1));
      await action(oldPanel, '查看已保存档案').click();
      assert.deepEqual(await getDossier(await response), v1);
      await waitForVersion(oldPanel, 1);
      const after = await pointers();
      console.log(JSON.stringify({ width: 1560, crossTab: 'after stale GET', adopted: after.lastAdopted,
        scopes: after.scopes }));
      assert.equal(after.lastAdopted.companyId, a.id);
      assert.deepEqual(scopeFor(after, a).viewed, pointerVersion(v1));
      assert.deepEqual(scopeFor(after, a).newestKnown, pointerVersion(v2));
      assert.deepEqual(scopeFor(after, b), scopeFor(before, b));
      assert.deepEqual(after.scopes.map(({ companyId }) => companyId), [a.id, b.id]);

      response = waitForResponse(stale, 'GET', url(v2));
      await action(oldPanel, '返回已知新版').click();
      assert.deepEqual(await getDossier(await response), v2);
      await waitForVersion(oldPanel, 2);
      await oldOpen(b.id);
      response = waitForResponse(stale, 'GET', url(other));
      await action(oldPanel, '查看已保存档案').click();
      assert.deepEqual(await getDossier(await response), other);
      await waitForVersion(oldPanel, 1);
      assert.deepEqual(dossierRequests(requests).map(({ method }) => method), ['POST', 'POST', 'POST']);
      assert.deepEqual(oldCalls, [['GET', url(v1)], ['GET', url(v1)], ['GET', url(v2)], ['GET', url(other)]]);
      assert.deepEqual(oldErrors, []);
      assert.equal(await stale.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
      console.log(JSON.stringify({ width: 1560, crossTab: 'both saved scopes readable', firstTabPost: 3, secondTabGet: 4, secondTabPost: 0 }));
    });
  });
}

async function verifyKnownVersionAfterWriteFailure({ missingNewest = false } = {}) {
  await withFixtureServer({ search: 'm21', trade: 'm22_observations',
    budget: { maxSearchCalls: 1, maxPageRequests: 1 } }, async ({ baseUrl, get }) => {
    const { run } = await get('/api/lead-discovery', body(input));
    const a = run.companies.find(({ companyName }) => companyName.startsWith('Viet Sink'));
    const b = run.companies.find(({ companyName }) => companyName === 'Shared Source Importer Ltd');
    assert.ok(a && b);

    await withPage(baseUrl, 1560, async ({ page, panel, open, requests }) => {
      await seed(page, run);
      await openPage(page, baseUrl);
      await open(a.id);
      let pending = waitForResponse(page, 'POST', endpoint);
      await action(panel, '研究这家公司').click();
      const v1 = await getDossier(await pending);
      assert.equal(v1.companyId, a.id);
      await waitForVersion(panel, 1);

      const restoreWrites = await page.evaluateHandle((key) => {
        const write = Storage.prototype.setItem;
        Storage.prototype.setItem = function (name, value) {
          if (name === key) throw new DOMException('fixture write failure', 'QuotaExceededError');
          return write.call(this, name, value);
        };
        return () => { Storage.prototype.setItem = write; };
      }, pointersKey);

      pending = waitForResponse(page, 'POST', endpoint);
      await action(panel, '重新采集').click();
      const v2 = await getDossier(await pending);
      assert.equal(v2.previousDossierId, v1.id);
      await waitForVersion(panel, 2);
      let v3;
      if (missingNewest) {
        pending = waitForResponse(page, 'POST', endpoint);
        await action(panel, '重新采集').click();
        v3 = await getDossier(await pending);
        assert.equal(v3.previousDossierId, v2.id);
        await waitForVersion(panel, 3);
      }
      const previous = v3 ? v2 : v1;
      pending = waitForResponse(page, 'GET', endpoint + '/' + previous.id);
      await action(panel, '查看上一版').click();
      assert.deepEqual(await getDossier(await pending), previous);
      await waitForVersion(panel, previous.version);
      assert.equal(await action(panel, '返回已知新版').getAttribute('data-dossier-id'), (v3 ?? v2).id);
      await page.getByText('本浏览器暂不能自动恢复已保存档案。', { exact: true }).waitFor();

      const peer = await page.context().newPage();
      await openPage(peer, baseUrl);
      const peerPanel = peer.locator('#prospect-inline-detail .js-company-dossier-body');
      await waitForVersion(peerPanel, 1);
      await peer.locator('.prospect-table-row[data-company-id="' + b.id + '"] button').click();
      pending = waitForResponse(peer, 'POST', endpoint);
      await action(peerPanel, '研究这家公司').click();
      const b1 = await getDossier(await pending);
      assert.equal(b1.companyId, b.id);
      await waitForVersion(peerPanel, 1);
      await restoreWrites.evaluate((restore) => restore());
      await restoreWrites.dispose();

      await open(b.id);
      pending = waitForResponse(page, 'POST', endpoint);
      await action(panel, '研究这家公司').click();
      assert.deepEqual(await getDossier(await pending), b1);
      await waitForVersion(panel, 1);
      await page.getByText('本浏览器暂不能自动恢复已保存档案。', { exact: true }).waitFor({ state: 'hidden' });
      const readStorage = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), pointersKey);
      const before = await readStorage();
      assert.equal(before.lastAdopted.companyId, b.id);
      assert.equal(before.scopes.find(({ companyId }) => companyId === a.id).newestKnown.dossierId, v1.id);

      const beforeSwitch = dossierRequests(requests).length;
      await open(a.id);
      await waitForVersion(panel, previous.version);
      assert.equal(dossierRequests(requests).length, beforeSwitch);
      assert.deepEqual(await readStorage(), before);
      if (v3) {
        const missingUrl = endpoint + '/' + v3.id;
        await page.route('**' + missingUrl, (route) =>
          route.fulfill({ status: 404, json: { ok: false, code: 'DOSSIER_NOT_FOUND' } }), { times: 1 });
        pending = waitForResponse(page, 'GET', missingUrl);
        const newest = action(panel, '返回已知新版');
        assert.equal(await newest.getAttribute('data-dossier-id'), v3.id);
        await newest.click();
        assert.equal((await pending).status(), 404);
        await panel.getByText('找不到该已保存档案。', { exact: true }).waitFor();
        await waitForVersion(panel, 2);
        assert.deepEqual(await readStorage(), before);

        pending = waitForResponse(page, 'GET', endpoint + '/' + v1.id);
        await action(panel, '查看上一版').click();
        assert.deepEqual(await getDossier(await pending), v1);
        await waitForVersion(panel, 1);
      }
      const newest = action(panel, '返回已知新版');
      assert.equal(await newest.getAttribute('data-dossier-id'), v2.id);
      pending = waitForResponse(page, 'GET', endpoint + '/' + v2.id);
      await newest.click();
      assert.deepEqual(await getDossier(await pending), v2);
      await waitForVersion(panel, 2);
      const reads = v3 ? [v3, v1, v2] : [v2];
      assert.deepEqual(dossierRequests(requests).slice(beforeSwitch).map(({ method, url }) => [method, url]),
        reads.map(({ id }) => ['GET', endpoint + '/' + id]));
      const saved = await readStorage();
      assert.equal(saved.scopes.find(({ companyId }) => companyId === a.id).newestKnown.dossierId, v2.id);
      assert.equal(saved.scopes.find(({ companyId }) => companyId === b.id).viewed.dossierId, b1.id);
      console.log(JSON.stringify({ width: 1560, scenario: v3 ? 'R1-A 404 fallback' : 'R1-A', runId: run.id,
        a1: v1.id, a2: v2.id, missing: v3?.id, b1: b1.id,
        writeFailure: true, switchesSentRequests: 0, returnMethod: 'GET' }));
    });
  });
}

try {
  for (const width of (process.env.RECON_DOSSIER_WIDTH ? [Number(process.env.RECON_DOSSIER_WIDTH)] : [390, 1440, 1560])) {
    await verifyPersistedWorkflow(width);
  }
  if (!process.env.RECON_DOSSIER_WIDTH || process.env.RECON_DOSSIER_WIDTH === '1440') await verifyOwnershipAndSources();
  if (!process.env.RECON_DOSSIER_WIDTH || process.env.RECON_DOSSIER_WIDTH === '1560') {
    await verifyDraftDuringStartupRead();
    await verifyCrossTabPointers();
    await verifyKnownVersionAfterWriteFailure();
    await verifyKnownVersionAfterWriteFailure({ missingNewest: true });
  }
} finally {
  await browser.close();
}
