import assert from 'node:assert/strict';
import test from 'node:test';
import { batchPolicy, quoteBudget } from '../../src/company-research/batch-model.js';

test('reserves every company and exposes each shortfall without truncating', () => {
  const limits = { maxSearchCalls: 8, maxPageRequests: 18, activeTimeoutMs: 180000 };
  const short = quoteBudget(3, batchPolicy({}, limits));
  assert.deepEqual(short.capacity, { maxCompanies: 2, executableCount: 2 });
  assert.deepEqual(short.shortfall, { companies: 0, search: 1, page: 0, activeDurationMs: 0 });
  assert.equal(short.canStart, false);
  assert.equal(quoteBudget(3, batchPolicy({}, { ...limits, maxSearchCalls: 9 })).canStart, true);
  assert.equal(quoteBudget(0, batchPolicy()).canStart, false);
});

test('zero resource limits stay zero and do not constrain other resources', () => {
  const policy = batchPolicy({ maxSearchCalls: 0, maxPageRequests: 1 }, { maxSearchCalls: 0, maxPageRequests: 2 });
  assert.equal(policy.perCompanyLimits.maxSearchCalls, 0);
  assert.equal(quoteBudget(3, policy).capacity.maxCompanies, 2);
  assert.equal(quoteBudget(5, batchPolicy({ maxPageRequests: 0 }, { maxPageRequests: 0 })).canStart, true);
});
