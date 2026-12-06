const companyTypeScores = {
  importer: 10,
  distributor: 9,
  supplier: 8,
  wholesaler: 8,
  trading_company: 8,
  system_integrator: 7,
  automation_company: 7,
  manufacturer: 6,
  contractor: 6,
  retailer: 5,
  unknown: 0
};

const sourceScores = {
  trade_data: 5,
  company_website: 4,
  b2b_directory: 3,
  search_engine: 2
};

export function scoreLead(evidence, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date();
  const scoreBreakdown = {
    productRelevance: weightedRatio(evidence.productRelevance, 25),
    hsCodeRelevance: weightedRatio(evidence.hsCodeRelevance, 15),
    importActivity: scoreImportActivity(evidence, now),
    companyType: companyTypeScores[evidence.companyType] ?? 0,
    countryMatch: evidence.countryMatch ? 10 : 0,
    websiteQuality: weightedRatio(evidence.websiteQuality, 5),
    contactAvailability: scoreContacts(evidence.contacts),
    recency: scoreRecency(evidence.discoveredAt, now, 5),
    sourceReliability: scoreSources(evidence.sources)
  };
  const leadScore = Object.values(scoreBreakdown).reduce((sum, score) => sum + score, 0);
  return {
    leadScore,
    tier: leadTier(leadScore),
    scoreBreakdown
  };
}

function scoreImportActivity(evidence, now) {
  if (!evidence.importActivity) return 0;
  const shipmentScore = Math.min(3, Math.ceil(Math.max(0, Number(evidence.shipmentCount) || 0) / 10));
  const dateScore = scoreRecency(evidence.lastImportDate, now, 2);
  return 15 + shipmentScore + dateScore;
}

function scoreContacts(contacts = {}) {
  let score = 0;
  if (hasValues(contacts.email)) score += 2;
  if (hasValues(contacts.phone)) score += 1;
  if (hasValues(contacts.whatsapp)) score += 1;
  if (contacts.linkedin) score += 1;
  return Math.min(5, score);
}

function scoreSources(sources) {
  return Math.max(0, ...(Array.isArray(sources) ? sources : []).map((source) => sourceScores[source?.sourceType] || 0));
}

function scoreRecency(value, now, maximum) {
  const date = new Date(value || '');
  if (Number.isNaN(date.getTime())) return 0;
  const ageDays = Math.max(0, (now.getTime() - date.getTime()) / 86400000);
  if (ageDays <= 90) return maximum;
  if (ageDays <= 365) return Math.ceil(maximum * 0.6);
  return 0;
}

function weightedRatio(value, weight) {
  const number = Number(value);
  const ratio = Number.isFinite(number) ? Math.max(0, Math.min(1, number > 1 ? number / 100 : number)) : 0;
  return Math.round(ratio * weight);
}

function hasValues(value) {
  return Array.isArray(value) ? value.length > 0 : Boolean(value);
}

function leadTier(score) {
  if (score >= 90) return 'high_value';
  if (score >= 75) return 'strong';
  if (score >= 60) return 'standard';
  if (score >= 40) return 'low_relevance';
  return 'filtered';
}
