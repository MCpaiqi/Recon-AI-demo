const reasonLabels = new Map([
  ['MARKET_UNSUPPORTED', '目标国家暂未配置'],
  ['MARKET_NO_OBSERVATIONS', '缺少可用市场观察'],
  ['MARKET_INDEPENDENT_SOURCES_NEEDED', '需要更多独立正文来源'],
  ['MARKET_QUERY_INCOMPLETE', '搜索未完整执行'],
  ['MARKET_DOCUMENT_INCOMPLETE', '计划内正文未完整取得'],
  ['MARKET_DOCUMENT_TRUNCATED', '正文被截取'],
  ['MARKET_COLLECTION_STOPPED', '采集提前停止'],
  ['MARKET_NUMERIC_CONFLICT', '同口径数字存在冲突'],
  ['MARKET_SCOPE_UNRESOLVED', '资料适用范围待核查'],
  ['MARKET_NUMERIC_SCOPE_NEEDED', '需要核查数字口径'],
  ['MARKET_NO_SEARCH_RESULTS', '搜索无结果'],
  ['MARKET_LOCAL_TERMS_LIMITED', '本地语言搜索词有限'],
  ['MARKET_BUDGET_CAPPED', '采集预算已收紧'],
  ['MARKET_INVALID_BUDGET_SETTING', '采集预算设置无效'],
  ['MARKET_MODEL_CONFIGURATION_INVALID', '模型配置无效'],
  ['MARKET_MODEL_DISABLED_BY_BUDGET', '预算未启用模型'],
  ['MARKET_MODEL_ERROR', '模型调用异常'],
  ['MARKET_MODEL_INPUT_TRUNCATED', '模型输入范围受限'],
  ['MARKET_MODEL_LOCAL_FALLBACK', '已使用本地整理'],
  ['MARKET_MODEL_NOT_CONFIGURED', '未配置模型'],
  ['MARKET_MODEL_PROTOCOL_FALLBACK', '已使用备用模型协议']
]);

const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value) => typeof value === 'string' && value.trim().length > 0;
const scalar = (value) => typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value) ? value : null;
const fields = (item, keys) => Object.fromEntries(keys.split(' ').map((key) => [key, scalar(item?.[key])]));
const list = (items) => Array.isArray(items) ? items : [];
const ids = (items) => list(items).filter(text);
const recordId = (value) => text(value) && !/[\uD800-\uDFFF]/u.test(value);
const uniqueRecordIds = (items) => Array.isArray(items) && items.every((item) => object(item) && recordId(item.id))
  && new Set(items.map(({ id }) => id)).size === items.length;

export const isMarketReportId = (value) => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);

export function safeMarketSourceUrl(value) {
  if (typeof value !== 'string' || !/^https?:\/\/[^/\\\s]/i.test(value) || /[\u0000-\u0020\u007f\\]/u.test(value)) return null;
  if (value.split(/[/?#]/u)[2]?.includes('@')) return null;
  try {
    const url = new URL(value);
    return !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

function requireReport(condition) {
  if (!condition) throw Object.assign(new Error('服务响应缺少可识别的市场简报字段。'), { code: 'INVALID_MARKET_REPORT_RESPONSE' });
}

function reference(byId, id) {
  return { id, referenceStatus: byId.has(id) ? 'resolved' : 'missing' };
}

function reasons(entries, evidenceById) {
  return list(entries).map((entry) => {
    const detail = fields(typeof entry === 'string' ? { code: entry } : entry, 'code message reason queryId documentId provider setting');
    return { ...detail, label: reasonLabels.get(detail.code) ?? detail.code ?? detail.message ?? '原因未知',
      evidenceLinks: ids(entry?.evidenceIds).map((id) => reference(evidenceById, id)) };
  });
}

function executions(report) {
  const common = 'status httpStatus reason startedAt completedAt durationMs transportStarted';
  const queryPlan = new Map(list(report.queryPlan).map((query) => [query.id, query]));
  const project = (items, map) => Array.isArray(items) ? items.map(map) : null;
  return {
    queries: project(report.queryExecutions, (entry) => ({
      ...fields(entry, common + ' queryId provider stage phase resultCount errorCode attempt'),
      ...fields(queryPlan.get(entry.queryId), 'query language')
    })),
    pages: project(report.pageExecutions, (entry) => ({
      ...fields(entry, common + ' url host attempt'), href: safeMarketSourceUrl(entry.url)
    })),
    models: project(report.modelExecutions, (entry) => fields(entry, common + ' attemptId protocol'))
  };
}

function projectAttribution(document) {
  const evidenceIds = new Set(ids(document.evidenceIds));
  return new Map(list(document.evidenceAttribution)
    .filter((row) => evidenceIds.has(row?.evidenceId) && ['first_party', 'third_party', 'reprint', 'unresolved'].includes(row.kind))
    .map((row) => [row.evidenceId, {
      ...fields(row, 'evidenceId subject originalSource originalSourceUrl kind'),
      originalHref: safeMarketSourceUrl(row.originalSourceUrl)
    }]));
}

export function projectMarketReport(report) {
  requireReport(object(report) && report.schemaVersion === 1 && isMarketReportId(report.id)
    && Number.isSafeInteger(report.version) && report.version > 0 && text(report.recipeVersion)
    && typeof report.inputHash === 'string' && /^[a-f0-9]{64}$/.test(report.inputHash)
    && (report.version === 1 ? report.previousReportId === null
      : isMarketReportId(report.previousReportId) && report.previousReportId !== report.id)
    && ['live', 'fixture'].includes(report.evidenceOrigin)
    && text(report.generatedAt) && Number.isFinite(Date.parse(report.generatedAt))
    && ['complete', 'partial', 'unavailable'].includes(report.resultStatus)
    && object(report.input) && text(report.input.product) && text(report.input.horizon)
    && object(report.input.country) && text(report.input.country.raw)
    && (report.input.country.code === null ? report.input.country.name === null
      : typeof report.input.country.code === 'string' && /^[A-Z]{2}$/.test(report.input.country.code) && text(report.input.country.name))
    && object(report.summary) && text(report.summary.text)
    && Array.isArray(report.summary.factIds) && Array.isArray(report.summary.evidenceIds)
    && object(report.coverage) && object(report.budgetUsage));
  for (const key of ['facts', 'sourceDocuments', 'evidenceRecords']) {
    requireReport(uniqueRecordIds(report[key]));
  }
  for (const key of ['analysis', 'reasons', 'uncertainties', 'nextSteps']) {
    requireReport(Array.isArray(report[key]) && report[key].every(object));
  }

  const scopedAttribution = report.recipeVersion === 'market-report-v14';
  const attributionsByDocument = new Map();
  const documentsByEvidence = new Map();
  for (const doc of report.sourceDocuments) {
    if (scopedAttribution) attributionsByDocument.set(doc.id, projectAttribution(doc));
    for (const id of ids(doc.evidenceIds)) {
      if (!documentsByEvidence.has(id)) documentsByEvidence.set(id, []);
      documentsByEvidence.get(id).push(doc);
    }
  }
  const evidenceRecords = report.evidenceRecords.map((record) => {
    const documents = documentsByEvidence.get(record.id) ?? [];
    const document = documents[0];
    return {
      ...fields(record, 'id title sourceType sourceUrl excerpt origin provider publisher sourceRecordId retrievedAt publishedAt eventAt'),
      publisher: scalar(record.publisher ?? document?.publisher),
      href: safeMarketSourceUrl(record.sourceUrl), documentIds: documents.map(({ id }) => id),
      ...(scopedAttribution ? { attribution: attributionsByDocument.get(document?.id)?.get(record.id) ?? null } : {})
    };
  });
  const evidenceById = new Map(evidenceRecords.map((entry) => [entry.id, entry]));
  const facts = report.facts.map((fact) => {
    const citations = list(fact.citations).map((citation) => {
      const detail = fields(citation, 'evidenceId quote');
      const evidence = evidenceById.get(detail.evidenceId) ?? null;
      const resolved = evidence && text(detail.quote) && evidence.excerpt === detail.quote;
      return { ...detail, evidence, referenceStatus: resolved ? 'resolved' : 'missing' };
    });
    const evidenceIds = ids(fact.evidenceIds);
    const resolved = citations.length > 0 && citations.every(({ referenceStatus }) => referenceStatus === 'resolved')
      && evidenceIds.every((id) => citations.some(({ evidenceId }) => evidenceId === id));
    return {
      ...fields(fact, 'id field value status verifiedAt'), applicability: fields(fact.applicability, 'country product source'),
      numeric: object(fact.numeric) ? fields(fact.numeric, 'measure rawValue scale unit currency geography productOrHs period valueKind coverage basis') : null,
      evidenceIds, citations, referenceStatus: resolved ? 'resolved' : 'missing'
    };
  });
  const factsById = new Map(facts.map((entry) => [entry.id, entry]));
  const withLinks = (entry) => ({
    ...fields(entry, 'kind text'), reasonCodes: ids(entry.reasonCodes),
    factLinks: ids(entry.factIds).map((id) => reference(factsById, id)),
    evidenceLinks: ids(entry.evidenceIds).map((id) => reference(evidenceById, id))
  });
  const sourceDocuments = report.sourceDocuments.map((doc) => ({
    ...fields(doc, 'id url finalUrl status reason retrievedAt httpStatus publisher originalSource originalSourceUrl isReproduction truncated'),
    href: safeMarketSourceUrl(doc.finalUrl ?? doc.url), originalHref: safeMarketSourceUrl(doc.originalSourceUrl),
    evidenceLinks: ids(doc.evidenceIds).map((id) => reference(evidenceById, id)),
    attributionLinks: ids(doc.attributionEvidenceIds).map((id) => reference(evidenceById, id)),
    ...(scopedAttribution ? { evidenceAttribution: [...attributionsByDocument.get(doc.id).values()] } : {})
  }));
  const { coverage, budgetUsage } = report;
  return {
    identity: fields(report, 'id version previousReportId inputHash recipeVersion evidenceOrigin generatedAt'),
    input: { ...fields(report.input, 'product horizon'), country: fields(report.input.country, 'raw code name') },
    ...fields(report, 'resultStatus modelMode collectionState'),
    summary: withLinks(report.summary), facts, analysis: report.analysis.map(withLinks),
    nextSteps: report.nextSteps.map((step) => ({ ...withLinks(step), reasonCodes: ids(step.reasonCodes) })),
    uncertainties: reasons(report.uncertainties, evidenceById), reasons: reasons(report.reasons, evidenceById),
    coverage: {
      ...fields(coverage, 'targetCountry targetProduct horizon usableObservations independentBodySources plannedDocuments unselectedDocuments'),
      applicability: {
        ...fields(coverage.applicability, 'time forecastObserved'), country: ids(coverage.applicability?.country),
        product: ids(coverage.applicability?.product), sourcePeriods: ids(coverage.applicability?.sourcePeriods)
      },
      independentSourceGroups: Array.isArray(coverage.independentSourceGroups) ? coverage.independentSourceGroups.map((group) => ({
        ...fields(group, 'qualifies'), documentIds: ids(group.documentIds), originKeys: ids(group.originKeys)
      })) : null,
      materialGaps: reasons(coverage.materialGaps, evidenceById)
    },
    sourceDocuments, evidenceRecords, executions: executions(report),
    budgetUsage: {
      ...fields(budgetUsage, 'search page modelRequests activeDurationMs wallDurationMs startedAt deadlineAt cost'),
      limits: fields(budgetUsage.limits, 'maxSearchCalls maxPageRequests maxModelRequests activeTimeoutMs pageConcurrency perHostConcurrency'),
      reasons: reasons(budgetUsage.reasons, evidenceById)
    }
  };
}
