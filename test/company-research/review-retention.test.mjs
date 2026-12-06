import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { JsonDossierRepository } from '../../src/company-research/json-dossier-repository.js';
import { researchCompany } from '../../src/company-research/service.js';
import { createEvidence } from '../../src/evidence/evidence-record.js';
import { extractCompany } from '../../src/lead-discovery/company/company-extractor.js';
import { JsonLeadRepository } from '../../src/lead-discovery/storage/json-lead-repository.js';
import { alpha, alphaId, html, origin, observedAt, runFor, url, country, product } from './fixture.mjs';

const acquiredAt = '2025-03-10T12:00:00Z';
const contacts = '<a href="mailto:sales@alphasupplies.example">Sales</a>'
  + '<a href="tel:+84281234567">Phone</a>';
const input = { runId: 'run-alpha', companyId: alphaId };

function searchOnlyCompany() {
  const title = 'Alpha Supplies Ltd';
  const snippet = 'Alpha Supplies Ltd importer';
  const evidence = createEvidence({ sourceType: 'search_snippet', sourceUrl: url,
    title, excerpt: snippet, retrievedAt: observedAt, origin });
  const searchResult = { url, title, snippet, hits: [{ title, snippet, evidence }] };
  const extracted = extractCompany({ searchResult, page: null, country,
    productVocabulary: product.vocabulary, hsCodes: [], evidenceOrigin: origin });
  assert.equal(extracted.facts.find(({ field }) => field === 'companyName').status, 'supported');
  assert.deepEqual(extracted.identityProfile.names, []);
  return { ...extracted, id: alphaId, evidenceRecordIds: extracted.evidenceRecords.map(({ id }) => id) };
}

async function inspectFailedRefresh(t, company, { pageName, initialStatus = 'complete' } = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'm21-evidence-review-'));
  try {
    const leadRepository = new JsonLeadRepository({ directory: path.join(directory, 'runs') });
    const dossierRepository = new JsonDossierRepository({ directory: path.join(directory, 'dossiers') });
    const run = runFor(company);
    await leadRepository.saveRun(run);
    const runBytes = await fs.readFile(leadRepository.filePath(run.id));
    let pages = 0;
    let searches = 0;
    const dependencies = { leadRepository, dossierRepository, evidenceOrigin: origin,
      pageFetcher: { async fetch(link) {
        pages++;
        return { status: 200, url: link, html: html({ contacts, name: pageName }), retrievedAt: acquiredAt };
      } },
      searchProviders: [{ name: 'isolated-review-fixture', async search() { searches++; return []; } }] };
    const initial = await researchCompany(input, dependencies);
    assert.equal(initial.version, 1);
    assert.equal(initial.resultStatus, initialStatus);
    assert.equal(initial.scopeAssessment.identity.status, 'supported');
    assert.equal(initial.contacts.length, 2);
    assert.ok(initial.contacts.every(({ observedAt: at }) => at === acquiredAt));
    const oldPath = path.join(dossierRepository.directory, initial.id + '.json');
    const oldBytes = await fs.readFile(oldPath);

    const failedDependencies = { ...dependencies,
      pageFetcher: { async fetch() { pages++; throw new Error('isolated page outage'); } },
      searchProviders: [{ name: 'isolated-review-fixture', async search() {
        searches++;
        throw new Error('isolated search outage');
      } }] };
    const refreshed = await researchCompany({ ...input, refresh: true }, failedDependencies);
    assert.equal(refreshed.version, 2);
    assert.notEqual(refreshed.id, initial.id);
    assert.equal(refreshed.previousDossierId, initial.id);
    assert.equal(refreshed.inputHash, initial.inputHash);
    assert.equal(refreshed.resultStatus, 'partial');
    assert.equal(refreshed.budgetUsage.trigger, 'explicit_refresh');
    assert.notEqual(refreshed.budgetUsage.allocationId, initial.budgetUsage.allocationId);
    assert.ok(refreshed.reasons.some(({ code }) => code === 'REFRESH_NO_NEW_OBSERVATION'));
    const afterRefreshCalls = { pages, searches };
    const cached = await researchCompany(input, failedDependencies);
    const reopened = new JsonDossierRepository({ directory: dossierRepository.directory });
    const oldRead = await reopened.getDossier(initial.id);
    const newRead = await reopened.getDossier(refreshed.id);
    assert.deepEqual(cached, refreshed);
    assert.deepEqual(oldRead, initial);
    assert.deepEqual(newRead, refreshed);
    assert.deepEqual({ pages, searches }, afterRefreshCalls, 'cache/ID reads must not collect');
    assert.deepEqual(await fs.readFile(oldPath), oldBytes, 'old version remains immutable');
    assert.deepEqual(await fs.readFile(leadRepository.filePath(run.id)), runBytes, 'source run is unchanged');

    const view = (dossier) => ({ version: dossier.version, status: dossier.resultStatus,
      contactCount: dossier.contacts.length, identity: dossier.scopeAssessment.identity.status });
    t.diagnostic(JSON.stringify({ initial: view(initial), refreshed: view(refreshed),
      cached: view(cached), oldIdRead: view(oldRead), newIdRead: view(newRead), calls: afterRefreshCalls,
      priorObservationsRetained: refreshed.reasons.some(({ code }) => code === 'PRIOR_OBSERVATIONS_RETAINED') }));

    // These are the required D5 assertions. No new evidence was obtained, so usable old
    // contacts and identity must survive with their original IDs, references and times.
    assert.deepEqual(refreshed.contacts, initial.contacts,
      'failed refresh must preserve prior attributable contact observations');
    assert.equal(refreshed.scopeAssessment.identity.status, 'supported');
    assert.deepEqual(refreshed.facts, initial.facts);
    const retained = new Set(refreshed.companyEvidenceIds);
    assert.ok(initial.companyEvidenceIds.every((id) => retained.has(id)));
    for (const record of initial.evidenceRecords.filter(({ id }) => initial.companyEvidenceIds.includes(id))) {
      assert.deepEqual(refreshed.evidenceRecords.find(({ id }) => id === record.id), record);
    }
    assert.ok(refreshed.reasons.some(({ code }) => code === 'PRIOR_OBSERVATIONS_RETAINED'));
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

test('positive control: an already corroborated source identity retains acquired observations on outage', async (t) => {
  await inspectFailedRefresh(t, alpha());
});

test('D5 regression: search-only source must retain observations corroborated by its exact document', async (t) => {
  await inspectFailedRefresh(t, searchOnlyCompany());
});

test('D5 regression: the confirmed document retains both original name observations when case differs', async (t) => {
  await inspectFailedRefresh(t, searchOnlyCompany(), { pageName: 'ALPHA SUPPLIES LTD', initialStatus: 'partial' });
});
