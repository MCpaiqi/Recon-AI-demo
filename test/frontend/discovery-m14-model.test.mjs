import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toDiscoveryView } from '../../public/discovery-model.js';

test('HS projection preserves original slots and keeps both codes on the same candidate', () => {
  const view = toDiscoveryView({ id: 'r', hsCodes: [null, { globalHsCode: { code: '732410' } },
    { globalHsCode: { code: '732410' }, countryHsCode: { code: '73241010' }, reviewStatus: 'rejected' }] });
  assert.deepEqual(view.hsCandidates.map((item) => [item.candidateIndex, item.globalHsCode.code,
    item.countryHsCode?.code, item.reviewStatus]), [[1, '732410', undefined, null], [2, '732410', '73241010', 'rejected']]);
});

test('saved run projection distinguishes zero results, unknown counts and separate provider attempts', () => {
  const view = toDiscoveryView({ id: 'r', product: { originalName: 'Sink' }, country: { country: 'VN', name: 'Vietnam' },
    requestedAt: '2025-02-09T22:14:00+07:00',
    queryPlan: [{ id: 'initial:1', phase: 'initial', query: 'sink', private: 'ignored' }],
    queryExecutions: ['succeeded', 'failed', 'skipped'].map((status, index) => ({
      status, provider: 'provider-' + index, queryId: 'initial:1', phase: 'initial', resultCount: index === 0 ? 0 : null
    })),
    budgetUsage: { used: { search: 2, page: 0 }, limits: { maxSearchCalls: 2, maxPageRequests: 3 } }
  });
  assert.equal(view.productName, 'Sink');
  assert.equal(view.requestedAt, '2025-02-09T22:14:00+07:00');
  assert.equal(view.queryPlan[0].private, undefined);
  assert.deepEqual(view.queryExecutions.map(({ provider, status, resultCount }) => [provider, status, resultCount]),
    [['provider-0', 'succeeded', 0], ['provider-1', 'failed', null], ['provider-2', 'skipped', null]]);
  assert.equal(view.budgetUsage.used.page, 0);
  assert.equal(toDiscoveryView({ id: 'legacy' }).budgetUsage, null);
  assert.equal(toDiscoveryView({ id: 'legacy' }).queryExecutions, null);
});
