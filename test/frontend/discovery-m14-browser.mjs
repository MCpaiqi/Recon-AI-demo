import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { lastDiscoveryKey } from '../../public/discovery-controller.js';
import { JsonLeadRepository } from '../../src/lead-discovery/storage/json-lead-repository.js';
import { createEvidence } from '../../src/evidence/evidence-record.js';

const postPath = '/api/lead-discovery';
const runPath = (id) => postPath + '/runs/' + id;
const formFor = (page, kind) => page.locator(`[data-review-kind="${kind}"]`);
const summary = (page) => page.locator('#discovery-summary');

async function showRunDetails(page, id) {
  const runId = summary(page).getByText(id, { exact: true });
  await runId.waitFor({ state: 'attached' });
  if (!await runId.isVisible()) await summary(page).getByText('运行详情', { exact: true }).click();
  await runId.waitFor();
}
const status = (page) => page.locator('#prospect-run-status');
const submit = (page) => page.locator('#prospect-form button[type="submit"]');
const getPath = (request) => new URL(request.url()).pathname;
function responseFor(page, route, method = 'GET') {
  const pending = page.waitForResponse((response) =>
    getPath(response.request()) === route && response.request().method() === method);
  // The UI action can fail before the response is awaited.
  pending.catch(() => {});
  return pending;
}
const rowFor = (page, id) => page.locator('.prospect-table-row').and(page.locator(`[data-lead-id="${id}"]`));

function deferred() {
  let release;
  const promise = new Promise((resolve) => { release = resolve; });
  return { promise, release };
}

async function signIn(page, register = false) {
  if (await page.locator('#profile-modal').isHidden()) await page.locator('#top-profile').click();
  if (register) await page.locator('[data-auth-view="register"]').click();
  const form = page.locator(register ? '#register-form' : '#login-form');
  if (register) await form.locator('[name="name"]').fill('Browser fixture reviewer');
  await form.locator('[name="email"]').fill('browser@example.test');
  await form.locator('[name="password"]').fill('fixture-password-123');
  await form.locator('button[type="submit"]').click();
  await page.locator('#profile-modal').waitFor({ state: 'hidden' });
}

async function assertPointer(page, runId) {
  const value = await page.evaluate((key) => localStorage.getItem(key), lastDiscoveryKey);
  assert.deepEqual(JSON.parse(value), { version: 1, runId });
}

async function saveThroughUi(page, form, route, reviewStatus, reviewNote, expectedGet = 200) {
  const patch = responseFor(page, route, 'PATCH');
  const read = expectedGet && responseFor(page, route.split(/\/(?:hs|leads)\//)[0]);
  await form.locator('[name="status"]').selectOption(reviewStatus);
  await form.locator('[name="reviewNote"]').fill(reviewNote);
  await form.getByRole('button', { name: '保存审核' }).click();
  const response = await patch;
  assert.deepEqual(response.request().postDataJSON(), { status: reviewStatus, reviewNote });
  if (!read) return response;
  assert.equal(response.status(), 200, response.ok() ? undefined : await response.text());
  const reread = await read;
  assert.equal(reread.status(), expectedGet);
  const { run } = await response.json();
  if (reread.ok()) assert.deepEqual((await reread.json()).run, run);
  await page.locator('.discovery-review-feedback:visible').last()
    .getByText(expectedGet === 200 ? '审核已保存并回读。' : '审核已保存，回读暂未完成。').waitFor();
  return run;
}

export async function assertReviewWorkflow(page, { directory, get, restart }, submitDiscovery, width) {
  const requests = [];
  page.on('request', (req) => {
    if (getPath(req).startsWith(postPath)) requests.push([req.method(), getPath(req)]);
  });
  const pending = responseFor(page, postPath, 'POST');
  await submitDiscovery(page);
  const { run: original } = await (await pending).json();
  assert.equal(original.resultStatus, 'partial');
  const route = runPath(original.id);
  const hsIndex = original.hsCodes.findIndex((item) => item.globalHsCode && item.countryHsCode);
  assert.ok(hsIndex >= 0);
  const hsForm = formFor(page, 'hs').and(page.locator(`[data-candidate-index="${hsIndex}"]`));
  const hsRoute = route + '/hs/' + hsIndex;
  const lead = original.leads.find(({ qualificationTier }) => qualificationTier === 'probable');
  assert.ok(lead, 'Fixture must include a probable Lead: ' + JSON.stringify(original.leads.map(({ qualificationTier }) => qualificationTier)));
  const row = rowFor(page, lead.id);
  const detail = page.locator(width > 1480 ? '#prospect-inline-detail' : '#prospect-drawer-backdrop [role="dialog"]');
  const leadForm = detail.locator('[data-review-kind="lead"]');
  const leadRoute = route + '/leads/' + lead.id;
  const openLead = async () => {
    await row.locator('button').click();
    await leadForm.and(page.locator(`[data-lead-id="${lead.id}"]`)).waitFor();
  };
  const closeDrawer = async () => {
    if (width <= 1480) await page.locator('#close-prospect-drawer').click();
  };
  const log = page.locator('#discovery-query-log');
  await log.locator('summary').click();
  await log.getByText(/搜索 1 \/ 1/).waitFor();
  const logBefore = await log.innerText();

  const hsDisclosure = page.locator('.keyword-disclosure').first();
  await hsDisclosure.locator(':scope > summary').click();
  await hsForm.getByRole('button', { name: '登录后审核' }).waitFor();
  assert.equal(await hsForm.getByRole('button', { name: '保存审核' }).isDisabled(), true);
  await hsForm.getByRole('button', { name: '登录后审核' }).click();
  await signIn(page, true);
  assert.equal(requests.filter(([method]) => method === 'PATCH').length, 0);

  const maliciousNote = '<img src=x onerror="window.fixtureNoteExecuted=true">';
  const confirmed = await saveThroughUi(page, hsForm, hsRoute, 'confirmed', maliciousNote);
  assert.equal(confirmed.hsCodes[hsIndex].reviewNote, maliciousNote);
  assert.equal(confirmed.evidenceRecords.find(({ id }) => id === confirmed.evidenceLinks.hs.at(-1).evidenceRecordId).origin, 'user');
  assert.equal(await hsForm.locator('.review-saved-note').innerText(), maliciousNote);
  assert.equal(await hsForm.locator('img').count(), 0);
  assert.equal(await page.evaluate(() => Boolean(window.fixtureNoteExecuted)), false);
  const rejected = await saveThroughUi(page, hsForm, hsRoute, 'rejected', 'Recheck tariff');
  assert.equal(rejected.hsCodes[hsIndex].reviewStatus, 'rejected');

  const reloadResult = async () => {
    const count = requests.length;
    const recovered = responseFor(page, route);
    await page.reload();
    await page.locator('[data-view="prospects"]').click();
    const run = (await (await recovered).json()).run;
    await status(page).getByText('已恢复最近已保存结果。').waitFor();
    assert.deepEqual(requests.slice(count), [['GET', route]]);
    await assertPointer(page, original.id);
    return run;
  };
  assert.deepEqual(await reloadResult(), rejected);
  await hsForm.locator('.review-current').getByText('已人工拒绝', { exact: true }).waitFor();
  const proposed = await saveThroughUi(page, hsForm, hsRoute, 'proposed', 'Needs confirmation');
  assert.equal(proposed.hsCodes[hsIndex].reviewStatus, 'proposed');
  assert.equal(proposed.hsEvidence.length, original.hsEvidence.length + 3);

  await row.locator('input').check();
  await page.locator('#prospect-sort-button').click();
  assert.equal(await row.locator('input').isChecked(), true);
  await openLead();
  const noGet = async (route) => route.fulfill({ status: 503, json: { ok: false, error: 'fixture read unavailable' } });
  await page.route('**' + route, noGet, { times: 1 });
  const reviewed = await saveThroughUi(page, leadForm, leadRoute, 'approved', 'Qualified for manual follow-up', 503);
  const savedLead = reviewed.leads.find(({ id }) => id === lead.id);
  assert.equal(savedLead.reviewStatus, 'approved');
  assert.equal(savedLead.qualificationTier, lead.qualificationTier);
  assert.deepEqual(savedLead.scoreBreakdown, lead.scoreBreakdown);
  assert.equal(savedLead.leadScore, lead.leadScore);
  assert.equal(await leadForm.getByRole('button', { name: '保存审核' }).isDisabled(), true);
  const countBeforeRead = requests.length;
  await detail.getByRole('button', { name: '重新读取结果' }).click();
  await detail.getByText('已读取服务端当前状态。', { exact: true }).waitFor();
  assert.deepEqual(requests.slice(countBeforeRead), [['GET', route]]);
  assert.equal((await get(route)).run.hsEvidence.length, proposed.hsEvidence.length);
  await row.getByText(/人工通过/).waitFor({ state: 'attached' });

  await page.context().clearCookies();
  const unauthenticated = await saveThroughUi(page, leadForm, leadRoute, 'rejected', 'Expired session', 0);
  assert.equal(unauthenticated.status(), 401);
  await page.locator('#login-form').waitFor();
  await leadForm.locator('.review-current').getByText('人工通过', { exact: true }).waitFor({ state: 'attached' });
  const writes = requests.filter(([method]) => method === 'PATCH').length;
  await signIn(page);
  await detail.getByText('已读取服务端当前状态。', { exact: true }).waitFor();
  assert.equal(requests.filter(([method]) => method === 'PATCH').length, writes);
  const leadRejected = await saveThroughUi(page, leadForm, leadRoute, 'rejected', 'Needs evidence');
  assert.equal(leadRejected.leads.find(({ id }) => id === lead.id).reviewStatus, 'rejected');
  await closeDrawer();
  assert.deepEqual(await reloadResult(), leadRejected);
  await row.getByText(/人工拒绝/).waitFor();
  await openLead();
  await leadForm.locator('.review-current').getByText('人工拒绝', { exact: true }).waitFor();

  // Hold the confirmation read after PATCH. The other detail can be opened
  // while the save is in flight, and both HS and Lead writes are disabled.
  const readEntered = deferred();
  const releaseRead = deferred();
  await page.route('**' + route, async (intercept) => {
    const response = await intercept.fetch();
    readEntered.release();
    await releaseRead.promise;
    await intercept.fulfill({ response });
  }, { times: 1 });
  const other = original.leads.find(({ id }) => id !== lead.id);
  assert.ok(other);
  const lastPatch = responseFor(page, leadRoute, 'PATCH');
  const reviewRead = responseFor(page, route);
  try {
    await leadForm.locator('[name="status"]').selectOption('pending');
    await leadForm.getByRole('button', { name: '保存审核' }).click();
    assert.equal((await lastPatch).status(), 200);
    await Promise.race([readEntered.promise, reviewRead.then(() => assert.fail('Expected a held confirmation read'))]);
    const pendingWrites = requests.filter(([method]) => method === 'PATCH').length;
    await closeDrawer();
    await rowFor(page, other.id).locator('button').click();
    const otherForm = leadForm.and(page.locator(`[data-lead-id="${other.id}"]`));
    await otherForm.waitFor();
    assert.equal(await otherForm.getByRole('button', { name: '保存审核' }).isDisabled(), true);
    assert.equal(await hsForm.locator('button[type="submit"]').isDisabled(), true);
    // Even a repeated submit event cannot enqueue another write.
    await otherForm.dispatchEvent('submit');
    assert.equal(requests.filter(([method]) => method === 'PATCH').length, pendingWrites);
    await closeDrawer();
  } finally {
    releaseRead.release();
  }
  await reviewRead;
  const feedback = page.locator(width > 1480 ? '#prospect-inline-detail .discovery-review-feedback' : '.results-panel > .discovery-review-feedback');
  await feedback.getByText('审核已保存并回读。').waitFor();
  if (width <= 1480) assert.equal(await detail.isHidden(), true);
  else assert.equal(await leadForm.getAttribute('data-lead-id'), other.id);
  await row.getByText(/待审核/).waitFor();

  const disk = JSON.parse(await fs.readFile(path.join(directory, original.id + '.json'), 'utf8'));
  assert.equal(disk.leads.find(({ id }) => id === lead.id).reviewStatus, 'pending');
  assert.deepEqual(disk, (await get(route)).run);
  for (const key of ['companies', 'queryPlan', 'queryExecutions', 'budgetUsage', 'tradeData', 'requestedAt', 'completedAt']) {
    assert.deepEqual(disk[key], original[key], key);
  }
  for (const record of original.evidenceRecords) assert.deepEqual(disk.evidenceRecords.find(({ id }) => id === record.id), record);
  if (width === 1440) {
    await restart();
    assert.deepEqual(await reloadResult(), disk);
    assert.equal(await hsForm.locator('button[type="submit"]').isDisabled(), true);
    await signIn(page);
  }
  if (await log.getAttribute('open') === null) await log.locator('summary').click();
  assert.equal(await log.innerText(), logBefore);
  if (width === 1440) console.log('M14_BROWSER_API', JSON.stringify({
    runId: original.id, companyId: lead.companyId, leadId: lead.id, candidateIndex: hsIndex,
    patch: { path: hsRoute, body: { status: 'rejected', reviewNote: 'Recheck tariff' } },
    review: { status: rejected.hsCodes[hsIndex].reviewStatus, note: rejected.hsCodes[hsIndex].reviewNote,
      at: rejected.hsCodes[hsIndex].reviewedAt, reviewedBy: 'temporary fixture account' },
    origin: 'user', diskMatchesGet: true, restartRecovered: true,
    requestCounts: requests.reduce((counts, [method]) => ({ ...counts, [method]: (counts[method] ?? 0) + 1 }), {})
  }));
}

export async function assertSearchOwnership(page, submitDiscovery) {
  const firstPosted = deferred();
  const releaseFirst = deferred();
  let requests = 0;
  await page.route('**' + postPath, async (route) => {
    const index = ++requests;
    const response = await route.fetch();
    if (index === 1) {
      firstPosted.release((await response.json()).run);
      await releaseFirst.promise;
    }
    await route.fulfill({ response });
  });
  try {
    await submitDiscovery(page);
    const first = await firstPosted.promise;
    assert.equal(await submit(page).isDisabled(), true);
    await page.locator('#prospect-form').dispatchEvent('submit');
    assert.equal(requests, 1);
    await page.locator('#prospect-form [name="product"]').fill('stainless steel kitchen sink');
    assert.equal(await submit(page).isEnabled(), true);
    const nextResponse = responseFor(page, postPath, 'POST');
    await submit(page).click();
    const { run: next } = await (await nextResponse).json();
    assert.notEqual(first.id, next.id);
    await showRunDetails(page, next.id);
    const nextSummary = await summary(page).innerText();
    const nextRows = await page.locator('#prospect-results').innerText();
    const nextHs = await page.locator('#keyword-plan').textContent();
    const lateResponse = responseFor(page, postPath, 'POST');
    releaseFirst.release();
    await lateResponse;
    // Wait until the browser finishes consuming the earlier response.
    await page.waitForLoadState('networkidle');
    assert.equal(await summary(page).innerText(), nextSummary);
    assert.equal(await page.locator('#prospect-results').innerText(), nextRows);
    assert.equal(await page.locator('#keyword-plan').textContent(), nextHs);
    assert.equal(await submit(page).isEnabled(), true);
    await assertPointer(page, next.id);
    assert.equal(requests, 2);
  } finally {
    releaseFirst.release();
  }
}

export async function assertSavedIdentityAndDiagnostics(page, { directory, get }, submitDiscovery) {
  const first = { id: 'lead-one', companyId: 'company-one', qualificationTier: 'probable', leadScore: 0,
    scoreBreakdown: { countryMatch: 0 }, reviewStatus: 'pending' };
  const second = { id: 'lead-two', companyId: 'company-two', qualificationTier: 'probable', leadScore: 85,
    reviewStatus: 'pending' };
  const a = {
    id: 'historical-identity', status: 'partial', product: { originalName: 'Historical sinks' }, country: { country: 'VN' },
    companies: [first, second].map(({ companyId }) => ({
      id: companyId, companyName: 'Same browser test company',
      ...(companyId === first.companyId ? { evidenceRecordIds: ['ev-no-url'], sources: [
        { sourceType: 'trade_data', provider: 'legacy-fixture', sourceRecordId: 'legacy-row', discoveredAt: '2025-02-08T22:14:00+07:00' }
      ] } : {})
    })),
    leads: [first, second],
    hsCodes: [null, { globalHsCode: { code: '732410' }, reviewStatus: 'proposed' },
      { globalHsCode: { code: '732410' }, countryHsCode: { code: '73241010' }, reviewStatus: 'proposed' }],
    evidenceRecords: [createEvidence({ id: 'ev-no-url', sourceType: 'trade_data', provider: 'fixture-provider',
      sourceRecordId: 'unlinked-row', origin: 'fixture', sourceUrl: null, retrievedAt: '2025-02-09T22:14:00+07:00' })],
    queryPlan: [{ id: 'initial:1', phase: 'initial', query: 'kitchen sink' }, { id: 'initial:2', phase: 'initial', query: 'kitchen sink' }],
    queryExecutions: [
      { queryId: 'initial:1', phase: 'initial', provider: 'first-fixture', status: 'succeeded', resultCount: 0 },
      { queryId: 'initial:1', phase: 'initial', provider: 'second-fixture', status: 'failed', resultCount: null },
      { queryId: 'initial:2', phase: 'initial', provider: 'first-fixture', status: 'skipped', resultCount: null, reason: 'search_budget_exhausted' }
    ],
    budgetUsage: { used: { search: 2, page: 0 }, limits: { maxSearchCalls: 2, maxPageRequests: 5 } }
  };
  await new JsonLeadRepository({ directory }).saveRun(a);
  await page.evaluate(({ key, id }) => localStorage.setItem(key, JSON.stringify({ version: 1, runId: id })),
    { key: lastDiscoveryKey, id: a.id });
  await page.reload();
  await page.locator('[data-view="prospects"]').click();
  const route = runPath(a.id);
  await showRunDetails(page, a.id);
  await summary(page).getByText(/结果状态未知/).waitFor();
  assert.deepEqual((await get(route)).run, a);
  const log = page.locator('#discovery-query-log');
  await log.locator('summary').click();
  const attempts = log.locator('ul').nth(1).locator('li');
  await attempts.first().waitFor();
  const attemptText = (await attempts.allTextContents()).map((text) => text.replace(/\s+/g, ' '));
  assert.equal(attemptText.length, 3);
  assert.match(attemptText[0], /first-fixture · 成功 · 返回 0/);
  assert.match(attemptText[1], /second-fixture · 失败 · 返回 未知/);
  assert.match(attemptText[2], /first-fixture · 跳过 · 返回 未知/);
  await signIn(page, true);

  const hsDisclosure = page.locator('.keyword-disclosure').first();
  await hsDisclosure.locator(':scope > summary').click();
  const hsForm = formFor(page, 'hs').and(page.locator('[data-candidate-index="2"]'));
  const reviewedHs = await saveThroughUi(page, hsForm, route + '/hs/2', 'confirmed', 'original slot');
  assert.equal(reviewedHs.hsCodes[1].reviewStatus, 'proposed');
  assert.equal(reviewedHs.hsCodes[2].reviewStatus, 'confirmed');

  await rowFor(page, first.id).locator('input').check();
  await page.locator('#prospect-sort-button').click();
  await page.locator('#prospect-search').fill('no matching fixture');
  await page.locator('#prospect-search').fill('Same browser test company');
  assert.equal(await rowFor(page, first.id).locator('input').isChecked(), true);
  assert.equal(await rowFor(page, second.id).locator('input').isChecked(), false);
  await rowFor(page, first.id).locator('button').click();
  const drawer = page.locator('#prospect-drawer-backdrop [role="dialog"]');
  const evidence = drawer.locator('.detail-evidence');
  await evidence.locator('summary').click();
  await evidence.getByText(/fixture-provider.*unlinked-row.*2025-02-09T22:14:00\+07:00/).waitFor();
  await evidence.getByText(/legacy-fixture.*legacy-row.*2025-02-08T22:14:00\+07:00/).waitFor();
  assert.equal(await evidence.locator('a').count(), 0);
  const score = drawer.locator('.detail-scores');
  await score.locator('summary').click();
  assert.equal(await score.locator('.detail-info-list > div').filter({ hasText: '国家匹配' }).locator('strong').innerText(), '0');
  assert.equal(await score.locator('.detail-info-list > div').filter({ hasText: '商品相关性' }).locator('strong').innerText(), '—');
  const reviewedLead = await saveThroughUi(page, drawer.locator('[data-review-kind="lead"]'), route + '/leads/' + first.id,
    'approved', 'selected by ID');
  assert.equal(reviewedLead.leads[0].reviewStatus, 'approved');
  assert.equal(reviewedLead.leads[0].qualificationTier, 'probable');
  assert.equal(reviewedLead.leads[1].reviewStatus, 'pending');
  assert.equal(await rowFor(page, first.id).locator('input').isChecked(), true);

  // Delay restoration of A, adopt a new actual POST, then return a late 404.
  const restoreEntered = deferred();
  const restoreResponse = deferred();
  const requests = [];
  page.on('request', (request) => {
    if (getPath(request).startsWith(postPath)) requests.push([request.method(), getPath(request)]);
  });
  await page.route('**' + route, async (intercept) => {
    restoreEntered.release();
    await restoreResponse.promise;
    await intercept.fulfill({ status: 404, json: { ok: false } });
  }, { times: 1 });
  try {
    await page.reload();
    await restoreEntered.promise;
    await page.locator('[data-view="prospects"]').click();
    const post = responseFor(page, postPath, 'POST');
    await submitDiscovery(page);
    const { run: b } = await (await post).json();
    await showRunDetails(page, b.id);
    const late = responseFor(page, route);
    restoreResponse.release();
    await late;
    await page.waitForLoadState('networkidle');
    await assertPointer(page, b.id);
    assert.equal(await summary(page).locator('code').innerText(), b.id);
    assert.deepEqual(requests, [['GET', route], ['POST', postPath]]);
  } finally {
    restoreResponse.release();
  }
}
