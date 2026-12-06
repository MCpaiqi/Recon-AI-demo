export function createCountryPlugin(config, options = {}) {
  validateConfig(config);
  const repositoryMappings = Array.isArray(options.hsRecords) ? options.hsRecords : [];
  return {
    config: Object.freeze({
      country: config.country,
      countryAliases: [...new Set([config.country, config.name, ...(config.countryAliases || [])])],
      name: config.name,
      primaryLanguage: config.primaryLanguage,
      languages: [...config.languages],
      currency: config.currency,
      hsDigits: config.hsDigits,
      searchDomainSuffix: config.searchDomainSuffix || '',
      cities: [...(config.cities || [])],
      companySuffixes: [...(config.companySuffixes || [])],
      buyerRoles: config.buyerRoles || {},
      adjacentBuyerRoles: config.adjacentBuyerRoles || {},
      hsDataset: config.hsDataset ? { ...config.hsDataset } : null
    }),
    mapHsCandidates(globalCandidates, options = {}) {
      const resolution = options.resolution || legacyResolution(globalCandidates, {
        ...options,
        countryMappings: [...(options.countryMappings || []), ...repositoryMappings]
      }, config);
      const globals = new Map(globalCandidates.map((candidate) => [candidate.code, candidate]));
      const results = resolution.countryHsCandidates.map((candidate) => {
        const globalHsCode = globals.get(candidate.globalHs6);
        const countryHsCode = {
          code: candidate.countryHsCode,
          level: `HS${candidate.countryHsCode.length}`,
          country: config.country,
          description: candidate.description || globalHsCode?.description || '',
          confidence: candidate.confidence,
          reason: candidate.reason,
          source: candidate.source,
          sourceUrl: candidate.sourceUrl || null,
          authoritative: Boolean(candidate.authoritative),
          matchType: candidate.matchType,
          evidenceIds: [...candidate.evidenceIds]
        };
        return reviewCandidate({
          globalHsCode,
          countryHsCode,
          confidence: candidate.confidence,
          reason: `${globalHsCode?.reason || ''} ${candidate.reason} Final tariff classification requires manual confirmation.`.trim(),
          evidenceIds: [...candidate.evidenceIds]
        });
      });
      for (const unresolved of resolution.unresolvedGlobalHs || []) {
        const globalHsCode = globals.get(unresolved.globalHs6);
        if (!globalHsCode) continue;
        results.push(reviewCandidate({
          globalHsCode,
          countryHsCode: null,
          confidence: globalHsCode.confidence * 0.5,
          reason: `${globalHsCode.reason} ${unresolved.reason}; manual classification is required.`,
          evidenceIds: [...(globalHsCode.evidenceIds || [])]
        }));
      }
      return results;
    }
  };
}

function legacyResolution(globalCandidates, options, config) {
  const mappings = [...(options.countryMappings || [])];
  const supplied = digits(options.suppliedHsCode);
  if (supplied.length === config.hsDigits) {
    const globalHs6 = globalCandidates.find((candidate) => supplied.startsWith(candidate.code))?.code;
    if (globalHs6) mappings.unshift({
      globalHs6,
      countryHsCode: supplied,
      description: 'User supplied country tariff code',
      confidence: 0.5,
      reason: 'Provided by the user and requires official tariff verification.',
      source: 'user_input',
      authoritative: false,
      matchType: 'fallback'
    });
  }
  const countryHsCandidates = [];
  const unresolvedGlobalHs = [];
  for (const globalCandidate of globalCandidates) {
    const matching = mappings.filter((mapping) => digits(mapping.globalHs6 || mapping.globalHsCode).slice(0, 6) === globalCandidate.code);
    if (!matching.length) {
      unresolvedGlobalHs.push({ globalHs6: globalCandidate.code, reason: 'No country-level HS mapping found', requiresReview: true });
      continue;
    }
    for (const mapping of matching) {
      const countryHsCode = digits(mapping.countryHsCode || mapping.code);
      if (countryHsCode.length !== config.hsDigits || !countryHsCode.startsWith(globalCandidate.code)) continue;
      countryHsCandidates.push({
        globalHs6: globalCandidate.code,
        countryHsCode,
        description: mapping.description || globalCandidate.description,
        confidence: Math.min(globalCandidate.confidence, normalizeConfidence(mapping.confidence, 0.7)),
        matchType: mapping.matchType || 'exact',
        reason: mapping.reason || `Mapped from global HS6 ${globalCandidate.code}.`,
        evidenceIds: [...(mapping.evidenceIds || [])],
        source: mapping.source || 'country_hs_provider',
        sourceUrl: mapping.sourceUrl || '',
        authoritative: Boolean(mapping.authoritative)
      });
    }
  }
  return { countryHsCandidates, unresolvedGlobalHs };
}

function reviewCandidate(value) {
  return {
    ...value,
    reviewStatus: 'proposed',
    reviewedAt: null,
    reviewedBy: null
  };
}

function validateConfig(config) {
  if (!config?.country || !config?.name || !config?.primaryLanguage) throw new Error('Invalid country configuration');
  if (!Array.isArray(config.languages) || !config.languages.includes(config.primaryLanguage)) throw new Error('Country primary language must be listed in languages');
}

function normalizeConfidence(value, fallback = 0) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(0, Math.min(1, number > 1 ? number / 100 : number));
}

function digits(value) {
  return String(value || '').replace(/\D/g, '');
}
