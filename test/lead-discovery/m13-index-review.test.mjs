import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createLeadDiscoveryEngine } from '../../src/lead-discovery/index.js';
import { JsonCompanyIndex } from '../../src/lead-discovery/storage/json-company-index.js';
import { createProviderResponse } from '../../src/lead-discovery/acquisition/trade-data-provider.js';
import { runTradeDataProviders } from '../../src/lead-discovery/acquisition/trade-data-runner.js';
import { deduplicateCompanies } from '../../src/lead-discovery/company/company-deduplicator.js';
import { companyIdentityProfile, createCompanyId } from '../../src/lead-discovery/company/company-identity.js';
import { tradeObservationIdentity } from '../../src/lead-discovery/acquisition/trade-observation.js';

const sink = 'stainless steel kitchen sinks';
const country = { country: 'VN', name: 'Vietnam', countryAliases: ['Vietnam', 'Viet Nam'] };
const aiProvider = { async generateJson({ task, input }) {
  if (task === 'product_vocabulary') return { en: [input.productConcept.originalName], vi: [input.productConcept.originalName] };
  return task === 'global_hs_candidates' ? [] : {};
} };
const standardRow = {
  importerName: 'Harbour Supply Ltd', importerCountry: 'VN', importerOrganizationId: 'harbour',
  sourceRecordId: 'shipment-one', productDescription: sink, shipmentDate: '2025-02-01',
  value: 50, currency: 'USD', retrievedAt: '2025-02-09T12:00:00Z'
};
const provider = (read, name = 'review-offline-trade') => ({ name, async searchImporters(query) {
  return createProviderResponse({ provider: this.name, query, sourceType: 'api',
    retrievedAt: '2025-02-09T12:00:00Z', results: read() });
} });
async function temporaryIndex(run) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'm13-independent-index-'));
  try { return await run(new JsonCompanyIndex({ file: path.join(directory, 'index.json') })); }
  finally { await fs.rm(directory, { recursive: true, force: true }); }
}
async function fullCompany(row, evidenceOrigin) {
  const result = await runTradeDataProviders({ providers: [provider(() => [row])], country, evidenceOrigin,
    productConcept: { originalName: sink }, productVocabulary: { en: [sink] }, hsCodes: [] });
  assert.equal(result.companies.length, 1, 'seed is an independently generated valid trade company');
  const company = result.companies[0];
  company.id = createCompanyId(company);
  return company;
}

test('sourceRecordId-bound source without URL survives cache-only rereads', () => temporaryIndex(async (companyIndex) => {
  let calls = 0;
  const engine = await createLeadDiscoveryEngine({ aiProvider, companyIndex, evidenceOrigin: 'live',
    dataProviders: [provider(() => ++calls === 1 ? [standardRow] : [])] });
  const runs = [];
  for (let i = 0; i < 4; i++) runs.push(await engine.discover({ product: sink, country: 'VN' }));
  assert.ok(runs.every((run) => run.companies.length === 1));
  assert.deepEqual(runs.map((run) => run.leads[0].scoreBreakdown.sourceReliability), [5, 5, 5, 5]);
  const source = runs[0].companies[0].sources.find(({ sourceType }) => sourceType === 'trade_data');
  assert.equal(source.sourceUrl, null);
  assert.equal(source.sourceRecordId, standardRow.sourceRecordId);
  for (const run of runs) {
    assert.deepEqual(run.companies[0].sources.find(({ sourceType }) => sourceType === 'trade_data'), source);
    assert.equal(run.leads[0].scoreBreakdown.recency, runs[0].leads[0].scoreBreakdown.recency);
    assert.deepEqual(run.evidenceRecords.filter(({ sourceRecordId }) => sourceRecordId === standardRow.sourceRecordId),
      runs[0].evidenceRecords.filter(({ sourceRecordId }) => sourceRecordId === standardRow.sourceRecordId));
  }
}));

test('the same source record number under two Providers remains independently attributable', () => temporaryIndex(async (companyIndex) => {
  let populate = true;
  const row = { ...standardRow, importerTaxId: '12345678' };
  const firstProvider = provider(() => populate ? [row] : [], 'one-trade-fixture');
  const secondProvider = provider(() => populate ? [row] : [], 'two-trade-fixture');
  const engine = await createLeadDiscoveryEngine({ aiProvider, companyIndex, evidenceOrigin: 'live',
    dataProviders: [firstProvider, secondProvider] });
  const input = { product: sink, country: 'VN' };
  const first = await engine.discover(input);
  populate = false;
  for (const run of [first, await engine.discover(input), await engine.discover(input)]) {
    assert.equal(run.companies.length, 1);
    const sources = run.companies[0].sources.filter(({ sourceType }) => sourceType === 'trade_data');
    assert.deepEqual(sources.map(({ provider }) => provider).sort(), [firstProvider.name, secondProvider.name]);
    assert.ok(sources.every(({ sourceRecordId, sourceUrl }) => sourceRecordId === standardRow.sourceRecordId && sourceUrl === null));
    assert.equal(run.leads[0].scoreBreakdown.sourceReliability, 5);
  }
}));

test('mixed-origin index preserves the surviving organization identity', () => temporaryIndex(async (companyIndex) => {
  const live = await fullCompany(standardRow, 'live');
  const fixture = await fullCompany({ ...standardRow, sourceRecordId: 'fixture-only-shipment' }, 'fixture');
  const [mixed] = deduplicateCompanies([live, fixture]);
  assert.equal(companyIdentityProfile(mixed).identifiers.length, 1);
  await fs.writeFile(companyIndex.file, JSON.stringify({ version: 1, companies: [mixed] }));
  const recall = await companyIndex.findCandidates({ countryCode: 'VN', productTerms: [sink], evidenceOrigin: 'live' });
  const engine = await createLeadDiscoveryEngine({ aiProvider, companyIndex, evidenceOrigin: 'live',
    dataProviders: [provider(() => [standardRow])] });
  const run = await engine.discover({ product: sink, country: 'VN' });
  assert.equal(recall.length, 1);
  assert.deepEqual(companyIdentityProfile(recall[0]).identifiers, companyIdentityProfile(live).identifiers);
  assert.equal(run.companies.length, 1, 'the same organization must remain one candidate after isolating the live half');
  assert.equal(run.companies[0].shipmentCount, 1);
  assert.equal(run.leads.length, 1);
  assert.equal(run.companies[0].id, live.id);
  for (const record of live.evidenceRecords) assert.deepEqual(run.evidenceRecords.find(({ id }) => id === record.id), record);
  assert.ok(run.evidenceRecords.every(({ sourceRecordId }) => sourceRecordId !== 'fixture-only-shipment'));
}));

test('mixed-origin name variants do not discard the valid live company', () => temporaryIndex(async (companyIndex) => {
  const live = await fullCompany(standardRow, 'live');
  const fixture = await fullCompany({ ...standardRow, importerName: 'Harbour Supply Limited', sourceRecordId: 'fixture-only-shipment' }, 'fixture');
  const [mixed] = deduplicateCompanies([live, fixture]);
  assert.equal(mixed.facts.filter((f) => f.field === 'companyName' && f.status === 'conflicting').length, 2);
  await fs.writeFile(companyIndex.file, JSON.stringify({ version: 1, companies: [mixed] }));
  const engine = await createLeadDiscoveryEngine({ aiProvider, companyIndex, evidenceOrigin: 'live' });
  const run = await engine.discover({ product: sink, country: 'VN' });
  assert.equal(run.reusedCompanyCount, 1, 'the surviving live name and identity have independent evidence');
  assert.equal(run.companies.length, 1);
  assert.equal(run.companies[0].companyName, 'Harbour Supply Ltd');
  assert.equal(run.companies[0].id, live.id);
  assert.equal(run.leads[0].qualificationTier, 'verified');
}));

test('reordered product arrays in an identical id-less shipment do not double count', () => temporaryIndex(async (companyIndex) => {
  let calls = 0;
  const products = ['single bowl stainless steel kitchen sinks', 'double bowl stainless steel kitchen sinks'];
  const engine = await createLeadDiscoveryEngine({ aiProvider, companyIndex, evidenceOrigin: 'live',
    dataProviders: [provider(() => {
      calls += 1;
      return calls <= 2 ? [{ ...standardRow, sourceRecordId: null, sourceUrl: 'https://trade.example/one-shipment',
        products: calls === 1 ? products : [...products].reverse() }] : [];
    })] });
  const runs = [];
  for (let i = 0; i < 3; i++) runs.push(await engine.discover({ product: sink, country: 'VN' }));
  assert.ok(runs.every((run) => run.companies.length === 1));
  assert.deepEqual(runs.map((run) => run.companies[0].shipmentCount), [1, 1, 1]);
  assert.deepEqual(runs.map((run) => run.companies[0].totalValue), [50, 50, 50]);
  assert.deepEqual(runs.map((run) => run.companies[0].tradeObservations.length), [1, 1, 1]);
  for (const run of runs) {
    const [observation] = run.companies[0].tradeObservations;
    assert.equal(observation.retrievedAt, standardRow.retrievedAt);
    for (const product of products) assert.ok(observation.reportedProducts.includes(product));
  }
}));

test('row identity treats HS and report lists as sets and retains individual product allocations', () => {
  const sinkPart = { products: [sink], hsCodes: ['732410', '73241010'], totalValue: 50, currency: 'USD' };
  const sockPart = { products: ['cotton socks'], hsCodes: ['611595'], totalValue: 30, currency: 'USD' };
  const record = { sourceRecordId: null, sourceUrl: 'https://trade.example/report', provider: 'review-offline-trade',
    reportedProducts: [sink, 'cotton socks'], reportedHsCodes: ['732410', '611595'],
    reportedMetrics: { totalValue: 80, currencies: ['USD', 'EUR'], suppliers: ['Alpha', 'Beta'] },
    reportedProductMetrics: [sinkPart, sockPart] };
  const reordered = { ...record, reportedProducts: [...record.reportedProducts].reverse(),
    reportedHsCodes: [...record.reportedHsCodes].reverse(),
    reportedMetrics: { ...record.reportedMetrics, suppliers: ['Beta', 'Alpha'], currencies: ['EUR', 'USD'] },
    reportedProductMetrics: [sockPart, { ...sinkPart, hsCodes: [...sinkPart.hsCodes].reverse() }] };
  assert.equal(tradeObservationIdentity(record), tradeObservationIdentity(reordered));
  assert.notEqual(tradeObservationIdentity(record), tradeObservationIdentity({ ...record,
    reportedProductMetrics: [{ ...sinkPart, totalValue: 30 }, { ...sockPart, totalValue: 50 }] }));
  assert.deepEqual(reordered.reportedHsCodes, ['611595', '732410']);
});

test('id-less shipment controls retain exact duplicates once and different reports separately', async (t) => {
  for (const distinct of [false, true]) {
    await t.test(distinct ? 'different reported shipments remain distinct' : 'exact repeat remains one shipment', () => temporaryIndex(async (companyIndex) => {
      let calls = 0;
      const base = { ...standardRow, sourceRecordId: null, sourceUrl: 'https://trade.example/control',
        products: ['single bowl stainless steel kitchen sinks', 'double bowl stainless steel kitchen sinks'], exporterName: 'Alpha' };
      const engine = await createLeadDiscoveryEngine({ aiProvider, companyIndex, evidenceOrigin: 'live',
        dataProviders: [provider(() => ++calls <= 2 ? distinct ? [base, { ...base, exporterName: 'Beta', value: 70 }] : [base] : [])] });
      const runs = [];
      for (let i = 0; i < 3; i++) runs.push(await engine.discover({ product: sink, country: 'VN' }));
      assert.ok(runs.every((run) => run.companies.length === 1));
      assert.deepEqual(runs.map((run) => run.companies[0].shipmentCount), distinct ? [2, 2, 2] : [1, 1, 1]);
      assert.deepEqual(runs.map((run) => run.companies[0].totalValue), distinct ? [120, 120, 120] : [50, 50, 50]);
    }));
  }
});

test('same-value id-less shipments with different reported suppliers stay distinct', () => temporaryIndex(async (companyIndex) => {
  let first = true;
  const row = { ...standardRow, sourceRecordId: null, sourceUrl: 'https://trade.example/supplier-list' };
  const engine = await createLeadDiscoveryEngine({ aiProvider, companyIndex, evidenceOrigin: 'live',
    dataProviders: [provider(() => first ? [{ ...row, suppliers: ['Alpha'] }, { ...row, suppliers: ['Beta'] }] : [])] });
  const input = { product: sink, country: 'VN' };
  const fresh = await engine.discover(input);
  first = false;
  const cached = await engine.discover(input);
  for (const run of [fresh, cached]) {
    const [company] = run.companies;
    assert.equal(company.shipmentCount, 2);
    assert.equal(company.totalValue, 100);
    assert.deepEqual([...company.suppliers].sort(), ['Alpha', 'Beta']);
  }
}));
