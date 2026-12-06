import test from 'node:test';
import assert from 'node:assert/strict';
import { createContact, createEvidence, createFact, mergeCompanyEvidence } from '../../src/evidence/evidence-record.js';
import { restoreResearchSource } from '../../src/company-research/source-company.js';
import { createLeadDiscoveryEngine } from '../../src/lead-discovery/index.js';
import { createProviderResponse } from '../../src/lead-discovery/acquisition/trade-data-provider.js';
import { createResearchInputHash } from '../../src/company-research/dossier-model.js';
import { alpha, alphaId, extract, html, origin, observedAt, runFor } from './fixture.mjs';

const restore = (run, evidenceOrigin = origin) => restoreResearchSource(run, alphaId, { evidenceOrigin });

test('restores only the selected company and preserves no-URL trade observations', () => {
  const company = alpha();
  const trade = createEvidence({ sourceType: 'trade_data', provider: 'fixture-trade', sourceRecordId: 'row-1',
    retrievedAt: observedAt, excerpt: 'Importer country: VN', origin });
  company.evidenceRecords.push(trade);
  company.evidenceRecordIds.push(trade.id);
  company.facts.push(createFact('importerCountry', 'VN', trade));
  const beta = { ...extract(html({ name: 'Beta LLC' }), 'https://beta.example/'), id: 'company_beta' };
  const run = runFor(company, beta);
  run.evidenceRecords.reverse();
  const source = restore(run);
  assert.deepEqual(new Set(source.evidenceRecords.map(({ id }) => id)), new Set(company.evidenceRecordIds));
  assert.deepEqual(source.evidenceRecords.find(({ id }) => id === trade.id), trade);
  assert.deepEqual(source.sourceSnapshot.leads.map(({ id }) => id), ['lead-0']);
  assert.equal(source.context.targetCompanyTypes, null);
  source.company.facts.pop();
  assert.equal(run.companies[0].facts.at(-1).field, 'importerCountry');
});

test('legacy missing references and flat contacts stay unknown', () => {
  const run = runFor({ id: alphaId, companyName: 'Alpha Supplies Ltd', email: ['flat@example.test'], evidenceIds: ['missing'] });
  const source = restore(run);
  assert.deepEqual(source.company.contacts, []);
  assert.deepEqual(source.evidenceRecords, []);
  assert.ok(source.reasons.some(({ code }) => code === 'LEGACY_SOURCE_GAPS'));
});

test('rejects duplicate companies and conflicting or out-of-owner canonical evidence', () => {
  for (const corrupt of [
    (run) => run.companies.push(run.companies[0]),
    (run) => { run.companies[0].facts[0].evidenceIds = [run.companies[1].evidenceRecordIds[0]]; },
    (run) => { run.companies[0].facts[0].evidenceIds = ['dangling']; },
    (run) => { run.evidenceRecords.push({ ...run.evidenceRecords[0], excerpt: 'changed' }); }
  ]) {
    const run = runFor(alpha(), { ...alpha(), id: 'company_beta' });
    corrupt(run);
    assert.throws(() => restore(run), { statusCode: 409 });
  }
});

test('hash ignores unrelated records and access time, and binds review, product, country and origin', () => {
  const run = runFor(alpha(), { ...alpha(), id: 'company_beta' });
  const hash = (value, executionOrigin) => createResearchInputHash(restore(value, executionOrigin));
  const initial = hash(run);
  const reordered = structuredClone(run);
  reordered.evidenceRecords.reverse();
  reordered.companies[1].companyName = 'Elsewhere';
  reordered.leads[1].reviewNote = 'unrelated';
  reordered.companies[0].lastAccessedAt = observedAt;
  assert.equal(hash(reordered), initial);
  for (const update of [
    (copy) => { copy.id = 'different-run'; },
    (copy) => { copy.product.originalName = 'Other product'; },
    (copy) => { copy.country.country = 'CN'; },
    (copy) => { copy.leads[0].reviewNote = 'new review'; },
    (copy) => { copy.hsCodes.push({ globalHsCode: { code: '732410' }, reviewStatus: 'rejected' }); }
  ]) {
    const copy = structuredClone(run);
    update(copy);
    assert.notEqual(hash(copy), initial);
  }
  assert.notEqual(hash(run, 'live'), initial);
  assert.deepEqual(restore(run, 'live').company.facts.filter(({ status }) => status === 'supported'), []);
});

test('keeps M1 trade-row tariff mappings separate and rejects unrelated company evidence in HS slots', async () => {
  const name = 'Separated Importer Ltd';
  const common = { importerName: name, importerOrganizationId: 'separated-org', companyType: 'importer',
    dataStatus: 'confirmed', shipmentCount: 20 };
  const engine = await createLeadDiscoveryEngine({
    evidenceOrigin: origin,
    aiProvider: { async generateJson({ kind }) {
      if (kind === 'product_concept') return { category: 'sink', material: ['stainless steel'], application: ['kitchen'], synonyms: [] };
      if (kind === 'product_vocabulary') return { vi: ['chậu rửa inox'], en: ['stainless steel sink'] };
      return [{ code: '732410', description: 'Stainless steel sinks', confidence: 0.9, reason: 'fixture', source: 'fixture' }];
    } },
    countryHsProviders: [{ name: 'authoritative-tariff-fixture', async mapHsCodes() {
      return [{ globalHs6: '732410', countryHsCode: '73241010', description: 'Stainless steel kitchen sinks',
        authoritative: true, source: 'fixed-tariff', evidenceType: 'tariff_database', sourceUrl: 'https://tariff.example/73241010' }];
    } }],
    dataProviders: [{ name: 'fixture-trade', async searchImporters(query) {
      return createProviderResponse({ query, provider: this.name, sourceType: 'api', results: [
        { ...common, sourceRecordId: 'local-description', importerCountry: 'VN', productDescription: 'stainless steel kitchen sinks' },
        { ...common, sourceRecordId: 'unlocated-code', hsCode: '73241010' }
      ] });
    } }]
  });
  const run = await engine.discover({ product: 'stainless steel kitchen sink', country: 'VN' });
  const company = run.companies.find(({ companyName }) => companyName === name);
  const unlocated = company.tradeObservations.find(({ sourceRecordId }) => sourceRecordId === 'unlocated-code');
  const record = run.evidenceRecords.find(({ id, sourceType }) => sourceType === 'hs_tariff_database'
    && unlocated.product.evidenceIds.includes(id));
  assert.ok(record);
  assert.ok(!company.evidenceRecordIds.includes(record.id));
  const source = restoreResearchSource(run, company.id, { evidenceOrigin: origin });
  assert.ok(source.contextEvidence.some(({ id }) => id === record.id));
  assert.ok(!source.evidenceRecords.some(({ id }) => id === record.id));

  const beta = alpha();
  run.evidenceRecords.push(...beta.evidenceRecords);
  run.hsCodes[0].evidenceRecordIds.push(beta.evidenceRecordIds[0]);
  assert.throws(() => restoreResearchSource(run, company.id, { evidenceOrigin: origin }), { statusCode: 409 });
});

test('mixed origin contacts use the observation timestamp of retained evidence only', () => {
  const company = alpha();
  const value = 'mixed@alphasupplies.example';
  const prior = createEvidence({ sourceType: 'company_website', sourceUrl: 'https://alphasupplies.example/',
    retrievedAt: observedAt, excerpt: value, origin });
  const live = createEvidence({ ...prior, id: 'ev_live_contact', origin: 'live', retrievedAt: '2025-03-10T12:00:00Z' });
  const withMixedOrigins = mergeCompanyEvidence(company,
    { evidenceRecords: [prior], contacts: [createContact('email', value, prior, { observed: true })] },
    { evidenceRecords: [live], contacts: [createContact('email', value, live, { observed: true })] });
  const source = restore(runFor({ ...company, ...withMixedOrigins }), 'live');
  assert.deepEqual(source.company.contacts[0].evidenceIds, [live.id]);
  assert.equal(source.company.contacts[0].observedAt, live.retrievedAt);
});