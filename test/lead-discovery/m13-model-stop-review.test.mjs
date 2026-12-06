import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { createLeadDiscoveryEngine } from '../../src/lead-discovery/index.js';
import { LocalLeadDiscoveryAiProvider } from '../../src/lead-discovery/ai/local-ai-provider.js';
import { OpenAIJsonProvider } from '../../src/providers/openai-json-provider.js';

// Reproduce the exact production server.js model wrapper against real loopback HTTP.
// There are no configured acquisition providers, so no later search/page admission
// can incidentally record a model request's stop reason for the engine.
for (const stopping of ['deadline_exceeded', 'cancelled']) {
  test('model fallback preserves actual run stop: ' + stopping, async () => {
    const calls = [];
    let resolveThird;
    const thirdStarted = new Promise((resolve) => { resolveThird = resolve; });
    let resolveClosed;
    const thirdClosed = new Promise((resolve) => { resolveClosed = resolve; });
    const server = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      calls.push(req.url);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (calls.length < 3) {
        const result = calls.length === 1 ? { category: 'sink' }
          : { vi: ['chậu rửa inox'], en: ['stainless steel sink'] };
        res.end(JSON.stringify({ output_text: JSON.stringify(result) }));
      } else {
        res.write('{"output_text":"');
        const interval = setInterval(() => res.write(' '), 10);
        res.once('close', () => { clearInterval(interval); });
        req.socket.once('close', resolveClosed);
        resolveThird();
      }
    });
    const sockets = new Set();
    server.on('connection', (socket) => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const provider = new OpenAIJsonProvider({ apiKey: 'synthetic-only',
      baseUrl: 'http://127.0.0.1:' + server.address().port });
    const local = new LocalLeadDiscoveryAiProvider();
    const modeCalls = [];
    const saved = [];
    const controller = new AbortController();
    const engine = await createLeadDiscoveryEngine({
      aiProvider: {
        honorsDiscoverySignal: true,
        async generateJson(request, recordMode, context) {
          const remote = await provider.generateJson(request, context);
          const mode = remote != null ? 'openai' : 'local_fallback';
          modeCalls.push([request.task, mode]);
          recordMode?.(mode);
          return remote != null ? remote : local.generateJson(request);
        }
      },
      budgetLimits: { activeTimeoutMs: stopping === 'deadline_exceeded' ? 550 : 2000 },
      evidenceOrigin: 'fixture',
      repository: { async saveRun(run) { saved.push(structuredClone(run)); } }
    });
    try {
      const pending = engine.discover({ country: 'VN', product: 'stainless steel sink' }, { signal: controller.signal });
      assert.equal(await Promise.race([thirdStarted.then(() => true), pending.then(() => false)]), true);
      if (stopping === 'cancelled') controller.abort();
      const run = await pending;
      await Promise.race([thirdClosed, delay(500).then(() => { throw new Error('model socket stayed open'); })]);
      assert.equal(calls.length, 3, 'deadline must not start Chat Completions fallback');
      assert.deepEqual(calls, ['/v1/responses', '/v1/responses', '/v1/responses']);
      assert.equal(modeCalls.at(-1)[1], 'local_fallback');
      assert.equal(saved.length, 1);
      assert.deepEqual(saved[0], run);
      assert.equal(run.budgetUsage.reasons.includes(stopping), true, 'the actual stop reason must be saved even when local fallback returned a result');
      assert.ok(run.reasons.some(({ code }) => code === stopping.toUpperCase()));
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    }
  });
}

test('the clock passing the deadline after successful planning adds no stop reason', async () => {
  let now = Date.now();
  const aiProvider = { honorsDiscoverySignal: true, async generateJson({ task }, recordMode, { deadlineAt }) {
    recordMode('openai');
    if (task === 'product_concept') return { category: 'sink' };
    if (task === 'product_vocabulary') return { en: ['stainless steel sink'], vi: ['chậu rửa inox'] };
    now = deadlineAt + 1;
    return [{ code: '732410', reason: 'Fixed result' }];
  } };
  const engine = await createLeadDiscoveryEngine({ aiProvider, budgetLimits: { activeTimeoutMs: 500 } });
  const run = await engine.discover({ product: 'stainless steel sink', country: 'VN' }, { clock: () => now });
  assert.equal(run.modelMode, 'openai');
  assert.deepEqual(run.budgetUsage.reasons, []);
  assert.ok(!run.reasons.some(({ code }) => code === 'DEADLINE_EXCEEDED'));
});
