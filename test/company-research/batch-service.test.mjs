import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { JsonBatchRepository } from '../../src/company-research/json-batch-repository.js';
import { JsonDossierRepository } from '../../src/company-research/json-dossier-repository.js';
import { researchCompany } from '../../src/company-research/service.js';
import { createCompanyResearchBatch, getCompanyResearchBatch, previewCompanyResearchBatch,
  runCompanyResearchBatchItem, stopCompanyResearchBatch } from '../../src/company-research/batch-service.js';
import { alpha, html, origin, runFor } from './fixture.mjs';

function batchTest(name, check) {
  test(name, async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'recon-batch-'));
    try {
      await check(await fixture(directory));
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  });
}

async function fixture(directory) {
  const company = alpha();
  const run = runFor(company, { ...company, id: 'company_b' }, { ...company, id: 'company_c' });
  run.leads.forEach((lead) => { lead.reviewStatus = 'pending'; });
  const targets = run.leads.map(({ id, companyId }) => ({ runId: run.id, companyId, leadId: id }));
  let calls = 0;
  const deps = {
    leadRepository: { async getRun(id) { return id === run.id ? structuredClone(run) : null; } },
    dossierRepository: new JsonDossierRepository({ directory: path.join(directory, 'dossiers') }),
    batchRepository: new JsonBatchRepository({ directory: path.join(directory, 'batches'), evidenceOrigin: origin }),
    evidenceOrigin: origin,
    searchProviders: [{ id: 'fixture-search', async search() { calls++; throw new Error('Fixture search unavailable'); } }],
    pageFetcher: { async fetch(url) { calls++; return { url, status: 200,
      html: html({ contacts: '<a href="mailto:sales@alphasupplies.example">Sales</a>' }) }; } }
  };
  const create = async (selection = targets) => {
    const { quoteHash } = await previewCompanyResearchBatch({ targets: selection }, deps);
    return (await createCompanyResearchBatch({ batchId: randomUUID(), targets: selection, quoteHash }, deps)).batch;
  };
  const execute = (batch, index, overrides = {}, options = {}) => runCompanyResearchBatchItem({
    batchId: batch.id, itemId: batch.items[index].id, ...options
  }, { ...deps, ...overrides });
  return { directory, run, targets, deps, create, execute, calls: () => calls };
}

batchTest('canonical selection, partial exclusion, stale previews and concurrent creation', async ({ run, targets, deps, calls }) => {
  run.leads.push({ ...run.leads[0], id: 'lead-dup', reviewStatus: 'rejected' });
  const selected = [{ ...targets[0], leadId: 'lead-dup' }, ...targets];
  const preview = await previewCompanyResearchBatch({ targets: selected }, deps);
  assert.equal(preview.companies.length, 3);
  assert.equal(new Set(preview.companies.map(({ displayName }) => displayName)).size, 1);
  assert.deepEqual(preview.companies[0].leadIds, ['lead-dup', 'lead-0']);
  assert.equal(preview.companies[0].primaryLeadId, 'lead-0');
  assert.equal(preview.excludedTargets[0].reason, 'lead_rejected');
  await assert.rejects(previewCompanyResearchBatch({ targets: [{ ...targets[0], companyId: 'company_b' }] }, deps),
    { researchCode: 'BATCH_SOURCE_CONFLICT' });
  await assert.rejects(previewCompanyResearchBatch({ targets: [targets[0], { ...targets[1], runId: 'other' }] }, deps),
    { statusCode: 400 });
  const input = { batchId: randomUUID(), targets: selected, quoteHash: preview.quoteHash };
  const otherRepo = new JsonBatchRepository({ directory: path.dirname(deps.batchRepository.directory), evidenceOrigin: origin });
  const [first, second] = await Promise.all([createCompanyResearchBatch(input, deps),
    createCompanyResearchBatch(input, { ...deps, batchRepository: otherRepo })]);
  assert.equal(first.created, true);
  assert.equal(second.created, false);
  assert.deepEqual(first.batch, second.batch);
  run.leads[0].reviewStatus = 'rejected';
  assert.deepEqual((await createCompanyResearchBatch(input, deps)).batch, first.batch);
  await assert.rejects(createCompanyResearchBatch({ ...input, batchId: randomUUID() }, deps), { researchCode: 'BATCH_PREVIEW_STALE' });
  const fresh = await previewCompanyResearchBatch({ targets: selected }, deps);
  await assert.rejects(createCompanyResearchBatch({ ...input, batchId: randomUUID(), quoteHash: fresh.quoteHash },
    { ...deps, batchLimits: { maxCompanies: 1 } }), (error) => error.researchCode === 'BATCH_PREVIEW_STALE'
      && error.details.preview.capacity.maxCompanies === 1 && error.details.preview.canStart === false);
  await assert.rejects(createCompanyResearchBatch({ ...input, targets }, deps), { researchCode: 'BATCH_ID_CONFLICT' });
  const { item } = await runCompanyResearchBatchItem({ batchId: input.batchId, itemId: first.batch.items[0].id }, deps);
  assert.equal(item.terminationReason, 'selected_leads_rejected');
  assert.equal(calls(), 0);
});

batchTest('cache uses zero current quota, publication failure keeps usage, and another company can continue', async (f) => {
  const old = await researchCompany(f.targets[0], f.deps);
  assert.ok(old.budgetUsage.used.page > 0);
  const filename = path.join(f.deps.dossierRepository.directory, old.id + '.json');
  const bytes = await fs.readFile(filename);
  const batch = await f.create();
  const before = f.calls();
  const { item: cached } = await f.execute(batch, 0);
  assert.equal(cached.outcome, 'reused');
  assert.deepEqual(cached.attemptUsage, { search: 0, page: 0, activeDurationMs: 0 });
  assert.equal(f.calls(), before);
  const repository = new JsonDossierRepository({ directory: f.deps.dossierRepository.directory });
  repository.saveVersion = async () => { throw new Error('fixture write failure'); };
  const { item: failed } = await f.execute(batch, 1, { dossierRepository: repository,
    pageFetcher: { async fetch() { throw new Error('fixture page unavailable'); } } });
  assert.equal(failed.status, 'failed');
  assert.ok(failed.attemptUsage.page > 0);
  assert.ok(failed.attemptUsage.search > 0);
  assert.equal(failed.usageComplete, true);
  const afterFailure = f.calls();
  assert.deepEqual((await f.execute(batch, 1, {}, { allowAttempt: () => assert.fail('replay charged rate limit') })).item, failed);
  assert.equal(f.calls(), afterFailure);
  const finished = await f.execute(batch, 2);
  assert.equal(finished.batch.status, 'completed');
  assert.equal(finished.item.outcome, 'generated');
  const dossier = await f.deps.dossierRepository.getDossier(finished.item.dossier.dossierId);
  assert.equal(dossier.budgetUsage.batch.allocationId, finished.item.allocationId);
  assert.deepEqual(dossier.budgetUsage.attemptUsage, finished.item.attemptUsage);
  assert.deepEqual(await fs.readFile(filename), bytes);
});

batchTest('first receipt write failure never starts research, and a failed final write recovers by exact allocation', async (f) => {
  const repo = f.deps.batchRepository;
  const publish = repo.publish.bind(repo);
  let fail = (batch) => batch.revision === 1;
  repo.publish = (file, record) => {
    if (fail(record.batch)) throw new Error('fixture receipt write failure');
    return publish(file, record);
  };
  await assert.rejects(f.create(), /receipt write failure/);
  assert.equal(f.calls(), 0);
  fail = ({ counts }) => counts.completed === 1;
  const batch = await f.create();
  await assert.rejects(f.execute(batch, 0), /receipt write failure/);
  // Publish an unrelated newer version before resolving the batch receipt.
  const unrelated = await researchCompany({ ...f.targets[0], refresh: true }, f.deps);
  assert.equal(unrelated.version, 2);
  fail = () => false;
  const before = f.calls();
  const recovered = await getCompanyResearchBatch({ batchId: batch.id }, f.deps);
  assert.equal(recovered.status, 'interrupted');
  assert.equal(recovered.items[0].dossier.version, 1);
  assert.equal(recovered.items[0].outcome, 'generated');
  assert.equal(recovered.items[1].terminationReason, 'receipt_not_saved');
  assert.deepEqual(await getCompanyResearchBatch({ batchId: batch.id }, f.deps), recovered);
  assert.deepEqual((await f.execute(batch, 0)).item, recovered.items[0]);
  assert.equal(f.calls(), before);
});

batchTest('overlapping repositories see one active claim and stop does not hold the research lock', async (f) => {
  const batch = await f.create();
  const other = { ...f.deps, batchRepository: new JsonBatchRepository({
    directory: path.dirname(f.deps.batchRepository.directory), evidenceOrigin: origin
  }) };
  let entered;
  const fetching = new Promise((resolve) => { entered = resolve; });
  let finish;
  const held = new Promise((resolve) => { finish = resolve; });
  let pageSignal;
  const pending = f.execute(batch, 0, { pageFetcher: { async fetch(url, { signal }) {
    pageSignal = signal;
    entered();
    await held;
    if (signal.aborted) throw signal.reason;
    return { url, status: 200, html: html() };
  } } });
  try {
    await fetching;
    assert.equal((await getCompanyResearchBatch({ batchId: batch.id }, other)).status, 'running');
    await assert.rejects(f.execute(batch, 0, other), { researchCode: 'BATCH_ITEM_RUNNING' });
    await assert.rejects(f.execute(batch, 1, other), { researchCode: 'BATCH_ITEM_OUT_OF_ORDER' });
    const stopped = await stopCompanyResearchBatch({ batchId: batch.id }, other);
    assert.equal(stopped.status, 'stopping');
    assert.equal(stopped.counts.skipped, 2);
    assert.equal(pageSignal.aborted, true);
    assert.deepEqual(await stopCompanyResearchBatch({ batchId: batch.id }, other), stopped);
  } finally {
    finish();
    const result = await pending;
    assert.equal(result.batch.status, 'stopped');
    assert.equal(result.item.terminationReason, 'batch_stopped');
  }
});

batchTest('disconnect during the final receipt forbids an already queued claim of the next row', async (f) => {
  const batch = await f.create();
  const signal = new AbortController();
  const repo = f.deps.batchRepository;
  const publish = repo.publish.bind(repo);
  let entered;
  const receipt = new Promise((resolve) => { entered = resolve; });
  let resume;
  const held = new Promise((resolve) => { resume = resolve; });
  repo.publish = async (file, record) => {
    if (record.batch.revision === 3) {
      entered();
      await held;
    }
    return publish(file, record);
  };
  const first = f.execute(batch, 0, {}, { signal: signal.signal });
  await receipt;
  let claimed = false;
  const second = f.execute(batch, 1, {}, { allowAttempt: () => { claimed = true; return true; } });
  signal.abort();
  resume();
  await first;
  const result = await second;
  assert.equal(claimed, false);
  assert.equal(result.item.terminationReason, 'client_disconnected');
  assert.equal(result.batch.items[0].status, 'completed');
  assert.equal(result.batch.status, 'stopped');
});

batchTest('a normal single-company request and a batch share the scope lock and reuse the same version', async (f) => {
  const batch = await f.create();
  let entered;
  const fetching = new Promise((resolve) => { entered = resolve; });
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  let pages = 0;
  const normal = f.deps.pageFetcher.fetch;
  f.deps.pageFetcher.fetch = async (url) => {
    if (++pages === 1) {
      entered();
      await held;
    }
    return normal(url);
  };
  const single = researchCompany(f.targets[0], f.deps);
  await fetching;
  const pending = f.execute(batch, 0);
  try {
    for (let tick = 0; tick < 4; tick++) await new Promise((resolve) => setImmediate(resolve));
    assert.equal(pages, 1);
  } finally {
    release();
  }
  const initial = await single;
  const { item } = await pending;
  assert.equal(item.outcome, 'reused');
  assert.equal(item.dossier.dossierId, initial.id);
  const newer = await researchCompany({ ...f.targets[0], refresh: true }, f.deps);
  assert.equal(newer.version, initial.version + 1);
  assert.deepEqual((await getCompanyResearchBatch({ batchId: batch.id }, f.deps)).items[0], item);
});

batchTest('stop before a claim is idempotent and a damaged list cannot select another run', async (f) => {
  const batch = await f.create();
  const stopped = await stopCompanyResearchBatch({ batchId: batch.id }, f.deps);
  assert.equal(stopped.counts.skipped, 3);
  assert.deepEqual(await stopCompanyResearchBatch({ batchId: batch.id }, f.deps), stopped);
  assert.equal((await f.execute(batch, 0)).item.status, 'skipped');
  const another = await f.create();
  const file = path.join(f.deps.batchRepository.directory, another.id + '.json');
  const record = JSON.parse(await fs.readFile(file, 'utf8'));
  record.batch.runId = 'other-run';
  await fs.writeFile(file, JSON.stringify(record));
  await assert.rejects(f.execute(another, 0), /Invalid stored batch/);
  assert.equal(f.calls(), 0);
});

batchTest('search failures and calls across providers use the same per-company limit', async (f) => {
  f.deps.budgetLimits = { maxSearchCalls: 2, maxPageRequests: 0 };
  const calls = [];
  f.deps.searchProviders = [
    { id: 'provider-a', async search() { calls.push('a'); throw new Error('fixture outage'); } },
    { id: 'provider-b', async search() { calls.push('b'); return []; } }
  ];
  const batch = await f.create();
  const { item } = await f.execute(batch, 0);
  assert.deepEqual(calls, ['a', 'b']);
  assert.equal(item.attemptUsage.search, 2);
  assert.equal(item.attemptUsage.page, 0);
  const dossier = await f.deps.dossierRepository.getDossier(item.dossier.dossierId);
  assert.ok(dossier.queryExecutions.some(({ status }) => status === 'failed'));
  assert.ok(dossier.queryExecutions.some(({ status }) => status === 'skipped'));
});

batchTest('pre-claim rate limits keep the same allocation and zero limits forbid attempts', async (f) => {
  f.deps.budgetLimits = { maxSearchCalls: 0, maxPageRequests: 0, activeTimeoutMs: 0 };
  const batch = await f.create();
  await assert.rejects(f.execute(batch, 0, {}, { allowAttempt: () => false }), { statusCode: 429 });
  assert.deepEqual(await getCompanyResearchBatch({ batchId: batch.id }, f.deps), batch);
  const result = await f.execute(batch, 0);
  assert.equal(result.item.allocationId, batch.items[0].allocationId);
  assert.deepEqual(result.item.attemptUsage, { search: 0, page: 0, activeDurationMs: 0 });
  assert.equal(f.calls(), 0);
});
