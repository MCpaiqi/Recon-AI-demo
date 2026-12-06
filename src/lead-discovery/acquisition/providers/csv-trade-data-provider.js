import { createProviderResponse, normalizeTradeDataQuery } from '../trade-data-provider.js';

const defaultAliases = {
  importerName: ['importerName', 'importer', 'buyer', 'buyer_name', 'consignee'],
  importerCountry: ['importerCountry', 'importer_country', 'buyer_country', 'country'],
  exporterName: ['exporterName', 'exporter', 'supplier', 'shipper'],
  exporterCountry: ['exporterCountry', 'exporter_country', 'supplier_country'],
  hsCode: ['hsCode', 'hs', 'hs_code', 'hscode'],
  productDescription: ['productDescription', 'product_description', 'description', 'product'],
  shipmentDate: ['shipmentDate', 'shipment_date', 'date'],
  quantity: ['quantity', 'qty'],
  quantityUnit: ['quantityUnit', 'quantity_unit', 'unit'],
  value: ['value', 'trade_value', 'amount'],
  currency: ['currency'],
  originCountry: ['originCountry', 'origin_country'],
  sourceRecordId: ['sourceRecordId', 'source_record_id', 'record_id', 'id'],
  sourceUrl: ['sourceUrl', 'source_url', 'url']
};

export class CsvTradeDataProvider {
  constructor({ name = 'csv-trade-data', csv = '', fieldMap = {}, defaultCountry = null, reliability = 0.65 } = {}) {
    this.name = name;
    this.csv = String(csv || '');
    this.fieldMap = fieldMap;
    this.defaultCountry = String(defaultCountry || '').trim().toUpperCase() || null;
    this.metadata = { provider: name, sourceType: 'csv', reliability: Math.max(0, Math.min(1, reliability)) };
  }

  async searchImporters(input) {
    const query = normalizeTradeDataQuery(input);
    const rows = parseCsv(this.csv);
    const mappedRows = rows.map((raw, index) => mapRow(raw, this.fieldMap, this.name, index + 2, this.defaultCountry));
    const matchingRows = mappedRows.filter((record) => matchesQuery(record, query));
    const results = matchingRows.slice(0, query.limit);
    return createProviderResponse({
      results,
      provider: this.name,
      sourceType: 'csv',
      reliability: this.metadata.reliability,
      query,
      total: matchingRows.length,
      hasMore: matchingRows.length > results.length
    });
  }
}

function matchesQuery(record, query) {
  const country = String(record.importerCountry || '').trim().toUpperCase();
  if (!country || country !== query.country) return false;
  const hsCode = String(record.hsCode || '').replace(/\D/g, '');
  if (query.hsCodes.length) {
    if (hsCode && !query.hsCodes.some((code) => hsCode.startsWith(code) || code.startsWith(hsCode))) return false;
    if (!hsCode && !String(record.productDescription || '').trim()) return false;
  }
  if (query.dateRange && record.shipmentDate) {
    const date = normalizeCalendarDate(record.shipmentDate);
    if (date && query.dateRange.from && date < query.dateRange.from) return false;
    if (date && query.dateRange.to && date > query.dateRange.to) return false;
  }
  return true;
}

function normalizeCalendarDate(value) {
  const match = String(value || '').trim().match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  return match ? `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}` : null;
}

function mapRow(raw, fieldMap, source, rowNumber, defaultCountry) {
  const record = { source, sourceType: 'trade_data', raw: { ...raw } };
  for (const [target, aliases] of Object.entries(defaultAliases)) {
    const configured = fieldMap[target];
    const keys = [configured, ...aliases].filter(Boolean);
    const key = keys.find((candidate) => Object.hasOwn(raw, candidate));
    record[target] = key ? raw[key] : null;
  }
  record.importerCountry ||= defaultCountry;
  record.sourceRecordId ||= `${source}:row:${rowNumber}`;
  return record;
}

function parseCsv(csv) {
  const table = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let index = 0; index < csv.length; index += 1) {
    const character = csv[index];
    if (quoted && character === '"' && csv[index + 1] === '"') {
      field += '"';
      index += 1;
    } else if (character === '"') quoted = !quoted;
    else if (character === ',' && !quoted) {
      row.push(field);
      field = '';
    } else if ((character === '\n' || character === '\r') && !quoted) {
      if (character === '\r' && csv[index + 1] === '\n') index += 1;
      row.push(field);
      if (row.some((value) => value.length)) table.push(row);
      row = [];
      field = '';
    } else field += character;
  }
  row.push(field);
  if (row.some((value) => value.length)) table.push(row);
  const headers = (table.shift() || []).map((value) => value.trim().replace(/^\uFEFF/, ''));
  return table.map((values) => Object.fromEntries(headers.map((header, index) => [header, values[index] ?? ''])));
}
