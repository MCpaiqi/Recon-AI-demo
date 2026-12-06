import { mergeCompanyEvidence } from '../../evidence/evidence-record.js';
import { mergeLegacyTradeHistory } from '../../evidence/legacy-evidence-adapters.js';
import { companyDisambiguator, companyIdentityKey, matchCompanyIdentity, mergeCompanyIdentityProfiles } from './company-identity.js';
import { tradeObservationIdentity } from '../acquisition/trade-observation.js';

export function deduplicateCompanies(companies) {
  const candidates = (Array.isArray(companies) ? companies : []).map((source, index) => {
    const company = normalizeCompany(source);
    const key = JSON.stringify([companyIdentityKey(company), companyDisambiguator(company)]);
    return { company, index, key };
  }).filter(({ company }) => company.companyName).sort((a, b) => a.key.localeCompare(b.key));
  const groups = [];
  for (const { company, index } of candidates) {
    const group = groups.find(({ members }) => {
      const decisions = members.map((member) => matchCompanyIdentity(member, company).decision);
      return decisions.includes('same') && !decisions.includes('different');
    });
    if (group) {
      group.members.push(company);
      group.index = Math.min(group.index, index);
    } else groups.push({ members: [company], index });
  }
  return groups.sort((a, b) => a.index - b.index).map(({ members: [first, ...rest] }) => {
    const company = { ...first };
    for (const member of rest) mergeCompany(company, member);
    return company;
  });
}

function normalizeCompany(source) {
  const companyName = cleanText(source.companyName || source.name);
  const domain = normalizeDomain(source.domain || source.website);
  const country = cleanText(source.country);
  return {
    ...source,
    companyName,
    country,
    domain,
    website: cleanText(source.website) || null,
    email: unique(source.email),
    phone: unique(source.phone),
    whatsapp: unique(source.whatsapp),
    sourceUrls: unique(source.sourceUrls),
    sources: uniqueSources(source.sources),
    aliases: unique([...(source.aliases || []), companyName])
  };
}

function mergeCompany(target, incoming) {
  target.fromCache ||= incoming.fromCache;
  target.identityProfile = mergeCompanyIdentityProfiles(target, incoming);
  Object.assign(target, mergeCompanyEvidence(target, incoming));
  Object.assign(target, mergeLegacyTradeHistory(target, incoming));
  const targetTradeDataStatus = target.tradeDataStatus;
  const incomingTradeDataStatus = incoming.tradeDataStatus;
  target.website ||= incoming.website;
  target.domain ||= incoming.domain;
  target.country ||= incoming.country;
  target.address ||= incoming.address;
  target.city ||= incoming.city;
  target.linkedin ||= incoming.linkedin;
  target.facebook ||= incoming.facebook;
  for (const field of ['email', 'phone', 'whatsapp', 'sourceUrls', 'aliases', 'productKeywords', 'hsCodes', 'evidenceIds', 'suppliers', 'originCountries', 'currencies']) {
    target[field] = unique([...(target[field] || []), ...(incoming[field] || [])]);
  }
  target.sources = uniqueSources([...(target.sources || []), ...(incoming.sources || [])]);
  if (target.tradeObservations || incoming.tradeObservations) {
    target.tradeObservations = mergeTradeObservations(target.tradeObservations, incoming.tradeObservations);
  }
  target.importActivity = Boolean(target.importActivity || incoming.importActivity);
  target.tradeDataStatus = mergeTradeDataStatus(target.tradeDataStatus, incoming.tradeDataStatus);
  target.shipmentCount = mergeTradeMetric(target.shipmentCount, targetTradeDataStatus, incoming.shipmentCount, incomingTradeDataStatus);
  target.supplierCount = mergeTradeMetric(target.supplierCount, targetTradeDataStatus, incoming.supplierCount, incomingTradeDataStatus);
  target.totalValue = mergeTradeMetric(target.totalValue, targetTradeDataStatus, incoming.totalValue, incomingTradeDataStatus);
  if ((target.currencies || []).length > 1) target.totalValue = null;
  target.lastImportDate = latestDate(target.lastImportDate, incoming.lastImportDate);
  if (target.companyType === 'unknown' && incoming.companyType !== 'unknown') target.companyType = incoming.companyType;
  target.evidence = mergeEvidence(target.evidence, incoming.evidence, target);
}

export function mergeTradeObservations(left = [], right = []) {
  const rows = new Map();
  for (const observation of [...left, ...right]) {
    const key = JSON.stringify([tradeObservationIdentity(observation), observation.sourceRecordId ? observation.legacyEvidenceId : null,
      observation.retrievedAt]);
    const previous = rows.get(key);
    rows.set(key, previous ? { ...observation, evidenceIds: unique([...previous.evidenceIds, ...observation.evidenceIds]) } : observation);
  }
  return [...rows.values()];
}

function mergeEvidence(left = {}, right = {}, company = {}) {
  const leftNameConfidence = nullableMax(left.companyNameConfidence);
  const rightNameConfidence = nullableMax(right.companyNameConfidence);
  return {
    ...left,
    ...right,
    productRelevance: Math.max(left.productRelevance || 0, right.productRelevance || 0),
    hsCodeRelevance: Math.max(left.hsCodeRelevance || 0, right.hsCodeRelevance || 0),
    importActivity: Boolean(left.importActivity || right.importActivity),
    shipmentCount: mergeTradeMetric(left.shipmentCount, left.tradeDataStatus, right.shipmentCount, right.tradeDataStatus),
    tradeDataStatus: mergeTradeDataStatus(left.tradeDataStatus, right.tradeDataStatus),
    lastImportDate: latestDate(left.lastImportDate, right.lastImportDate),
    companyType: company.companyType || left.companyType || right.companyType || 'unknown',
    countryMatch: Boolean(left.countryMatch || right.countryMatch),
    indexCountryHint: left.indexCountryHint || right.indexCountryHint || '',
    websiteQuality: Math.max(left.websiteQuality || 0, right.websiteQuality || 0),
    websiteIdentityConfidence: Math.max(left.websiteIdentityConfidence || 0, right.websiteIdentityConfidence || 0),
    companyNameConfidence: nullableMax(leftNameConfidence, rightNameConfidence),
    companyNameSource: (rightNameConfidence ?? -1) > (leftNameConfidence ?? -1)
      ? right.companyNameSource
      : left.companyNameSource || right.companyNameSource,
    contacts: {
      email: company.email || [],
      phone: company.phone || [],
      whatsapp: company.whatsapp || [],
      linkedin: company.linkedin || null
    },
    discoveredAt: latestDate(left.discoveredAt, right.discoveredAt),
    sources: company.sources || [],
    evidenceIds: unique([...(left.evidenceIds || []), ...(right.evidenceIds || []), ...(company.evidenceIds || [])])
  };
}

function latestDate(left, right) {
  const values = [left, right].filter((value) => value && Number.isFinite(Date.parse(value)))
    .sort((a, b) => Date.parse(a) - Date.parse(b));
  return values.at(-1) || null;
}

function normalizeDomain(value) {
  const cleaned = cleanText(value);
  if (!cleaned) return '';
  try {
    const url = new URL(/^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`);
    return url.hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return cleaned.toLowerCase().replace(/^www\./, '').split('/')[0];
  }
}

function cleanText(value) {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
}

function unique(values) {
  return [...new Set((Array.isArray(values) ? values : values ? [values] : []).map(cleanText).filter(Boolean))];
}

function uniqueSources(values) {
  const seen = new Set();
  return (Array.isArray(values) ? values : []).filter((source) => {
    if (!source || typeof source !== 'object') return false;
    const key = `${source.sourceType || ''}|${source.providerSourceType || ''}|${source.provider || ''}|${source.sourceRecordId || ''}|${source.sourceUrl || ''}|${source.query || ''}|${source.evidenceRecordId || ''}`;
    if ((!source.sourceUrl && !source.sourceRecordId && !source.provider && !source.evidenceRecordId) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function nullableMax(...values) {
  const numbers = values.filter((value) => value !== null && value !== undefined && Number.isFinite(Number(value))).map(Number);
  return numbers.length ? Math.max(...numbers) : null;
}

function mergeTradeDataStatus(left, right) {
  const priority = ['confirmed', 'confirmed_zero', 'unknown', 'unavailable', 'mock'];
  return priority.find((status) => left === status || right === status) || left || right || null;
}

function mergeTradeMetric(leftValue, leftStatus, rightValue, rightStatus) {
  if (leftStatus === 'mock' && rightStatus !== 'mock') return rightValue ?? null;
  if (rightStatus === 'mock' && leftStatus !== 'mock') return leftValue ?? null;
  if (leftStatus && !rightStatus) return leftValue ?? null;
  if (rightStatus && !leftStatus) return rightValue ?? null;
  return nullableMax(leftValue, rightValue);
}
