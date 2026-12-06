import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { isEvidenceDate, safeEvidenceUrl, validateEvidence, validateFact } from '../evidence/evidence-record.js';
import { deriveAttribution, isAttribution, isSourceDeclaration, qualifiersByEvidence, qualifiesOriginalDeclaration, safeOriginalLink, validPublisherContext } from './page-context.js';
import { documentKey } from '../lead-discovery/acquisition/search-runner.js';
import { describeObservation, numericComparisonKey, numericMagnitude, publisherKey, sourceHostKey, legacySourceQualification } from './observations.js';
import { CATALOG_ENTRY_LIMIT, matchesCatalogEntryTitle } from './catalog-page.js';
import { idReferenceMarketRecipeVersion, localizedMarketRecipeVersion, marketAttributionRecipeVersion, sourceScopedMarketRecipeVersion,
  usesLocalizedMarketRules, usesSourceScopedMarketRules } from './recipe.js';
import { marketCandidateRejectionCodes } from './synthesis-contract.js';
import { marketDocumentLimit, marketSelectionReasonCodes, marketSelectionScore,
  marketSelectionScoreMin, marketSelectionScoreMax } from './source-priority.js';

const legacyRecipeVersion = 'market-report-v1';
const previousRecipeVersion = 'market-report-v2';
const scopedRecipeVersion = 'market-report-v3';
const sourceBoundaryRecipeVersion = 'market-report-v4';
const anchorSentenceRecipeVersion = 'market-report-v5';
const sourceCandidateRecipeVersion = 'market-report-v6';
const linkedBodyRecipeVersion = 'market-report-v7';
const catalogRecipeVersion = 'market-report-v10';
export const marketRecipeVersion = marketAttributionRecipeVersion;
const catalogRecipeVersions = [catalogRecipeVersion, localizedMarketRecipeVersion, idReferenceMarketRecipeVersion,
  sourceScopedMarketRecipeVersion, marketAttributionRecipeVersion];
const sourceDeclarationRecipeVersions = ['market-report-v8', 'market-report-v9', ...catalogRecipeVersions];
const scopedRecipeVersions = [
  scopedRecipeVersion, sourceBoundaryRecipeVersion, anchorSentenceRecipeVersion,
  sourceCandidateRecipeVersion, linkedBodyRecipeVersion, ...sourceDeclarationRecipeVersions
];
export const reportIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export const hashPattern = /^[a-f0-9]{64}$/;
const time = (value) => typeof value === 'string' && value.includes('T') && isEvidenceDate(value);
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const unique = (values) => [...new Set(values)];
const list = (value) => Array.isArray(value);
const option = (value, values) => values.includes(value);
const count = (value) => Number.isSafeInteger(value) && value >= 0;
const code = (value) => typeof value === 'string' && /^[a-zA-Z][a-zA-Z0-9_]{0,99}$/.test(value);
const url = (value) => typeof value === 'string' && safeEvidenceUrl(value) === value;
const validOrigin = (origin) => option(origin, ['live', 'fixture']);
const nullable = (test, value) => value === null || test(value);

function requireMarket(condition, field) {
  if (!condition) throw new Error('Invalid market report ' + field);
}

export function marketError(statusCode, marketCode, message) {
  return Object.assign(new Error(message), { statusCode, marketCode });
}

export function createMarketInputHash(input, { recipeVersion = marketRecipeVersion, evidenceOrigin }) {
  const spaces = (value) => value.trim().replace(/\s+/gu, ' ');
  return createHash('sha256').update(JSON.stringify([
    spaces(input.product), input.country.code || spaces(input.country.raw), spaces(input.horizon), recipeVersion, evidenceOrigin
  ])).digest('hex');
}

function legacyQualifications(evidenceRecords) {
  const qualifications = new Map();
  for (const { sourceType, sourceUrl, excerpt } of evidenceRecords) {
    const qualifier = sourceType === 'public_page' ? legacySourceQualification(excerpt) : null;
    if (qualifier && qualifications.get(sourceUrl) !== 'illustration') qualifications.set(sourceUrl, qualifier);
  }
  return qualifications;
}

export function buildMarketFacts(input, { evidenceRecords, sourceDocuments }, recipeVersion = marketRecipeVersion) {
  // A catalog entry is traceable evidence without the claim scope required for a market fact.
  const catalogIds = new Set(catalogRecipeVersions.includes(recipeVersion)
    ? sourceDocuments.flatMap(({ catalogEntries }) => (catalogEntries ?? []).map(({ evidenceId }) => evidenceId)) : []);
  const observationEvidence = evidenceRecords.filter(({ id }) => !catalogIds.has(id));
  // A snippet repeating an archived catalog label remains a duplicate of the source text.
  const bodyReadings = new Set(evidenceRecords.filter(({ sourceType }) => sourceType === 'public_page').map(({ excerpt }) => excerpt));
  const legacy = recipeVersion === legacyRecipeVersion;
  const excludeSourceDeclarations = sourceDeclarationRecipeVersions.includes(recipeVersion);
  const oldQualifications = legacy ? legacyQualifications(evidenceRecords) : null;
  const qualifications = legacy ? null : qualifiersByEvidence(sourceDocuments, evidenceRecords, recipeVersion === previousRecipeVersion, recipeVersion);
  const seenSnippets = new Set();
  const facts = observationEvidence.flatMap((record) => {
    if (excludeSourceDeclarations && record.sourceType === 'public_page' && isSourceDeclaration(record.excerpt, recipeVersion)) return [];
    if (record.sourceType === 'search_snippet') {
      const key = JSON.stringify([record.sourceUrl, record.excerpt]);
      if (bodyReadings.has(record.excerpt) || seenSnippets.has(key)) return [];
      seenSnippets.add(key);
    }
    const observed = describeObservation(record, input, recipeVersion);
    if (!observed) return [];
    const { field, value, numeric, country, product, strength, localized } = observed;
    const oldQualifier = oldQualifications?.get(record.sourceUrl);
    if (oldQualifier === 'illustration' || (oldQualifier === 'forecast' && numeric?.valueKind !== 'forecast')) return [];
    const related = ((numeric || localized) && qualifications?.get(record.id)) || [];
    if (related.some(({ kind }) => kind === 'denial' || kind === 'illustration'
      || (kind === 'forecast' && numeric?.valueKind !== 'forecast'))) return [];
    if (numeric && related.some(({ kind }) => kind === 'sample') && numeric.coverage !== 'single_observation') {
      numeric.coverage = 'sample';
    }
    const citations = [record, ...related.map((qualifier) => qualifier.record)]
      .map(({ id, excerpt }) => ({ evidenceId: id, quote: excerpt }));
    return [{ id: 'fact_' + record.id, field, value,
      status: strength === 'body' && country === 'target' && product === 'target' ? 'supported' : 'inferred',
      verifiedAt: null, evidenceIds: citations.map(({ evidenceId }) => evidenceId), citations,
      applicability: { country, product, source: strength }, ...(numeric ? { numeric } : {}) }];
  });
  const comparable = new Map();
  for (const fact of facts) {
    const key = numericComparisonKey(fact, legacy ? null : input);
    if (key) {
      if (!comparable.has(key)) comparable.set(key, []);
      comparable.get(key).push(fact);
    }
  }
  for (const group of comparable.values()) {
    if (new Set(group.map(({ numeric }) => numericMagnitude(numeric))).size > 1) {
      for (const fact of group) fact.status = 'conflicting';
    }
  }
  return facts;
}

function scopedSourceIdentity(doc, byEvidence, recipeVersion) {
  const claims = (doc.evidenceAttribution ?? []).filter(({ evidenceId }) => byEvidence.has(evidenceId));
  const linkedOrigin = ({ originalSourceUrl }) => {
    const link = documentKey(originalSourceUrl);
    return link && (recipeVersion !== marketAttributionRecipeVersion || qualifiesOriginalDeclaration(link)) ? link : null;
  };
  const links = unique(claims.map(linkedOrigin).filter(Boolean));
  const origins = [];
  for (const claim of claims) {
    const { kind, originalSource } = claim;
    const link = linkedOrigin(claim);
    if (kind === 'first_party') origins.push(link ? sourceHostKey(link) : publisherKey(originalSource));
    else if (kind === 'reprint' && link) origins.push(sourceHostKey(link));
  }
  // A named reported subject can join corroborating claims without qualifying on its own.
  const subjects = unique(claims.filter(({ kind }) => kind !== 'reprint').map(({ subject }) => publisherKey(subject)).filter(Boolean));
  return { origins, links, subjects };
}

function independentGroups(documents, facts, recipeVersion) {
  const legacy = recipeVersion === legacyRecipeVersion;
  const scopedAttribution = usesSourceScopedMarketRules(recipeVersion);
  const byEvidence = new Map(facts.filter(({ status, applicability }) =>
    status === 'supported' && applicability.country === 'target' && applicability.product === 'target')
    .map((fact) => [fact.evidenceIds[0], fact]));
  const candidates = documents.filter(({ evidenceIds }) => evidenceIds.some((id) => byEvidence.has(id)));
  const claims = candidates.map((doc) => {
    const originalUrl = legacy ? safeEvidenceUrl(doc.originalSource) : documentKey(doc.originalSourceUrl);
    const publishers = (legacy ? [doc.publisher, doc.originalSource] : [doc.publisher]).map(publisherKey).filter(Boolean);
    const origin = originalUrl ? sourceHostKey(originalUrl)
      : (legacy || !doc.isReproduction ? publisherKey(doc.originalSource) : null);
    const scoped = scopedAttribution ? scopedSourceIdentity(doc, byEvidence, recipeVersion)
      : { origins: [origin], links: originalUrl ? [originalUrl] : [], subjects: [] };
    return { doc, origins: scoped.origins, keys: [
      'host:' + sourceHostKey(doc.finalUrl), 'url:' + doc.finalUrl, 'body:' + doc.bodyHash,
      ...scoped.links.flatMap((link) => ['url:' + link, 'host:' + sourceHostKey(link)]),
      ...[...publishers, ...scoped.subjects].map((key) => 'publisher:' + key),
      ...doc.evidenceIds.filter((id) => byEvidence.has(id)).map((id) => byEvidence.get(id).citations[0].quote)
        .map((quote) => 'quote:' + quote.normalize('NFKC').toLowerCase().replace(/[\p{P}\s]+/gu, ' '))
    ] };
  });
  const groups = [];
  for (const claim of claims) {
    const matching = groups.filter((group) => claim.keys.some((key) => group.keys.has(key)));
    const members = [claim, ...matching.flatMap(({ members }) => members)];
    const keys = new Set(members.flatMap((item) => item.keys));
    for (const group of matching) groups.splice(groups.indexOf(group), 1);
    groups.push({ members, keys });
  }
  return groups.map(({ members }) => {
    const origins = unique(members.flatMap(({ origins }) => origins).filter(Boolean)).sort();
    const docIds = new Set(members.map(({ doc }) => doc.id));
    return { documentIds: candidates.filter(({ id }) => docIds.has(id)).map(({ id }) => id), originKeys: origins,
      // A known source can still qualify when several mirrors collapse into its group.
      qualifies: origins.length > 0 };
  });
}

function deriveCoverage(input, acquisition, facts, collectionState, recipeVersion = marketRecipeVersion) {
  const { queryExecutions, sourceDocuments } = acquisition;
  const groups = independentGroups(sourceDocuments, facts, recipeVersion);
  const usable = facts.filter(({ applicability }) => applicability.product === 'target');
  const gaps = [];
  for (const { queryId, provider, status, reason, errorCode } of queryExecutions) {
    if (status !== 'succeeded' || reason === 'provider_warning') {
      gaps.push({ code: 'MARKET_QUERY_INCOMPLETE', queryId, provider, reason: errorCode || reason });
    }
  }
  for (const { id, status, truncated, reason } of sourceDocuments) {
    if (option(status, ['failed', 'skipped'])) gaps.push({ code: 'MARKET_DOCUMENT_INCOMPLETE', documentId: id, reason });
    if (truncated) gaps.push({ code: 'MARKET_DOCUMENT_TRUNCATED', documentId: id });
  }
  if (collectionState) gaps.push({ code: 'MARKET_COLLECTION_STOPPED', reason: collectionState });
  if (usable.some(({ status }) => status === 'conflicting')) gaps.push({ code: 'MARKET_NUMERIC_CONFLICT' });
  if (usable.some(({ applicability }) => applicability.country === 'unknown')
    || usable.length && !usable.some(({ applicability }) => applicability.country === 'target')) {
    gaps.push({ code: 'MARKET_SCOPE_UNRESOLVED' });
  }
  return {
    targetCountry: input.country.code, targetProduct: input.product, horizon: input.horizon,
    applicability: {
      country: unique(facts.map(({ applicability }) => applicability.country)),
      product: unique(facts.map(({ applicability }) => applicability.product)),
      time: 'source_periods_only',
      sourcePeriods: unique(facts.flatMap(({ numeric }) => numeric?.period ? [numeric.period] : [])),
      forecastObserved: facts.some(({ numeric }) => numeric?.valueKind === 'forecast')
    },
    usableObservations: new Set(usable.map(({ citations }) => citations[0].quote)).size,
    independentSourceGroups: groups,
    independentBodySources: groups.filter(({ qualifies }) => qualifies).length,
    plannedDocuments: sourceDocuments.filter(({ status }) => status !== 'not_selected').length,
    unselectedDocuments: sourceDocuments.filter(({ status }) => status === 'not_selected').length,
    materialGaps: gaps
  };
}

function deriveStatus(coverage) {
  if (!coverage.usableObservations) return 'unavailable';
  return coverage.independentBodySources < 2 || coverage.materialGaps.length ? 'partial' : 'complete';
}

const actionTexts = {
  MARKET_UNSUPPORTED: '核对目标市场是否可用，并使用已配置的国家名称或代码提交新请求。',
  MARKET_NO_OBSERVATIONS: '在统计机构、行业协会或渠道目录中核查该国家与产品的原始资料。',
  MARKET_INDEPENDENT_SOURCES_NEEDED: '寻找另一家独立发布机构的完整正文，核对其是否引用同一原始报告。',
  MARKET_QUERY_INCOMPLETE: '检查未完成的搜索条件或供应商状态，恢复后显式刷新报告。',
  MARKET_DOCUMENT_INCOMPLETE: '尝试从发布机构取得原始资料或可访问的正文，核查统计口径。',
  MARKET_DOCUMENT_TRUNCATED: '查看原始文档的完整章节，确认截取范围之外是否存在限定条件。',
  MARKET_COLLECTION_STOPPED: '核对中止原因，在可用预算内显式刷新并补齐计划内资料。',
  MARKET_NUMERIC_CONFLICT: '逐项核对冲突来源的统计定义、样本边界和原始表格。',
  MARKET_SCOPE_UNRESOLVED: '确认资料明确覆盖目标国家及产品规格，再采用其中的观察。',
  MARKET_NUMERIC_SCOPE_NEEDED: '查找明确披露统计期、统计范围及适用单位和币种的原始资料。'
};

function deriveActions(input, coverage, facts) {
  const actions = new Map();
  const add = (code, ids = []) => actions.set(code, unique([...(actions.get(code) || []), ...ids]));
  const applicable = facts.filter(({ applicability }) => applicability.country === 'target' && applicability.product === 'target');
  if (!input.country.code) add('MARKET_UNSUPPORTED');
  else if (!coverage.usableObservations) add('MARKET_NO_OBSERVATIONS');
  if (coverage.usableObservations && coverage.independentBodySources < 2) {
    add('MARKET_INDEPENDENT_SOURCES_NEEDED', applicable.flatMap(({ evidenceIds }) => evidenceIds));
  }
  for (const gap of coverage.materialGaps) {
    if (gap.code === 'MARKET_NUMERIC_CONFLICT') {
      add(gap.code, facts.filter(({ status }) => status === 'conflicting').flatMap(({ evidenceIds }) => evidenceIds));
    } else add(gap.code);
  }
  if (coverage.usableObservations && !applicable.some(({ numeric }) => numeric?.unit && numeric.coverage === 'reported_aggregate')) {
    add('MARKET_NUMERIC_SCOPE_NEEDED', applicable.slice(0, 3).flatMap(({ evidenceIds }) => evidenceIds));
  }
  return [...actions].map(([code, evidenceIds]) => ({ text: actionTexts[code], reasonCodes: [code], evidenceIds }));
}

const analysisTexts = {
  source_scope: '这些观察应按来源披露的国家、产品、统计期和样本范围解读。',
  verify_snippet: '关联资料目前只有检索摘要，需取得原文后复核。',
  reconcile_conflict: '关联来源对同口径指标披露了不同读数，需查核原始表格。'
};

export function marketAnalysis(kind, factIds, facts, input) {
  const linked = factIds.map((id) => facts.find((fact) => fact.id === id));
  requireMarket(typeof kind === 'string' && Object.hasOwn(analysisTexts, kind) && linked.length && linked.every(Boolean)
    && unique(factIds).length === factIds.length, 'analysis references');
  if (kind === 'verify_snippet') requireMarket(linked.every(({ applicability }) => applicability.source === 'snippet'), 'snippet analysis');
  if (kind === 'reconcile_conflict') {
    requireMarket(linked.every(({ status }) => status === 'conflicting') && linked.some((left, index) =>
      linked.slice(index + 1).some((right) => numericComparisonKey(left, input) === numericComparisonKey(right, input) && numericMagnitude(left.numeric) !== numericMagnitude(right.numeric))),
    'conflict analysis');
  }
  return { id: 'analysis_' + kind, kind, text: analysisTexts[kind], status: 'inferred', factIds,
    evidenceIds: unique(linked.flatMap(({ evidenceIds }) => evidenceIds)) };
}

export function defaultSummaryFactIds(facts) {
  const prioritized = [...facts.filter(({ status }) => status === 'supported'), ...facts.filter(({ status }) => status === 'inferred')];
  const distinct = new Map();
  for (const fact of prioritized) {
    const { applicability, citations } = fact;
    if (applicability.country === 'target' && applicability.product === 'target' && !distinct.has(citations[0].quote)) {
      distinct.set(citations[0].quote, fact.id);
    }
  }
  return [...distinct.values()].slice(0, 3);
}

function marketSummary(factIds, facts, resultStatus) {
  const linked = factIds.map((id) => facts.find((fact) => fact.id === id));
  requireMarket(linked.length <= 3 && unique(factIds).length === factIds.length && linked.every((fact) =>
    fact && fact.status !== 'conflicting' && fact.applicability.country === 'target' && fact.applicability.product === 'target'
  ), 'summary references');
  const intro = {
    unavailable: '本次公开资料不足以形成有依据的目标市场结论。',
    partial: '已取得有限市场资料，仍有待核查的来源或口径。',
    complete: '本次取得了可归属至独立来源的相关公开正文。'
  }[resultStatus];
  return { text: [intro, ...linked.map((fact) => (fact.status === 'inferred' ? '待核查线索 “' : '来源原文 “')
    + fact.citations[0].quote + '”')].join(' '), factIds, evidenceIds: unique(linked.flatMap(({ evidenceIds }) => evidenceIds)) };
}

export function buildMarketReportDraft({ input, acquisition, synthesis, previousReportId, budgetUsage, evidenceOrigin, generatedAt }) {
  const { evidenceRecords, sourceDocuments, queryPlan, queryExecutions, searchObservations, pageExecutions } = acquisition;
  const facts = synthesis.facts;
  const collectionState = synthesis.collectionState ?? null;
  const coverage = deriveCoverage(input, acquisition, facts, collectionState);
  const resultStatus = deriveStatus(coverage);
  const nextSteps = deriveActions(input, coverage, facts);
  const reasons = [
    ...acquisition.reasons, ...synthesis.reasons,
    ...unique(nextSteps.flatMap(({ reasonCodes }) => reasonCodes)).map((code) => ({ code }))
  ];
  return {
    schemaVersion: 1, recipeVersion: marketRecipeVersion, previousReportId,
    inputHash: createMarketInputHash(input, { evidenceOrigin }), input,
    evidenceOrigin, generatedAt: generatedAt ?? new Date().toISOString(), collectionState,
    resultStatus, reasons, modelMode: synthesis.modelMode, summary: marketSummary(synthesis.summaryFactIds, facts, resultStatus),
    facts, analysis: synthesis.analysis,
    uncertainties: nextSteps.filter(({ reasonCodes }) => !reasonCodes.includes('MARKET_UNSUPPORTED')).map(({ reasonCodes, evidenceIds }) =>
      ({ code: reasonCodes[0], evidenceIds })),
    nextSteps, evidenceRecords, sourceDocuments, queryPlan, queryExecutions, searchObservations,
    pageExecutions, modelExecutions: synthesis.modelExecutions, coverage, budgetUsage
  };
}

function mapIds(records, label) {
  requireMarket(list(records) && records.every((entry) => object(entry) && typeof entry.id === 'string'), label);
  const map = new Map(records.map((entry) => [entry.id, entry]));
  requireMarket(map.size === records.length, label + ' duplicate ID');
  return map;
}

function validateInput(input) {
  const text = (value, min, max) => typeof value === 'string' && value.trim() === value && value.length >= min && value.length <= max;
  requireMarket(object(input) && Object.keys(input).length === 3 && text(input.product, 1, 200) && text(input.horizon, 1, 80)
    && object(input.country) && Object.keys(input.country).length === 3 && text(input.country.raw, 1, 80)
    && (input.country.code === null ? input.country.name === null
      : /^[A-Z]{2}$/.test(input.country.code) && text(input.country.name, 1, 80)), 'input');
}

function validateExecution(entry, statuses) {
  requireMarket(object(entry) && option(entry.status, statuses)
    && nullable((value) => Number.isInteger(value) && value >= 100 && value < 600, entry.httpStatus)
    && nullable(code, entry.reason), 'execution');
  const skipped = entry.status === 'skipped' && entry.startedAt === null;
  requireMarket(skipped ? entry.completedAt === null && entry.durationMs === null
    : time(entry.startedAt) && time(entry.completedAt) && count(entry.durationMs)
      && Date.parse(entry.completedAt) - Date.parse(entry.startedAt) === entry.durationMs, 'execution timing');
}

function validateSelection(documents, searchObservations) {
  requireMarket(searchObservations.length <= 30 && documents.size <= 30, 'selection counts');
  const seenRanks = new Set();
  for (const { selection, status } of documents.values()) {
    requireMarket(object(selection) && Object.keys(selection).length === 4 && Number.isInteger(selection.rank)
      && selection.rank >= 1 && selection.rank <= documents.size && !seenRanks.has(selection.rank)
      && Number.isInteger(selection.score) && selection.score >= marketSelectionScoreMin && selection.score <= marketSelectionScoreMax
      && list(selection.reasons) && unique(selection.reasons).length === selection.reasons.length
      && selection.reasons.every((reason) => marketSelectionReasonCodes.includes(reason))
      && selection.score === marketSelectionScore(selection.reasons)
      && selection.selected === (selection.rank <= marketDocumentLimit)
      && selection.selected === (status !== 'not_selected'), 'document selection');
    seenRanks.add(selection.rank);
  }
}

function validateAcquisition(report) {
  const { evidenceOrigin, evidenceRecords, sourceDocuments, searchObservations, queryPlan, queryExecutions, pageExecutions } = report;
  const evidence = mapIds(evidenceRecords, 'evidence');
  for (const record of evidenceRecords) {
    validateEvidence(record);
    requireMarket(record.origin === evidenceOrigin && url(record.sourceUrl) && isEvidenceDate(record.retrievedAt)
      && option(record.sourceType, ['search_snippet', 'public_page']), 'evidence provenance');
  }
  const documents = mapIds(sourceDocuments, 'source documents');
  const ranked = usesLocalizedMarketRules(report.recipeVersion);
  const linked = new Set();
  const marketBodyIds = catalogRecipeVersions.includes(report.recipeVersion)
    ? new Set(sourceDocuments.flatMap(({ evidenceIds }) => Array.isArray(evidenceIds) ? evidenceIds : [])) : null;
  const queries = mapIds(queryPlan, 'query plan');
  requireMarket(queries.size <= 6 && queryPlan.every((query) => query.phase === 'market'
    && typeof query.query === 'string' && query.query.length > 0 && typeof query.stage === 'string'
    && typeof query.language === 'string' && (!ranked || (query.purpose === query.stage
      && option(query.stage, ['statistics', 'industry', 'channels'])))), 'query plan');
  for (const doc of sourceDocuments) {
    requireMarket(/^doc_\d+$/.test(doc.id) && url(doc.url) && nullable(url, doc.finalUrl) && nullable(isEvidenceDate, doc.retrievedAt)
      && option(doc.status, ['succeeded', 'failed', 'skipped', 'not_selected']) && nullable(code, doc.reason)
      && nullable((value) => Number.isInteger(value) && value >= 100 && value < 600, doc.httpStatus)
      && nullable((value) => typeof value === 'string' && hashPattern.test(value), doc.bodyHash)
      && typeof doc.truncated === 'boolean' && list(doc.evidenceIds) && list(doc.attributionEvidenceIds),
    'source document');
    const catalog = marketBodyIds && Object.hasOwn(doc, 'catalogEntries') ? doc.catalogEntries : [];
    requireMarket(list(catalog) && catalog.length <= CATALOG_ENTRY_LIMIT
      && (doc.status === 'succeeded' || !catalog.length), 'catalog entries');
    const catalogTitles = new Set();
    for (const entry of catalog) {
      requireMarket(object(entry) && Object.keys(entry).length === 4 && entry.marketApplicability === 'unknown'
        && option(entry.context, ['heading', 'list_item', 'product_link'])
        && nullable((link) => url(link) && safeOriginalLink(link, doc.finalUrl) === link, entry.productUrl)
        && !marketBodyIds.has(entry.evidenceId), 'catalog entry');
      const item = evidence.get(entry.evidenceId);
      requireMarket(item?.sourceType === 'public_page' && item.sourceUrl === doc.finalUrl && item.retrievedAt === doc.retrievedAt
        && matchesCatalogEntryTitle(item.excerpt, report.input, report.recipeVersion), 'catalog evidence');
      const key = item.excerpt.normalize('NFKC').toLowerCase();
      requireMarket(!catalogTitles.has(key), 'duplicate catalog evidence');
      catalogTitles.add(key);
      linked.add(entry.evidenceId);
    }
    requireMarket(doc.evidenceIds.length <= 8 && unique(doc.evidenceIds).length === doc.evidenceIds.length
      && (doc.status === 'succeeded' ? doc.finalUrl && doc.retrievedAt && doc.bodyHash &&
        doc.httpStatus >= 200 && doc.httpStatus < 300 && (doc.evidenceIds.length || catalog.length) && doc.reason === null
        : doc.evidenceIds.length === 0 && (doc.status === 'not_selected' ? doc.reason === null : code(doc.reason))), 'document status');
    for (const id of doc.evidenceIds) {
      const item = evidence.get(id);
      requireMarket(item?.sourceType === 'public_page' && item.sourceUrl === doc.finalUrl && item.retrievedAt === doc.retrievedAt,
        'document evidence');
      linked.add(id);
    }
    requireMarket(doc.attributionEvidenceIds.every((id) => doc.evidenceIds.includes(id)), 'source attribution references');
    const { publisher, originalSource, originalSourceUrl, isReproduction, attributionEvidenceIds, evidenceContext,
      publisherContext, evidenceAttribution } = doc;
    const hasScopedContext = option(report.recipeVersion, scopedRecipeVersions);
    const hasContext = report.recipeVersion !== legacyRecipeVersion;
    const hasSourceScope = usesSourceScopedMarketRules(report.recipeVersion);
    if (hasSourceScope && Object.hasOwn(doc, 'publisherContext')) {
      requireMarket(doc.status === 'succeeded' && object(publisherContext)
        && validPublisherContext(publisherContext, doc.finalUrl, report.recipeVersion), 'document publisher context');
    }
    if (hasContext) {
      requireMarket(list(evidenceContext) && evidenceContext.length === doc.evidenceIds.length
        && evidenceContext.every((location, index) => object(location) && location.evidenceId === doc.evidenceIds[index]
          && count(location.block) && count(location.sentence) && list(location.scope)
          && (!hasScopedContext || typeof location.atEndOfBlock === 'boolean')
          && (!hasSourceScope || typeof location.table === 'boolean')
          && (report.recipeVersion !== marketAttributionRecipeVersion || typeof location.quoted === 'boolean')
          && location.scope.every((part, depth) => count(part) && part > (location.scope[depth - 1] ?? 0))
          && list(location.links) && location.links.length <= 4 && unique(location.links).length === location.links.length
          && location.links.every((link) => url(link) && safeOriginalLink(link, doc.finalUrl) === link)
          && (!location.links.length || isAttribution(evidence.get(location.evidenceId).excerpt, hasScopedContext, report.recipeVersion)))
        && unique(evidenceContext.map(({ block, sentence }) => block + ':' + sentence)).length === evidenceContext.length, 'document evidence context');
    }
    const claims = deriveAttribution(doc.evidenceIds.map((id) => evidence.get(id)), hasContext ? evidenceContext : undefined,
      doc.finalUrl, hasScopedContext, report.recipeVersion, publisherContext ?? null);
    const stored = { publisher, originalSource, isReproduction, attributionEvidenceIds,
      ...(hasContext ? { originalSourceUrl } : {}), ...(hasSourceScope ? { evidenceAttribution } : {}) };
    requireMarket(isDeepStrictEqual(claims, stored), 'source attribution');
  }
  requireMarket(list(searchObservations) && list(queryExecutions) && list(pageExecutions), 'execution lists');
  if (ranked) validateSelection(documents, searchObservations);
  const matchedCandidates = new Set();
  for (const match of searchObservations) {
    const record = evidence.get(match.evidenceId);
    const query = queries.get(match.queryId);
    const document = documents.get(match.documentId);
    requireMarket(query && document && match.query === query.query
      && record?.sourceType === 'search_snippet' && record.sourceUrl === match.sourceUrl && record.title === match.title
      && record.retrievedAt === match.retrievedAt && record.provider === match.provider
      && record.sourceRecordId === match.sourceRecordId && time(match.discoveredAt)
      && typeof match.snippet === 'string' && match.snippet.slice(0, 320) === record.excerpt, 'search observation');
    if (ranked) {
      requireMarket(documentKey(document.url) === documentKey(match.sourceUrl) && match.language === query.language
        && match.stage === query.stage, 'search candidate');
      matchedCandidates.add(document.id);
    }
    linked.add(match.evidenceId);
  }
  requireMarket(!ranked || matchedCandidates.size === documents.size, 'search candidate references');
  requireMarket(evidence.size === linked.size, 'unlinked evidence');
  for (const entry of queryExecutions) {
    validateExecution(entry, ['succeeded', 'failed', 'skipped']);
    const query = queries.get(entry.queryId);
    requireMarket(query && entry.phase === 'market' && query.stage === entry.stage
      && nullable(count, entry.resultCount) && nullable(code, entry.errorCode), 'query execution');
  }
  requireMarket(queryPlan.every(({ id }) => queryExecutions.some(({ queryId }) => queryId === id)), 'query receipts');
  for (const entry of pageExecutions) {
    validateExecution(entry, ['succeeded', 'failed', 'skipped']);
    requireMarket(url(entry.url) && typeof entry.host === 'string' && count(entry.attempt)
      && (entry.transportStarted === undefined || typeof entry.transportStarted === 'boolean'), 'page execution');
  }
  return evidence;
}

function validateModelAttempt(entry) {
  const { validation, status, reason, httpStatus } = entry;
  requireMarket(Object.keys(entry).length === 9 && object(validation) && Object.keys(validation).length === 3
    && ['json', 'business', 'rejectionCode'].every((field) => Object.hasOwn(validation, field)), 'model execution validation');
  const { json, business, rejectionCode } = validation;
  const httpSucceeded = httpStatus >= 200 && httpStatus < 300;
  let consistent;
  if (status === 'succeeded') {
    consistent = reason === null && httpSucceeded && json === 'parsed' && business === 'accepted' && rejectionCode === null;
  } else if (status === 'failed' && reason === 'model_candidate_rejected') {
    consistent = httpSucceeded && json === 'parsed' && business === 'rejected' && option(rejectionCode, marketCandidateRejectionCodes);
  } else if (status === 'failed' && reason === 'model_invalid_json') {
    consistent = httpSucceeded && json === 'invalid' && business === 'not_run' && rejectionCode === null;
  } else {
    const canSkipValidation = status === 'cancelled' ? option(reason, ['cancelled', 'deadline_exceeded'])
      : option(reason, ['model_connection_error', 'model_request_timeout'])
        || (reason === 'model_http_error' && httpStatus !== null && !httpSucceeded)
        || (option(reason, ['model_business_error', 'model_incomplete_response']) && httpSucceeded);
    consistent = canSkipValidation && json === 'not_run' && business === 'not_run' && rejectionCode === null;
  }
  requireMarket(consistent, 'model execution validation');
}

function validateBudget(report) {
  const { budgetUsage: budget, queryExecutions, pageExecutions, modelExecutions, modelMode } = report;
  requireMarket(list(modelExecutions) && modelExecutions.length <= 2 && option(modelMode, ['not_used', 'local', 'openai', 'local_fallback']), 'model mode');
  for (const [index, entry] of modelExecutions.entries()) {
    validateExecution(entry, ['succeeded', 'failed', 'cancelled']);
    requireMarket(entry.attemptId === 'model_' + (index + 1) && entry.protocol === ['responses', 'chat_completions'][index]
      && (!index || modelExecutions[index - 1].status === 'failed'),
      'model execution');
    if (report.recipeVersion === idReferenceMarketRecipeVersion || usesSourceScopedMarketRules(report.recipeVersion)) validateModelAttempt(entry);
  }
  const hasSuccess = modelExecutions.some(({ status }) => status === 'succeeded');
  requireMarket(modelMode === 'openai' ? hasSuccess && modelExecutions.at(-1).status === 'succeeded'
    : !hasSuccess && (modelMode === 'local_fallback') === Boolean(modelExecutions.length), 'model receipt');
  requireMarket(object(budget) && object(budget.limits) && count(budget.search) && count(budget.page)
    && count(budget.modelRequests) && count(budget.activeDurationMs) && count(budget.wallDurationMs)
    && budget.search === queryExecutions.filter((entry) => entry.transportStarted ?? entry.status !== 'skipped').length
    && budget.page === pageExecutions.filter((entry) => entry.transportStarted ?? entry.status !== 'skipped').length
    && budget.modelRequests === modelExecutions.length && budget.search <= budget.limits.maxSearchCalls
    && budget.page <= budget.limits.maxPageRequests && (budget.limits.maxModelRequests === undefined || budget.modelRequests <= budget.limits.maxModelRequests)
    && budget.activeDurationMs <= budget.limits.activeTimeoutMs && budget.wallDurationMs >= budget.activeDurationMs
    && time(budget.startedAt) && time(budget.deadlineAt)
    && Date.parse(budget.deadlineAt) - Date.parse(budget.startedAt) === budget.limits.activeTimeoutMs
    && list(budget.reasons) && budget.reasons.every(code) && budget.cost === null, 'budget');
}

export function validateMarketReport(report) {
  requireMarket(object(report) && report.schemaVersion === 1 && option(report.recipeVersion, [legacyRecipeVersion, previousRecipeVersion, ...scopedRecipeVersions])
    && typeof report.id === 'string' && reportIdPattern.test(report.id) && count(report.version) && report.version > 0
    && (report.version === 1 ? report.previousReportId === null : typeof report.previousReportId === 'string'
      && reportIdPattern.test(report.previousReportId) && report.previousReportId !== report.id)
    && validOrigin(report.evidenceOrigin) && time(report.generatedAt)
    && nullable((state) => option(state, ['cancelled', 'deadline_exceeded']), report.collectionState), 'identity');
  validateInput(report.input);
  requireMarket(report.inputHash === createMarketInputHash(report.input, report), 'input hash');
  const evidence = validateAcquisition(report);
  validateBudget(report);
  const grounded = mapIds(buildMarketFacts(report.input, report, report.recipeVersion), 'grounded facts');
  const facts = mapIds(report.facts, 'facts');
  requireMarket(facts.size === grounded.size, 'fact coverage');
  for (const fact of report.facts) {
    validateFact(fact, evidence);
    requireMarket(isDeepStrictEqual(fact, grounded.get(fact.id)), 'fact grounding');
  }
  const coverage = deriveCoverage(report.input, report, report.facts, report.collectionState, report.recipeVersion);
  requireMarket(isDeepStrictEqual(coverage, report.coverage) && report.resultStatus === deriveStatus(coverage)
    && (report.modelMode === 'not_used') === !coverage.usableObservations, 'coverage');
  requireMarket(object(report.summary) && list(report.summary.factIds) && isDeepStrictEqual(report.summary,
    marketSummary(report.summary.factIds, report.facts, report.resultStatus)), 'summary');
  mapIds(report.analysis, 'analysis');
  for (const item of report.analysis) {
    requireMarket(list(item.factIds) && isDeepStrictEqual(item, marketAnalysis(item.kind, item.factIds, report.facts, report.recipeVersion === legacyRecipeVersion ? null : report.input)), 'analysis');
  }
  const steps = deriveActions(report.input, coverage, report.facts);
  const uncertainties = steps.filter(({ reasonCodes }) => !reasonCodes.includes('MARKET_UNSUPPORTED')).map(({ reasonCodes, evidenceIds }) =>
    ({ code: reasonCodes[0], evidenceIds }));
  requireMarket(isDeepStrictEqual(steps, report.nextSteps) && isDeepStrictEqual(uncertainties, report.uncertainties)
    && list(report.reasons) && report.reasons.every((reason) => object(reason) && code(reason.code)), 'gaps and follow-up');
  return true;
}
