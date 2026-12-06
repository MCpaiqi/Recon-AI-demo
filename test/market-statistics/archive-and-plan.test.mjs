import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { createTradeUsagePolicy, digest } from '../../src/market-statistics/contract.js';
import { calculateTradeMetrics } from '../../src/market-statistics/metrics.js';
import { UnComtradeProvider } from '../../src/market-statistics/providers/un-comtrade-provider.js';
import { openAuthorizedTradeOperation, prepareTradePlan, verifyTradePlan } from '../../src/market-statistics/request-plan.js';
import { StatisticsRepository } from '../../src/market-statistics/statistics-repository.js';
import { availability, availabilityBody, envelope, key, reply, runFixture, stats, syntheticRow, usagePolicy } from './fixture.mjs';

async function temporary(work) {
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'recon-trade-statistics-'));
  try {
    return await work(directory);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

async function resultPair(worldOverrides = {}, chinaOverrides = {}, worldAmount = 1000, chinaAmount = 250, settings = {}) {
  const { provider, fixtureOperation } = await runFixture([
    availabilityBody, envelope([syntheticRow(0, worldAmount, worldOverrides)]),
    envelope([syntheticRow(156, chinaAmount, chinaOverrides)])
  ], settings);
  return [await provider.fetchStatistics(stats(), fixtureOperation), await provider.fetchStatistics(stats('156'), fixtureOperation)];
}

test('fallible dimension and release gates refuse guessed metrics while allowing an independently verified World amount', async () => {
  const cases = [
    [resultPair({}, { classificationCode: 'H5' }), 'CHINA_UNVERIFIED_SLICE'],
    [resultPair({}, { datasetChecksum: 999999 }), 'CHINA_UNVERIFIED_SLICE'],
    [resultPair({}, { datasetCode: undefined, datasetChecksum: undefined, lastReleased: undefined }), 'RELEASE_NOT_COMPARABLE'],
    [resultPair({}, {}, 0, 0), 'ZERO_DENOMINATOR'],
    [resultPair({}, {}, 1000, 1200), 'NUMERATOR_EXCEEDS_WORLD'],
    [resultPair({}, { cifvalue: null, fobvalue: 250 }), 'CHINA_AMOUNT_UNAVAILABLE'],
    [resultPair({}, { partner2Code: -1 }), 'CHINA_UNVERIFIED_SLICE']
  ];
  for (const [promise, reason] of cases) {
    const results = await promise;
    const metrics = calculateTradeMetrics({ country: 'VN', results, policy: usagePolicy });
    assert.equal(metrics.annualImport.status, 'available', reason);
    assert.deepEqual(metrics.chinaShare, { status: 'not_calculable', reason }, reason);
  }
});

test('missing publication notes preserves actual data while withholding certainty; empty and not_run stay separate', async () => {
  const results = await resultPair({}, {}, 1000, 250, { publicationNotes: undefined });
  assert.equal(results[0].acquisitionStatus, 'ok');
  assert.equal(results[0].statistics[0].measures.cifvalue.value, '1000');
  assert.deepEqual(results[0].statistics[0].pending, ['partnerRole', 'tradeSystem']);
  const metrics = calculateTradeMetrics({ country: 'VN', results, policy: usagePolicy });
  assert.equal(metrics.annualImport.reason, 'WORLD_UNVERIFIED_SLICE');
  const noData = calculateTradeMetrics({ country: 'VN', results: [], policy: usagePolicy });
  assert.equal(noData.annualImport.reason, 'WORLD_SLICE_NOT_RUN');
});

test('a confirmed zero numerator yields 0.00 with a positive World denominator and verified scope', async () => {
  const results = await resultPair({}, {}, 1000, 0);
  const metrics = calculateTradeMetrics({ country: 'VN', results, policy: usagePolicy });
  assert.equal(metrics.chinaShare.value, '0.00');
  assert.equal(metrics.chinaShare.numerator.availability, 'confirmed_zero');
  assert.equal(calculateTradeMetrics({ country: 'VN', results }).annualImport.reason, 'TERMS_RESTRICTED');
});

test('archives immutable fixtures in their own namespace, verifies raw hash and separates evidence from logical ID', () =>
  temporary(async (directory) => {
    const [world] = await resultPair();
    const repo = new StatisticsRepository({ directory, evidenceOrigin: 'fixture' });
    const ids = await Promise.all([repo.save(world, usagePolicy), repo.save(world, usagePolicy)]);
    assert.equal(ids[0], ids[1]);
    const reopened = new StatisticsRepository({ directory, evidenceOrigin: 'fixture' });
    const read = await reopened.read(ids[0], { policy: usagePolicy, includeRaw: true });
    assert.equal(read.provenance.responseSha256, digest(read.rawResponse));
    assert.equal(read.statistics[0].logicalKey, world.statistics[0].logicalKey);
    assert.equal(read.statistics[0].recordVersionId, world.statistics[0].recordVersionId);
    assert.equal(read.provenance.publicationDate, null);
    assert.equal(read.statistics[0].actualRelease.lastReleased, world.statistics[0].actualRelease.lastReleased);
    assert.equal((await reopened.read(ids[0], { policy: usagePolicy })).rawResponse, undefined);
    await assert.rejects(reopened.read(ids[0], { policy: usagePolicy, use: 'publicDisplay' }), { code: 'policy_blocked' });
    await assert.rejects(reopened.read(ids[0], { policy: usagePolicy, use: 'userExport' }), { code: 'policy_blocked' });
    await assert.rejects(reopened.read(ids[0], { policy: usagePolicy, use: 'commercialRedistribution' }), { code: 'policy_blocked' });
    await assert.rejects(reopened.read(ids[0], { policy: createTradeUsagePolicy(), use: 'cache' }), { code: 'policy_blocked' });
    const live = new StatisticsRepository({ directory, evidenceOrigin: 'live' });
    await assert.rejects(live.save(world, usagePolicy), /Invalid trade archive result/);
    await assert.rejects(repo.save(world, createTradeUsagePolicy()), { code: 'policy_blocked' });
    await assert.rejects(repo.save({ ...world, rawResponse: Buffer.from('wrong') }, usagePolicy), /response hash mismatch/);
    assert.doesNotMatch(await fs.readFile(path.join(repo.directory, ids[0] + '.json'), 'utf8'), new RegExp(key));
    await fs.appendFile(path.join(repo.directory, ids[0] + '.json'), ' ');
    await assert.rejects(reopened.read(ids[0], { policy: usagePolicy }), /archive hash mismatch/);
  }));

test('retention and cache are rechecked against saved policy, not enlarged by the read caller', () => temporary(async (directory) => {
  const [world] = await resultPair();
  const repo = new StatisticsRepository({ directory, evidenceOrigin: 'fixture' });
  const limited = createTradeUsagePolicy({ retainRecords: true });
  const id = await repo.save(world, limited);
  await assert.rejects(repo.read(id, { policy: usagePolicy, use: 'cache' }), { code: 'policy_blocked' });
  await assert.rejects(repo.read(id, { policy: usagePolicy, includeRaw: true }), { code: 'policy_blocked' });
  assert.equal(JSON.parse(await fs.readFile(path.join(repo.directory, id + '.json'), 'utf8')).rawBase64, null);
}));

test('a changed World value preserves conflicting versions and stops arithmetic instead of choosing latest', () =>
  temporary(async (directory) => {
    const [world, china] = await resultPair();
    const [newWorld] = await resultPair({}, {}, 1001);
    const repository = new StatisticsRepository({ directory, evidenceOrigin: 'fixture' });
    await repository.save(world, usagePolicy);
    await repository.save(newWorld, usagePolicy);
    const records = await repository.findRecordVersions(world.statistics[0].logicalKey, { policy: usagePolicy });
    assert.equal(records.conflict, true);
    assert.deepEqual(records.versions.map(({ record }) => record.measures.cifvalue.value).sort(), ['1000', '1001']);
    const metrics = calculateTradeMetrics({ country: 'VN', results: [world, china, newWorld], policy: usagePolicy });
    assert.equal(metrics.annualImport.reason, 'WORLD_CONFLICTING_RECORDS');
  }));

const root = fileURLToPath(new URL('../../', import.meta.url));
const codeSha = 'a'.repeat(40);

test('offline prepare seals the exact six requests without serializing configuration secret', () => temporary(async (parent) => {
  const directory = path.join(parent, 'plan');
  const { plan, planSha256 } = await prepareTradePlan({ directory, repoRoot: root, codeSha, apiKey: null });
  assert.equal(plan.state, 'blocked_config');
  assert.equal(plan.configuration, 'not_configured');
  assert.equal(plan.keyConfigured, false);
  assert.equal(plan.requests.length, 6);
  assert.deepEqual(plan.requests.map((entry) => [entry.kind, entry.query.country, entry.query.partnerCode]), [
    ['availability', 'VN', null], ['availability', 'SA', null], ['statistics', 'VN', '0'],
    ['statistics', 'VN', '156'], ['statistics', 'SA', '0'], ['statistics', 'SA', '156']
  ]);
  assert.ok(plan.requests.every((entry) => entry.state === 'not_run' && entry.reservedAt === null));
  const verified = await verifyTradePlan(directory, planSha256);
  assert.equal(verified.executionStarted, false);
  assert.equal(verified.requestCount, 0);
  await assert.rejects(verifyTradePlan(directory, 'b'.repeat(64)), /hash mismatch/);
  await assert.rejects(prepareTradePlan({ directory, repoRoot: root, codeSha, apiKey: null }), { code: 'EEXIST' });
  await assert.rejects(openAuthorizedTradeOperation({
    directory, runId: plan.runId, approvedPlanSha256: planSha256, apiKey: key, codeSha, usagePolicy
  }), /binding failed/);
}));

test('a bound simulated execution persists reservation before sending, stops once on rate limit and forbids reuse', () =>
  temporary(async (parent) => {
    const directory = path.join(parent, 'plan');
    const { plan, planSha256 } = await prepareTradePlan({ directory, repoRoot: root, codeSha, apiKey: key });
    assert.equal(plan.state, 'configured_untested');
    const options = { directory, runId: plan.runId, approvedPlanSha256: planSha256, codeSha, apiKey: key, usagePolicy };
    await assert.rejects(openAuthorizedTradeOperation({ ...options, codeSha: 'b'.repeat(40) }), /binding failed/);
    const op = await openAuthorizedTradeOperation(options);
    let calls = 0;
    const provider = new UnComtradeProvider({ apiKey: key, transport: async () => {
      const receipt = JSON.parse(await fs.readFile(path.join(directory, 'request-1.reserved.json'), 'utf8'));
      assert.equal(receipt.planSha256, planSha256);
      calls++;
      return reply('denied', 429, { 'retry-after': '3' });
    } });
    assert.equal((await provider.fetchAvailability(availability('SA'), op)).transportAttempts, 0);
    assert.equal((await provider.fetchAvailability(availability(), op)).acquisitionStatus, 'rate_limited');
    assert.equal((await provider.fetchAvailability(availability('SA'), op)).transportAttempts, 0);
    assert.equal(calls, 1);
    const verified = await verifyTradePlan(directory, planSha256);
    assert.equal(verified.requestCount, 1);
    assert.equal(verified.unconfirmed, 0);
    for (const file of await fs.readdir(directory)) {
      assert.doesNotMatch(await fs.readFile(path.join(directory, file), 'utf8'), new RegExp(key));
    }
    await assert.rejects(openAuthorizedTradeOperation(options), /binding failed/);
  }));
