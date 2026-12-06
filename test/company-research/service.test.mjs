import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { JsonDossierRepository } from '../../src/company-research/json-dossier-repository.js';
import { researchCompany } from '../../src/company-research/service.js';
import { JsonLeadRepository } from '../../src/lead-discovery/storage/json-lead-repository.js';
import { alpha, alphaId, html, origin, runFor, url } from './fixture.mjs';

const request = { runId: 'run-alpha', companyId: alphaId };
const savedContacts = '<a href="mailto:sales@alphasupplies.example">Sales</a><a href="tel:+84281234567">Phone</a>';

async function withResearch(company, check) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'recon-m21-service-'));
  try {
    const leadRepository = new JsonLeadRepository({ directory: path.join(directory, 'runs') });
    await leadRepository.saveRun(runFor(company));
    const dossierRepository = new JsonDossierRepository({ directory: path.join(directory, 'dossiers') });
    await check({ leadRepository, dossierRepository, evidenceOrigin: origin });
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

test('strict server snapshot lookup has no side effects for missing and inconsistent IDs', async () => {
  await withResearch(alpha(), async (deps) => {
    const other = runFor({ ...alpha(), id: 'company_elsewhere' });
    await deps.leadRepository.saveRun({ ...other, id: 'other-run' });
    let calls = 0;
    deps.searchProviders = [{ async search() { calls++; return []; } }];
    deps.pageFetcher = { async fetch() { calls++; } };
    await assert.rejects(researchCompany({ ...request, companyId: 'company_elsewhere' }, deps), { statusCode: 404 });
    await assert.rejects(researchCompany({ ...request, runId: 'absent' }, deps), { statusCode: 404 });
    await assert.rejects(researchCompany({ ...request, refresh: 'true' }, deps), { statusCode: 400 });
    const run = await deps.leadRepository.getRun(request.runId);
    run.companies[0].facts[0].evidenceIds = ['missing'];
    await deps.leadRepository.saveRun(run);
    await assert.rejects(researchCompany(request, deps), { statusCode: 409, researchCode: 'INCONSISTENT_SOURCE_EVIDENCE' });
    assert.equal(calls, 0);
    await assert.rejects(fs.access(deps.dossierRepository.directory), { code: 'ENOENT' });
  });
});

test('concurrent cache, refresh, origin and reviewed snapshot select immutable versions', async () => {
  await withResearch(alpha({ contacts: savedContacts }), async (deps) => {
    let calls = 0;
    deps.pageFetcher = { async fetch(link) {
      calls++;
      return { status: 200, url: link, html: html({ contacts: savedContacts }), retrievedAt: '2025-03-10T12:00:00Z' };
    } };
    const another = { ...deps, dossierRepository: new JsonDossierRepository({ directory: deps.dossierRepository.directory }) };
    const [initial, duplicate] = await Promise.all([researchCompany(request, deps), researchCompany(request, another)]);
    assert.deepEqual(duplicate, initial);
    assert.equal(initial.resultStatus, 'complete');
    assert.equal(calls, 0);
    const oldFile = path.join(deps.dossierRepository.directory, initial.id + '.json');
    const oldBytes = await fs.readFile(oldFile);
    const [second, third] = await Promise.all([researchCompany({ ...request, refresh: true }, deps),
      researchCompany({ ...request, refresh: true }, another)]);
    assert.deepEqual([initial.version, second.version, third.version], [1, 2, 3]);
    assert.equal(second.previousDossierId, initial.id);
    assert.equal(third.previousDossierId, second.id);
    assert.equal(second.budgetUsage.trigger, 'explicit_refresh');
    assert.notEqual(second.budgetUsage.allocationId, third.budgetUsage.allocationId);
    assert.equal(calls, 2);
    assert.ok(second.contacts.some(({ observedAt }) => observedAt === '2025-03-10T12:00:00Z'));
    assert.deepEqual(await fs.readFile(oldFile), oldBytes);
    assert.deepEqual(await researchCompany(request, deps), third);
    const run = await deps.leadRepository.getRun(request.runId);
    await deps.leadRepository.reviewLead(request.runId, run.leads[0].id, { status: 'approved', reviewNote: 'review changed' });
    const fourth = await researchCompany(request, deps);
    assert.equal(fourth.version, 4);
    assert.equal(fourth.previousDossierId, third.id);
    assert.notEqual(fourth.inputHash, third.inputHash);
    assert.equal(fourth.sourceSnapshot.leads[0].reviewStatus, 'approved');
    assert.equal(initial.sourceSnapshot.leads[0].reviewStatus, 'rejected');
    const otherOrigin = await researchCompany(request, { ...deps, evidenceOrigin: 'live', pageFetcher: null });
    assert.equal(otherOrigin.version, 1);
    assert.notEqual(otherOrigin.id, fourth.id);
    assert.deepEqual(otherOrigin.contacts, []);
    assert.equal(otherOrigin.scopeAssessment.identity.status, 'unknown');
  });
});

test('refresh failures, zero budget and cancelled queued requests leave usable prior observations intact', async () => {
  await withResearch(alpha(), async (deps) => {
    const controller = new AbortController();
    let started;
    let unblock;
    const pageStarted = new Promise((resolve) => { started = resolve; });
    const release = new Promise((resolve) => { unblock = resolve; });
    let calls = 0;
    deps.pageFetcher = { async fetch(link) {
      calls++;
      started();
      await release;
      return { status: 200, url: link, html: html({ contacts: savedContacts }), retrievedAt: '2025-03-10T12:00:00Z' };
    } };
    const pending = researchCompany(request, deps);
    await pageStarted;
    const queued = assert.rejects(researchCompany({ ...request, refresh: true, signal: controller.signal }, deps),
      { researchCode: 'RESEARCH_CANCELLED' });
    controller.abort();
    unblock();
    const initial = await pending;
    await queued;
    assert.equal(calls, 1);
    assert.equal(initial.resultStatus, 'complete');
    const failed = await researchCompany({ ...request, refresh: true }, { ...deps,
      pageFetcher: { async fetch() { throw new Error('fixture failure'); } } });
    const zero = await researchCompany({ ...request, refresh: true }, { ...deps, budgetLimits: { maxPageRequests: 0, maxSearchCalls: 0 } });
    assert.deepEqual([initial.version, failed.version, zero.version], [1, 2, 3]);
    for (const newVersion of [failed, zero]) {
      assert.equal(newVersion.resultStatus, 'partial');
      assert.deepEqual(newVersion.contacts, initial.contacts);
      assert.ok(newVersion.reasons.some(({ code }) => code === 'REFRESH_NO_NEW_OBSERVATION'));
      assert.ok(newVersion.reasons.some(({ code }) => code === 'PRIOR_OBSERVATIONS_RETAINED'));
    }
    assert.deepEqual(zero.budgetUsage.used, { search: 0, page: 0 });
  });
});

test('two runs for the same company retain their own product and country decisions', async () => {
  await withResearch(alpha({ contacts: savedContacts }), async (deps) => {
    deps.searchProviders = [{ async search() { return []; } }];
    const original = await researchCompany(request, deps);
    const other = await deps.leadRepository.getRun(request.runId);
    other.id = 'other-product-market';
    other.country = { country: 'CN', name: 'China' };
    other.product = { originalName: 'cotton socks', vocabulary: { en: ['cotton socks'] } };
    await deps.leadRepository.saveRun(other);
    const separated = await researchCompany({ ...request, runId: other.id }, deps);
    assert.equal(original.scopeAssessment.country.status, 'matched');
    assert.equal(original.scopeAssessment.product.status, 'matched');
    assert.equal(separated.scopeAssessment.country.status, 'mismatched');
    assert.notEqual(separated.scopeAssessment.product.status, 'matched');
    assert.notEqual(separated.inputHash, original.inputHash);
    assert.equal(separated.previousDossierId, null);
    assert.deepEqual(await researchCompany(request, deps), original);
  });
});