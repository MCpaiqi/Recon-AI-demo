import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const defaultCountriesDirectory = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'countries');

export async function createHsRepository(options = {}) {
  const repository = new HsRepository(options);
  await repository.load();
  return repository;
}

export class HsRepository {
  constructor({ countriesDirectory = defaultCountriesDirectory, datasets } = {}) {
    this.countriesDirectory = path.resolve(countriesDirectory);
    this.suppliedDatasets = datasets || null;
    this.datasets = new Map();
  }

  async load() {
    const datasets = this.suppliedDatasets || await loadConfiguredDatasets(this.countriesDirectory);
    for (const dataset of Array.isArray(datasets) ? datasets : []) {
      const normalized = normalizeDataset(dataset);
      if (normalized) this.datasets.set(normalized.country, normalized);
    }
    return this;
  }

  async findByHs6(country, hs6) {
    const code = digits(hs6).slice(0, 6);
    if (code.length !== 6) return [];
    return this.records(country).filter((record) => record.globalHs6 === code).map(cloneRecord);
  }

  async findByCountryHsCode(country, code) {
    const normalizedCode = digits(code);
    if (!normalizedCode) return [];
    return this.records(country).filter((record) => record.countryHsCode === normalizedCode).map(cloneRecord);
  }

  async searchByDescription(country, text) {
    const queryTokens = tokens(text);
    if (!queryTokens.length) return [];
    return rankRecords(this.records(country), (record) => tokenSimilarity(queryTokens, tokens(record.description)));
  }

  async searchByKeywords(country, keywords) {
    const queryTokens = tokens(Array.isArray(keywords) ? keywords.join(' ') : keywords);
    if (!queryTokens.length) return [];
    return rankRecords(this.records(country), (record) => tokenSimilarity(queryTokens, tokens(record.keywords.join(' '))));
  }

  getDatasetMetadata(country) {
    const dataset = this.datasets.get(normalizeCountry(country));
    return dataset ? structuredClone(dataset.metadata) : null;
  }

  getCountryRecords(country) {
    return this.records(country).map(cloneRecord);
  }

  records(country) {
    return this.datasets.get(normalizeCountry(country))?.records || [];
  }
}

async function loadConfiguredDatasets(countriesDirectory) {
  const entries = await fs.readdir(countriesDirectory, { withFileTypes: true });
  const datasets = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const countryDirectory = path.join(countriesDirectory, entry.name);
    try {
      const config = JSON.parse(await fs.readFile(path.join(countryDirectory, 'config.json'), 'utf8'));
      if (!config.hsDataset?.file) continue;
      const dataset = JSON.parse(await fs.readFile(path.resolve(countryDirectory, config.hsDataset.file), 'utf8'));
      datasets.push(dataset);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return datasets;
}

function normalizeDataset(value) {
  const country = normalizeCountry(value?.country);
  if (!country) return null;
  const metadata = {
    country,
    hsDigits: Number(value?.hsDigits) || 0,
    datasetType: cleanText(value?.datasetType) || 'reference',
    complete: Boolean(value?.complete),
    authoritative: Boolean(value?.authoritative),
    source: cleanText(value?.source) || `${country.toLowerCase()}_hs_reference_data`,
    sourceUrl: cleanText(value?.sourceUrl),
    description: cleanText(value?.description)
  };
  const records = (Array.isArray(value?.records) ? value.records : [])
    .map((record) => normalizeRecord(record, metadata))
    .filter(Boolean);
  return { country, metadata, records };
}

function normalizeRecord(value, metadata) {
  const globalHs6 = digits(value?.globalHs6).slice(0, 6);
  const countryHsCode = digits(value?.countryHsCode);
  if (globalHs6.length !== 6 || countryHsCode.length !== metadata.hsDigits || !countryHsCode.startsWith(globalHs6)) return null;
  return {
    globalHs6,
    countryHsCode,
    description: cleanText(value?.description),
    keywords: uniqueStrings(value?.keywords),
    confidence: normalizeConfidence(value?.confidence),
    reason: cleanText(value?.reason),
    source: cleanText(value?.source) || metadata.source,
    sourceUrl: cleanText(value?.sourceUrl) || metadata.sourceUrl,
    authoritative: Boolean(value?.authoritative ?? metadata.authoritative),
    datasetType: metadata.datasetType
  };
}

function rankRecords(records, score) {
  return records.map((record) => ({ record, score: score(record) }))
    .filter((item) => item.score > 0)
    .sort((left, right) => right.score - left.score || left.record.countryHsCode.localeCompare(right.record.countryHsCode))
    .map((item) => ({ ...cloneRecord(item.record), matchScore: item.score }));
}

function tokenSimilarity(left, right) {
  if (!left.length || !right.length) return 0;
  const rightSet = new Set(right);
  return left.filter((token) => rightSet.has(token)).length / new Set(left).size;
}

function tokens(value) {
  return [...new Set(cleanText(String(value || '')).normalize('NFKD').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((token) => token.length > 1))];
}

function cloneRecord(value) {
  return structuredClone(value);
}

function uniqueStrings(value) {
  return [...new Set((Array.isArray(value) ? value : []).map(cleanText).filter(Boolean))];
}

function normalizeCountry(value) {
  return cleanText(value).toUpperCase();
}

function normalizeConfidence(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.max(0, Math.min(1, number > 1 ? number / 100 : number));
}

function digits(value) {
  return String(value || '').replace(/\D/g, '');
}

function cleanText(value) {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
}
