import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import fs from 'node:fs/promises';
import { createHackathonDemo } from '../../src/demo/hackathon-demo.js';
import { handleLeadDiscoveryRoute } from '../../src/http/lead-discovery-routes.js';

const reportId = 'af661d4e-c3cf-403c-96cb-fe5a4de73f53';
const form = { product: { name: 'stainless steel kitchen sinks' }, country: 'SA', marketReportId: reportId };
const marketReport = { id: reportId, input: { product: '不锈钢厨房水槽', country: { code: 'SA' } }, evidenceOrigin: 'fixture' };

async function discovery(input, report = marketReport) {
  const req = { method: 'POST', url: '/api/lead-discovery' };
  const res = new EventEmitter();
  const acquired = [];
  const engine = {
    countryRegistry: { get: (country) => ({ config: { country } }) },
    async discover(request, context) { acquired.push({ request, context }); return { id: 'saved-run' }; }
  };
  let outcome;
  const invoke = () => handleLeadDiscoveryRoute(req, res, { engine,
    marketReportRepository: { async getReport(id) { assert.equal(id, reportId); return report; } },
    evidenceOrigin: 'fixture', readBody: async () => input,
    sendJson(_res, status, body) { outcome = { status, body }; }
  });
  return { invoke, acquired, result: () => outcome };
}

test('explicit acquisition inherits only a validated saved report binding and passes standalone requests through', async () => {
  const linked = await discovery(form);
  await linked.invoke();
  assert.equal(linked.result().status, 200);
  assert.deepEqual(linked.acquired[0].context.marketContext,
    { marketReportId: reportId, productId: 'stainless_steel_kitchen_sink', countryCode: 'SA' });
  const independent = await discovery({ product: { name: form.product.name }, country: 'SA' });
  await independent.invoke();
  assert.equal(independent.acquired[0].context.marketContext, undefined);
});

test('mismatched country, product, report or evidence origin blocks acquisition before any provider', async () => {
  for (const [input, report] of [[{ ...form, country: 'VN' }, marketReport],
    [{ ...form, product: { name: 'office furniture' } }, marketReport],
    [form, { ...marketReport, id: 'different' }],
    [form, { ...marketReport, evidenceOrigin: 'live' }]]) {
    const result = await discovery(input, report);
    await assert.rejects(result.invoke(), { statusCode: 409 });
    assert.equal(result.acquired.length, 0);
  }
});

test('demo configuration takes only its port and fake transport never accesses an unknown URL', async () => {
  const demo = await createHackathonDemo({ port: '0' });
  assert.equal(demo.env.PORT, '0');
  assert.equal(demo.env.RECON_EVIDENCE_FIXTURE, '1');
  assert.equal(demo.env.OPENAI_API_KEY, undefined);
  assert.equal(demo.env.RECON_TRADE_ARCHIVE_ROOT, undefined);
  for (const key of ['RECON_USERS_FILE', 'LEAD_DISCOVERY_DATA_DIR', 'COMPANY_RESEARCH_DATA_DIR', 'MARKET_RESEARCH_DATA_DIR']) {
    assert.ok(path.relative(demo.directory, demo.env[key]) && !path.relative(demo.directory, demo.env[key]).startsWith('..'));
  }
  const hits = await demo.searchProvider.search('stainless steel sinks', { country: 'SA' });
  assert.ok(hits.length >= 5 && hits.length <= 10);
  assert.ok(hits.every(({ url }) => new URL(url).hostname.endsWith('.invalid')));
  await assert.rejects(demo.pageFetcher.fetch('https://unapproved.invalid/other'), /outside the demo catalogue/);
  await fs.rmdir(demo.directory);
});
