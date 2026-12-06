import { LeadDiscoveryEngine } from './engine.js';
import { createCountryRegistry } from './country-registry.js';
import { createCountryHsResolver } from './hs/country-hs-resolver.js';
import { createHsRepository } from './hs/hs-repository.js';

export { executeTradeDataProvider, normalizeTradeDataQuery, TradeDataProviderError } from './acquisition/trade-data-provider.js';
export { TradeDataProviderRegistry } from './acquisition/trade-data-provider-registry.js';
export { MockTradeDataProvider } from './acquisition/providers/mock-trade-data-provider.js';
export { CsvTradeDataProvider } from './acquisition/providers/csv-trade-data-provider.js';
export { ApiTradeDataProvider } from './acquisition/providers/api-trade-data-provider.js';
export { normalizeTradeRecord } from './acquisition/importer-normalizer.js';
export { aggregateImporterRecords } from './acquisition/importer-aggregator.js';
export { createTradeEvidence, createTradeEvidenceSet } from './acquisition/trade-evidence.js';

export async function createLeadDiscoveryEngine(options = {}) {
  const hsRepository = options.hsRepository || await createHsRepository();
  const countryRegistry = options.countryRegistry || await createCountryRegistry(undefined, { hsRepository });
  const countryHsResolver = options.countryHsResolver || createCountryHsResolver({ repository: hsRepository });
  return new LeadDiscoveryEngine({ ...options, countryRegistry, hsRepository, countryHsResolver });
}
