import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { JsonMarketReportRepository } from '../../src/market-research/json-report-repository.js';
import { researchMarket } from '../../src/market-research/service.js';
import { setup, product, withMarketDirectory } from './fixtures.mjs';

async function fixture(directory) {
  const { deps, budget, calls } = await setup();
  budget.dispose();
  deps.reportRepository = new JsonMarketReportRepository({ directory, evidenceOrigin: 'fixture' });
  let allowed = 0;
  deps.allowAttempt = () => { allowed++; return true; };
  return { directory, deps, calls, attempts: () => allowed };
}

test('cache recheck serializes instances and market, product, window and origin have distinct series', () => withMarketDirectory(async (directory) => {
  const { deps, calls, attempts } = await fixture(directory);
  const input = { product, country: 'VN' };
  const other = { ...deps, reportRepository: new JsonMarketReportRepository({ directory, evidenceOrigin: 'fixture' }) };
  const [first, duplicate] = await Promise.all([researchMarket(input, deps), researchMarket({ ...input, country: 'Vietnam' }, other)]);
  assert.equal(first.report.id, duplicate.report.id);
  assert.equal(calls.search, 6);
  assert.deepEqual(duplicate.requestUsage, { search: 0, page: 0, modelRequests: 0, activeDurationMs: 0 });
  assert.equal(attempts(), 1);
  const results = await Promise.all([
    researchMarket({ ...input, country: 'SA' }, deps),
    researchMarket({ ...input, product: '24-inch stainless steel kitchen sinks' }, deps),
    researchMarket({ ...input, horizon: '未来 90 天' }, deps),
    researchMarket(input, { ...deps, evidenceOrigin: 'live', reportRepository: new JsonMarketReportRepository({ directory, evidenceOrigin: 'live' }) })
  ]);
  assert.equal(new Set([first, ...results].map(({ report }) => report.inputHash)).size, 5);
  assert.equal(results.every(({ report }) => report.version === 1), true);
  assert.equal(results[0].report.resultStatus, 'unavailable');
  assert.equal(results[3].report.evidenceRecords.every(({ origin }) => origin === 'live'), true);
  await assert.rejects(deps.reportRepository.getReport(results[3].report.id), { statusCode: 404 });
}));

test('a failed refresh becomes the cached latest version while the earlier report stays byte-identical', () => withMarketDirectory(async (directory) => {
  const { deps } = await fixture(directory);
  const input = { product, country: 'VN' };
  const first = await researchMarket(input, deps);
  const previousFile = path.join(directory, 'fixture', first.report.inputHash, first.report.id + '.json');
  const original = await fs.readFile(previousFile);
  const failure = { ...deps, searchProviders: [] };
  const latest = await researchMarket({ ...input, refresh: true }, failure);
  assert.equal(latest.report.resultStatus, 'unavailable');
  assert.equal(latest.report.version, 2);
  assert.equal(latest.report.previousReportId, first.report.id);
  assert.deepEqual(latest.report.evidenceRecords, []);
  assert.equal((await researchMarket(input, deps)).report.id, latest.report.id);
  assert.deepEqual(await deps.reportRepository.getReport(first.report.id), first.report);
  assert.deepEqual(await fs.readFile(previousFile), original);
  const refreshed = await Promise.all([researchMarket({ ...input, refresh: true }, deps), researchMarket({ ...input, refresh: true }, deps)]);
  assert.deepEqual(refreshed.map(({ report }) => report.version), [3, 4]);
  assert.equal(refreshed[1].report.previousReportId, refreshed[0].report.id);
}));

test('a skipped search records zero transports, while a passed deadline caps active time separately from wall time', () => withMarketDirectory(async (directory) => {
  const { deps, calls } = await fixture(directory);
  const input = { product, country: 'VN' };
  const zero = await researchMarket(input, { ...deps, budgetLimits: { maxSearchCalls: 0, maxPageRequests: 0,
    maxModelRequests: 0, pageConcurrency: 'invalid' } });
  assert.deepEqual(calls, { search: 0, page: 0 });
  assert.equal(zero.report.budgetUsage.limits.maxSearchCalls, 0);
  assert.equal(zero.report.reasons.some(({ code }) => code === 'MARKET_INVALID_BUDGET_SETTING'), true);
  const search = deps.searchProviders[0].search;
  let current = Date.parse('2026-12-03T08:00:00Z');
  deps.searchProviders[0].search = async (...args) => {
    const result = await search(...args);
    current += 250;
    return result;
  };
  const { report, requestUsage } = await researchMarket({ ...input, refresh: true },
    { ...deps, clock: () => current, budgetLimits: { activeTimeoutMs: 100 } });
  assert.equal(report.collectionState, 'deadline_exceeded');
  assert.equal(requestUsage.activeDurationMs, 100);
  assert.equal(report.budgetUsage.wallDurationMs, 250);
  assert.deepEqual(calls, { search: 1, page: 0 });
}));

test('unknown and cached unavailable markets incur zero calls; configuration changes need refresh', () => withMarketDirectory(async (directory) => {
  const { deps, calls } = await fixture(directory);
  const unsupported = await researchMarket({ product, country: '火星市场' }, deps);
  assert.equal(unsupported.report.resultStatus, 'unavailable');
  assert.deepEqual(unsupported.report.input.country, { raw: '火星市场', code: null, name: null });
  assert.equal(unsupported.report.reasons.some(({ code }) => code === 'MARKET_UNSUPPORTED'), true);
  const input = { product, country: 'VN' };
  const first = await researchMarket(input, { ...deps, searchProviders: [] });
  assert.equal((await researchMarket(input, deps)).report.id, first.report.id);
  assert.deepEqual(calls, { search: 0, page: 0 });
  assert.equal((await researchMarket({ ...input, refresh: true }, deps)).report.resultStatus, 'complete');
}));
