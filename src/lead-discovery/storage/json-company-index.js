import fs from 'node:fs/promises';
import path from 'node:path';
import { mergeCompanyEvidence } from '../../evidence/evidence-record.js';
import { mergeLegacyTradeHistory } from '../../evidence/legacy-evidence-adapters.js';
import { matchCompanyIdentity, mergeCompanyIdentityProfiles } from '../company/company-identity.js';
import { mergeTradeObservations } from '../company/company-deduplicator.js';
import { countryKey } from '../company/country-scope.js';
import { isolateIndexedCompany, latestEvidenceTime } from './indexed-company.js';

const writesByFile = new Map();

export class JsonCompanyIndex {
  constructor({ file, limit = 5000 } = {}) {
    if (!file) throw new Error('JsonCompanyIndex requires a file path');
    this.file = path.resolve(file);
    this.limit = Math.max(100, Number(limit) || 5000);
  }

  async findCandidates({ country, countryCode, countryAliases, productTerms = [], hsCodes = [], companyTypes = [], limit = 50, evidenceOrigin } = {}) {
    const store = await this.#read();
    const own = store.namespaces[indexNamespace(evidenceOrigin)] || [];
    const legacy = store.companies.flatMap((record) => isolateIndexedCompany(record, evidenceOrigin) || [])
      .filter((record) => identityMatches(own, record).length !== 1);
    const records = [...own.flatMap((record) => isolateIndexedCompany(record, evidenceOrigin) || []), ...legacy];
    const target = { country: countryCode || country, name: country, countryAliases };
    const requestedTokens = tokens(productTerms);
    const requestedHsCodes = new Set(hsCodes.map(digits).filter(Boolean));
    const requestedTypes = new Set(companyTypes.map(comparable).filter(Boolean));
    const ranked = records.map((record) => ({ record, score: relevanceScore(record, {
      target,
      requestedTokens,
      requestedHsCodes,
      requestedTypes
    }) })).filter((item) => item.score > 0).sort((left, right) => right.score - left.score);
    const lastAccessedAt = new Date().toISOString();
    return ranked.slice(0, Math.max(1, Number(limit) || 50)).map(({ record }) => {
      const source = {
        sourceType: 'company_index',
        sourceUrl: record.website || record.sourceUrls?.[0] || `company-index:${record.id}`,
        provider: 'local_company_index'
      };
      const sources = (record.sources || []).filter((item) => item.sourceType !== 'company_index');
      const evidence = record.evidence || {};
      const evidenceSources = (evidence.sources || sources).filter((item) => item.sourceType !== 'company_index');
      const oldCacheTime = [...(record.sources || []), ...(evidence.sources || [])].some((item) =>
        item.sourceType === 'company_index' && item.discoveredAt);
      return {
        ...structuredClone(record),
        fromCache: true,
        lastAccessedAt,
        sources: uniqueSources([...sources, source]),
        evidence: {
          ...evidence,
          discoveredAt: oldCacheTime ? latestEvidenceTime([...evidenceSources.map((item) => item.retrievedAt || item.discoveredAt),
            ...(record.evidenceRecords || []).map(({ retrievedAt }) => retrievedAt)]) : evidence.discoveredAt ?? null,
          sources: evidenceSources
        }
      };
    });
  }

  async upsert(companies, context = {}) {
    const values = Array.isArray(companies) ? companies.filter((company) => company?.companyName) : [];
    if (!values.length) return;
    const namespace = indexNamespace(context.evidenceOrigin);
    const pending = writesByFile.get(this.file) || Promise.resolve();
    const write = pending.catch(() => {}).then(async () => {
      const store = await this.#read();
      const records = store.namespaces[namespace] || [];
      const indexedAt = new Date().toISOString();
      for (const value of values) {
        const company = isolateIndexedCompany(value, context.evidenceOrigin);
        if (!company) continue;
        const prepared = {
          ...structuredClone(company),
          indexedAt: company.indexedAt || indexedAt,
          lastSeenAt: company.evidence?.discoveredAt || company.lastSeenAt || null,
          recallTerms: uniqueStrings([
            ...(company.recallTerms || []),
            ...(context.productTerms || [])
          ]),
          recallHsCodes: uniqueStrings([...(company.recallHsCodes || []), ...(context.hsCodes || [])])
        };
        const matches = identityMatches(records, prepared);
        if (matches.length !== 1) records.push(prepared);
        else {
          const [previous] = matches;
          records[records.indexOf(previous)] = mergeCompany(previous, { ...prepared, id: prepared.id || previous.id });
        }
      }
      const next = records
        .sort((left, right) => String(right.lastSeenAt || '').localeCompare(String(left.lastSeenAt || '')))
        .slice(0, this.limit);
      store.namespaces[namespace] = next;
      await this.#write(store);
    });
    writesByFile.set(this.file, write);
    try { await write; }
    finally { if (writesByFile.get(this.file) === write) writesByFile.delete(this.file); }
  }

  async #read() {
    try {
      const parsed = JSON.parse(await fs.readFile(this.file, 'utf8'));
      return { companies: Array.isArray(parsed?.companies) ? parsed.companies : [],
        namespaces: parsed?.version === 2 ? parsed.namespaces || {} : {} };
    } catch (error) {
      if (error.code === 'ENOENT') return { companies: [], namespaces: {} };
      throw error;
    }
  }

  async #write(store) {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const temporaryFile = `${this.file}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(temporaryFile, `${JSON.stringify({ version: 2, ...store }, null, 2)}\n`, 'utf8');
    await fs.rename(temporaryFile, this.file);
  }
}

function indexNamespace(origin) {
  return ['live', 'fixture'].includes(origin) ? origin : 'unspecified';
}

function identityMatches(records, company) {
  return records.filter((record) => (!company.id || record.id === company.id)
    && matchCompanyIdentity(record, company).decision === 'same');
}

function relevanceScore(record, { target, requestedTokens, requestedHsCodes, requestedTypes }) {
  const facts = record.facts || [];
  const ids = new Set((record.evidenceRecords || []).map(({ id }) => id));
  const values = (fields) => facts.filter(({ field, status, evidenceIds }) => fields.includes(field)
    && status === 'supported' && evidenceIds?.some((id) => ids.has(id))).map(({ value }) => value);
  const geography = values(['country', 'officeCountry', 'officeOperatingCountry', 'importerCountry', 'exportMarket', 'serviceMarket']);
  const recordCountries = geography.length ? geography
    : [record.country, record.countryCode, record.recallCountry, record.evidence?.indexCountryHint];
  const wanted = countryKey(target.country, target);
  if (wanted && !recordCountries.some((country) => countryKey(country, target) === wanted)) return 0;
  const recordTokens = tokens([...(record.recallTerms || []), ...(record.indexTerms || []),
    ...(record.productKeywords || []), ...values(['productMention'])]);
  const tokenOverlap = [...requestedTokens].filter((token) => recordTokens.has(token)).length;
  const hsMatch = [...(record.recallHsCodes || []), ...(record.indexedHsCodes || []), ...values(['tradeHsCode'])]
    .map(digits).some((code) => requestedHsCodes.has(code));
  const typeMatch = requestedTypes.has(comparable(record.companyType));
  if (requestedTokens.size && tokenOverlap === 0 && !hsMatch) return 0;
  return 1 + tokenOverlap * 5 + (hsMatch ? 20 : 0) + (typeMatch ? 5 : 0);
}

function mergeCompany(existing, incoming) {
  return {
    ...existing,
    ...incoming,
    ...mergeCompanyEvidence(existing, incoming),
    ...mergeLegacyTradeHistory(existing, incoming),
    identityProfile: mergeCompanyIdentityProfiles(existing, incoming),
    tradeObservations: mergeTradeObservations(existing.tradeObservations, incoming.tradeObservations),
    email: uniqueStrings([...(existing.email || []), ...(incoming.email || [])]),
    phone: uniqueStrings([...(existing.phone || []), ...(incoming.phone || [])]),
    whatsapp: uniqueStrings([...(existing.whatsapp || []), ...(incoming.whatsapp || [])]),
    sourceUrls: uniqueStrings([...(existing.sourceUrls || []), ...(incoming.sourceUrls || [])]),
    productKeywords: uniqueStrings([...(existing.productKeywords || []), ...(incoming.productKeywords || [])]),
    hsCodes: uniqueStrings([...(existing.hsCodes || []), ...(incoming.hsCodes || [])]),
    evidenceIds: uniqueStrings([...(existing.evidenceIds || []), ...(incoming.evidenceIds || [])]),
    indexTerms: uniqueStrings([...(existing.indexTerms || []), ...(incoming.indexTerms || [])]),
    indexedHsCodes: uniqueStrings([...(existing.indexedHsCodes || []), ...(incoming.indexedHsCodes || [])]),
    recallTerms: uniqueStrings([...(existing.recallTerms || []), ...(incoming.recallTerms || [])]),
    recallHsCodes: uniqueStrings([...(existing.recallHsCodes || []), ...(incoming.recallHsCodes || [])]),
    sources: uniqueSources([...(existing.sources || []), ...(incoming.sources || [])]),
    evidence: {
      ...(existing.evidence || {}),
      ...(incoming.evidence || {}),
      discoveredAt: latestEvidenceTime([existing.evidence?.discoveredAt, incoming.evidence?.discoveredAt]),
      sources: uniqueSources([...(existing.evidence?.sources || []), ...(incoming.evidence?.sources || [])])
    }
  };
}

function tokens(values) {
  return new Set((Array.isArray(values) ? values : [values])
    .flatMap((value) => comparable(value).split(/[^\p{L}\p{N}]+/u))
    .filter((value) => value.length > 2));
}

function comparable(value) {
  return String(value || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

function digits(value) {
  return String(value || '').replace(/\D/g, '');
}

function uniqueStrings(values) {
  return [...new Set(values.filter(Boolean))];
}

function uniqueSources(values) {
  const seen = new Set();
  return values.filter((source) => {
    if (!(source?.sourceUrl || source?.evidenceRecordId || (source?.provider && source?.sourceRecordId))) return false;
    const key = JSON.stringify([source.sourceType, source.providerSourceType, source.provider, source.sourceUrl,
      source.query, source.evidenceRecordId, source.sourceRecordId]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
