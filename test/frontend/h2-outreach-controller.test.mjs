import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createOutreachDraftController, h2Path, h2Route, readOutreachContext, reportMatchesDraft
} from '../../public/outreach-controller.js';

const marketReportId = '20000000-0000-4000-8000-000000000001';
const dossierId = '20000000-0000-4000-8000-000000000002';
const ids = { marketReportId, discoveryRunId: 'discovery-1', companyId: 'company_1', dossierId };
const fixtureDraft = { ...ids, generationMode: 'fixture', emailDraft: { subject: 'Subject', body: 'Body' } };

test('workflow URLs carry only validated identifier fields and preserve legacy market links', () => {
  const value = h2Path({ ...ids, supplier: 'private', product: 'private' }, 'outreach');
  assert.deepEqual(h2Route('http://localhost' + value), { ids, view: 'outreach' });
  assert.equal(h2Route('http://localhost/?marketReportId=' + marketReportId + '&dossierId=' + dossierId + '#outreach').invalid, true);
  assert.equal(h2Route('http://localhost/?marketReportId=' + marketReportId + '&marketReportId=' + marketReportId + '#prospects').invalid, true);
  assert.deepEqual(h2Route('http://localhost/?marketReport=' + marketReportId + '#research'),
    { ids: { marketReportId }, view: 'research' });
});

test('context takes a server-resolved parent only for the exact requested descendants', async () => {
  const { marketReportId: omitted, ...standaloneRequest } = ids;
  const result = await readOutreachContext(async (url) => {
    assert.equal(new URL(url, 'http://localhost').searchParams.has('marketReportId'), false);
    return { ok: true, context: ids };
  }, standaloneRequest);
  assert.deepEqual(result, ids);
  await assert.rejects(() => readOutreachContext(async () => ({
    ok: true, context: { ...ids, companyId: 'other' }
  }), ids));
});

test('product or country edits detach the original report from the discovery request', () => {
  const context = { marketReportId, product: '不锈钢厨房水槽', country: { code: 'SA' } };
  assert.equal(reportMatchesDraft(context, { product: ' 不锈钢厨房水槽 ', country: 'SA', targetCompanyType: 'distributor', hsCode: '732410' }), true);
  assert.equal(reportMatchesDraft(context, { product: '不锈钢厨房水槽', country: 'VN' }), false);
  assert.equal(reportMatchesDraft(context, { product: '普通水槽', country: 'SA' }), false);
});

test('duplicate submissions share one POST and a response from another dossier is discarded', async () => {
  const posts = [];
  const c = createOutreachDraftController({
    request: (path, method, payload) => {
      assert.equal(path, '/api/outreach/draft');
      assert.equal(method, 'POST');
      return new Promise((resolve, reject) => posts.push({ payload, resolve, reject }));
    }
  });
  c.select(ids);
  const first = c.generate({ companyName: 'A' });
  await c.generate({ companyName: 'A' });
  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0].payload, { ...ids, supplier: { companyName: 'A' }, language: 'English' });
  const next = { ...ids, dossierId: '20000000-0000-4000-8000-000000000003' };
  c.select(next);
  const second = c.generate({ companyName: 'B' });
  posts[0].resolve({ ok: true, draft: fixtureDraft });
  await first;
  assert.equal(c.snapshot().draft, null);
  posts[1].resolve({ ok: true, draft: { ...fixtureDraft, ...next, generationMode: 'local_template' } });
  await second;
  assert.equal(c.snapshot().status, 'ready');
  assert.equal(c.snapshot().draft.generationMode, 'local_template');
});

test('a successful response must identify its exact selected run, company and dossier', async () => {
  let responseDraft;
  const c = createOutreachDraftController({ request: async () => ({ ok: true, draft: responseDraft }) });
  c.select(ids);
  for (const key of Object.keys(ids)) {
    responseDraft = { ...fixtureDraft };
    delete responseDraft[key];
    await c.generate({});
    assert.equal(c.snapshot().status, 'failed', key + ' is absent');
    assert.equal(c.snapshot().draft, null);
  }
  c.select({ ...ids, marketReportId: null });
  responseDraft = { ...fixtureDraft, marketReportId: null };
  await c.generate({});
  assert.equal(c.snapshot().status, 'ready');
});

test('failed regeneration preserves the current draft and reset invalidates in-flight results', async () => {
  const pending = [];
  const c = createOutreachDraftController({
    request: () => new Promise((resolve, reject) => pending.push({ resolve, reject }))
  });
  c.select(ids);
  const first = c.generate({ companyName: 'A' });
  pending[0].resolve({ ok: true, draft: fixtureDraft });
  await first;
  const second = c.generate({ companyName: 'B' });
  pending[1].reject(new Error('retryable'));
  await second;
  assert.equal(c.snapshot().status, 'failed');
  assert.equal(c.snapshot().draft, fixtureDraft);
  const third = c.generate({ companyName: 'C' });
  c.select(null);
  pending[2].resolve({ ok: true, draft: fixtureDraft });
  await third;
  assert.equal(c.snapshot().status, 'idle');
  assert.equal(c.snapshot().draft, null);
});
