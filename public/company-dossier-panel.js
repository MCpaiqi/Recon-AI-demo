const resultLabels = { complete: '核心资料齐全', partial: '资料不完整', empty: '未找到可用资料', unavailable: '暂无法形成档案' };
const originLabels = { live: '真实来源', fixture: '固定样本', user: '人工记录' };
const factLabels = {
  companyName: '企业名称', businessRole: '企业角色', companyType: '企业类型', productMention: '产品',
  country: '企业所在地', city: '所在城市', address: '地址', officeCountry: '经营办事处',
  officeOperatingCountry: '办事处经营国家', importerCountry: '进口商国家', serviceMarket: '服务市场', exportMarket: '出口市场',
  website: '网站', registrationNumber: '注册编号', taxId: '税号'
};
const factStatus = { supported: '有来源支持', conflicting: '来源冲突', inferred: '推断', unknown: '未知' };
const contactLabels = { email: '邮箱', phone: '电话', whatsapp: 'WhatsApp', linkedin: 'LinkedIn' };
const contactStatus = { observed: '来源中已观察，联系前仍需复核', conflicting: '来源冲突，联系前仍需复核', unverified: '待核验' };
const reviewStatus = { pending: '待审核', approved: '人工通过', rejected: '人工拒绝', proposed: '待确认', confirmed: '已确认' };
const gapLabels = { phone: '公开电话', contacts: '公开联系', businessRole: '企业角色', identity: '主体',
  country: '目标国家关系', product: '商品范围', financials: '财务', credit: '信用', purchaseIntent: '采购意向', facts: '经营资料' };
const relationLabels = { location: '所在地匹配', office: '办事处匹配', importer_country: '进口商国家匹配' };
const scopeLabels = { supported: '有依据', matched: '匹配', mismatched: '不符', conflicting: '来源冲突', unknown: '待核验' };
const waiting = { research: '正在研究这家公司…', refresh: '正在重新采集…', read: '正在读取已保存档案…' };

export function renderDossierPanel(snapshot, escapeHTML) {
  const { selectedTarget, view, request, error, viewedVersion, newestKnownVersion, contextChanged } = snapshot;
  if (!selectedTarget) return '';
  const e = escapeHTML;
  const value = (item) => e(item === null || item === undefined || item === '' ? '未知' : item);
  const link = (href, label) => href ? `<a href="${e(href)}" target="_blank" rel="noopener noreferrer">${value(label)}</a>` : value(label);
  const loading = request?.status === 'loading';
  const button = (action, label, dossierId = null) => `<button type="button" class="table-tool" data-dossier-action="${action}"
    ${dossierId ? `data-dossier-id="${e(dossierId)}"` : ''} ${loading ? 'disabled' : ''}>${label}</button>`;

  function evidence(id) {
    const record = view.evidenceById.get(id);
    return `<li class="dossier-source" data-evidence-id="${e(id)}">
      <strong>${link(record.sourceUrl, record.title || record.sourceType)}</strong>
      <small>${value(originLabels[record.origin])} · ${value(record.sourceType)} · Provider ${value(record.provider)}</small>
      <small>原记录 ${value(record.sourceRecordId)} · 证据 <code>${e(id)}</code></small>
      <p>${value(record.excerpt)}</p>
      <small>采集 ${value(record.retrievedAt)} · 发布 ${value(record.publishedAt)} · 事件 ${value(record.eventAt)}</small>
    </li>`;
  }

  const sourceList = (ids) => `<ul class="dossier-list">${ids.map(evidence).join('')}</ul>`;
  const sources = (ids) => ids.length ? `<details class="dossier-references"><summary>来源（${ids.length}）</summary>${sourceList(ids)}</details>` : '';

  function facts() {
    if (!view.facts.length) return '<p>暂无可展示的企业事实。</p>';
    return `<ul class="dossier-list">${view.facts.map((item) => `<li>
      <strong>${value(factLabels[item.field] ?? item.field)}</strong> · ${value(item.value)}
      <small>${value(factStatus[item.status])}${item.verifiedAt ? ' · 核验时间 ' + e(item.verifiedAt) : ''}</small>
      ${sources(item.evidenceIds)}</li>`).join('')}</ul>`;
  }

  function scope() {
    return `<ul class="dossier-list">${[['identity', '企业主体'], ['country', '目标国家关系'], ['product', '商品范围']].map(([field, label]) => {
      const claim = view.scopeAssessment[field];
      const status = field === 'country' && claim.status === 'matched' ? relationLabels[claim.relation] : null;
      return `<li><strong>${label}</strong> · ${value(status || scopeLabels[claim.status])}
        ${claim.reasonCodes.length ? `<small>${e(claim.reasonCodes.join(' · '))}</small>` : ''}${sources(claim.evidenceIds)}</li>`;
    }).join('')}</ul>`;
  }

  function contacts() {
    if (!view.contacts.length) return '<p>暂无可展示的公开联系。</p>';
    return `<ul class="dossier-list">${view.contacts.map((item) => `<li data-contact-id="${e(item.id)}">
      <strong>${value(contactLabels[item.type])}</strong> · ${link(item.href, item.value)}
      <small>${value(contactStatus[item.status])} · 观察 ${value(item.observedAt)}</small>
      ${sources(item.evidenceIds)}</li>`).join('')}</ul>`;
  }

  function entries(items) {
    return items.length ? `<ul class="dossier-list">${items.map((item) => `<li>
      ${item.field ? `<strong>${value(gapLabels[item.field] ?? item.field)}</strong> · ` : ''}
      ${value(item.message || item.text || item.code)}${sources(item.evidenceIds)}</li>`).join('')}</ul>` : '';
  }

  function diagnostics() {
    const budget = view.budgetUsage;
    const planned = new Map(view.queryPlan.map((item) => [item.id, item]));
    const hs = view.context.hsCandidates.flatMap((item) => item ? [item.globalHsCode, item.countryHsCode].filter(Boolean) : []);
    return `<details class="dossier-disclosure"><summary>来源和执行详情</summary>
      ${view.companyEvidenceIds.length ? `<h5>企业来源</h5>${sourceList(view.companyEvidenceIds)}` : ''}
      ${hs.length ? `<h5>HS 上下文</h5><ul class="dossier-list">${hs.map((item) =>
        `<li>${value(item.code)} · ${value(item.description)}${sources(item.evidenceRecordIds)}</li>`).join('')}</ul>` : ''}
      ${view.searchObservations.length ? `<h5>搜索命中记录</h5><ul class="dossier-list">${view.searchObservations.map((item) =>
        `<li>${value(item.queryId)} · ${value(item.provider)} · 采集 ${value(item.retrievedAt)}${sources(item.evidenceIds)}</li>`).join('')}</ul>` : ''}
      <h5>该版本的执行记录</h5>
      <p>搜索 ${value(budget.used.search)} / ${value(budget.limits.maxSearchCalls)}
        · 页面 ${value(budget.used.page)} / ${value(budget.limits.maxPageRequests)}</p>
      <small>开始 ${value(budget.startedAt)} · 截止 ${value(budget.deadlineAt)}</small>
      ${budget.reasons.length ? `<p>${e(budget.reasons.join(' · '))}</p>` : ''}
      ${view.queryExecutions.length ? `<ul class="dossier-list">${view.queryExecutions.map((item) =>
        `<li>${value(planned.get(item.queryId)?.query || item.queryId)} · ${value(item.provider)}
          <small>${value(item.status)} · 命中 ${value(item.resultCount)} · ${value(item.errorCode || item.reason || item.httpStatus)}</small>
          <small>开始 ${value(item.startedAt)} · 完成 ${value(item.completedAt)}</small></li>`).join('')}</ul>` : ''}
      ${budget.documentPlan.length ? `<ul class="dossier-list">${budget.documentPlan.map((item) =>
        `<li>${link(item.sourceUrl, item.sourceUrl || item.purpose)} · ${value(item.status)}
          <small>${value(item.reason || item.httpStatus)} · 采集 ${value(item.retrievedAt)}</small></li>`).join('')}</ul>` : ''}
    </details>`;
  }

  function generatedFrom() {
    const lead = view.sourceSnapshot.leads.find(({ id, companyId }) => id === selectedTarget.leadId && companyId === selectedTarget.companyId);
    const reviews = view.sourceSnapshot.hsReviews.filter(Boolean);
    return `<details class="dossier-disclosure"><summary>生成依据</summary>
      <p>发现运行 <code>${e(view.runId)}</code> · 企业 <code>${e(view.companyId)}</code> · 档案 <code>${e(view.id)}</code></p>
      ${lead ? `<p>生成时人工审核 · ${value(reviewStatus[lead.reviewStatus])} · ${value(lead.reviewedAt)}</p>
        <p>生成时发现评分 ${value(lead.leadScore)} · 资格 ${value(lead.qualificationTier)}</p>
        ${lead.reviewNote ? `<p>${e(lead.reviewNote)}</p>` : ''}` : '<p>当前 Lead 在该版本的生成依据中无对应记录。</p>'}
      ${reviews.length ? `<ul class="dossier-list">${reviews.map((item) => `<li>HS 审核 · ${value(reviewStatus[item.reviewStatus])}
        · ${value(item.reviewedAt)} ${e(item.reviewNote)}${sources(item.evidenceRecordIds)}</li>`).join('')}</ul>` : ''}
    </details>`;
  }

  const displayedName = view?.identityProfile.names[0] || view?.facts.find(({ field, status }) => field === 'companyName' && status === 'supported')?.value;
  const failedId = request?.kind === 'read' && request.status === 'failed' ? request.dossierId : null;
  const savedId = viewedVersion?.dossierId;
  const previousId = view?.previousDossierId;
  const newestId = newestKnownVersion?.dossierId;
  const actions = [
    !view && savedId && savedId !== failedId ? button('read', '查看已保存档案', savedId) : '',
    !view && (!savedId || failedId) ? button('research', '研究这家公司') : '',
    view ? button('research', '按当前结果获取') + button('refresh', '重新采集') : '',
    previousId && previousId !== failedId ? button('read', '查看上一版', previousId) : '',
    view && newestId && newestId !== failedId && newestKnownVersion.version > view.version ? button('read', '返回已知新版', newestId) : '',
    failedId && error?.status !== 404 ? button('read', '重新读取档案', failedId) : '',
    view ? `<button type="button" class="table-tool dossier-outreach" data-outreach-open="${e(view.id)}" ${loading ? 'disabled' : ''}>制定开发策略</button>` : ''
  ];
  return `<section class="company-dossier">
    <header class="dossier-heading"><h3>企业研究档案</h3>
      ${view ? `<span class="dossier-version">v${view.version}</span><span class="dossier-origin">${value(originLabels[view.evidenceOrigin])}</span>
        ${view.evidenceOrigin === 'fixture' ? '<span class="h2-demo">Demo</span>' : ''}` : ''}
    </header>
    ${view ? `<div class="dossier-meta"><strong>${value(displayedName)}</strong>
      <span>${value(view.context.product?.originalName)} · 目标国家 ${value(view.context.targetCountry?.name || view.context.targetCountry?.country)}</span>
      <span>${value(resultLabels[view.resultStatus])}</span><span>生成 ${e(view.generatedAt)}</span></div>` : ''}
    <div class="dossier-actions">${actions.join('')}</div>
    <div class="dossier-feedback">
      ${loading ? `<p>${value(waiting[request.kind])}</p>` : ''}
      ${error ? `<p class="dossier-error">${e(error.message)}</p>` : ''}
      ${contextChanged ? '<p>发现结果已更新。该档案保留生成时的发现快照。</p>' : ''}
    </div>
    <p class="dossier-hint">${view ? '获取当前结果可能调用资料来源。重新采集会创建一个新版本。' :
      viewedVersion ? '已保存档案可直接读取。' : '研究会按当前发现结果查阅资料来源。'}</p>
    ${view ? `
      <section><h4>为什么值得研究</h4>${entries(view.matchReasons) || '<p>暂未找到可定位的匹配理由。</p>'}</section>
      <section><h4>主体与经营资料</h4>${facts()}</section>
      <section><h4>本次范围判断</h4>${scope()}</section>
      <section><h4>公开联系方式</h4>${contacts()}</section>
      <section><h4>需要人工确认</h4>${entries(view.uncertainties)}${entries(view.reasons)}</section>
      ${generatedFrom()}${diagnostics()}` : ''}
  </section>`;
}
