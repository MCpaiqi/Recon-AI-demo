import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';
import { once } from 'node:events';
import { PassThrough, Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { createLeadDiscoveryEngine } from '../../src/lead-discovery/index.js';
import { HttpPageFetcher } from '../../src/lead-discovery/acquisition/page-fetcher.js';
import { OpenAIJsonProvider } from '../../src/providers/openai-json-provider.js';
import { ApiTradeDataProvider } from '../../src/lead-discovery/acquisition/providers/api-trade-data-provider.js';
import { createRunBudget } from '../../src/lead-discovery/acquisition/run-budget.js';

const product = 'stainless steel kitchen sinks';
const input = { product, country: 'VN' };
const aiProvider = { async generateJson({ task }) {
  if (task === 'product_concept') return { category: 'sink' };
  if (task === 'product_vocabulary') return { en: [product], vi: [product] };
  return [];
} };
const website = 'https://alphasupplies.example/products';
const companyName = 'Alpha Supplies Ltd';
const description = 'We are a distributor of stainless steel kitchen sinks in Vietnam.';
const hit = { url: website, title: companyName, snippet: description };
const pageFetcher = { async fetch(url) {
  const organization = { '@type': 'Organization', name: companyName, url: website, address: { addressCountry: 'VN' } };
  return { url, status: 200, html: '<title>' + companyName + '</title><script type="application/ld+json">'
    + JSON.stringify(organization) + '</script><p>' + description + '</p>' };
} };

test('M1.3 B | initial and enrichment attempts share one budget across providers', async (t) => {
  const calls = [];
  const providers = [
    { name: 'one', async search(query, { stage }) {
      calls.push([this.name, query, stage]);
      return stage === 'broad' ? [hit] : [];
    } },
    { name: 'two', async search(query, { stage }) {
      calls.push([this.name, query, stage]);
      throw Object.assign(new Error('authorization: synthetic secret'), { code: 'SERPAPI_BUSINESS_ERROR', httpStatus: 200 });
    } }
  ];
  const engine = await createLeadDiscoveryEngine({ aiProvider, pageFetcher, searchProviders: providers,
    budgetLimits: { maxSearchCalls: 3 }, maxSearchQueries: 1, evidenceOrigin: 'fixture' });
  const run = await engine.discover(input);
  assert.equal(calls.length, 3);
  assert.deepEqual(calls.map(([provider, , stage]) => [provider, stage]), [['one', 'broad'], ['two', 'broad'], ['one', 'contact']]);
  assert.equal(run.budgetUsage.used.search, 3);
  assert.deepEqual(run.budgetUsage.reasons, ['search_budget_exhausted']);
  const plan = new Map(run.queryPlan.map((query) => [query.id, query]));
  const executed = run.queryExecutions.filter(({ status }) => status !== 'skipped');
  assert.deepEqual(executed.map(({ queryId, provider, status, resultCount }) =>
    [plan.get(queryId).phase, provider, status, resultCount]), [
    ['initial', 'one', 'succeeded', 1], ['initial', 'two', 'failed', null], ['enrichment', 'one', 'succeeded', 0]
  ]);
  assert.equal(executed[1].errorCode, 'SERPAPI_BUSINESS_ERROR');
  assert.equal(executed[1].httpStatus, 200);
  assert.ok(!JSON.stringify(run).includes('synthetic secret'));
  for (const { startedAt, completedAt, durationMs } of executed) {
    assert.ok(Date.parse(startedAt) <= Date.parse(completedAt));
    assert.ok(durationMs >= 0);
  }
  const skipped = run.queryExecutions.find(({ reason }) => reason === 'search_budget_exhausted');
  assert.equal(skipped.status, 'skipped');
  assert.equal(skipped.resultCount, null);
  assert.equal(skipped.startedAt, null);
  assert.equal(plan.get(skipped.queryId).phase, 'enrichment');
  assert.ok(plan.get(skipped.queryId).candidateRefs.length);
  assert.ok(run.queryExecutions.some(({ reason }) => reason === 'stage_limit'));
  assert.ok(run.leads.length);
  t.diagnostic(JSON.stringify({ calls, used: run.budgetUsage.used, reasons: run.budgetUsage.reasons }));
});

test('M1.3 B | exact usage is not a cutoff, and each discovery has its own limit', async () => {
  let calls = 0;
  const engine = await createLeadDiscoveryEngine({ aiProvider, maxSearchQueries: 1, evidenceOrigin: 'fixture',
    budgetLimits: { maxSearchCalls: 1 }, searchProviders: [{ name: 'empty', async search() { calls += 1; return []; } }] });
  for (const run of await Promise.all([engine.discover(input), engine.discover(input)])) {
    assert.equal(run.budgetUsage.used.search, 1);
    assert.deepEqual(run.budgetUsage.reasons, []);
    assert.equal(run.queryExecutions.filter(({ status }) => status === 'succeeded').length, 1);
    assert.equal(run.resultStatus, 'empty');
  }
  assert.equal(calls, 2);
});

test('M1.3 B | zero and unconfigured search capacities never pretend to start a call', async () => {
  for (const configured of [true, false]) {
    let calls = 0;
    const engine = await createLeadDiscoveryEngine({ aiProvider, maxSearchQueries: 1,
      budgetLimits: { maxSearchCalls: 0 }, searchProviders: configured ? [{ name: 'disabled', async search() { calls += 1; } }] : [] });
    const run = await engine.discover(input);
    assert.equal(calls, 0);
    assert.equal(run.budgetUsage.used.search, 0);
    assert.equal(run.resultStatus, 'unavailable');
    assert.ok(run.queryExecutions.some(({ status, reason }) => status === 'skipped'
      && reason === (configured ? 'search_budget_exhausted' : 'provider_not_configured')));
    assert.ok(run.queryExecutions.every(({ completedAt, resultCount }) => completedAt === null && resultCount === null));
  }
});

test('M1.3 C1 | page cutoff keeps summaries, shares documents across stages and leaves search available', async (t) => {
  const calls = [];
  const requests = [];
  const other = { ...hit, url: 'https://beta.example/profile', title: 'Beta Sink Distribution Ltd' };
  const engine = await createLeadDiscoveryEngine({ aiProvider, maxSearchQueries: 1, evidenceOrigin: 'fixture',
    budgetLimits: { maxPageRequests: 1 },
    pageFetcher: { async fetch(url) { requests.push(url); return pageFetcher.fetch(url); } },
    searchProviders: [{ name: 'fixed', async search(query, { stage }) {
      calls.push(query);
      return stage === 'broad' ? [hit, other] : [{ ...hit, url: website + '#contact' }];
    } }]
  });
  const run = await engine.discover(input);
  assert.deepEqual(requests, [website]);
  assert.equal(calls.length, 2);
  assert.equal(run.budgetUsage.used.search, 2);
  assert.equal(run.budgetUsage.used.page, 1);
  assert.deepEqual(run.budgetUsage.reasons, ['page_budget_exhausted']);
  assert.equal(run.resultStatus, 'partial');
  assert.ok(run.companies.some(({ companyName: name }) => name === companyName));
  assert.ok(run.evidenceRecords.some(({ sourceUrl, sourceType }) => sourceUrl === other.url && sourceType === 'search_snippet'));
  assert.ok(run.searchObservations.some(({ sourceUrl }) => sourceUrl === website + '#contact'));
  t.diagnostic(JSON.stringify({ requests, searchCalls: calls.length, budget: run.budgetUsage }));
});

function reply(status = 200, headers = {}, html = '<html>company</html>') {
  return Object.assign(Readable.from([html]), { statusCode: status, headers });
}

const dnsAnswer = [{ address: '192.0.2.23', family: 4 }];

test('M1.3 C2/C5 | one scheduler admits redirects by destination and keeps identity stable across completion orders', async (t) => {
  async function discover(reverse) {
    const URLs = ['https://alpha.example/a', 'https://alpha.example:8443/b', 'https://beta.example/a',
      'https://gamma.example/a', 'https://delta.example/a', 'https://epsilon.example/a'];
    const redirects = new Map([[URLs[0], URLs[2]], [URLs[4], URLs[0]]]);
    const calls = [];
    const active = new Map();
    let peak = 0;
    let hostPeak = 0;
    const pageFetcher = new HttpPageFetcher({ dnsLookup: async () => dnsAnswer, request: async (url) => {
      calls.push(url.href);
      active.set(url.hostname, (active.get(url.hostname) || 0) + 1);
      peak = Math.max(peak, [...active.values()].reduce((sum, count) => sum + count, 0));
      hostPeak = Math.max(hostPeak, active.get(url.hostname));
      await delay(reverse ? (URLs.length - URLs.indexOf(url.href)) * 4 : (1 + URLs.indexOf(url.href)) * 4);
      active.set(url.hostname, active.get(url.hostname) - 1);
      if (redirects.has(url.href)) return reply(302, { location: redirects.get(url.href) });
      const subject = url.hostname.split('.')[0] + ' Sink Supply Ltd';
      const organization = { '@type': 'Organization', '@id': url.href + '#company', name: subject,
        url: url.origin, address: { addressCountry: 'Vietnam' } };
      const html = '<title>' + subject + '</title><script type="application/ld+json">' + JSON.stringify(organization)
        + '</script><p>' + description + '</p><p>Sales: sales@' + url.hostname + '</p>';
      return reply(200, { 'content-type': 'text/html' }, html);
    } });
    const completedSearch = [{ name: 'fixed', async search(_query, { stage }) {
      return stage === 'broad' ? URLs.map((url) => ({ url, snippet: description, title: 'Sink Supply Ltd' })) : [];
    } }];
    const engine = await createLeadDiscoveryEngine({ aiProvider, pageFetcher, maxSearchQueries: 1, evidenceOrigin: 'fixture',
      searchProviders: completedSearch });
    const run = await engine.discover(input);
    assert.equal(peak, 3);
    assert.equal(hostPeak, 1);
    assert.deepEqual([...calls].sort(), [...URLs].sort());
    assert.equal(run.budgetUsage.used.page, 6);
    t.diagnostic(JSON.stringify({ reverse, peak, hostPeak, calls, used: run.budgetUsage.used }));
    return run.companies.map((company) => ({
      id: company.id, name: company.companyName,
      contacts: company.contacts.map(({ value, evidenceIds }) => [value, ...evidenceIds.map((id) =>
        run.evidenceRecords.find((record) => record.id === id).sourceUrl).sort()]),
      sources: company.sourceUrls.slice().sort()
    }));
  }
  const forward = await discover(false);
  assert.ok(forward.length >= 4 && forward.every(({ contacts }) => contacts.length));
  assert.deepEqual(await discover(true), forward);
});

test('M1.3 C3 | DNS deadline rejects a late answer before any connection starts', async () => {
  let finishDns;
  let contacts = 0;
  const fetcher = new HttpPageFetcher({ timeoutMs: 1000,
    dnsLookup: () => new Promise((resolve) => { finishDns = resolve; }),
    request: async () => { contacts += 1; return reply(); } });
  const pending = fetcher.fetch(website, { deadlineAt: Date.now() + 50 });
  const fallback = setTimeout(() => finishDns(dnsAnswer), 200);
  try {
    await assert.rejects(pending, { code: 'deadline_exceeded' });
    finishDns(dnsAnswer);
    await delay(5);
    assert.equal(contacts, 0);
  } finally { clearTimeout(fallback); }
});

test('M1.3 C3 | one deadline stops connection and slow body and retains HTTP status', async () => {
  for (const phase of ['connect', 200, 429]) {
    let aborted = false;
    let closed = false;
    const fetcher = new HttpPageFetcher({ timeoutMs: 1000, dnsLookup: async () => dnsAnswer,
      request: async (_url, { signal } = {}) => {
        signal?.addEventListener('abort', () => { aborted = true; }, { once: true });
        if (phase === 'connect') return delay(150).then(() => reply());
        const response = Object.assign(new PassThrough(), { statusCode: phase, headers: { 'content-type': 'text/html' } });
        const interval = setInterval(() => response.write('x'), 5);
        const fallback = setTimeout(() => response.end(), 200);
        response.once('close', () => { closed = true; clearInterval(interval); clearTimeout(fallback); });
        return response;
      } });
    await assert.rejects(fetcher.fetch(website, { deadlineAt: Date.now() + 45 }), (error) =>
      error.code === 'deadline_exceeded' && error.status === (phase === 'connect' ? undefined : phase));
    assert.equal(aborted, true);
    if (phase !== 'connect') {
      await delay(0);
      assert.equal(closed, true);
    }
  }
});

test('M1.3 C4 | a timed-out model request does not start an alternate protocol', async () => {
  const originalFetch = globalThis.fetch;
  const attempts = [];
  let aborted = false;
  globalThis.fetch = (url, options) => {
    attempts.push(new URL(url).pathname);
    return new Promise((resolve, reject) => {
      const fallback = setTimeout(() => resolve(new Response('{}')), 100);
      options.signal?.addEventListener('abort', () => {
        aborted = true; clearTimeout(fallback); reject(options.signal.reason);
      }, { once: true });
    });
  };
  try {
    const provider = new OpenAIJsonProvider({ apiKey: 'fixture', baseUrl: 'https://model.invalid' });
    const result = await provider.generateJson({ task: 'product_concept' }, { deadlineAt: Date.now() + 30 });
    assert.equal(result, null);
    assert.deepEqual(attempts, ['/v1/responses']);
    assert.equal(aborted, true);
  } finally { globalThis.fetch = originalFetch; }
});

test('M1.3 C4 | trade pagination keeps an acquired page and aborts the next without retry', async () => {
  let attempts = 0;
  let aborted = false;
  const provider = new ApiTradeDataProvider({ endpoint: 'https://trade.invalid', apiKey: 'fixture',
    pagination: { maxPages: 3 }, retry: 2,
    async transport({ signal }) {
      attempts += 1;
      if (attempts === 1) return { status: 200, body: { results: [{ importerName: 'Alpha Supplies Ltd' }], nextPage: 2 } };
      return new Promise((resolve, reject) => {
        const fallback = setTimeout(() => resolve({ status: 200, body: {} }), 100);
        signal?.addEventListener('abort', () => {
          aborted = true; clearTimeout(fallback); reject(signal.reason);
        }, { once: true });
      });
    }
  });
  const result = await provider.searchImporters({ country: 'VN' }, { deadlineAt: Date.now() + 35 });
  assert.equal(attempts, 2);
  assert.equal(aborted, true);
  assert.equal(result.results.length, 1);
  assert.equal(result.metadata.pageFailure.code, 'deadline_exceeded');
});

test('M1.3 C | a borrowed budget keeps its prior use and queued pages end on cancellation', async () => {
  const controller = new AbortController();
  const budget = createRunBudget({ signal: controller.signal, limits: { activeTimeoutMs: 1000, maxSearchCalls: 2, pageConcurrency: 1 } });
  assert.equal(budget.tryConsume('search'), null);
  const calls = [];
  let startSecond;
  const secondStarted = new Promise((resolve) => { startSecond = resolve; });
  const engine = await createLeadDiscoveryEngine({ aiProvider, maxSearchQueries: 1, evidenceOrigin: 'fixture',
    pageFetcher: { async fetch(url, { signal }) {
      calls.push(url);
      if (url === website) return pageFetcher.fetch(url);
      return new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        startSecond();
      });
    } },
    searchProviders: [{ name: 'fixed', async search() {
      return [hit, { ...hit, url: 'https://beta.example/contact' }, { ...hit, url: 'https://gamma.example/contact' }];
    } }]
  });
  const running = engine.discover(input, { budget });
  const run = await (async () => {
    try {
      assert.equal(await Promise.race([secondStarted.then(() => true), running.then(() => false)]), true);
      controller.abort();
      return await running;
    } finally { budget.dispose(); }
  })();
  assert.deepEqual(calls, [website, 'https://beta.example/contact']);
  assert.deepEqual(run.budgetUsage.used, { search: 2, page: 2 });
  assert.deepEqual(run.budgetUsage.reasons, ['cancelled']);
  assert.equal(run.resultStatus, 'partial');
  assert.ok(run.companies.some(({ companyName: value }) => value === companyName));
  assert.ok(run.budgetUsage.pageExecutions.some(({ status, reason }) => status === 'skipped' && reason === 'cancelled'));
});

test('M1.3 C3 | absolute deadline closes a real local HTTP socket during slow body', async () => {
  let closed;
  const socketClosed = new Promise((resolve) => { closed = resolve; });
  let writes = 0;
  const server = http.createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html' });
    response.write('first');
    const interval = setInterval(() => { writes += 1; response.write('still writing'); }, 10);
    response.once('close', () => { clearInterval(interval); closed(); });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const original = http.request;
  // The transport still uses the production request and abort handlers. Only the test socket is redirected.
  http.request = (url, options, callback) => {
    assert.equal(url.hostname, 'socket-fixture.example');
    return original(new URL('http://127.0.0.1:' + server.address().port + url.pathname), { ...options, lookup: undefined }, callback);
  };
  try {
    const fetcher = new HttpPageFetcher({ dnsLookup: async () => dnsAnswer, timeoutMs: 1000 });
    await assert.rejects(fetcher.fetch('http://socket-fixture.example/slow', { deadlineAt: Date.now() + 140 }),
      { code: 'deadline_exceeded', status: 200 });
    assert.equal(await Promise.race([socketClosed.then(() => true), delay(300, false)]), true);
    assert.ok(writes >= 2);
  } finally {
    http.request = original;
    server.closeAllConnections?.();
    server.close();
  }
});

test('M1.3 C4 | a stalled HS Provider stops before later HS, trade and search work', async () => {
  const calls = [];
  const engine = await createLeadDiscoveryEngine({ aiProvider, evidenceOrigin: 'fixture',
    budgetLimits: { activeTimeoutMs: 80 },
    countryHsProviders: [{ name: 'stalled', async mapHsCodes(_query, { signal }) {
      calls.push('hs');
      return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    } }, { name: 'next', async mapHsCodes() { calls.push('next-hs'); return []; } }],
    dataProviders: [{ name: 'trade', async searchImporters() { calls.push('trade'); return []; } }],
    searchProviders: [{ name: 'search', async search() { calls.push('search'); return []; } }]
  });
  const run = await engine.discover(input);
  assert.deepEqual(calls, ['hs']);
  assert.deepEqual(run.budgetUsage.reasons, ['deadline_exceeded']);
  assert.deepEqual(run.budgetUsage.used, { search: 0, page: 0 });
  assert.ok(run.queryExecutions.some(({ status, reason }) => status === 'skipped' && reason === 'deadline_exceeded'));
});

test('M1.3 C | page diagnostics describe the terminal HTTP status and consume only started attempts', async () => {
  const fetcher = new HttpPageFetcher({ dnsLookup: async () => dnsAnswer, request: async () => reply(429) });
  const engine = await createLeadDiscoveryEngine({ aiProvider, evidenceOrigin: 'fixture', maxSearchQueries: 1,
    budgetLimits: { maxSearchCalls: 1 }, pageFetcher: {
      managesPageRequests: true,
      async fetch(url, options) { return fetcher.fetch(url, options); }
    },
    searchProviders: [{ name: 'fixed', async search() { return [hit, { ...hit, url: 'http://127.0.0.1/private' }]; } }]
  });
  const run = await engine.discover(input);
  assert.equal(run.budgetUsage.used.page, 1);
  assert.deepEqual(run.budgetUsage.pageExecutions.map(({ status, reason, httpStatus }) => [status, reason, httpStatus]),
    [['failed', 'page_http_error', 429]]);
});
