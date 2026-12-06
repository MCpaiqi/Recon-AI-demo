import { companyIdentityProfile, hasContradictoryCompanyIdentifiers } from './company-identity.js';
import { officeActivityStatements } from './company-extractor.js';
import { assessCountryScope } from './country-scope.js';
import { assessProductScope } from './product-scope.js';

export function assessCompanyScope(company, context) {
  const excludedRows = (company.tradeObservations || []).filter(({ providerSourceType, origin }) =>
    ['mock', 'legacy'].includes(providerSourceType) || (context.evidenceOrigin === 'live' && origin === 'fixture'));
  const excludedIds = new Set(excludedRows.flatMap(({ evidenceIds }) => evidenceIds || []));
  const trusted = (record) => !excludedIds.has(record.id) && (context.evidenceOrigin !== 'live' || record.origin !== 'fixture');
  const ownRecords = (company.evidenceRecords || []).filter(trusted);
  const ownById = new Map(ownRecords.map((record) => [record.id, record]));
  const facts = withSupportedReferences(company.facts, (id) => ownById.has(id));
  const profile = companyIdentityProfile({ ...company, evidenceRecords: ownRecords });
  const identity = hasContradictoryCompanyIdentifiers(profile)
    ? { status: 'conflicting', evidenceIds: profile.evidenceIds, reasonCodes: ['IDENTITY_CONFLICTING_IDENTIFIER'] }
    : profile.names.length && profile.evidenceIds.length
    ? { status: 'supported', evidenceIds: profile.evidenceIds, reasonCodes: ['IDENTITY_SUPPORTED'] }
    : { status: 'unknown', evidenceIds: [], reasonCodes: ['IDENTITY_UNCORROBORATED'] };

  const mappingRecords = (context.hsMappingEvidenceRecords || []).filter(trusted);
  const productContext = { ...context, evidenceRecords: [...ownRecords, ...mappingRecords] };
  // A historical trade-country fact was about the importer, even when it used the old field name.
  const countryFacts = facts.map((fact) => {
    if (fact.field === 'country') {
      return { ...fact, evidenceIds: fact.evidenceIds.filter((id) => ownById.get(id).sourceType !== 'trade_data') };
    }
    if (fact.field === 'officeOperatingCountry') {
      const evidenceIds = fact.evidenceIds.filter((id) => {
        const record = ownById.get(id);
        if (!['company_website', 'company_profile'].includes(record.sourceType)) return false;
        return officeActivityStatements(record.excerpt, fact.value, context.country).some((statement) => assessProductScope([{
          field: 'productMention', value: statement, status: 'supported', evidenceIds: [id]
        }], { ...productContext, evidenceRecords: [{ ...record, excerpt: statement }] }).status === 'matched');
      });
      return { ...fact, evidenceIds };
    }
    return fact;
  }).filter(({ evidenceIds }) => evidenceIds.length);
  const country = assessCountryScope(countryFacts, context.country);
  const webFacts = withSupportedReferences(facts, (id) => ownById.get(id).sourceType !== 'trade_data');
  const assessments = [assessProductScope(webFacts, productContext)];
  let unlinkedTradeProduct = false;
  let localTradeRole = false;
  for (const observation of company.tradeObservations || []) {
    if (excludedRows.includes(observation)) continue;
    const ids = new Set(observation.evidenceIds || []);
    const rowFacts = withSupportedReferences(facts, (id) => ids.has(id));
    if (!rowFacts.length) continue;
    const rowProduct = assessProductScope(rowFacts, productContext);
    const requiresImporterLink = country.relation === 'importer_country';
    const rowInCountry = assessCountryScope(rowFacts, context.country).relation === 'importer_country';
    localTradeRole ||= rowInCountry && rowProduct.status === 'matched';
    if (requiresImporterLink && !rowInCountry) {
      unlinkedTradeProduct ||= rowProduct.status === 'matched';
    } else assessments.push(rowProduct);
  }
  const product = combineProductAssessments(assessments);
  if (unlinkedTradeProduct && product.status !== 'matched') product.reasonCodes.push('PRODUCT_COUNTRY_LINK_UNSUPPORTED');
  const websiteRole = webFacts.some(({ field, status }) => field === 'businessRole' && status === 'supported');
  const businessSupported = websiteRole || localTradeRole || country.relation === 'office';
  if (!businessSupported && identity.status === 'supported') identity.reasonCodes.push('BUSINESS_ROLE_UNSUPPORTED');
  const eligibleForVerified = identity.status === 'supported' && country.status === 'matched'
    && product.status === 'matched' && businessSupported;
  return { targetCountry: context.country.country, identity, country, product, eligibleForVerified };
}

function withSupportedReferences(facts = [], accepts) {
  return facts.filter(({ status }) => ['supported', 'conflicting'].includes(status)).flatMap((fact) => {
    const evidenceIds = (fact.evidenceIds || []).filter(accepts);
    return evidenceIds.length ? [{ ...fact, evidenceIds }] : [];
  });
}

function combineProductAssessments(assessments) {
  const status = ['conflicting', 'matched', 'mismatched', 'unknown'].find((value) =>
    assessments.some((assessment) => assessment.status === value));
  const relevant = assessments.filter((assessment) => assessment.status === status);
  const collect = (field) => [...new Set(relevant.flatMap((assessment) => assessment[field]))];
  return { status, evidenceIds: collect('evidenceIds'), reasonCodes: collect('reasonCodes') };
}
