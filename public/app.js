import { createMarketResearchController, marketDraftInput, marketInputIssue } from '/market-research-controller.js';
import { focusMarketReference, renderMarketReport } from '/market-report-view.js';
import { isMarketReportId } from '/market-report-model.js';
import { createHackathonTradeController } from '/hackathon-trade-controller.js';
import { renderHackathonTrade } from '/hackathon-trade-view.js';
import { createDiscoveryController } from '/discovery-controller.js';
import { createCompanyDossierController, dossierRestoreRetryNotice } from '/company-dossier-controller.js';
import { renderDossierPanel } from '/company-dossier-panel.js';
import { createCompanyResearchBatchController } from '/company-research-batch-controller.js';
import { renderCompanyResearchBatch } from '/company-research-batch.js';
import { h2Path, h2Route, readOutreachContext, reportMatchesDraft } from '/outreach-controller.js';
import { createOutreachPanel } from '/outreach-panel.js';
import { createWorkflowSteps } from '/workflow-steps.js';

const state = {
  prospects: [],
  evidenceById: new Map(),
  prospectEmptyText: '提交产品和目标国家后查看搜索结果。',
  prospectQuery: '',
  prospectFilter: 'all',
  prospectSort: 'desc',
  user: null,
  authKnown: false
};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const discovery = createDiscoveryController({
  request: requestJSON,
  storage: () => window.localStorage,
  onChange: renderDiscovery
});
const dossiers = createCompanyDossierController({
  request: requestJSON,
  storage: () => window.localStorage,
  onChange: renderDossier
});
const batches = createCompanyResearchBatchController({
  request: requestJSON,
  storage: () => window.sessionStorage,
  onChange: renderBatch
});
const hackathonTrade = createHackathonTradeController({
  onChange: (snapshot) => renderHackathonTrade($('#market-panel [data-hackathon-trade]'), snapshot)
});
const marketResearch = createMarketResearchController({
  request: requestJSON,
  storage: () => window.sessionStorage,
  onChange: (snapshot) => {
    renderMarketReport($('#market-panel'), snapshot, hackathonTrade);
    hackathonTrade.showReport(snapshot.viewedReport?.identity.id ?? null);
    adjustDemoResearchPanel(snapshot.viewedReport);
    updateMarketDraft();
  }
});
const dossierMarkup = new WeakMap();
const outreach = createOutreachPanel({ request: requestJSON, onClose: closeOutreach });
const batchDisabledButtons = new WeakSet();
let batchViewIntent = 0;
let pendingBatchView = null;
let restoredDossier = null;
let drawerReturnTarget = null;
let drawerReturnButton = null;
let marketDraftEdited = false;
let renderedView = null;
let renderedVersion = 0;
let h2 = null;
let outreachIntent = null;
let h2SearchVersion = 0;
let demoMarketReportId = null;
let demoControlsReportId = null;
let recentDossier = null;

const leadReviewLabels = { pending: '待审核', approved: '人工通过', rejected: '人工拒绝' };
const hsReviewLabels = { proposed: '待人工确认', confirmed: '已人工确认', rejected: '已人工拒绝' };
const reviewLabel = (labels, status) => labels[status] || '审核状态未知';

function showToast(message) {
  const toast = $('#toast');
  toast.textContent = message;
  toast.classList.add('visible');
  window.clearTimeout(showToast.timer);
  showToast.timer = window.setTimeout(() => toast.classList.remove('visible'), 3000);
}

function setView(view, linkedReportId = null) {
  cancelBatchView();
  $$('.nav-item[data-view]').forEach((item) => {
    const active = item.dataset.view === view;
    item.classList.toggle('active', active);
    if (active) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  });
  $$('.view-section').forEach((section) => section.classList.toggle('active', section.id === `view-${view}`));
  const labels = { overview: '项目总览', prospects: '潜客挖掘', research: '市场调研' };
  $('#breadcrumb-current').textContent = labels[view];
  window.scrollTo({ top: 0, behavior: 'smooth' });
  if (view === 'research') {
    if (linkedReportId === null) marketResearch.restore();
    else if (isMarketReportId(linkedReportId)) marketResearch.openSavedReport(linkedReportId);
    else $('#market-status').textContent = '无法识别链接中的报告 ID。';
  }
  if (view === 'overview') renderProjectOverview();
}

function renderProjectOverview() {
  const report = marketResearch.snapshot().viewedReport;
  const { view: leadRun, displayedRun } = discovery.snapshot();
  const product = report?.input.product || leadRun?.productName;
  const country = report?.input.country.name || report?.input.country.code || leadRun?.targetName || leadRun?.targetCountry;
  $('[data-project-label]').textContent = demoMarketReportId ? '示例项目' : '研究项目';
  $('[data-project-product]').textContent = demoMarketReportId ? '不锈钢厨房水槽' : product || '选择产品与目标市场';
  const market = $('[data-project-market]');
  market.textContent = demoMarketReportId ? '沙特阿拉伯' : country || '';
  market.hidden = !market.textContent;
  const saved = $('[data-saved-market]');
  saved.hidden = !report || Boolean(demoMarketReportId);
  if (report) saved.href = h2Path({ marketReportId: report.identity.id }, 'research');
  const run = $('[data-project-discovery]');
  const dossier = $('[data-project-dossier]');
  const marketReportId = displayedRun?.marketContext?.marketReportId;
  const discoveryRunId = leadRun?.runId;
  run.hidden = !discoveryRunId || (Boolean(report) && marketReportId !== report.identity.id);
  dossier.hidden = run.hidden || !recentDossier || recentDossier.discoveryRunId !== discoveryRunId;
  $('[data-project-records]').hidden = run.hidden;
  if (run.hidden) return;
  run.href = h2Path({ marketReportId, discoveryRunId }, 'prospects');
  run.textContent = '潜客结果 · ' + (leadRun.productName || '产品未知');
  if (!dossier.hidden) {
    dossier.href = h2Path({ marketReportId, ...recentDossier.ids }, 'prospects');
    dossier.textContent = '已研究企业 · ' + recentDossier.name;
  }
}

function adjustDemoResearchPanel(report) {
  if (!demoMarketReportId || report?.identity.evidenceOrigin !== 'fixture'
    || demoControlsReportId === report.identity.id) return;
  demoControlsReportId = report.identity.id;
  $('.research-query-tools').open = false;
}

function writeWorkflowUrl(ids, view, replace = false) {
  const path = h2Path(ids, view);
  if (path !== window.location.pathname + window.location.search + window.location.hash) {
    window.history[replace ? 'replaceState' : 'pushState'](null, '', path);
  }
}

function visitView(view, reportId = null, fromHistory = false) {
  h2 = null;
  outreachIntent = null;
  outreach.close();
  if (!$('#prospect-drawer-backdrop').classList.contains('hidden')) {
    hideProspectDrawer();
    dossiers.close();
  }
  renderH2Context();
  if (!fromHistory) writeWorkflowUrl({ marketReportId: reportId }, view);
  setView(view, reportId);
}

function prospectFields(form) {
  const fields = Object.fromEntries(new FormData(form));
  return reportMatchesDraft(h2?.report, fields) ? { ...fields, marketReportId: h2.report.marketReportId } : fields;
}

function renderH2Context() {
  const region = $('[data-h2-context]');
  const report = h2?.report;
  const status = h2?.message;
  const form = $('#prospect-form');
  const detached = report && !reportMatchesDraft(report, Object.fromEntries(new FormData(form)));
  region.hidden = !report && !status;
  $('[data-h2-context-title]', region).textContent = report
    ? [report.product, report.country?.name || report.country?.code, report.evidenceOrigin === 'fixture' ? 'Demo · 固定样本' : null]
      .filter(Boolean).join(' · ') : '';
  $('[data-h2-back-market]', region).hidden = !report;
  $('[data-h2-retry]', region).hidden = !h2?.retry;
  $('[data-h2-status]', region).textContent = status || (detached
    ? '产品或国家已修改，查找将作为独立的发现运行。'
    : report ? '请确认搜索条件。HS 候选待人工确认。' : '');
  const candidates = $('[data-h2-hs-list]', region);
  candidates.replaceChildren(...(report?.hsCandidates ?? []).filter(({ code }) => code).map((item) => {
    const row = document.createElement('li');
    row.textContent = [item.code, item.description, item.scopeRelation === 'broader' ? '范围更广' : null, '待人工确认']
      .filter(Boolean).join(' · ');
    return row;
  }));
  candidates.hidden = !candidates.childElementCount;
}

function applyReportPrefill(report) {
  if (!report) return;
  const { elements } = $('#prospect-form');
  elements.product.value = report.product ?? '';
  elements.country.value = report.country?.code ?? '';
  elements.description.value = '';
  elements.hsCode.value = '';
}

function workflowIds(context) {
  const { marketReportId, discoveryRunId, companyId, dossierId } = context;
  return { marketReportId, discoveryRunId, companyId, dossierId };
}

function outreachSlot() {
  const root = useProspectDrawer() ? $('#prospect-drawer-backdrop:not(.hidden)') : $('#prospect-inline-detail');
  return root && $('[data-outreach-slot]', root);
}

async function restoreWorkflow(route, { focus = false } = {}) {
  const current = h2 = { ids: route.ids ?? {}, restoring: true, report: null, message: '正在读取保存的上下文…' };
  outreachIntent = null;
  outreach.close();
  hideProspectDrawer();
  dossiers.close();
  setView('prospects');
  renderH2Context();
  updateProspectSubmit();
  try {
    if (route.invalid) throw new Error('链接中的记录 ID 无法识别。');
    const context = await readOutreachContext(requestJSON, current.ids);
    if (h2 !== current) return;
    const ids = workflowIds(context);
    const report = ids.marketReportId && (ids.discoveryRunId
      ? await readOutreachContext(requestJSON, { marketReportId: ids.marketReportId }) : context);
    if (h2 !== current) return;
    current.ids = ids;
    current.report = report || null;
    applyReportPrefill(current.report);
    if (ids.discoveryRunId) {
      const opened = discovery.snapshot().displayedRun?.id === ids.discoveryRunId
        || await discovery.openSavedRun(ids.discoveryRunId);
      if (h2 !== current) return;
      if (!opened) throw new Error('无法读取保存的发现运行。');
      if (ids.companyId) {
        const lead = discovery.snapshot().view?.prospects.find(({ companyId }) => companyId === ids.companyId);
        if (!lead) throw new Error('该发现运行中找不到链接中的企业。');
        openProspectDetails(lead);
      }
      if (ids.dossierId) {
        if (dossiers.snapshot().view?.id !== ids.dossierId) {
          await dossiers.readVersion({ dossierId: ids.dossierId });
        }
        if (h2 !== current) return;
        if (dossiers.snapshot().view?.id !== ids.dossierId) throw new Error('无法读取链接中的企业档案。');
      }
    }
    current.message = '';
    writeWorkflowUrl(ids, route.view, true);
    if (route.view === 'outreach') {
      outreachIntent = { ids };
      outreach.open(outreachSlot(), context.companyName);
      outreach.activate(context);
    } else if (focus) $('#prospect-form').elements.product.focus();
  } catch (error) {
    if (h2 !== current) return;
    current.message = error?.status === 404 ? '找不到此链接中的保存记录。' : error.message;
    current.retry = route.invalid ? null : route;
  } finally {
    if (h2 === current) {
      current.restoring = false;
      renderH2Context();
      updateProspectSubmit();
    }
  }
}

function applyLocation() {
  const route = h2Route(window.location.href);
  if (route?.view === 'research') {
    visitView('research', route.invalid ? '' : route.ids?.marketReportId, true);
  } else if (route?.invalid || route?.view === 'outreach' || route?.ids?.discoveryRunId || route?.ids?.marketReportId) {
    restoreWorkflow(route);
  } else {
    visitView(route?.view ?? 'overview', null, true);
  }
}

function closeOutreach() {
  outreachIntent = null;
  outreach.close();
  if (h2?.ids?.dossierId) writeWorkflowUrl(h2.ids, 'prospects');
  const slot = outreachSlot();
  if (slot) $('[data-outreach-open]', slot.closest('.js-company-dossier'))?.focus();
}

async function openOutreach(button) {
  const { displayedRun, selectedLead } = discovery.snapshot();
  const { view, selectedTarget, request } = dossiers.snapshot();
  if (!view || request?.status === 'loading' || !sameDetail(selectedTarget, selectedLead)
    || button.dataset.outreachOpen !== view.id || button.closest('.js-company-dossier') !== outreachSlot()?.parentElement) return;
  const ids = { marketReportId: displayedRun.marketContext?.marketReportId, discoveryRunId: view.runId,
    companyId: view.companyId, dossierId: view.id };
  if (!h2 || h2.ids.discoveryRunId !== ids.discoveryRunId) h2 = { ids, report: null };
  h2.ids = ids;
  const intent = outreachIntent = { ids };
  // Establish a dossier step even when the user entered from standalone discovery.
  writeWorkflowUrl(ids, 'prospects', true);
  writeWorkflowUrl(ids, 'outreach');
  outreach.open(outreachSlot(), selectedLead.name);
  try {
    const context = await readOutreachContext(requestJSON, ids);
    if (outreachIntent !== intent) return;
    if (context.marketReportId && h2.report?.marketReportId !== context.marketReportId) {
      const report = await readOutreachContext(requestJSON, { marketReportId: context.marketReportId });
      if (outreachIntent !== intent) return;
      h2.report = report;
      renderH2Context();
    }
    h2.ids = workflowIds(context);
    writeWorkflowUrl(h2.ids, 'outreach', true);
    outreach.activate(context);
  } catch (error) {
    if (outreachIntent === intent) outreach.fail('无法核对当前档案。' + error.message);
  }
}

function syncWorkflowDossier(snapshot) {
  if (!h2 || h2.restoring) return;
  const { view, request } = snapshot;
  if (outreachIntent && (view?.id !== outreachIntent.ids.dossierId
    || snapshot.selectedTarget?.companyId !== outreachIntent.ids.companyId)) {
    outreachIntent = null;
    outreach.close();
    writeWorkflowUrl(h2.ids, 'prospects', true);
  }
  if (outreachIntent) outreach.mount(outreachSlot());
  if (view && request?.status === 'finished' && h2.ids.discoveryRunId === view.runId
    && h2.ids.companyId === view.companyId && h2.ids.dossierId !== view.id) {
    h2.ids = { ...h2.ids, dossierId: view.id };
    writeWorkflowUrl(h2.ids, 'prospects');
  }
}

async function startProspectSearch(form) {
  const fields = prospectFields(form);
  if (h2?.restoring || discovery.isDuplicate(fields)) return;
  const iteration = ++h2SearchVersion;
  const workflow = h2;
  await discovery.startSearch(fields);
  if (!workflow || h2 !== workflow || h2SearchVersion !== iteration) return;
  const { attempt, displayedRun } = discovery.snapshot();
  if (attempt?.kind !== 'search' || attempt.status !== 'finished' || attempt.preserved || !displayedRun) return;
  h2.ids = { marketReportId: displayedRun.marketContext?.marketReportId, discoveryRunId: displayedRun.id };
  h2.message = '';
  h2.retry = null;
  writeWorkflowUrl(h2.ids, 'prospects');
  renderH2Context();
}

function initials(name) {
  return name.trim().slice(0, 2).toUpperCase();
}

function escapeHTML(value) {
  return String(value ?? '').replace(/[&<>'"]/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[character]);
}

function displayDomain(value) {
  if (!value) return '官网待核验';
  try { return new URL(value).hostname.replace(/^www\./, ''); } catch { return '官网待核验'; }
}

const countryRelationLabels = { location: '所在地匹配', office: '办事处匹配', importer_country: '进口商国家匹配' };
const scopeStatusLabels = {
  identity: { supported: '主体有依据', conflicting: '主体冲突', unknown: '主体待核验' },
  country: { mismatched: '国家关系不符', conflicting: '国家关系冲突', unknown: '国家关系待核验' },
  product: { matched: '商品匹配', mismatched: '商品不符', conflicting: '商品冲突', unknown: '商品待核验' }
};
const geographicFactLabels = {
  officeCountry: '经营办事处', importerCountry: '进口商国家', serviceMarket: '服务市场', exportMarket: '出口市场'
};

function scopeStatusLabel(field, claim) {
  if (field === 'country' && claim?.status === 'matched') return countryRelationLabels[claim.relation];
  return scopeStatusLabels[field][claim?.status || 'unknown'];
}

function hasVerifiedScope(item) {
  return item.qualificationTier === 'verified' && item.scopeAssessment?.eligibleForVerified === true;
}

function prospectMatch(item) {
  if (hasVerifiedScope(item)) return { label: '证据达标', tone: 'high' };
  if (!item.scopeAssessment && item.qualificationTier === 'verified') return { label: '历史 · 已验证', tone: 'review' };
  if (!item.scopeAssessment && item.qualificationTier === 'probable') return { label: '历史 · 较高概率', tone: 'review' };
  if (item.qualificationTier === 'probable') return { label: '较高概率', tone: 'good' };
  return { label: '待核验', tone: 'review' };
}

function scopeSummary(item) {
  const { country, product } = item.scopeAssessment || {};
  return ['所在地 ' + (item.country || '待核验'), scopeStatusLabel('country', country), scopeStatusLabel('product', product)].join(' · ');
}

function qualificationTierRank(value) {
  return { verified: 3, probable: 2, exploratory: 1 }[value] || 0;
}

function visibleProspects() {
  const query = state.prospectQuery.trim().toLowerCase();
  return state.prospects
    .filter((item) => state.prospectFilter !== 'high' || hasVerifiedScope(item))
    .filter((item) => !query || [item.name, item.type, item.market, item.signal, item.channel].some((value) => String(value || '').toLowerCase().includes(query)))
    .sort((a, b) => {
      const tierDifference = qualificationTierRank(b.qualificationTier) - qualificationTierRank(a.qualificationTier);
      if (tierDifference) return state.prospectSort === 'desc' ? tierDifference : -tierDifference;
      if (a.fitScore === null || b.fitScore === null) return Number(a.fitScore === null) - Number(b.fitScore === null);
      return state.prospectSort === 'desc' ? b.fitScore - a.fitScore : a.fitScore - b.fitScore;
    });
}

function updateSelectedCount(checkedLeadIds) {
  const target = $('#prospect-select-count');
  if (target) target.textContent = `已选 ${checkedLeadIds.size} 项`;
  batches.updateSelection(discovery.snapshot());
  updateBatchToolbar();
}

function renderProspectTable() {
  const { selectedLead, checkedLeadIds } = discovery.snapshot();
  const container = $('#prospect-results');
  const visible = visibleProspects();
  if (!state.prospects.length) {
    container.innerHTML = `<div class="results-loading">${escapeHTML(state.prospectEmptyText)}</div>`;
    updateSelectedCount(checkedLeadIds);
    return;
  }
  if (!visible.length) {
    container.innerHTML = '<div class="results-loading">当前筛选条件下没有匹配企业。</div>';
    updateSelectedCount(checkedLeadIds);
    return;
  }

  const selectable = visible.filter(({ leadId }) => leadId);
  container.innerHTML = `
    <div class="prospect-table-scroll">
      <table class="prospect-table">
        <thead>
          <tr>
            <th class="check-column"><label class="prospect-select-label"><input id="prospect-select-all" type="checkbox" aria-label="选择当前全部潜客" ${selectable.length ? '' : 'disabled'} /><span>全选</span></label></th>
            <th class="company-column">企业</th>
            <th class="website-column">网址</th>
            <th class="summary-column">匹配摘要</th>
            <th class="match-column">商品匹配</th>
            <th class="row-action-column"><span class="visually-hidden">操作</span></th>
          </tr>
        </thead>
        <tbody>
          ${visible.map((item) => {
            const match = prospectMatch(item);
            const summary = scopeSummary(item);
            return `
              <tr class="prospect-table-row ${selectedLead === item ? 'selected' : ''}" ${leadAttributes(item)} tabindex="0" aria-label="查看 ${escapeHTML(item.name)} 详情">
                <td class="check-column"><input type="checkbox" data-prospect-check aria-label="选择 ${escapeHTML(item.name)}" ${checkedLeadIds.has(item.leadId) ? 'checked' : ''} ${item.leadId ? '' : 'disabled'} /></td>
                <td class="company-column"><div class="table-company"><span class="prospect-logo ${item.color || 'lime'}">${escapeHTML(initials(item.name))}</span><div><strong>${escapeHTML(item.name)}</strong><small>${escapeHTML(item.type)} · ${escapeHTML(item.market)}</small><span class="review-badge" data-review-state="${escapeHTML(item.reviewStatus)}">${reviewLabel(leadReviewLabels, item.reviewStatus)}</span></div></div></td>
                <td class="website-column">${item.website ? `<a class="table-website" href="${escapeHTML(item.website)}" target="_blank" rel="noopener noreferrer"><span>◎</span>${escapeHTML(displayDomain(item.website))}</a>` : '<span class="table-website unavailable"><span>◎</span>待核验</span>'}</td>
                <td class="summary-column"><span class="cell-ellipsis" title="${escapeHTML(summary)}">${escapeHTML(summary)}</span></td>
                <td class="match-column"><span class="match-pill ${match.tone}">${match.label}<small>${item.fitScore ?? '—'}</small></span></td>
                <td class="row-action-column"><button class="row-detail-trigger" type="button" aria-label="查看 ${escapeHTML(item.name)} 详情">查看企业</button></td>
              </tr>`;
          }).join('')}
        </tbody>
      </table>
    </div>`;

  const selectAll = $('#prospect-select-all');
  const selectedVisible = selectable.filter(({ leadId }) => checkedLeadIds.has(leadId)).length;
  if (selectAll) {
    selectAll.checked = selectedVisible > 0 && selectedVisible === selectable.length;
    selectAll.indeterminate = selectedVisible > 0 && selectedVisible < selectable.length;
  }
  updateSelectedCount(checkedLeadIds);
}

function leadAttributes(item) {
  return `data-run-id="${escapeHTML(item.runId)}" data-company-id="${escapeHTML(item.companyId)}" data-lead-id="${escapeHTML(item.leadId)}"`;
}

function leadIdentity({ dataset }) {
  return { runId: dataset.runId || null, companyId: dataset.companyId || null, leadId: dataset.leadId || null };
}

const contactLabels = {
  email: ['公共业务邮箱', '@'],
  phone: ['普通电话', 'TEL'],
  whatsapp: ['WhatsApp 商务号码', 'WA'],
  linkedin: ['LinkedIn 公司主页', 'in']
};

function renderEvidenceLink(record, { showExcerpt = false } = {}) {
  const sourceLabels = { search_snippet: '搜索摘要', company_website: '网页原文', trade_data: '贸易记录', hs_tariff_database: '税则资料' };
  const originLabels = { fixture: '固定样本', user: '人工输入', live: '实际采集' };
  const text = [sourceLabels[record.sourceType] || record.sourceType, originLabels[record.origin], record.title].filter(Boolean).join(' · ');
  const label = escapeHTML(text || '来源待核验');
  const link = record.sourceUrl ? `<a href="${escapeHTML(record.sourceUrl)}" target="_blank" rel="noopener noreferrer">${label} ↗</a>` : `<span>${label}</span>`;
  const times = [record.provider && '来源 ' + record.provider, record.sourceRecordId && '记录 ' + record.sourceRecordId,
    record.id && '证据 ' + record.id,
    record.retrievedAt && '采集 ' + record.retrievedAt, record.publishedAt && '发布 ' + record.publishedAt,
    record.eventAt && '事件 ' + record.eventAt].filter(Boolean);
  return `<span class="detail-source">${link}${times.length ? `<small>${escapeHTML(times.join(' · '))}</small>` : ''}
    ${showExcerpt && record.excerpt ? `<small>${escapeHTML(record.excerpt)}</small>` : ''}</span>`;
}

function sourcesFor(ids) {
  return [...new Set(ids)].map((id) => state.evidenceById.get(id)).filter(Boolean);
}

function contactItem(contact) {
  const [label, badge] = contactLabels[contact.type];
  const value = escapeHTML(contact.type === 'linkedin' && contact.href ? '打开 LinkedIn' : contact.value);
  const display = contact.href
    ? `<a href="${escapeHTML(contact.href)}" target="_blank" rel="noopener noreferrer">${value} ↗</a>` : `<strong>${value}</strong>`;
  const status = { observed: '已观察 · 待复核', conflicting: '来源冲突', unverified: '待核验' }[contact.status];
  return `<div class="contact-item"><div class="contact-icon">${escapeHTML(badge)}</div><div class="contact-copy">
    <span>${escapeHTML(label)}</span>${display}${sourcesFor(contact.evidenceIds).map((record) => renderEvidenceLink(record)).join('')}
    </div><span class="contact-check">${escapeHTML(status)}</span></div>`;
}

function renderCompanyEvidence(item) {
  const records = sourcesFor(item.evidenceRecordIds);
  const withoutUrl = item.sources.filter((source) => !source.sourceUrl && source.provider && source.sourceRecordId
    && !records.some((record) => record.provider === source.provider && record.sourceRecordId === source.sourceRecordId));
  if (!records.length && !item.sourceUrls.length && !withoutUrl.length) return '';
  const facts = item.facts.filter((fact) => ['supported', 'conflicting'].includes(fact.status) && fact.evidenceIds.length);
  const fieldLabels = { companyName: '名称', website: '候选官网', country: '所在地', city: '城市', address: '地址',
    officeOperatingCountry: '办事处经营国家', productMention: '来源提及的产品', tradeHsCode: '贸易记录 HS',
    exporterCountry: '出口商国家', originCountry: '货物起运地',
    ...geographicFactLabels };
  const factsMarkup = facts.map((fact) => `<li><strong>${escapeHTML(fieldLabels[fact.field] || fact.field)} · ${escapeHTML(fact.value)}${fact.status === 'conflicting' ? '（来源冲突）' : ''}</strong>
    ${sourcesFor(fact.evidenceIds).map((record) => renderEvidenceLink(record, { showExcerpt: true })).join('')}</li>`).join('');
  const sourceMarkup = records.length ? records.map((record) => renderEvidenceLink(record, { showExcerpt: true })).join('')
    : item.sourceUrls.map((url) => `<span class="detail-source"><a href="${escapeHTML(url)}" target="_blank" rel="noopener noreferrer">${escapeHTML(displayDomain(url))} · 来源待核验 ↗</a></span>`).join('');
  const historicalMarkup = withoutUrl.map((source) => `<span class="detail-source"><span>历史来源 · ${escapeHTML(source.sourceType || '类型未知')}</span>
    <small>来源 ${escapeHTML(source.provider)} · 记录 ${escapeHTML(source.sourceRecordId)}${source.discoveredAt
    ? ` · 发现 ${escapeHTML(source.discoveredAt)}` : ''}</small></span>`).join('');
  return `<details class="detail-section detail-evidence"><summary>事实与来源</summary>
    ${factsMarkup ? `<ul>${factsMarkup}</ul>` : ''}${sourceMarkup}${historicalMarkup}</details>`;
}

const scopeReasonLabels = new Map([
  ['IDENTITY_SUPPORTED', ['来源能归属到同一企业主体。', ['supported']]],
  ['IDENTITY_UNCORROBORATED', ['现有资料不足以确认企业主体。', ['unknown']]],
  ['IDENTITY_CONFLICTING_IDENTIFIER', ['企业标识来源互相冲突。', ['conflicting']]],
  ['COUNTRY_MATCH_LOCATION', ['所在地资料支持本次目标国家。', ['matched']]],
  ['COUNTRY_MATCH_OFFICE', ['来源支持该企业在目标国家的办事处开展相关业务。', ['matched']]],
  ['COUNTRY_MATCH_IMPORTER', ['贸易来源支持本次目标国家的进口商关系。', ['matched']]],
  ['COUNTRY_LOCATION_MISMATCH', ['来源记载的所在地或进口商国家与目标国家不符。', ['mismatched']]],
  ['COUNTRY_MARKET_ONLY', ['目标国家的资料仅支持出口或服务市场关系。', ['mismatched', 'unknown']]],
  ['COUNTRY_SCOPE_UNKNOWN', ['缺少可核验的所在地、经营办事处或进口商国家。', ['unknown']]],
  ['COUNTRY_CONFLICT', ['同一国家角色的来源互相冲突。', ['conflicting']]],
  ['COUNTRY_OFFICE_ACTIVITY_UNKNOWN', ['当地办事处的相关经营范围待核验。', ['unknown']]],
  ['PRODUCT_TEXT_MATCH', ['来源提及与本次查询匹配的商品。', ['matched']]],
  ['PRODUCT_TEXT_MISMATCH', ['来源描述的商品与本次查询范围不符。', ['mismatched']]],
  ['PRODUCT_SCOPE_UNKNOWN', ['来源缺少足以判断商品范围的描述或分类依据。', ['unknown']]],
  ['PRODUCT_HS_CONFLICT', ['商品描述与有来源的 HS 商品范围冲突。', ['conflicting']]],
  ['PRODUCT_TEXT_MIXED', ['来源还包含其他商品。', ['matched']]],
  ['PRODUCT_COUNTRY_LINK_UNSUPPORTED', ['已有商品证据缺少同一贸易记录对目标国的支持。', ['unknown', 'mismatched']]],
  ['BUSINESS_ROLE_UNSUPPORTED', ['缺少同一主体的业务角色依据。', ['supported']]],
  ['TRADE_HS_SCOPE_MATCH', ['贸易记录中的 HS 与有来源的分类范围共同支持本次商品匹配。', ['matched']]],
  ['TRADE_HS_SCOPE_MISMATCH', ['贸易记录中的 HS 分类范围与本次商品不符。', ['mismatched']]]
]);

function renderScopeAssessment(item) {
  const scope = item.scopeAssessment;
  const criteria = [['identity', '企业主体'], ['country', '目标国家关系'], ['product', '商品范围']];
  const cards = criteria.map(([field, title]) => {
    const claim = scope?.[field];
    const supported = ['matched', 'supported'].includes(claim?.status);
    const label = scopeStatusLabel(field, claim);
    const reasons = (claim?.reasonCodes || []).flatMap((code) => {
      const [message, statuses] = scopeReasonLabels.get(code) || [];
      return statuses?.includes(claim.status) ? [message] : [];
    });
    const records = sourcesFor(claim?.evidenceIds || []);
    const sources = records.length ? `<details class="criteria-sources"><summary>依据（${records.length}）</summary>
      ${records.map((record) => renderEvidenceLink(record, { showExcerpt: true })).join('')}</details>` : '';
    return `<article class="criteria-card ${supported ? 'passed' : 'pending'}"><div class="criteria-head">
      <strong>${title}</strong><span>${label}</span></div>
      ${reasons.length ? `<p>${escapeHTML(reasons.join(' '))}</p>` : ''}${sources}</article>`;
  }).join('');
  return `<section class="detail-section detail-scope"><div class="detail-section-title"><span>本次范围评估</span></div>
    ${scope ? '' : '<p class="criteria-history">历史结果缺少本次范围评估。</p>'}<div class="criteria-list">${cards}</div></section>`;
}

function companyInfoRow(label, value) {
  return `<div><span>${escapeHTML(label)}</span><strong>${escapeHTML(value)}</strong></div>`;
}

function geographicInfoRows(facts) {
  return Object.entries(geographicFactLabels).map(([field, label]) => {
    const values = facts.filter((fact) => fact.field === field && fact.evidenceIds.length
        && ['supported', 'conflicting'].includes(fact.status))
      .map(({ value, status }) => value + (status === 'conflicting' ? '（来源冲突）' : ''));
    return values.length ? companyInfoRow(label, [...new Set(values)].join('、')) : '';
  }).join('');
}

function dossierTarget({ selectedLead, contextRevision }) {
  if (!selectedLead) return null;
  const { runId, companyId, leadId } = selectedLead;
  return { runId, companyId, leadId, contextRevision };
}

function sameDetail(a, b) {
  return a && b && a.runId === b.runId && a.companyId === b.companyId && a.leadId === b.leadId;
}

const useProspectDrawer = () => window.matchMedia('(max-width: 1480px)').matches;

function renderDossier(snapshot = dossiers.snapshot()) {
  const selected = dossierTarget(discovery.snapshot());
  for (const region of $$('.js-company-dossier')) {
    const active = sameDetail(snapshot.selectedTarget, leadIdentity(region)) && sameDetail(selected, snapshot.selectedTarget);
    const content = $('.js-company-dossier-body', region);
    const announcement = $('.dossier-announcement', region);
    const markup = active ? renderDossierPanel(snapshot, escapeHTML) : '';
    if (dossierMarkup.get(content) !== markup) {
      content.innerHTML = markup;
      if (active && markup) content.prepend(createWorkflowSteps('dossier'));
      dossierMarkup.set(content, markup);
      announcement.textContent = active ? $('.dossier-feedback', content)?.textContent.trim()
        || (snapshot.view ? `已读取企业研究档案 v${snapshot.view.version}` : '') : '';
    }
  }
  const notice = $('#dossier-recovery');
  const canRetry = snapshot.recoveryNotice === dossierRestoreRetryNotice;
  const canOpen = sameDetail(restoredDossier, selected) && restoredDossier.contextRevision === selected.contextRevision
    && useProspectDrawer() && $('#prospect-drawer-backdrop').classList.contains('hidden');
  const message = snapshot.recoveryNotice || (canOpen ? '可查看上次保存的档案。' : '');
  notice.hidden = !message;
  const markup = message ? `<p>${escapeHTML(message)}</p>
    ${canRetry ? '<button type="button" class="table-tool" data-dossier-recovery="retry">重新读取上次档案</button>' : ''}
    ${canOpen ? '<button type="button" class="table-tool" data-dossier-recovery="open">打开上次档案</button>' : ''}` : '';
  if (dossierMarkup.get(notice) !== markup) {
    notice.innerHTML = markup;
    dossierMarkup.set(notice, markup);
  }
  syncBatchResearchActions();
  syncWorkflowDossier(snapshot);
  if (snapshot.view && sameDetail(selected, snapshot.selectedTarget)) {
    const { runId: discoveryRunId, companyId, id: dossierId, identityProfile } = snapshot.view;
    const name = identityProfile.names[0] || discovery.snapshot().selectedLead?.name;
    if (name) recentDossier = { discoveryRunId, ids: { discoveryRunId, companyId, dossierId }, name };
    renderProjectOverview();
  }
}

function updateBatchToolbar(snapshot = batches.snapshot()) {
  const button = $('[data-prospect-action="research"]');
  button.disabled = !discovery.snapshot().checkedLeads.length || Boolean(snapshot.busy || snapshot.driving || snapshot.batch?.status === 'stopping');
}

function syncBatchResearchActions() {
  for (const button of $$('[data-dossier-action="research"], [data-dossier-action="refresh"]')) {
    const target = leadIdentity(button.closest('.js-company-dossier'));
    if (batches.blocksResearch(target)) {
      if (!button.disabled) {
        batchDisabledButtons.add(button);
        button.disabled = true;
        button.title = '此企业已纳入正在推进的批次';
      }
    } else if (batchDisabledButtons.delete(button)) {
      button.disabled = false;
      button.removeAttribute('title');
    }
  }
}

function renderBatch(snapshot = batches.snapshot()) {
  const panel = $('#company-research-batch');
  const focused = panel.contains(document.activeElement) ? document.activeElement.dataset : null;
  const markup = renderCompanyResearchBatch(snapshot, escapeHTML, discovery.snapshot().displayedRun?.id);
  if (dossierMarkup.get(panel) !== markup) {
    panel.innerHTML = markup;
    panel.hidden = !markup;
    dossierMarkup.set(panel, markup);
    if (focused?.batchAction) {
      $$('[data-batch-action]', panel).find((button) => button.dataset.batchAction === focused.batchAction
        && button.dataset.itemId === focused.itemId && !button.disabled)?.focus({ preventScroll: true });
    }
  }
  updateBatchToolbar(snapshot);
  syncBatchResearchActions();
}

function cancelBatchView() {
  batchViewIntent++;
  discovery.cancelSavedRunNavigation();
}

function hasReviewEdits(crossRun) {
  return $$('.discovery-review-form').some((form) => {
    if (!crossRun && form.dataset.reviewKind !== 'lead') return false;
    const { status, reviewNote } = form.elements;
    const savedStatus = [...status.options].find((option) => option.defaultSelected) ?? status.options[0];
    return status.value !== savedStatus?.value || reviewNote.value !== reviewNote.defaultValue;
  });
}

async function openBatchDossier(batchId, itemId, discard = false) {
  cancelBatchView();
  const intent = batchViewIntent;
  const { batch } = batches.snapshot();
  const item = batch?.id === batchId && batch.items.find((row) => row.id === itemId);
  if (!item?.dossier) return;
  const target = { runId: batch.runId, companyId: item.companyId, leadId: item.primaryLeadId };
  const { displayedRun, selectedLead } = discovery.snapshot();
  const crossRun = target.runId !== displayedRun?.id;
  if (!discard && (crossRun || !sameDetail(target, selectedLead)) && hasReviewEdits(crossRun)) {
    const dialog = $('#batch-review-confirm');
    pendingBatchView = { batchId, itemId, intent };
    dialog.returnValue = 'stay';
    dialog.showModal();
    return;
  }
  if (crossRun) {
    const opened = await discovery.openSavedRun(target.runId, target);
    if (intent !== batchViewIntent) return;
    if (!opened) { showToast('暂时无法打开本批发现结果。'); return; }
  }
  if (!discovery.snapshot().view?.prospects.some((lead) => sameDetail(target, lead))) {
    showToast('当前结果中找不到此档案对应的线索。');
    return;
  }
  const button = $$('[data-batch-action="view"]').find((entry) => entry.dataset.itemId === itemId);
  openProspectDetails(target, button);
  const { dossierId, evidenceOrigin, version } = item.dossier;
  await dossiers.readVersion({ dossierId, evidenceOrigin, expectedVersion: version });
}

async function restoreCompanyDossier() {
  const { displayedRun, view, contextRevision } = discovery.snapshot();
  if (!displayedRun) return;
  const recovered = await dossiers.restoreForRun({ runId: displayedRun.id, targets: view.prospects, contextRevision });
  const current = discovery.snapshot();
  if (!recovered || current.displayedRun?.id !== recovered.runId || current.contextRevision !== recovered.contextRevision
    || !sameDetail(dossiers.snapshot().selectedTarget, recovered) || !discovery.selectLead(recovered)) return;
  restoredDossier = recovered;
  if (!sameDetail(current.selectedLead, recovered)) {
    renderProspectTable();
    renderProspectDetails(discovery.snapshot().selectedLead);
    renderReviewFeedback(discovery.snapshot());
  } else renderDossier();
}

async function restoreDiscovery() {
  await discovery.restoreLastRun();
  const { attempt } = discovery.snapshot();
  if (attempt?.kind === 'restore' && attempt.status === 'finished') await restoreCompanyDossier();
}

function renderProspectDetails(item) {
  const targets = $$('.js-prospect-detail-content');
  if (!item) {
    targets.forEach((target) => { target.innerHTML = '<div class="inline-detail-empty"><strong>暂无企业详情</strong></div>'; });
    return;
  }
  const match = prospectMatch(item);
  const hasContact = item.contacts.length > 0;
  const markup = `
    <div class="js-company-dossier" ${leadAttributes(item)}>
      <div class="dossier-announcement visually-hidden" role="status" aria-live="polite"></div>
      <div class="js-company-dossier-body"></div>
      <div data-outreach-slot></div>
    </div>
    <section class="detail-file-card">
      <span class="detail-eyebrow">发现结果详情</span>
      <div class="detail-company-header">
        <div class="prospect-logo ${item.color || 'lime'} large-logo">${escapeHTML(initials(item.name))}</div>
        <div><h3>${escapeHTML(item.name)}</h3><p>${escapeHTML(item.type)} · ${escapeHTML(item.market)}</p></div>
        <div class="detail-score"><strong>${item.fitScore ?? '—'}</strong><span>${item.fitScore === null ? '匹配度待核验' : '匹配度'}</span></div>
      </div>
      <div class="detail-badges"><span>${escapeHTML(item.type)}</span><span>${escapeHTML(displayDomain(item.website))}</span><span class="match-${match.tone}">${match.label}</span></div>
      <div class="detail-summary"><div class="detail-section-label">匹配摘要</div><p>${escapeHTML(item.description || item.signal)}</p></div>
      <div class="detail-status-row"><span class="contact-status">${escapeHTML(item.contactStatus || '待核验')}</span></div>
    </section>

    <section class="detail-section">
      <div class="detail-section-title"><span>人工审核</span></div>
      ${renderReviewForm('lead', item, leadAttributes(item), /^[A-Za-z0-9-]{1,100}$/.test(item.leadId || '') && item.companyId)}
      <div class="discovery-review-feedback" aria-live="polite" hidden></div>
    </section>

    <section class="detail-section">
      <div class="detail-section-title"><span>企业信息</span></div>
      <div class="detail-info-list">
        ${companyInfoRow('名称', item.name)}${companyInfoRow('行业', item.type)}
        ${companyInfoRow('企业所在地', item.country || '待核验')}${companyInfoRow('目标市场', item.market)}
        ${geographicInfoRows(item.facts)}${companyInfoRow('建议核验的部门', item.channel)}
      </div>
    </section>

    ${renderScopeAssessment(item)}
    ${renderScoreBreakdown(item.scoreBreakdown)}

    <section class="detail-section">
      <div class="detail-section-title"><span>公开联系方式</span><small>联系前请复核</small></div>
      ${item.website ? `<a class="official-site" href="${escapeHTML(item.website)}" target="_blank" rel="noopener noreferrer"><span>◎</span><div><small>候选官网</small><strong>${escapeHTML(displayDomain(item.website))}</strong></div><b>↗</b></a>` : ''}
      <div class="contact-list">
${hasContact ? item.contacts.map(contactItem).join('') : '<p class="source-note">本次未找到公开联系方式。</p>'}
      </div>
    </section>

    ${renderCompanyEvidence(item)}
    ${item.reviewStatus === 'rejected' || item.reviewStatus === 'approved' ? `<div class="detail-next"><span>下一步</span><strong>${escapeHTML(item.nextAction)}</strong></div>` : ''}
    ${item.sourceNotes ? `<p class="source-note">ⓘ ${escapeHTML(item.sourceNotes)}</p>` : '<p class="source-note">ⓘ 联系方式仅展示公开企业渠道，发送消息前请在官网复核。</p>'}
  `;
  targets.forEach((target) => { target.innerHTML = markup; });
  renderDossier();
}

function openProspectDetails(identity, returnButton = null) {
  cancelBatchView();
  const previous = discovery.snapshot().selectedLead;
  if (!discovery.selectLead(identity)) return;
  if (h2 && !h2.restoring && h2.ids.discoveryRunId === identity.runId && h2.ids.companyId !== identity.companyId) {
    outreachIntent = null;
    outreach.close();
    h2.ids = { marketReportId: h2.ids.marketReportId, discoveryRunId: identity.runId, companyId: identity.companyId };
    writeWorkflowUrl(h2.ids, 'prospects');
  }
  restoredDossier = null;
  dossiers.selectTarget(dossierTarget(discovery.snapshot()), { userInitiated: true });
  renderProspectTable();
  $('#prospect-inline-detail')?.classList.add('active');
  const backdrop = $('#prospect-drawer-backdrop');
  if (useProspectDrawer()) {
    drawerReturnTarget = identity;
    drawerReturnButton = returnButton;
    backdrop.classList.remove('hidden');
    backdrop.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
  }
  if (!sameDetail(previous, identity)) renderProspectDetails(discovery.snapshot().selectedLead);
  renderReviewFeedback(discovery.snapshot());
  if (useProspectDrawer()) $('#close-prospect-drawer').focus({ preventScroll: true });
}

function closeProspectDetails() {
  cancelBatchView();
  if (h2?.ids.companyId && !h2.restoring) {
    outreachIntent = null;
    outreach.close();
    h2.ids = { marketReportId: h2.ids.marketReportId, discoveryRunId: h2.ids.discoveryRunId };
    writeWorkflowUrl(h2.ids, 'prospects');
  }
  hideProspectDrawer({ restoreFocus: true });
  restoredDossier = null;
  dossiers.close();
  // A resized page can still show the inline panel after closing an open drawer.
  if (!useProspectDrawer()) dossiers.selectTarget(dossierTarget(discovery.snapshot()), { userInitiated: true });
}

function hideProspectDrawer({ restoreFocus = false } = {}) {
  $('#prospect-drawer-backdrop').classList.add('hidden');
  $('#prospect-drawer-backdrop').setAttribute('aria-hidden', 'true');
  if ($('#profile-modal').classList.contains('hidden')) document.body.style.overflow = '';
  if (restoreFocus && drawerReturnTarget) {
    if (drawerReturnButton?.isConnected) drawerReturnButton.focus({ preventScroll: true });
    else {
      const row = $$('.prospect-table-row').find((item) => sameDetail(leadIdentity(item), drawerReturnTarget));
      if (row) $('.row-detail-trigger', row)?.focus({ preventScroll: true });
    }
  }
  drawerReturnTarget = null;
  drawerReturnButton = null;
}

function containDrawerTab(event, drawer) {
  const focusable = $$('a[href], button, input, select, textarea, summary', drawer)
    .filter((element) => !element.matches(':disabled') && element.tabIndex >= 0 && element.getClientRects().length);
  const first = focusable[0];
  const last = focusable.at(-1);
  if (!first) return;
  const active = document.activeElement;
  const boundary = event.shiftKey ? first : last;
  if (active !== boundary && focusable.includes(active)) return;
  event.preventDefault();
  (event.shiftKey ? last : first).focus();
}

const modelModeLabels = {
  openai: '远程模型',
  local: '本地规则',
  local_fallback: '本地回退',
  mixed: '远程模型与本地回退'
};

function renderKeywordPlan(plan, candidates = []) {
  const target = $('#keyword-plan');
  if (!plan && !candidates.length) {
    target.innerHTML = '<div class="keyword-plan-empty"><strong>本次未生成关键词计划。</strong></div>';
    return;
  }
  const keywordGroup = (label, items = []) => items.length ? `<div class="keyword-group"><span>${label}</span><div class="keyword-chips">${items.map((item) => `<button type="button" title="复制关键词" data-copy-keyword="${escapeHTML(item)}">${escapeHTML(item)}</button>`).join('')}</div></div>` : '';
  const renderCode = (label, code) => code ? `<div class="hs-code-value"><div><span>${label}</span><strong>${escapeHTML(code.code)}</strong>
    ${code.confidence === null ? '' : `<em>${Math.round(code.confidence * 100)}% 置信度</em>`}</div>
    ${code.description ? `<p>${escapeHTML(code.description)}</p>` : ''}${code.source ? `<small>${escapeHTML(code.source)}</small>` : ''}</div>` : '';
  const { view } = discovery.snapshot();
  const cards = candidates.map((candidate) => {
    const { globalHsCode, countryHsCode, candidateIndex } = candidate;
    const identity = `data-run-id="${escapeHTML(view.runId)}" data-candidate-index="${candidateIndex}"
      data-global-code="${escapeHTML(globalHsCode?.code)}" data-country-code="${escapeHTML(countryHsCode?.code)}"`;
    const evidence = sourcesFor([...candidate.evidenceRecordIds, ...(globalHsCode?.evidenceRecordIds || []),
      ...(countryHsCode?.evidenceRecordIds || [])]);
    return `<article class="hs-code-item">
      ${renderCode('全球 HS6', globalHsCode)}${renderCode('目标国 HS', countryHsCode)}
      ${candidate.reason ? `<p>${escapeHTML(candidate.reason)}</p>` : ''}
      ${renderReviewForm('hs', candidate, identity, globalHsCode || countryHsCode)}
      ${evidence.length ? `<details class="hs-sources"><summary>候选来源</summary>
        ${evidence.map((record) => renderEvidenceLink(record, { showExcerpt: true })).join('')}</details>` : ''}
      </article>`;
  }).join('');
  target.innerHTML = `
    <div class="keyword-plan-header"><h3>多语言关键词与 HS 候选</h3><small>报关前请按材质、功能和目的国复核</small></div>
    <div class="keyword-plan-grid">
      <div class="keyword-groups">
        ${keywordGroup('主关键词', plan?.primaryKeywords)}
        ${keywordGroup('长尾关键词', plan?.longTailKeywords)}
        ${keywordGroup('采购意图词', plan?.buyerIntentKeywords)}
      </div>
      <div class="hs-code-list">${cards}</div>
    </div>
    ${plan?.rationale ? `<p class="keyword-rationale">ⓘ ${escapeHTML(plan.rationale)}</p>` : ''}
  `;
}

function renderReviewForm(kind, item, identity, canIdentify) {
  const labels = kind === 'hs' ? hsReviewLabels : leadReviewLabels;
  const meta = [item.reviewedAt, item.reviewedBy].filter(Boolean).join(' · ');
  return `<form class="discovery-review-form" data-review-kind="${kind}" ${identity}>
    <p class="review-current"><strong>${reviewLabel(labels, item.reviewStatus)}</strong>${meta ? `<small>${escapeHTML(meta)}</small>` : ''}</p>
    ${item.reviewNote ? `<p class="review-saved-note">${escapeHTML(item.reviewNote)}</p>` : ''}
    <fieldset disabled ${canIdentify ? '' : 'data-invalid-target'}>
      <label>审核状态<select name="status" required>
        ${item.reviewStatus ? '' : '<option value="" selected disabled>选择审核状态</option>'}
        ${Object.entries(labels).map(([value, label]) => `<option value="${value}" ${item.reviewStatus === value ? 'selected' : ''}>${label}</option>`).join('')}
      </select></label>
      <label>审核备注（最多 500 字符）<textarea name="reviewNote" rows="2" maxlength="500">${escapeHTML(item.reviewNote)}</textarea></label>
      <button class="table-tool" type="submit">保存审核</button>
    </fieldset>
    <button class="table-tool" type="button" data-review-login hidden>登录后审核</button>
    ${canIdentify ? '' : '<p>缺少可审核的定位信息。<button class="table-tool" type="button" data-discovery-reload>重新读取</button></p>'}
  </form>`;
}

const scoreLabels = {
  productRelevance: '商品相关性', hsCodeRelevance: 'HS 相关性', importActivity: '进口活动',
  companyType: '企业类型', countryMatch: '国家匹配', websiteQuality: '官网质量',
  contactAvailability: '联系方式', recency: '时效性', sourceReliability: '来源可靠性'
};

function renderScoreBreakdown(scores) {
  return `<details class="detail-section detail-scores"><summary>评分分项</summary>
    <div class="detail-info-list">${Object.entries(scoreLabels).map(([field, label]) =>
      companyInfoRow(label, scores[field] ?? '—')).join('')}</div></details>`;
}

function renderQueryLog(view) {
  const { queryPlan, queryExecutions, budgetUsage } = view;
  const context = (phase, id) => [phase, id].filter(Boolean).join(' / ') || '—';
  const status = { succeeded: '成功', failed: '失败', skipped: '跳过' };
  const used = budgetUsage?.used;
  const limits = budgetUsage?.limits;
  const listOrNote = (items, fallback) => items?.length ? `<ul>${items.join('')}</ul>` : `<p>${fallback}</p>`;
  return `<div class="discovery-query-log">
    <p>已用 / 上限 · 搜索 ${used?.search ?? '—'} / ${limits?.maxSearchCalls ?? '—'} · 抓页 ${used?.page ?? '—'} / ${limits?.maxPageRequests ?? '—'}</p>
    ${limits ? `<p>抓页并发上限 ${limits.pageConcurrency ?? '—'} · 同主机 ${limits.perHostConcurrency ?? '—'} · 主动期限 ${limits.activeTimeoutMs ?? '—'} ms</p>` : ''}
    <h4>计划</h4>
    ${listOrNote(queryPlan?.map((entry) => `<li><strong>${escapeHTML(entry.query ?? '—')}</strong>
      <small>${escapeHTML(context(entry.phase, entry.id))}</small></li>`), queryPlan ? '无计划条目。' : '缺少检索计划。')}
    <h4>实际执行</h4>
    ${listOrNote(queryExecutions?.map((entry) => {
      const planned = queryPlan?.find(({ id, phase }) => id && id === entry.queryId && phase === entry.phase);
      const diagnostic = [entry.reason, entry.errorCode, entry.httpStatus == null ? null : 'HTTP ' + entry.httpStatus].filter(Boolean).join(' · ');
      const when = [entry.startedAt, entry.completedAt].filter(Boolean).join(' → ');
      return `<li><strong>${escapeHTML(planned?.query ?? context(entry.phase, entry.queryId))}</strong>
        <small>${escapeHTML(context(entry.phase, entry.queryId))} · ${escapeHTML(entry.provider ?? '来源未知')} · ${status[entry.status] ?? '状态未知'}
        · 返回 ${entry.resultCount ?? '未知'}${entry.attempt == null ? '' : ` · 第 ${entry.attempt} 次`}</small>
        ${diagnostic ? `<small>${escapeHTML(diagnostic)}</small>` : ''}${when ? `<small>${escapeHTML(when)}</small>` : ''}</li>`;
    }), queryExecutions ? '无执行条目。' : '缺少实际执行记录。')}
  </div>`;
}

async function requestJSON(url, method = 'GET', payload) {
  const response = await fetch(url, {
    method, ...(method === 'GET' ? { cache: 'no-store' } : {}),
    headers: payload ? { 'Content-Type': 'application/json' } : undefined,
    body: payload ? JSON.stringify(payload) : undefined
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || data?.ok === false) {
    if (response.status === 401 && data?.code === 'ZHIHU_LOGIN_REQUIRED' && method !== 'GET') {
      showZhihuGate(data?.error || '请先使用知乎账号登录后再使用本功能。');
    }
    throw Object.assign(new Error(data?.error || '请求失败'), {
      status: response.status, code: data?.code, details: data?.details, retryAfter: response.headers.get('Retry-After')
    });
  }
  if (!data) throw Object.assign(new Error('服务响应无法读取。'), { status: response.status, code: 'INVALID_JSON' });
  return data;
}

const postJSON = (url, payload) => requestJSON(url, 'POST', payload);

const capabilityLabels = {
  not_configured: '未配置',
  configured_untested: '已配置，尚未调用',
  ready: '最近一次调用成功',
  error: '最近一次调用失败',
  timeout: '最近一次调用超时',
  rate_limited: '最近一次调用受限'
};

let capabilityRequest = 0;

async function refreshCapabilities() {
  const version = ++capabilityRequest;
  let capabilities;
  try {
    const health = await requestJSON('/api/health');
    if (version !== capabilityRequest) return;
    capabilities = health.capabilities;
    demoMarketReportId = health.demoMode === true && isMarketReportId(health.demoMarketReportId)
      ? health.demoMarketReportId : null;
  } catch {
    // The page can still show the results from its own requests.
  }
  if (version !== capabilityRequest) return;
  $('[data-demo-mode]').hidden = !demoMarketReportId;
  document.body.classList.toggle('demo-mode', Boolean(demoMarketReportId));
  for (const link of $$('[data-demo-market]')) {
    link.hidden = !demoMarketReportId;
    if (demoMarketReportId) link.href = h2Path({ marketReportId: demoMarketReportId }, 'research');
    else link.removeAttribute('href');
  }
  renderProjectOverview();
  adjustDemoResearchPanel(marketResearch.snapshot().viewedReport);
  const describe = (provider) => capabilityLabels[provider?.capabilityState] || '状态读取失败';
  $('#system-state-text').textContent = `模型：${describe(capabilities?.model)} · 搜索：${describe(capabilities?.search)}`;
  $('#page-fetch-state').textContent = `页面抓取：${describe(capabilities?.pageFetch)}`;
  $('#trade-data-state').textContent = `贸易数据：${describe(capabilities?.tradeData)}`;
}

const avatarPalette = {
  peach: ['#f1b57f', '#653a22'],
  lime: ['#d8f86d', '#496312'],
  cyan: ['#a9e7e2', '#286d69'],
  violet: ['#d8d0ff', '#554594'],
  rose: ['#ffd5d9', '#8b4950']
};

function renderProfile(user) {
  state.user = user;
  state.authKnown = true;
  const signedIn = Boolean(user);
  const zhihuAuthorized = Boolean(state.zhihuOAuth?.authorized);
  const zhihuName = state.zhihuOAuth?.profile?.name || '知乎已授权用户';
  const displayName = signedIn ? user.name : zhihuAuthorized ? zhihuName : '登录 / 注册';
  const displayRole = signedIn ? user.role : zhihuAuthorized ? '知乎账号已连接' : '创建自定义 Profile';
  const avatarText = signedIn ? initials(user.name) : zhihuAuthorized ? '知' : '＋';
  const [background, color] = signedIn ? (avatarPalette[user?.avatarColor] || avatarPalette.peach) : zhihuAuthorized ? ['#0066ff', '#ffffff'] : ['#243752', '#d8f86d'];
  $$('.js-profile-avatar').forEach((avatar) => {
    avatar.textContent = avatarText;
    avatar.style.background = background;
    avatar.style.color = color;
  });
  $('#sidebar-profile-name').textContent = displayName;
  $('#sidebar-profile-role').textContent = displayRole;
  $('#sidebar-profile-more').textContent = signedIn || zhihuAuthorized ? '•••' : '↗';
  $('#top-profile').title = signedIn ? `${user.name}的账户` : zhihuAuthorized ? `${zhihuName}（知乎授权）` : '登录或注册';
  renderReviewFeedback(discovery.snapshot());
}

function showZhihuGate(errorMessage = '') {
  const gate = $('#zhihu-gate-modal');
  if (!gate) return;
  const errEl = $('#zhihu-gate-error');
  if (errEl) {
    errEl.textContent = errorMessage || '';
    errEl.classList.toggle('hidden', !errorMessage);
  }
  gate.classList.remove('hidden');
  gate.setAttribute('aria-hidden', 'false');
  document.body.style.overflow = 'hidden';
}

function hideZhihuGate() {
  const gate = $('#zhihu-gate-modal');
  if (!gate) return;
  gate.classList.add('hidden');
  gate.setAttribute('aria-hidden', 'true');
  if ($('#profile-modal').classList.contains('hidden') && $('#prospect-drawer-backdrop').classList.contains('hidden')) {
    document.body.style.overflow = '';
  }
}

function renderZhihuOAuth(oauth) {
  state.zhihuOAuth = oauth;
  const section = $('#zhihu-oauth-section');
  if (!section) return;
  if (!oauth) {
    section.classList.add('hidden');
    hideZhihuGate();
    return;
  }
  section.classList.remove('hidden');
  const statusText = $('#zhihu-oauth-status-text');
  const loginBtn = $('#zhihu-oauth-login');
  const testBtn = $('#zhihu-oauth-test');
  const logoutBtn = $('#zhihu-oauth-logout');
  const resultsEl = $('#zhihu-oauth-results');

  if (oauth.authorized) {
    const label = oauth.profile?.name ? `已授权：${oauth.profile.name}` : '知乎账号已授权';
    const stateNote = oauth.stateVerified === false ? '（回调未返回 state，仅适合临时联调）' : '';
    statusText.textContent = label + stateNote;
    loginBtn.classList.add('hidden');
    logoutBtn.classList.remove('hidden');
    testBtn.classList.toggle('hidden', !oauth.accessSecretConfigured);
    hideZhihuGate();
  } else {
    if (oauth.error?.message) {
      statusText.textContent = `授权未完成：${oauth.error.message}`;
    } else if (!oauth.configured) {
      statusText.textContent = '知乎 OAuth 尚未完成公网回调或密钥配置。';
    } else {
      statusText.textContent = `使用知乎开放平台账号授权（App ID ${oauth.appId}）`;
    }
    loginBtn.classList.remove('hidden');
    loginBtn.setAttribute('aria-disabled', oauth.configured ? 'false' : 'true');
    loginBtn.classList.toggle('is-disabled', !oauth.configured);
    logoutBtn.classList.add('hidden');
    testBtn.classList.add('hidden');
    resultsEl.classList.add('hidden');
    resultsEl.textContent = '';
    hideZhihuGate();
  }
  renderProfile(state.user);
}

async function loadZhihuOAuth() {
  try {
    const result = await requestJSON('/api/oauth/status');
    renderZhihuOAuth(result);
    const params = new URLSearchParams(window.location.search);
    const oauthFlag = params.get('oauth');
    if (oauthFlag === 'success' || oauthFlag === 'error') {
      params.delete('oauth');
      const query = params.toString();
      window.history.replaceState(null, '', window.location.pathname + (query ? `?${query}` : '') + window.location.hash);
      if (oauthFlag === 'success' && result.authorized) {
        showToast(result.profile?.name ? `知乎账号「${result.profile.name}」授权成功` : '知乎账号授权成功');
      } else if (oauthFlag === 'error') {
        if (result.loginRequired) showZhihuGate(result.error?.message || '知乎授权未完成');
        else openProfileModal();
        showToast(result.error?.message || '知乎授权未完成');
      }
    }
  } catch {
    renderZhihuOAuth(null);
  }
}

function switchAuthView(view) {
  $$('.auth-tab').forEach((tab) => tab.classList.toggle('active', tab.dataset.authView === view));
  $('#login-form').classList.toggle('hidden', view !== 'login');
  $('#register-form').classList.toggle('hidden', view !== 'register');
  $('#account-modal-title').textContent = view === 'login' ? '登录你的工作台' : '创建你的 Profile';
}

function openProfileModal() {
  const modal = $('#profile-modal');
  const signedIn = Boolean(state.user);
  $('.account-modal').setAttribute('aria-labelledby', signedIn ? 'profile-panel-title' : 'account-modal-title');
  $('#auth-panel').classList.toggle('hidden', signedIn);
  $('#profile-panel').classList.toggle('hidden', !signedIn);
  if (signedIn) {
    $('#profile-form').elements.name.value = state.user.name;
    $('#profile-form').elements.role.value = state.user.role;
    $('#profile-form').elements.avatarColor.value = state.user.avatarColor || 'peach';
    $('#profile-email').textContent = state.user.email;
  } else {
    switchAuthView('login');
  }
  modal.classList.remove('hidden');
  modal.setAttribute('aria-hidden', 'false');
  document.body.style.overflow = 'hidden';
  window.setTimeout(() => (signedIn ? $('#profile-form').elements.name : $('#login-form').elements.email).focus(), 80);
}

function closeProfileModal() {
  $('#profile-modal').classList.add('hidden');
  $('#profile-modal').setAttribute('aria-hidden', 'true');
  if ($('#prospect-drawer-backdrop').classList.contains('hidden')) document.body.style.overflow = '';
}

function setFormBusy(form, busy) {
  const button = $('button[type="submit"]', form);
  button.disabled = busy;
  button.style.opacity = busy ? '.65' : '';
}

async function submitAccountForm(form, endpoint, successMessage) {
  setFormBusy(form, true);
  try {
    const result = await postJSON(endpoint, Object.fromEntries(new FormData(form)));
    renderProfile(result.user);
    form.reset();
    closeProfileModal();
    showToast(successMessage);
    if (discovery.snapshot().review?.status === 'auth') await discovery.reloadRun();
  } catch (error) {
    showToast(error.message);
  } finally {
    setFormBusy(form, false);
  }
}

async function loadCurrentUser() {
  try {
    const result = await requestJSON('/api/auth/me');
    if (!state.authKnown) renderProfile(result.user);
  } catch {
    if (!state.authKnown) renderProfile(null);
  }
}

const reasonLabels = {
  SEARCH_PROVIDER_UNAVAILABLE: '搜索服务未配置，本次无法检索新企业。',
  LOCAL_VOCABULARY_UNAVAILABLE: '本次未生成可核验的当地行业用词。',
  HS_CANDIDATE_UNAVAILABLE: '本次未生成可核验的全球 HS6 候选。',
  COUNTRY_HS_MAPPING_UNAVAILABLE: '缺少目标国 HS 编码映射，搜索仍可使用全球 HS6。',
  COUNTRY_HS_MAPPING_UNVERIFIED: '目标国 HS 编码候选缺少权威验证。'
};

function renderReasons(reasons = []) {
  const messages = [...new Set(reasons.map(({ code, message }) => reasonLabels[code] || message).filter(Boolean))];
  return messages.length ? `<ul class="run-reasons">${messages.map((message) => `<li>${escapeHTML(message)}</li>`).join('')}</ul>` : '';
}

const resultLabels = { complete: '检索完成', partial: '部分结果，仍有资料缺口', empty: '未找到匹配企业',
  unavailable: '未能取得可用的潜客结果' };
const reviewMessages = {
  saving: '正在保存并核对审核…', saved: '审核已保存并回读。', savedUnread: '审核已保存，回读暂未完成。',
  unconfirmed: '提交结果未确认，请重新读取。', auth: '会话已失效，请重新登录后读取审核状态。',
  missing: '审核目标已不可用，请重新读取结果。', rejected: '审核未保存。',
  invalidTarget: '无法定位审核目标，请重新读取结果。', reading: '正在读取已保存结果…', read: '已读取服务端当前状态。',
  readFailed: '暂未能读取已保存结果。'
};

function updateProspectSubmit() {
  const form = $('#prospect-form');
  const duplicate = discovery.isDuplicate(prospectFields(form));
  const { attempt } = discovery.snapshot();
  setFormBusy(form, duplicate || Boolean(h2?.restoring));
  $('[data-prospect-submit-label]', form).textContent = duplicate ? '正在查找潜客…'
    : attempt?.kind === 'search' && attempt.status === 'loading' ? '以新条件搜索' : '开始挖掘潜客';
}

function renderReviewFeedback({ review, saving }) {
  for (const form of $$('.discovery-review-form')) {
    const fieldset = $('fieldset', form);
    fieldset.disabled = !state.user || saving || Boolean(review?.needsRead) || fieldset.hasAttribute('data-invalid-target');
    $('[data-review-login]', form).hidden = !state.authKnown || Boolean(state.user);
  }
  const status = review?.status;
  const message = status === 'readFailed' && review.saved ? reviewMessages.savedUnread
    : status === 'readFailed' && review.missing ? '已保存结果已不可用。' : reviewMessages[status];
  const retry = (review?.needsRead || status === 'readFailed') && (status !== 'auth' || state.user);
  for (const element of $$('.discovery-review-feedback')) {
    element.hidden = !message;
    element.innerHTML = message ? `<p>${escapeHTML(message)} ${escapeHTML(review?.message)}</p>
      ${retry ? `<button class="table-tool" type="button" data-discovery-reload ${saving || status === 'reading' ? 'disabled' : ''}>重新读取结果</button>` : ''}` : '';
  }
}

let renderedAttempt = null;

function renderDiscovery(snapshot) {
  const { view, displayedVersion, selectedLead, attempt, recoveryNotice, review } = snapshot;
  const viewChanged = view && view !== renderedView;
  updateProspectSubmit();
  if (displayedVersion !== renderedVersion) {
    renderedVersion = displayedVersion;
    hideProspectDrawer();
    restoredDossier = null;
    $('.keyword-disclosure').open = view.resultStatus === 'unavailable' || view.hsCandidates.some(({ reviewStatus }) => reviewStatus === 'rejected');
    $('#discovery-query-log').open = false;
  }
  if (viewChanged) {
    renderedView = view;
    state.prospects = view.prospects;
    state.evidenceById = new Map(view.evidenceRecords.map((record) => [record.id, record]));
    const count = state.prospects.length;
    $('#prospect-result-title').textContent = count ? `潜客结果 · ${count} 家` : '潜客结果';
    const summary = $('#discovery-summary');
    summary.hidden = false;
    summary.innerHTML = `<strong>${escapeHTML(view.productName || '产品未知')} · ${escapeHTML([view.targetName, view.targetCountry]
      .filter(Boolean).join(' / ') || '目标国家未知')}</strong>
      <p>${resultLabels[view.resultStatus] || '结果状态未知'} · ${modelModeLabels[view.modelMode] || '处理方式未知'}
        ${view.evidenceRecords.some(({ origin, sourceType }) => origin === 'fixture' && !sourceType?.startsWith('hs_'))
          ? ' <span class="h2-demo">Demo · 固定样本</span>' : ''}</p>
      <details class="discovery-run-detail"><summary>运行详情</summary>
        <p>请求时间 ${escapeHTML(view.requestedAt || '未知')} · 完成时间 ${escapeHTML(view.completedAt || '未知')}</p>
        <p>运行 ID <code>${escapeHTML(view.runId)}</code></p>${renderReasons(view.reasons)}</details>`;
    const log = $('#discovery-query-log');
    log.hidden = false;
    $('.discovery-query-log-body', log).innerHTML = renderQueryLog(view);
    renderKeywordPlan(view.keywordPlan, view.hsCandidates);
    dossiers.selectTarget(dossierTarget(snapshot));
    renderProspectDetails(selectedLead);
    renderProjectOverview();
  }
  state.prospectEmptyText = view ? view.resultStatus === 'empty' ? '本次检索未找到匹配企业。' : '本次未取得可展示的企业结果。'
    : attempt?.status === 'loading' ? '正在等待结果。' : attempt?.status === 'failed' ? '暂未取得潜客结果。'
      : '提交产品和目标国家后查看搜索结果。';
  if (viewChanged || !view) renderProspectTable();
  renderBatch();
  if (attempt !== renderedAttempt && attempt?.kind === 'search' && attempt.status !== 'loading') refreshCapabilities();
  renderedAttempt = attempt;

  const status = $('#prospect-run-status');
  let message = '';
  let reasons = [];
  if (attempt?.kind === 'restore') {
    message = attempt.status === 'loading' ? '正在恢复最近已保存结果…'
      : attempt.status === 'finished' ? '已恢复最近已保存结果。'
        : attempt.missing ? '找不到最近已保存的结果。' : '暂未能恢复最近已保存的结果。';
  } else if (attempt?.kind === 'search' && (attempt.status !== 'finished' || attempt.preserved)) {
    const input = [attempt.payload.product.name, attempt.payload.country].filter(Boolean).join(' · ');
    const outcome = attempt.status === 'loading' ? '正在查找潜客…' : attempt.status === 'failed' ? '潜客请求失败。'
      : (resultLabels[attempt.resultStatus] || '结果状态未知') + '。';
    message = `${input} · ${outcome}${view ? ' 当前结果仍属于上一次检索。' : ''}`;
    reasons = attempt.status === 'failed' ? [{ message: attempt.message }] : attempt.reasons;
  }
  status.hidden = !message && !recoveryNotice;
  status.innerHTML = `<strong>${escapeHTML(message)}</strong>${renderReasons(reasons)}
    ${recoveryNotice ? `<p>${escapeHTML(recoveryNotice)}</p>` : ''}
    ${attempt?.kind === 'restore' && attempt.status === 'failed' && !attempt.missing
      ? '<button class="table-tool" type="button" data-discovery-restore>重试读取</button>' : ''}`;
  if (review?.status === 'auth' && state.user) {
    renderProfile(null);
    if ($('#view-prospects').classList.contains('active')) openProfileModal();
  }
  renderReviewFeedback(snapshot);
}

function updateMarketDraft() {
  const form = $('#research-form');
  const draft = marketDraftInput(Object.fromEntries(new FormData(form)));
  const duplicate = marketResearch.isDuplicate(draft);
  form.querySelector('[type="submit"]').setAttribute('aria-disabled', String(duplicate));
  const savedInput = marketResearch.snapshot().viewedReport?.input;
  $('#market-draft-notice').hidden = !savedInput || !marketDraftEdited || (
    draft.product === savedInput.product && draft.country === savedInput.country.raw
    && (draft.horizon ?? '当前公开资料') === savedInput.horizon
  );
}

function bindMarketEvents() {
  const form = $('#research-form');
  form.addEventListener('input', (event) => {
    event.target.setCustomValidity('');
    marketDraftEdited = true;
    updateMarketDraft();
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const input = marketDraftInput(Object.fromEntries(new FormData(form)));
    const issue = marketInputIssue(input);
    if (issue) {
      const field = form.elements[issue.name];
      field.setCustomValidity('请输入有效内容，最多 ' + issue.limit + ' 字符。');
      field.reportValidity();
      return;
    }
    marketResearch.submit(input);
  });
  $$('[data-market-example]').forEach((button) => button.addEventListener('click', () => {
    form.elements.product.value = button.dataset.marketExample;
    form.elements.country.value = button.dataset.country;
    form.elements.product.setCustomValidity('');
    form.elements.country.setCustomValidity('');
    marketDraftEdited = true;
    updateMarketDraft();
    form.elements.product.focus();
  }));
  $('#market-panel').addEventListener('click', (event) => {
    const findProspects = event.target.closest('[data-market-find-prospects]');
    if (findProspects) {
      const { viewedReport } = marketResearch.snapshot();
      const reportId = findProspects.dataset.marketFindProspects;
      if (viewedReport?.identity.id !== reportId) return;
      const ids = { marketReportId: reportId };
      writeWorkflowUrl(ids, 'research', true);
      writeWorkflowUrl(ids, 'prospects');
      restoreWorkflow({ ids, view: 'prospects' }, { focus: true });
      return;
    }
    const button = event.target.closest('button[data-market-action]');
    if (button?.getAttribute('aria-disabled') === 'false') marketResearch[button.dataset.marketAction]();
    const link = event.target.closest('a[data-market-jump]');
    if (!link) return;
    event.preventDefault();
    focusMarketReference(link);
  });
}

function bindEvents() {
  bindMarketEvents();
  window.addEventListener('popstate', applyLocation);
  $$('.nav-item[data-view]').forEach((item) => item.addEventListener('click', () => visitView(item.dataset.view)));
  $$('[data-action="focus-research-form"]').forEach((item) => item.addEventListener('click', () => {
    visitView('research');
    $('.research-query-tools').open = true;
    $('#research-form').elements.product.focus();
  }));
  $$('[data-action="focus-prospect-form"]').forEach((item) => item.addEventListener('click', () => { visitView('prospects'); setTimeout(() => $('input[name="product"]', $('#prospect-form'))?.focus(), 140); }));
  $('[data-h2-back-market]').addEventListener('click', () => {
    if (h2?.report?.marketReportId) visitView('research', h2.report.marketReportId);
  });
  $('[data-h2-retry]').addEventListener('click', () => {
    if (h2?.retry) restoreWorkflow(h2.retry);
  });

  $$('[data-prospect-suggestion]').forEach((button) => button.addEventListener('click', () => {
    const form = $('#prospect-form');
    form.elements.product.value = button.dataset.prospectSuggestion;
    form.elements.country.value = button.dataset.country;
    updateProspectSubmit();
    renderH2Context();
    form.elements.description.focus();
  }));

  const updateProspectForm = () => {
    updateProspectSubmit();
    renderH2Context();
  };
  $('#prospect-form').addEventListener('input', updateProspectForm);
  $('#prospect-form').addEventListener('change', updateProspectForm);
  $('#prospect-form').addEventListener('submit', (event) => {
    event.preventDefault();
    cancelBatchView();
    restoredDossier = null;
    dossiers.selectTarget(dossierTarget(discovery.snapshot()), { userInitiated: true });
    startProspectSearch(event.currentTarget);
  });
  $('#prospect-search').addEventListener('input', (event) => {
    state.prospectQuery = event.currentTarget.value;
    renderProspectTable();
  });
  $('#prospect-filter-button').addEventListener('click', (event) => {
    state.prospectFilter = state.prospectFilter === 'high' ? 'all' : 'high';
    event.currentTarget.classList.toggle('active', state.prospectFilter === 'high');
    $('span', event.currentTarget).textContent = state.prospectFilter === 'high' ? '高匹配' : '筛选';
    renderProspectTable();
  });
  $('#prospect-sort-button').addEventListener('click', (event) => {
    state.prospectSort = state.prospectSort === 'desc' ? 'asc' : 'desc';
    event.currentTarget.classList.add('active');
    $('span', event.currentTarget).textContent = state.prospectSort === 'desc' ? '匹配度 ↓' : '匹配度 ↑';
    renderProspectTable();
  });

  $('[data-prospect-action="research"]').addEventListener('click', () => batches.preview());
  $('#company-research-batch').addEventListener('click', (event) => {
    const button = event.target.closest('[data-batch-action]');
    if (!button || button.disabled) return;
    const { batchAction, itemId } = button.dataset;
    if (batchAction === 'start') {
      cancelBatchView();
      batches.start();
    }
    if (batchAction === 'read') batches.read();
    if (batchAction === 'stop') batches.stop();
    if (batchAction === 'continue') batches.continuePending();
    if (batchAction === 'view') openBatchDossier(batches.snapshot().batch?.id, itemId);
  });
  $('#batch-review-confirm').addEventListener('close', (event) => {
    const pending = pendingBatchView;
    pendingBatchView = null;
    if (pending?.intent === batchViewIntent && event.currentTarget.returnValue === 'discard') {
      openBatchDossier(pending.batchId, pending.itemId, true);
    }
  });

  $('#prospect-results').addEventListener('change', (event) => {
    const selectAll = event.target.closest('#prospect-select-all');
    if (selectAll) {
      cancelBatchView();
      discovery.setChecked(visibleProspects(), selectAll.checked);
      renderProspectTable();
      return;
    }
    const checkbox = event.target.closest('[data-prospect-check]');
    if (!checkbox) return;
    cancelBatchView();
    discovery.setChecked([leadIdentity(checkbox.closest('.prospect-table-row'))], checkbox.checked);
    renderProspectTable();
  });
  $('#prospect-results').addEventListener('click', (event) => {
    if (event.target.closest('a, input')) return;
    const row = event.target.closest('.prospect-table-row');
    if (row) openProspectDetails(leadIdentity(row));
  });
  $('#prospect-results').addEventListener('keydown', (event) => {
    if (event.target.closest('a, input, button')) return;
    const row = event.target.closest('.prospect-table-row');
    if (!row || !['Enter', ' '].includes(event.key)) return;
    event.preventDefault();
    openProspectDetails(leadIdentity(row));
  });
  $('#keyword-plan').addEventListener('click', async (event) => {
    const button = event.target.closest('[data-copy-keyword]');
    if (!button) return;
    try {
      await navigator.clipboard.writeText(button.dataset.copyKeyword);
      showToast(`已复制：${button.dataset.copyKeyword}`);
    } catch {
      showToast('复制失败，请手动选择关键词');
    }
  });
  window.matchMedia('(max-width: 1480px)').addEventListener('change', () => {
    if (!useProspectDrawer()) {
      hideProspectDrawer();
      dossiers.selectTarget(dossierTarget(discovery.snapshot()));
    } else if (outreachIntent && discovery.snapshot().selectedLead) {
      openProspectDetails(discovery.snapshot().selectedLead);
    }
    renderDossier();
  });
  $('#close-prospect-drawer').addEventListener('click', closeProspectDetails);
  $('#prospect-drawer-backdrop').addEventListener('click', (event) => { if (event.target === event.currentTarget) closeProspectDetails(); });

  const claimDossierSelection = () => dossiers.selectTarget(dossierTarget(discovery.snapshot()), { userInitiated: true });
  document.addEventListener('focusin', (event) => {
    if (event.target.closest('.discovery-review-form [name]')) claimDossierSelection();
  });
  const claimReviewEdit = (event) => {
    if (!event.target.closest('.discovery-review-form [name]')) return;
    cancelBatchView();
    claimDossierSelection();
  };
  document.addEventListener('input', claimReviewEdit);
  document.addEventListener('change', claimReviewEdit);
  document.addEventListener('submit', (event) => {
    const form = event.target.closest('.discovery-review-form');
    if (!form) return;
    event.preventDefault();
    if (!state.authKnown || !state.user || $('fieldset', form).disabled) return;
    cancelBatchView();
    claimDossierSelection();
    const changes = Object.fromEntries(new FormData(form));
    if (form.dataset.reviewKind === 'hs') {
      const { runId, candidateIndex, globalCode, countryCode } = form.dataset;
      discovery.reviewHs({ runId, candidateIndex: Number(candidateIndex), globalCode: globalCode || null,
        countryCode: countryCode || null }, changes);
    } else {
      discovery.reviewLead(leadIdentity(form), changes);
    }
  });
  document.addEventListener('click', (event) => {
    const outreachButton = event.target.closest('[data-outreach-open]');
    if (outreachButton && !outreachButton.disabled) openOutreach(outreachButton);
    if (event.target.closest('[data-review-login]')) openProfileModal();
    if (event.target.closest('[data-discovery-reload]')) {
      cancelBatchView();
      claimDossierSelection();
      discovery.reloadRun();
    }
    if (event.target.closest('[data-discovery-restore]')) restoreDiscovery();

    const recovery = event.target.closest('[data-dossier-recovery]')?.dataset.dossierRecovery;
    if (recovery === 'retry') restoreCompanyDossier();
    if (recovery === 'open' && restoredDossier) openProspectDetails(restoredDossier);

    const button = event.target.closest('[data-dossier-action]');
    if (!button || button.disabled) return;
    const snapshot = dossiers.snapshot();
    if (!sameDetail(snapshot.selectedTarget, leadIdentity(button.closest('.js-company-dossier')))) return;
    const { dossierAction, dossierId } = button.dataset;
    cancelBatchView();
    if (dossierAction === 'read') {
      const previous = snapshot.request;
      const retry = previous?.status === 'failed' && previous.dossierId === dossierId ? previous : null;
      dossiers.readVersion({ dossierId, evidenceOrigin: retry?.evidenceOrigin ?? snapshot.view?.evidenceOrigin,
        expectedVersion: retry?.expectedVersion });
    }
    if (['research', 'refresh'].includes(dossierAction) && !batches.blocksResearch(snapshot.selectedTarget)) {
      dossiers.research({ refresh: dossierAction === 'refresh' });
    }
  });

  $('#sidebar-profile').addEventListener('click', openProfileModal);
  $('#top-profile').addEventListener('click', openProfileModal);
  $('#close-profile-modal').addEventListener('click', closeProfileModal);
  $('#profile-modal').addEventListener('click', (event) => { if (event.target === event.currentTarget) closeProfileModal(); });
  $('#close-zhihu-gate')?.addEventListener('click', hideZhihuGate);
  $('#zhihu-gate-modal')?.addEventListener('click', (event) => { if (event.target === event.currentTarget) hideZhihuGate(); });
  document.addEventListener('keydown', (event) => {
    const gateOpen = $('#zhihu-gate-modal') && !$('#zhihu-gate-modal').classList.contains('hidden');
    const profileOpen = !$('#profile-modal').classList.contains('hidden');
    const drawer = $('#prospect-drawer-backdrop');
    const drawerOpen = !drawer.classList.contains('hidden');
    if (event.key === 'Tab' && drawerOpen && !profileOpen && !gateOpen) containDrawerTab(event, drawer);
    if (event.key === 'Escape') {
      if (gateOpen) hideZhihuGate();
      else if (profileOpen) closeProfileModal();
      else if (drawerOpen) closeProspectDetails();
    }
  });
  $$('.auth-tab').forEach((tab) => tab.addEventListener('click', () => switchAuthView(tab.dataset.authView)));
  $('#login-form').addEventListener('submit', (event) => { event.preventDefault(); submitAccountForm(event.currentTarget, '/api/auth/login', '登录成功，Profile 已同步'); });
  $('#register-form').addEventListener('submit', (event) => { event.preventDefault(); submitAccountForm(event.currentTarget, '/api/auth/register', 'Profile 创建成功'); });
  $('#profile-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    setFormBusy(event.currentTarget, true);
    try {
      const result = await requestJSON('/api/profile', 'PATCH', Object.fromEntries(new FormData(event.currentTarget)));
      renderProfile(result.user);
      closeProfileModal();
      showToast('个人资料已更新');
    } catch (error) {
      showToast(error.message);
    } finally {
      setFormBusy(event.currentTarget, false);
    }
  });
  $('#logout-button').addEventListener('click', async () => {
    try { await postJSON('/api/auth/logout', {}); } catch { /* Clear the local state even if the session already expired. */ }
    renderProfile(null);
    closeProfileModal();
    showToast('已退出登录');
  });
  $('#zhihu-oauth-login')?.addEventListener('click', (event) => {
    if (event.currentTarget.getAttribute('aria-disabled') === 'true') {
      event.preventDefault();
      showToast('知乎 OAuth 尚未配置公网回调或凭证');
    }
  });
  $('#zhihu-oauth-logout')?.addEventListener('click', async () => {
    try { await postJSON('/api/oauth/logout', {}); } catch { /* Ignore if already expired. */ }
    closeProfileModal();
    await loadZhihuOAuth();
    showToast('已退出知乎授权');
  });
  $('#zhihu-oauth-test')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    const resultsEl = $('#zhihu-oauth-results');
    button.disabled = true;
    try {
      const response = await postJSON('/api/oauth/run-all', {});
      resultsEl.textContent = '';
      for (const item of response.results || []) {
        const row = document.createElement('div');
        row.className = 'zhihu-oauth-row';
        row.textContent = `${item.name}：${item.status === 'success' ? '已获取数据' : item.status === 'empty' ? '空数据' : item.message || '失败'}`;
        resultsEl.append(row);
      }
      resultsEl.classList.remove('hidden');
    } catch (error) {
      showToast(error.message);
    } finally {
      button.disabled = false;
    }
  });
}

renderProspectTable();
$('[data-discovery-workflow]').append(createWorkflowSteps('discovery'));
bindEvents();
applyLocation();
loadCurrentUser();
loadZhihuOAuth();
refreshCapabilities();
if (!h2) restoreDiscovery();
batches.restore();
