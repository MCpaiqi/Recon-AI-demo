import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import test from 'node:test';
import { createEvidence } from '../../src/evidence/evidence-record.js';
import { OpenAIJsonProvider } from '../../src/providers/openai-json-provider.js';
import { collectMarketEvidence } from '../../src/market-research/acquisition.js';
import { synthesizeMarketEvidence } from '../../src/market-research/synthesis.js';
import { collect, setup, numericSentence } from './fixtures.mjs';

function candidate(prompt, invalid) {
  const body = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1));
  const fact = body.observations.find((item) => item.numeric);
  const id = fact.factId;
  const response = { selectedFactIds: [id], summaryFactIds: [id], analysis: [{ kind: 'source_scope', factIds: [id] }] };
  if (invalid === 'value') response.facts = [{ ...fact, value: 12 }];
  if (invalid === 'quote') response.selectedFactIds[0] = { factId: id, quote: 'I made this up.' };
  if (invalid === 'unknown') response.summaryFactIds[0] = 'fact_ev_unknown';
  if (invalid === 'duplicate') response.selectedFactIds.push(id);
  if (invalid === 'empty') response.selectedFactIds.length = 0;
  if (invalid === 'summary') response.summaryFactIds.length = 0;
  if (invalid === 'analysis') response.analysis[0].text = 'The market grew by 35%.';
  if (invalid === 'kind') response.analysis[0].kind = 'invented_strategy';
  if (invalid === 'unselected') response.analysis[0].factIds = ['fact_ev_unselected'];
  if (invalid === 'semantics') response.analysis[0].kind = 'verify_snippet';
  return response;
}

async function loopback(handle, verify) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    requests.push(req.url);
    const data = JSON.parse(raw);
    const prompt = (data.input || data.messages)[1].content;
    const response = await handle(req.url, prompt);
    if (res.destroyed) return;
    res.writeHead(response.status ?? 200, { 'Content-Type': 'application/json', Connection: 'close' });
    res.end(JSON.stringify(response.body));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    await verify(new OpenAIJsonProvider({ apiKey: 'fixture', baseUrl: 'http://127.0.0.1:' + server.address().port }), requests);
  } finally {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections?.();
    await closed;
  }
}

test('one failed Responses request and one valid Chat request are recorded for this report', async () => {
  await loopback((url, prompt) => url.endsWith('/responses') ? { status: 503, body: {} }
    : { body: { choices: [{ message: { content: JSON.stringify(candidate(prompt)) } }] } }, async (aiProvider, requests) => {
    const draft = await collect({ aiProvider });
    assert.deepEqual(requests, ['/v1/responses', '/v1/chat/completions']);
    assert.equal(draft.modelMode, 'openai');
    assert.equal(draft.resultStatus, 'complete');
    assert.deepEqual(draft.modelExecutions.map(({ status, httpStatus }) => [status, httpStatus]), [['failed', 503], ['succeeded', 200]]);
    assert.deepEqual(draft.modelExecutions.map(({ validation }) => validation), [
      { json: 'not_run', business: 'not_run', rejectionCode: null },
      { json: 'parsed', business: 'accepted', rejectionCode: null }
    ]);
    assert.equal(draft.facts.length, 2, 'Unselected observations remain in the report.');
    assert.ok(draft.facts[0].citations[0].quote === numericSentence);
    assert.equal(draft.facts[0].numeric.period, '2024');
    assert.equal(draft.analysis[0].kind, 'source_scope');
    assert.ok(draft.summary.text.includes(numericSentence));
  });
});

const rejections = {
  value: 'INVALID_OUTPUT_SHAPE', quote: 'INVALID_OUTPUT_SHAPE', unknown: 'UNKNOWN_FACT_ID',
  duplicate: 'DUPLICATE_FACT_ID', empty: 'EMPTY_SELECTION', summary: 'INVALID_SUMMARY_SCOPE',
  analysis: 'INVALID_OUTPUT_SHAPE', kind: 'INVALID_ANALYSIS_KIND', unselected: 'INVALID_ANALYSIS_REFERENCE',
  semantics: 'INVALID_ANALYSIS_SEMANTICS', null: 'INVALID_OUTPUT_SHAPE', json: null
};
for (const [invalid, rejectionCode] of Object.entries(rejections)) {
  test('whole invalid model output is rejected: ' + invalid, async () => {
    await loopback((_url, prompt) => ({ body: { output_text: invalid === 'json' ? 'broken' : JSON.stringify(invalid === 'null' ? null : candidate(prompt, invalid)) } }),
      async (aiProvider, requests) => {
        const draft = await collect({ aiProvider });
        assert.equal(requests.length, 2);
        assert.equal(draft.modelMode, 'local_fallback');
        assert.equal(draft.resultStatus, 'complete');
        for (const attempt of draft.modelExecutions) {
          assert.equal(attempt.httpStatus, 200);
          assert.equal(attempt.reason, rejectionCode ? 'model_candidate_rejected' : 'model_invalid_json');
          assert.deepEqual(attempt.validation, rejectionCode
            ? { json: 'parsed', business: 'rejected', rejectionCode }
            : { json: 'invalid', business: 'not_run', rejectionCode: null });
        }
        assert.equal(draft.facts.find(({ numeric }) => numeric).value, 1.2);
        assert.equal(draft.analysis.some(({ text }) => text.includes('35%')), false);
      });
  });
}

test('a usable summary includes a supported target when available and snippet analysis stays linked', async () => {
  const snippet = 'Vietnam wholesalers supply stainless steel kitchen sinks to local stores.';
  const rows = [{ text: numericSentence }, { text: snippet, snippet, status: 403 }];
  let sent;
  await loopback((url, prompt) => {
    sent = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1));
    const body = sent.observations.find(({ status }) => status === 'supported')?.factId;
    const lead = sent.observations.find(({ status }) => status === 'inferred')?.factId;
    const output = { selectedFactIds: [lead, body], summaryFactIds: [url.endsWith('/responses') ? lead : body],
      analysis: [{ kind: 'verify_snippet', factIds: [lead] }] };
    return { body: { output_text: JSON.stringify(output) } };
  }, async (aiProvider, requests) => {
    const draft = await collect({ aiProvider, rows });
    assert.equal(draft.modelMode, 'openai');
    assert.equal(requests.length, 2);
    assert.deepEqual(draft.modelExecutions.map(({ validation }) => validation.rejectionCode), ['INVALID_SUMMARY_SCOPE', null]);
    assert.equal(draft.facts[0].status, 'inferred', 'Selection can change order while preserving fact status.');
    assert.deepEqual(draft.summary.factIds, [draft.facts[1].id]);
    assert.deepEqual(draft.analysis[0].factIds, [draft.facts[0].id]);
    assert.equal(draft.analysis[0].kind, 'verify_snippet');
    assert.equal(sent.evidence.find(({ id }) => id === draft.facts[1].evidenceIds[0]).publisher, 'Fixture desk 1');
    assert.equal(sent.observations[0].citations[0].quote, numericSentence);
    assert.equal(sent.observations[0].numeric.period, '2024');
  });
});

test('selecting only conflicting facts requires useful analysis and cannot put the readings in the summary', async () => {
  const compare = numericSentence.replace('1.2', '3.2');
  const rows = [{ text: numericSentence }, { text: compare }];
  await loopback((url, prompt) => {
    const { observations } = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1));
    const ids = observations.map(({ factId }) => factId);
    const output = { selectedFactIds: ids, summaryFactIds: [],
      analysis: url.endsWith('/responses') ? [] : [{ kind: 'reconcile_conflict', factIds: [...ids].reverse() }] };
    return { body: { output_text: JSON.stringify(output) } };
  }, async (aiProvider, requests) => {
    const draft = await collect({ aiProvider, rows });
    assert.equal(requests.length, 2);
    assert.equal(draft.modelMode, 'openai');
    assert.deepEqual(draft.modelExecutions.map(({ validation }) => validation.rejectionCode), ['INVALID_ANALYSIS_SEMANTICS', null]);
    assert.deepEqual(draft.summary.factIds, []);
    assert.equal(draft.analysis[0].kind, 'reconcile_conflict');
    assert.deepEqual(draft.facts.map(({ numeric }) => numeric.rawValue), ['1.2', '3.2']);
    assert.ok(draft.facts.every(({ status }) => status === 'conflicting'));
    assert.ok(draft.uncertainties.some(({ code }) => code === 'MARKET_NUMERIC_CONFLICT'));
  });
});

test('evidence and prompt limits never remove archived facts or admit a fact outside the sent input', async () => {
  for (const pathLength of [0, 2000]) {
    const { input, budget } = await setup();
    const evidenceRecords = Array.from({ length: 65 }, (_, i) => createEvidence({
      sourceType: 'public_page', sourceUrl: 'https://example.invalid/' + 'a'.repeat(pathLength) + '/' + i,
      excerpt: 'Vietnam retailers carry stainless steel kitchen sinks in specialist showrooms.', origin: 'fixture'
    }));
    const acquisition = { evidenceRecords, sourceDocuments: [] };
    let capture;
    const aiProvider = { async generateJson({ prompt, validateCandidate }) {
      const sent = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1));
      const outsideId = 'fact_' + evidenceRecords.at(-1).id;
      const rejection = validateCandidate({ selectedFactIds: [outsideId], summaryFactIds: [], analysis: [] });
      capture = { sent, prompt, rejection };
      return null;
    } };
    try {
      const result = await synthesizeMarketEvidence({ input, acquisition, budget }, { aiProvider });
      assert(capture.prompt.length <= 50000);
      assert(capture.sent.evidence.length <= 60);
      assert.equal(capture.sent.evidence.length === 60, pathLength === 0);
      assert.equal(capture.rejection, 'UNKNOWN_FACT_ID');
      assert.equal(result.facts.length, 65);
      assert.ok(result.reasons.some(({ code }) => code === 'MARKET_MODEL_INPUT_TRUNCATED'));
    } finally { budget.dispose(); }
  }
});

test('model attempt limits of zero and one suppress additional HTTP requests', async () => {
  for (const maxModelRequests of [0, 1]) {
    await loopback(() => ({ status: 503, body: {} }), async (aiProvider, requests) => {
      const draft = await collect({ aiProvider, limits: { maxModelRequests } });
      assert.equal(requests.length, maxModelRequests);
      assert.equal(draft.budgetUsage.modelRequests, maxModelRequests);
      assert.equal(draft.modelMode, maxModelRequests ? 'local_fallback' : 'local');
    });
  }
});

test('cancelled model transport does not start a fallback and previously collected facts survive', async () => {
  const controller = new AbortController();
  await loopback(async () => {
    controller.abort();
    return { body: {} };
  }, async (aiProvider, requests) => {
    const { input, deps, budget } = await setup({ aiProvider, signal: controller.signal });
    try {
      const acquisition = await collectMarketEvidence({ input, budget }, deps);
      const synthesis = await synthesizeMarketEvidence({ input, acquisition, budget }, deps);
      assert.equal(requests.length, 1);
      assert.equal(synthesis.modelExecutions[0].status, 'cancelled');
      assert.equal(synthesis.collectionState, 'cancelled');
      assert.ok(synthesis.facts.some(({ value }) => value === 1.2));
    } finally { budget.dispose(); }
  });
});

test('shared deadline blocks fallback after the first transport', async () => {
  let now = Date.now();
  await loopback(() => {
    now += 500000;
    return { status: 503, body: {} };
  }, async (aiProvider, requests) => {
    const { input, deps, budget } = await setup({ aiProvider, clock: () => now, limits: { activeTimeoutMs: 2000 } });
    try {
      const acquisition = await collectMarketEvidence({ input, budget }, deps);
      const synthesis = await synthesizeMarketEvidence({ input, acquisition, budget }, deps);
      assert.equal(requests.length, 1);
      assert.equal(synthesis.modelExecutions[0].status, 'cancelled');
      assert.equal(synthesis.modelExecutions[0].reason, 'deadline_exceeded');
      assert.equal(synthesis.collectionState, 'deadline_exceeded');
      assert.ok(synthesis.facts.some(({ value }) => value === 1.2));
    } finally { budget.dispose(); }
  });
});

test('invalid model endpoint or authorization fails locally without reserving transport', async () => {
  await loopback(() => ({ status: 503, body: {} }), async (aiProvider, requests) => {
    const invalidProviders = [
      new OpenAIJsonProvider({ apiKey: 'fixture', baseUrl: aiProvider.baseUrl.replace('http://', '') }),
      new OpenAIJsonProvider({ apiKey: 'fixture\ninvalid', baseUrl: aiProvider.baseUrl })
    ];
    for (const provider of invalidProviders) {
      const draft = await collect({ aiProvider: provider });
      assert.equal(draft.modelMode, 'local');
      assert.equal(draft.budgetUsage.modelRequests, 0);
      assert.deepEqual(draft.modelExecutions, []);
      assert.ok(draft.reasons.some(({ code }) => code === 'MARKET_MODEL_CONFIGURATION_INVALID'));
      assert.equal(draft.facts.find(({ numeric }) => numeric).value, 1.2);
    }
    assert.equal(requests.length, 0);
  });
});

test('snippet-only numeric evidence is retained as a lead without a numeric fact or model request', async () => {
  await loopback(() => ({ status: 503, body: {} }), async (aiProvider, requests) => {
    const report = await collect({ aiProvider, rows: [{ text: numericSentence, snippet: numericSentence, status: 403 }] });
    assert.equal(report.resultStatus, 'unavailable');
    assert.equal(report.modelMode, 'not_used');
    assert.equal(requests.length, 0);
    assert.equal(report.facts.length, 0);
    assert.ok(report.evidenceRecords.some(({ sourceType, excerpt }) => sourceType === 'search_snippet' && excerpt === numericSentence));
  });
});
