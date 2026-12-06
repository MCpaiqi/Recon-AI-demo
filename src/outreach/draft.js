import { findMarketProduct } from '../market-research/product-lexicon.js';
import { dossierPublicSources, isOutreachObject, isOutreachPlainText, outreachError, outreachEvidenceReference, outreachIdFields,
  parseOutreachIds, resolveOutreachRecords } from './context.js';
import { chooseOutreachWithModel, localOutreachApproach, outreachApproaches, outreachDossierSha256 } from './model-selection.js';

const supplierFields = {
  companyName: ['Supplier company', 120],
  model: ['Model', 120],
  specifications: ['Specifications', 400],
  oem: ['OEM', 160],
  certifications: ['Certifications', 280],
  moq: ['MOQ', 120],
  leadTime: ['Lead time', 120],
  strengths: ['Strengths', 400]
};
const allowedFields = new Set([...outreachIdFields, 'supplier', 'language']);
const allowedRoles = new Set(['importer', 'distributor', 'wholesaler', 'retailer', 'manufacturer', 'supplier',
  'reseller', 'dealer', 'contractor', 'trading company']);

function parseDraftInput(input) {
  const invalid = () => outreachError(400, 'INVALID_OUTREACH_DRAFT', 'Use saved context IDs, English and the listed supplier profile fields.');
  if (!isOutreachObject(input) || Object.keys(input).some((key) => !allowedFields.has(key))
    || (input.language !== undefined && input.language !== 'English')
    || (input.supplier !== undefined && !isOutreachObject(input.supplier))) throw invalid();
  const ids = parseOutreachIds(input);
  if (!ids.dossierId) throw outreachError(400, 'OUTREACH_DOSSIER_REQUIRED', 'Select a saved company dossier before generating a draft.');
  const supplier = {};
  for (const [key, value] of Object.entries(input.supplier ?? {})) {
    if (!Object.hasOwn(supplierFields, key)) throw invalid();
    if (value == null || value === '') continue;
    if (key === 'oem' && typeof value === 'boolean') {
      supplier[key] = value ? 'Available' : 'Not offered';
      continue;
    }
    if (typeof value !== 'string' || value.length > supplierFields[key][1]) throw invalid();
    const text = value.replace(/\s+/gu, ' ').trim();
    if (!isOutreachPlainText(text)) throw invalid();
    if (text) supplier[key] = text;
  }
  return { ids, supplier };
}

function supportedCompany(dossier, records) {
  const publicIds = new Set(records.map(({ id }) => id));
  const references = (ids) => ids?.length && ids.every((id) => publicIds.has(id)) ? [...new Set(ids)] : [];
  const facts = dossier.facts.filter(({ status, value, evidenceIds }) => status === 'supported'
    && typeof value === 'string' && isOutreachPlainText(value) && references(evidenceIds).length);
  const { identity, country, product } = dossier.scopeAssessment;
  const name = identity.status === 'supported' && references(identity.evidenceIds).length
    ? facts.find(({ field }) => field === 'companyName') : null;
  const roles = facts.filter(({ field, value }) => ['businessRole', 'companyType'].includes(field) && allowedRoles.has(value.toLowerCase()));
  const roleNames = [...new Set(roles.map(({ value }) => value.toLowerCase()))];
  const fitReasons = [];
  const semanticFacts = [];
  const addFit = (code, text, ids) => {
    const evidenceIds = references(ids);
    if (evidenceIds.length) fitReasons.push({ code, text, evidenceIds });
  };
  const addFact = (kind, value, ids) => {
    const evidenceIds = references(ids);
    if (evidenceIds.length) semanticFacts.push({ kind, value, evidenceIds });
  };
  if (product.status === 'matched') {
    addFit('product', 'Public company sources support activity involving the requested product.', product.evidenceIds);
    addFact('handles_product', true, product.evidenceIds);
  }
  if (country.status === 'matched' && ['location', 'office'].includes(country.relation)) {
    const relation = country.relation === 'office' ? 'an operating office in the target market' : 'a company location in the target market';
    addFit('country', 'Public company sources support ' + relation + '.', country.evidenceIds);
    addFact(country.relation === 'office' ? 'market_office' : 'market_location', true, country.evidenceIds);
  }
  if (roles.length) {
    addFit('business_role', 'Public company sources describe the business as ' + roleNames.join(' / ') + '.', roles.flatMap(({ evidenceIds }) => evidenceIds));
    for (const role of roles) addFact('business_role', role.value.toLowerCase(), role.evidenceIds);
  }
  if (name) {
    addFit('identity', 'Public company sources identify the selected organization.', name.evidenceIds);
    addFact('identity', true, [...name.evidenceIds, ...identity.evidenceIds]);
  }
  const summary = [name ? 'Public company sources identify ' + name.value + '.'
    : 'The dossier leaves the company identity unconfirmed for outreach.'];
  if (roleNames.length) summary.push('Documented business roles include ' + roleNames.join(', ') + '.');
  const gaps = ['Current procurement needs and purchase intent are unknown.'];
  if (!name) gaps.push('Confirm the company identity.');
  if (!fitReasons.some(({ code }) => code === 'product')) gaps.push('Confirm whether the company handles the requested product.');
  if (!fitReasons.some(({ code }) => code === 'country')) gaps.push('Confirm the company’s operating relationship with the target market.');
  if (!roleNames.length) gaps.push('Confirm the company’s business role.');
  gaps.push('Confirm the appropriate recipient or public business channel before sending.');
  return { summary: summary.join(' '), name: name?.value, roleNames, fitReasons, gaps, semanticFacts };
}

// A review inventory identifies what could be approved. It does not grant permission to transfer it.
export function outreachModelReview(dossier) {
  const { semanticFacts } = supportedCompany(dossier, dossierPublicSources(dossier, dossier.evidenceOrigin));
  return {
    dossierId: dossier.id,
    dossierSha256: outreachDossierSha256(dossier),
    eligibleFacts: semanticFacts.flatMap(({ kind, value, evidenceIds }) => evidenceIds.map((evidenceId) => ({ kind, value, evidenceId })))
  };
}

function phrase(value, maxWords) {
  return value && value.split(/\s+/u).length <= maxWords && isOutreachPlainText(value) ? value : null;
}

function renderEmail(product, supplier, approach, { name, roleNames, productMatched }) {
  const englishProduct = findMarketProduct(product ?? '')?.terms.en || (/^[a-z\d /&().-]+$/i.test(product ?? '') && phrase(product, 8))
    || 'the product category under discussion';
  const seller = phrase(supplier.companyName, 10);
  const model = phrase(supplier.model, 5);
  const specifications = phrase(supplier.specifications, 8);
  const subject = englishProduct === 'the product category under discussion' ? 'Product sourcing inquiry' : 'Supply inquiry — ' + englishProduct;
  const greeting = 'Dear Purchasing Team,';
  const introduction = seller ? 'I’m writing from ' + seller + ' about potential supply of ' + englishProduct + '.'
    : 'I’m reaching out about a potential supply option for ' + englishProduct + '.';
  const prospect = phrase(name, 8);
  const relevance = prospect && (productMatched ? 'I saw that ' + prospect + ' works with products in this category.'
    : 'I came across ' + prospect + ' while researching potential business partners.');
  const opening = relevance ? introduction + ' ' + relevance : introduction;
  const details = [model && 'model ' + model, specifications && specifications].filter(Boolean);
  const relevantTo = roleNames.some((role) => ['distributor', 'retailer', 'wholesaler', 'reseller'].includes(role))
    ? 'your product range' : 'your team';
  const relevantOffering = (details.length ? 'Our proposed offering includes ' + details.join(' with ') + '. ' : '')
    + 'If the category is relevant to ' + relevantTo + ', I would be happy to share a short product overview for your review and learn which requirements matter to you.';
  const callToAction = outreachApproaches[approach].callToAction
    + ' If another colleague handles supplier inquiries, I would appreciate being directed to the appropriate team.';
  const closing = ['Kind regards,', '[Your name]', seller].filter(Boolean).join('\n');
  const body = [greeting, opening, relevantOffering, callToAction, closing].join('\n\n');
  return { subject, greeting, opening, relevantOffering, callToAction, closing, body };
}

export async function generateOutreachDraft(input, dependencies, { signal } = {}) {
  const { ids, supplier } = parseDraftInput(input);
  const { ids: savedIds, dossier, evidenceOrigin } = await resolveOutreachRecords(ids, dependencies);
  const sources = dossierPublicSources(dossier, evidenceOrigin);
  const { fitReasons, summary: companySummary, name, roleNames, gaps: informationGaps, semanticFacts } = supportedCompany(dossier, sources);
  for (const field of ['companyName', 'model', 'specifications', 'certifications', 'moq', 'leadTime']) {
    if (!supplier[field]) informationGaps.push('Add the supplier’s ' + supplierFields[field][0].toLowerCase() + ' if relevant.');
  }
  const productMatched = fitReasons.some(({ code }) => code === 'product');
  const evidenceIds = new Set(fitReasons.flatMap((reason) => reason.evidenceIds));
  const selection = evidenceOrigin === 'live' ? await chooseOutreachWithModel({ aiProvider: dependencies.aiProvider,
    signal, dossier, facts: semanticFacts, supplier, modelPolicy: dependencies.modelPolicy }) : null;
  const approach = selection?.approachCode ?? localOutreachApproach(semanticFacts, supplier);
  const selectedReferences = new Set(selection?.evidenceIds ?? []);
  const selected = (reason) => reason.evidenceIds.some((id) => selectedReferences.has(id)) ? 1 : 0;
  fitReasons.sort((left, right) => selected(right) - selected(left));
  const generationMode = evidenceOrigin === 'fixture' ? 'fixture' : selection ? 'openai' : 'local_template';
  const offered = Object.entries(supplierFields).flatMap(([field, [label]]) => supplier[field] ? [label + ': ' + supplier[field]] : []);
  return {
    ...savedIds, evidenceOrigin, generationMode, language: 'English', companySummary, fitReasons,
    recommendedApproach: outreachApproaches[approach].purpose,
    suggestedOffering: offered.length ? offered.join(' · ') : 'Share a short product overview when supplier details are available.',
    informationGaps, nextActions: [outreachApproaches[approach].nextAction, evidenceIds.size
      ? 'Review the cited company evidence and confirm the appropriate purchasing contact.'
      : 'Find a public company source for the relevant purchasing team.',
      'Check supplier details and edit the draft before sending it yourself.'],
    selectedEvidenceIds: [...selectedReferences],
    evidenceReferences: sources.filter(({ id }) => evidenceIds.has(id) || selectedReferences.has(id)).map(outreachEvidenceReference),
    emailDraft: renderEmail(dossier.context.product.originalName, supplier, approach, { name, roleNames, productMatched })
  };
}
