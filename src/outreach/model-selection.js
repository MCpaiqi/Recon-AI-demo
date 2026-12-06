import { createHash } from 'node:crypto';
import { findMarketProduct } from '../market-research/product-lexicon.js';
import { waitForSignal } from '../providers/operation-context.js';
import { isOutreachObject } from './context.js';

const channelRoles = new Set(['importer', 'distributor', 'wholesaler', 'retailer', 'reseller', 'dealer']);
const maxOutputTokens = 1200;
const maxEvidenceReferences = 24;
const rejectionCode = 'OUTREACH_SELECTION_INVALID';
const hasProduct = (facts) => facts.some(({ kind }) => kind === 'handles_product');
const hasChannelRole = (facts) => facts.some(({ kind, value }) => kind === 'business_role' && channelRoles.has(value));
const hasManufacturingRole = (facts) => facts.some(({ kind, value }) => kind === 'business_role' && value === 'manufacturer');

export const outreachApproaches = {
  confirm_scope: {
    purpose: 'Ask which team handles the product category before discussing a commercial offer.',
    nextAction: 'Confirm the right team and whether the category fits its remit.',
    callToAction: 'Could you let me know whether your team handles this category and what information would be most useful for an initial review?',
    fits: () => true
  },
  catalogue: {
    purpose: 'Offer a short catalogue to check fit with a supported product category.',
    nextAction: 'Prepare a short product overview and ask which lines the team wants to review.',
    callToAction: 'Would you be open to reviewing a short catalogue to see whether any of the products fit your current range?',
    fits: hasProduct
  },
  spec_sheet: {
    purpose: 'Discuss supplied model or specification information and ask about evaluation criteria.',
    nextAction: 'Check the supplied specification details and ask which criteria matter in an initial review.',
    callToAction: 'Would a short specifications sheet be useful, and are there particular requirements you would like it to cover?',
    fits: (facts, supplierProvided) => hasProduct(facts) && (supplierProvided.model || supplierProvided.specifications)
  },
  channel_catalogue: {
    purpose: 'For an evidenced sales channel, ask how the product could fit its assortment and which channel it serves.',
    nextAction: 'Ask which product ranges and sales channels the company is open to reviewing.',
    callToAction: 'Could you share which products fit your range and whether there is a catalogue format your sales channel prefers?',
    fits: (facts) => hasProduct(facts) && hasChannelRole(facts)
  },
  manufacturing_fit: {
    purpose: 'For an evidenced manufacturer, explore a complementary supply relationship through a technical discussion.',
    nextAction: 'Clarify whether the team reviews complementary suppliers and which technical criteria it applies.',
    callToAction: 'Would your technical team be open to discussing complementary supply, and which specifications or standards would they use for an initial review?',
    fits: (facts) => hasProduct(facts) && hasManufacturingRole(facts)
  }
};

export function localOutreachApproach(facts, supplier) {
  if (outreachApproaches.manufacturing_fit.fits(facts)) return 'manufacturing_fit';
  if (outreachApproaches.channel_catalogue.fits(facts)) return 'channel_catalogue';
  if (outreachApproaches.spec_sheet.fits(facts, supplier)) return 'spec_sheet';
  if (hasProduct(facts)) return 'catalogue';
  return 'confirm_scope';
}

export function outreachDossierSha256(dossier) {
  return createHash('sha256').update(JSON.stringify(dossier)).digest('hex');
}

const grantKey = (kind, value, evidenceId) => JSON.stringify([kind, value, evidenceId]);

function approvedBusinessContext(dossier, facts, supplier, modelPolicy) {
  if (!modelPolicy || modelPolicy.dossierId !== dossier.id || modelPolicy.dossierSha256 !== outreachDossierSha256(dossier)
    || !Array.isArray(modelPolicy.approvals) || !modelPolicy.approvals.length
    || typeof modelPolicy.reserve !== 'function' || typeof modelPolicy.record !== 'function') return null;
  const grants = new Set(modelPolicy.approvals.filter(isOutreachObject).map(({ kind, value, evidenceId }) => grantKey(kind, value, evidenceId)));
  const reviewed = facts.filter(({ kind, value, evidenceIds }) => evidenceIds.every((id) => grants.has(grantKey(kind, value, id))));
  const distinctIds = [...new Set(reviewed.flatMap(({ evidenceIds }) => evidenceIds))];
  if (!distinctIds.length || distinctIds.length > maxEvidenceReferences) return null;
  const refs = new Map(distinctIds.map((id, index) => [id, 'r' + (index + 1)]));
  const originalIds = new Map([...refs].map(([id, ref]) => [ref, id]));
  const allowedFacts = reviewed.map(({ kind, value, evidenceIds }) => ({ kind, value, evidenceIds: evidenceIds.map((id) => refs.get(id)) }));
  const supplierProvided = Object.fromEntries(['model', 'specifications', 'oem', 'certifications', 'moq', 'leadTime']
    .map((field) => [field, Boolean(supplier[field])]));
  const actualCountry = dossier.context.targetCountry.country?.trim().toUpperCase();
  const target = { productCategory: findMarketProduct(dossier.context.product.originalName)?.id ?? null,
    countryCode: /^[A-Z]{2}$/.test(actualCountry ?? '') ? actualCountry : null };
  const approaches = Object.entries(outreachApproaches).filter(([, { fits }]) => fits(allowedFacts, supplierProvided))
    .map(([code, { purpose, nextAction }]) => ({ code, purpose, nextAction }));
  return { semanticInput: { target, facts: allowedFacts, supplierProvided, approaches }, originalIds };
}

export async function chooseOutreachWithModel({ aiProvider, signal, dossier, facts, supplier, modelPolicy }) {
  if (!aiProvider?.generateJson || aiProvider.apiKey === '' || signal?.aborted) return null;
  const context = approvedBusinessContext(dossier, facts, supplier, modelPolicy);
  if (!context) return null;
  const { semanticInput, originalIds } = context;
  const validateCandidate = (candidate) => {
    if (!isOutreachObject(candidate) || Object.keys(candidate).length !== 2
      || !semanticInput.approaches.some(({ code }) => code === candidate.approachCode)
      || !Array.isArray(candidate.evidenceIds) || !candidate.evidenceIds.length) return rejectionCode;
    const included = new Set(candidate.evidenceIds);
    if (included.size !== candidate.evidenceIds.length || !candidate.evidenceIds.every((ref) => originalIds.has(ref))) return rejectionCode;
    const citedFacts = semanticInput.facts.filter(({ evidenceIds }) => evidenceIds.every((ref) => included.has(ref)));
    const completeRefs = new Set(citedFacts.flatMap(({ evidenceIds }) => evidenceIds));
    return completeRefs.size === included.size && outreachApproaches[candidate.approachCode].fits(citedFacts, semanticInput.supplierProvided)
      ? null : rejectionCode;
  };

  let reservationAttempted = false;
  let reserved = false;
  let completed = false;
  if (modelPolicy.deadlineAt != null && !Number.isFinite(modelPolicy.deadlineAt)) return null;
  const deadlineAt = Math.min(Date.now() + 15000, modelPolicy.deadlineAt ?? Infinity);
  const operation = {
    signal,
    deadlineAt,
    beforeModelRequest({ protocol }) {
      if (protocol !== 'responses' || reservationAttempted || signal?.aborted || Date.now() >= deadlineAt) return null;
      reservationAttempted = true;
      reserved = modelPolicy.reserve({ protocol, deadlineAt, maxOutputTokens }) === true;
      return reserved && !signal?.aborted && Date.now() < deadlineAt ? { attemptId: 'outreach_1' } : null;
    },
    afterModelRequest(attempt) {
      modelPolicy.record(attempt);
      completed = attempt.status === 'succeeded';
    }
  };
  const request = {
    task: 'outreach_plan_selection',
    system: 'Choose a permitted approach with supporting references. Confirm rather than infer when scope is unclear. Never infer buying demand or supply commitments.',
    prompt: 'Return exactly {"approachCode": "...", "evidenceIds": ["..."]}. Cite the listed references for the match and approach. '
      + 'Return no names, source text, prose or new claims. Supplier flags indicate fields entered, not confirmed capabilities. '
      + 'Approved business context: ' + JSON.stringify(semanticInput),
    maxOutputTokens,
    validateCandidate,
    candidateRejectionCodes: [rejectionCode]
  };
  try {
    const result = await waitForSignal(signal, () => aiProvider.generateJson(request, operation, operation));
    return reserved && completed && validateCandidate(result) === null
      ? { approachCode: result.approachCode, evidenceIds: result.evidenceIds.map((ref) => originalIds.get(ref)) } : null;
  } catch {
    return null;
  }
}
