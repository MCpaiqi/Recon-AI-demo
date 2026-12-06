export function tradeObservationIdentity(row) {
  const source = row.sourceRecordId ? ['record', row.sourceRecordId] : [
    'content', row.sourceUrl, row.eventAt, unorderedTradeValues(row.reportedProducts), unorderedTradeValues(row.reportedHsCodes),
    reportedValues(row.reportedMetrics), (row.reportedProductMetrics || []).map((part) => JSON.stringify(reportedValues(part))).sort()
  ];
  return JSON.stringify([row.origin, row.providerSourceType, row.provider, source]);
}

function reportedValues(metrics = {}) {
  const sets = ['products', 'hsCodes', 'currencies', 'suppliers', 'originCountries'];
  return Object.entries(metrics || {}).filter(([field]) => !['evidenceIds', 'productEvidenceIds'].includes(field))
    .map(([field, value]) => [field, sets.includes(field) ? unorderedTradeValues(value) : value])
    .sort(([a], [b]) => a.localeCompare(b));
}

export function unorderedTradeValues(values) {
  return Array.isArray(values) ? [...new Set(values.map((value) => JSON.stringify(value)))].sort() : values;
}
