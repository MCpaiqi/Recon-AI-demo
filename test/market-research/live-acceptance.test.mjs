import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { withMarketDirectory } from './fixtures.mjs';
import { runMarketAcceptance, readJson, writeJson, startMarketServer } from '../../scripts/market-live-acceptance.mjs';
import { getMarketStopReason, scenarios, zeroUsage } from '../../scripts/lib/market-live-contract.mjs';
import { createCountryRegistry } from '../../src/lead-discovery/country-registry.js';
import { JsonMarketReportRepository } from '../../src/market-research/json-report-repository.js';
import { marketBudgetFromEnv, researchMarket } from '../../src/market-research/service.js';
import { OpenAIJsonProvider } from '../../src/providers/openai-json-provider.js';

const receiptFile = 'acceptance-receipt.json';
const fakeEnv = {
  SERPAPI_API_KEY: 'test-search-secret', OPENAI_API_KEY: 'test-model-secret',
  OPENAI_BASE_URL: 'https://provider.invalid/v1/test-url-secret',
  MARKET_RESEARCH_MAX_SEARCH_CALLS: '1', MARKET_RESEARCH_MAX_PAGE_REQUESTS: '0',
  MARKET_RESEARCH_MAX_MODEL_REQUESTS: '0'
};

const localTest = (name, work) => test(name, (t) => withMarketDirectory((root) => work(root, t)));

async function startLoopback(handle, port = 0) {
  const server = createServer(async (request, response) => {
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const input = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined;
      const { status, body } = await handle(request.url, input);
      response.writeHead(status, { 'Content-Type': 'application/json', Connection: 'close' });
      response.end(JSON.stringify(body));
    } catch {
      response.writeHead(500, { Connection: 'close' }).end();
    }
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve));
  return {
    baseUrl: 'http://127.0.0.1:' + server.address().port, port: server.address().port,
    stop: () => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  };
}

async function setup(root, overrides = {}) {
  const repoRoot = path.join(root, 'repo');
  const outputDir = path.join(root, 'run');
  await fs.mkdir(repoRoot);
  const identity = { repoRoot, protectedPaths: [repoRoot], codeSha: 'a'.repeat(40), codeFingerprint: 'b'.repeat(64), dirty: false };
  const registry = await createCountryRegistry();
  const journal = [];
  let running = false;
  const deps = {
    identity, env: { ...fakeEnv }, writeJson, onProgress() {},
    async startServer({ env, phase, port }) {
      assert.equal(running, false);
      running = true;
      journal.push(['start', phase]);
      const reportRepository = new JsonMarketReportRepository({ directory: env.MARKET_RESEARCH_DATA_DIR, evidenceOrigin: 'live' });
      assert.equal(env.MARKET_RESEARCH_DATA_DIR, path.join(outputDir, 'reports'));
      for (const name of ['LEAD_DISCOVERY_DATA_DIR', 'LEAD_DISCOVERY_COMPANY_INDEX_FILE', 'COMPANY_RESEARCH_DATA_DIR',
        'COMPANY_RESEARCH_BATCH_DATA_DIR', 'RECON_USERS_FILE']) {
        assert.equal(path.dirname(env[name]), outputDir);
      }
      if (phase !== 'collection') {
        for (const name of ['MARKET_RESEARCH_MAX_SEARCH_CALLS', 'MARKET_RESEARCH_MAX_PAGE_REQUESTS', 'MARKET_RESEARCH_MAX_MODEL_REQUESTS']) {
          assert.equal(env[name], '0');
        }
      }
      const child = {
        baseUrl: 'http://127.0.0.1:3001', port: 3001,
        async request(route, input) {
          if (!input) {
            journal.push(['get', phase, route]);
            return { status: 200, body: { ok: true, report: await reportRepository.getReport(route.split('/').at(-1)) } };
          }
          const reserved = (await readJson(path.join(outputDir, receiptFile))).scenarios.filter((row) => row.state === 'reserved');
          if (phase === 'collection') {
            assert.equal(reserved.length, 1);
            assert.deepEqual(reserved[0].input, input);
            assert.ok(reserved[0].reservedAt);
          }
          journal.push(['post', phase, input]);
          const proceed = async (fields = input) => ({ status: 200, body: { ok: true,
            ...await researchMarket(fields, {
              countryRegistry: registry, evidenceOrigin: 'live', reportRepository, budgetLimits: marketBudgetFromEnv(env),
              ...overrides.researchDeps,
              searchProviders: overrides.researchDeps?.searchProviders ?? [{ name: 'serpapi', async search() { return []; } }]
            })
          } });
          return overrides.request ? overrides.request({ phase, input, proceed, journal, outputDir }) : proceed();
        },
        async stop() {
          journal.push(['stop', phase]);
          if (overrides.failStop && phase === 'collection') throw Error('private child error');
          if (overrides.onStop) await overrides.onStop({ phase, outputDir });
          running = false;
        }
      };
      if (!overrides.loopback) return child;
      const listener = await startLoopback(child.request, port ?? 0);
      return {
        ...listener,
        async request(route, input) {
          const response = await fetch(listener.baseUrl + route, input ? {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input)
          } : undefined);
          return { status: response.status, body: await response.json() };
        },
        async stop() {
          await listener.stop();
          await child.stop();
        }
      };
    }
  };
  const prepare = (options = {}) => runMarketAcceptance({ mode: 'prepare', outputDir, ...options }, deps);
  const run = (runId, options = {}) => runMarketAcceptance({ mode: 'live', outputDir, runId, ...options }, deps);
  return { prepare, run, deps, journal, root, outputDir };
}

localTest('default prepare is local, persists once and does not leak configuration', async (root) => {
  const f = await setup(root);
  f.deps.env.RECON_PLAYWRIGHT_MODULE = 'test-browser-secret';
  const first = await runMarketAcceptance({ outputDir: f.outputDir }, f.deps);
  assert.equal(first.status, 'prepared');
  assert.equal(first.plan.limits.maxSearchCalls, 1);
  assert.equal(first.plan.limits.maxPageRequests, 0);
  assert.deepEqual(first.plan.scenarios, scenarios);
  assert.equal(first.plan.config.modelHost, 'provider.invalid');
  assert.equal(first.engineeringVerification.status, 'not_run');
  assert.equal(first.remoteModelVerification.status, 'not_run');
  assert.equal(first.sourceAudit.status, 'not_run');
  assert.equal(first.demoQualification, 'pending');
  assert.equal(first.humanConfirmation, 'pending');
  assert.deepEqual(await f.prepare(), first);
  assert.deepEqual(f.journal, []);
  for (const name of ['acceptance-plan.json', receiptFile]) {
    assert.doesNotMatch(await fs.readFile(path.join(f.outputDir, name), 'utf8'), /test-.*-secret|api_key|opaque=/i);
  }
});

localTest('CLI preflight reports the five acceptance dimensions independently', async (root) => {
  const config = path.join(root, 'empty.env');
  await fs.writeFile(config, '');
  const { stdout } = await promisify(execFile)(process.execPath, [
    fileURLToPath(new URL('../../scripts/market-live-acceptance.mjs', import.meta.url)),
    '--prepare', '--output', path.join(root, 'run')
  ], { env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, DOTENV_CONFIG_PATH: config, ...fakeEnv } })
    .catch((error) => {
      if (error.code === 2 && error.stdout) return error;
      throw error;
    });
  const summary = JSON.parse(stdout);
  assert.equal(summary.engineeringVerification.status, 'not_run');
  assert.equal(summary.remoteModelVerification.status, 'not_run');
  assert.equal(summary.sourceAudit.status, 'not_run');
  assert.equal(summary.demoQualification, 'pending');
  assert.equal(summary.humanConfirmation, 'pending');
});

localTest('preflight blocks missing configuration, illegal budgets and fixture/loader injection', async (root, t) => {
  const fixtures = [
    [{ SERPAPI_API_KEY: '' }, 'blocked_config'],
    [{ OPENAI_API_KEY: '' }, 'blocked_config'],
    [{ OPENAI_BASE_URL: 'https://test-user:secret@provider.invalid/v1' }, 'blocked_config'],
    [{ MARKET_RESEARCH_MAX_PAGE_REQUESTS: '' }, 'blocked_config'],
    [{ MARKET_RESEARCH_PAGE_CONCURRENCY: '0' }, 'blocked_config'],
    [{ RECON_EVIDENCE_FIXTURE: '1' }, 'blocked_config'],
    [{ RECON_MARKET_TEST_UPSTREAM: 'http://127.0.0.1:4389' }, 'blocked_config'],
    [{ M0_SEARCH_FIXTURE: 'test-fixture-secret' }, 'blocked_config'],
    [{ NODE_OPTIONS: '--require="private-secret.mjs"' }, 'blocked_config']
  ];
  for (const [env, status] of fixtures) {
    await t.test(JSON.stringify(Object.keys(env)), () => withMarketDirectory(async (root) => {
      const f = await setup(root);
      Object.assign(f.deps.env, env);
      const receipt = await f.prepare();
      assert.equal(receipt.status, status);
      assert.equal((await f.run(receipt.acceptanceRunId)).status, status);
      assert.doesNotMatch(JSON.stringify(receipt), /private-secret|test-user/);
      assert.deepEqual(f.journal, []);
    }));
  }
});

localTest('output rejects repository, production data, junctions into repository and unrelated files', async (root) => {
  const f = await setup(root);
  const repo = f.deps.identity.repoRoot;
  const alias = path.join(f.root, 'alias');
  await fs.symlink(repo, alias, 'junction');
  f.deps.env.MARKET_RESEARCH_DATA_DIR = path.join(f.root, 'production');
  for (const dir of [path.join(repo, 'run'), path.join(alias, 'run'), path.join(f.root, 'production', 'run')]) {
    await assert.rejects(f.prepare({ outputDir: dir }), /OUTPUT_OVERLAP/);
  }
  await fs.mkdir(f.outputDir);
  await fs.writeFile(path.join(f.outputDir, 'other.txt'), 'keep');
  await assert.rejects(f.prepare(), /OUTPUT_NOT_EMPTY/);
  assert.equal(await fs.readFile(path.join(f.outputDir, 'other.txt'), 'utf8'), 'keep');
});

localTest('plan binds path, ID, code, configured endpoint and limits before collection', async (root) => {
  const f = await setup(root);
  const { acceptanceRunId } = await f.prepare();
  await assert.rejects(f.run(randomUUID()), /PLAN_ID_MISMATCH/);
  const copy = path.join(f.root, 'copy');
  await fs.cp(f.outputDir, copy, { recursive: true });
  await assert.rejects(f.run(acceptanceRunId, { outputDir: copy }), /PLAN_PATH_MISMATCH/);
  for (const [object, key, change] of [
    [f.deps.identity, 'codeFingerprint', 'c'.repeat(64)],
    [f.deps.env, 'OPENAI_BASE_URL', 'https://provider.invalid/v2/test-url-secret'],
    [f.deps.env, 'MARKET_RESEARCH_MAX_SEARCH_CALLS', '2']
  ]) {
    const original = object[key];
    object[key] = change;
    await assert.rejects(f.run(acceptanceRunId), /PLAN_CHANGED/);
    object[key] = original;
  }
  assert.deepEqual(f.journal, []);
});

localTest('three awaited requests preserve order, unavailable refresh and historical nonzero usage', async (root) => {
  const f = await setup(root);
  const { acceptanceRunId } = await f.prepare();
  const result = await f.run(acceptanceRunId);
  assert.equal(result.status, 'verified');
  assert.deepEqual(f.journal.filter((e) => e[0] === 'post' && e[1] === 'collection').map((e) => e[2]), scenarios.map(({ input }) => input));
  assert.deepEqual(f.journal.filter((e) => ['start', 'stop'].includes(e[0])), [
    ['start', 'collection'], ['stop', 'collection'], ['start', 'readback'], ['stop', 'readback'],
    ['start', 'restart'], ['stop', 'restart']
  ]);
  const [vn, sa, refresh] = result.scenarios;
  assert.equal(refresh.report.previousReportId, vn.report.id);
  assert.deepEqual([vn.report.version, sa.report.version, refresh.report.version], [1, 1, 2]);
  assert.equal(refresh.report.resultStatus, 'unavailable');
  assert.equal(vn.report.budgetUsage.search, 1);
  assert.equal(Object.keys(result.collectionFiles).length, 3);
  assert.deepEqual(result.readback.cache.map(({ reportId, requestUsage }) => [reportId, requestUsage]),
    [[refresh.report.id, zeroUsage], [sa.report.id, zeroUsage]]);
  assert.equal(result.humanConfirmation, 'pending');
  await assert.rejects(f.run(acceptanceRunId), /LIVE_ALREADY_STARTED/);
  assert.equal((await f.prepare()).acceptanceRunId, acceptanceRunId);
  const reviewed = { ...result, sourceAudit: { ...result.sourceAudit, status: 'reviewed_with_gaps' }, demoQualification: 'not_qualified' };
  await writeJson(path.join(f.outputDir, receiptFile), reviewed);
  const readback = await f.run(acceptanceRunId, { mode: 'verify-only' });
  assert.equal(readback.status, 'verified');
  assert.equal(readback.engineeringVerification.status, 'verified');
  assert.equal(readback.remoteModelVerification.status, 'not_run');
  assert.deepEqual(readback.sourceAudit, reviewed.sourceAudit);
  assert.equal(readback.demoQualification, 'not_qualified');
  assert.equal(readback.humanConfirmation, 'pending');
  assert.equal(f.journal.filter((e) => e[0] === 'post' && e[1] === 'collection').length, 3);
});

localTest('failed atomic reservation results in zero collection requests', async (root) => {
  const f = await setup(root);
  const { acceptanceRunId } = await f.prepare();
  f.deps.writeJson = async (file, value) => {
    if (value.scenarios?.some((row) => row.state === 'reserved')) throw Error('private disk error');
    await writeJson(file, value);
  };
  await assert.rejects(f.run(acceptanceRunId), /RECEIPT_WRITE_FAILED/);
  assert.equal(f.journal.filter((e) => e[0] === 'post').length, 0);
  assert.equal(f.journal.at(-1)[0], 'stop');
  await assert.rejects(f.run(acceptanceRunId), /LIVE_ALREADY_STARTED/);
  const readback = await f.run(acceptanceRunId, { mode: 'verify-only' });
  assert.equal(readback.stopReason, 'NO_CONFIRMED_REPORTS');
  assert.equal(readback.status, 'stopped');
  assert.equal(f.journal.filter((e) => e[0] === 'start').length, 1);
});

localTest('request loss reconciles the exact published snapshot without a replacement POST', async (root) => {
  const f = await setup(root, { async request({ phase, proceed }) {
    if (phase === 'collection') {
      await proceed();
      throw Error('private connection error');
    }
    return proceed();
  } });
  const { acceptanceRunId } = await f.prepare();
  const result = await f.run(acceptanceRunId);
  assert.equal(result.status, 'stopped');
  assert.equal(result.scenarios[0].state, 'unconfirmed');
  assert.equal(result.scenarios[0].requestUsage, null);
  assert.equal(result.usage.actualUsage, null);
  assert.equal(result.scenarios[0].confirmation, 'disk');
  assert.ok(result.scenarios[0].report.id);
  assert.deepEqual(result.scenarios.slice(1).map(({ state }) => state), ['not_run', 'not_run']);
  assert.equal(f.journal.filter((e) => e[0] === 'post' && e[1] === 'collection').length, 1);
  assert.equal(result.readback.status, 'verified');
});

localTest('second request authentication failure stops before refresh', async (root) => {
  const f = await setup(root, { request({ phase, input, proceed }) {
    if (phase === 'collection' && input.country === 'SA') {
      return { status: 401, body: { ok: false, error: 'request contained a private value' } };
    }
    return proceed();
  } });
  const { acceptanceRunId } = await f.prepare();
  const result = await f.run(acceptanceRunId);
  assert.equal(result.stopReason, 'MARKET_HTTP_401');
  assert.equal(result.scenarios[1].requestUsage, null);
  assert.equal(result.scenarios[2].state, 'not_run');
  assert.doesNotMatch(JSON.stringify(result), /private value/);
});

const gone = (protocol) => ({ protocol, status: 'failed', reason: 'model_http_error', httpStatus: 410 });
const relevantSearch = [{ name: 'serpapi', async search(_query, { country }) {
  return country === 'SA' ? [{ url: 'https://catalog.example/sinks', title: 'Fixture catalog',
    snippet: 'Saudi Arabia retailers carry stainless steel kitchen sinks in specialist showrooms.' }] : [];
} }];
const attemptOutcome = ({ protocol, status, reason, httpStatus }) => ({ protocol, status, reason, httpStatus });

localTest('dual HTTP 410 stops before refresh and verifies both saved reports over loopback', async (root) => {
  const modelRequests = [];
  const upstream = await startLoopback((route) => {
    modelRequests.push(route);
    return { status: 410, body: {} };
  });
  let result;
  const browserReports = [];
  try {
    const f = await setup(root, { loopback: true, researchDeps: {
      searchProviders: relevantSearch, aiProvider: new OpenAIJsonProvider({ apiKey: 'fixture', baseUrl: upstream.baseUrl })
    } });
    Object.assign(f.deps.env, { OPENAI_BASE_URL: upstream.baseUrl, MARKET_RESEARCH_MAX_MODEL_REQUESTS: '2' });
    f.deps.runBrowser = async ({ baseUrl, reports }) => {
      const stored = await readJson(path.join(f.outputDir, receiptFile));
      assert.equal(stored.remoteModelVerification.reason, 'MODEL_ENDPOINT_GONE');
      for (const report of reports) {
        const response = await fetch(baseUrl + '/api/market-research/' + report.id);
        assert.equal(response.status, 200);
        assert.deepEqual((await response.json()).report, report);
        browserReports.push(report.id);
      }
      return { status: 'verified' };
    };
    const { acceptanceRunId } = await f.prepare();
    result = await f.run(acceptanceRunId, { browser: true });
    assert.deepEqual(modelRequests, ['/v1/responses', '/v1/chat/completions']);
    assert.equal(result.status, 'stopped');
    assert.equal(result.invariantFailed, false);
    assert.equal(result.stopReason, 'MODEL_ENDPOINT_GONE');
    assert.equal(result.usage.reservedPosts, 2);
    const [vn, sa, refresh] = result.scenarios;
    assert.deepEqual([vn.state, sa.state, refresh.state], ['confirmed', 'confirmed', 'not_run']);
    assert.equal(refresh.reservedAt, null);
    assert.equal(refresh.report, null);
    assert.deepEqual(f.journal.filter(([action, phase]) => action === 'post' && phase === 'collection').map((e) => e[2]),
      scenarios.slice(0, 2).map(({ input }) => input));
    assert.deepEqual(f.journal.filter(([action]) => ['start', 'stop'].includes(action)), [
      ['start', 'collection'], ['stop', 'collection'], ['start', 'readback'], ['stop', 'readback'],
      ['start', 'restart'], ['stop', 'restart']
    ]);
    assert.equal(sa.report.resultStatus, 'partial');
    assert.equal(sa.report.modelMode, 'local_fallback');
    const filename = path.join(f.outputDir, 'reports', 'live', sa.report.inputHash, sa.report.id + '.json');
    assert.deepEqual((await readJson(filename)).modelExecutions.map(attemptOutcome), [gone('responses'), gone('chat_completions')]);
    const ids = [vn.report.id, sa.report.id];
    assert.deepEqual(result.readback.get, ['readback', 'restart'].flatMap((phase) =>
      ids.map((reportId) => ({ phase, reportId, status: 'verified' }))));
    assert.deepEqual(result.readback.cache.map(({ reportId, requestUsage, status }) => [reportId, requestUsage, status]),
      ids.map((id) => [id, zeroUsage, 'verified']));
    assert.deepEqual(browserReports, ids);
    assert.equal(result.engineeringVerification.status, 'verified');
    assert.equal(result.engineeringVerification.scope, 'offline');
    assert.deepEqual(result.remoteModelVerification, {
      status: 'not_verified', transport: 'loopback', outcome: 'failed', reason: 'MODEL_ENDPOINT_GONE'
    });
    assert.equal(result.sourceAudit.status, 'pending');
    assert.equal(result.demoQualification, 'pending');
    assert.equal(result.humanConfirmation, 'pending');
    assert.equal(Object.keys(result.collectionFiles).length, 2);
    assert.deepEqual(result.readback.addedFiles, {});
    assert.deepEqual(result.collectionFiles, result.collectionObservedFiles);
    assert.deepEqual(await readJson(path.join(f.outputDir, receiptFile)), result);
    await assert.rejects(fs.access(path.join(f.outputDir, '.acceptance.lock')), { code: 'ENOENT' });
  } finally {
    await upstream.stop();
  }
  await assert.rejects(fetch(upstream.baseUrl), { name: 'TypeError' });
  await assert.rejects(fetch('http://127.0.0.1:' + result.port + '/api/market-research'), { name: 'TypeError' });
});

localTest('a genuinely successful loopback fallback continues without verifying a remote provider', async (root) => {
  const upstream = await startLoopback((route, request) => {
    if (route === '/v1/responses') return { status: 410, body: {} };
    if (route !== '/v1/chat/completions') return { status: 404, body: {} };
    const prompt = request.messages[1].content;
    const selection = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1));
    const { factId } = selection.observations[0];
    const content = JSON.stringify({ selectedFactIds: [factId], summaryFactIds: [factId], analysis: [] });
    return { status: 200, body: { choices: [{ message: { content } }] } };
  });
  try {
    const f = await setup(root, { researchDeps: {
      searchProviders: relevantSearch, aiProvider: new OpenAIJsonProvider({ apiKey: 'fixture', baseUrl: upstream.baseUrl })
    } });
    Object.assign(f.deps.env, { OPENAI_BASE_URL: upstream.baseUrl, MARKET_RESEARCH_MAX_MODEL_REQUESTS: '2' });
    const { acceptanceRunId } = await f.prepare();
    const result = await f.run(acceptanceRunId);
    assert.equal(result.status, 'verified');
    assert.equal(result.stopReason, null);
    assert.equal(result.usage.reservedPosts, 3);
    const { report } = result.scenarios[1];
    assert.equal(report.modelMode, 'openai');
    assert.equal(report.evidence.modelSucceeded, true);
    const filename = path.join(f.outputDir, 'reports', 'live', report.inputHash, report.id + '.json');
    assert.deepEqual((await readJson(filename)).modelExecutions.map(attemptOutcome), [gone('responses'),
      { protocol: 'chat_completions', status: 'succeeded', reason: null, httpStatus: 200 }]);
    assert.equal(result.engineeringVerification.status, 'verified');
    assert.deepEqual(result.remoteModelVerification, { status: 'not_verified', transport: 'loopback', outcome: 'succeeded' });
    assert.equal(result.demoQualification, 'pending');
    assert.equal(result.humanConfirmation, 'pending');
  } finally {
    await upstream.stop();
  }
});

test('only failed HTTP 410 from both model protocols triggers MODEL_ENDPOINT_GONE', () => {
  const responses = gone('responses');
  const chat = gone('chat_completions');
  const cases = [
    [[responses, chat], 'MODEL_ENDPOINT_GONE'],
    [[responses], null],
    [[chat], null],
    [[responses, responses], null],
    [[responses, { ...chat, status: 'succeeded', reason: null, httpStatus: 200 }], null],
    [[responses, { ...chat, httpStatus: 503 }], null],
    [[responses, { ...chat, reason: 'model_request_timeout', httpStatus: null }], null],
    [[responses, { ...chat, status: 'cancelled', reason: 'deadline_exceeded' }], null],
    [[responses, { ...chat, httpStatus: 429 }], 'MODEL_AUTH_OR_QUOTA'],
    [[{ ...responses, reason: 'model_request_timeout', httpStatus: null },
      { ...chat, reason: 'model_connection_error', httpStatus: null }], 'MODEL_UNREACHABLE'],
    [[], null]
  ];
  for (const [modelExecutions, expected] of cases) {
    assert.equal(getMarketStopReason({ report: { queryExecutions: [], modelExecutions } }), expected, JSON.stringify(modelExecutions));
  }
});

test('provider stop rules use attempt history even if the fallback protocol succeeded', () => {
  const report = { queryExecutions: [], modelExecutions: [
    { status: 'failed', reason: 'model_business_error', httpStatus: 200 },
    { status: 'succeeded', reason: null, httpStatus: 200 }
  ], pageExecutions: [{ status: 'failed', httpStatus: 403 }] };
  assert.equal(getMarketStopReason({ report }), 'MODEL_BUSINESS_ERROR');
  report.modelExecutions = [];
  assert.equal(getMarketStopReason({ report }), null);
  report.queryExecutions = [{ provider: 'serpapi', status: 'failed', transportStarted: true, errorCode: 'SERPAPI_CONNECTION_ERROR' }];
  assert.equal(getMarketStopReason({ report }), 'SEARCH_UNREACHABLE');
  report.queryExecutions.push({ provider: 'serpapi', status: 'succeeded', transportStarted: true });
  assert.equal(getMarketStopReason({ report }), null);
});

localTest('cache miss records new file and fails; version lookups cannot hide it', async (root) => {
  const f = await setup(root, { async request({ phase, input, proceed }) {
    return phase === 'readback' ? proceed({ ...input, horizon: 'deliberate cache miss' }) : proceed();
  } });
  const { acceptanceRunId } = await f.prepare();
  const result = await f.run(acceptanceRunId);
  assert.equal(result.status, 'invariant_failed');
  assert.equal(result.readback.cache.every(({ status }) => status === 'CACHE_MISS'), true);
  assert.equal(Object.keys(result.readback.addedFiles).length, 2);
});

localTest('wrong cache ID, nonzero usage and historical reserialization each fail independently', async (root, t) => {
  for (const failure of ['CACHE_WRONG_REPORT', 'CACHE_NONZERO_USAGE', 'HISTORY_CHANGED']) {
    await t.test(failure, () => withMarketDirectory(async (root) => {
      let initial;
      const f = await setup(root, { async request({ phase, input, proceed, outputDir }) {
        const result = await proceed();
        if (phase === 'collection' && input.country === 'VN' && !input.refresh) initial = result.body.report;
        if (phase === 'readback') {
          if (failure === 'CACHE_WRONG_REPORT') result.body.report = initial;
          if (failure === 'CACHE_NONZERO_USAGE') result.body.requestUsage.activeDurationMs = 1;
          if (failure === 'HISTORY_CHANGED') {
            const file = path.join(outputDir, 'reports', 'live', initial.inputHash, initial.id + '.json');
            await fs.writeFile(file, JSON.stringify(initial));
          }
        }
        return result;
      } });
      const { acceptanceRunId } = await f.prepare();
      const result = await f.run(acceptanceRunId);
      assert.equal(result.status, 'invariant_failed');
      assert.ok(result.readback.failures.includes(failure));
    }));
  }
});

localTest('confirmed archive bytes cannot be re-baselined after collection stops', async (root) => {
  let original;
  const f = await setup(root, {
    async request({ phase, input, proceed }) {
      const result = await proceed();
      if (phase === 'collection' && input.country === 'VN' && !input.refresh) original = result.body.report;
      return result;
    },
    async onStop({ phase, outputDir }) {
      if (phase === 'collection') {
        const file = path.join(outputDir, 'reports', 'live', original.inputHash, original.id + '.json');
        await fs.writeFile(file, JSON.stringify(original));
      }
    }
  });
  const { acceptanceRunId } = await f.prepare();
  const result = await f.run(acceptanceRunId);
  assert.equal(result.status, 'invariant_failed');
  assert.equal(result.stopReason, 'HISTORY_CHANGED');
  assert.ok(result.readback.failures.includes('HISTORY_CHANGED'));
  assert.equal(f.journal.filter((e) => e[0] === 'start').length, 1);
});

localTest('unconfirmed child exit retains directory lock and prevents any further start', async (root) => {
  const f = await setup(root, { failStop: true });
  const { acceptanceRunId } = await f.prepare();
  const result = await f.run(acceptanceRunId);
  assert.equal(result.stopReason, 'CHILD_EXIT_UNCONFIRMED');
  assert.equal(f.journal.filter((e) => e[0] === 'start').length, 1);
  await assert.rejects(f.run(acceptanceRunId, { mode: 'verify-only' }), /OUTPUT_LOCKED/);
});

localTest('formal server handles a loopback zero-quota request with isolated storage', async (root) => {
  const f = await setup(root);
  const filename = new URL('../../server.js', import.meta.url);
  f.deps.identity.repoRoot = path.dirname(fileURLToPath(filename));
  f.deps.env = {
    MARKET_RESEARCH_MAX_SEARCH_CALLS: '0', MARKET_RESEARCH_MAX_PAGE_REQUESTS: '0', MARKET_RESEARCH_MAX_MODEL_REQUESTS: '0'
  };
  const outputDir = f.outputDir;
  await fs.mkdir(outputDir);
  const child = await startMarketServer({
    repoRoot: f.deps.identity.repoRoot, outputDir, phase: 'offline-test', env: {
      ...f.deps.env, ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
      MARKET_RESEARCH_DATA_DIR: path.join(outputDir, 'reports'), LEAD_DISCOVERY_DATA_DIR: path.join(outputDir, 'lead-runs'),
      LEAD_DISCOVERY_COMPANY_INDEX_FILE: path.join(outputDir, 'company-index.json'),
      COMPANY_RESEARCH_DATA_DIR: path.join(outputDir, 'dossiers'), COMPANY_RESEARCH_BATCH_DATA_DIR: path.join(outputDir, 'batches'),
      RECON_USERS_FILE: path.join(outputDir, 'users.json')
    }
  });
  try {
    const { status, body } = await child.request('/api/market-research', scenarios[0].input);
    assert.equal(status, 200);
    const { report, requestUsage } = body;
    assert.equal(report.resultStatus, 'unavailable');
    assert.deepEqual([requestUsage.search, requestUsage.page, requestUsage.modelRequests], [0, 0, 0]);
    assert.deepEqual(await readJson(path.join(outputDir, 'reports', 'live', report.inputHash, report.id + '.json')), report);
    assert.deepEqual((await child.request('/api/market-research/' + report.id)).body.report, report);
  } finally {
    await child.stop();
  }
});
