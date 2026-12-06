import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

export async function registerFixtureReviewer(baseUrl) {
  const body = JSON.stringify({ name: 'Fixture reviewer', email: 'reviewer@example.test', password: 'fixture-password-123' });
  // Node 18.0's fetch filters the Set-Cookie response header.
  return new Promise((resolve, reject) => {
    const request = http.request(new URL('/api/auth/register', baseUrl), {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
    }, (response) => {
      const cookie = response.headers['set-cookie']?.[0];
      response.resume();
      if (response.statusCode === 201 && cookie) resolve(cookie.split(';')[0]);
      else reject(new Error('Fixture reviewer registration failed with HTTP ' + response.statusCode));
    });
    request.setTimeout(4000, () => request.destroy(new Error('Fixture reviewer registration timed out')));
    request.once('error', reject);
    request.end(body);
  });
}

export async function withFixtureServer({ search = '', model = '', trade = '', page = '', authoritativeHs = false,
  budget = {}, research = {}, batch = {}, market = null, root = new URL('../..', import.meta.url) }, check) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'recon-test-'));
  let server;
  let closed;
  let stderr = '';
  try {
    const socket = createServer().listen(0, '127.0.0.1');
    await once(socket, 'listening');
    const { port } = socket.address();
    const released = once(socket, 'close');
    socket.close();
    await released;

    const baseUrl = 'http://127.0.0.1:' + port;
    const request = (route, options) => fetch(baseUrl + route, { ...options, signal: AbortSignal.timeout(4000) });
    const get = async (route, options) => {
      const response = await request(route, options);
      assert.equal(response.status, 200, route);
      return response.json();
    };
    const launch = async () => {
      stderr = '';
      server = spawn(process.execPath, [market ? 'test/runtime/market-provider-fixture.mjs' : 'test/runtime/provider-fixture.mjs'], {
        cwd: root,
        env: {
          ...process.env,
          PORT: String(port),
          DOTENV_CONFIG_PATH: path.join(directory, 'unused.env'),
          OPENAI_API_KEY: model || market ? 'fixture-key' : '',
          OPENAI_BASE_URL: market?.upstream || 'https://model.fixture.invalid',
          SERPAPI_API_KEY: search || market ? 'fixture-key' : '',
          TRADE_DATA_PROVIDER: trade ? 'api' : '',
          TRADE_DATA_ENDPOINT: trade ? 'https://trade.fixture.invalid' : '',
          TRADE_DATA_API_KEY: trade ? 'fixture-key' : '',
          TRADE_DATA_MAX_PAGES: trade === 'later_page_error' ? '2' : '1',
          LEAD_DISCOVERY_DATA_DIR: directory,
          LEAD_DISCOVERY_COMPANY_INDEX_FILE: path.join(directory, 'index.json'),
          RECON_USERS_FILE: path.join(directory, 'users.json'),
          LEAD_DISCOVERY_MAX_QUERIES: '2',
          LEAD_DISCOVERY_MAX_SEARCH_CALLS: String(budget.maxSearchCalls ?? ''),
          LEAD_DISCOVERY_MAX_PAGE_REQUESTS: String(budget.maxPageRequests ?? ''),
          LEAD_DISCOVERY_PAGE_CONCURRENCY: String(budget.pageConcurrency ?? ''),
          LEAD_DISCOVERY_PER_HOST_CONCURRENCY: String(budget.perHostConcurrency ?? ''),
          LEAD_DISCOVERY_ACTIVE_TIMEOUT_MS: String(budget.activeTimeoutMs ?? ''),
          LEAD_DISCOVERY_RATE_LIMIT: '20',
          COMPANY_RESEARCH_DATA_DIR: path.join(directory, 'dossiers'),
          COMPANY_RESEARCH_RATE_LIMIT: String(research.rateLimit ?? 20),
          COMPANY_RESEARCH_MAX_SEARCH_CALLS: String(research.maxSearchCalls ?? ''),
          COMPANY_RESEARCH_MAX_PAGE_REQUESTS: String(research.maxPageRequests ?? ''),
          COMPANY_RESEARCH_ACTIVE_TIMEOUT_MS: String(research.activeTimeoutMs ?? ''),
          COMPANY_RESEARCH_BATCH_DATA_DIR: path.join(directory, 'batches'),
          COMPANY_RESEARCH_BATCH_MAX_COMPANIES: String(batch.maxCompanies ?? ''),
          COMPANY_RESEARCH_BATCH_MAX_SEARCH_CALLS: String(batch.maxSearchCalls ?? ''),
          COMPANY_RESEARCH_BATCH_MAX_PAGE_REQUESTS: String(batch.maxPageRequests ?? ''),
          COMPANY_RESEARCH_BATCH_ACTIVE_TIMEOUT_MS: String(batch.activeTimeoutMs ?? ''),
          RECON_M21_TRACE_PATH: research.trace ? path.join(directory, 'research-trace.ndjson') : '',
          RECON_M21_HOLD_CONTACT: research.holdContact ? '1' : '',
          RECON_M21_BUSINESS_ERROR: research.businessError ? '1' : '',
          RECON_M21_FAIL_PUBLICATION: research.failPublication ? path.join(directory, 'fail-publication') : '',
          RECON_M21_FAIL_REFRESH: research.failRefresh ? path.join(directory, 'fail-refresh') : '',
          RECON_M21_UPPERCASE_PAGE_NAME: research.uppercasePageName ? '1' : '',
          MARKET_RESEARCH_DATA_DIR: path.join(directory, 'market'),
          MARKET_RESEARCH_RATE_LIMIT: String(market?.rateLimit ?? 10),
          MARKET_RESEARCH_MAX_SEARCH_CALLS: String(market?.maxSearchCalls ?? 6),
          MARKET_RESEARCH_MAX_PAGE_REQUESTS: String(market?.maxPageRequests ?? 12),
          MARKET_RESEARCH_MAX_MODEL_REQUESTS: String(market?.maxModelRequests ?? 2),
          MARKET_RESEARCH_ACTIVE_TIMEOUT_MS: String(market?.activeTimeoutMs ?? 180000),
          MARKET_RESEARCH_PAGE_CONCURRENCY: '3',
          MARKET_RESEARCH_PER_HOST_CONCURRENCY: '1',
          RECON_MARKET_TEST_UPSTREAM: market?.upstream || '',
          M0_SEARCH_FIXTURE: search,
          M0_MODEL_FIXTURE: model,
          M0_TRADE_FIXTURE: trade,
          M0_PAGE_FIXTURE: page,
          M0_AUTHORITATIVE_HS_FIXTURE: authoritativeHs ? '1' : ''
        },
        stdio: ['ignore', 'ignore', 'pipe']
      });
      closed = new Promise((resolve) => server.once('close', resolve));
      server.on('error', (error) => { stderr += error.message; });
      server.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
      for (let attempt = 0; attempt < 60; attempt += 1) {
        if (server.exitCode !== null) break;
        try {
          await get('/api/health');
          return;
        } catch {
          await delay(50);
        }
      }
      assert.fail('Fixture server did not start: ' + stderr);
    };
    const restart = async () => {
      server.kill();
      await closed;
      await launch();
    };
    await launch();
    return await check({ baseUrl, request, get, directory, restart });
  } finally {
    if (server) {
      server.kill();
      await closed;
    }
    await fs.rm(directory, { recursive: true, force: true });
  }
}
