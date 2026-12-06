import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { registerFixtureReviewer, withFixtureServer } from './fixture-server.mjs';

const endpoint = '/api/company-research';
const discovery = { product: 'stainless steel kitchen sink', country: 'VN', targetCompanyTypes: ['distributor'] };
const json = (body, method = 'POST', headers = {}) => ({
  method, headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body)
});
const expectStatus = async (response, status, code) => {
  const value = await response.json();
  assert.equal(response.status, status, JSON.stringify(value).slice(0, 480));
  if (code) assert.equal(value.code, code);
  return value;
};

async function trace(directory) {
  try { return (await fs.readFile(path.join(directory, 'research-trace.ndjson'), 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}

async function eventually(check) {
  for (let i = 0; i < 120; i++) {
    const result = await check();
    if (result) return result;
    await delay(25);
  }
  assert.fail('Fixture did not reach the expected stage');
}

test('loopback POST, immutable JSON, cache and GET survive restart without touching original run or index', async (t) => {
  await withFixtureServer({ search: 'm21', trade: 'source_observations', authoritativeHs: true,
    budget: { maxSearchCalls: 1, maxPageRequests: 1 }, research: { trace: true } }, async ({ baseUrl, directory, request, get, restart }) => {
    const { run } = await get('/api/lead-discovery', json(discovery));
    const company = run.companies.find(({ companyName }) => companyName.startsWith('Viet Sink'));
    const lead = run.leads.find(({ companyId }) => companyId === company.id);
    const cookie = await registerFixtureReviewer(baseUrl);
    const runPath = '/api/lead-discovery/runs/' + run.id;
    const patch = (status, note) => json({ status, reviewNote: note }, 'PATCH', { Cookie: cookie });
    await get(runPath + '/leads/' + lead.id, patch('rejected', 'original refusal'));
    const candidate = run.hsCodes.findIndex(({ globalHsCode }) => globalHsCode?.code);
    if (candidate >= 0) await get(runPath + '/hs/' + candidate, patch('rejected', 'recheck tariff'));
    const runPathOnDisk = path.join(directory, run.id + '.json');
    const runBytes = await fs.readFile(runPathOnDisk);
    const indexPath = path.join(directory, 'index.json');
    const indexBytes = await fs.readFile(indexPath);
    const input = { runId: run.id, companyId: company.id };
    const before = await trace(directory);
    await expectStatus(await request(endpoint, json({ ...input, companyId: 'company_missing' })), 404, 'COMPANY_NOT_FOUND');
    await expectStatus(await request(endpoint, json({ ...input, runId: 'absent' })), 404, 'RUN_NOT_FOUND');
    await expectStatus(await request(endpoint, json({ ...input, refresh: 'true' })), 400, 'INVALID_RESEARCH_REQUEST');
    await expectStatus(await request(endpoint + '/bogus'), 400, 'INVALID_DOSSIER_ID');
    await expectStatus(await request(endpoint + '/11111111-1111-1111-1111-111111111111'), 404, 'DOSSIER_NOT_FOUND');
    assert.deepEqual(await trace(directory), before);
    await assert.rejects(fs.access(path.join(directory, 'dossiers')), { code: 'ENOENT' });
    const { dossier } = await expectStatus(await request(endpoint, json({ ...input,
      website: 'http://127.0.0.1/ignored', companyName: 'Injected', product: 'forged', country: 'US',
      facts: [{ value: 'injected' }], budget: { maxPageRequests: 50 }, evidenceOrigin: 'live' })), 200);
    assert.equal(dossier.runId, run.id);
    assert.equal(dossier.companyId, company.id);
    assert.equal(dossier.evidenceOrigin, 'fixture');
    assert.equal(dossier.context.targetCountry.country, 'VN');
    assert.equal(dossier.context.product.originalName, run.product.originalName);
    assert.equal(dossier.budgetUsage.limits.maxPageRequests, 6);
    assert.equal(dossier.sourceSnapshot.leads[0].reviewStatus, 'rejected');
    assert.equal(dossier.sourceSnapshot.leads[0].reviewNote, 'original refusal');
    assert.deepEqual(dossier.sourceSnapshot.leads[0].scoreBreakdown, lead.scoreBreakdown);
    assert.equal(dossier.sourceSnapshot.leads[0].qualificationTier, lead.qualificationTier);
    assert.equal(dossier.sourceSnapshot.leads[0].tier, lead.tier);
    if (candidate >= 0) assert.equal(dossier.sourceSnapshot.hsReviews[0].reviewStatus, 'rejected');
    assert.ok(dossier.contacts.some(({ type }) => type === 'phone'));
    assert.ok(dossier.contacts.every(({ evidenceIds }) => evidenceIds.every((id) =>
      dossier.evidenceRecords.find((record) => record.id === id)?.origin === 'fixture')));
    assert.ok(!dossier.facts.some(({ value }) => value === 'injected'));
    const dossierPath = endpoint + '/' + dossier.id;
    const dossierFile = path.join(directory, 'dossiers', dossier.id + '.json');
    const bytes = await fs.readFile(dossierFile);
    assert.deepEqual(JSON.parse(bytes), dossier);
    const collected = await trace(directory);
    assert.ok(collected.length > before.length);
    assert.ok(collected.slice(before.length).every(({ host }) => host === 'www.vietsink.vn'));
    assert.deepEqual((await get(endpoint, json(input))).dossier, dossier);
    assert.deepEqual((await get(dossierPath)).dossier, dossier);
    assert.deepEqual(await trace(directory), collected);
    await restart();
    assert.deepEqual((await get(dossierPath)).dossier, dossier);
    assert.equal((await get('/api/health')).capabilities.search.capabilityState, 'configured_untested');
    assert.deepEqual(await trace(directory), collected);
    assert.deepEqual(await fs.readFile(dossierFile), bytes);
    const { dossier: refreshed } = await get(endpoint, json({ ...input, refresh: true }));
    assert.equal(refreshed.version, 2);
    assert.equal(refreshed.previousDossierId, dossier.id);
    assert.notEqual(refreshed.id, dossier.id);
    assert.notEqual(refreshed.budgetUsage.allocationId, dossier.budgetUsage.allocationId);
    assert.equal(refreshed.budgetUsage.used.page, 1);
    assert.deepEqual(await fs.readFile(dossierFile), bytes);
    assert.deepEqual(await fs.readFile(runPathOnDisk), runBytes);
    assert.deepEqual(await fs.readFile(indexPath), indexBytes);
    const phone = dossier.contacts.find(({ type }) => type === 'phone');
    t.diagnostic(JSON.stringify({ runId: dossier.runId, companyId: dossier.companyId, dossierId: dossier.id, version: dossier.version,
      resultStatus: dossier.resultStatus, origin: dossier.evidenceOrigin, reviewStatus: dossier.sourceSnapshot.leads[0].reviewStatus,
      phone, source: dossier.evidenceRecords.find(({ id }) => id === phone.evidenceIds[0]), used: dossier.budgetUsage.used,
      allocationId: dossier.budgetUsage.allocationId, diskMatchesGet: true, restartMatchesGet: true, unchangedRunAndIndex: true }));
  });
});

test('actual loopback write failure releases the same scope and research has an independent limiter', async () => {
  await withFixtureServer({ search: 'm21', budget: { maxSearchCalls: 1, maxPageRequests: 1 },
    research: { rateLimit: 3, failPublication: true } }, async ({ directory, request, get }) => {
    const { run } = await get('/api/lead-discovery', json(discovery));
    const input = { runId: run.id, companyId: run.companies[0].id };
    const { dossier: initial } = await get(endpoint, json(input));
    const dossierDirectory = path.join(directory, 'dossiers');
    const original = path.join(dossierDirectory, initial.id + '.json');
    const initialBytes = await fs.readFile(original);
    await fs.writeFile(path.join(directory, 'fail-publication'), 'fixture control');
    await expectStatus(await request(endpoint, json({ ...input, refresh: true })), 500, 'DOSSIER_STORAGE_ERROR');
    assert.deepEqual(await fs.readdir(dossierDirectory), [initial.id + '.json']);
    assert.deepEqual(await fs.readFile(original), initialBytes);
    const { dossier } = await get(endpoint, json({ ...input, refresh: true }));
    assert.equal(dossier.version, 2);
    assert.equal(dossier.previousDossierId, initial.id);
    await expectStatus(await request(endpoint, json(input)), 429, 'RESEARCH_RATE_LIMITED');
    assert.equal((await request('/api/lead-discovery', json(discovery))).status, 200);
  });
});

test('a concurrent authenticated review stays separate and a disconnected request saves only acquired material', async () => {
  await withFixtureServer({ search: 'm21', budget: { maxSearchCalls: 1, maxPageRequests: 1 },
    research: { trace: true, holdContact: true } }, async ({ baseUrl, directory, request, get }) => {
    const { run } = await get('/api/lead-discovery', json(discovery));
    const companyId = run.companies[0].id;
    const leadId = run.leads[0].id;
    const input = { runId: run.id, companyId };
    const cookie = await registerFixtureReviewer(baseUrl);
    const runPath = '/api/lead-discovery/runs/' + run.id;
    await get(runPath + '/leads/' + leadId, json({ status: 'rejected', reviewNote: 'before request' }, 'PATCH', { Cookie: cookie }));
    const client = http.request(baseUrl + endpoint, json(input));
    client.on('error', () => {});
    client.end(JSON.stringify(input));
    try {
      await eventually(async () => (await trace(directory)).some(({ kind, pathname }) => kind === 'page' && pathname === '/contact'));
      await get(runPath + '/leads/' + leadId, json({ status: 'approved', reviewNote: 'during request' }, 'PATCH', { Cookie: cookie }));
      const afterReview = await fs.readFile(path.join(directory, run.id + '.json'));
      client.destroy();
      await eventually(async () => (await trace(directory)).some(({ kind }) => kind === 'page_cancelled'));
      const dossierDirectory = path.join(directory, 'dossiers');
      const filename = await eventually(async () => {
        const files = await fs.readdir(dossierDirectory).catch((error) => error.code === 'ENOENT' ? [] : Promise.reject(error));
        return files.find((name) => name.endsWith('.json'));
      });
      const dossier = JSON.parse(await fs.readFile(path.join(dossierDirectory, filename), 'utf8'));
      assert.equal(dossier.sourceSnapshot.leads[0].reviewStatus, 'rejected');
      assert.equal(dossier.sourceSnapshot.leads[0].reviewNote, 'before request');
      assert.equal(dossier.resultStatus, 'partial');
      assert.ok(dossier.budgetUsage.reasons.includes('cancelled'));
      assert.equal(dossier.budgetUsage.used.search, 0);
      assert.equal(dossier.budgetUsage.used.page, 2);
      assert.deepEqual(await fs.readFile(path.join(directory, run.id + '.json')), afterReview);
      assert.equal((await get(runPath)).run.leads[0].reviewStatus, 'approved');
    } finally {
      client.destroy();
    }
  });
});

test('a real route records the search Provider HTTP 200 business failure and retains prior facts', async () => {
  await withFixtureServer({ search: 'm21', budget: { maxSearchCalls: 1, maxPageRequests: 1 },
    research: { businessError: true } }, async ({ get }) => {
    const { run } = await get('/api/lead-discovery', json(discovery));
    const { dossier } = await get(endpoint, json({ runId: run.id, companyId: run.companies[0].id }));
    assert.equal(dossier.resultStatus, 'partial');
    assert.ok(dossier.facts.some(({ field, status }) => field === 'companyName' && status === 'supported'));
    assert.ok(dossier.queryExecutions.some(({ status, httpStatus, errorCode }) =>
      status === 'failed' && httpStatus === 200 && errorCode === 'SERPAPI_BUSINESS_ERROR'));
    assert.equal((await get('/api/health')).capabilities.search.capabilityState, 'error');
  });
});
for (const uppercasePageName of [false, true]) {
  const scenario = uppercasePageName ? 'letter-case variant' : 'same spelling';
  test('R1 loopback confirms and retains the search-document evidence through restart: ' + scenario, async (t) => {
    await withFixtureServer({ search: 'm21', budget: { maxSearchCalls: 1, maxPageRequests: 0 },
      research: { trace: true, failRefresh: true, uppercasePageName } }, async ({ directory, get, restart }) => {
      const { run } = await get('/api/lead-discovery', json(discovery));
      const company = run.companies[0];
      assert.deepEqual(run.budgetUsage.used, { search: 1, page: 0 });
      assert.deepEqual(company.identityProfile.names, []);
      assert.ok(company.facts.some(({ field, status, evidenceIds }) => field === 'companyName' && status === 'supported'
        && evidenceIds.every((id) => run.evidenceRecords.some((record) => record.id === id && record.sourceType === 'search_snippet'))));
      const input = { runId: run.id, companyId: company.id };
      const runFile = path.join(directory, run.id + '.json');
      const indexFile = path.join(directory, 'index.json');
      const before = await Promise.all([fs.readFile(runFile), fs.readFile(indexFile)]);
      const dossierFile = (id) => path.join(directory, 'dossiers', id + '.json');
      const { dossier: first } = await get(endpoint, json(input));
      assert.equal(first.resultStatus, uppercasePageName ? 'partial' : 'complete');
      const firstNames = first.facts.filter(({ field }) => field === 'companyName');
      if (uppercasePageName) {
        assert.deepEqual(new Set(firstNames.map(({ value }) => value)), new Set([company.companyName, company.companyName.toUpperCase()]));
        assert.ok(firstNames.every(({ status }) => status === 'conflicting'));
      }
      assert.equal(first.scopeAssessment.identity.status, 'supported');
      assert.deepEqual(first.contacts.map(({ type }) => type).sort(), ['email', 'phone']);
      const firstBytes = await fs.readFile(dossierFile(first.id));
      assert.deepEqual(JSON.parse(firstBytes), first);

      await fs.writeFile(path.join(directory, 'fail-refresh'), 'fixture control');
      const { dossier: next } = await get(endpoint, json({ ...input, refresh: true }));
      assert.equal(next.resultStatus, 'partial');
      assert.equal(next.version, 2);
      assert.notEqual(next.id, first.id);
      assert.equal(next.previousDossierId, first.id);
      assert.equal(next.budgetUsage.trigger, 'explicit_refresh');
      assert.notEqual(next.budgetUsage.allocationId, first.budgetUsage.allocationId);
      assert.ok(next.budgetUsage.used.search > 0 && next.budgetUsage.used.page > 0);
      assert.ok(next.budgetUsage.pageExecutions.every(({ status, httpStatus }) => status === 'failed' && httpStatus === 503));
      assert.ok(next.queryExecutions.every(({ status, httpStatus }) => status === 'failed' && httpStatus === 503));
      assert.deepEqual(next.contacts, first.contacts);
      assert.deepEqual(next.facts, first.facts);
      assert.deepEqual(next.scopeAssessment.identity, first.scopeAssessment.identity);
      assert.deepEqual(next.evidenceRecords, first.evidenceRecords);
      assert.ok(next.reasons.some(({ code }) => code === 'REFRESH_NO_NEW_OBSERVATION'));
      assert.ok(next.reasons.some(({ code }) => code === 'PRIOR_OBSERVATIONS_RETAINED'));
      assert.deepEqual(JSON.parse(await fs.readFile(dossierFile(next.id))), next);
      const afterRefresh = await trace(directory);
      for (const reopen of [false, true]) {
        if (reopen) await restart();
        assert.deepEqual((await get(endpoint, json(input))).dossier, next);
        assert.deepEqual((await get(endpoint + '/' + next.id)).dossier, next);
        assert.deepEqual((await get(endpoint + '/' + first.id)).dossier, first);
        assert.deepEqual(await trace(directory), afterRefresh);
      }
      assert.deepEqual(await fs.readFile(dossierFile(first.id)), firstBytes);
      assert.deepEqual(await Promise.all([fs.readFile(runFile), fs.readFile(indexFile)]), before);
      t.diagnostic(JSON.stringify({ fixture: 'M21_R1_HTTP', scenario, firstNames, runId: run.id, companyId: company.id, previousDossierId: first.id,
        dossierId: next.id, resultStatuses: [first.resultStatus, next.resultStatus], used: [first.budgetUsage.used, next.budgetUsage.used],
        allocations: [first.budgetUsage.allocationId, next.budgetUsage.allocationId],
        contacts: next.contacts.map(({ id, type, observedAt, evidenceIds }) => ({ id, type, observedAt, evidenceIds })),
        retainedEvidenceCount: next.evidenceRecords.length, diskMatchesPost: true, restartMatchesGet: true, runAndIndexUnchanged: true }));
    });
  });
}
