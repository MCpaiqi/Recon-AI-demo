import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { SerpApiSearchProvider } from '../../src/lead-discovery/acquisition/providers/serpapi-provider.js';

async function withMockSerpApi(handler, fn) {
  const server = http.createServer(handler);
  const sockets = new Set();
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const endpoint = 'http://127.0.0.1:' + server.address().port;
  try {
    return await fn(endpoint);
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
}

test('SerpApiSearchProvider caches results across normalized queries and restarts until TTL expires', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'recon-serpapi-cache-'));
  const cacheFile = path.join(tempDir, 'search-cache.json');
  let calls = 0;
  let now = Date.parse('2026-12-06T10:00:00.000Z');
  const secretKey = 'synthetic-secret-api-key-12345';

  try {
    await withMockSerpApi((_req, res) => {
      calls += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        search_metadata: { status: 'Success' },
        organic_results: [
          { title: `Sink Importer #${calls}`, link: `https://importer-${calls}.example/products`, snippet: 'Stainless steel kitchen sinks' }
        ]
      }));
    }, async (endpoint) => {
      const provider1 = new SerpApiSearchProvider({
        apiKey: secretKey,
        endpoint,
        cacheTtlMs: 60 * 60 * 1000,
        cacheFile,
        clock: () => now
      });

      const first = await provider1.search('Stainless   Steel Sink', { country: 'SA', language: 'en', limit: 5 });
      assert.equal(calls, 1);
      assert.equal(first.length, 1);
      assert.equal(first[0].title, 'Sink Importer #1');
      assert.equal(first[0].retrievedAt, '2026-12-06T10:00:00.000Z');

      // Same query with different spacing/casing within TTL reuses cache without hitting upstream.
      now += 10 * 60 * 1000;
      let reportedCount = null;
      let reportedStatus = null;
      const second = await provider1.search('  stainless steel sink ', {
        country: 'sa',
        language: 'EN',
        limit: 5,
        onResultCount(count, status) {
          reportedCount = count;
          reportedStatus = status;
        }
      });
      assert.equal(calls, 1);
      assert.equal(second[0].title, 'Sink Importer #1');
      assert.equal(second[0].retrievedAt, '2026-12-06T10:00:00.000Z');
      assert.equal(reportedCount, 1);
      assert.equal(reportedStatus, 200);

      // Persisted cache must not store API keys and must survive a new provider instance.
      const diskText = await fs.readFile(cacheFile, 'utf8');
      assert.ok(!diskText.includes(secretKey), 'cache file must not contain API key');

      const provider2 = new SerpApiSearchProvider({
        apiKey: secretKey,
        endpoint,
        cacheTtlMs: 60 * 60 * 1000,
        cacheFile,
        clock: () => now
      });
      const third = await provider2.search('stainless steel sink', { country: 'SA', language: 'en', limit: 5 });
      assert.equal(calls, 1);
      assert.equal(third[0].title, 'Sink Importer #1');
      assert.equal(third[0].retrievedAt, '2026-12-06T10:00:00.000Z');

      // Different country does not collide with the cached entry.
      const otherCountry = await provider2.search('stainless steel sink', { country: 'US', language: 'en', limit: 5 });
      assert.equal(calls, 2);
      assert.equal(otherCountry[0].title, 'Sink Importer #2');

      // After TTL expires, upstream is called again and retrievedAt refreshes.
      now += 60 * 60 * 1000;
      const refreshed = await provider2.search('stainless steel sink', { country: 'SA', language: 'en', limit: 5 });
      assert.equal(calls, 3);
      assert.equal(refreshed[0].title, 'Sink Importer #3');
      assert.equal(refreshed[0].retrievedAt, new Date(now).toISOString());

      // Explicit bypassCache skips cached entry within TTL and updates the cache.
      now += 5 * 60 * 1000;
      const forced = await provider2.search('stainless steel sink', { country: 'SA', language: 'en', limit: 5, bypassCache: true });
      assert.equal(calls, 4);
      assert.equal(forced[0].title, 'Sink Importer #4');
      const afterForced = await provider2.search('stainless steel sink', { country: 'SA', language: 'en', limit: 5 });
      assert.equal(calls, 4);
      assert.equal(afterForced[0].title, 'Sink Importer #4');
    });
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('SerpApiSearchProvider does not cache errors or partial warning responses', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'recon-serpapi-cache-err-'));
  const cacheFile = path.join(tempDir, 'search-cache.json');
  let calls = 0;

  try {
    await withMockSerpApi((_req, res) => {
      calls += 1;
      if (calls === 1) {
        res.writeHead(429, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Rate limit exceeded' }));
        return;
      }
      if (calls === 2) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          search_metadata: { status: 'Success' },
          organic_results: [
            { title: 'Bad Link', link: 'ftp://invalid.example', snippet: 'bad' },
            { title: 'Good Link', link: 'https://good.example/sinks', snippet: 'good' }
          ]
        }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        search_metadata: { status: 'Success' },
        organic_results: [
          { title: 'Clean Result', link: 'https://clean.example/sinks', snippet: 'clean' }
        ]
      }));
    }, async (endpoint) => {
      const provider = new SerpApiSearchProvider({
        apiKey: 'synthetic-only',
        endpoint,
        cacheTtlMs: 60 * 60 * 1000,
        cacheFile
      });

      await assert.rejects(() => provider.search('kitchen sink', { country: 'SA' }), { code: 'SERPAPI_RATE_LIMITED' });
      assert.equal(calls, 1);

      let warningSeen = null;
      const partial = await provider.search('kitchen sink', {
        country: 'SA',
        onWarning(err) { warningSeen = err; }
      });
      assert.equal(calls, 2);
      assert.equal(partial.length, 1);
      assert.equal(warningSeen?.code, 'SERPAPI_INVALID_RESULT');

      // Because call #2 had a warning, call #3 must still hit upstream and then cache cleanly.
      const clean = await provider.search('kitchen sink', { country: 'SA' });
      assert.equal(calls, 3);
      assert.equal(clean[0].title, 'Clean Result');

      const cached = await provider.search('kitchen sink', { country: 'SA' });
      assert.equal(calls, 3);
      assert.equal(cached[0].title, 'Clean Result');
    });
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});
