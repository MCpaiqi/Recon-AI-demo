import { companyIdentityProfile } from './company-identity.js';

export function isQualifiedCompanyCandidate(company) {
  const scope = company?.scopeAssessment;
  return Boolean(scope?.eligibleForVerified && scope.identity.status === 'supported'
    && scope.country.status === 'matched' && scope.product.status === 'matched');
}

export function qualificationTierForCompany(company) {
  if (isQualifiedCompanyCandidate(company)) return 'verified';
  const evidence = company?.evidence || {};
  const hasBusinessRole = company?.companyType && company.companyType !== 'unknown';
  const hasPublicContact = Boolean(company?.email?.length || company?.phone?.length || company?.whatsapp?.length || company?.linkedin);
  const hasBusinessEvidence = hasBusinessRole || company?.importActivity || (hasPublicContact && evidence.hsCodeRelevance > 0);
  const hasProductEvidence = evidence.productRelevance > 0 || evidence.hsCodeRelevance > 0 || company?.importActivity;
  const hasCredibleName = (evidence.companyNameConfidence ?? 1) >= 0.5;
  const scope = company?.scopeAssessment;
  const possibleCountry = scope?.country.status === 'matched'
    || (scope?.country.status === 'unknown' && evidence.countryHint);
  const possibleProduct = scope?.product.status === 'matched'
    || (scope?.product.status === 'unknown' && (hasProductEvidence || evidence.productHint));
  return hasCredibleName && possibleCountry && hasBusinessEvidence && possibleProduct ? 'probable' : 'exploratory';
}

export function isPlausibleCompanyCandidate(company) {
  const evidence = company?.evidence || {};
  const sourceTypes = new Set((company?.sources || []).map((source) => source.sourceType));
  const hasTrustedSource = sourceTypes.has('trade_data') || sourceTypes.has('b2b_directory');
  const hasProductEvidence = evidence.productRelevance > 0 || evidence.hsCodeRelevance > 0 || company?.importActivity;
  const hasBusinessSignal = hasTrustedSource
    || (company?.companyType && company.companyType !== 'unknown')
    || company?.email?.length
    || company?.phone?.length
    || company?.whatsapp?.length;
  const hasUsableName = (evidence.companyNameConfidence ?? 1) >= 0.3;
  const observedBusiness = company?.companyType && company.companyType !== 'unknown'
    && companyIdentityProfile(company).names.length;
  const historicalBusiness = company?.fromCache && !company.evidenceRecords?.length
    && company.companyType && company.companyType !== 'unknown';
  return Boolean(company?.companyName && hasUsableName && hasBusinessSignal
    && (hasProductEvidence || evidence.productHint || observedBusiness || historicalBusiness));
}
