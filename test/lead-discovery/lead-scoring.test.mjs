import assert from 'node:assert/strict';
import { scoreLead } from '../../src/lead-discovery/scoring/lead-scorer.js';

const highValue = scoreLead({
  productRelevance: 0.95,
  hsCodeRelevance: 1,
  importActivity: true,
  shipmentCount: 37,
  lastImportDate: '2026-07-20',
  companyType: 'importer',
  countryMatch: true,
  websiteQuality: 0.8,
  contacts: { email: ['sales@example.vn'], phone: ['+84 28 1234 5678'], whatsapp: [] },
  discoveredAt: '2026-08-01',
  sources: [{ sourceType: 'trade_data' }, { sourceType: 'company_website' }]
}, { now: new Date('2026-08-08T00:00:00Z') });

assert.ok(highValue.leadScore >= 90);
assert.equal(highValue.tier, 'high_value');
assert.equal(highValue.scoreBreakdown.importActivity, 20);
assert.equal(highValue.scoreBreakdown.sourceReliability, 5);
assert.equal(Object.values(highValue.scoreBreakdown).reduce((sum, value) => sum + value, 0), highValue.leadScore);

const weak = scoreLead({
  productRelevance: 0.35,
  hsCodeRelevance: 0,
  importActivity: false,
  companyType: 'unknown',
  countryMatch: true,
  websiteQuality: 0.3,
  contacts: {},
  discoveredAt: '2025-01-01',
  sources: [{ sourceType: 'search_engine' }]
}, { now: new Date('2026-08-08T00:00:00Z') });

assert.ok(weak.leadScore < 40);
assert.equal(weak.tier, 'filtered');

const unknownTradeData = scoreLead({
  productRelevance: 0.7,
  hsCodeRelevance: 0.8,
  importActivity: false,
  shipmentCount: null,
  lastImportDate: null,
  tradeDataStatus: 'unavailable',
  companyType: 'distributor',
  countryMatch: true,
  websiteQuality: 0.5,
  contacts: {},
  discoveredAt: '2026-08-01',
  sources: [{ sourceType: 'company_website' }]
}, { now: new Date('2026-08-08T00:00:00Z') });
assert.equal(unknownTradeData.scoreBreakdown.importActivity, 0);

console.log('lead discovery scoring: pass');
