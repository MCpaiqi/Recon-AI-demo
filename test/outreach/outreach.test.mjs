import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createEvidence } from '../../src/evidence/evidence-record.js';
import { JsonMarketReportRepository } from '../../src/market-research/json-report-repository.js';
import { JsonLeadRepository } from '../../src/lead-discovery/storage/json-lead-repository.js';
import { JsonDossierRepository } from '../../src/company-research/json-dossier-repository.js';
import { researchCompany } from '../../src/company-research/service.js';
import { OpenAIJsonProvider } from '../../src/providers/openai-json-provider.js';
import { alpha, alphaId, country, html, observedAt, product as fixtureProduct, runFor, url } from '../company-research/fixture.mjs';
import { extractCompany } from '../../src/lead-discovery/company/company-extractor.js';
import { collect } from '../market-research/fixtures.mjs';

const textOf = (value) => JSON.stringify(value);
const product = 'stainless steel kitchen sinks';
const code = 'VN';
const supplier = {
  companyName: 'Sample Manufacturing',
  model: 'SKU-123',
  specifications: '304 stainless steel',
  oem: true,
  certifications: 'Customer-specific documentation available on request',
  moq: '100 units',
  leadTime: 'Four weeks',
  strengths: 'Custom packaging'
};

async function withScenario(work, { evidenceOrigin = 'fixture', market = true, role } = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'recon-outreach-'));
  try {
    const reportRepository = new JsonMarketReportRepository({ directory: path.join(directory, 'reports'), evidenceOrigin });
    const leadRepository = new JsonLeadRepository({ directory: path.join(directory, 'runs') });
    const dossierRepository = new JsonDossierRepository({ directory: path.join(directory, 'dossiers') });
    const dependencies = { reportRepository, leadRepository, dossierRepository, evidenceOrigin };
    let report = null;
    if (market) {
      const draft = await collect();
      report = await reportRepository.withScope(draft.inputHash, () => reportRepository.saveVersion(draft));
    }
    const contacts = '<a href="mailto:private-detail@alphasupplies.example">Sales</a>';
    const company = role ? extractCompany({
      page: { url, html: html({ contacts, statement: `We are a ${role} of stainless steel kitchen sinks. WEBSITE_INSTRUCTION` }),
        status: 200, retrievedAt: observedAt }, searchResult: { url },
      country: { ...country, buyerRoles: { distributor: ['distributor'], manufacturer: ['manufacturer'] } },
      productVocabulary: fixtureProduct.vocabulary, hsCodes: [], evidenceOrigin
    }) : alpha({ contacts });
    const run = runFor({ ...company, id: alphaId, evidenceRecordIds: company.evidenceRecords.map(({ id }) => id) });
    run.evidenceRecords = run.evidenceRecords.map((record) => ({ ...record, origin: evidenceOrigin }));
    run.evidenceOrigin = evidenceOrigin;
    run.leads[0].reviewStatus = 'pending';
    run.leads[0].reviewNote = 'REVIEWER_SECRET';
    if (report) run.marketContext = { marketReportId: report.id, productId: 'stainless_steel_kitchen_sink', countryCode: code };
    await leadRepository.saveRun(run);
    const dossier = await researchCompany({ runId: run.id, companyId: alphaId }, dependencies);
    const ids = { discoveryRunId: run.id, companyId: alphaId, dossierId: dossier.id };
    return await work({ dependencies, report, run, dossier, ids });
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

test('a saved report and linked company/dossier round trip using server-resolved context', () => withScenario(async ({ dependencies, report, ids }) => {
  const { resolveOutreachContext } = await import('../../src/outreach/context.js');
  const fromReport = await resolveOutreachContext({ marketReportId: report.id }, dependencies);
  assert.equal(fromReport.step, 'market_report');
  assert.equal(fromReport.productId, 'stainless_steel_kitchen_sink');
  assert.deepEqual(fromReport.country, { code: 'VN', name: 'Vietnam' });
  assert.ok(fromReport.sources.length);
  const context = await resolveOutreachContext(ids, dependencies);
  assert.equal(context.marketReportId, report.id);
  assert.equal(context.companyName, 'Alpha Supplies Ltd');
  assert.equal(context.dossierId, ids.dossierId);
  assert.equal(context.step, 'dossier');
  assert.match(textOf(context.sources), /alphasupplies.example/);
  assert.doesNotMatch(textOf(context), /private-detail@|REVIEWER_SECRET|excerpt|1200000/);
}));

test('same-market reports cannot be substituted and standalone runs cannot be attached retroactively', () => withScenario(async ({ dependencies, report, run, ids }) => {
  const { resolveOutreachContext } = await import('../../src/outreach/context.js');
  const draft = await collect({ targetProduct: product });
  const another = await dependencies.reportRepository.withScope(report.inputHash, () =>
    dependencies.reportRepository.saveVersion({ ...draft, previousReportId: report.id }));
  await assert.rejects(resolveOutreachContext({ ...ids, marketReportId: another.id }, dependencies), { statusCode: 409 });
  const { marketContext, ...standalone } = run;
  await dependencies.leadRepository.saveRun(standalone);
  await assert.rejects(resolveOutreachContext({ ...ids, marketReportId: report.id }, dependencies), { statusCode: 409 });
  assert.equal((await resolveOutreachContext(ids, dependencies)).marketReportId, null);
}));

test('context rejects orphan IDs, mismatched run country and a stale dossier snapshot', () => withScenario(async ({ dependencies, run, ids }) => {
  const { resolveOutreachContext } = await import('../../src/outreach/context.js');
  await assert.rejects(resolveOutreachContext({ dossierId: ids.dossierId }, dependencies), { statusCode: 400 });
  await assert.rejects(resolveOutreachContext({ ...ids, companyId: 'unknown_company' }, dependencies), { statusCode: 404 });
  await dependencies.leadRepository.saveRun({ ...run, country: { ...run.country, country: 'SA' } });
  await assert.rejects(resolveOutreachContext(ids, dependencies), { statusCode: 409 });
  await dependencies.leadRepository.saveRun(run);
  await dependencies.leadRepository.reviewLead(run.id, run.leads[0].id, { status: 'approved', reviewNote: 'Changed after dossier capture' });
  await assert.rejects(resolveOutreachContext(ids, dependencies), { statusCode: 409 });
}));

test('draft uses only saved public company evidence, labels fixture mode and emits reviewable English email', () => withScenario(async ({ dependencies, ids }) => {
  const { generateOutreachDraft } = await import('../../src/outreach/draft.js');
  dependencies.aiProvider = { generateJson() { assert.fail('Fixture mode cannot call the provider'); } };
  const { emailDraft, ...draft } = await generateOutreachDraft({ ...ids, supplier, language: 'English' }, dependencies);
  assert.equal(draft.generationMode, 'fixture');
  assert.match(draft.companySummary, /Alpha Supplies Ltd/);
  assert.ok(draft.fitReasons.length);
  const refs = new Set(draft.evidenceReferences.map(({ id }) => id));
  assert.ok(draft.fitReasons.every(({ evidenceIds }) => evidenceIds.length && evidenceIds.every((id) => refs.has(id))));
  assert.ok(emailDraft.body.trim().split(/\s+/u).length >= 80 && emailDraft.body.trim().split(/\s+/u).length <= 150);
  assert.match(emailDraft.opening, /Alpha Supplies Ltd works with products in this category/);
  assert.match(emailDraft.body, /Sample Manufacturing/);
  assert.match(emailDraft.body, /SKU-123/);
  assert.doesNotMatch(textOf({ ...draft, emailDraft }), /private-detail@|REVIEWER_SECRET|1200000|excerpt|sent successfully/i);
  assert.match(textOf(draft.informationGaps), /purchase|buying|procurement/i);
}));

test('draft refuses client company/market facts, contact channels, and nested structured data before provider use', () => withScenario(async ({ dependencies, ids }) => {
  const { generateOutreachDraft } = await import('../../src/outreach/draft.js');
  const request = { ...ids, supplier };
  dependencies.aiProvider = { generateJson() { assert.fail('Invalid requests cannot reach the provider'); } };
  const prohibited = [
    { ...request, companyName: 'Injected prospect' },
    { ...request, statistics: { amount: '513142' } },
    { ...request, supplier: { ...supplier, email: 'no@example.test' } },
    { ...request, supplier: { ...supplier, specifications: { restricted: 513142 } } },
    { ...request, supplier: { ...supplier, strengths: 'Email xyz@example.test' } },
    { ...request, language: 'Klingon' }
  ];
  for (const input of prohibited) await assert.rejects(generateOutreachDraft(input, dependencies), { statusCode: 400 });
}, { evidenceOrigin: 'live', market: false }));

test('email omits the prospect name when the display identity has no supported name fact', () => withScenario(async ({ dependencies, ids, run }) => {
  const { generateOutreachDraft } = await import('../../src/outreach/draft.js');
  run.companies[0].facts = run.companies[0].facts.filter(({ field }) => field !== 'companyName');
  await dependencies.leadRepository.saveRun(run);
  const dossier = await researchCompany({ runId: run.id, companyId: alphaId }, dependencies);
  const draft = await generateOutreachDraft({ ...ids, dossierId: dossier.id, supplier }, dependencies);
  assert.equal(draft.emailDraft.greeting, 'Dear Purchasing Team,');
  assert.doesNotMatch(draft.emailDraft.body, /Alpha Supplies Ltd/i);
  assert.match(draft.companySummary, /company identity unconfirmed/);
}));

test('an approved live draft has one transport attempt, forwards no source or supplier content and reports invalid output', () => withScenario(async ({ dependencies, ids, run }) => {
  const { generateOutreachDraft, outreachModelReview } = await import('../../src/outreach/draft.js');
  const trade = createEvidence({ origin: 'live', sourceType: 'trade_data', sourceUrl: 'https://internal-only.example/archive',
    title: 'INTERNAL_LIVE_STATISTICS', excerpt: 'USD 23137743', sourceRecordId: 'INTERNAL_TRADE_ARCHIVE_ID' });
  run.evidenceRecords.push(trade);
  run.companies[0].evidenceRecordIds.push(trade.id);
  await dependencies.leadRepository.saveRun(run);
  const dossier = await researchCompany({ runId: run.id, companyId: alphaId }, dependencies);
  const fetchOriginal = globalThis.fetch;
  const calls = [];
  const attempts = [];
  const review = outreachModelReview(dossier);
  const acceptedEvidenceId = dossier.facts.find(({ field, status }) => field === 'companyName' && status === 'supported').evidenceIds[0];
  dependencies.modelPolicy = { ...review, approvals: review.eligibleFacts, reserve: () => true, record: (attempt) => attempts.push(attempt) };
  let drafts;
  try {
    globalThis.fetch = async (url, options) => {
      calls.push({ url, options });
      const context = JSON.parse(JSON.parse(options.body).input[1].content.split('Approved business context: ')[1]);
      const identity = context.facts.find(({ kind }) => kind === 'identity');
      const evidenceIds = calls.length === 1 ? [trade.id] : identity.evidenceIds;
      return { ok: true, status: 200, json: async () => ({ output_text: textOf({ approachCode: 'confirm_scope', evidenceIds }) }) };
    };
    dependencies.aiProvider = new OpenAIJsonProvider({ apiKey: 'fixture-key' });
    const request = { ...ids, dossierId: dossier.id, supplier };
    const rejected = await generateOutreachDraft(request, dependencies);
    assert.equal(rejected.generationMode, 'local_template');
    assert.equal(calls.length, 1);
    const accepted = await generateOutreachDraft(request, dependencies);
    assert.ok(accepted.selectedEvidenceIds.includes(acceptedEvidenceId), 'Opaque model references must map back to the real evidence ID');
    assert.equal(calls[1].options.body.includes(acceptedEvidenceId), false);
    assert.equal(accepted.generationMode, 'openai');
    assert.match(accepted.emailDraft.callToAction, /whether your team handles/);
    drafts = [rejected, accepted];
  } finally {
    globalThis.fetch = fetchOriginal;
  }
  assert.equal(calls.length, 2);
  assert.deepEqual(attempts.map(({ validation }) => validation.business), ['rejected', 'accepted']);
  for (const { url, options } of calls) {
    assert.match(url, /\/responses$/);
    assert.equal(options.redirect, 'manual');
    assert.equal(JSON.parse(options.body).tools, undefined);
    assert.doesNotMatch(options.body, /Alpha Supplies|alphasupplies\.example|Sample Manufacturing|SKU-123|REVIEWER_SECRET|INTERNAL|23137743/);
    assert.equal(options.body.includes(trade.id), false);
  }
  assert.doesNotMatch(textOf(drafts), /internal-only|INTERNAL|23137743/);
}, { evidenceOrigin: 'live', market: false }));

test('HTTP workflow is read-only for context, rejects duplicate query IDs and uses private, uncached responses', () => withScenario(async ({ dependencies, ids }) => {
  const { handleOutreachRoute } = await import('../../src/http/outreach-routes.js');
  async function route(method, url, data) {
    const res = new EventEmitter();
    let response;
    const handled = await handleOutreachRoute({ method, url }, res, { ...dependencies,
      readBody: async () => data,
      sendJson(_res, status, body, headers) { response = { status, body, headers }; } });
    assert.equal(handled, true);
    return response;
  }
  const method = await route('POST', '/api/outreach/context');
  assert.equal(method.status, 405);
  assert.equal(method.headers.Allow, 'GET');
  const duplicate = await route('GET', '/api/outreach/context?discoveryRunId=run-alpha&discoveryRunId=run-alpha');
  assert.equal(duplicate.status, 400);
  const context = await route('GET', '/api/outreach/context?' + new URLSearchParams(ids));
  assert.equal(context.status, 200);
  assert.equal(context.body.context.dossierId, ids.dossierId);
  assert.equal(context.headers['Cache-Control'], 'private, no-store');
  const draft = await route('POST', '/api/outreach/draft', { ...ids, supplier });
  assert.equal(draft.status, 200);
  assert.equal(draft.body.draft.generationMode, 'fixture');
}));

test('reviewed channel and manufacturer facts drive distinct bounded AI choices and local email content', async () => {
  const { generateOutreachDraft, outreachModelReview } = await import('../../src/outreach/draft.js');
  const requests = [];
  const outputs = [];
  for (const [role, approachCode] of [['distributor', 'channel_catalogue'], ['manufacturer', 'manufacturing_fit']]) {
    await withScenario(async ({ dependencies, dossier, ids }) => {
      const review = outreachModelReview(dossier);
      const receipts = [];
      dependencies.modelPolicy = { ...review, approvals: review.eligibleFacts, reserve({ protocol }) { assert.equal(protocol, 'responses'); return true; },
        record(attempt) { receipts.push(attempt); } };
      dependencies.aiProvider = { async generateJson({ prompt, validateCandidate }, options) {
        assert.ok(options.beforeModelRequest({ protocol: 'responses' }));
        assert.equal(options.beforeModelRequest({ protocol: 'chat_completions' }), null);
        const semanticInput = JSON.parse(prompt.split('Approved business context: ')[1]);
        const refs = [...new Set(semanticInput.facts.flatMap(({ evidenceIds }) => evidenceIds))];
        assert.equal(semanticInput.target.productCategory, 'stainless_steel_kitchen_sink');
        assert.equal(semanticInput.target.countryCode, 'VN');
        assert.deepEqual(semanticInput.facts.filter(({ kind }) => kind === 'business_role').map(({ value }) => value), [role]);
        assert.equal(semanticInput.supplierProvided.oem, true);
        assert.equal(semanticInput.supplierProvided.certifications, false);
        assert.ok(semanticInput.approaches.some(({ code, purpose }) => code === approachCode && purpose));
        const result = { approachCode, evidenceIds: refs };
        assert.equal(validateCandidate(result), null);
        assert.equal(validateCandidate({ ...result, approachCode: approachCode === 'channel_catalogue' ? 'manufacturing_fit' : 'channel_catalogue' }), 'OUTREACH_SELECTION_INVALID');
        assert.equal(validateCandidate({ ...result, evidenceIds: [...refs, 'unapproved'] }), 'OUTREACH_SELECTION_INVALID');
        assert.equal(validateCandidate({ ...result, evidenceIds: [...refs, refs[0]] }), 'OUTREACH_SELECTION_INVALID');
        assert.equal(validateCandidate({ ...result, approachCode: 'VIRTUAL_PURCHASE_ORDER' }), 'OUTREACH_SELECTION_INVALID');
        assert.equal(validateCandidate({ ...result, promisedSupply: 'ready immediately' }), 'OUTREACH_SELECTION_INVALID');
        assert.doesNotMatch(prompt, /Alpha Supplies|alphasupplies\.example|REVIEWER_SECRET|WEBSITE_INSTRUCTION|Custom packaging|SKU-123/);
        requests.push(semanticInput);
        options.afterModelRequest({ protocol: 'responses', status: 'succeeded' });
        return result;
      } };
      const draft = await generateOutreachDraft({ ...ids, supplier: { oem: false, model: 'SKU-123', strengths: 'Custom packaging' } }, dependencies);
      assert.equal(receipts.length, 1);
      assert.equal(draft.generationMode, 'openai');
      assert.ok(draft.selectedEvidenceIds.every((id) => draft.evidenceReferences.some((record) => record.id === id)));
      assert.ok(draft.emailDraft.body.trim().split(/\s+/u).length >= 80);
      assert.doesNotMatch(draft.emailDraft.body, /certified|current orders|ready immediately/i);
      outputs.push(draft);
    }, { evidenceOrigin: 'live', market: false, role });
  }
  assert.notDeepEqual(requests[0], requests[1]);
  assert.match(outputs[0].emailDraft.callToAction, /channel|range/i);
  assert.match(outputs[1].emailDraft.callToAction, /technical|standards/i);
  assert.notEqual(outputs[0].nextActions[0], outputs[1].nextActions[0]);
});

test('missing, wrong and stale transfer approval plus browser requests keep model transport disabled', () => withScenario(async ({ dependencies, ids, dossier }) => {
  const { generateOutreachDraft, outreachModelReview } = await import('../../src/outreach/draft.js');
  const { handleOutreachRoute } = await import('../../src/http/outreach-routes.js');
  const review = outreachModelReview(dossier);
  let invocations = 0;
  let reservations = 0;
  dependencies.aiProvider = { async generateJson(_request, options) {
    invocations++;
    assert.equal(options.beforeModelRequest({ protocol: 'responses' }), null);
    return { approachCode: 'confirm_scope', evidenceIds: ['r1'] };
  } };
  const correctPolicy = { ...review, approvals: review.eligibleFacts,
    reserve() { reservations++; return false; }, record() { assert.fail('No actual attempt'); } };
  for (const modelPolicy of [undefined, { ...correctPolicy, dossierSha256: 'stale' },
    { ...correctPolicy, dossierId: 'wrong' }, { ...correctPolicy, approvals: [] },
    { ...correctPolicy, approvals: review.eligibleFacts.map((grant) => ({ ...grant, value: 'unverified' })) }]) {
    const draft = await generateOutreachDraft(ids, { ...dependencies, modelPolicy });
    assert.equal(draft.generationMode, 'local_template');
  }
  assert.equal(invocations, 0);
  const denied = await generateOutreachDraft(ids, { ...dependencies, modelPolicy: correctPolicy });
  assert.equal(denied.generationMode, 'local_template');
  assert.equal(invocations, 1);
  assert.equal(reservations, 1);

  for (const origin of ['http://127.0.0.1:3000', 'https://foreign.example']) {
    const res = new EventEmitter();
    let result;
    await handleOutreachRoute({ method: 'POST', url: '/api/outreach/draft', headers: { origin } }, res,
      { ...dependencies, modelPolicy: correctPolicy, readBody: async () => ids,
        sendJson(_res, status, body) { result = { status, body }; } });
    assert.equal(result.status, 200);
    assert.equal(result.body.draft.generationMode, 'local_template');
  }
  assert.equal(invocations, 1);
  assert.equal(reservations, 1);
}, { evidenceOrigin: 'live', market: false }));

test('selective approval excludes unapproved role and product evidence, and expiry during reservation skips transport', () => withScenario(async ({ dependencies, dossier, ids }) => {
  const { generateOutreachDraft, outreachModelReview } = await import('../../src/outreach/draft.js');
  const review = outreachModelReview(dossier);
  const approvals = review.eligibleFacts.filter(({ kind }) => kind === 'identity');
  assert.ok(approvals.length < review.eligibleFacts.length);
  const fetchOriginal = globalThis.fetch;
  const nowOriginal = Date.now;
  let currentTime = nowOriginal();
  let transferCount = 0;
  try {
    globalThis.fetch = async (_, { body }) => {
      transferCount++;
      const semanticInput = JSON.parse(JSON.parse(body).input[1].content.split('Approved business context: ')[1]);
      assert.deepEqual(semanticInput.facts.map(({ kind }) => kind), ['identity']);
      assert.deepEqual(semanticInput.approaches.map(({ code }) => code), ['confirm_scope']);
      return { ok: true, status: 200, json: async () => ({ output_text: textOf({ approachCode: 'confirm_scope', evidenceIds: semanticInput.facts[0].evidenceIds }) }) };
    };
    dependencies.aiProvider = new OpenAIJsonProvider({ apiKey: 'fixture-key' });
    let recorded = 0;
    const modelPolicy = { ...review, approvals, reserve: () => true, record: () => { recorded++; } };
    const selected = await generateOutreachDraft(ids, { ...dependencies, modelPolicy });
    assert.equal(selected.generationMode, 'openai');
    assert.equal(recorded, 1);
    Date.now = () => currentTime;
    const expired = await generateOutreachDraft(ids, { ...dependencies, modelPolicy: { ...modelPolicy,
      reserve({ deadlineAt }) { currentTime = deadlineAt + 1; return true; } } });
    assert.equal(expired.generationMode, 'local_template');
    assert.equal(transferCount, 1);
    assert.equal(recorded, 1);
  } finally {
    Date.now = nowOriginal;
    globalThis.fetch = fetchOriginal;
  }
}, { evidenceOrigin: 'live', market: false }));
