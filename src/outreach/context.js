import { isDeepStrictEqual } from 'node:util';
import { createResearchInputHash } from '../company-research/dossier-model.js';
import { restoreResearchSource } from '../company-research/source-company.js';
import { safeEvidenceUrl } from '../evidence/evidence-record.js';
import { findMarketProduct, foldMarketSearchText } from '../market-research/product-lexicon.js';
import { reportIdPattern } from '../market-research/report-model.js';
import { matchedTradeContext } from '../market-statistics/trade-report-projection.js';
import { scope as marketTradeScope } from '../market-statistics/contract.js';

export const outreachIdFields = ['marketReportId', 'discoveryRunId', 'companyId', 'dossierId'];
const identifiers = [reportIdPattern, /^[A-Za-z0-9-]{1,100}$/, /^[A-Za-z0-9_-]{1,160}$/,
  /^[A-Fa-f0-9]{8}(?:-[A-Fa-f0-9]{4}){3}-[A-Fa-f0-9]{12}$/];
const allowedPublicSources = new Set(['company_website', 'company_profile', 'public_page', 'search_snippet']);

export function outreachError(statusCode, outreachCode, message) {
  return Object.assign(new Error(message), { statusCode, outreachCode });
}

export function isOutreachObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

export function isOutreachPlainText(value) {
  return !/[<>\p{Cc}\p{Cf}]/u.test(value)
    && !/\b(?:https?:\/\/|www\.|mailto:|tel:|bearer\s+)|[^\s@]+@[^\s@]+\.[^\s@]+|(?<![\p{L}\d])\+\d(?:[ ().-]*\d){7,}(?![\p{L}\d])|\b\d{3}[- .]\d{3}[- .]\d{4}\b/iu.test(value);
}

export function parseOutreachIds(input) {
  const ids = Object.fromEntries(outreachIdFields.map((field, i) => {
    const value = input[field];
    if (value != null && (typeof value !== 'string' || !identifiers[i].test(value))) {
      throw outreachError(400, 'INVALID_OUTREACH_ID', 'An outreach context ID is invalid.');
    }
    return [field, value ?? null];
  }));
  if ((ids.companyId && !ids.discoveryRunId) || (ids.dossierId && !ids.companyId)) {
    throw outreachError(400, 'INCOMPLETE_OUTREACH_CONTEXT', 'A company requires a discovery run and a dossier requires a company.');
  }
  return ids;
}

async function saved(read, id, code, label) {
  const notFound = () => outreachError(404, code, label + ' was not found.');
  try {
    const record = await read(id);
    if (record?.id !== id) throw notFound();
    return record;
  } catch (error) {
    if (error.statusCode === 404) throw notFound();
    throw error;
  }
}

const mismatch = () => outreachError(409, 'OUTREACH_CONTEXT_MISMATCH', 'The saved report, discovery run, company or dossier no longer matches this selection.');
const usableText = (value) => typeof value === 'string' && value.trim().length ? value.trim() : null;
const productIdFor = (value) => value ? findMarketProduct(value)?.id ?? null : null;

function sameMarketProduct(left, right) {
  if (!left || !right) return false;
  const leftId = productIdFor(left);
  const rightId = productIdFor(right);
  return leftId && rightId ? leftId === rightId : foldMarketSearchText(left) === foldMarketSearchText(right);
}

function runProduct(run) {
  return usableText(typeof run.product === 'string' ? run.product : run.product?.originalName);
}

function countryFor(country, name) {
  const code = usableText(country)?.toUpperCase();
  return /^[A-Z]{2}$/.test(code ?? '') ? { code, name: usableText(name) } : null;
}

const runCountry = (run) => countryFor(typeof run.country === 'string' ? run.country : run.country?.country, run.country?.name);
const reportCountry = (report) => countryFor(report.input?.country?.code, report.input?.country?.name);

function checkRunNamespace(run, origin) {
  if (run.evidenceOrigin != null && run.evidenceOrigin !== origin) throw mismatch();
  // Bundled HS candidates can legitimately be fixture records in a live run.
  if ((run.evidenceRecords ?? []).some(({ origin: recordOrigin, sourceType }) =>
    recordOrigin !== origin && recordOrigin !== 'user' && !(origin === 'live' && recordOrigin === 'fixture' && sourceType?.startsWith('hs_')))) {
    throw mismatch();
  }
}

function publicSource(record, origin) {
  return record.origin === origin && !record.restricted && !record.usage && allowedPublicSources.has(record.sourceType)
    && record.sourceUrl && safeEvidenceUrl(record.sourceUrl) === record.sourceUrl;
}

export function outreachEvidenceReference(record) {
  const { id, sourceType, sourceUrl, title, retrievedAt, publishedAt, eventAt, origin, provider, sourceRecordId } = record;
  return { id, sourceType, sourceUrl: safeEvidenceUrl(sourceUrl), title: typeof title === 'string' && isOutreachPlainText(title) ? title : null,
    retrievedAt, publishedAt, eventAt, origin, provider, sourceRecordId };
}

export function dossierPublicSources(dossier, evidenceOrigin) {
  const ids = new Set(dossier.companyEvidenceIds);
  return dossier.evidenceRecords.filter((record) => ids.has(record.id) && publicSource(record, evidenceOrigin));
}

function checkedCompany(run, companyId, evidenceOrigin) {
  const leads = (run.leads ?? []).filter((lead) => lead.companyId === companyId);
  if (!leads.length) throw outreachError(404, 'OUTREACH_LEAD_NOT_FOUND', 'No saved lead belongs to this company in the selected run.');
  if (leads.some(({ id }) => !id || run.leads.filter((lead) => lead.id === id).length !== 1)) throw mismatch();
  try {
    return restoreResearchSource(run, companyId, { evidenceOrigin });
  } catch (error) {
    if (error.statusCode === 404) throw outreachError(404, 'OUTREACH_COMPANY_NOT_FOUND', 'The saved company was not found.');
    if (error.statusCode === 409) throw mismatch();
    throw error;
  }
}

export async function resolveOutreachRecords(input, { reportRepository, leadRepository, dossierRepository, evidenceOrigin = 'live' }) {
  const ids = parseOutreachIds(input);
  const run = ids.discoveryRunId
    ? await saved((id) => leadRepository.getRun(id), ids.discoveryRunId, 'OUTREACH_RUN_NOT_FOUND', 'The saved discovery run')
    : null;
  if (run) {
    checkRunNamespace(run, evidenceOrigin);
    const boundId = run.marketContext?.marketReportId ?? null;
    if ((run.marketContext != null && (!boundId || !reportIdPattern.test(boundId)))
      || (ids.marketReportId && ids.marketReportId !== boundId)) throw mismatch();
    ids.marketReportId = boundId;
  }
  const report = ids.marketReportId
    ? await saved((id) => reportRepository.getReport(id), ids.marketReportId, 'OUTREACH_REPORT_NOT_FOUND', 'The saved market report')
    : null;
  if (report && report.evidenceOrigin !== evidenceOrigin) throw mismatch();
  if (run && report) {
    const countryCode = reportCountry(report)?.code;
    const product = usableText(report.input?.product);
    if (!countryCode || countryCode !== runCountry(run)?.code || countryCode !== run.marketContext.countryCode
      || productIdFor(product) !== run.marketContext.productId || !sameMarketProduct(product, runProduct(run))) throw mismatch();
  }

  const companySource = ids.companyId ? checkedCompany(run, ids.companyId, evidenceOrigin) : null;
  const dossier = ids.dossierId
    ? await saved((id) => dossierRepository.getDossier(id), ids.dossierId, 'OUTREACH_DOSSIER_NOT_FOUND', 'The saved company dossier')
    : null;
  if (dossier && (dossier.evidenceOrigin !== evidenceOrigin || dossier.runId !== ids.discoveryRunId
    || dossier.companyId !== ids.companyId || dossier.inputHash !== createResearchInputHash(companySource)
    || !isDeepStrictEqual(dossier.sourceSnapshot, companySource.sourceSnapshot)
    || !sameMarketProduct(dossier.context?.product?.originalName, runProduct(run))
    || countryFor(dossier.context?.targetCountry?.country)?.code !== runCountry(run)?.code)) throw mismatch();

  return { ids, report, run, companySource, dossier, evidenceOrigin };
}

function hsCandidates(report, run, evidenceOrigin) {
  const ids = new Set((run?.evidenceRecords ?? []).filter(({ origin, sourceType, restricted, usage }) =>
    [evidenceOrigin, 'user'].includes(origin) && !restricted && !usage && sourceType?.startsWith('hs_')).map(({ id }) => id));
  const candidates = (run?.hsCodes ?? []).flatMap((candidate) => {
    if (!candidate) return [];
    const code = candidate.code || candidate.countryHsCode?.code || candidate.globalHsCode?.code;
    if (typeof code !== 'string' || !/^\d{6,12}$/.test(code)) return [];
    const { description, reviewStatus } = candidate;
    const evidenceIds = [candidate, candidate.countryHsCode, candidate.globalHsCode]
      .flatMap((entry) => entry?.evidenceRecordIds ?? []).filter((id) => ids.has(id));
    return [{ code, description: usableText(description),
      reviewStatus: ['confirmed', 'rejected'].includes(reviewStatus) ? reviewStatus : 'proposed',
      scopeRelation: null, evidenceIds: [...new Set(evidenceIds)] }];
  });
  if (!candidates.length && report && matchedTradeContext(report)) {
    const { code, label, scopeRelation } = marketTradeScope;
    candidates.push({ code, description: label, scopeRelation, reviewStatus: 'proposed', evidenceIds: [] });
  }
  return candidates;
}

export async function resolveOutreachContext(input, dependencies) {
  const { ids, report, run, companySource, dossier, evidenceOrigin } = await resolveOutreachRecords(input, dependencies);
  const product = (report && usableText(report.input?.product)) || (run && runProduct(run)) || null;
  const country = (report && reportCountry(report)) || (run && runCountry(run)) || null;
  const records = [...(report?.evidenceRecords ?? []).filter((record) => publicSource(record, evidenceOrigin)),
    ...(dossier ? dossierPublicSources(dossier, evidenceOrigin)
      : (companySource?.company.evidenceRecords ?? []).filter((record) => publicSource(record, evidenceOrigin)))];
  const candidates = hsCandidates(report, run, evidenceOrigin);
  const hsIds = new Set(candidates.flatMap(({ evidenceIds }) => evidenceIds));
  records.push(...(run?.evidenceRecords ?? []).filter(({ id }) => hsIds.has(id)));
  const sources = [...new Map(records.map((record) => [record.id, outreachEvidenceReference(record)])).values()];
  const step = dossier ? 'dossier' : companySource ? 'company' : run ? 'discovery' : report ? 'market_report' : 'start';
  return { ...ids, step, product, productId: productIdFor(product), country, countryCode: country?.code ?? null,
    companyName: usableText(companySource?.company.companyName), hsCandidates: candidates, sources, evidenceOrigin };
}
