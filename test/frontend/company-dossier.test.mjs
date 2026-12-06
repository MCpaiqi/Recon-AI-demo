import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toCompanyDossierView } from '../../public/company-dossier.js';
import { buildDossierDraft } from '../../src/company-research/dossier-model.js';
import { restoreResearchSource } from '../../src/company-research/source-company.js';
import { createContact } from '../../src/evidence/evidence-record.js';
import { alpha, alphaId, observedAt, runFor } from '../company-research/fixture.mjs';

const company = alpha();
company.contacts = [createContact('email', 'sales@alphasupplies.example', company.evidenceRecords[0], { observed: true })];
const source = restoreResearchSource(runFor(company), alphaId, { evidenceOrigin: 'fixture' });

function dossier() {
  const draft = buildDossierDraft({ source, acquisition: {
    company: source.company, successfulLookups: 1, reasons: [], diagnosticEvidence: [],
    queryPlan: [], queryExecutions: [], budgetUsage: { searchCalls: 0, documentPlan: [] }
  }, generatedAt: observedAt });
  return structuredClone({ ...draft, id: '11111111-1111-4111-8111-111111111111', version: 1 });
}

test('projects original observations independently of completeness, matching and review', () => {
  const input = dossier();
  input.resultStatus = 'complete';
  input.scopeAssessment.product.status = 'mismatched';
  const contact = input.contacts.find(({ type }) => type === 'email');
  assert.ok(contact);
  const original = input.evidenceRecords.find(({ id }) => id === contact.evidenceIds[0]);
  input.evidenceRecords.push({ ...original, id: 'ev_other', provider: 'second', sourceRecordId: 'record-2', retrievedAt: null },
    { ...original, id: 'ev_trade', sourceType: 'trade_record', sourceUrl: null, provider: 'customs',
      sourceRecordId: 'row-1', eventAt: '2024-03-01', retrievedAt: null, excerpt: '<b>trade text</b>' });
  input.companyEvidenceIds.push('ev_other', 'ev_trade');
  input.contacts.push({ ...contact, id: 'second', value: contact.value.toUpperCase(), observedAt: null, evidenceIds: ['ev_other', 'ev_other'] },
    { ...contact, id: 'third', evidenceIds: ['ev_other'] });
  input.sourceSnapshot.leads[0].leadScore = 0;
  input.sourceSnapshot.leads[0].reviewNote = '<img src=x onerror=alert(1)>';
  const view = toCompanyDossierView(input);
  assert.equal(view.resultStatus, 'complete');
  assert.equal(view.scopeAssessment.product.status, 'mismatched');
  assert.equal(view.evidenceOrigin, 'fixture');
  assert.equal(view.sourceSnapshot.leads[0].leadScore, 0);
  assert.equal(view.sourceSnapshot.leads[0].reviewNote, input.sourceSnapshot.leads[0].reviewNote);
  assert.ok(view.uncertainties.some(({ field }) => field === 'phone'));
  assert.equal(view.contacts.filter(({ type }) => type === 'email').length, 3);
  assert.equal(view.contacts.find(({ id }) => id === 'second').observedAt, null);
  assert.deepEqual(view.contacts.find(({ id }) => id === 'second').evidenceIds, ['ev_other']);
  assert.equal(view.evidenceById.get('ev_other').sourceUrl, view.evidenceById.get(original.id).sourceUrl);
  assert.equal(view.evidenceById.get('ev_other').sourceRecordId, 'record-2');
  assert.equal(view.evidenceById.get('ev_trade').sourceUrl, null);
  assert.equal(view.evidenceById.get('ev_trade').eventAt, '2024-03-01');
  assert.equal(view.evidenceById.get('ev_trade').excerpt, '<b>trade text</b>');
  assert.equal(view.budgetUsage.searchCalls, 0);
  for (const status of ['partial', 'empty', 'unavailable']) {
    assert.equal(toCompanyDossierView({ ...input, resultStatus: status }).resultStatus, status);
  }
});

test('keeps HS references and diagnostic observations separate and removes unsafe links', () => {
  const input = dossier();
  const evidence = input.evidenceRecords[0];
  input.evidenceRecords.push({ ...evidence, id: 'ev_hs', sourceType: 'hs_tariff_database', sourceUrl: 'https://user:secret@example.test' },
    { ...evidence, id: 'ev_search', sourceType: 'search_snippet', sourceUrl: 'javascript:alert(1)' });
  input.context.hsCandidates = [null, { globalHsCode: { code: '732410', evidenceRecordIds: ['ev_hs'] }, evidenceRecordIds: ['ev_hs'] }];
  input.searchObservations = [{ queryId: 'q1', sourceUrl: 'javascript:alert(1)', evidenceIds: ['ev_search'] }];
  input.scopeAssessment.product.evidenceIds = ['ev_hs'];
  const contact = input.contacts[0];
  input.contacts.push({ ...contact, id: 'unsafe', value: 'sales@example.test?subject=bad' });
  const view = toCompanyDossierView(input);
  assert.equal(view.evidenceById.get('ev_hs').sourceUrl, null);
  assert.equal(view.evidenceById.get('ev_search').sourceUrl, null);
  assert.equal(view.contacts.find(({ id }) => id === 'unsafe').href, null);
  assert.deepEqual(view.context.hsCandidates[1].globalHsCode.evidenceRecordIds, ['ev_hs']);
  assert.deepEqual(view.searchObservations[0].evidenceIds, ['ev_search']);
  assert.ok(!view.companyEvidenceIds.includes('ev_search'));
  input.facts[0].evidenceIds = ['ev_search'];
  assert.throws(() => toCompanyDossierView(input));
});

test('rejects invalid metadata, foreign origin, conflicting record IDs and invalid references', () => {
  for (const corrupt of [
    (input) => { input.id = '../bad'; },
    (input) => { input.version = 0; },
    (input) => { input.evidenceOrigin = 'user'; },
    (input) => { input.evidenceRecords[0].origin = 'live'; },
    (input) => { input.evidenceRecords.push({ ...input.evidenceRecords[0], excerpt: 'different' }); },
    (input) => { input.contacts[0].evidenceIds = []; },
    (input) => { input.scopeAssessment.country.evidenceIds = ['missing']; }
  ]) {
    const input = dossier();
    corrupt(input);
    assert.throws(() => toCompanyDossierView(input));
  }
});
