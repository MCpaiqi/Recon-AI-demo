import { createEvidence, isEvidenceDate, safeEvidenceUrl } from '../evidence/evidence-record.js';
import { shareDocumentFetches } from '../lead-discovery/acquisition/document-fetcher.js';
import { createPageScheduler } from '../lead-discovery/acquisition/page-scheduler.js';
import { runSearchQueries } from '../lead-discovery/acquisition/search-runner.js';
import { describeObservation, isMarketBodyContext, matchesCatalogTitle, normalizeMarketText, marketQualifier } from './observations.js';
import { deriveAttribution, isAttribution, isOriginalResearchDeclaration, readMarketPage } from './page-context.js';
import { readCatalogEntries } from './catalog-page.js';
import { planMarketQueries } from './query-plan.js';
import { rankMarketDocuments } from './source-priority.js';
import { marketAttributionRecipeVersion } from './recipe.js';

const fragmentLimit = 8;
export const emptyMarketAcquisition = () => ({
  evidenceRecords: [], sourceDocuments: [], queryPlan: [], queryExecutions: [], searchObservations: [],
  pageExecutions: [], reasons: []
});

export async function collectMarketEvidence({ input, budget }, { countryRegistry, searchProviders = [], pageFetcher, evidenceOrigin }) {
  if (!input.country.code) return emptyMarketAcquisition();
  const config = countryRegistry.get(input.country.code).config;
  const reasons = [];
  const plan = planMarketQueries(input.product, config);
  if (plan.limited) reasons.push({ code: 'MARKET_LOCAL_TERMS_LIMITED' });
  const searched = await runSearchQueries({ queries: plan.queries, country: config, providers: searchProviders,
    maxQueries: 6, resultsPerQuery: 5, phase: 'market', evidenceOrigin, budget, trackSearchTransport: true });
  const { results, queryPlan, queryExecutions } = searched;
  const evidenceRecords = [];
  const searchObservations = [];
  for (const [documentIndex, result] of results.entries()) {
    result.hits.forEach((hit, index) => {
      const { evidence } = hit;
      if (evidence) evidenceRecords.push(evidence);
      const { sourceType, provider, retrievedAt, discoveredAt, query, queryId, language, stage } = result.sources[index];
      searchObservations.push({ sourceType, sourceUrl: safeEvidenceUrl(hit.url), provider, query, queryId, language, stage,
        discoveredAt, retrievedAt, sourceRecordId: evidence?.sourceRecordId ?? null,
        documentId: 'doc_' + (documentIndex + 1), title: evidence?.title ?? '',
        snippet: normalizeMarketText(hit.snippet).slice(0, 1000), evidenceId: evidence?.id ?? null });
    });
  }
  if (!results.length && queryExecutions.some(({ status }) => status === 'succeeded')) reasons.push({ code: 'MARKET_NO_SEARCH_RESULTS' });
  const trackTransport = pageFetcher?.tracksPageTransport === true;
  const scheduler = createPageScheduler(budget, { trackTransport });
  const shared = pageFetcher && shareDocumentFetches(pageFetcher, budget, scheduler);
  try {
    const ordered = rankMarketDocuments(results, input, config, countryRegistry.list(), marketAttributionRecipeVersion);
    const pending = [];
    const collectDocument = async ({ index, selection }) => {
      const result = results[index];
      const document = { id: 'doc_' + (index + 1), url: safeEvidenceUrl(result.url), finalUrl: null, status: 'not_selected',
        selection, reason: null, retrievedAt: null, httpStatus: null, evidenceIds: [], publisher: null, originalSource: null, originalSourceUrl: null,
        attributionEvidenceIds: [], evidenceAttribution: [], evidenceContext: [], isReproduction: false,
        bodyHash: null, truncated: false };
      if (!selection.selected) return { document, evidence: [] };
      if (!shared) return { document: { ...document, status: 'skipped', reason: 'page_fetcher_not_configured' }, evidence: [] };
      try {
        const page = await shared.fetch(result.url);
        const finalUrl = safeEvidenceUrl(page?.url);
        const httpStatus = validHttpStatus(page?.status);
        if (!finalUrl || !(httpStatus >= 200 && httpStatus < 300)) {
          return { document: { ...document, finalUrl, httpStatus, status: 'failed', reason: 'page_http_error' }, evidence: [] };
        }
        return summarizePage(document, page, { finalUrl, httpStatus, input, evidenceOrigin, title: result.title, budget });
      } catch (error) {
        const reason = safeFailure(error, budget);
        return { document: { ...document, status: error?.skipped ? 'skipped' : 'failed', reason,
          httpStatus: validHttpStatus(error?.status) }, evidence: [] };
      }
    };
    // Start candidates in priority order and return them in stable search-document order.
    for (const candidate of ordered) pending[candidate.index] = collectDocument(candidate);
    const documents = await Promise.all(pending);
    // Aliases that resolve to the same final document reuse the same body evidence and attribution.
    const byFinal = new Map();
    for (const entry of documents) {
      if (entry.document.status !== 'succeeded') continue;
      const { document } = entry;
      const prior = byFinal.get(document.finalUrl);
      if (prior) entry.document = { ...prior, id: document.id, url: document.url, selection: document.selection };
      else {
        byFinal.set(document.finalUrl, document);
        evidenceRecords.push(...entry.evidence);
      }
    }
    return { evidenceRecords, sourceDocuments: documents.map(({ document }) => document), queryPlan, queryExecutions,
      searchObservations, pageExecutions: scheduler.snapshot().pageExecutions, reasons };
  } finally {
    scheduler.dispose();
  }
}

function validHttpStatus(value) {
  return Number.isInteger(value) && value >= 100 && value < 600 ? value : null;
}

function safeFailure(error, budget) {
  if (budget.stopReason()) return budget.stopReason();
  if (error?.skipped && error.code === 'page_budget_exhausted') return error.code;
  if (['PAGE_REDIRECT_LIMIT', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET'].includes(error?.code)) return error.code;
  if (/not an HTML document/i.test(error?.message)) return 'unsupported_content_type';
  if (/exceeds fetch size limit/i.test(error?.message)) return 'page_body_too_large';
  if (/private network address|public address/i.test(error?.message)) return 'unsafe_page_target';
  return 'page_fetch_error';
}

function summarizePage(document, page, { finalUrl, httpStatus, input, evidenceOrigin, title, budget }) {
  const recipeVersion = marketAttributionRecipeVersion;
  const { fragments, bodyHash, catalogHtml, publisherContext, truncated: bodyTruncated } = readMarketPage(page, finalUrl, input, recipeVersion);
  const catalog = !bodyHash || /^text\/plain\b/i.test(page.contentType || '') ? []
    : readCatalogEntries(catalogHtml ?? page.html, finalUrl, input, recipeVersion);
  const retrievedAt = isEvidenceDate(page.retrievedAt) ? page.retrievedAt : new Date(budget.now()).toISOString();
  const details = { ...document, finalUrl, httpStatus, retrievedAt, bodyHash };
  if (!fragments.length && !catalog.length) return { document: { ...details, status: 'failed', reason: 'no_readable_body' }, evidence: [] };
  const catalogTitles = new Set(catalog.map(({ title }) => title));
  const attribution = [];
  const qualifiers = [];
  const relevant = [];
  const context = [];
  const other = [];
  for (const fragment of fragments) {
    const { excerpt } = fragment;
    if (isAttribution(excerpt, true, recipeVersion) || isOriginalResearchDeclaration(excerpt)) attribution.push(fragment);
    else if (marketQualifier(excerpt, recipeVersion)) qualifiers.push(fragment);
    else if (catalogTitles.has(excerpt) || (fragment.catalogLabel && matchesCatalogTitle(excerpt, input, recipeVersion))) continue;
    else if (describeObservation({ excerpt, sourceType: 'public_page' }, input, recipeVersion)) relevant.push(fragment);
    else if (!fragment.catalogLabel && isMarketBodyContext(excerpt, input, recipeVersion)) context.push(fragment);
    else other.push(fragment);
  }
  const selected = [...qualifiers, ...attribution, ...relevant, ...context, ...other].slice(0, fragmentLimit);
  const evidence = selected.map(({ excerpt }) => createEvidence({ sourceType: 'public_page', sourceUrl: finalUrl,
    title, excerpt, origin: evidenceOrigin, retrievedAt, publishedAt: isEvidenceDate(page.publishedAt) ? page.publishedAt : null }));
  const evidenceContext = selected.map(({ block, sentence, scope, links, atEndOfBlock, table = false, quoted = false }, index) =>
    ({ evidenceId: evidence[index].id, block, sentence, scope, links, atEndOfBlock, table, quoted }));
  const catalogEvidence = catalog.map(({ title: excerpt }) => createEvidence({ sourceType: 'public_page',
    sourceUrl: finalUrl, title, excerpt, origin: evidenceOrigin, retrievedAt,
    publishedAt: isEvidenceDate(page.publishedAt) ? page.publishedAt : null }));
  const catalogEntries = catalog.map(({ context, productUrl }, index) =>
    ({ evidenceId: catalogEvidence[index].id, context, productUrl, marketApplicability: 'unknown' }));
  return {
    evidence: [...evidence, ...catalogEvidence],
    document: { ...details, status: 'succeeded', evidenceIds: evidence.map(({ id }) => id),
      evidenceContext, ...deriveAttribution(evidence, evidenceContext, finalUrl, true, recipeVersion, publisherContext),
      ...(publisherContext ? { publisherContext } : {}),
      ...(catalogEntries.length ? { catalogEntries } : {}), truncated: bodyTruncated || fragments.length > fragmentLimit }
  };
}
