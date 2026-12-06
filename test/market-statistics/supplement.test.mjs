import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { buildTradeRequest, createTradeQuery } from '../../src/market-statistics/contract.js';
import { openAuthorizedTradeOperation, prepareSaPublicationPlan, verifyTradePlan } from '../../src/market-statistics/request-plan.js';
import { UnComtradeProvider } from '../../src/market-statistics/providers/un-comtrade-provider.js';
import { requestTradeData } from '../../src/market-statistics/transport.js';
import { envelope, key, reply, usagePolicy } from './fixture.mjs';

const sa = createTradeQuery({ country: 'SA' });
const expected = 'https://comtradeapi.un.org/data/v1/getMetadata/C/A/HS?period=2024&reporterCode=682';
const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const codeSha = 'e'.repeat(40);
const digest = (digit) => digit.repeat(64);
const bindings = {
  runId: '82f92153-491d-4c7f-a70d-6a09db059b44', planSha256: digest('1'),
  archives: Object.fromEntries(['oldCatalog', 'world', 'china'].map((name, index) =>
    [name, { archiveId: digest(String(index + 2)), responseSha256: digest(String(index + 5)) }]))
};

async function withPlan(work) {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'recon-sa-supplement-'));
  try {
    const directory = path.join(parent, 'plan');
    const { plan, planSha256 } = await prepareSaPublicationPlan({
      directory, repoRoot, codeSha, apiKey: key, frozenEvidence: bindings,
      runnerSha256: digest('9'), authorizationSha256: digest('a')
    });
    await work({ plan, planSha256, directory, codeSha, runId: plan.runId, approvedPlanSha256: planSha256,
      usagePolicy, apiKey: key, runnerSha256: digest('9'), authorizationSha256: digest('a') });
  } finally {
    await fs.rm(parent, { recursive: true, force: true });
  }
}

test('metadata route is exactly the registered Saudi period and rejects widened native transport', async () => {
  assert.equal(buildTradeRequest('metadata', sa).url, expected);
  assert.throws(() => buildTradeRequest('metadata', createTradeQuery({ country: 'VN' })));
  assert.throws(() => buildTradeRequest('metadata', { ...sa, period: '2023' }));
  for (const url of [expected.replace('682', '704'), expected + '&extra=1',
    expected.replace('https:', 'http:'), expected.replace('2024', '2025')]) {
    await assert.rejects(requestTradeData({ url, method: 'GET' }), (error) => error.code === 'security_blocked');
  }
});

test('two-request plan binds old archives and reserves before send, honoring interval, exact order and cap', () => withPlan(async (options) => {
  const { directory, plan, planSha256 } = options;
  assert.deepEqual(plan.requests.map((request) => request.kind), ['metadata', 'availability']);
  assert.deepEqual(plan.frozenEvidence, bindings);
  assert.equal(plan.budget.activeLimitMs, 40000);
  assert.equal(plan.budget.tradeRequests, 2);
  assert.equal((await verifyTradePlan(directory, planSha256)).requestCount, 0);
  const op = await openAuthorizedTradeOperation(options);
  let calls = 0;
  const provider = new UnComtradeProvider({ apiKey: key, transport: async ({ url }) => {
    const reserved = JSON.parse(await fs.readFile(path.join(directory, 'request-' + (++calls) + '.reserved.json')));
    assert.equal(reserved.queryHash, plan.requests[calls - 1].queryHash);
    assert.equal(url, plan.requests[calls - 1].url);
    return reply(envelope([]));
  } });
  assert.equal((await provider.fetchAvailability(sa, op)).transportAttempts, 0);
  const metadata = await provider.fetchPublicationMetadata(sa, op);
  assert.equal(metadata.acquisitionStatus, 'empty');
  assert.equal(metadata.rawResponse.toString(), envelope([]));
  assert.equal((await provider.fetchAvailability(sa, op)).transportAttempts, 0);
  await wait(2020);
  assert.equal((await provider.fetchAvailability(sa, op)).httpStatus, 200);
  assert.equal((await provider.fetchAvailability(sa, op)).transportAttempts, 0);
  assert.equal(calls, 2);
  assert.equal((await verifyTradePlan(directory, planSha256)).requestCount, 2);
  await assert.rejects(openAuthorizedTradeOperation(options), /binding failed/);
}));

test('throttled supplemental metadata consumes one reservation and stops before catalog', () => withPlan(async (options) => {
  const op = await openAuthorizedTradeOperation(options);
  const provider = new UnComtradeProvider({ apiKey: key, transport: async () => reply('', 429, { 'retry-after': '4' }) });
  const result = await provider.fetchPublicationMetadata(sa, op);
  assert.equal(result.acquisitionStatus, 'rate_limited');
  assert.equal(result.retryAfter.seconds, 4);
  assert.equal((await provider.fetchAvailability(sa, op)).transportAttempts, 0);
  assert.equal((await verifyTradePlan(options.directory, options.planSha256)).requestCount, 1);
}));
