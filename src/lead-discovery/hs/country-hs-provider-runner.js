import { waitForSignal } from '../../providers/operation-context.js';

export async function runCountryHsProviders({ providers, country, globalCandidates, suppliedHsCode, budget }) {
  const mappings = [];
  const warnings = [];
  for (const provider of Array.isArray(providers) ? providers : []) {
    if (budget?.stopReason()) {
      budget.noteStop(budget.stopReason());
      break;
    }
    try {
      const invoke = () => provider.mapHsCodes({
        country: country.country,
        hsDigits: country.hsDigits,
        globalHsCandidates: globalCandidates,
        suppliedHsCode: suppliedHsCode || null
      }, budget?.context);
      const result = await (provider.honorsDiscoverySignal ? invoke() : waitForSignal(budget?.signal, invoke));
      const values = Array.isArray(result) ? result : result?.mappings;
      for (const value of Array.isArray(values) ? values : []) {
        const mapping = normalizeMapping(value, provider, country);
        if (mapping) mappings.push(mapping);
      }
    } catch (error) {
      if (budget?.stopReason()) {
        budget.noteStop(budget.stopReason());
        break;
      }
      warnings.push({
        code: 'COUNTRY_HS_PROVIDER_ERROR',
        provider: provider.name || provider.constructor?.name || 'country_hs_provider',
        message: 'Country HS Provider failed.'
      });
    }
  }
  return { mappings, warnings };
}

function normalizeMapping(value, provider, country) {
  const globalHs6 = digits(value?.globalHs6 || value?.globalHsCode).slice(0, 6);
  const countryHsCode = digits(value?.countryHsCode || value?.code);
  if (globalHs6.length !== 6 || countryHsCode.length !== country.hsDigits || !countryHsCode.startsWith(globalHs6)) return null;
  return {
    globalHs6,
    countryHsCode,
    description: cleanText(value.description),
    confidence: normalizeConfidence(value.confidence),
    reason: cleanText(value.reason) || `Mapped by ${provider.name || 'Country HS Provider'}; final tariff classification requires review.`,
    source: cleanText(value.source) || provider.name || 'country_hs_provider',
    sourceUrl: cleanText(value.sourceUrl),
    sourceRecordId: cleanText(value.sourceRecordId) || null,
    retrievedAt: cleanText(value.retrievedAt) || null,
    publishedAt: cleanText(value.publishedAt) || null,
    authoritative: Boolean(value.authoritative ?? provider.authoritative),
    evidenceType: cleanText(value.evidenceType || provider.evidenceType)
  };
}

function normalizeConfidence(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0.7;
  return Math.max(0, Math.min(1, number > 1 ? number / 100 : number));
}

function digits(value) {
  return String(value || '').replace(/\D/g, '');
}

function cleanText(value) {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
}
