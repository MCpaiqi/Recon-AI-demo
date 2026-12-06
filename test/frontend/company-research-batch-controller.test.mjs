import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { batchPolicy, deriveBatch, newBatch, quoteBudget } from '../../src/company-research/batch-model.js';
import { batchEndpoint, renderCompanyResearchBatch, validBatch } from '../../public/company-research-batch.js';
import { batchLocatorKey, createCompanyResearchBatchController } from '../../public/company-research-batch-controller.js';

const targets = ['a', 'b'].map((id) => ({ runId: 'run-a', companyId: 'company_' + id, leadId: 'lead-' + id }));
const policy = batchPolicy();
const quote = { runId: 'run-a', evidenceOrigin: 'fixture', targets, excludedTargets: [], policy, quoteHash: 'a'.repeat(64),
  companies: targets.map(({ companyId, leadId }, index) => ({ companyId, leadIds: [leadId], primaryLeadId: leadId, displayName: 'Company ' + index })),
  ...quoteBudget(2, policy) };
const id = '12121212-1212-1212-1212-121212121212';
const createBatch = (batchId = id) => newBatch(batchId, 'b'.repeat(64), quote);
const batched = (batch) => ({ ok: true, batch });
const preview = { ok: true, preview: quote };
const tick = () => new Promise((resolve) => setImmediate(resolve));
const store = () => {
  const map = new Map();
  return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, v), removeItem: (k) => map.delete(k) };
};

function finish(batch, index) {
  const updated = structuredClone(batch);
  updated.revision += 2;
  const item = updated.items[index];
  Object.assign(item, { status: 'completed', startedAt: updated.createdAt, completedAt: updated.createdAt, wallDurationMs: 0,
    outcome: 'reused', dossier: { dossierId: randomUUID(), version: 1, evidenceOrigin: 'fixture', resultStatus: 'partial' } });
  return { ok: true, batch: deriveBatch(updated), item };
}

function harness(storage = store()) {
  const calls = [];
  const controller = createCompanyResearchBatchController({ request(url, method, body) {
    return new Promise((resolve, reject) => calls.push({ url, method, body, resolve, reject }));
  }, storage: () => storage, newId: () => id });
  controller.updateSelection({ checkedLeads: targets, contextRevision: 1 });
  return { calls, controller, storage };
}

async function requestQuote(h) {
  const pending = h.controller.preview();
  h.calls.at(-1).resolve(preview);
  await pending;
}

test('selection changes invalidate visible and pending quotes and a double start makes one creation', async () => {
  const h = harness();
  const stale = h.controller.preview();
  h.controller.updateSelection({ checkedLeads: targets, contextRevision: 2 });
  h.calls[0].resolve(preview);
  await stale;
  assert.equal(h.controller.snapshot().preview, null);
  await requestQuote(h);
  const started = h.controller.start();
  const duplicate = h.controller.start();
  assert.equal(h.calls.length, 3);
  assert.deepEqual(JSON.parse(h.storage.getItem(batchLocatorKey)), { schemaVersion: 1, batchId: id });
  assert.deepEqual(h.calls.at(-1).body, { batchId: id, quoteHash: quote.quoteHash, targets });
  const batch = createBatch();
  h.calls[2].resolve(batched(batch));
  await tick();
  assert.equal(h.calls.length, 4);
  assert.equal(h.controller.blocksResearch(targets[0]), true);
  assert.deepEqual(h.calls[3].body, {});
  const first = finish(batch, 0);
  h.calls[3].resolve(first);
  await tick();
  assert.match(h.calls[4].url, new RegExp(batch.items[1].id));
  h.calls[4].resolve(finish(first.batch, 1));
  await Promise.all([started, duplicate]);
  assert.equal(h.controller.snapshot().batch.status, 'completed');
  assert.equal(h.controller.blocksResearch(targets[0]), false);
});

test('429 pauses before acquiring the same allocation and explicitly continues', async () => {
  const h = harness();
  await requestQuote(h);
  const started = h.controller.start();
  const batch = createBatch();
  h.calls[1].resolve(batched(batch));
  await tick();
  h.calls[2].reject({ status: 429, code: 'RESEARCH_RATE_LIMITED', retryAfter: '60' });
  await started;
  assert.match(h.controller.snapshot().notice, /60/);
  assert.equal(h.controller.snapshot().canContinue, true);
  assert.equal(h.calls.length, 3);
  const explicit = h.controller.continuePending();
  assert.equal(h.calls[3].url, h.calls[2].url);
  const first = finish(batch, 0);
  h.calls[3].resolve(first);
  await tick();
  h.calls[4].resolve(finish(first.batch, 1));
  await explicit;
  assert.equal(h.controller.snapshot().batch.status, 'completed');
});

test('lost creation and row responses use GET and never replay or advance an uncertain item', async () => {
  const h = harness();
  await requestQuote(h);
  const first = h.controller.start();
  h.calls[1].reject(new Error('Connection closed'));
  await tick();
  assert.equal(h.calls[2].url, batchEndpoint + '/' + id);
  assert.equal(h.calls[2].method, 'GET');
  h.calls[2].resolve(batched(createBatch()));
  await first;
  assert.equal(h.calls.length, 3);
  assert.equal(h.controller.snapshot().batch.status, 'open');
  assert.equal(h.controller.snapshot().canContinue, false);

  const other = harness();
  await requestQuote(other);
  const second = other.controller.start();
  const batch = createBatch();
  other.calls[1].resolve(batched(batch));
  await tick();
  other.calls[2].reject(new Error('Connection closed'));
  await tick();
  assert.equal(other.calls[3].method, 'GET');
  other.calls[3].resolve(batched(finish(batch, 0).batch));
  await second;
  assert.equal(other.calls.length, 4);
  assert.equal(other.controller.snapshot().batch.counts.completed, 1);
  assert.equal(other.controller.snapshot().canContinue, false);
});

test('stop failure checks the server, and late item results cannot resume the local loop', async () => {
  const h = harness();
  await requestQuote(h);
  const started = h.controller.start();
  const batch = createBatch();
  h.calls[1].resolve(batched(batch));
  await tick();
  const stopping = h.controller.stop();
  assert.match(h.calls[3].url, /\/stop$/);
  h.calls[3].reject(new Error('Stop response lost'));
  await tick();
  assert.equal(h.calls[4].method, 'GET');
  h.calls[4].reject(new Error('GET failed'));
  await stopping;
  assert.match(h.controller.snapshot().notice, /停止状态待确认/);
  const first = finish(batch, 0);
  h.calls[2].resolve(first);
  await started;
  assert.equal(h.calls.length, 5);
  assert.equal(h.controller.snapshot().batch.revision, 1);
  const read = h.controller.read();
  h.calls[5].resolve(batched(first.batch));
  await read;
  assert.equal(h.controller.snapshot().batch.revision, 3);
  const older = h.controller.read();
  h.calls[6].resolve(batched(batch));
  await older;
  assert.equal(h.controller.snapshot().batch.revision, 3);
  const conflict = h.controller.read();
  const inconsistent = structuredClone(first.batch);
  inconsistent.items[0].dossier.version = 2;
  h.calls[7].resolve(batched(inconsistent));
  await conflict;
  assert.equal(h.controller.snapshot().batch.items[0].dossier.version, 1);
});

test('restore is GET only and corrupted storage or invalid foreign snapshots are isolated', async () => {
  const h = harness();
  h.storage.setItem(batchLocatorKey, 'corrupt');
  await h.controller.restore();
  assert.match(h.controller.snapshot().storageNotice, /无法/);
  assert.deepEqual(h.calls, []);
  h.storage.setItem(batchLocatorKey, JSON.stringify({ schemaVersion: 1, batchId: id }));
  const restore = h.controller.restore();
  const wrong = createBatch();
  wrong.counts.pending = 200;
  h.calls[0].resolve(batched(wrong));
  await restore;
  assert.equal(h.controller.snapshot().batch, null);
  const read = h.controller.read();
  const batch = createBatch();
  h.calls[1].resolve(batched(batch));
  await read;
  assert.ok(h.calls.every(({ method }) => method === 'GET'));
  assert.equal(h.controller.snapshot().canContinue, false);
  await h.controller.continuePending();
  assert.equal(h.calls.length, 2);
  const result = finish(batch, 0).batch;
  result.items[0].dossier.evidenceOrigin = 'live';
  assert.equal(validBatch(result, id), false);
  const injected = { ...quote, companies: [{ ...quote.companies[0], displayName: '<img src=x>' }, quote.companies[1]] };
  const markup = renderCompanyResearchBatch({ preview: injected }, (text) => String(text).replaceAll('<', '&lt;'), 'run-a');
  assert.match(markup, /&lt;img src=x>/);
  assert.doesNotMatch(markup, /<img/);
});

test('session storage write failures still allow executing the confirmed in-memory selection', async () => {
  const h = harness({ setItem() { throw new Error('Storage disabled'); } });
  await requestQuote(h);
  const started = h.controller.start();
  assert.match(h.controller.snapshot().storageNotice, /刷新后/);
  const batch = createBatch();
  h.calls[1].resolve(batched(batch));
  await tick();
  const first = finish(batch, 0);
  h.calls[2].resolve(first);
  await tick();
  h.calls[3].resolve(finish(first.batch, 1));
  await started;
  assert.equal(h.controller.snapshot().batch.status, 'completed');
});
