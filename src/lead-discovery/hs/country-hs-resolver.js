import { createHsEvidence, evidenceReliability } from './hs-evidence.js';

export function createCountryHsResolver({ repository, now } = {}) {
  if (!repository?.findByHs6) throw new Error('Country HS Resolver requires an HS Repository');
  return {
    async resolve(input) {
      return resolveCountryHs({ ...input, repository, now });
    }
  };
}

async function resolveCountryHs({ country, hsCandidates, productConcept, repository, now, countryMappings = [], suppliedHsCode, countryHsDigits }) {
  const countryCode = cleanText(country).toUpperCase();
  const globalHsCandidates = normalizeGlobalCandidates(hsCandidates);
  const metadata = repository.getDatasetMetadata?.(countryCode);
  const hsDigits = Number(countryHsDigits || metadata?.hsDigits) || 0;
  const evidence = [];
  const countryHsCandidates = [];
  const unresolvedGlobalHs = [];

  for (const globalCandidate of globalHsCandidates) {
    const repositoryMatches = await findRepositoryMatches({
      repository,
      country: countryCode,
      globalCandidate,
      productConcept
    });
    const providerMatches = normalizeMappings(countryMappings, globalCandidate.code, hsDigits);
    const suppliedMatches = normalizeSuppliedMapping(suppliedHsCode, globalCandidate.code, hsDigits);
    const mappingGroups = groupMappings([...providerMatches, ...suppliedMatches, ...repositoryMatches]);
    if (!mappingGroups.length) {
      unresolvedGlobalHs.push({
        globalHs6: globalCandidate.code,
        reason: 'No country-level HS mapping found',
        requiresReview: true
      });
      continue;
    }

    for (const mappings of mappingGroups) {
      const mapping = selectPrimaryMapping(mappings);
      const mappingEvidence = mappings.map((item) => createMappingEvidence(item, countryCode, now));
      evidence.push(...mappingEvidence);
      const descriptionSimilarity = similarity(productText(productConcept), mapping.description);
      const keywordMatch = similarity(productText(productConcept), (mapping.keywords || []).join(' '));
      const confidence = calculateResolutionConfidence({
        globalConfidence: globalCandidate.confidence,
        mappingConfidence: mapping.confidence,
        descriptionSimilarity,
        keywordMatch,
        evidenceReliability: Math.max(0, ...mappingEvidence.map(evidenceReliability))
      });
      countryHsCandidates.push({
        globalHs6: globalCandidate.code,
        countryHsCode: mapping.countryHsCode,
        description: mapping.description,
        confidence,
        matchType: mapping.matchType || 'exact',
        reason: resolutionReason(globalCandidate, mapping, { descriptionSimilarity, keywordMatch }),
        evidenceIds: uniqueStrings([...(globalCandidate.evidenceIds || []), ...mappingEvidence.map((item) => item.id)]),
        source: mapping.source,
        sourceUrl: mapping.sourceUrl || '',
        authoritative: isAuthoritativeMapping(mapping)
      });
    }
  }

  countryHsCandidates.sort((left, right) => Number(right.authoritative) - Number(left.authoritative)
    || right.confidence - left.confidence
    || left.countryHsCode.localeCompare(right.countryHsCode));
  const status = countryHsCandidates.length
    ? unresolvedGlobalHs.length ? 'partial' : 'resolved'
    : 'unresolved';
  return {
    status,
    country: countryCode,
    globalHs6: globalHsCandidates.length === 1 ? globalHsCandidates[0].code : null,
    globalHsCandidates,
    countryHsCandidates,
    unresolvedGlobalHs,
    reason: status === 'unresolved'
      ? 'No country-level HS mapping found'
      : status === 'partial'
        ? 'Some global HS candidates have no country-level mapping'
        : 'Country-level HS candidates found',
    requiresReview: status !== 'resolved' || countryHsCandidates.some((candidate) => !candidate.authoritative),
    evidence
  };
}

async function findRepositoryMatches({ repository, country, globalCandidate, productConcept }) {
  const exact = await repository.findByHs6(country, globalCandidate.code);
  if (exact.length) return exact.map((mapping) => ({ ...mapping, matchType: 'exact' }));
  const descriptionText = [globalCandidate.description, productText(productConcept)].filter(Boolean).join(' ');
  const description = repository.searchByDescription
    ? await repository.searchByDescription(country, descriptionText)
    : [];
  const descriptionMatches = defensibleSearchMatches(description, globalCandidate.code, 'description');
  if (descriptionMatches.length) return descriptionMatches;
  const keywords = tokens(descriptionText);
  const keyword = repository.searchByKeywords
    ? await repository.searchByKeywords(country, keywords)
    : [];
  return defensibleSearchMatches(keyword, globalCandidate.code, 'semantic');
}

function defensibleSearchMatches(values, globalHs6, matchType) {
  return (Array.isArray(values) ? values : []).filter((mapping) =>
    mapping.globalHs6 === globalHs6
    && mapping.countryHsCode?.startsWith(globalHs6)
    && normalizeConfidence(mapping.matchScore) >= 0.4
  ).map((mapping) => ({ ...mapping, matchType }));
}

export function calculateResolutionConfidence({ globalConfidence, mappingConfidence, descriptionSimilarity, keywordMatch, evidenceReliability: reliability }) {
  const weighted = normalizeConfidence(globalConfidence) * 0.45
    + normalizeConfidence(mappingConfidence) * 0.3
    + normalizeConfidence(descriptionSimilarity) * 0.08
    + normalizeConfidence(keywordMatch) * 0.02
    + normalizeConfidence(reliability) * 0.15;
  return Number(Math.max(0, Math.min(normalizeConfidence(globalConfidence), weighted)).toFixed(4));
}

function createMappingEvidence(mapping, country, now) {
  const type = mapping.source === 'user_input'
    ? 'manual'
    : mapping.evidenceType === 'tariff_database' && isHttpUrl(mapping.sourceUrl)
      ? 'tariff_database'
      : 'country_mapping';
  return createHsEvidence({
    type,
    source: mapping.source || `${country}_country_hs_mapping`,
    sourceUrl: mapping.sourceUrl,
    description: mapping.reason || mapping.description,
    confidence: mapping.confidence
  }, { now });
}

function isHttpUrl(value) {
  try {
    return ['http:', 'https:'].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

function isAuthoritativeMapping(mapping) {
  const source = cleanText(mapping?.source);
  if (!mapping?.authoritative || !source || source === 'country_hs_provider') return false;
  return mapping.evidenceType !== 'tariff_database' || isHttpUrl(mapping.sourceUrl);
}

function normalizeGlobalCandidates(value) {
  return (Array.isArray(value) ? value : []).map((candidate) => {
    const code = digits(candidate?.code).slice(0, 6);
    if (code.length !== 6) return null;
    return {
      ...candidate,
      code,
      level: 'HS6',
      confidence: normalizeConfidence(candidate?.confidence),
      description: cleanText(candidate?.description),
      reason: cleanText(candidate?.reason),
      evidenceIds: uniqueStrings(candidate?.evidenceIds)
    };
  }).filter(Boolean);
}

function normalizeMappings(values, globalHs6, hsDigits) {
  return (Array.isArray(values) ? values : []).map((value) => {
    const mappingGlobalHs6 = digits(value?.globalHs6 || value?.globalHsCode).slice(0, 6);
    const countryHsCode = digits(value?.countryHsCode || value?.code);
    if (mappingGlobalHs6 !== globalHs6 || (hsDigits && countryHsCode.length !== hsDigits) || !countryHsCode.startsWith(globalHs6)) return null;
    return {
      globalHs6,
      countryHsCode,
      description: cleanText(value?.description),
      keywords: uniqueStrings(value?.keywords),
      confidence: normalizeConfidence(value?.confidence),
      reason: cleanText(value?.reason),
      source: cleanText(value?.source) || 'country_hs_provider',
      sourceUrl: cleanText(value?.sourceUrl),
      authoritative: Boolean(value?.authoritative),
      matchType: cleanText(value?.matchType) || 'exact',
      evidenceType: value?.evidenceType
    };
  }).filter(Boolean);
}

function normalizeSuppliedMapping(value, globalHs6, hsDigits) {
  const code = digits(value);
  if (!hsDigits || code.length !== hsDigits || !code.startsWith(globalHs6)) return [];
  return [{
    globalHs6,
    countryHsCode: code,
    description: 'User supplied country tariff code',
    keywords: [],
    confidence: 0.5,
    reason: 'Provided by the user and requires official tariff verification.',
    source: 'user_input',
    sourceUrl: '',
    authoritative: false,
    matchType: 'fallback',
    evidenceType: 'manual'
  }];
}

function groupMappings(values) {
  const mappings = new Map();
  for (const value of values) {
    const key = `${value.globalHs6}:${value.countryHsCode}`;
    if (!mappings.has(key)) mappings.set(key, []);
    mappings.get(key).push(value);
  }
  return [...mappings.values()];
}

function selectPrimaryMapping(mappings) {
  return [...mappings].sort((left, right) => Number(right.authoritative) - Number(left.authoritative)
    || Number(Boolean(right.sourceUrl)) - Number(Boolean(left.sourceUrl))
    || normalizeConfidence(right.confidence) - normalizeConfidence(left.confidence)
    || cleanText(left.source).localeCompare(cleanText(right.source)))[0];
}

function resolutionReason(globalCandidate, mapping, scores) {
  const basis = mapping.reason || `Mapped from global HS6 ${globalCandidate.code}.`;
  return `${basis} Confidence combines global classification, country mapping, description similarity (${scores.descriptionSimilarity.toFixed(2)}), keyword match (${scores.keywordMatch.toFixed(2)}), and evidence reliability.`;
}

function productText(productConcept) {
  return [
    productConcept?.originalName,
    productConcept?.description,
    productConcept?.category,
    ...(productConcept?.material || []),
    ...(productConcept?.application || []),
    ...(productConcept?.specifications || []),
    ...(productConcept?.synonyms || [])
  ].filter(Boolean).join(' ');
}

function similarity(left, right) {
  const leftTokens = [...new Set(tokens(left))];
  const rightTokens = new Set(tokens(right));
  if (!leftTokens.length || !rightTokens.size) return 0;
  return leftTokens.filter((token) => rightTokens.has(token)).length / new Set(leftTokens).size;
}

function tokens(value) {
  return cleanText(value).normalize('NFKD').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((token) => token.length > 1);
}

function uniqueStrings(value) {
  return [...new Set((Array.isArray(value) ? value : []).map(cleanText).filter(Boolean))];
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
