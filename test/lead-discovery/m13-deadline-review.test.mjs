import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';
import https from 'node:https';
import { EventEmitter, once, getEventListeners } from 'node:events';
import { PassThrough, Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { createLeadDiscoveryEngine } from '../../src/lead-discovery/index.js';
import { HttpPageFetcher } from '../../src/lead-discovery/acquisition/page-fetcher.js';
import { createRunBudget } from '../../src/lead-discovery/acquisition/run-budget.js';
import { createPageScheduler } from '../../src/lead-discovery/acquisition/page-scheduler.js';

import { ApiTradeDataProvider } from '../../src/lead-discovery/acquisition/providers/api-trade-data-provider.js';

const answer = [{ address: '192.0.2.23', family: 4 }];
const product = 'stainless steel kitchen sinks';
const description = 'We are a distributor of stainless steel kitchen sinks in Vietnam.';
const aiProvider = { async generateJson({ task }) {
  if (task === 'product_concept') return { category: 'sink' };
  if (task === 'product_vocabulary') return { en: [product], vi: [product] };
  return [];
} };
function reply(statusCode = 200, headers = {}, html = '<html>public fixture</html>') {
  return Object.assign(Readable.from([html]), { statusCode, headers });
}
function context(limits = {}) {
  const budget = createRunBudget({ limits: { activeTimeoutMs: 1000, ...limits } });
  const pageScheduler = createPageScheduler(budget);
  return { budget, pageScheduler, pageHops: new Map(),
    dispose() { pageScheduler.dispose(); budget.dispose(); } };
}

test('normal DNS timeout: late answer starts no transport and removes budget listeners', async (t) => {
  let releaseDns;
  let requests = 0;
  const budget = createRunBudget({ limits: { activeTimeoutMs: 40 } });
  const fetcher = new HttpPageFetcher({ timeoutMs: 500,
    dnsLookup: () => new Promise((resolve) => { releaseDns = resolve; }),
    request: async () => { requests += 1; return reply(); } });
  try {
    await assert.rejects(fetcher.fetch('https://late-normal.example/page', { budget }), { code: 'deadline_exceeded' });
    releaseDns(answer);
    await delay(0);
    assert.equal(requests, 0);
    assert.equal(getEventListeners(budget.signal, 'abort').length, 0);
    assert.equal(budget.snapshot().used.page, 1);
    t.diagnostic(JSON.stringify({ requests, listeners: getEventListeners(budget.signal, 'abort').length }));
  } finally { budget.dispose(); }
});

test('static rejection consumes zero, DNS rejection consumes one, and each redirect target is rechecked', async (t) => {
  const ctx = context();
  const lookup = [];
  const requests = [];
  const fetcher = new HttpPageFetcher({ dnsLookup: async (hostname) => {
    lookup.push(hostname);
    return hostname === 'private-dns.example' ? [{ address: '10.0.0.5', family: 4 }] : answer;
  }, request: async (url) => { requests.push(url.href); return reply(302, { location: 'http://127.0.0.1/private' }); } });
  try {
    await assert.rejects(fetcher.fetch('http://127.0.0.1/private', ctx), /private network/);
    assert.equal(ctx.budget.snapshot().used.page, 0);
    await assert.rejects(fetcher.fetch('https://private-dns.example/page', ctx), /private network/);
    assert.equal(ctx.budget.snapshot().used.page, 1);
    await assert.rejects(fetcher.fetch('https://redirect-public.example/page', ctx), /private network/);
    assert.equal(ctx.budget.snapshot().used.page, 2);
    assert.deepEqual(requests, ['https://redirect-public.example/page']);
    assert.deepEqual(lookup, ['private-dns.example', 'redirect-public.example']);
    t.diagnostic(JSON.stringify({ lookup, requests, used: ctx.budget.snapshot().used }));
  } finally { ctx.dispose(); }
});

test('cross-host redirect cycles terminate with concurrency one and fetch each hop once', async (t) => {
  const ctx = context({ pageConcurrency: 1, perHostConcurrency: 1 });
  const requests = [];
  const a = 'https://cycle-a.example/a';
  const b = 'https://cycle-b.example/b';
  const fetcher = new HttpPageFetcher({ dnsLookup: async () => answer,
    request: async (url) => { requests.push(url.href); return reply(302, { location: url.href === a ? b : a }); } });
  try {
    const result = await Promise.allSettled([fetcher.fetch(a, ctx), fetcher.fetch(b, ctx)]);
    assert.ok(result.every(({ status, reason }) => status === 'rejected' && reason.code === 'PAGE_REDIRECT_LIMIT'));
    assert.deepEqual(requests, [a, b]);
    assert.equal(ctx.budget.snapshot().used.page, 2);
    assert.equal(ctx.pageScheduler.snapshot().pageConcurrencyPeak, 1);
    t.diagnostic(JSON.stringify({ requests, used: ctx.budget.snapshot().used }));
  } finally { ctx.dispose(); }
});

test('shared in-flight target and same-host ports obey 3/1 limits for full body lifetime', async (t) => {
  const ctx = context();
  const urls = [
    'https://alpha.example/a', 'https://alpha.example:8443/b', 'https://beta.example/a',
    'https://gamma.example/a', 'https://delta.example/a', 'https://gamma.example/a#contact'
  ];
  const redirects = new Map([[urls[0], urls[3]], [urls[4], urls[3]]]);
  const requests = [];
  const hosts = new Map();
  let active = 0;
  let peak = 0;
  let hostPeak = 0;
  const fetcher = new HttpPageFetcher({ dnsLookup: async () => answer,
    request: async (url) => {
      const host = url.hostname.toLowerCase().replace(/\.$/, '');
      active += 1;
      hosts.set(host, (hosts.get(host) || 0) + 1);
      peak = Math.max(peak, active);
      hostPeak = Math.max(hostPeak, hosts.get(host));
      requests.push(url.href);
      const response = Object.assign(new PassThrough(), {
        statusCode: redirects.has(url.href) ? 302 : 200,
        headers: redirects.has(url.href) ? { location: redirects.get(url.href) } : { 'content-type': 'text/html' }
      });
      const timer = setTimeout(() => response.end('<p>fixture</p>'), 15);
      // Destruction ends a redirect resource synchronously, before the scheduler admits the target.
      const nativeDestroy = response.destroy.bind(response);
      let released = false;
      function release() {
        if (released) return;
        released = true; clearTimeout(timer); active -= 1; hosts.set(host, hosts.get(host) - 1);
      }
      response.destroy = (...args) => { release(); return nativeDestroy(...args); };
      response.once('end', release);
      return response;
    }
  });
  try {
    const pages = await Promise.all(urls.map((url) => fetcher.fetch(url, ctx)));
    assert.equal(peak, 3);
    assert.equal(hostPeak, 1);
    assert.deepEqual(requests.slice().sort(), urls.slice(0, 5).sort());
    assert.equal(ctx.budget.snapshot().used.page, 5);
    assert.equal(pages[0], pages[3]);
    assert.equal(pages[3], pages[4]);
    assert.equal(pages[3], pages[5]);
    assert.equal(active, 0);
    assert.equal(getEventListeners(ctx.budget.signal, 'abort').length, 1, 'only the shared scheduler remains');
    t.diagnostic(JSON.stringify({ requests, peak, hostPeak, used: ctx.budget.snapshot().used }));
  } finally { ctx.dispose(); }
});

test('engine cancellation preserves acquired page evidence and summaries while dropping queued acquisitions', async (t) => {
  const controller = new AbortController();
  const urls = ['https://kept.example/products', 'https://cancelled.example/products', 'https://queued.example/products'];
  const requests = [];
  let secondStarted;
  const started = new Promise((resolve) => { secondStarted = resolve; });
  const pageSignals = [];
  const fetcher = new HttpPageFetcher({ dnsLookup: async () => answer,
    request: async (url, { signal }) => {
      requests.push(url.href);
      pageSignals.push(signal);
      if (url.href === urls[0]) {
        const organization = { '@type': 'Organization', name: 'Kept Sink Supply Ltd', url: urls[0], address: { addressCountry: 'VN' } };
        return reply(200, { 'content-type': 'text/html' }, '<title>Kept Sink Supply Ltd</title><script type="application/ld+json">'
          + JSON.stringify(organization) + '</script><p>' + description + '</p><p>sales@kept.example</p>');
      }
      const response = Object.assign(new PassThrough(), { statusCode: 200, headers: { 'content-type': 'text/html' } });
      secondStarted();
      return response;
    }
  });
  let saved;
  const engine = await createLeadDiscoveryEngine({ aiProvider, evidenceOrigin: 'fixture', maxSearchQueries: 1,
    pageFetcher: fetcher, budgetLimits: { pageConcurrency: 1, maxSearchCalls: 2, activeTimeoutMs: 1000 },
    repository: { async saveRun(run) { saved = structuredClone(run); return run; } },
    searchProviders: [{ name: 'fixture', async search(_query, { stage }) {
      return stage === 'broad' ? urls.map((url, index) => ({ url,
        title: ['Kept Sink Supply Ltd', 'Cancelled Sink Supply Ltd', 'Queued Sink Supply Ltd'][index], snippet: description })) : [];
    } }]
  });
  const running = engine.discover({ product, country: 'VN' }, { signal: controller.signal });
  assert.equal(await Promise.race([started.then(() => true), running.then(() => false)]), true);
  controller.abort();
  const run = await running;
  await delay(0);
  assert.deepEqual(requests, urls.slice(0, 2));
  assert.equal(run.budgetUsage.used.page, 2);
  assert.ok(run.budgetUsage.reasons.includes('cancelled'));
  assert.equal(run.resultStatus, 'partial');
  assert.ok(run.evidenceRecords.some(({ sourceUrl, sourceType }) => sourceUrl === urls[0] && sourceType !== 'search_snippet'));
  assert.ok(run.evidenceRecords.some(({ sourceUrl, sourceType }) => sourceUrl === urls[2] && sourceType === 'search_snippet'));
  assert.ok(run.leads.length);
  assert.deepEqual(saved.budgetUsage, run.budgetUsage);
  assert.ok(pageSignals.every((signal) => getEventListeners(signal, 'abort').length === 0));
  t.diagnostic(JSON.stringify({ requests, used: run.budgetUsage.used, reasons: run.budgetUsage.reasons,
    pageExecutions: run.budgetUsage.pageExecutions.map(({ status, reason }) => [status, reason]), leads: run.leads.length }));
});

test('native HTTP pre-header stall and continuing 429 body stop at the shorter fetch timeout and close sockets', async (t) => {
  const closed = new Map();
  const received = new Map();
  const server = http.createServer((request, response) => {
    let markClosed;
    closed.set(request.url, new Promise((resolve) => { markClosed = resolve; }));
    received.set(request.url, true);
    let timer;
    if (request.url === '/body429') {
      response.writeHead(429, { 'Content-Type': 'text/html' });
      response.write('first');
      timer = setInterval(() => response.write('still streaming'), 5);
    }
    response.once('close', () => { clearInterval(timer); markClosed(); });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const originalRequest = http.request;
  const transportSignals = [];
  http.request = (url, options, callback) => {
    assert.equal(url.hostname, 'local-native.example');
    return originalRequest(new URL('http://127.0.0.1:' + server.address().port + url.pathname),
      { ...options, lookup: undefined }, callback);
  };
  try {
    for (const path of ['/headers', '/body429']) {
      const fetcher = new HttpPageFetcher({ dnsLookup: async () => answer, timeoutMs: 75 });
      const nativeTransport = fetcher.request;
      fetcher.request = (url, options) => { transportSignals.push(options.signal); return nativeTransport(url, options); };
      const start = Date.now();
      await assert.rejects(fetcher.fetch('http://local-native.example' + path, { deadlineAt: Date.now() + 800 }),
        (error) => error.code === 'ETIMEDOUT' && error.status === (path === '/headers' ? undefined : 429));
      assert.equal(received.get(path), true);
      assert.equal(await Promise.race([closed.get(path).then(() => true), delay(200, false)]), true);
      t.diagnostic(JSON.stringify({ path, elapsedMs: Date.now() - start, closed: true }));
    }
    await delay(0);
    assert.ok(transportSignals.every((signal) => getEventListeners(signal, 'abort').length === 0));
  } finally {
    http.request = originalRequest;
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('deadline boundary: a late DNS result must recheck the supported clock before starting transport', async (t) => {
  let releaseDns;
  let now = Date.now();
  const requests = [];
  const fetcher = new HttpPageFetcher({
    timeoutMs: 1000,
    dnsLookup: () => new Promise((resolve) => { releaseDns = resolve; }),
    request: async (url) => { requests.push({ url: url.href, at: now }); return reply(); }
  });
  const deadlineAt = now + 1000;
  const pending = fetcher.fetch('https://late-dns.example/page', { deadlineAt, clock: () => now });
  assert.equal(typeof releaseDns, 'function');
  // Clock injection is a supported context option. Move beyond the absolute
  // deadline before releasing DNS, without depending on OS timer scheduling.
  now = deadlineAt + 1;
  releaseDns(answer);
  const outcome = await pending.then((page) => ({ status: 'fulfilled', httpStatus: page.status }),
    (error) => ({ status: 'rejected', code: error.code }));
  t.diagnostic(JSON.stringify({ deadlineAt, requests, outcome }));
  assert.deepEqual(requests, [], 'DNS returned after the absolute deadline, so no new transport may start');
  assert.deepEqual(outcome, { status: 'rejected', code: 'deadline_exceeded' });
});

test('direct optional-budget API: rejecting a malformed URL must remove its scheduler listener', async (t) => {
  const budget = createRunBudget({ limits: { activeTimeoutMs: 1000 } });
  const fetcher = new HttpPageFetcher({ dnsLookup: async () => answer, request: async () => reply() });
  const before = getEventListeners(budget.signal, 'abort').length;
  try {
    for (let index = 0; index < 5; index += 1) await assert.rejects(fetcher.fetch('not a URL', { budget }), { code: 'ERR_INVALID_URL' });
    const after = getEventListeners(budget.signal, 'abort').length;
    t.diagnostic(JSON.stringify({ before, after, used: budget.snapshot().used }));
    assert.equal(after, before, 'URL parsing errors must not retain one scheduler per failed call');
  } finally { budget.dispose(); }
});

test('late DNS does not create a native HTTP request or allocate a socket', async (t) => {
  const server = http.createServer((_request, response) => response.end('local fixture'));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const originalRequest = http.request;
  const requests = [];
  let releaseDns;
  let socketAssigned = 0;
  http.request = (url, options, callback) => {
    assert.equal(url.hostname, 'late-native.example');
    requests.push({ at: Date.now(), url: url.href });
    const request = originalRequest(new URL('http://127.0.0.1:' + server.address().port + url.pathname),
      { ...options, lookup: undefined }, callback);
    request.once('socket', () => { socketAssigned += 1; });
    return request;
  };
  try {
    const fetcher = new HttpPageFetcher({ timeoutMs: 1000,
      dnsLookup: () => new Promise((resolve) => { releaseDns = resolve; }) });
    const deadlineAt = Date.now() + 500;
    const pending = fetcher.fetch('http://late-native.example/page', { deadlineAt });
    assert.equal(typeof releaseDns, 'function');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(0, deadlineAt - Date.now() + 35));
    releaseDns(answer);
    const outcome = await pending.then((page) => ({ status: 'fulfilled', httpStatus: page.status }),
      (error) => ({ status: 'rejected', code: error.code }));
    t.diagnostic(JSON.stringify({ deadlineAt, requests, socketAssigned, outcome }));
    assert.deepEqual(requests, [], 'production request transport must not start after late DNS');
    assert.equal(socketAssigned, 0);
    assert.deepEqual(outcome, { status: 'rejected', code: 'deadline_exceeded' });
  } finally {
    http.request = originalRequest;
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('trade default secureJsonTransport must recheck its absolute deadline after DNS', async (t) => {
  const originalRequest = https.request;
  let log;
  let clockNow;
  https.request = (url, options, onResponse) => {
    assert.equal(url.hostname, 'late-trade.example');
    options.lookup(url.hostname, { all: true }, (error, addresses) => {
      assert.equal(error, null);
      assert.deepEqual(addresses, [{ address: '192.0.2.23', family: 4 }]);
    });
    log.push({ at: clockNow, url: url.href });
    const request = new EventEmitter();
    request.setTimeout = () => request;
    request.destroy = (error) => {
      if (error) request.emit('error', error);
      request.emit('close');
      return request;
    };
    request.end = () => {
      queueMicrotask(() => {
        const response = Object.assign(Readable.from(['{"results":[]}']), {
          statusCode: 200, headers: { 'content-type': 'application/json' }
        });
        response.once('close', () => request.emit('close'));
        onResponse(response);
      });
      return request;
    };
    return request;
  };
  async function run(late, timeoutMs = 5000) {
    log = [];
    clockNow = Date.now();
    const deadlineAt = clockNow + 1000;
    let releaseDns;
    const provider = new ApiTradeDataProvider({ endpoint: 'https://late-trade.example/importers', apiKey: 'fixture',
      retry: 0, timeoutMs,
      dnsLookup: () => new Promise((resolve) => { releaseDns = resolve; }) });
    const pending = provider.searchImporters({ country: 'VN' }, { deadlineAt, clock: () => clockNow });
    assert.equal(typeof releaseDns, 'function');
    if (late) clockNow += Math.min(1000, timeoutMs) + 1;
    releaseDns([{ address: '192.0.2.23', family: 4 }]);
    const outcome = await pending.then((result) => ({ status: 'fulfilled', providerStatus: result.status }),
      (error) => ({ status: 'rejected', code: error.code }));
    return { late, deadlineAt, requests: [...log], outcome };
  }
  try {
    const control = await run(false);
    assert.equal(control.requests.length, 1);
    assert.deepEqual(control.outcome, { status: 'fulfilled', providerStatus: 'success' });
    const late = await run(true);
    t.diagnostic(JSON.stringify({ control, late }));
    assert.deepEqual(late.requests, [], 'the production secure transport must not enter https.request after late DNS');
    assert.deepEqual(late.outcome, { status: 'rejected', code: 'deadline_exceeded' });
    const shortProvider = await run(true, 300);
    assert.deepEqual(shortProvider.requests, []);
    assert.deepEqual(shortProvider.outcome, { status: 'rejected', code: 'TRADE_DATA_TIMEOUT' });
  } finally { https.request = originalRequest; }
});

test('page DNS cannot start transport after the shorter provider deadline', async () => {
  let now = Date.now();
  let resolveDns;
  let requests = 0;
  const fetcher = new HttpPageFetcher({ timeoutMs: 200,
    dnsLookup: () => new Promise((resolve) => { resolveDns = resolve; }),
    request: async () => { requests += 1; return reply(); } });
  const pending = fetcher.fetch('https://short-window.example/products', { deadlineAt: now + 1000, clock: () => now });
  now += 201;
  resolveDns(answer);
  await assert.rejects(pending, { code: 'ETIMEDOUT' });
  assert.equal(requests, 0);
});
