import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { withFixtureServer } from './fixture-server.mjs';

const base = '/api/company-research-batches';
const dossierPath = '/api/company-research';
const input = { product: 'stainless steel kitchen sink', country: 'VN', targetCompanyTypes: ['distributor'] };
const post = (body = {}) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const fixture = { search: 'm21', trade: 'source_observations', authoritativeHs: true,
  budget: { maxSearchCalls: 1, maxPageRequests: 1 }, research: { trace: true } };

async function body(response, status, code) {
  const result = await response.json();
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.status, status, JSON.stringify(result));
  if (code) assert.equal(result.code, code);
  return result;
}

async function trace(directory) {
  const file = path.join(directory, 'research-trace.ndjson');
  return (await fs.readFile(file, 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse);
}

const itemPath = (batch, index) => base + '/' + batch.id + '/items/' + batch.items[index].id + '/run';
const batchPath = (batch) => base + '/' + batch.id;

async function create(ctx, targets, status = 201) {
  const { preview } = await body(await ctx.request(base + '/preview', post({ targets })), 200);
  const payload = { batchId: randomUUID(), targets, quoteHash: preview.quoteHash };
  const created = await body(await ctx.request(base, post(payload)), status);
  return { preview, payload, ...created };
}

async function setup(ctx, want = 3) {
  const { run } = await ctx.get('/api/lead-discovery', post(input));
  // Use canonical fixture companies and add two distinct legacy fixture subjects if needed.
  const preferred = run.companies.find(({ companyName }) => companyName.startsWith('Viet Sink'));
  const first = run.leads.find(({ companyId }) => companyId === preferred.id);
  const chosen = [first, ...run.leads.filter(({ companyId }) => companyId !== preferred.id)];
  for (let i = chosen.length; i < want; i++) {
    const companyId = 'company_batch_fixture_' + i;
    const lead = { id: 'batch-lead-' + i, companyId, reviewStatus: 'pending' };
    run.companies.push({ id: companyId, companyName: 'Fixture company ' + i });
    run.leads.push(lead);
    chosen.push(lead);
  }
  const runFile = path.join(ctx.directory, run.id + '.json');
  await fs.writeFile(runFile, JSON.stringify(run));
  const targets = chosen.slice(0, want).map(({ id, companyId }) => ({ runId: run.id, companyId, leadId: id }));
  return { targets, run, runFile };
}

async function eventually(check) {
  for (let i = 0; i < 100; i++) {
    const result = await check();
    if (result) return result;
    await delay(25);
  }
  assert.fail('Fixture did not reach the expected batch state');
}

test('HTTP preflight reports exact shortage and no preview or rejected creation collects', async () => {
  await withFixtureServer({ ...fixture, batch: { maxSearchCalls: 8, maxPageRequests: 18, activeTimeoutMs: 180000 } }, async (ctx) => {
    const { targets } = await setup(ctx);
    const before = await trace(ctx.directory);
    const { preview, code, details } = await create(ctx, targets, 409);
    assert.equal(preview.canStart, false);
    assert.deepEqual(preview.capacity, { maxCompanies: 2, executableCount: 2 });
    assert.deepEqual(preview.shortfall, { companies: 0, search: 1, page: 0, activeDurationMs: 0 });
    assert.equal(code, 'BATCH_BUDGET_INSUFFICIENT');
    assert.deepEqual(details.preview, preview);
    await body(await ctx.request(base + '/preview', post({ targets, refresh: true })), 400, 'INVALID_BATCH_REQUEST');
    assert.deepEqual(await trace(ctx.directory), before);
    await assert.rejects(fs.access(path.join(ctx.directory, 'batches')), { code: 'ENOENT' });
  });
});

test('HTTP batch receipts persist, cache is free, generated entries are exact and lanes are bounded', async (t) => {
  await withFixtureServer({ ...fixture, research: { ...fixture.research, maxSearchCalls: 0, maxPageRequests: 2 } }, async (ctx) => {
    const { targets, runFile } = await setup(ctx);
    const index = path.join(ctx.directory, 'index.json');
    const { dossier: primed } = await ctx.get(dossierPath, post(targets[0]));
    assert.ok(primed.budgetUsage.used.page > 0);
    const oldFile = path.join(ctx.directory, 'dossiers', primed.id + '.json');
    const bytes = await Promise.all([runFile, index, oldFile].map((file) => fs.readFile(file)));
    const before = await trace(ctx.directory);
    const { preview, batch, payload } = await create(ctx, targets);
    const replay = await body(await ctx.request(base, post(payload)), 200);
    assert.deepEqual(replay.batch, batch);
    await body(await ctx.request(base, post({ ...payload, targets: targets.slice(0, 1) })), 409, 'BATCH_ID_CONFLICT');
    await body(await ctx.request(itemPath(batch, 2), post()), 409, 'BATCH_ITEM_OUT_OF_ORDER');
    assert.deepEqual(await trace(ctx.directory), before);
    const cached = await body(await ctx.request(itemPath(batch, 0), post()), 200);
    assert.equal(cached.item.dossier.dossierId, primed.id);
    assert.equal(cached.item.outcome, 'reused');
    assert.deepEqual(cached.item.attemptUsage, { search: 0, page: 0, activeDurationMs: 0 });
    assert.deepEqual(await trace(ctx.directory), before);
    const generated = await body(await ctx.request(itemPath(batch, 1), post({ maxPageRequests: 800, evidenceOrigin: 'live' })), 200);
    assert.equal(generated.item.outcome, 'generated');
    assert.equal(generated.item.attemptUsage.search, 0);
    assert.ok(generated.item.attemptUsage.page <= 2);
    const stop = await body(await ctx.request(batchPath(batch) + '/stop', post()), 200);
    assert.equal(stop.batch.items[2].status, 'skipped');
    assert.equal(stop.batch.status, 'stopped');
    assert.deepEqual((await body(await ctx.request(batchPath(batch)), 200)).batch, stop.batch);
    const artifact = await ctx.get(dossierPath + '/' + generated.item.dossier.dossierId);
    assert.deepEqual(artifact.dossier.budgetUsage.batch, { batchId: batch.id, itemId: generated.item.id,
      allocationId: generated.item.allocationId });
    const batchFile = path.join(ctx.directory, 'batches', 'fixture', batch.id + '.json');
    assert.deepEqual(JSON.parse(await fs.readFile(batchFile, 'utf8')).batch, stop.batch);
    const after = await trace(ctx.directory);
    await ctx.restart();
    assert.deepEqual((await body(await ctx.request(batchPath(batch)), 200)).batch, stop.batch);
    assert.deepEqual((await body(await ctx.request(itemPath(batch, 0), post()), 200)).item, cached.item);
    assert.deepEqual(await Promise.all([runFile, index, oldFile].map((file) => fs.readFile(file))), bytes);
    assert.deepEqual(await trace(ctx.directory), after);
    t.diagnostic(JSON.stringify({ fixture: 'M23_HTTP', preview: { quoteHash: preview.quoteHash, required: preview.required, capacity: preview.capacity },
      create: { id: batch.id, runId: batch.runId, revision: batch.revision, budget: batch.budget }, cache: cached.item,
      generated: generated.item, stop: { status: stop.batch.status, revision: stop.batch.revision, budget: stop.batch.budget, counts: stop.batch.counts },
      unchanged: ['run', 'index', 'cached dossier'], getMatchesDiskAndRestart: true }));
  });
});

for (const mode of ['stop', 'disconnect', 'restart']) {
  test('HTTP ' + mode + ' during an active attempt blocks remaining rows', async (t) => {
    await withFixtureServer({ ...fixture, research: { trace: true, holdContact: true } }, async (ctx) => {
      const { targets } = await setup(ctx);
      if (mode === 'restart') [targets[0], targets[1]] = [targets[1], targets[0]];
      const { batch } = await create(ctx, targets);
      if (mode === 'restart') await body(await ctx.request(itemPath(batch, 0), post()), 200);
      const index = mode === 'restart' ? 1 : 0;
      const before = (await trace(ctx.directory)).length;
      const request = http.request(ctx.baseUrl + itemPath(batch, index), post(), (response) => response.resume());
      request.on('error', () => {});
      request.end('{}');
      try {
        await eventually(async () => (await trace(ctx.directory)).slice(before).some(({ kind, pathname }) => kind === 'page' && pathname === '/contact'));
        assert.equal((await body(await ctx.request(batchPath(batch)), 200)).batch.status, 'running');
        await body(await ctx.request(itemPath(batch, index), post()), 409, 'BATCH_ITEM_RUNNING');
        await body(await ctx.request(itemPath(batch, index + 1), post()), 409, 'BATCH_ITEM_OUT_OF_ORDER');
        if (mode === 'stop') {
          const { batch: stopping } = await body(await ctx.request(batchPath(batch) + '/stop', post()), 200);
          assert.equal(stopping.status, 'stopping');
        } else if (mode === 'disconnect') request.destroy();
        else await ctx.restart();
        const terminal = mode === 'restart' ? 'interrupted' : 'stopped';
        const saved = await eventually(async () => {
          const { batch: current } = await body(await ctx.request(batchPath(batch)), 200);
          return current.status === terminal ? current : null;
        });
        assert.equal(saved.items[index + 1].status, 'skipped');
        const activity = (await trace(ctx.directory)).slice(before);
        if (mode === 'restart') {
          assert.deepEqual(saved.items[index].attemptUsage, { search: null, page: null, activeDurationMs: null });
          assert.equal(saved.items[0].status, 'completed');
          assert.equal(saved.budget.usageComplete, false);
          assert.equal(saved.items[index].terminationReason, 'service_restarted');
        } else {
          assert.equal(saved.items[index].status, 'completed');
          assert.ok(activity.some(({ kind }) => kind === 'page_cancelled'));
        }
        const row = await body(await ctx.request(itemPath(batch, index + 1), post()), 200);
        assert.equal(row.item.status, 'skipped');
        assert.deepEqual((await trace(ctx.directory)).slice(before), activity);
        t.diagnostic(JSON.stringify({ mode, revision: saved.revision, terminal, budget: saved.budget,
          rows: saved.items.map(({ status, terminationReason, dossier }) => ({ status, terminationReason, dossier })) }));
      } finally {
        request.destroy();
      }
    });
  });
}

test('HTTP real redirect accounting and failed search attempts are bounded by the fixed reservation', async () => {
  await withFixtureServer({ ...fixture, page: '302_redirect_limit',
    research: { trace: true, businessError: true, maxSearchCalls: 2, maxPageRequests: 2 } }, async (ctx) => {
    const { targets } = await setup(ctx, 2);
    const { batch } = await create(ctx, targets);
    const before = (await trace(ctx.directory)).length;
    const first = await body(await ctx.request(itemPath(batch, 0), post()), 200);
    const attempt = (await trace(ctx.directory)).slice(before);
    const pages = attempt.filter(({ kind }) => kind === 'page');
    const searches = attempt.filter(({ kind }) => kind === 'search');
    assert.equal(pages.length, 2);
    assert.ok(pages.some(({ pathname }) => pathname === '/fixture-redirect'));
    assert.equal(first.item.attemptUsage.page, pages.length);
    assert.equal(first.item.attemptUsage.search, searches.length);
    assert.ok(searches.length > 0 && searches.length <= 2);
    const { dossier } = await ctx.get(dossierPath + '/' + first.item.dossier.dossierId);
    assert.ok(dossier.queryExecutions.some(({ status }) => status === 'failed'));
    assert.notEqual(dossier.resultStatus, 'complete');
    const second = await body(await ctx.request(itemPath(batch, 1), post()), 200);
    assert.equal(second.batch.status, 'completed');
    assert.ok(second.batch.budget.used.page <= 4 && second.batch.budget.used.search <= 4);
  });
});

test('HTTP shared research limiter is only charged on new claims and includes Retry-After', async () => {
  await withFixtureServer({ ...fixture, research: { trace: true, rateLimit: 1 } }, async (ctx) => {
    const { targets } = await setup(ctx, 2);
    const { batch } = await create(ctx, targets);
    const first = await body(await ctx.request(itemPath(batch, 0), post()), 200);
    const retry = await ctx.request(itemPath(batch, 1), post());
    assert.equal(retry.headers.get('retry-after'), '60');
    await body(retry, 429, 'RESEARCH_RATE_LIMITED');
    assert.deepEqual((await body(await ctx.request(itemPath(batch, 0), post()), 200)).item, first.item);
    assert.equal((await body(await ctx.request(batchPath(batch)), 200)).batch.items[1].status, 'pending');
    await body(await ctx.request(batchPath(batch) + '/stop', post()), 200);
  });
});
