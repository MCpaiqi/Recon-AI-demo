import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { modelProbeSpec, probeModelProtocol } from '../../scripts/lib/model-preflight-protocol.mjs';

const config = {
  baseUrl: 'http://127.0.0.1:1',
  model: 'synthetic-model',
  reasoningEffort: 'xhigh',
  apiKey: 'synthetic-probe-secret'
};

function responses(text = '{"ok":true}') {
  return {
    object: 'response', error: null, status: 'completed', incomplete_details: null,
    output: [
      { type: 'reasoning', summary: [] },
      { type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text }] }
    ]
  };
}

function chat(content = '{"ok":true}') {
  return {
    object: 'chat.completion',
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content, refusal: null } }]
  };
}

function fixture(protocol, body) {
  return probeModelProtocol({ protocol, config, transport: async () => new Response(JSON.stringify(body)) });
}

async function withServer(handler, check) {
  const sockets = new Set();
  const server = http.createServer(handler);
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    await check('http://127.0.0.1:' + server.address().port);
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
}

test('bounded payloads exercise both production routes with their own protocol token limit', async () => {
  const requests = [];
  await withServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push({
      route: req.url, method: req.method, auth: req.headers.authorization, body: JSON.parse(Buffer.concat(chunks))
    });
    res.end(JSON.stringify(req.url.endsWith('/responses') ? responses() : chat()));
  }, async (baseUrl) => {
    const first = await probeModelProtocol({ protocol: 'responses', config: { ...config, baseUrl: baseUrl + '/gateway/' } });
    const second = await probeModelProtocol({
      protocol: 'chat_completions', config: { ...config, baseUrl: baseUrl + '/gateway/v1/' }
    });
    const messages = [{ role: 'user', content: 'Return only the JSON object {"ok":true}.' }];
    assert.deepEqual(requests, [
      { route: '/gateway/v1/responses', method: 'POST', auth: 'Bearer synthetic-probe-secret',
        body: { model: 'synthetic-model', input: messages, reasoning: { effort: 'xhigh' }, max_output_tokens: 512 } },
      { route: '/gateway/v1/chat/completions', method: 'POST', auth: 'Bearer synthetic-probe-secret',
        body: { model: 'synthetic-model', messages, max_completion_tokens: 512 } }
    ]);
    for (const result of [first, second]) {
      assert.deepEqual({ ...result, durationMs: 0 }, { status: 'verified', httpStatus: 200, reason: null, durationMs: 0 });
      assert.ok(Number.isInteger(result.durationMs) && result.durationMs >= 0);
    }
  });
  assert.deepEqual(modelProbeSpec.protocols, ['responses', 'chat_completions']);
  assert.equal(modelProbeSpec.requestTimeoutMs, 20_000);
  assert.equal(modelProbeSpec.totalTimeoutMs, 40_000);
  assert.equal(modelProbeSpec.maxResponseBytes, 65_536);
});

test('2xx success depends on protocol completion and a bare one-field JSON object', async () => {
  const refusal = responses();
  refusal.output[1].content.push({ type: 'refusal', refusal: 'private-detail' });
  const messageInterrupted = responses();
  messageInterrupted.output[1].status = 'in_progress';
  const toolOutput = responses();
  toolOutput.output.push({ type: 'function_call', arguments: '{}' });
  const cases = [
    ['responses', responses('  {\n "ok" : true\t}  '), 'verified'],
    ['responses', { ...responses(), error: { message: 'private-detail' } }, 'business_error'],
    ['responses', { ...responses(), status: 'incomplete' }, 'incomplete_response'],
    ['responses', { ...responses(), status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } },
      'incomplete_response', 'model_output_budget_exhausted'],
    ['responses', refusal, 'incomplete_response'],
    ['responses', messageInterrupted, 'incomplete_response'],
    ['responses', toolOutput, 'invalid_protocol'],
    ['responses', { ...responses(), object: undefined }, 'invalid_protocol'],
    ['responses', { status: 'completed', output_text: '{"ok":true}' }, 'invalid_protocol'],
    ['chat_completions', { ...chat(), error: { message: 'private-detail' } }, 'business_error'],
    ['chat_completions', { ...chat(), object: undefined }, 'invalid_protocol'],
    ['chat_completions', { ...chat(), choices: [{ ...chat().choices[0], index: undefined }] }, 'invalid_protocol'],
    ['chat_completions', { object: 'chat.completion', choices: [{ ...chat().choices[0], finish_reason: 'length' }] },
      'incomplete_response', 'model_length_limit'],
    ['chat_completions', { object: 'chat.completion', choices: [{ ...chat().choices[0], finish_reason: 'tool_calls' }] }, 'incomplete_response'],
    ['chat_completions', { object: 'chat.completion', choices: [{ ...chat().choices[0], finish_reason: null }] }, 'incomplete_response'],
    ['chat_completions', { object: 'chat.completion', choices: [{ message: { content: '{"ok":true}' } }] }, 'incomplete_response'],
    ['chat_completions', { object: 'chat.completion', choices: [chat().choices[0], chat().choices[0]] }, 'invalid_protocol'],
    ['chat_completions', { object: 'chat.completion', choices: [{ ...chat().choices[0], message: {
      ...chat().choices[0].message, refusal: 'private-detail'
    } }] }, 'incomplete_response']
  ];
  for (const [protocol, envelope, expected, expectedReason] of cases) {
    const result = await fixture(protocol, envelope);
    assert.equal(result.status, expected, JSON.stringify(envelope));
    if (expectedReason) assert.equal(result.reason, expectedReason);
    assert.equal(result.httpStatus, 200);
    assert.doesNotMatch(JSON.stringify(result), /private-detail/);
  }

  for (const content of ['follow-up {"ok":true}', '{"ok":true} follow-up', '~~~json\n{"ok":true}\n~~~',
    '{"ok":true,"extra":0}', '{"ok":false,"ok":true}', '{"ok":true,"ok":true}', '{"ok":1}', '[{"ok":true}]',
    '{"ok":true}\u00a0', 'null', '']) {
    for (const [protocol, body] of [['responses', responses(content)], ['chat_completions', chat(content)]]) {
      assert.equal((await fixture(protocol, body)).status, 'invalid_json', content);
    }
  }
  const malformed = await probeModelProtocol({
    protocol: 'responses', config, transport: async () => new Response('{"private-detail"')
  });
  assert.equal(malformed.status, 'invalid_json');
  const malformedBytes = Buffer.concat([
    Buffer.from(JSON.stringify(responses()).slice(0, -1) + ',"unused":"'),
    Buffer.from([255]), Buffer.from('"}')
  ]);
  const invalidUtf8 = await probeModelProtocol({
    protocol: 'responses', config, transport: async () => new Response(malformedBytes)
  });
  assert.equal(invalidUtf8.status, 'invalid_json');
});

test('a failure HTTP status is classified without requesting its body or headers', async () => {
  for (const [status, expected] of [[301, 'redirect_blocked'], [410, 'endpoint_gone'], [401, 'auth_or_quota_error'],
    [402, 'auth_or_quota_error'], [403, 'auth_or_quota_error'], [429, 'auth_or_quota_error'],
    [400, 'request_incompatible'], [422, 'request_incompatible'], [500, 'http_error']]) {
    let pulls = 0;
    let cancelled = false;
    const body = new ReadableStream({
      pull() { pulls++; },
      cancel() { cancelled = true; }
    }, { highWaterMark: 0 });
    const result = await probeModelProtocol({ protocol: 'responses', config, transport: async (url, options) => {
      assert.equal(options.redirect, 'manual');
      return { status, body, headers: { get() { assert.fail('failure header was read'); } } };
    } });
    assert.equal(result.status, expected);
    assert.equal(result.httpStatus, status);
    assert.equal(pulls, 0);
    assert.equal(cancelled, true);
  }
});

test('redirect, lost connection, and refused connection never retry a POST', async () => {
  const requests = [];
  let closedUrl;
  let closeRedirect;
  const redirectClosed = new Promise((resolve) => { closeRedirect = resolve; });
  await withServer((req, res) => {
    requests.push(req.url);
    if (req.url.startsWith('/reset')) return req.socket.destroy();
    if (req.url.startsWith('/body-lost')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      // The HTTP body must finish even when the bytes received form a valid candidate.
      res.write(JSON.stringify(responses()), () => req.socket.destroy());
      return;
    }
    res.on('close', closeRedirect);
    res.writeHead(302, { Location: '/secret-location', 'Content-Type': 'text/plain' });
    res.write('secret-body-without-EOF');
  }, async (baseUrl) => {
    closedUrl = baseUrl;
    const redirect = await probeModelProtocol({ protocol: 'responses', config: { ...config, baseUrl } });
    assert.equal(redirect.status, 'redirect_blocked');
    assert.doesNotMatch(JSON.stringify(redirect), /secret/);
    assert.equal(await Promise.race([redirectClosed.then(() => true), delay(500, false)]), true);
    const lost = await probeModelProtocol({
      protocol: 'responses', config: { ...config, baseUrl: baseUrl + '/reset' }
    });
    assert.equal(lost.status, 'unconfirmed');
    assert.equal(lost.httpStatus, null);
    const lostBody = await probeModelProtocol({
      protocol: 'responses', config: { ...config, baseUrl: baseUrl + '/body-lost' }
    });
    assert.equal(lostBody.status, 'unconfirmed');
    assert.equal(lostBody.httpStatus, 200);
    assert.deepEqual(requests, ['/v1/responses', '/reset/v1/responses', '/body-lost/v1/responses']);
  });
  const refused = await probeModelProtocol({ protocol: 'responses', config: { ...config, baseUrl: closedUrl } });
  assert.equal(refused.status, 'transport_error');
});

test('reader enforces the byte cap for both declared size and chunked bodies', async () => {
  const serialized = JSON.stringify(responses());
  const pad = ' '.repeat(65_536 - Buffer.byteLength(serialized));
  const accepted = await probeModelProtocol({
    protocol: 'responses', config, transport: async () => new Response(serialized + pad)
  });
  assert.equal(accepted.status, 'verified');

  let pulled = false;
  let cancelled = false;
  const declared = await probeModelProtocol({ protocol: 'responses', config, transport: async () => new Response(
    new ReadableStream({ pull() { pulled = true; }, cancel() { cancelled = true; } }, { highWaterMark: 0 }),
    { headers: { 'Content-Length': '65537' } }
  ) });
  assert.equal(declared.status, 'response_too_large');
  assert.equal(pulled, false);
  assert.equal(cancelled, true);

  let closeOversized;
  const oversizedClosed = new Promise((resolve) => { closeOversized = resolve; });
  await withServer((req, res) => {
    res.on('close', closeOversized);
    res.write(serialized);
    res.write(pad);
    res.write(' ');
  }, async (baseUrl) => {
    const streamed = await probeModelProtocol({ protocol: 'responses', config: { ...config, baseUrl } });
    assert.equal(streamed.status, 'response_too_large');
    assert.equal(await Promise.race([oversizedClosed.then(() => true), delay(500, false)]), true);
  });
});

test('one absolute deadline closes the body stream even while it is making progress', async () => {
  let closeSlow;
  const slowClosed = new Promise((resolve) => { closeSlow = resolve; });
  await withServer((req, res) => {
    res.write('{"status":');
    const interval = setInterval(() => res.write(' '), 5);
    res.on('close', () => { clearInterval(interval); closeSlow(); });
  }, async (baseUrl) => {
    const result = await probeModelProtocol({
      protocol: 'responses', config: { ...config, baseUrl }, timeoutMs: 100
    });
    assert.equal(result.status, 'timeout');
    assert.equal(result.httpStatus, 200);
    assert.equal(await Promise.race([slowClosed.then(() => true), delay(500, false)]), true);
  });
});

test('caller abort stops a stalled transport and does not expose the upstream error', async () => {
  const controller = new AbortController();
  let signal;
  const pending = probeModelProtocol({
    protocol: 'responses', config, signal: controller.signal, transport: (url, options) => {
      signal = options.signal;
      return new Promise(() => {});
    }
  });
  controller.abort(new Error('private-detail'));
  const result = await pending;
  assert.equal(result.status, 'unconfirmed');
  assert.equal(result.reason, 'model_attempt_cancelled');
  assert.equal(signal.aborted, true);
  assert.doesNotMatch(JSON.stringify(result), /private-detail/);
});
