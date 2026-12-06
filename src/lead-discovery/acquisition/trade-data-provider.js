export const TRADE_DATA_SOURCE_TYPES = new Set(['mock', 'csv', 'api', 'legacy']);

export async function executeTradeDataProvider(provider, input, context) {
  if (!provider || (!provider.searchImporters && !provider.findImporters)) {
    throw new TradeDataProviderError('TRADE_DATA_PROVIDER_INVALID', 'Trade Data Provider must implement searchImporters()');
  }
  const query = normalizeTradeDataQuery(input);
  if (provider.searchImporters) {
    const response = await provider.searchImporters(query, context);
    return normalizeProviderResponse(response, provider, query);
  }
  const results = await provider.findImporters({
    country: query.country,
    globalHsCodes: query.hsCodes.filter((code) => code.length === 6),
    countryHsCodes: query.hsCodes.filter((code) => code.length > 6),
    productConcept: input?.productConcept || {},
    limit: query.limit
  }, context);
  return normalizeProviderResponse({ results }, provider, query, 'legacy-findImporters', 'legacy');
}

export function normalizeTradeDataQuery(input = {}) {
  const country = cleanText(input.country).toUpperCase();
  if (!/^[A-Z]{2}$/.test(country)) {
    throw new TradeDataProviderError('TRADE_DATA_QUERY_INVALID', 'Trade Data query requires a two-letter country code');
  }
  return {
    country,
    hsCodes: unique(input.hsCodes).map(digits).filter((code) => code.length >= 6 && code.length <= 12),
    productKeywords: unique(input.productKeywords),
    dateRange: normalizeDateRange(input.dateRange),
    limit: Math.max(1, Math.min(500, Number(input.limit) || 50))
  };
}

export function createProviderResponse({
  status = 'success', results = [], reason = null, provider, sourceType, reliability = 0,
  query, retrievedAt = new Date().toISOString(), total = null, hasMore = false, metadata = {}
}) {
  return {
    status,
    reason,
    results: Array.isArray(results) ? results : [],
    metadata: {
      ...metadata,
      provider: cleanText(provider) || 'trade_data_provider',
      sourceType: TRADE_DATA_SOURCE_TYPES.has(sourceType) ? sourceType : 'api',
      reliability: normalizeRatio(reliability),
      country: cleanText(query?.country).toUpperCase(),
      query: query || {},
      retrievedAt,
      total: Number.isFinite(Number(total)) ? Number(total) : null,
      hasMore: Boolean(hasMore)
    }
  };
}

export class TradeDataProviderError extends Error {
  constructor(code, message, options = {}) {
    super(message, options);
    this.name = 'TradeDataProviderError';
    this.code = code;
  }
}

function normalizeProviderResponse(response, provider, query, interfaceVersion = 'searchImporters', defaultSourceType = 'api') {
  const value = response && typeof response === 'object' && !Array.isArray(response)
    ? response
    : { results: Array.isArray(response) ? response : [] };
  const providerMetadata = provider.metadata || {};
  return createProviderResponse({
    status: ['success', 'unavailable', 'failed'].includes(value.status) ? value.status : 'success',
    reason: cleanText(value.reason) || null,
    results: value.results,
    provider: value.metadata?.provider || providerMetadata.provider || provider.name,
    sourceType: value.metadata?.sourceType || providerMetadata.sourceType || provider.sourceType || defaultSourceType,
    reliability: value.metadata?.reliability ?? providerMetadata.reliability ?? provider.reliability,
    query,
    retrievedAt: value.metadata?.retrievedAt,
    total: value.metadata?.total,
    hasMore: value.metadata?.hasMore,
    metadata: { ...value.metadata, interfaceVersion }
  });
}

function normalizeDateRange(value) {
  if (!value || typeof value !== 'object') return null;
  const from = validDate(value.from);
  const to = validDate(value.to);
  if (!from && !to) return null;
  return { from, to };
}

function validDate(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
}

function normalizeRatio(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.min(1, number)) : 0;
}

function unique(values) {
  return [...new Set((Array.isArray(values) ? values : values ? [values] : []).map(cleanText).filter(Boolean))];
}

function cleanText(value) {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
}

function digits(value) {
  return String(value || '').replace(/\D/g, '');
}
