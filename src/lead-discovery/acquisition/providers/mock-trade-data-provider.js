import { createProviderResponse, normalizeTradeDataQuery } from '../trade-data-provider.js';

export class MockTradeDataProvider {
  constructor({ name = 'mock-trade-data', records = [], reliability = 0.25 } = {}) {
    this.name = name;
    this.records = Array.isArray(records) ? records : [];
    this.metadata = { provider: name, sourceType: 'mock', reliability: Math.min(0.49, Math.max(0, reliability)) };
  }

  async searchImporters(input) {
    const query = normalizeTradeDataQuery(input);
    const results = this.records.slice(0, query.limit).map((record) => ({ ...record, raw: record.raw || { ...record } }));
    return createProviderResponse({
      results,
      provider: this.name,
      sourceType: 'mock',
      reliability: this.metadata.reliability,
      query,
      total: this.records.length,
      hasMore: this.records.length > results.length
    });
  }
}
