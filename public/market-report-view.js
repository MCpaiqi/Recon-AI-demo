import { createHackathonTradeSection } from './hackathon-trade-view.js';
import { createWorkflowSteps } from './workflow-steps.js';

const resultLabels = { complete: '资料覆盖完整', partial: '资料有限', unavailable: '暂无可用结论' };
const factLabels = { supported: '有来源支持', inferred: '待核查线索', conflicting: '来源读数冲突' };
const originLabels = { fixture: '固定样本', live: '实际采集' };
const modelLabels = { not_used: '未使用', local: '本地整理', openai: '远程模型', local_fallback: '本地回退' };
const typeLabels = { public_page: '来源正文', search_snippet: '搜索摘要' };
const attributionLabels = { first_party: '第一方披露', third_party: '第三方陈述，原始来源未确认',
  reprint: '转载', unresolved: '原始来源未确认' };
const documentLabels = { succeeded: '已取得正文', failed: '采集失败', skipped: '跳过采集', not_selected: '未选入采集计划' };
const executionLabels = { succeeded: '成功', failed: '失败', skipped: '跳过', cancelled: '已中止' };
const scopeLabels = { target: '匹配目标', broader: '范围更广', other: '其他范围', unknown: '未知', body: '正文', snippet: '摘要' };
const coverageLabels = { reported_aggregate: '来源披露的总体', sample: '样本', single_observation: '单个观察', unknown: '未知' };
const valueKindLabels = { observed: '已观察', forecast: '预测' };
const measures = { import_value: '进口额', export_value: '出口额', retail_sales: '零售销售额',
  market_size: '市场规模', import_volume: '进口量', export_volume: '出口量' };

const show = (value) => value === null || value === undefined || value === '' ? '未知' : String(value);
const label = (labels, value) => Object.hasOwn(labels, value) ? labels[value] : show(value);
const yesNo = (value) => value === true ? '是' : value === false ? '否' : null;
const ms = (value) => value == null ? '未知' : value + ' ms';

function element(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  node.append(...children.flat().filter((child) => child != null));
  return node;
}

function dataList(rows) {
  return element('dl', { class: 'market-data' }, rows.map(([name, value]) =>
    element('div', {}, element('dt', {}, name), element('dd', {}, show(value)))));
}

function list(items, className = '') {
  return element('ul', { class: className }, items.map((item) => element('li', {}, item)));
}

function section(title, ...children) {
  return element('section', { class: 'market-section' }, element('h3', {}, title), ...children);
}

function disclosure(title, ...children) {
  return element('details', { class: 'market-disclosure' }, element('summary', {}, title), ...children);
}

function externalLink(href, text) {
  return href ? element('a', { href, target: '_blank', rel: 'noopener noreferrer' }, show(text)) : show(text);
}

function targetId(kind, id) {
  return 'market-' + kind + '-' + encodeURIComponent(String(id));
}

function referenceLink(kind, id, referenceStatus, text) {
  const missing = kind === 'fact' ? '事实不可定位' : kind === 'document' ? '文档不可定位' : '来源不可定位';
  return referenceStatus === 'resolved'
    ? element('a', { href: '#' + targetId(kind, id), 'data-market-jump': targetId(kind, id) }, text)
    : element('span', { class: 'market-muted' }, missing + '（' + show(id) + '）');
}

function references(entry) {
  const links = [
    ...(entry.factLinks ?? []).map(({ id, referenceStatus }) => referenceLink('fact', id, referenceStatus, '事实 ' + id)),
    ...(entry.evidenceLinks ?? []).map(({ id, referenceStatus }) => referenceLink('evidence', id, referenceStatus, '证据 ' + id))
  ];
  return links.length ? list(links, 'market-links') : null;
}

function diagnostics(entries, documentIds = new Set()) {
  return list(entries.map((entry) => element('div', {},
    element('strong', {}, entry.label),
    entry.code && entry.code !== entry.label ? element('small', {}, entry.code) : null,
    entry.message && entry.message !== entry.label ? element('p', {}, entry.message) : null,
    entry.queryId ? element('small', {}, '查询 ' + entry.queryId) : null,
    entry.documentId ? referenceLink('document', entry.documentId,
      documentIds.has(entry.documentId) ? 'resolved' : 'missing', '文档 ' + entry.documentId) : null,
    entry.provider || entry.reason || entry.setting ? element('small', {},
      [entry.provider, entry.reason, entry.setting].filter(Boolean).join(' · ')) : null,
    references(entry))), 'market-diagnostics');
}

function evidenceMetadata(evidence) {
  const { attribution } = evidence;
  const publisherLabel = attribution === undefined ? '发布机构' : '页面发布者';
  const rows = [
    ['标题', evidence.title], [publisherLabel, evidence.publisher], ['来源类型', label(typeLabels, evidence.sourceType)],
    ['抓取时间', evidence.retrievedAt], ['发布时间', evidence.publishedAt], ['事件时间', evidence.eventAt],
    ['采集服务', evidence.provider], ['原始记录 ID', evidence.sourceRecordId]
  ];
  if (attribution) {
    rows.push(['引文归属', label(attributionLabels, attribution.kind)], ['陈述主体', attribution.subject]);
    if (attribution.kind === 'first_party') rows.push(['原始来源', attribution.originalSource]);
    if (attribution.kind === 'reprint') rows.push(['原始来源声明', attribution.originalSource]);
  } else if (attribution === null && evidence.sourceType === 'public_page') {
    rows.push(['引文归属', attributionLabels.unresolved]);
  }
  return [dataList(rows), declaredSourceLink(attribution)];
}

function citationCard({ evidenceId, quote, evidence, referenceStatus }) {
  return element('li', { 'data-market-citation': show(evidenceId) },
    element('blockquote', {}, show(quote)),
    referenceLink('evidence', evidenceId, referenceStatus, '定位来源记录'),
    referenceStatus === 'resolved' ? element('p', {}, externalLink(evidence.href, evidence.sourceUrl)) : null,
    referenceStatus === 'resolved' ? evidenceMetadata(evidence) : null);
}

function factCard(fact) {
  const { numeric, applicability } = fact;
  return element('article', { id: targetId('fact', fact.id), 'data-market-fact-id': fact.id, tabindex: '-1', class: 'market-fact' },
    element('div', { class: 'market-card-title' },
      element('h4', {}, numeric ? label(measures, numeric.measure) : show(fact.field)),
      element('span', { class: 'market-fact-status' }, fact.referenceStatus === 'resolved'
        ? label(factLabels, fact.status) : '来源不可定位 · ' + show(fact.status))),
    numeric ? dataList([
      ['原读数', numeric.rawValue], ['记录值', fact.value], ['量级（乘数）', numeric.scale],
      ['单位', numeric.unit], ['币种', numeric.currency], ['指标', numeric.measure],
      ['统计地区', numeric.geography], ['产品或 HS', numeric.productOrHs], ['来源统计期', numeric.period],
      ['观测类型', label(valueKindLabels, numeric.valueKind)], ['覆盖口径', label(coverageLabels, numeric.coverage)], ['依据', numeric.basis]
    ]) : element('p', {}, show(fact.value)),
    dataList([['目标国家关系', label(scopeLabels, applicability.country)], ['目标产品关系', label(scopeLabels, applicability.product)],
      ['资料形式', label(scopeLabels, applicability.source)]]),
    fact.citations.length ? disclosure('查看原文与逐值来源',
      element('ul', { class: 'market-citations' }, fact.citations.map(citationCard))) : null);
}

function evidenceCard(evidence) {
  return element('article', { id: targetId('evidence', evidence.id), 'data-market-evidence-id': evidence.id, tabindex: '-1' },
    element('h4', {}, show(evidence.title)), element('p', { class: 'market-muted' }, evidence.id),
    element('blockquote', {}, show(evidence.excerpt)), evidenceMetadata(evidence),
    element('p', {}, externalLink(evidence.href, evidence.sourceUrl)));
}

function declaredSourceLink(source) {
  return source?.originalSourceUrl
    ? element('p', {}, '页面声明的原始链接 ', externalLink(source.originalHref, source.originalSourceUrl))
    : null;
}

function documentCard(entry) {
  const scoped = entry.evidenceAttribution !== undefined;
  return element('article', { id: targetId('document', entry.id), tabindex: '-1' },
    element('h4', {}, entry.id + ' · ' + label(documentLabels, entry.status)),
    element('p', {}, externalLink(entry.href, entry.finalUrl ?? entry.url)),
    entry.finalUrl && entry.finalUrl !== entry.url ? dataList([['请求 URL', entry.url]]) : null,
    dataList([scoped ? ['页面发布者', entry.publisher] : ['发布机构', entry.publisher],
      ...(!scoped || entry.isReproduction ? [['原始来源声明', entry.originalSource]] : []),
      ...(!scoped ? [['是否转载', yesNo(entry.isReproduction)]] : []),
      ['抓取时间', entry.retrievedAt], ['HTTP', entry.httpStatus], ['采集原因', entry.reason], ['正文截取', yesNo(entry.truncated)]]),
    declaredSourceLink(entry),
    entry.attributionLinks.length ? element('div', {}, element('strong', {}, '来源归属引文'),
      references({ evidenceLinks: entry.attributionLinks })) : null,
    references(entry));
}

function textEntries(items) {
  return list(items.map((item) => element('div', {}, element('p', {}, show(item.text)),
    item.reasonCodes?.length ? element('small', {}, item.reasonCodes.join(' · ')) : null, references(item))), 'market-text-entries');
}

function countUsage(usage) {
  return [['搜索', usage.search], ['抓页', usage.page], ['模型请求', usage.modelRequests], ['主动耗时', ms(usage.activeDurationMs)]];
}

function executionDetails(title, rows, describe) {
  return disclosure(title, rows?.length ? list(rows.map((entry) => element('div', {},
    ...describe(entry),
    dataList([['状态', label(executionLabels, entry.status)], ['HTTP', entry.httpStatus],
      ['实际传输', yesNo(entry.transportStarted)], ['原因', entry.reason ?? entry.errorCode],
      ['开始', entry.startedAt], ['结束', entry.completedAt], ['耗时', ms(entry.durationMs)]]))), 'market-executions')
    : element('p', {}, rows ? '无执行记录。' : '执行记录未知。'));
}

function renderReport(report, tradeController) {
  const { identity, input, summary, coverage, sourceDocuments, evidenceRecords, executions, budgetUsage, modelMode } = report;
  const documents = new Set(sourceDocuments.map(({ id }) => id));
  const country = [input.country.raw, ...new Set([input.country.name, input.country.code])].filter(Boolean);
  const { limits } = budgetUsage;
  return element('article', { 'data-market-report-id': identity.id, class: 'market-report-content' },
    createWorkflowSteps('market'),
    element('header', { class: 'market-report-header' },
      element('div', { class: 'market-card-title' },
        element('h2', {}, input.product),
        element('span', { class: 'market-result', 'data-result-status': report.resultStatus }, label(resultLabels, report.resultStatus))),
      element('p', { class: 'market-project-scope' }, [...new Set(country)].join(' / ') + ' · ' + input.horizon),
      element('p', { class: 'market-summary' }, summary.text), references(summary),
      identity.evidenceOrigin === 'fixture' ? element('span', { class: 'h2-demo' }, 'Demo · 固定样本') : null,
      identity.evidenceOrigin === 'live' ? element('span', { class: 'market-saved-label' }, '已保存的实际采集报告') : null,
      input.country.code ? element('div', { class: 'h2-market-action' },
        element('button', { type: 'button', class: 'primary-button', 'data-market-find-prospects': identity.id },
          '从这个市场查找潜客')) : null,
      disclosure('报告标识', dataList([['版本', 'v' + identity.version], ['生成时间', identity.generatedAt],
        ['取证模式', label(originLabels, identity.evidenceOrigin)], ['模型模式', label(modelLabels, modelMode)],
        ['报告 ID', identity.id], ['上一版 ID', identity.previousReportId],
        ['报告配方', identity.recipeVersion], ['输入指纹', identity.inputHash]]))),
    tradeController ? createHackathonTradeSection(identity.id, tradeController) : null,
    section('事实与逐值引用', report.facts.length ? report.facts.map(factCard) : element('p', {}, '本版没有可展示的市场事实。')),
    report.analysis.length ? section('分析', textEntries(report.analysis)) : null,
    report.nextSteps.length ? section('待验证事项', textEntries(report.nextSteps)) : null,
    section('覆盖与缺口',
      dataList([['独立正文来源', coverage.independentBodySources], ['可用观察', coverage.usableObservations],
        ['计划内文档', coverage.plannedDocuments], ['未选入文档', coverage.unselectedDocuments],
        ['已取得的来源统计期', coverage.applicability.sourcePeriods.join(' · ')], ['含预测资料', yesNo(coverage.applicability.forecastObserved)],
        ['采集停止原因', report.collectionState]]),
      coverage.independentSourceGroups?.length ? disclosure('独立来源分组', list(coverage.independentSourceGroups.map((group) =>
        element('div', {}, dataList([['计入独立来源', yesNo(group.qualifies)], ['归属标识', group.originKeys.join(' · ')]]),
          list(group.documentIds.map((id) => referenceLink('document', id, documents.has(id) ? 'resolved' : 'missing', id)), 'market-links'))))) : null,
      coverage.materialGaps.length ? diagnostics(coverage.materialGaps, documents) : null,
      report.uncertainties.length ? disclosure('待确认口径', diagnostics(report.uncertainties, documents)) : null,
      report.resultStatus === 'unavailable' && report.reasons.length ? diagnostics(report.reasons, documents) : null,
      report.resultStatus !== 'unavailable' && report.reasons.length ? disclosure('报告诊断', diagnostics(report.reasons, documents)) : null),
    sourceDocuments.length || evidenceRecords.length ? section('来源记录',
      sourceDocuments.length ? disclosure('文档与原始归属', sourceDocuments.map(documentCard)) : null,
      evidenceRecords.length ? disclosure('证据原文', evidenceRecords.map(evidenceCard)) : null) : null,
    disclosure('报告生成用量',
      dataList([...countUsage(budgetUsage), ['总耗时', ms(budgetUsage.wallDurationMs)], ['费用', budgetUsage.cost]]),
      disclosure('采集上限与执行明细',
        dataList([['搜索上限', limits.maxSearchCalls], ['抓页上限', limits.maxPageRequests], ['模型请求上限', limits.maxModelRequests],
          ['抓页并发', limits.pageConcurrency], ['同主机并发', limits.perHostConcurrency], ['主动期限', ms(limits.activeTimeoutMs)],
          ['开始时间', budgetUsage.startedAt], ['预算截止时间', budgetUsage.deadlineAt]]),
        budgetUsage.reasons.length ? diagnostics(budgetUsage.reasons, documents) : null,
        executionDetails('查询记录', executions.queries, (entry) => [element('strong', {}, show(entry.query)),
          dataList([['查询 ID', entry.queryId], ['语言', entry.language], ['服务', entry.provider], ['阶段', entry.stage], ['结果数', entry.resultCount]])]),
        executionDetails('页面记录', executions.pages, (entry) => [externalLink(entry.href, entry.url),
          dataList([['主机', entry.host], ['请求次序', entry.attempt]])]),
        executionDetails('模型记录', executions.models, (entry) => [dataList([['执行 ID', entry.attemptId], ['协议', entry.protocol]])]))));
}

function attemptMessage(attempt) {
  if (!attempt) return '';
  const { method, status, error, input } = attempt;
  const reading = method === 'GET';
  if (status === 'loading') return reading ? '正在读取已保存报告…' : '正在采集市场资料 · ' + input.country + ' · ' + input.product;
  if (status === 'succeeded') {
    if (reading) return '已读取保存的报告，本次未采集。';
    return attempt.fromCache ? '读取已保存简报。' : '已取得本次市场简报。';
  }
  let message = reading ? '读取报告失败。' : '市场简报请求失败。';
  if (error.status === 429) {
    message = '市场简报请求过于频繁。';
    if (error.retryAfter) message += /^\d+$/.test(error.retryAfter)
      ? '请在 ' + error.retryAfter + ' 秒后再试。' : '可重试时间 ' + error.retryAfter + '。';
  } else if (reading && error.status === 404) message = '找不到指定报告。';
  else if (!reading && [400, 413].includes(error.status)) message = '请检查产品、目标国家及关注窗口的输入长度。';
  else if (error.kind === 'network') message = '网络连接失败。';
  else if (error.kind === 'response') message = '服务响应无法读取或核对。';
  const detail = ['NETWORK', 'HTTP'].includes(error.code) || error.kind === 'network' ? null : error.message;
  return [message, detail, reading ? null : '本次用量未确认。'].filter(Boolean).join(' ');
}

const renderedIds = new WeakMap();

export function renderMarketReport(container, snapshot, tradeController) {
  const { viewedReport, attempt, busy, storageNotice, isHistory } = snapshot;
  const articleSlot = container.querySelector('#market-report-body');
  const reportId = viewedReport?.identity.id ?? null;
  if (reportId !== renderedIds.get(articleSlot)) {
    articleSlot.replaceChildren(...(viewedReport ? [renderReport(viewedReport, tradeController)] : []));
    renderedIds.set(articleSlot, reportId);
  }

  const message = [attemptMessage(attempt), storageNotice].filter(Boolean).join(' ');
  const status = container.querySelector('#market-status');
  if (status.textContent !== message) status.textContent = message;
  const receipt = container.querySelector('#market-receipt');
  receipt.hidden = attempt?.status !== 'succeeded' || !attempt.requestUsage || attempt.reportId !== reportId;
  if (!receipt.hidden) {
    receipt.replaceChildren(element('h3', {}, '本次请求用量'), dataList(countUsage(attempt.requestUsage)));
  }
  articleSlot.setAttribute('aria-busy', String(busy));
  container.querySelector('#research-empty').hidden = Boolean(viewedReport || busy);
  container.querySelector('#market-history').hidden = !isHistory;
  const buttons = { refresh: Boolean(viewedReport && !isHistory), readPrevious: Boolean(viewedReport?.identity.previousReportId),
    returnToCurrent: isHistory, retryRead: snapshot.canRetryRead || (busy && attempt?.method === 'GET' && attempt?.retries === true) };
  const focused = document.activeElement;
  for (const [action, visible] of Object.entries(buttons)) {
    const button = container.querySelector('[data-market-action="' + action + '"]');
    button.hidden = !visible;
    if (!visible && button === focused) status.focus();
    button.setAttribute('aria-disabled', String(busy));
  }
  container.querySelector('#market-refresh-note').hidden = !buttons.refresh;
}

export function focusMarketReference(link) {
  const target = document.getElementById(link.dataset.marketJump);
  if (!target) return;
  for (let parent = target.parentElement; parent; parent = parent.parentElement) {
    if (parent instanceof HTMLDetailsElement) parent.open = true;
  }
  target.focus();
}
