import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import test from 'node:test';
import { OpenAIJsonProvider } from '../../src/providers/openai-json-provider.js';

async function generate(responses, request, options = {}) {
  const paths = [];
  const receipts = [];
  const server = http.createServer((incoming, outgoing) => {
    incoming.resume();
    const { status = 200, body } = responses[paths.length] || { status: 500, body: '' };
    paths.push(incoming.url);
    outgoing.writeHead(status, { 'Content-Type': 'application/json', Connection: 'close' });
    outgoing.end(body);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const provider = new OpenAIJsonProvider({ apiKey: 'fixture', baseUrl: 'http://127.0.0.1:' + server.address().port });
  try {
    const result = await provider.generateJson({ prompt: 'fixture', ...request }, {
      beforeModelRequest() { return { attemptId: 'model_' + (receipts.length + 1) }; },
      afterModelRequest(receipt) { receipts.push(receipt); },
      ...options
    });
    return { result, paths, receipts, state: provider.status.state };
  } finally {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections?.();
    await closed;
  }
}

const responsesBody = (text) => ({ body: JSON.stringify({ status: 'completed', output_text: text }) });
const chatBody = (content) => ({ body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content } }] }) });

test('parsed null reaches the validator and its trusted rejection permits a successful Chat fallback', async () => {
  const candidates = [];
  const { result, paths, receipts, state } = await generate([responsesBody('null'), chatBody('{"match":true}')], {
    candidateRejectionCodes: ['REASON_FROM_VALIDATOR'],
    validateCandidate(candidate) {
      candidates.push(candidate);
      return candidate?.match ? null : 'REASON_FROM_VALIDATOR';
    }
  });
  assert.deepEqual(candidates, [null, { match: true }]);
  assert.deepEqual(result, { match: true });
  assert.equal(state, 'ready');
  assert.deepEqual(paths, ['/v1/responses', '/v1/chat/completions']);
  assert.deepEqual(receipts.map(({ protocol, status, reason, validation }) => ({ protocol, status, reason, validation })), [
    { protocol: 'responses', status: 'failed', reason: 'model_candidate_rejected',
      validation: { json: 'parsed', business: 'rejected', rejectionCode: 'REASON_FROM_VALIDATOR' } },
    { protocol: 'chat_completions', status: 'succeeded', reason: null,
      validation: { json: 'parsed', business: 'accepted', rejectionCode: null } }
  ]);
});

test('invalid envelope and candidate JSON each produce invalid JSON receipts', async () => {
  const candidates = [];
  const { receipts, result } = await generate([{ body: 'not an envelope' }, chatBody('not a JSON candidate')], {
    validateCandidate(candidate) { candidates.push(candidate); return null; }
  });
  assert.deepEqual(candidates, []);
  assert.equal(result, null);
  assert.equal(receipts.length, 2);
  for (const { reason, validation } of receipts) {
    assert.equal(reason, 'model_invalid_json');
    assert.deepEqual(validation, { json: 'invalid', business: 'not_run', rejectionCode: null });
  }
});

test('non-string Responses text chunks are invalid JSON instead of connection failures', async () => {
  const body = JSON.stringify({ status: 'completed', output: [{ type: 'message', content: [
    { type: 'output_text', text: { toString: null } }
  ] }] });
  const { receipts, result, state } = await generate([{ body }, { body }], { validateCandidate: () => null });
  assert.equal(result, null);
  assert.equal(state, 'invalid_json');
  assert.equal(receipts.length, 2);
  for (const { reason, validation } of receipts) {
    assert.equal(reason, 'model_invalid_json');
    assert.deepEqual(validation, { json: 'invalid', business: 'not_run', rejectionCode: null });
  }
});

test('accepted falsy JSON values complete the request without starting an alternate protocol', async () => {
  for (const value of [null, false, 0, '']) {
    const { result, receipts, paths, state } = await generate([responsesBody(JSON.stringify(value))], {
      validateCandidate: () => null
    });
    assert.equal(result, value);
    assert.equal(state, 'ready');
    assert.deepEqual(paths, ['/v1/responses']);
    assert.equal(receipts[0].status, 'succeeded');
    assert.deepEqual(receipts[0].validation, { json: 'parsed', business: 'accepted', rejectionCode: null });
  }
});

test('unknown rejection values and validator throws both fail closed without leaking data', async () => {
  const { receipts, result, state } = await generate([responsesBody('"sensitive candidate"'), chatBody('false')], {
    candidateRejectionCodes: ['REASON_FROM_VALIDATOR'],
    validateCandidate(candidate) {
      if (candidate === false) throw new Error('sensitive validator error');
      return candidate;
    }
  });
  assert.equal(result, null);
  assert.equal(state, 'candidate_rejected');
  assert.equal(receipts.length, 2);
  for (const { reason, validation } of receipts) {
    assert.equal(reason, 'model_candidate_rejected');
    assert.deepEqual(validation, { json: 'parsed', business: 'rejected', rejectionCode: 'INVALID_OUTPUT_SHAPE' });
  }
  assert.doesNotMatch(JSON.stringify(receipts), /sensitive/);
});

test('HTTP failure and a run stop keep validation at not_run', async () => {
  const now = Date.now();
  let clock = now;
  const { result, receipts } = await generate([{ status: 429, body: '{}' }, chatBody('{}')], {
    validateCandidate() { clock = now + 1_000; return null; }
  }, { clock: () => clock, deadlineAt: now + 1_000 });
  assert.equal(result, null);
  assert.deepEqual(receipts.map(({ status, reason, validation }) => ({ status, reason, validation })), [
    { status: 'failed', reason: 'model_http_error', validation: { json: 'not_run', business: 'not_run', rejectionCode: null } },
    { status: 'cancelled', reason: 'deadline_exceeded', validation: { json: 'not_run', business: 'not_run', rejectionCode: null } }
  ]);
});

test('a request using only legacy accepts keeps the old results and receipt format', async () => {
  const { result, receipts } = await generate([responsesBody('null'), chatBody('{"match":true}')], {
    accepts(candidate) { return candidate.match === true; }
  });
  assert.deepEqual(result, { match: true });
  assert.deepEqual(receipts.map(({ status, reason }) => ({ status, reason })), [
    { status: 'failed', reason: 'model_invalid_json' }, { status: 'succeeded', reason: null }
  ]);
  assert.ok(receipts.every((receipt) => !Object.hasOwn(receipt, 'validation')));
});

test('opt-in diagnosis requires one JSON value and leaves legacy envelope recovery intact', async () => {
  const candidate = '{"match":true}';
  const fenced = '~~~json\n' + candidate + '\n~~~';
  const { receipts, result } = await generate([responsesBody('Unsolicited prose ' + candidate), chatBody(fenced)], {
    validateCandidate: () => null
  });
  assert.equal(result, null);
  assert.deepEqual(receipts.map(({ validation }) => validation), [
    { json: 'invalid', business: 'not_run', rejectionCode: null },
    { json: 'invalid', business: 'not_run', rejectionCode: null }
  ]);
  const legacy = await generate([responsesBody('Legacy wrapper ' + candidate)], { accepts: ({ match }) => match === true });
  assert.deepEqual(legacy.result, { match: true });
  assert.equal(legacy.receipts.length, 1);
});

test('legacy business rejection keeps its existing invalid_json state', async () => {
  const { receipts, result, state } = await generate([responsesBody('{}'), chatBody('{}')], { accepts: () => false });
  assert.equal(result, null);
  assert.equal(state, 'invalid_json');
  assert.deepEqual(receipts.map(({ reason }) => reason), ['model_candidate_rejected', 'model_candidate_rejected']);
  assert.ok(receipts.every((receipt) => !Object.hasOwn(receipt, 'validation')));
});
