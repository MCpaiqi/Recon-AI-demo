import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { normalizeResearchReport } from '../../public/research-report.js';
import { toDiscoveryView } from '../../public/discovery-model.js';
import { runTradeDataProviders } from '../../src/lead-discovery/acquisition/trade-data-runner.js';
import { createProviderResponse } from '../../src/lead-discovery/acquisition/trade-data-provider.js';
import { createCompanyId } from '../../src/lead-discovery/company/company-identity.js';
import { deduplicateCompanies } from '../../src/lead-discovery/company/company-deduplicator.js';

import { registerFixtureReviewer, withFixtureServer } from './fixture-server.mjs';

function testWithFixture(name, options, check) {
  test(name, (t) => withFixtureServer(options, ({ get, ...fixture }) => check(get, t, fixture)));
}

function post(api, route, body) {
  return api(route, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
}

async function discover(api, options = {}) {
  const { run } = await post(api, '/api/lead-discovery', {
    product: { name: '不锈钢厨房水槽', description: '厨房用不锈钢水槽' },
    country: 'VN',
    targetCompanyTypes: ['importer', 'distributor'],
    ...options
  });
  return run;
}

function assertCapabilities(actual, model, search, pageFetch = 'configured_untested', tradeData = 'not_configured') {
  assert.ok(actual);
  for (const [name, state] of Object.entries({ model, search, pageFetch, tradeData })) {
    assert.equal(actual[name].capabilityState, state, name);
    if (['not_configured', 'configured_untested'].includes(state)) assert.equal(actual[name].checkedAt, null, name);
    else assert.ok(Number.isFinite(Date.parse(actual[name].checkedAt)), name);
  }
}

const m13Input = { product: { name: '不锈钢厨房水槽', description: '厨房用不锈钢水槽' },
  country: 'VN', targetCompanyTypes: ['importer', 'distributor'] };

testWithFixture('M1.3 D | truncated POST, JSON, GET and authenticated review preserve execution and evidence',
  { search: 'evidence', authoritativeHs: true, budget: { maxSearchCalls: 1, maxPageRequests: 1 } },
  async (api, t, { baseUrl, directory }) => {
    const { ok, run } = await post(api, '/api/lead-discovery', { ...m13Input, budgetLimits: { maxPageRequests: 1000 } });
    assert.equal(ok, true);
    assert.equal(run.resultStatus, 'partial');
    assert.deepEqual(run.budgetUsage.used, { search: 1, page: 1 });
    assert.deepEqual(run.budgetUsage.reasons, ['search_budget_exhausted', 'page_budget_exhausted']);
    assert.deepEqual(run.reasons.map(({ code }) => code), ['SEARCH_BUDGET_EXHAUSTED', 'PAGE_BUDGET_EXHAUSTED']);
    const executed = run.queryExecutions.find(({ status }) => status === 'succeeded');
    const planned = run.queryPlan.find(({ id }) => id === executed.queryId);
    assert.equal(planned.phase, 'initial');
    assert.equal(executed.resultCount, 4);
    assert.ok(run.queryExecutions.some(({ phase, status, reason }) => phase === 'enrichment' && status === 'skipped'
      && reason === 'search_budget_exhausted'));
    const [lead] = run.leads;
    const company = run.companies.find(({ id }) => id === lead.companyId);
    assert.ok(company.evidenceRecordIds.length);
    const pathname = '/api/lead-discovery/runs/' + run.id;
    const file = path.join(directory, run.id + '.json');
    assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), run);
    assert.deepEqual((await api(pathname)).run, run);
    const cookie = await registerFixtureReviewer(baseUrl);
    const { run: reviewed } = await api(pathname + '/leads/' + lead.id, {
      method: 'PATCH', headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'rejected', reviewNote: 'M1.3 fixture review' })
    });
    const reviewedLead = reviewed.leads.find(({ id }) => id === lead.id);
    assert.equal(reviewedLead.reviewStatus, 'rejected');
    assert.deepEqual(reviewed, { ...run, leads: run.leads.map((item) => item.id === lead.id ? {
      ...item, reviewStatus: 'rejected', reviewNote: 'M1.3 fixture review', reviewedAt: reviewedLead.reviewedAt,
      reviewedBy: reviewedLead.reviewedBy
    } : item) });
    assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), reviewed);
    assert.deepEqual((await api(pathname)).run, reviewed);
    const evidence = run.evidenceRecords.find(({ id }) => company.evidenceRecordIds.includes(id));
    t.diagnostic(JSON.stringify({ fixture: 'M13_HTTP_ROUNDTRIP', id: run.id, resultStatus: run.resultStatus,
      plan: planned, execution: executed, used: run.budgetUsage.used, reasons: run.budgetUsage.reasons,
      pageConcurrencyPeak: run.budgetUsage.pageConcurrencyPeak, perHostConcurrencyPeak: run.budgetUsage.perHostConcurrencyPeak,
      evidence: { id: evidence.id, sourceUrl: evidence.sourceUrl, retrievedAt: evidence.retrievedAt, origin: evidence.origin },
      companyId: company.id, leadId: lead.id, reviewStatus: reviewedLead.reviewStatus }));

    const legacy = { ...reviewed, id: 'm13-legacy-run' };
    for (const field of ['queryPlan', 'queryExecutions', 'budgetUsage']) delete legacy[field];
    await fs.writeFile(path.join(directory, legacy.id + '.json'), JSON.stringify(legacy));
    const legacyPath = '/api/lead-discovery/runs/' + legacy.id;
    assert.deepEqual((await api(legacyPath)).run, legacy);
    const { run: legacyReviewed } = await api(legacyPath + '/leads/' + lead.id, {
      method: 'PATCH', headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'rejected' })
    });
    for (const field of ['queryPlan', 'queryExecutions', 'budgetUsage']) assert.ok(!Object.hasOwn(legacyReviewed, field));
    assert.deepEqual(legacyReviewed.evidenceRecords, legacy.evidenceRecords);
    assert.deepEqual(legacyReviewed.evidenceLinks, legacy.evidenceLinks);
    assert.equal(legacyReviewed.leads[0].leadScore, legacy.leads[0].leadScore);
    assert.equal(legacyReviewed.leads[0].id, legacy.leads[0].id);
    assert.equal(legacyReviewed.leads[0].reviewStatus, 'rejected');
  });

for (const [name, budget, status, reasons, calls] of [
  ['zero allowance', { maxSearchCalls: 0 }, 'unavailable', ['search_budget_exhausted'], 0],
  ['expired at entry', { activeTimeoutMs: 0 }, 'unavailable', ['deadline_exceeded'], 0],
  ['complete empty', { maxSearchCalls: 2 }, 'empty', [], 2]
]) {
  testWithFixture('M1.3 D | ' + name, { search: 'empty', authoritativeHs: true, budget }, async (api) => {
    const run = await discover(api);
    assert.equal(run.resultStatus, status);
    assert.deepEqual(run.leads, []);
    assert.deepEqual(run.budgetUsage.reasons, reasons);
    assert.equal(run.budgetUsage.used.search, calls);
    assert.equal(run.queryExecutions.filter(({ status: state }) => state === 'succeeded').length, calls);
    assert.deepEqual(run.reasons.map(({ code }) => code), reasons.map((reason) => reason.toUpperCase()));
    assert.equal((await api('/api/health')).capabilities.search.capabilityState, calls ? 'ready' : 'configured_untested');
  });
}

testWithFixture('M1.3 D | client disconnect cancels the active Provider and saves the local run',
  { search: 'm13_cancel_pending', authoritativeHs: true }, async (_api, _t, { baseUrl, directory }) => {
    const controller = new AbortController();
    const response = post((route, options) => fetch(baseUrl + route, { ...options, signal: controller.signal }),
      '/api/lead-discovery', m13Input);
    const read = async (find) => {
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const file = (await fs.readdir(directory)).find(find);
        if (file) return fs.readFile(path.join(directory, file), 'utf8');
        await delay(10);
      }
      assert.fail('Expected the fixture artifact to be persisted');
    };
    assert.equal(await read((file) => file === 'search-started'), '1');
    controller.abort();
    await assert.rejects(response, { name: 'AbortError' });
    const run = JSON.parse(await read((file) => /^[\w-]{36}\.json$/.test(file)));
    assert.equal(run.resultStatus, 'unavailable');
    assert.deepEqual(run.budgetUsage.reasons, ['cancelled']);
    assert.equal(run.budgetUsage.used.search, 1);
    assert.equal(run.queryExecutions.find(({ status }) => status === 'failed').reason, 'cancelled');
    assert.ok(run.queryExecutions.some(({ status, reason }) => status === 'skipped' && reason === 'cancelled'));
  });

for (const stopping of ['deadline_exceeded', 'cancelled']) {
  testWithFixture('M1.3 R5 | mixed index and last model stop survive authenticated HTTP review: ' + stopping,
    { model: 'm13_stop_last', authoritativeHs: true, budget: { activeTimeoutMs: stopping === 'cancelled' ? 2500 : 450 } },
    async (api, t, { baseUrl, directory }) => {
      const product = 'stainless steel kitchen sinks';
      const name = 'Harbour Supply Ltd';
      const row = { importerName: name, importerCountry: 'VN', importerOrganizationId: 'harbour',
        sourceRecordId: 'surviving-shipment', productDescription: product, shipmentDate: '2025-02-01',
        retrievedAt: '2025-02-09T12:00:00Z', value: 50, currency: 'USD' };
      const entries = await Promise.all(['fixture', 'live'].map(async (origin) => {
        const result = await runTradeDataProviders({
          providers: [{ name: 'isolated-trade', async searchImporters(query) {
            const record = origin === 'fixture' ? row : { ...row, importerName: 'Harbour Supply Limited', sourceRecordId: 'foreign-shipment' };
            return createProviderResponse({ query, provider: this.name, sourceType: 'api', results: [record] });
          } }],
          country: { country: 'VN' }, productConcept: { originalName: product }, evidenceOrigin: origin
        });
        return result.companies[0];
      }));
      const [entry] = entries;
      const companyId = createCompanyId(entry);
      const [mixed] = deduplicateCompanies(entries);
      await fs.writeFile(path.join(directory, 'index.json'), JSON.stringify({ version: 1, companies: [{ ...mixed, id: companyId }] }));
      const readWhenReady = async (find) => {
        for (let attempt = 0; attempt < 160; attempt += 1) {
          const file = (await fs.readdir(directory)).find(find);
          if (file) return JSON.parse(await fs.readFile(path.join(directory, file), 'utf8'));
          await delay(10);
        }
        assert.fail('Fixture artifact was not saved');
      };
      const storedRun = () => readWhenReady((file) => /^[\w-]{36}\.json$/.test(file));
      const input = { product, country: 'VN' };
      let run;
      if (stopping === 'cancelled') {
        const controller = new AbortController();
        const pending = post((route, options) => fetch(baseUrl + route, { ...options, signal: controller.signal }),
          '/api/lead-discovery', input);
        const rejected = assert.rejects(pending, { name: 'AbortError' });
        await readWhenReady((file) => file === 'model-started');
        controller.abort();
        await rejected;
        run = await storedRun();
      } else {
        const payload = await post(api, '/api/lead-discovery', input);
        assert.equal(payload.ok, true);
        run = payload.run;
        assert.deepEqual(await storedRun(), run);
      }
      assert.deepEqual(await readWhenReady((file) => file === 'model-started'), Array(3).fill('/v1/responses'));
      assert.equal(run.resultStatus, 'partial');
      assert.equal(run.modelMode, 'mixed');
      assert.deepEqual(run.budgetUsage.reasons, [stopping]);
      assert.deepEqual(run.budgetUsage.used, { search: 0, page: 0 });
      assert.ok(run.reasons.some(({ code }) => code === stopping.toUpperCase()));
      assert.ok(run.reasons.some(({ code }) => code === 'MODEL_LOCAL_FALLBACK'));
      assert.equal(run.reusedCompanyCount, 1);
      assert.equal(run.companies.length, 1);
      assert.equal(run.leads.length, 1);
      const [company] = run.companies;
      const [lead] = run.leads;
      assert.equal(company.id, companyId);
      assert.equal(company.companyName, name);
      assert.equal(company.shipmentCount, 1);
      assert.equal(company.totalValue, 50);
      assert.equal(lead.scoreBreakdown.sourceReliability, 5);
      assert.ok(!run.evidenceRecords.some(({ sourceRecordId }) => sourceRecordId === 'foreign-shipment'));
      for (const record of entry.evidenceRecords) assert.deepEqual(run.evidenceRecords.find(({ id }) => id === record.id), record);
      const route = '/api/lead-discovery/runs/' + run.id;
      assert.deepEqual((await api(route)).run, run);
      const cookie = await registerFixtureReviewer(baseUrl);
      const { run: reviewed } = await api(route + '/leads/' + lead.id, {
        method: 'PATCH', headers: { Cookie: cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'rejected', reviewNote: 'M1.3 review fixture' })
      });
      const [changed] = reviewed.leads;
      assert.equal(changed.reviewStatus, 'rejected');
      assert.deepEqual(reviewed, { ...run, leads: [{ ...lead, reviewStatus: 'rejected', reviewedBy: changed.reviewedBy,
        reviewedAt: changed.reviewedAt, reviewNote: 'M1.3 review fixture' }] });
      assert.deepEqual(await storedRun(), reviewed);
      assert.deepEqual((await api(route)).run, reviewed);
      const record = entry.evidenceRecords[0];
      t.diagnostic(JSON.stringify({ fixture: 'M13_R5_HTTP', stopping, runId: run.id, companyId, company: company.companyName,
        shipmentCount: company.shipmentCount, totalValue: company.totalValue, leadId: lead.id, resultStatus: run.resultStatus,
        modelMode: run.modelMode, reasons: run.reasons.map(({ code }) => code), budgetReasons: run.budgetUsage.reasons,
        used: run.budgetUsage.used, sourceReliability: lead.scoreBreakdown.sourceReliability, reviewStatus: changed.reviewStatus,
        evidence: { id: record.id, sourceRecordId: record.sourceRecordId, retrievedAt: record.retrievedAt, origin: record.origin } }));
    });
}

testWithFixture('no keys: use local model and report unavailable acquisition', {}, async (api) => {
  assertCapabilities((await api('/api/health')).capabilities, 'not_configured', 'not_configured');
  const run = await discover(api);
  assert.equal(run.status, 'partial');
  assert.equal(run.modelMode, 'local');
  assert.equal(run.resultStatus, 'unavailable');
  assert.deepEqual(run.leads, []);
  assert.ok(run.reasons.some(({ code }) => code === 'SEARCH_PROVIDER_UNAVAILABLE'));
  assert.ok(run.searchQueries.length > 0);
  const stored = await api('/api/lead-discovery/runs/' + run.id);
  assert.deepEqual(stored.run.reasons, run.reasons);
  assert.equal(stored.run.resultStatus, 'unavailable');
});

testWithFixture('M1.1 evidence survives production routes, review and index reuse', { search: 'evidence' }, async (api, _t, { baseUrl, directory }) => {
  const run = await discover(api, { origin: 'live', evidenceOrigin: 'live' });
  const runPath = '/api/lead-discovery/runs/' + run.id;
  const evidence = new Map(run.evidenceRecords.map((record) => [record.id, record]));
  assert.ok(run.evidenceRecords.length && run.evidenceRecords.every(({ origin }) => origin === 'fixture'));
  assert.equal(run.evidenceRecords.find(({ sourceUrl }) => sourceUrl === 'https://www.vietsink.vn/contact').excerpt,
    'Contact desk handles dealer enquiries.');
  assert.ok(run.evidenceRecords.some(({ sourceType, sourceUrl, excerpt, publishedAt }) => sourceType === 'search_snippet'
    && sourceUrl === 'https://www.vietsink.vn/products/kitchen-sinks' && excerpt.startsWith('Products page') && publishedAt === null));
  assert.ok(run.evidenceRecords.some(({ sourceUrl, excerpt, sourceType }) => sourceUrl === 'https://lotus-sink.example/wholesale'
    && excerpt.startsWith('Wholesale') && sourceType === 'search_snippet'));
  assert.ok(!run.evidenceRecords.some(({ sourceUrl, sourceType }) => sourceUrl?.includes('lotus-sink') && sourceType === 'company_website'));
  const viet = run.companies.find(({ domain }) => domain === 'vietsink.vn');
  const delta = run.companies.find(({ domain }) => domain === 'delta-sink.example');
  assert.ok(viet && delta);
  assert.ok(viet.facts.some(({ field, status, value }) => field === 'country' && status === 'unknown' && value === null));
  assert.equal(viet.contacts.filter(({ type }) => type === 'email').length, 2);
  assert.equal(viet.contacts.filter(({ type }) => type === 'phone').length, 2);
  assert.ok(viet.facts.some(({ field, evidenceIds }) => field === 'productMention' && evidenceIds.some((id) =>
    evidence.get(id)?.sourceType === 'company_website' && evidence.get(id).sourceUrl.endsWith('/products/kitchen-sinks'))));
  assert.ok(viet.contacts.every(({ evidenceIds }) => evidenceIds.every((id) => evidence.get(id).sourceUrl.endsWith('/contact'))));
  for (const company of [viet, delta]) {
    const ownIds = new Set(company.evidenceRecordIds);
    assert.ok(company.contacts.length);
    for (const fact of [...company.facts, ...company.contacts]) {
      assert.ok(fact.evidenceIds.every((id) => ownIds.has(id) && evidence.has(id)));
    }
    for (const contact of company.contacts) {
      assert.equal(contact.status, 'observed');
      assert.ok(contact.evidenceIds.every((id) => evidence.get(id).sourceUrl.includes(company.domain)));
      assert.ok(contact.evidenceIds.some((id) => evidence.get(id).excerpt.includes(
        contact.type === 'whatsapp' ? contact.value.slice(1) : contact.value)));
    }
  }
  const lead = run.leads.find(({ companyId }) => companyId === viet.id);
  assert.deepEqual(lead.evidenceRecordIds, viet.evidenceRecordIds);
  assert.equal(typeof lead.evidence.productRelevance, 'number');
  assert.ok(run.hsCodes[0].evidenceIds.every((id) => run.hsEvidence.some((record) => record.id === id)));
  assert.ok(run.hsCodes[0].evidenceRecordIds.every((id) => evidence.has(id)));
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(directory, run.id + '.json'), 'utf8')), run);
  assert.deepEqual((await api(runPath)).run, run);

  const cookie = await registerFixtureReviewer(baseUrl);
  for (const suffix of ['/hs/0', '/leads/' + lead.id]) {
    await api(runPath + suffix, { method: 'PATCH', headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ status: 'rejected', reviewNote: 'Fixture rejection' }) });
  }
  const reviewed = (await api(runPath)).run;
  assert.equal(reviewed.leads.find(({ id }) => id === lead.id).reviewStatus, 'rejected');
  assert.equal(reviewed.hsCodes[0].reviewStatus, 'rejected');
  const manual = reviewed.evidenceRecords.find(({ id, origin }) => origin === 'user' && reviewed.hsCodes[0].evidenceRecordIds.includes(id));
  assert.ok(manual);
  assert.equal(manual.excerpt, 'Fixture rejection');
  assert.equal(manual.retrievedAt, reviewed.hsCodes[0].reviewedAt);
  assert.deepEqual(reviewed.evidenceRecords.filter(({ origin }) => origin === 'fixture'), run.evidenceRecords);

  const reused = await discover(api);
  assert.ok(reused.reusedCompanyCount >= 2);
  const cached = reused.companies.find(({ id }) => id === viet.id);
  for (const id of viet.evidenceRecordIds) {
    assert.ok(cached.evidenceRecordIds.includes(id));
    assert.deepEqual(reused.evidenceRecords.find((record) => record.id === id), evidence.get(id));
  }
});

testWithFixture('M1.2 same-directory subjects and qualifications survive saved JSON, GET, review and projection',
  { search: 'scope_browser' }, async (api, t, { baseUrl, directory }) => {
    const { run, ok } = await post(api, '/api/lead-discovery', {
      product: 'stainless steel kitchen sink', country: 'VN', targetCompanyTypes: ['distributor']
    });
    assert.equal(ok, true);
    const [alpha, beta] = ['Alpha Sink Supply Ltd', 'Beta Export Supply Ltd']
      .map((name) => run.companies.find(({ companyName }) => companyName === name));
    assert.ok(alpha && beta);
    assert.notEqual(alpha.id, beta.id);
    const lead = run.leads.find(({ companyId }) => companyId === alpha.id);
    assert.equal(run.leads.filter(({ companyId }) => companyId === beta.id).length, 1);
    assert.equal(lead.qualificationTier, 'verified');
    assert.equal(lead.reviewStatus, 'pending');
    assert.deepEqual(alpha.scopeAssessment, lead.scopeAssessment);
    assert.equal(alpha.scopeAssessment.country.relation, 'office');
    assert.equal(alpha.scopeAssessment.product.status, 'matched');
    assert.equal(beta.scopeAssessment.country.status, 'mismatched');
    assert.equal(beta.scopeAssessment.product.status, 'mismatched');
    const evidence = new Map(run.evidenceRecords.map((record) => [record.id, record]));
    for (const [company, suffix, relation] of [[alpha, 'a', 'officeCountry'], [beta, 'b', 'exportMarket']]) {
      assert.equal(company.facts.find(({ field }) => field === 'country').value, 'China');
      assert.ok(company.facts.some(({ field, value, status }) => field === relation && value === 'Vietnam' && status === 'supported'));
      for (const key of ['identity', 'country', 'product']) {
        const ids = company.scopeAssessment[key].evidenceIds;
        assert.ok(ids.length && ids.every((id) => company.evidenceRecordIds.includes(id)
          && evidence.get(id)?.origin === 'fixture' && evidence.get(id).sourceUrl.endsWith('/company-' + suffix)));
      }
    }
    const runPath = '/api/lead-discovery/runs/' + run.id;
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(directory, run.id + '.json'), 'utf8')), run);
    assert.deepEqual((await api(runPath)).run, run);
    const cookie = await registerFixtureReviewer(baseUrl);
    await api(runPath + '/leads/' + lead.id, { method: 'PATCH', headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'rejected', reviewNote: 'M1.2 fixture review' }) });
    const reviewed = (await api(runPath)).run;
    assert.deepEqual(reviewed.companies, run.companies);
    const prospects = toDiscoveryView(reviewed).prospects;
    for (const [company, contact] of [[alpha, 'sales@alpha-scope.example'], [beta, 'sales@beta-scope.example']]) {
      const view = prospects.find(({ companyId }) => companyId === company.id);
      assert.equal(view.country, 'China');
      assert.deepEqual(view.scopeAssessment, company.scopeAssessment);
      assert.deepEqual(view.contacts.map(({ value }) => value), [contact]);
    }
    assert.equal(prospects.find(({ leadId }) => leadId === lead.id).reviewStatus, 'rejected');
    t.diagnostic(JSON.stringify({ fixture: 'M12_SCOPE', runId: run.id, companies: [alpha, beta].map((company) => ({
      id: company.id, name: company.companyName, profile: company.identityProfile.profileUrls, country: company.country,
      countryAssessment: company.scopeAssessment.country, productAssessment: company.scopeAssessment.product,
      qualification: company.qualificationTier
    })) }));
  });

testWithFixture('M1.2 trade metrics exclude socks and a mock cannot fill missing country or product',
  { trade: 'scope_trade', search: 'empty' }, async (api, t) => {
    const run = await discover(api, { product: 'stainless steel kitchen sink' });
    const verified = run.companies.find(({ domain }) => domain === 'scope-trade.example');
    const unresolved = run.companies.find(({ domain }) => domain === 'needs-evidence.example');
    assert.ok(verified && unresolved);
    const rows = new Map(run.tradeData.observations.map((row) => [row.sourceRecordId, row]));
    assert.equal(run.tradeData.invalidRecordCount, 0);
    assert.ok(run.tradeData.providerRuns.every(({ status }) => status === 'success'));
    assert.equal(rows.get('scope-sink').country.status, 'matched');
    assert.equal(rows.get('scope-sink').product.status, 'matched');
    assert.equal(rows.get('scope-socks').product.status, 'mismatched');
    assert.equal(rows.get('scope-socks').reportedMetrics.shipmentCount, 400);
    assert.deepEqual(rows.get('scope-socks').targetMetrics, []);
    assert.equal(verified.shipmentCount, 7);
    assert.equal(verified.qualificationTier, 'verified');
    assert.ok(verified.facts.some(({ field, value, status }) => field === 'productMention' && value === 'cotton socks' && status === 'supported'));
    assert.equal(unresolved.scopeAssessment.country.status, 'unknown');
    assert.equal(unresolved.scopeAssessment.product.status, 'unknown');
    assert.equal(unresolved.shipmentCount, null);
    assert.notEqual(unresolved.qualificationTier, 'verified');
    const mock = rows.get('scope-mock-only');
    assert.equal(mock.origin, 'fixture');
    assert.equal(mock.providerSourceType, 'mock');
    assert.deepEqual(mock.targetMetrics, []);
    const knownIds = new Set(run.evidenceRecords.map(({ id }) => id));
    assert.ok([...rows.values()].every(({ evidenceIds }) => evidenceIds.every((id) => knownIds.has(id))));
    assert.ok(mock.evidenceIds.every((id) => !unresolved.evidenceRecordIds.includes(id)));
    t.diagnostic(JSON.stringify({ fixture: 'M12_TRADE', companies: [verified, unresolved].map((company) => ({
      id: company.id, name: company.companyName, shipments: company.shipmentCount, scope: company.scopeAssessment
    })), rows: [...rows.values()].map(({ sourceRecordId, origin, provider, country, product, metricScope, reportedMetrics, targetMetrics }) => ({
      sourceRecordId, origin, provider, country, product, metricScope, reportedCount: reportedMetrics.shipmentCount,
      targetCounts: targetMetrics.map(({ shipmentCount }) => shipmentCount)
    })) }));
  });

testWithFixture('M1.2 source HS without product text can qualify with a traceable tariff mapping',
  { trade: 'scope_hs', search: 'empty', authoritativeHs: true }, async (api) => {
    const run = await discover(api, { product: 'stainless steel kitchen sink' });
    const [company] = run.companies;
    assert.equal(company.qualificationTier, 'verified');
    const product = company.scopeAssessment.product;
    assert.equal(product.status, 'matched');
    assert.ok(product.reasonCodes.includes('TRADE_HS_SCOPE_MATCH'));
    const refs = run.evidenceRecords.filter(({ id }) => product.evidenceIds.includes(id));
    assert.ok(refs.some(({ sourceRecordId, excerpt }) => sourceRecordId === 'scope-hs-only' && excerpt.includes('73241010')));
    assert.ok(refs.some(({ sourceType, sourceUrl, retrievedAt, origin, excerpt }) => sourceType === 'hs_tariff_database'
      && sourceUrl === 'https://tariff.fixture.invalid/73241010' && retrievedAt === null && origin === 'fixture'
      && excerpt.includes('Stainless steel kitchen sinks')));
    assert.ok(product.evidenceIds.every((id) => company.evidenceRecordIds.includes(id)));
  });

testWithFixture('M1.2 A–C names, contacts and office scope survive the HTTP run and review',
  { search: 'm12_followup_web', model: 'm12_followup_web' }, async (api, t, { baseUrl, directory }) => {
    const { run, ok } = await post(api, '/api/lead-discovery', {
      product: 'stainless steel kitchen sink', country: 'VN', targetCompanyTypes: ['distributor']
    });
    assert.equal(ok, true);
    assert.equal(run.companies.length, 5);
    assert.equal(run.leads.length, 5);
    const evidence = new Map(run.evidenceRecords.map((record) => [record.id, record]));
    const expected = [
      ['trading@acmegroup.example', 'https://acmegroup.example/trading', 'matched', false],
      ['distribution@acmegroup.example', 'https://acmegroup.example/distribution', 'unknown', true],
      ['sales@alpha.example', 'https://alpha.example/', 'mismatched', true],
      ['sales@beta.example', 'https://beta.example/', 'matched', true],
      ['sales@alphasupplies.example', 'https://alphasupplies.example/products', 'unknown', true]
    ];
    const companies = expected.map(([email, sourceUrl, countryStatus, productMatched]) => {
      const company = run.companies.find(({ contacts }) => contacts.some(({ value }) => value === email));
      assert.ok(company, email);
      assert.deepEqual(company.contacts.map(({ value }) => value), [email]);
      assert.equal(company.scopeAssessment.country.status, countryStatus);
      assert.equal(company.scopeAssessment.product.status === 'matched', productMatched);
      assert.equal(company.qualificationTier === 'verified', email === 'sales@beta.example');
      const lead = run.leads.find(({ companyId }) => companyId === company.id);
      assert.deepEqual(lead.scopeAssessment, company.scopeAssessment);
      const [contact] = company.contacts;
      assert.equal(contact.status, 'observed');
      assert.ok(contact.evidenceIds.length && contact.evidenceIds.every((id) => company.evidenceRecordIds.includes(id)
        && evidence.get(id)?.sourceUrl === sourceUrl && evidence.get(id).origin === 'fixture'));
      return { company, lead, contact, sourceUrl };
    });
    assert.equal(new Set(companies.map(({ company }) => company.id)).size, 5);
    assert.deepEqual(companies.slice(2, 4).map(({ company }) => company.identityProfile.identifiers
      .filter((key) => key.startsWith('tax:'))), [['tax:cn:12345678'], ['tax:vn:12345678']]);
    const { company: offices, lead: officeLead } = companies.at(-1);
    assert.equal(offices.country, 'China');
    assert.deepEqual(offices.facts.filter(({ field }) => field === 'officeCountry').map(({ value }) => value).sort(), ['China', 'Vietnam']);
    assert.ok(!offices.facts.some(({ field, value, status }) => field === 'officeOperatingCountry' && value === 'Vietnam' && status === 'supported'));

    const runPath = '/api/lead-discovery/runs/' + run.id;
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(directory, run.id + '.json'), 'utf8')), run);
    assert.deepEqual(await api(runPath), { ok: true, run });
    const cookie = await registerFixtureReviewer(baseUrl);
    await api(runPath + '/leads/' + officeLead.id, { method: 'PATCH', headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'rejected', reviewNote: 'M1.2 office fixture review' }) });
    const { run: reviewed } = await api(runPath);
    assert.deepEqual(reviewed.companies, run.companies);
    const prospects = toDiscoveryView(reviewed).prospects;
    for (const { company, lead, contact } of companies) {
      const view = prospects.find(({ leadId }) => leadId === lead.id);
      assert.equal(view.companyId, company.id);
      assert.deepEqual(view.scopeAssessment, company.scopeAssessment);
      assert.deepEqual(view.contacts.map(({ value }) => value), [contact.value]);
    }
    assert.equal(prospects.find(({ leadId }) => leadId === officeLead.id).reviewStatus, 'rejected');
    t.diagnostic(JSON.stringify({ fixture: 'M12AE_WEB', runId: run.id, companies: companies.map(({ company, lead, contact, sourceUrl }) => ({
      companyId: company.id, leadId: lead.id, companyName: company.companyName, contact: contact.value, sourceUrl,
      retrievedAt: evidence.get(contact.evidenceIds[0]).retrievedAt, evidenceIds: contact.evidenceIds,
      country: company.country, countryStatus: company.scopeAssessment.country.status,
      productStatus: company.scopeAssessment.product.status, qualificationTier: company.qualificationTier
    })) }));
  });

testWithFixture('M1.2 D/E reports denied products and unallocated or itemized metrics through HTTP',
  { trade: 'm12_followup_trade', model: 'm12_followup_trade', search: 'empty' }, async (api, t, { directory }) => {
    const run = await discover(api, { product: 'stainless steel kitchen sink' });
    assert.equal(run.tradeData.status, 'success');
    assert.equal(run.tradeData.invalidRecordCount, 0);
    assert.equal(run.companies.length, 1);
    assert.equal(run.leads.length, 1);
    const [company] = run.companies;
    const [lead] = run.leads;
    assert.equal(lead.companyId, company.id);
    assert.deepEqual(lead.scopeAssessment, company.scopeAssessment);
    assert.equal(lead.qualificationTier, 'verified');
    assert.equal(company.shipmentCount, 3);
    assert.equal(company.totalValue, 150);
    const expected = new Map([
      ['accessory', 'excluded'], ['material-denied', 'excluded'], ['product-denied', 'excluded'],
      ['comma', 'unallocated'], ['period', 'unallocated'], ['newline', 'unallocated'], ['ideographic-period', 'unallocated'],
      ['allocated', 'target_product']
    ]);
    const observations = run.tradeData.observations;
    const evidence = new Map(run.evidenceRecords.map((record) => [record.id, record]));
    assert.deepEqual(new Map(observations.map(({ sourceRecordId, metricScope }) => [sourceRecordId, metricScope])), expected);
    for (const row of observations) {
      assert.equal(row.origin, 'fixture');
      assert.equal(row.reportedMetrics.shipmentCount, 100);
      assert.equal(row.reportedMetrics.totalValue, 5000);
      assert.equal(row.product.status === 'matched', row.metricScope !== 'excluded');
      assert.deepEqual(row.targetMetrics.map(({ shipmentCount, totalValue }) => [shipmentCount, totalValue]),
        row.metricScope === 'target_product' ? [[3, 150]] : []);
      assert.ok(row.evidenceIds.length && row.evidenceIds.every((id) => evidence.get(id)?.sourceRecordId === row.sourceRecordId
        && evidence.get(id).retrievedAt === '2025-02-09T22:14:00+07:00'), row.sourceRecordId);
      assert.ok(row.reportedProducts.every((product) => company.facts.some(({ field, value, evidenceIds }) =>
        field === 'productMention' && value === product && evidenceIds.some((id) => row.evidenceIds.includes(id)))));
    }
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(directory, run.id + '.json'), 'utf8')), run);
    assert.deepEqual(await api('/api/lead-discovery/runs/' + run.id), { ok: true, run });
    const [view] = toDiscoveryView(run).prospects;
    assert.equal(view.companyId, company.id);
    assert.deepEqual(view.scopeAssessment, company.scopeAssessment);
    t.diagnostic(JSON.stringify({ fixture: 'M12AE_TRADE', runId: run.id, companyId: company.id, leadId: lead.id,
      shipmentCount: company.shipmentCount, totalValue: company.totalValue, qualificationTier: lead.qualificationTier,
      rows: observations.map(({ sourceRecordId, sourceUrl, origin, product, metricScope, reportedMetrics, reportedProducts, targetMetrics, evidenceIds }) => ({
        sourceRecordId, sourceUrl, origin, productStatus: product.status, metricScope, reportedMetrics, reportedProducts,
        targetMetrics: targetMetrics.map(({ shipmentCount, totalValue, currency }) => ({ shipmentCount, totalValue, currency })),
        evidenceId: evidenceIds[0], retrievedAt: evidence.get(evidenceIds[0]).retrievedAt
      })) }));
  });

async function assertSavedDiscovery(api, directory, run) {
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(directory, run.id + '.json'), 'utf8')), run);
  assert.deepEqual(await api('/api/lead-discovery/runs/' + run.id), { ok: true, run });
}

testWithFixture('M1.2 R1 stores the two full organization URIs with separate leads and contacts',
  { search: 'm12_regression_group', model: 'm12_followup_web' }, async (api, t, { directory }) => {
    const { ok, run } = await post(api, '/api/lead-discovery', {
      product: 'stainless steel kitchen sink', country: 'VN', targetCompanyTypes: ['distributor']
    });
    assert.equal(ok, true);
    assert.equal(run.companies.length, 2);
    assert.equal(run.leads.length, 2);
    assert.equal(new Set(run.companies.map(({ id }) => id)).size, 2);
    const evidence = new Map(run.evidenceRecords.map((record) => [record.id, record]));
    const rows = ['trading', 'distribution'].map((name) => {
      const expectedUri = 'https://acmegroup.example/organizations#' + name;
      const company = run.companies.find(({ identityProfile }) => identityProfile.organizationProfileUrls.includes(expectedUri));
      assert.ok(company, expectedUri);
      const lead = run.leads.find(({ companyId }) => companyId === company.id);
      assert.equal(lead.qualificationTier, 'exploratory');
      assert.deepEqual(lead.scopeAssessment, company.scopeAssessment);
      const sourceUrl = 'https://acmegroup.example/' + name;
      assert.ok(company.evidenceRecordIds.every((id) => evidence.get(id)?.sourceUrl === sourceUrl));
      assert.deepEqual(company.contacts.map(({ value }) => value), [name + '@acmegroup.example']);
      const [contact] = company.contacts;
      const { country, product } = company.scopeAssessment;
      assert.equal(country.status, name === 'trading' ? 'matched' : 'unknown');
      assert.equal(product.status, name === 'trading' ? 'unknown' : 'matched');
      return { companyId: company.id, leadId: lead.id, organizationUri: expectedUri, contact, sourceUrl,
        country: country.status, product: product.status, tier: lead.qualificationTier };
    });
    await assertSavedDiscovery(api, directory, run);
    t.diagnostic(JSON.stringify({ fixture: 'M12_R1', runId: run.id, rows }));
  });

testWithFixture('M1.2 R2 rechecks a legacy office on POST and preserves past results through review',
  { search: 'm12_regression_office', model: 'm12_regression_office' }, async (api, t, { baseUrl, directory }) => {
    const { disputed, originalRun } = JSON.parse(await fs.readFile(new URL('../fixtures/m1-2-office-index.json', import.meta.url), 'utf8'));
    await fs.writeFile(path.join(directory, 'index.json'), JSON.stringify({ version: 1, companies: [disputed] }));
    const { id, status, resultStatus, leadId, leadScore, scoreBreakdown, reviewStatus } = originalRun;
    const { evidence, evidenceRecords, indexTerms, ...oldCompany } = disputed;
    const oldLead = { id: leadId, companyId: oldCompany.id, leadScore, scoreBreakdown, reviewStatus,
      qualificationTier: oldCompany.qualificationTier, scopeAssessment: oldCompany.scopeAssessment,
      evidenceRecordIds: oldCompany.evidenceRecordIds };
    const past = { id, status, resultStatus, companies: [oldCompany], leads: [oldLead], evidenceRecords };
    await fs.writeFile(path.join(directory, id + '.json'), JSON.stringify(past));
    const pastPath = '/api/lead-discovery/runs/' + id;
    assert.deepEqual(await api(pastPath), { ok: true, run: past });

    const run = await discover(api, { product: 'stainless steel kitchen sinks', targetCompanyTypes: ['distributor'] });
    assert.equal(run.reusedCompanyCount, 1);
    assert.equal(run.companies.length, 1);
    assert.equal(run.leads.length, 1);
    const [company] = run.companies;
    const [lead] = run.leads;
    assert.equal(lead.companyId, oldCompany.id);
    assert.equal(company.id, oldCompany.id);
    assert.equal(company.country, 'China');
    assert.equal(lead.scopeAssessment.product.status, 'matched');
    assert.equal(lead.scopeAssessment.country.status, 'unknown');
    assert.equal(lead.scopeAssessment.country.relation, null);
    assert.equal(lead.qualificationTier, 'probable');
    assert.ok(company.facts.some(({ field, value }) => field === 'productMention' && value === 'chairs'));
    assert.deepEqual(company.facts.filter(({ field }) => field === 'officeCountry').map(({ value }) => value).sort(), ['China', 'Vietnam']);
    const oldOperatingFact = disputed.facts.find(({ field, value }) => field === 'officeOperatingCountry' && value === 'Vietnam');
    const oldEvidence = evidenceRecords.find(({ id }) => oldOperatingFact.evidenceIds.includes(id));
    assert.deepEqual(run.evidenceRecords.find(({ id }) => id === oldEvidence.id), oldEvidence);
    assert.ok(!lead.scopeAssessment.country.evidenceIds.includes(oldEvidence.id));
    await assertSavedDiscovery(api, directory, run);

    const cookie = await registerFixtureReviewer(baseUrl);
    const review = (runId, leadId) => api('/api/lead-discovery/runs/' + runId + '/leads/' + leadId, {
      method: 'PATCH', headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'rejected', reviewNote: 'Fixture office review' })
    });
    for (const [before, candidate] of [[past, oldLead], [run, lead]]) {
      await review(before.id, candidate.id);
      const { run: after } = await api('/api/lead-discovery/runs/' + before.id);
      const [{ reviewStatus, reviewedAt, reviewedBy, reviewNote, ...reviewed }] = after.leads;
      const { reviewStatus: oldStatus, reviewedAt: oldTime, reviewedBy: oldReviewer, reviewNote: oldNote, ...original } = candidate;
      assert.equal(reviewStatus, 'rejected');
      assert.equal(reviewNote, 'Fixture office review');
      assert.deepEqual(reviewed, original);
      assert.deepEqual(after.companies, before.companies);
      assert.deepEqual(after.evidenceRecords, before.evidenceRecords);
    }
    t.diagnostic(JSON.stringify({ fixture: 'M12_R2', runId: run.id, companyId: company.id, leadId: lead.id,
      reusedCompanyCount: run.reusedCompanyCount, headquarters: company.country, country: lead.scopeAssessment.country,
      qualificationTier: lead.qualificationTier, oldEvidence, historical: { runId: past.id, leadId: oldLead.id,
        country: oldLead.scopeAssessment.country.status, qualificationTier: oldLead.qualificationTier, leadScore: oldLead.leadScore,
        reviewStatus: 'rejected' } }));
  });

testWithFixture('M1.2 R3 round-trips trade language, judgments and target metrics',
  { trade: 'm12_regression_trade', model: 'm12_regression_trade', search: 'empty' }, async (api, t, { directory }) => {
    const run = await discover(api, { product: 'stainless steel kitchen sink' });
    assert.equal(run.tradeData.status, 'success');
    assert.equal(run.tradeData.invalidRecordCount, 0);
    const rows = new Map(run.tradeData.observations.map((row) => [row.sourceRecordId, row]));
    const evidence = new Map(run.evidenceRecords.map((item) => [item.id, item]));
    const expected = [
      ['body-material', 'Kitchen sinks with stainless steel bodies', 'matched'],
      ['optional-feature', 'Stainless steel kitchen sinks (no overflow hole)', 'matched'],
      ['coordinated-denial', 'We do not import cotton socks or stainless steel kitchen sinks.', 'mismatched']
    ];
    assert.equal(rows.size, expected.length);
    const summary = expected.map(([sourceRecordId, description, status]) => {
      const row = rows.get(sourceRecordId);
      const { reportedMetrics, targetMetrics, metricScope, sourceUrl, origin, provider } = row;
      assert.equal(origin, 'fixture');
      assert.equal(row.product.status, status);
      assert.equal(metricScope, status === 'matched' ? 'target_product' : 'excluded');
      assert.deepEqual(row.reportedProducts, [description]);
      assert.deepEqual([reportedMetrics.shipmentCount, reportedMetrics.totalValue, reportedMetrics.currency], [100, 5000, 'USD']);
      const target = targetMetrics.map(({ shipmentCount, totalValue, currency }) => ({ shipmentCount, totalValue, currency }));
      assert.deepEqual(target, status === 'matched' ? [{ shipmentCount: 100, totalValue: 5000, currency: 'USD' }] : []);
      const claim = row.evidenceIds.map((id) => evidence.get(id)).find(({ excerpt }) => excerpt === description);
      assert.ok(claim);
      assert.equal(claim.provider, provider);
      assert.equal(claim.sourceRecordId, sourceRecordId);
      assert.equal(claim.sourceUrl, sourceUrl);
      assert.equal(claim.retrievedAt, '2025-02-09T22:14:00+07:00');
      return { sourceRecordId, sourceUrl, origin, provider, description, status, metricScope, targetMetrics: target,
        evidenceId: claim.id, retrievedAt: claim.retrievedAt };
    });
    assert.equal(run.companies.length, 1);
    assert.equal(run.leads[0].qualificationTier, 'verified');
    await assertSavedDiscovery(api, directory, run);
    t.diagnostic(JSON.stringify({ fixture: 'M12_R3', runId: run.id, rows: summary }));
  });

testWithFixture('M1.2 R4 projects aliases from the saved headquarters without replacing their facts',
  { search: 'm12_regression_country_aliases' }, async (api, t, { directory }) => {
    const run = await discover(api, { product: 'stainless steel kitchen sinks', targetCompanyTypes: ['distributor'] });
    assert.equal(run.companies.length, 1);
    const [company] = run.companies;
    const [prospect] = toDiscoveryView(run).prospects;
    assert.equal(prospect.country, company.country);
    assert.ok(['China', '中国'].includes(prospect.country));
    assert.equal(prospect.scopeAssessment.targetCountry, 'VN');
    assert.equal(prospect.scopeAssessment.country.status, 'mismatched');
    assert.equal(prospect.scopeAssessment.country.relation, null);
    const evidence = new Map(run.evidenceRecords.map((record) => [record.id, record]));
    const facts = company.facts.filter(({ field, status }) => field === 'country' && status === 'supported');
    assert.deepEqual(new Set(facts.map(({ value }) => value)), new Set(['China', '中国']));
    const locations = facts.map(({ value, evidenceIds }) => ({ value, sourceUrl: evidence.get(evidenceIds[0]).sourceUrl }));
    assert.deepEqual(new Map(locations.map(({ value, sourceUrl }) => [value, sourceUrl])),
      new Map([['China', 'https://alphasupplies.example/products'], ['中国', 'https://alphasupplies.example/contact']]));
    await assertSavedDiscovery(api, directory, run);
    t.diagnostic(JSON.stringify({ fixture: 'M12_R4', runId: run.id, companyId: company.id, country: prospect.country,
      targetCountry: prospect.scopeAssessment.targetCountry, countryStatus: prospect.scopeAssessment.country.status, locations }));
  });

testWithFixture('M1.2 identity merge round-trips the official and directory observations as one lead',
  { search: 'm12_identity_merge', model: 'm12_identity_merge' }, async (api, t, { directory }) => {
    const { ok, run } = await post(api, '/api/lead-discovery', {
      product: 'stainless steel kitchen sink', country: 'VN', targetCompanyTypes: ['distributor']
    });
    assert.equal(ok, true);
    assert.equal(run.companies.length, 1);
    assert.equal(run.leads.length, 1);
    const [company] = run.companies;
    const [lead] = run.leads;
    const website = 'https://alpine.example/';
    const products = website + 'products';
    const directoryPage = 'https://suppliers.example/alpine';
    const directoryOrganization = directoryPage + '#organization';
    assert.equal(lead.companyId, company.id);
    assert.equal(lead.qualificationTier, 'verified');
    assert.deepEqual(lead.scopeAssessment, company.scopeAssessment);
    assert.equal(company.scopeAssessment.country.status, 'matched');
    assert.equal(company.scopeAssessment.product.status, 'matched');
    assert.deepEqual(company.identityProfile.organizationProfileUrls, [website + 'entities#company', directoryOrganization]);
    const records = new Map(run.evidenceRecords.map((record) => [record.id, record]));
    const boundSources = company.identityProfile.evidenceIds.map((id) => records.get(id));
    assert.deepEqual(new Set(boundSources.map(({ sourceUrl }) => sourceUrl)), new Set([products, directoryPage]));
    const link = boundSources.find(({ sourceUrl, excerpt }) => sourceUrl === products && excerpt.includes('Organization.sameAs: ' + directoryOrganization));
    assert.ok(link && link.origin === 'fixture');
    assert.deepEqual(company.contacts.map(({ value, status }) => [value, status]), [['sales@alpine.example', 'observed']]);
    const [contact] = company.contacts;
    assert.ok(contact.evidenceIds.length && Number.isFinite(Date.parse(contact.observedAt)));
    const contactSources = contact.evidenceIds.map((id) => records.get(id));
    assert.ok(contactSources.every(({ sourceUrl, retrievedAt, origin }) =>
      sourceUrl === directoryPage && retrievedAt === contact.observedAt && origin === 'fixture'));
    await assertSavedDiscovery(api, directory, run);
    const [view] = toDiscoveryView(run).prospects;
    assert.equal(view.companyId, company.id);
    assert.deepEqual(view.contacts.map(({ value }) => value), [contact.value]);
    t.diagnostic(JSON.stringify({ fixture: 'M12_IDENTITY_MERGE', runId: run.id, companyId: company.id, leadId: lead.id,
      qualificationTier: lead.qualificationTier, countryStatus: company.scopeAssessment.country.status,
      productStatus: company.scopeAssessment.product.status, profiles: company.identityProfile.organizationProfileUrls, contact,
      sources: [link, ...contactSources].map(({ id, sourceUrl, retrievedAt, origin }) => ({ id, sourceUrl, retrievedAt, origin })) }));
  });

for (const [scenario, capability, failureCode] of [
  ['http', 'error', 'SERPAPI_HTTP_ERROR'],
  ['business', 'error', 'SERPAPI_BUSINESS_ERROR'],
  ['rate_limit', 'rate_limited', 'SERPAPI_RATE_LIMITED'],
  ['timeout', 'timeout', 'SERPAPI_TIMEOUT'],
  ['invalid', 'error', 'SERPAPI_INVALID_RESPONSE'],
  ['invalid_link', 'error', 'SERPAPI_INVALID_RESPONSE']
]) {
  testWithFixture('search ' + scenario + ': fail explicitly and do not report zero results', { search: scenario, model: 'error' }, async (api) => {
    assertCapabilities((await api('/api/health')).capabilities, 'configured_untested', 'configured_untested');
    const run = await discover(api);
    assert.equal(run.modelMode, 'local_fallback');
    assert.equal(run.resultStatus, 'unavailable');
    assert.ok(run.reasons.some(({ code, providerErrorCode }) =>
      code === 'SEARCH_PROVIDER_ERROR' && providerErrorCode === failureCode));
    assert.doesNotMatch(JSON.stringify(run.reasons), /private fixture detail|fixture-key/);
    assertCapabilities((await api('/api/health')).capabilities, 'error', capability);
  });
}

for (const [scenario, model, search, expectedStatus, expectedReasons] of [
  ['unconfigured model', '', 'company_success', 'complete', []],
  ['HTTP 502 with equivalent local output', 'error', 'company_success', 'complete', ['MODEL_LOCAL_FALLBACK']],
  ['HTTP 502 with a separate search failure', 'error', 'companies', 'partial', ['MODEL_LOCAL_FALLBACK', 'SEARCH_PROVIDER_ERROR']]
]) {
  testWithFixture('model fallback: ' + scenario, { search, model, authoritativeHs: true }, async (api, t) => {
    const run = await discover(api);
    const { capabilities } = await api('/api/health');
    t.diagnostic(JSON.stringify({
      modelMode: run.modelMode,
      resultStatus: run.resultStatus,
      legacyStatus: run.status,
      reasons: run.reasons.map(({ code }) => code),
      model: capabilities.model
    }));

    assert.equal(run.status, 'completed');
    assert.equal(run.modelMode, model ? 'local_fallback' : 'local');
    assert.equal(run.hsResolution.status, 'resolved');
    assert.ok(run.hsResolution.countryHsCandidates.some(({ countryHsCode, authoritative }) =>
      countryHsCode === '73241010' && authoritative));
    assert.ok(run.product.vocabulary.vi.includes('chậu rửa inox'));
    assert.equal(run.leads.length, 1);
    assert.deepEqual(run.companies.map(({ domain, email }) => ({ domain, email })), [
      { domain: 'vietsink.vn', email: ['sales@vietsink.vn'] }
    ]);
    assert.ok(run.leads[0].sources.some(({ sourceType }) => sourceType === 'company_website'));
    assert.deepEqual([...new Set(run.reasons.map(({ code }) => code))].sort(), expectedReasons);
    assertCapabilities(capabilities, model ? 'error' : 'not_configured', 'ready', 'ready');
    assert.equal(capabilities.model.httpStatus, model ? 502 : null);
    assert.equal(run.resultStatus, expectedStatus);
  });
}

for (const [page, expectedState, expectedStatus, expectedReason] of [
  ['429_html', 'rate_limited', 429],
  ['429_json', 'rate_limited', 429],
  ['408_json', 'timeout', 408],
  ['504_json', 'timeout', 504],
  ['200_json', 'error', 200],
  ['200_large_header', 'error', 200],
  ['200_large_stream', 'error', 200],
  ['network_timeout', 'timeout', null],
  ['200_body_timeout', 'timeout', 200],
  ['200_body_reset', 'error', 200],
  ['429_body_timeout', 'rate_limited', 429],
  ['302_redirect_limit', 'error', 302, /exceeded redirect limit/i]
]) {
  testWithFixture('page fetch: ' + page, { search: 'company_success', page, authoritativeHs: true }, async (api, t) => {
    const before = (await api('/api/health')).capabilities.pageFetch;
    assert.deepEqual(before, { capabilityState: 'configured_untested', checkedAt: null, httpStatus: null });
    const run = await discover(api);
    const { capabilities } = await api('/api/health');
    t.diagnostic(JSON.stringify({ pageFetch: capabilities.pageFetch, resultStatus: run.resultStatus }));

    assert.equal(run.resultStatus, 'partial');
    assert.ok(run.companies.some(({ companyName, sourceUrls }) =>
      companyName.startsWith('Viet Sink') && sourceUrls.includes('https://www.vietsink.vn/products/kitchen-sinks')));
    const pageFailure = run.reasons.find(({ code }) => code === 'COMPANY_PAGE_FETCH_ERROR');
    assert.ok(pageFailure);
    if (expectedReason) assert.match(pageFailure.message, expectedReason);
    assert.doesNotMatch(JSON.stringify({ page: capabilities.pageFetch, reasons: run.reasons }), /Authorization|fixture-page-secret/i);
    assertCapabilities(capabilities, 'not_configured', 'ready', expectedState);
    assert.equal(capabilities.pageFetch.httpStatus, expectedStatus);
  });
}

testWithFixture('partial acquisition keeps sourced companies and separates HS and remote model state', { search: 'companies', model: 'ready' }, async (api) => {
  const run = await discover(api);
  assert.equal(run.status, 'partial');
  assert.equal(run.modelMode, 'openai');
  assert.equal(run.resultStatus, 'partial');
  assert.ok(run.reasons.some(({ code }) => code === 'COUNTRY_HS_MAPPING_UNAVAILABLE'));
  assert.ok(!run.reasons.some(({ code }) => code === 'SEARCH_PROVIDER_UNAVAILABLE'));
  assert.ok(run.reasons.some(({ code }) => code === 'SEARCH_PROVIDER_ERROR'));
  assert.ok(run.companies.some(({ domain }) => domain === 'vietsink.vn'));
  assert.ok(run.leads.some(({ sources }) => sources.some(({ sourceType }) => sourceType === 'company_website')));
  assertCapabilities((await api('/api/health')).capabilities, 'ready', 'ready', 'ready');
});

testWithFixture('a malformed search hit leaves valid hits available and reports a search gap', { search: 'mixed_links' }, async (api) => {
  const run = await discover(api);
  assert.equal(run.resultStatus, 'partial');
  assert.ok(run.companies.some(({ domain }) => domain === 'vietsink.vn'));
  assert.ok(run.reasons.some(({ code, providerErrorCode }) =>
    code === 'SEARCH_PROVIDER_ERROR' && providerErrorCode === 'SERPAPI_INVALID_RESULT'));
  assertCapabilities((await api('/api/health')).capabilities, 'not_configured', 'error', 'ready');
});

testWithFixture('confirmed provider zero is empty even when the HS mapping is missing', { search: 'empty', model: 'ready' }, async (api) => {
  const run = await discover(api);
  assert.equal(run.resultStatus, 'empty');
  assert.deepEqual(run.leads, []);
  assert.ok(run.reasons.some(({ code }) => code === 'COUNTRY_HS_MAPPING_UNAVAILABLE'));
  assert.ok(!run.reasons.some(({ code }) => code === 'SEARCH_PROVIDER_ERROR'));
  assertCapabilities((await api('/api/health')).capabilities, 'ready', 'ready');
});

testWithFixture('one valid but empty search and one failure cannot prove zero results', { search: 'incomplete' }, async (api) => {
  const run = await discover(api);
  assert.equal(run.resultStatus, 'unavailable');
  assert.deepEqual(run.leads, []);
  assert.ok(run.reasons.some(({ code }) => code === 'SEARCH_PROVIDER_ERROR'));
});

for (const model of ['primitive', 'empty_object', 'incomplete', 'chat_truncated']) {
  testWithFixture('model ' + model + ': unusable output triggers local fallback while valid search can prove zero', { search: 'empty', model }, async (api) => {
    const run = await discover(api);
    assert.equal(run.modelMode, 'local_fallback');
    assert.equal(run.resultStatus, 'empty');
    assert.ok(run.reasons.some(({ code }) => code === 'MODEL_LOCAL_FALLBACK'));
    assertCapabilities((await api('/api/health')).capabilities, 'error', 'ready');
  });
}

testWithFixture('a wrong vocabulary shape supports an honest mixed per-run model mode', { search: 'empty', model: 'wrong_vocabulary' }, async (api) => {
  const run = await discover(api);
  assert.equal(run.modelMode, 'mixed');
  assert.equal(run.resultStatus, 'empty');
  assert.ok(run.product.vocabulary.vi.length);
  assert.ok(run.reasons.some(({ code }) => code === 'MODEL_LOCAL_FALLBACK'));
  assertCapabilities((await api('/api/health')).capabilities, 'ready', 'ready');
});

testWithFixture('a completed Chat Completions response can recover an incomplete Responses call', { search: 'empty', model: 'chat_recovered' }, async (api) => {
  const run = await discover(api);
  assert.equal(run.modelMode, 'openai');
  assert.equal(run.resultStatus, 'empty');
  assert.ok(!run.reasons.some(({ code }) => code === 'MODEL_LOCAL_FALLBACK'));
  const { capabilities, provider } = await api('/api/health');
  assertCapabilities(capabilities, 'ready', 'ready');
  assert.equal(provider.protocol, 'chat_completions');
});

for (const [trade, capability, reason] of [
  ['business', 'error', 'TRADE_DATA_BUSINESS_ERROR'],
  ['malformed', 'error', 'TRADE_DATA_RESPONSE_INVALID'],
  ['invalid', 'ready', 'TRADE_DATA_RECORDS_INVALID'],
  ['paginated', 'ready', 'TRADE_DATA_RESULTS_INCOMPLETE'],
  ['empty', 'ready', null]
]) {
  testWithFixture('trade ' + trade + ': only a complete usable response can confirm zero', { search: 'empty', trade }, async (api) => {
    assertCapabilities((await api('/api/health')).capabilities, 'not_configured', 'configured_untested', 'configured_untested', 'configured_untested');
    const run = await discover(api);
    assert.equal(run.resultStatus, reason ? 'unavailable' : 'empty');
    if (reason) assert.ok(run.reasons.some(({ code }) => code === reason));
    assert.doesNotMatch(JSON.stringify(run.reasons), /private fixture detail|fixture-key/);
    assertCapabilities((await api('/api/health')).capabilities, 'not_configured', 'ready', 'configured_untested', capability);
  });
}

testWithFixture('trade API success: report the observed HTTP status', { trade: 'accepted' }, async (api, t) => {
  const run = await discover(api);
  const { capabilities } = await api('/api/health');
  t.diagnostic(JSON.stringify({ tradeData: capabilities.tradeData }));
  assert.equal(run.tradeData.status, 'success');
  assert.equal(run.tradeData.providerRuns[0].httpStatus, 201);
  assertCapabilities(capabilities, 'not_configured', 'not_configured', 'configured_untested', 'ready');
  assert.equal(capabilities.tradeData.httpStatus, 201);
});

testWithFixture('a later trade page failure keeps earlier results and records the error', { trade: 'later_page_error' }, async (api) => {
  const run = await discover(api);
  assert.equal(run.resultStatus, 'partial');
  assert.ok(run.companies.some(({ domain }) => domain === 'verified-importer.vn'));
  assert.ok(run.leads.some(({ sources }) => sources.some(({ sourceType }) => sourceType === 'trade_data')));
  assert.ok(run.reasons.some(({ code }) => code === 'TRADE_DATA_BUSINESS_ERROR'));
  assert.ok(run.reasons.some(({ code }) => code === 'TRADE_DATA_RESULTS_INCOMPLETE'));
  const importer = run.companies.find(({ domain }) => domain === 'verified-importer.vn');
  const tradeLead = run.leads.find(({ companyId }) => companyId === importer.id);
  assert.ok(importer.evidenceIds.length);
  assert.deepEqual(tradeLead.tradeData.evidenceIds, importer.evidenceIds);
  const oldRecord = run.tradeData.evidence.find(({ id }) => id === importer.evidenceIds[0]);
  const link = run.evidenceLinks.trade.find(({ legacyId }) => legacyId === oldRecord.id);
  const newRecord = run.evidenceRecords.find(({ id }) => id === link.evidenceRecordId);
  assert.equal(newRecord.origin, 'fixture');
  assert.equal(newRecord.eventAt, '2025-02-07');
  assert.equal(newRecord.publishedAt, null);
  assert.equal(newRecord.retrievedAt, '2025-02-09T22:14:00+07:00');
  assert.equal(newRecord.sourceRecordId, 'fixture-trade-7');
  assert.ok(importer.evidenceRecordIds.includes(newRecord.id));
  const { capabilities } = await api('/api/health');
  assertCapabilities(capabilities, 'not_configured', 'not_configured', 'configured_untested', 'error');
  assert.equal(capabilities.tradeData.httpStatus, 200);
});

testWithFixture('M1.3 R1 | tax jurisdiction, importer country and scoped identity survive cache and HTTP review',
  { trade: 'm13_tax_jurisdiction', authoritativeHs: true }, async (api, t, { baseUrl, directory }) => {
    const input = { product: 'stainless steel kitchen sinks', country: 'VN' };
    const first = await discover(api, input);
    const reused = await discover(api, input);
    const facts = (company) => company.facts.filter(({ field }) => ['importerCountry', 'importerTaxCountry', 'importerScopedTaxId'].includes(field));
    assert.equal(reused.tradeData.providerRuns[0].resultCount, 0);
    assert.equal(reused.reusedCompanyCount, 1);
    for (const run of [first, reused]) {
      assert.equal(run.companies.length, 1);
      assert.equal(run.leads.length, 1);
      assert.equal(run.companies[0].id, first.companies[0].id);
      assert.deepEqual(run.companies[0].identityProfile.identifiers, ['tax:sg:12345678']);
      assert.equal(run.companies[0].scopeAssessment.country.relation, 'importer_country');
      assert.equal(run.companies[0].shipmentCount, 1);
      assert.deepEqual(facts(run.companies[0]), facts(first.companies[0]));
      await assertSavedDiscovery(api, directory, run);
    }
    const [company] = reused.companies;
    const relevantFacts = facts(company);
    const values = Object.fromEntries(relevantFacts.map(({ field, value }) => [field, value]));
    assert.deepEqual(values, { importerCountry: 'VN', importerTaxCountry: 'SG', importerScopedTaxId: 'tax:sg:12345678' });
    const evidenceIds = [...new Set(relevantFacts.flatMap(({ evidenceIds }) => evidenceIds))];
    const evidence = evidenceIds.map((id) => reused.evidenceRecords.find((record) => record.id === id));
    assert.ok(evidence.every((record) => record.sourceRecordId === 'fixture-trade-7'
      && record.retrievedAt === '2025-02-09T22:14:00+07:00' && record.origin === 'fixture'));
    for (const record of evidence) assert.deepEqual(record, first.evidenceRecords.find(({ id }) => id === record.id));
    assert.ok(evidence.some(({ excerpt }) => excerpt.includes('Reported tax jurisdiction: Singapore')));
    const cookie = await registerFixtureReviewer(baseUrl);
    const [lead] = reused.leads;
    const { run: reviewed } = await api('/api/lead-discovery/runs/' + reused.id + '/leads/' + lead.id, {
      method: 'PATCH', headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'rejected' })
    });
    const [changed] = reviewed.leads;
    assert.equal(changed.reviewStatus, 'rejected');
    assert.deepEqual(reviewed, { ...reused, leads: [{ ...lead, reviewStatus: 'rejected', reviewedAt: changed.reviewedAt,
      reviewedBy: changed.reviewedBy, reviewNote: changed.reviewNote }] });
    await assertSavedDiscovery(api, directory, reviewed);
    await assertSavedDiscovery(api, directory, first);
    t.diagnostic(JSON.stringify({ fixture: 'M13_R1_TAX_HTTP', runId: reused.id, companyId: company.id,
      leadId: lead.id, values, identity: company.identityProfile.identifiers, reusedCompanyCount: reused.reusedCompanyCount,
      shipmentCount: company.shipmentCount, evidence: evidence.map(({ id, sourceRecordId, retrievedAt, origin }) =>
        ({ id, sourceRecordId, retrievedAt, origin })), reviewStatus: changed.reviewStatus }));
  });

testWithFixture('M1.1 cached trade company retains legacy records and original normalized evidence', { trade: 'cache_reuse' }, async (api) => {
  const first = await discover(api);
  const reused = await discover(api);
  assert.equal(reused.tradeData.providerRuns[0].resultCount, 0);
  assert.equal(reused.reusedCompanyCount, 1);
  assert.equal(reused.companies[0].id, first.companies[0].id);
  const ids = first.leads[0].tradeData.evidenceIds;
  assert.ok(ids.length);
  assert.deepEqual(reused.leads[0].tradeData.evidenceIds, ids);
  for (const id of ids) {
    const link = first.evidenceLinks.trade.find(({ legacyId }) => legacyId === id);
    assert.deepEqual(reused.tradeData.evidence.find((item) => item.id === id), first.tradeData.evidence.find((item) => item.id === id));
    assert.deepEqual(reused.evidenceLinks.trade.find(({ legacyId }) => legacyId === id), link);
    assert.deepEqual(reused.evidenceRecords.find(({ id }) => id === link.evidenceRecordId),
      first.evidenceRecords.find(({ id }) => id === link.evidenceRecordId));
  }
});

testWithFixture('the legacy prospect-details endpoint keeps supplied contacts and performs no enrichment', { model: 'ready' }, async (api) => {
  const input = { name: 'Fixture Importer', website: 'importer.example' };
  const { details, mode } = await post(api, '/api/prospect-details', input);
  assert.equal(mode, 'local');
  assert.equal(details.website, 'https://importer.example/');
  assert.equal(details.email, null);
  assert.equal(details.linkedin, null);
  assert.equal(details.whatsapp, null);
  assert.equal(details.fitScore, null);
  const supplied = await post(api, '/api/prospect-details', { ...input, email: 'sales@importer.example', phone: '+84 012345678', fitScore: 0 });
  assert.equal(supplied.details.email, 'sales@importer.example');
  assert.equal(supplied.details.whatsapp, null);
  assert.equal(supplied.details.fitScore, 0);
  assertCapabilities((await api('/api/health')).capabilities, 'configured_untested', 'not_configured');
});

testWithFixture('unknown, omitted and known market reports preserve the input and have no evidence to score', { model: 'ready' }, async (api) => {
  for (const [market, reason] of [['火星市场', 'MARKET_UNSUPPORTED'], ['', 'MARKET_REQUIRED'], ['德国', 'MARKET_EVIDENCE_UNAVAILABLE']]) {
    const { report } = await post(api, '/api/research', { topic: '不锈钢厨房水槽', market });
    assert.equal(report.market, market);
    assert.equal(report.resultStatus, 'unavailable');
    assert.ok(report.reasons.some(({ code }) => code === reason));
    assert.equal(report.score, null);
    assert.deepEqual(report.signals, []);
    assert.deepEqual(report.sources, []);
    if (market !== '德国') assert.doesNotMatch(JSON.stringify(report), /美国/);
  }
  assertCapabilities((await api('/api/health')).capabilities, 'configured_untested', 'not_configured');
});

test('the report view model keeps reasons and drops unsupported claims for unavailable reports', () => {
  const report = normalizeResearchReport({
    market: '火星市场',
    resultStatus: 'unavailable',
    reasons: [{ code: 'MARKET_UNSUPPORTED', message: '市场未受支持', private: 'do not pass through' }],
    score: 98,
    verdict: '建议进入验证',
    signals: ['增长 35%'],
    sources: ['模型推断'],
    summary: '确定需求增长'
  });
  assert.equal(report.market, '火星市场');
  assert.equal(report.resultStatus, 'unavailable');
  assert.deepEqual(report.reasons, [{ code: 'MARKET_UNSUPPORTED', message: '市场未受支持' }]);
  assert.equal(report.score, null);
  assert.equal(report.verdict, '');
  assert.deepEqual(report.signals, []);
  assert.deepEqual(report.sources, []);
  assert.doesNotMatch(report.summary, /确定需求增长/);
});
