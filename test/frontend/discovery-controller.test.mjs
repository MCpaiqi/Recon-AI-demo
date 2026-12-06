import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDiscoveryController, lastDiscoveryKey } from '../../public/discovery-controller.js';

const fields = (product) => ({ product, country: 'VN', description: 'Kitchen use', hsCode: '732410', targetCompanyType: 'distributor' });
const run = (id, resultStatus = 'partial', withCompanies = true) => ({
  id, resultStatus, status: 'partial', product: { originalName: id }, country: { country: 'VN' },
  hsCodes: [null, { globalHsCode: { code: '732410' } },
    { globalHsCode: { code: '732410' }, countryHsCode: { code: '73241010' } }],
  companies: withCompanies ? ['C', 'D'].map((id) => ({ id, companyName: 'Same Company' })) : [],
  leads: withCompanies ? ['C', 'D'].map((companyId) => ({ companyId, id: 'lead-' + companyId })) : [],
  evidenceRecords: [], queryExecutions: [{ status: 'succeeded', resultCount: 0 }]
});
const pointer = (runId) => JSON.stringify({ version: 1, runId });
const error = (status) => Object.assign(new Error('fixture failure'), { status });

function harness(initial, storageOverride) {
  const requests = [];
  let saved = initial;
  const storage = storageOverride ?? (() => ({
    getItem: (key) => { assert.equal(key, lastDiscoveryKey); return saved; },
    setItem: (key, value) => { assert.equal(key, lastDiscoveryKey); saved = value; },
    removeItem: (key) => { assert.equal(key, lastDiscoveryKey); saved = null; }
  }));
  const controller = createDiscoveryController({ storage, request: (url, method = 'GET', payload) =>
    new Promise((resolve, reject) => requests.push({ url, method, payload, finish: (run) => resolve({ ok: true, run }), reject })) });
  return { ...controller, requests, saved: () => saved, replacePointer: (value) => { saved = value; } };
}

async function show(controller, result) {
  const pending = controller.startSearch(fields(result.id));
  controller.requests.at(-1).finish(result);
  await pending;
}

test('explicit saved-run navigation protects newer search and selection intents, and preserves the startup locator', async () => {
  const c = harness();
  await show(c, run('A'));
  const stale = c.openSavedRun('B', { runId: 'B', companyId: 'C', leadId: 'lead-C' });
  const read = c.requests.at(-1);
  assert.equal(read.url, '/api/lead-discovery/runs/B');
  assert.equal(read.method, 'GET');
  await show(c, run('C'));
  read.finish(run('B'));
  assert.equal(await stale, false);
  assert.equal(c.snapshot().displayedRun.id, 'C');

  const cancelled = c.openSavedRun('B');
  c.selectLead({ runId: 'C', companyId: 'D', leadId: 'lead-D' });
  c.requests.at(-1).finish(run('B'));
  assert.equal(await cancelled, false);
  const explicit = c.openSavedRun('B');
  c.requests.at(-1).finish(run('B'));
  assert.equal(await explicit, true);
  assert.equal(c.snapshot().displayedRun.id, 'B');
  assert.equal(c.saved(), pointer('C'));
});

const hs = (id = 'A') => ({ runId: id, candidateIndex: 2, globalCode: '732410', countryCode: '73241010' });
const lead = (companyId, id = 'A') => ({ runId: id, companyId, leadId: 'lead-' + companyId });
const approved = { status: 'approved', reviewNote: 'checked' };
const confirmed = { status: 'confirmed', reviewNote: 'HS checked' };

for (const outcome of ['success', 'failure']) {
  test(`new search owns results and busy state when old search returns with ${outcome}`, async () => {
    const c = harness();
    const a = c.startSearch(fields('A'));
    assert.equal(c.isDuplicate(fields('A')), true);
    assert.equal(c.isDuplicate({ ...fields('A'), description: 'different' }), false);
    await c.startSearch(fields('A'));
    assert.equal(c.requests.length, 1);
    const b = c.startSearch(fields('B'));
    const old = c.requests[0];
    if (outcome === 'failure') {
      old.reject(error(500));
      await a;
      assert.equal(c.snapshot().attempt.status, 'loading');
    }
    c.requests[1].finish(run('B'));
    await b;
    if (outcome === 'success') old.finish(run('A'));
    await a;
    assert.equal(c.snapshot().displayedRun.id, 'B');
    assert.equal(c.snapshot().view.runId, 'B');
    assert.equal(c.snapshot().selectedLead.runId, 'B');
    assert.equal(c.snapshot().attempt.status, 'finished');
    assert.equal(c.saved(), pointer('B'));
  });
}

for (const missing of [false, true]) {
  test(`new search supersedes startup restore with late ${missing ? '404' : 'success'}`, async () => {
    const c = harness(pointer('A'));
    const restoring = c.restoreLastRun();
    assert.equal(c.requests[0].url, '/api/lead-discovery/runs/A');
    await show(c, run('B'));
    if (missing) c.requests[0].reject(error(404));
    else c.requests[0].finish(run('A'));
    await restoring;
    assert.deepEqual(c.requests.map(({ method }) => method), ['GET', 'POST']);
    assert.equal(c.snapshot().displayedRun.id, 'B');
    assert.equal(c.saved(), pointer('B'));
  });
}

test('unavailable, HTTP and malformed responses preserve all of A, while empty adopts B', async () => {
  const c = harness();
  const a = run('A');
  await show(c, a);
  c.selectLead(lead('D'));
  c.setChecked([lead('D')], true);
  const unavailable = run('B', 'unavailable', false);
  unavailable.hsCodes = [{ globalHsCode: { code: '999999' } }];
  await show(c, unavailable);
  assert.equal(c.snapshot().displayedRun, a);
  assert.equal(c.snapshot().view.hsCandidates[0].globalHsCode.code, '732410');
  const request = c.startSearch(fields('B'));
  c.requests.at(-1).reject(error(500));
  await request;
  const malformed = c.startSearch(fields('B'));
  c.requests.at(-1).finish({ id: 'B' });
  await malformed;
  assert.equal(c.snapshot().displayedRun, a);
  assert.equal(c.saved(), pointer('A'));
  assert.equal(c.snapshot().selectedLead.leadId, 'lead-D');
  assert.deepEqual([...c.snapshot().checkedLeadIds], ['lead-D']);
  await show(c, run('B', 'empty', false));
  assert.equal(c.saved(), pointer('B'));
  assert.equal(c.snapshot().selectedLead, null);
  assert.equal(c.snapshot().view.prospects.length, 0);
  assert.equal(c.snapshot().checkedLeadIds.size, 0);
});

test('an HS slot and same-name Lead target retain identity across reload and share an in-flight save', async () => {
  const c = harness();
  const a = run('A');
  await show(c, a);
  const writing = c.reviewHs(hs(), confirmed);
  assert.equal(c.requests.at(-1).url, '/api/lead-discovery/runs/A/hs/2');
  assert.deepEqual(c.requests.at(-1).payload, confirmed);
  await c.reviewLead(lead('C'), approved);
  await c.reviewHs(hs(), confirmed);
  assert.equal(c.requests.length, 2);
  const reviewed = structuredClone(a);
  reviewed.hsCodes[2].reviewStatus = 'confirmed';
  c.requests.at(-1).finish(reviewed);
  await Promise.resolve();
  assert.equal(c.snapshot().saving, true);
  assert.equal(c.requests.at(-1).method, 'GET');
  c.selectLead(lead('D'));
  c.setChecked([lead('D')], true);
  c.requests.at(-1).finish(reviewed);
  await writing;
  assert.equal(c.snapshot().selectedLead.leadId, 'lead-D');
  assert.deepEqual([...c.snapshot().checkedLeadIds], ['lead-D']);
  const leadWrite = c.reviewLead(lead('D'), approved);
  assert.match(c.requests.at(-1).url, /\/leads\/lead-D$/);
  const newResult = c.startSearch(fields('B'));
  c.requests.at(-1).finish(run('B'));
  await newResult;
  c.requests.findLast(({ method }) => method === 'PATCH').finish(reviewed);
  await Promise.resolve();
  c.requests.at(-1).finish(reviewed);
  await leadWrite;
  assert.equal(c.snapshot().displayedRun.id, 'B');
  assert.equal(c.snapshot().review, null);
});

test('HS code combination must match its captured slot and Lead identity must include the owning company', async () => {
  const c = harness();
  await show(c, run('A'));
  await c.reviewHs({ ...hs(), candidateIndex: 1 }, confirmed);
  assert.equal(c.snapshot().review.status, 'invalidTarget');
  assert.equal(c.requests.length, 1);
  const reading = c.reloadRun();
  c.requests.at(-1).finish(run('A'));
  await reading;
  await c.reviewLead({ ...lead('C'), companyId: 'D' }, approved);
  assert.equal(c.snapshot().review.status, 'invalidTarget');
  assert.equal(c.requests.length, 2);
});

test('a pre-review GET cannot undo a newer review even for the same run', async () => {
  const c = harness();
  const original = run('A');
  await show(c, original);
  const previousRead = c.reloadRun();
  const writing = c.reviewLead(lead('C'), approved);
  const reviewed = structuredClone(original);
  reviewed.leads[0].reviewStatus = 'approved';
  c.requests.at(-1).finish(reviewed);
  await Promise.resolve();
  c.requests.at(-1).finish(reviewed);
  await writing;
  c.requests[1].finish(original);
  await previousRead;
  assert.equal(c.snapshot().displayedRun.leads[0].reviewStatus, 'approved');
  assert.equal(c.snapshot().review.status, 'saved');
});

test('a review can update the displayed run while the replacement search is pending', async () => {
  const c = harness();
  const a = run('A');
  await show(c, a);
  const searching = c.startSearch(fields('B'));
  const writing = c.reviewLead(lead('C'), approved);
  const reviewed = structuredClone(a);
  reviewed.leads[0].reviewStatus = 'approved';
  c.requests.at(-1).finish(reviewed);
  await Promise.resolve();
  c.requests.at(-1).finish(reviewed);
  await writing;
  assert.equal(c.snapshot().attempt.status, 'loading');
  assert.equal(c.snapshot().displayedRun.leads[0].reviewStatus, 'approved');
  assert.equal(c.saved(), pointer('A'));
  c.requests[1].finish(run('B'));
  await searching;
  assert.equal(c.snapshot().displayedRun.id, 'B');
});

for (const scenario of ['save-read-failure', 'lost', 'wrong-run', 401, 404]) {
  test(`review handling uses only GET for recovery after ${scenario}`, async () => {
    const c = harness();
    const original = run('A');
    const reviewed = structuredClone(original);
    reviewed.hsCodes[2].reviewStatus = 'confirmed';
    await show(c, original);
    const pending = c.reviewHs(hs(), confirmed);
    const patch = c.requests.at(-1);
    if (scenario === 'save-read-failure') {
      patch.finish(reviewed);
      await Promise.resolve();
      c.requests.at(-1).reject(error(503));
    } else if (scenario === 'wrong-run') patch.finish(run('B'));
    else patch.reject(typeof scenario === 'number' ? error(scenario) : new TypeError('Network request lost'));
    await pending;
    assert.equal(c.snapshot().review.status,
      { 'save-read-failure': 'savedUnread', lost: 'unconfirmed', 'wrong-run': 'unconfirmed', 401: 'auth', 404: 'missing' }[scenario]);
    assert.equal(c.snapshot().displayedRun, scenario === 'save-read-failure' ? reviewed : original);
    await c.reviewHs(hs(), confirmed);
    const reading = c.reloadRun();
    c.requests.at(-1).finish(reviewed);
    await reading;
    assert.equal(c.snapshot().review.status, 'read');
    assert.equal(c.requests.filter(({ method }) => method === 'PATCH').length, 1);
  });
}

test('a same-ID malformed GET cannot replace the saved PATCH response', async () => {
  const c = harness();
  const a = run('A');
  await show(c, a);
  const writing = c.reviewHs(hs(), confirmed);
  const reviewed = structuredClone(a);
  reviewed.hsCodes[2].reviewStatus = 'confirmed';
  c.requests.at(-1).finish(reviewed);
  await Promise.resolve();
  c.requests.at(-1).finish({ id: 'A' });
  await writing;
  assert.equal(c.snapshot().review.status, 'savedUnread');
  assert.equal(c.snapshot().displayedRun, reviewed);
});

test('restore reads saved empty and unavailable runs and historical records without assigning new fields', async () => {
  for (const data of [run('A', 'empty', false), run('A', 'unavailable', false), { id: 'A', leads: [], companies: [] }]) {
    const c = harness(pointer('A'));
    const restoring = c.restoreLastRun();
    c.requests[0].finish(data);
    await restoring;
    assert.equal(c.snapshot().displayedRun, data);
    assert.equal(c.saved(), pointer('A'));
    assert.equal(c.requests.length, 1);
  }
});

test('restore preserves a changed pointer on 404 and preserves the same pointer on temporary failure', async () => {
  for (const [status, replacement, expected] of [[404, null, null], [404, 'B', pointer('B')], [503, null, pointer('A')]]) {
    const c = harness(pointer('A'));
    const restoring = c.restoreLastRun();
    if (replacement) c.replacePointer(pointer(replacement));
    c.requests[0].reject(error(status));
    await restoring;
    assert.equal(c.saved(), expected);
    if (status === 503) {
      const retry = c.restoreLastRun();
      c.requests[1].finish(run('A'));
      await retry;
      assert.equal(c.snapshot().displayedRun.id, 'A');
    }
    assert.ok(c.requests.every(({ method }) => method === 'GET'));
  }
});

test('invalid and inaccessible storage cannot block adoption', async () => {
  const blocked = () => { throw error(403); };
  for (const c of [harness('{'), harness(pointer('../elsewhere')), harness(null, blocked)]) {
    await c.restoreLastRun();
    assert.equal(c.requests.length, 0);
    assert.ok(c.snapshot().recoveryNotice);
    await show(c, run('A', 'unavailable', false));
    assert.equal(c.snapshot().displayedRun.id, 'A');
  }
});

test('checkedLeads includes full identities and same-run review advances the context revision', async () => {
  const c = harness();
  const initial = run('A');
  await show(c, initial);
  const revision = c.snapshot().contextRevision;
  c.setChecked([lead('D'), lead('C'), lead('C', 'wrong-run')], true);
  assert.deepEqual(c.snapshot().checkedLeads, [lead('C'), lead('D')]);
  c.snapshot().checkedLeads[0].companyId = 'changed';
  assert.deepEqual(c.snapshot().checkedLeads, [lead('C'), lead('D')]);

  const changed = structuredClone(initial);
  Object.assign(changed.leads[0], approved, { reviewedAt: '2025-04-09T10:00:00Z' });
  const patch = c.reviewLead(lead('C'), approved);
  c.requests.at(-1).finish(changed);
  await Promise.resolve();
  c.requests.at(-1).finish(structuredClone(changed));
  await patch;
  assert.ok(c.snapshot().contextRevision > revision);
  assert.equal(c.snapshot().displayedVersion, 1);
  assert.deepEqual(c.snapshot().checkedLeads, [lead('C'), lead('D')]);

  await show(c, run('B'));
  assert.deepEqual(c.snapshot().checkedLeads, []);
});
