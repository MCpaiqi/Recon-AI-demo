import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderDossierPanel } from '../../public/company-dossier-panel.js';
import { createCompanyDossierController, companyDossierPointersKey } from '../../public/company-dossier-controller.js';

const target = (companyId = 'company_a', runId = 'run-a', contextRevision = 1) =>
  ({ runId, companyId, leadId: 'lead-' + companyId, contextRevision });
const id = (n) => String(n).repeat(8) + '-1111-4111-8111-111111111111';
const version = (n) => ({ dossierId: id(n), version: n });
const path = '/api/company-research';
const fixture = (who = target(), n = 1, changes = {}) => ({
  id: id(n), runId: who.runId, companyId: who.companyId, schemaVersion: 1, version: n,
  previousDossierId: n > 1 ? id(n - 1) : null, inputHash: 'a'.repeat(64), generatedAt: '2025-04-09T10:00:00Z',
  evidenceOrigin: 'fixture', resultStatus: 'unavailable', evidenceRecords: [], companyEvidenceIds: [], facts: [], contacts: [],
  identityProfile: { evidenceIds: [] }, scopeAssessment: Object.fromEntries(['identity', 'country', 'product']
    .map((name) => [name, { status: 'unknown', evidenceIds: [] }])),
  context: { hsCandidates: [] }, sourceSnapshot: { hsReviews: [], leads: [] }, reasons: [], matchReasons: [], uncertainties: [],
  queryPlan: [], queryExecutions: [], searchObservations: [], budgetUsage: { documentPlan: [] }, ...changes
});
const error = (status, code) => Object.assign(new Error('fixture error'), { status, code });

function pointerStorage(initial, inaccessible = false) {
  let raw = initial ?? null;
  const storage = () => {
    if (inaccessible) throw new Error('blocked');
    return {
      getItem(key) { assert.equal(key, companyDossierPointersKey); return raw; },
      setItem(key, value) { assert.equal(key, companyDossierPointersKey); raw = value; }
    };
  };
  return { storage, saved: () => JSON.parse(raw), replace: (value) => { raw = JSON.stringify(value); } };
}

function harness(initial, inaccessible = false) {
  return tab(pointerStorage(initial, inaccessible));
}

function tab({ storage, saved, replace }) {
  const calls = [];
  const controller = createCompanyDossierController({ storage, request: (url, method = 'GET', body) =>
    new Promise((resolve, reject) => calls.push({ url, method, body, resolve: (dossier) => resolve({ ok: true, dossier }), reject })) });
  return { ...controller, calls, saved, replace };
}

async function research(c, dossier, refresh = false) {
  const work = c.research({ refresh });
  c.calls.at(-1).resolve(dossier);
  await work;
}

test('a batch reference requires the exact dossier version in addition to ID and scope', async () => {
  const c = harness();
  c.selectTarget(target());
  await research(c, fixture());
  const stored = c.saved();
  const wrong = c.readVersion({ dossierId: id(2), evidenceOrigin: 'fixture', expectedVersion: 2 });
  assert.deepEqual({ url: c.calls.at(-1).url, method: c.calls.at(-1).method }, { url: path + '/' + id(2), method: 'GET' });
  c.calls.at(-1).resolve(fixture(target(), 2, { version: 3 }));
  await wrong;
  assert.equal(c.snapshot().view.version, 1);
  assert.deepEqual(c.saved(), stored);
  const right = c.readVersion({ dossierId: id(2), evidenceOrigin: 'fixture', expectedVersion: 2 });
  c.calls.at(-1).resolve(fixture(target(), 2));
  await right;
  assert.equal(c.snapshot().view.version, 2);
  const fixtureScope = c.saved().scopes[0];
  const otherOrigin = c.readVersion({ dossierId: id(3), evidenceOrigin: 'live', expectedVersion: 3 });
  assert.equal(c.calls.at(-1).url, path + '/' + id(3));
  c.calls.at(-1).resolve(fixture(target(), 3, { evidenceOrigin: 'live' }));
  await otherOrigin;
  assert.equal(c.snapshot().view.evidenceOrigin, 'live');
  assert.ok(c.saved().scopes.some((entry) => JSON.stringify(entry) === JSON.stringify(fixtureScope)));
});

const restore = (c, who = target()) => c.restoreForRun({ runId: who.runId, targets: [who], contextRevision: who.contextRevision });

test('selecting is inert, POST locks the business scope across close, duplicate and A→B→A', async () => {
  const c = harness();
  c.selectTarget(target(), { userInitiated: true });
  assert.equal(c.calls.length, 0);
  const pending = c.research();
  assert.deepEqual(c.calls[0].body, { runId: 'run-a', companyId: 'company_a', refresh: false });
  assert.equal(c.calls[0].url, path);
  assert.equal(c.calls[0].method, 'POST');
  await c.research({ refresh: true });
  c.close();
  c.selectTarget(target('company_b'), { userInitiated: true });
  c.selectTarget(target(), { userInitiated: true });
  assert.equal(c.snapshot().request.status, 'loading');
  await c.research();
  assert.equal(c.calls.length, 1);
  c.calls[0].resolve(fixture());
  await pending;
  assert.equal(c.snapshot().view, null);
  assert.equal(c.snapshot().request, null);
  assert.equal(c.saved(), null);
  await research(c, fixture());
  assert.equal(c.snapshot().view.id, id(1));
});

for (const [next, staleFails] of [[target('company_b'), false], [target('company_a', 'run-b'), true]]) {
  test('late ' + (staleFails ? 'error in a different run' : 'success from a different company') + ' leaves new state and pointer intact', async () => {
    const c = harness();
    c.selectTarget(target());
    const stale = c.research();
    c.selectTarget(next, { userInitiated: true });
    const current = c.research();
    c.calls[1].resolve(fixture(next, 2));
    await current;
    if (staleFails) c.calls[0].reject(error(500));
    else c.calls[0].resolve(fixture());
    await stale;
    assert.equal(c.snapshot().view.id, id(2));
    assert.equal(c.snapshot().error, null);
    assert.equal(c.snapshot().request.runId, next.runId);
    assert.equal(c.saved().lastAdopted.companyId, next.companyId);
    assert.equal(c.saved().lastAdopted.runId, next.runId);
  });
}

test('history and an older ordinary POST update the viewed pointer while keeping newest known', async () => {
  const c = harness();
  c.selectTarget(target());
  await research(c, fixture(target(), 2), true);
  const read = c.readVersion({ dossierId: id(1), evidenceOrigin: 'fixture' });
  assert.equal(c.calls[1].url, path + '/' + id(1));
  assert.equal(c.calls[1].method, 'GET');
  c.calls[1].resolve(fixture());
  await read;
  assert.deepEqual(c.snapshot().viewedVersion, version(1));
  assert.deepEqual(c.snapshot().newestKnownVersion, version(2));

  const newest = c.readVersion({ dossierId: id(2) });
  c.calls[2].resolve(fixture(target(), 2));
  await newest;
  await research(c, fixture());
  assert.deepEqual(c.snapshot().viewedVersion, version(1));
  assert.deepEqual(c.saved().scopes[0].newestKnown, version(2));
  await research(c, fixture());
  assert.equal(c.snapshot().view.generatedAt, fixture().generatedAt);
});

test('a newer POST wins over historical GET, including late 404', async () => {
  const c = harness();
  c.selectTarget(target());
  await research(c, fixture());
  const a = c.readVersion({ dossierId: id(1) });
  await research(c, fixture(target(), 2), true);
  c.calls[1].reject(error(404));
  await a;
  assert.deepEqual(c.saved().scopes[0].viewed, version(2));
  assert.equal(c.snapshot().error, null);
  const b = c.readVersion({ dossierId: id(1) });
  await research(c, fixture(target(), 3), true);
  c.calls[3].resolve(fixture());
  await b;
  assert.equal(c.snapshot().view.id, id(3));
});

test('same-run context change keeps adopted history and rejects old in-flight adoption', async () => {
  const c = harness();
  c.selectTarget(target());
  await research(c, fixture());
  const pending = c.research({ refresh: true });
  c.selectTarget(target('company_a', 'run-a', 2));
  c.calls[1].resolve(fixture(target(), 2));
  await pending;
  assert.equal(c.snapshot().view.id, id(1));
  assert.equal(c.snapshot().contextChanged, true);
  assert.deepEqual(c.saved().scopes[0].viewed, version(1));
  const history = c.readVersion({ dossierId: id(1) });
  c.calls[2].resolve(fixture());
  await history;
  assert.equal(c.snapshot().contextChanged, true);
  await research(c, fixture(target(), 3));
  assert.equal(c.snapshot().contextChanged, false);
});

test('wrong run, company, dossier ID and origin are rejected without altering adopted data', async () => {
  const c = harness();
  c.selectTarget(target());
  await research(c, fixture(target(), 1, { evidenceOrigin: 'live' }));
  assert.equal(c.snapshot().view.evidenceOrigin, 'live');
  for (const [method, changes] of [
    ['research', { runId: 'other', evidenceOrigin: 'live' }],
    ['research', { companyId: 'company_b', evidenceOrigin: 'live' }],
    ['research', { evidenceOrigin: 'fixture' }],
    ['readVersion', { id: id(2), evidenceOrigin: 'live' }]
  ]) {
    const pending = c[method]({ dossierId: id(1) });
    c.calls.at(-1).resolve(fixture(target(), 1, changes));
    await pending;
    assert.ok(c.snapshot().error);
    assert.equal(c.snapshot().view.evidenceOrigin, 'live');
    assert.equal(c.snapshot().view.id, id(1));
    assert.equal(c.saved().lastAdopted.evidenceOrigin, 'live');
  }
});

test('POST unconfirmed errors preserve view; retry after failed read sends only GET', async () => {
  const c = harness();
  c.selectTarget(target());
  await research(c, fixture());
  for (const failure of [error(429, 'RESEARCH_RATE_LIMITED'), error(500), new TypeError('network'), error(200, 'INVALID_JSON')]) {
    const pending = c.research({ refresh: true });
    c.calls.at(-1).reject(failure);
    await pending;
    assert.equal(c.snapshot().error.status, failure.status ?? null);
    assert.equal(c.snapshot().view.id, id(1));
  }
  const count = c.calls.length;
  for (const failure of [error(500), new TypeError('network'), null]) {
    const work = c.readVersion({ dossierId: id(1) });
    if (failure) c.calls.at(-1).reject(failure);
    else c.calls.at(-1).resolve(fixture());
    await work;
    assert.equal(c.snapshot().view.id, id(1));
  }
  assert.deepEqual(c.calls.slice(count).map(({ method }) => method), ['GET', 'GET', 'GET']);
});

test('startup restore validates Lead ownership and its GET can be superseded by new user intent', async () => {
  const seed = harness();
  seed.selectTarget(target());
  await research(seed, fixture());
  const raw = JSON.stringify(seed.saved());
  const c = harness(raw);
  assert.equal(await restore(c, { ...target(), leadId: 'moved' }), null);
  assert.equal(c.calls.length, 0);
  const pending = restore(c);
  assert.equal(c.calls[0].url, path + '/' + id(1));
  c.selectTarget(target(), { userInitiated: true });
  await research(c, fixture(target(), 2), true);
  c.calls[0].resolve(fixture());
  assert.equal(await pending, null);
  assert.equal(c.snapshot().view.id, id(2));

  const other = harness(raw);
  const interrupted = restore(other);
  other.close();
  other.calls[0].resolve(fixture());
  assert.equal(await interrupted, null);
  assert.equal(other.snapshot().selectedTarget, null);
});

test('restore GET can be retried; storage failures and corrupt pointers leave explicit research usable', async () => {
  const seed = harness();
  seed.selectTarget(target());
  await research(seed, fixture());
  const raw = JSON.stringify(seed.saved());
  const c = harness(raw);
  const failed = restore(c);
  c.calls[0].reject(error(500));
  assert.equal(await failed, null);
  assert.ok(c.snapshot().recoveryNotice);
  const retry = restore(c);
  c.calls[1].resolve(fixture());
  assert.deepEqual(await retry, target());
  assert.deepEqual(c.calls.map(({ method }) => method), ['GET', 'GET']);
  assert.equal(c.snapshot().view.id, id(1));

  for (const broken of [harness('!!'), harness(null, true)]) {
    assert.equal(await restore(broken), null);
    assert.ok(broken.snapshot().recoveryNotice);
    broken.selectTarget(target());
    await research(broken, fixture());
    assert.equal(broken.snapshot().view.id, id(1));
  }
});

test('confirmed 404 clears only the matching pointer and keeps a newer pointer written during recovery', async () => {
  const seed = harness();
  seed.selectTarget(target());
  await research(seed, fixture());
  const raw = JSON.stringify(seed.saved());
  for (const changed of [false, true]) {
    const c = harness(raw);
    const work = restore(c);
    if (changed) {
      await research(seed, fixture(target(), 2), true);
      c.replace(seed.saved());
    }
    c.calls[0].reject(error(404, 'DOSSIER_NOT_FOUND'));
    assert.equal(await work, null);
    assert.deepEqual(c.saved().scopes[0]?.viewed ?? null, changed ? version(2) : null);
  }
});

test('a missing viewed version still offers a GET for the saved newer version', async () => {
  const seed = harness();
  seed.selectTarget(target());
  await research(seed, fixture(target(), 2), true);
  const older = seed.readVersion({ dossierId: id(1) });
  seed.calls.at(-1).resolve(fixture());
  await older;
  const other = target('company_b');
  seed.selectTarget(other);
  await research(seed, fixture(other, 3));

  const c = harness(JSON.stringify(seed.saved()));
  c.selectTarget(target(), { userInitiated: true });
  const missing = c.readVersion({ dossierId: id(1) });
  c.calls[0].reject(error(404, 'DOSSIER_NOT_FOUND'));
  await missing;
  assert.equal(c.snapshot().view, null);
  assert.deepEqual(c.snapshot().viewedVersion, version(2));
  const markup = renderDossierPanel(c.snapshot(), String);
  assert.match(markup, new RegExp('data-dossier-id="' + id(2) + '"[^>]*>查看已保存档案'));
  assert.doesNotMatch(markup, /重新读取档案/);
  const saved = c.readVersion({ dossierId: id(2) });
  c.calls[1].resolve(fixture(target(), 2));
  await saved;
  assert.deepEqual(c.calls.map(({ url, method }) => [url, method]), [
    [path + '/' + id(1), 'GET'], [path + '/' + id(2), 'GET']
  ]);
});

test('bounded storage contains only the latest 20 scopes and lightweight adopted pointers', async () => {
  const c = harness();
  for (let n = 0; n < 21; n++) {
    const who = target('company_' + n);
    c.selectTarget(who);
    await research(c, fixture(who));
  }
  const { scopes, lastAdopted } = c.saved();
  assert.equal(scopes.length, 20);
  assert.equal(scopes[0].companyId, 'company_20');
  assert.equal(scopes.at(-1).companyId, 'company_1');
  assert.equal(lastAdopted.leadId, 'lead-company_20');
  assert.deepEqual(Object.keys(scopes[0]).sort(), ['companyId', 'evidenceOrigin', 'newestKnown', 'runId', 'viewed']);
});

test('R1: an older tab can read v1 without lowering another tab’s confirmed newest version', async () => {
  const shared = pointerStorage();
  const first = tab(shared);
  first.selectTarget(target());
  await research(first, fixture());
  const second = tab(shared);
  second.selectTarget(target());
  await research(second, fixture(target(), 2), true);
  assert.deepEqual(shared.saved().scopes[0].newestKnown, version(2));

  const read = first.readVersion({ dossierId: id(1) });
  assert.equal(first.calls.at(-1).url, path + '/' + id(1));
  assert.equal(first.calls.at(-1).method, 'GET');
  first.calls.at(-1).resolve(fixture());
  await read;

  assert.equal(first.snapshot().view.id, id(1));
  assert.deepEqual(shared.saved().scopes[0].viewed, version(1));
  assert.deepEqual(shared.saved().scopes[0].newestKnown, version(2));
  assert.deepEqual(first.snapshot().newestKnownVersion, version(2));
  assert.equal(shared.saved().lastAdopted.companyId, target().companyId);
});

test('R1: successful read in an older tab retains another company’s confirmed scope', async () => {
  const shared = pointerStorage();
  const first = tab(shared);
  first.selectTarget(target());
  await research(first, fixture());
  const second = tab(shared);
  const other = target('company_b');
  second.selectTarget(other);
  await research(second, fixture(other, 1, { id: id(3) }));
  const savedOther = shared.saved().scopes.find(({ companyId }) => companyId === other.companyId);
  assert.deepEqual(savedOther.viewed, { dossierId: id(3), version: 1 });

  const read = first.readVersion({ dossierId: id(1) });
  first.calls.at(-1).resolve(fixture());
  await read;

  assert.deepEqual(shared.saved().scopes.map(({ companyId }) => companyId), [target().companyId, other.companyId]);
  assert.deepEqual(shared.saved().scopes[1], savedOther);
  assert.equal(shared.saved().lastAdopted.companyId, target().companyId);
});


test('R1: a confirmed version survives a failed write and another tab’s later write', async () => {
  const shared = pointerStorage();
  let failWrite = false;
  const first = tab({ ...shared, storage: () => {
    const store = shared.storage();
    return { ...store, setItem(key, value) {
      if (failWrite) throw new Error('storage quota');
      store.setItem(key, value);
    } };
  } });
  first.selectTarget(target());
  await research(first, fixture());
  failWrite = true;
  await research(first, fixture(target(), 2), true);
  assert.equal(first.snapshot().view.id, id(2));
  assert.ok(first.snapshot().recoveryNotice);
  assert.deepEqual(shared.saved().scopes[0].newestKnown, version(1));

  failWrite = false;
  const second = tab(shared);
  const other = target('company_b');
  second.selectTarget(other);
  const otherId = id(3);
  await research(second, fixture(other, 1, { id: otherId }));
  const read = first.readVersion({ dossierId: id(1) });
  first.calls.at(-1).resolve(fixture());
  await read;

  assert.deepEqual(shared.saved().scopes[0].viewed, version(1));
  assert.deepEqual(shared.saved().scopes[0].newestKnown, version(2));
  assert.deepEqual(shared.saved().scopes[1].viewed, { dossierId: otherId, version: 1 });
  assert.equal(first.snapshot().recoveryNotice, null);
});

function temporarilyFailingTab(shared) {
  let blocked = false;
  const controller = tab({ ...shared, storage: () => {
    const store = shared.storage();
    return { ...store, setItem(key, value) {
      if (blocked) throw new Error('storage quota');
      store.setItem(key, value);
    } };
  } });
  return { ...controller, blockWrites: (value) => { blocked = value; } };
}

async function readDossier(controller, dossier) {
  const pending = controller.readVersion({ dossierId: dossier.id });
  const call = controller.calls.at(-1);
  assert.equal(call.method, 'GET');
  assert.equal(call.url, path + '/' + dossier.id);
  call.resolve(dossier);
  await pending;
  assert.equal(controller.snapshot().view.id, dossier.id);
}

async function switchAfterFailedWrite(method, { keepMiddle = false } = {}) {
  const shared = pointerStorage();
  const first = temporarilyFailingTab(shared);
  const a = target();
  const b = target('company_b');
  const b1 = fixture(b, 1, { id: id(keepMiddle ? 5 : 3) });
  if (method === 'GET') {
    first.selectTarget(b);
    await research(first, b1);
  }

  first.selectTarget(a);
  await research(first, fixture());
  first.blockWrites(true);
  await research(first, fixture(a, 2), true);
  if (keepMiddle) await research(first, fixture(a, 3), true);
  await readDossier(first, keepMiddle ? fixture(a, 2) : fixture());
  assert.deepEqual(first.snapshot().newestKnownVersion, version(keepMiddle ? 3 : 2));

  const second = tab(shared);
  second.selectTarget(b);
  if (method === 'GET') await research(second, fixture(b, 2, { id: id(4), previousDossierId: b1.id }), true);
  else await research(second, b1);

  first.blockWrites(false);
  first.selectTarget(b);
  if (method === 'GET') {
    await readDossier(first, b1);
    assert.deepEqual(shared.saved().scopes[0].newestKnown, { dossierId: id(4), version: 2 });
  } else await research(first, b1);
  assert.equal(first.snapshot().recoveryNotice, null);
  assert.equal(shared.saved().lastAdopted.companyId, b.companyId);
  return { first, shared, a };
}

for (const method of ['POST', 'GET']) {
  test(`R1-A: after adopting B by ${method}, selecting A preserves the direct GET for its known v2`, async () => {
    const { first, shared, a } = await switchAfterFailedWrite(method);
    const before = shared.saved();
    const count = first.calls.length;
    first.selectTarget(a);
    assert.equal(first.calls.length, count);
    assert.deepEqual(shared.saved(), before);
    assert.deepEqual(first.snapshot().viewedVersion, version(1));
    assert.deepEqual(first.snapshot().newestKnownVersion, version(2));
    assert.match(renderDossierPanel(first.snapshot(), String),
      new RegExp('data-dossier-id="' + id(2) + '"[^>]*>返回已知新版'));
    await readDossier(first, fixture(a, 2));
    assert.equal(first.calls.length, count + 1);
    assert.deepEqual(shared.saved().scopes[0].viewed, version(2));
  });
}

test('R1-A: a confirmed 404 clears the in-memory GET action without rewriting shared scopes', async () => {
  const { first, shared, a } = await switchAfterFailedWrite('POST');
  first.selectTarget(a);
  const before = shared.saved();
  const missing = first.readVersion({ dossierId: id(2) });
  first.calls.at(-1).reject(error(404));
  await missing;
  assert.deepEqual(first.snapshot().newestKnownVersion, version(1));
  assert.deepEqual(shared.saved(), before);

  first.selectTarget(target('company_b'));
  first.selectTarget(a);
  assert.doesNotMatch(renderDossierPanel(first.snapshot(), String), /返回已知新版/);
  await readDossier(first, fixture());
  assert.deepEqual(shared.saved().scopes[0].newestKnown, version(1));
});


test('R1-A: a locally known version cannot recreate a scope removed from shared storage', async () => {
  const { first, shared, a } = await switchAfterFailedWrite('POST');
  const saved = shared.saved();
  shared.replace({ ...saved, scopes: saved.scopes.filter(({ companyId }) => companyId !== a.companyId) });
  await research(first, fixture(target('company_b'), 1, { id: id(3) }));
  first.selectTarget(a);
  assert.equal(first.snapshot().newestKnownVersion, null);
  assert.doesNotMatch(renderDossierPanel(first.snapshot(), String), /返回已知新版/);
  assert.deepEqual(shared.saved().scopes.map(({ companyId }) => companyId), ['company_b']);
});


for (const middleMissing of [false, true]) {
  test(`R1-A 404 fallback: ${middleMissing ? 'a previously missing' : 'a valid'} displayed v2 after v3 returns 404`, async () => {
    const { first, shared, a } = await switchAfterFailedWrite('POST', { keepMiddle: true });
    first.selectTarget(a);
    assert.deepEqual(first.snapshot().viewedVersion, version(2));
    assert.deepEqual(first.snapshot().newestKnownVersion, version(3));
    const before = shared.saved();

    for (const missingId of middleMissing ? [id(2), id(3)] : [id(3)]) {
      const pending = first.readVersion({ dossierId: missingId });
      assert.equal(first.calls.at(-1).url, path + '/' + missingId);
      assert.equal(first.calls.at(-1).method, 'GET');
      first.calls.at(-1).reject(error(404, 'DOSSIER_NOT_FOUND'));
      await pending;
      assert.equal(first.snapshot().error.status, 404);
    }

    const fallback = middleMissing ? version(1) : version(2);
    assert.deepEqual(first.snapshot().newestKnownVersion, fallback);
    assert.deepEqual(shared.saved(), before);
    assert.doesNotMatch(renderDossierPanel(first.snapshot(), String), /返回已知新版/);

    await readDossier(first, fixture());
    assert.deepEqual(first.snapshot().newestKnownVersion, fallback);
    assert.deepEqual(shared.saved().scopes.find(({ companyId }) => companyId === 'company_b'), before.scopes[0]);
    const markup = renderDossierPanel(first.snapshot(), String);
    assert.doesNotMatch(markup, new RegExp(id(3)));
    if (middleMissing) assert.doesNotMatch(markup, /返回已知新版/);
    else {
      assert.match(markup, new RegExp('data-dossier-id="' + id(2) + '"[^>]*>返回已知新版'));
      const count = first.calls.length;
      await readDossier(first, fixture(a, 2));
      assert.equal(first.calls.length, count + 1);
    }
  });
}
