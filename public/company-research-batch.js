export const batchEndpoint = '/api/company-research-batches';
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const runId = /^[A-Za-z0-9-]{1,100}$/;
const entityId = /^[A-Za-z0-9_-]{1,160}$/;
const hash = /^[0-9a-f]{64}$/;
const origin = (value) => ['live', 'fixture'].includes(value);
const integer = (value) => Number.isSafeInteger(value) && value >= 0;
const valid = (value, pattern) => typeof value === 'string' && pattern.test(value);
export const validBatchId = (value) => valid(value, uuid);

const rowLabels = { pending: '未开始', running: '采集中', completed: '档案已保存', failed: '失败', skipped: '已跳过', interrupted: '已中断' };
const batchLabels = { open: '有未开始项', running: '采集中', stopping: '正在停止', completed: '处理完毕', stopped: '已停止', interrupted: '已中断' };
const outcomeLabels = { generated: '本次生成', reused: '复用已保存版本' };
const dossierLabels = { complete: '核心资料齐全', partial: '资料不完整', empty: '未找到可用资料', unavailable: '暂无法形成可用资料' };
const reasons = { batch_stopped: '已请求停止', client_disconnected: '请求连接中断', selected_leads_rejected: '所选线索均已被人工拒绝',
  service_restarted: '服务已重启', receipt_not_saved: '上次未能保存批次回执', deadline_exceeded: '已达到主动采集期限', cancelled: '采集已取消' };
const resourceLabels = { search: '搜索次数', page: '网页请求次数', activeDurationMs: '主动采集毫秒' };
const limitKeys = { search: 'maxSearchCalls', page: 'maxPageRequests', activeDurationMs: 'activeTimeoutMs' };

export function sameBatchValue(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && sameBatchValue(a[key], b[key]));
}

function scope(value) {
  return valid(value?.runId, runId) && origin(value?.evidenceOrigin) && Array.isArray(value?.targets) && value.targets.length > 0
    && value.targets.every((target) => target?.runId === value.runId && valid(target?.companyId, entityId) && valid(target?.leadId, entityId))
    && Array.isArray(value.excludedTargets) && value.excludedTargets.every((target) => target?.reason === 'lead_rejected'
      && value.targets.some((entry) => entry.runId === target.runId && entry.companyId === target.companyId && entry.leadId === target.leadId))
    && valid(value.quoteHash, hash);
}

function companiesMatch(entries, { targets, excludedTargets }) {
  if (!Array.isArray(entries) || new Set(entries.map((item) => item?.companyId)).size !== entries.length) return false;
  const excluded = new Set(excludedTargets.map(({ leadId }) => leadId));
  const grouped = new Map();
  for (const { companyId, leadId } of targets) {
    if (!grouped.has(companyId)) grouped.set(companyId, []);
    const leads = grouped.get(companyId);
    if (!leads.includes(leadId)) leads.push(leadId);
  }
  const eligible = [...grouped].filter(([, leads]) => leads.some((id) => !excluded.has(id)));
  return entries.length === eligible.length && entries.every((item, index) => {
    const [companyId, leadIds] = eligible[index];
    return item?.companyId === companyId && sameBatchValue(item.leadIds, leadIds) && typeof item.displayName === 'string'
      && item.primaryLeadId === leadIds.find((id) => !excluded.has(id));
  });
}

function limitsValid(policy) {
  return integer(policy?.maxCompanies) && policy.maxCompanies <= 5
    && Object.values(limitKeys).every((key) => integer(policy.perCompanyLimits?.[key]) && integer(policy.stageLimits?.[key]))
    && ['pageConcurrency', 'perHostConcurrency'].every((key) => integer(policy.perCompanyLimits?.[key]) && policy.perCompanyLimits[key] > 0);
}

function requiredBudget(count, policy) {
  return Object.fromEntries(Object.entries(limitKeys).map(([key, limit]) => [key, count * policy.perCompanyLimits[limit]]));
}

export function validBatchPreview(value, targets) {
  if (!scope(value) || !sameBatchValue(value.targets, targets) || !companiesMatch(value.companies, value) || !limitsValid(value.policy)) return false;
  const count = value.companies.length;
  const required = { companies: count, ...requiredBudget(count, value.policy) };
  const { maxCompanies, perCompanyLimits, stageLimits } = value.policy;
  const cap = Math.min(maxCompanies, ...Object.values(limitKeys).filter((key) => perCompanyLimits[key] > 0)
    .map((key) => Math.floor(stageLimits[key] / perCompanyLimits[key])));
  const shortfall = Object.fromEntries(Object.entries(required).map(([key, amount]) => [key,
    Math.max(0, amount - (key === 'companies' ? maxCompanies : stageLimits[limitKeys[key]]))]));
  return sameBatchValue(value.required, required) && sameBatchValue(value.shortfall, shortfall)
    && sameBatchValue(value.capacity, { maxCompanies: cap, executableCount: Math.min(count, cap) })
    && value.canStart === (count > 0 && count <= cap);
}

export function batchIdentity(batch) {
  const { id, runId, evidenceOrigin, quoteHash, requestHash, targets, excludedTargets, policy, createdAt, items } = batch;
  return { id, runId, evidenceOrigin, quoteHash, requestHash, targets, excludedTargets, policy, createdAt,
    items: items.map(({ id, companyId, leadIds, primaryLeadId, displayName, allocationId, limits }) => ({
      id, companyId, leadIds, primaryLeadId, displayName, allocationId, limits
    })) };
}

export function validBatch(value, id) {
  if (!scope(value) || value.schemaVersion !== 1 || !validBatchId(value.id) || value.id !== id
    || !valid(value.requestHash, hash) || !integer(value.revision) || value.revision < 1
    || !Object.hasOwn(batchLabels, value.status) || !limitsValid(value.policy) || !companiesMatch(value.items, value)
    || value.items.length < 1 || value.items.length > value.policy.maxCompanies
    || new Set(value.items.map((item) => item.id)).size !== value.items.length
    || new Set(value.items.map((item) => item.allocationId)).size !== value.items.length) return false;
  const reserved = requiredBudget(value.items.length, value.policy);
  if (!sameBatchValue(reserved, value.budget?.reserved) || Object.entries(limitKeys).some(([key, limit]) => reserved[key] > value.policy.stageLimits[limit])) return false;
  const counts = { total: value.items.length, ...Object.fromEntries(Object.keys(rowLabels).map((key) => [key, 0])) };
  const used = { search: 0, page: 0, activeDurationMs: 0 };
  let complete = true;
  for (const item of value.items) {
    if (!validBatchId(item.id) || !validBatchId(item.allocationId) || !Object.hasOwn(rowLabels, item.status)
      || !sameBatchValue(item.limits, value.policy.perCompanyLimits)
      || (item.error !== null && (typeof item.error?.message !== 'string' || typeof item.error?.code !== 'string'))
      || (item.terminationReason !== null && typeof item.terminationReason !== 'string')) return false;
    counts[item.status]++;
    const result = item.dossier;
    if (item.status === 'completed') {
      if (!validBatchId(result?.dossierId) || !integer(result.version) || result.version < 1
        || result.evidenceOrigin !== value.evidenceOrigin || !Object.hasOwn(dossierLabels, result.resultStatus)
        || !Object.hasOwn(outcomeLabels, item.outcome)) return false;
    } else if (result !== null || item.outcome !== null) return false;
    let itemComplete = true;
    for (const [key, limit] of Object.entries(limitKeys)) {
      const amount = item.attemptUsage?.[key];
      if (amount !== null && (!integer(amount) || amount > item.limits[limit])) return false;
      if (amount !== 0 && (item.status === 'pending' || item.outcome === 'reused')) return false;
      itemComplete &&= amount !== null;
      used[key] = used[key] === null || amount === null ? null : used[key] + amount;
    }
    if (item.usageComplete !== itemComplete || (item.status === 'running' && itemComplete)) return false;
    complete &&= itemComplete;
  }
  const closedByStop = typeof value.stopRequestedAt === 'string';
  const status = value.status === 'interrupted' && !counts.pending && !counts.running ? 'interrupted'
    : closedByStop ? (counts.running ? 'stopping' : 'stopped')
      : counts.running ? 'running' : counts.pending ? 'open' : 'completed';
  return (value.stopRequestedAt === null || closedByStop) && (!closedByStop || counts.pending === 0)
    && value.status === status && counts.running <= 1 && sameBatchValue(value.counts, counts)
    && value.budget.usageComplete === complete && sameBatchValue(value.budget.used, used);
}

export const terminalBatch = (batch) => Boolean(batch && ['stopped', 'interrupted', 'completed'].includes(batch.status));
export const terminalItem = (item) => Boolean(item && ['completed', 'failed', 'skipped', 'interrupted'].includes(item.status));

export function renderCompanyResearchBatch({ batch, preview, busy, driving, notice, storageNotice, canContinue, batchId, waitingItemId }, escape, currentRunId) {
  const usage = (values) => Object.keys(resourceLabels).map((key) => resourceLabels[key] + ' ' + (values[key] ?? '未知')).join(' · ');
  const button = (action, label, attributes = '') => '<button class="table-tool batch-button" type="button" data-batch-action="' + action + '" ' + attributes + '>' + label + '</button>';
  if (!batchId && !preview && !notice && !storageNotice && !busy) return '';
  let html = '<h3>批量企业研究</h3>';
  if (notice || storageNotice) html += '<p role="status">' + escape([notice, storageNotice].filter(Boolean).join(' ')) + '</p>';
  if (preview) {
    html += '<p>已选 ' + new Set(preview.targets.map(({ leadId }) => leadId)).size + ' 条线索，纳入 ' + preview.companies.length + ' 家企业。</p>';
    html += '<p>预留上限 ' + usage(preview.required) + '。本次最多容纳 ' + preview.capacity.maxCompanies + ' 家企业。</p>';
    if (preview.companies.length) html += '<ol>' + preview.companies.map(({ displayName, companyId, leadIds }) =>
      '<li><strong>' + escape(displayName) + '</strong> <small>' + escape(companyId) + ' · ' + leadIds.length + ' 条线索</small></li>').join('') + '</ol>';
    if (preview.excludedTargets.length) html += '<p>人工拒绝的线索已排除</p><ul>' + preview.excludedTargets.map(({ leadId, companyId, displayName }) =>
      '<li>' + escape(displayName || companyId) + ' · ' + escape(leadId) + '</li>').join('') + '</ul>';
    if (preview.canStart) html += button('start', '启动 ' + preview.companies.length + ' 家企业研究', busy || driving ? 'disabled' : '');
    else if (preview.companies.length) html += '<p>额度不足。企业数量缺口 ' + preview.shortfall.companies + ' · ' + usage(preview.shortfall) + '</p>';
    else html += '<p>当前选择没有可启动的企业。</p>';
  }
  if (batch) {
    const { counts, budget } = batch;
    html += '<p>发现运行 <code>' + escape(batch.runId) + '</code> · ' + (batch.evidenceOrigin === 'fixture' ? '固定样本' : '实时来源') + '</p>';
    html += '<p role="status">' + batchLabels[batch.status] + ' · 已处理 ' + (counts.total - counts.pending - counts.running) + '/' + counts.total +
      ' · 有档案 ' + counts.completed + ' · 失败 ' + counts.failed + ' · 跳过 ' + counts.skipped + ' · 中断 ' + counts.interrupted + '</p>';
    html += '<p>预留 ' + usage(budget.reserved) + '</p><p>实际 ' + usage(budget.used) +
      (budget.usageComplete ? '' : '（部分用量待确认，预留为上界）') + '</p><ul class="batch-items">';
    for (const item of batch.items) {
      const canView = item.dossier;
      const reference = canView ? ' · ' + outcomeLabels[item.outcome] + ' · ' + dossierLabels[item.dossier.resultStatus] + ' · v' + item.dossier.version : '';
      const reason = reasons[item.terminationReason] || (item.error?.code === 'BATCH_SOURCE_CONFLICT' ? '线索与已保存企业的归属发生变化。'
        : item.error && '研究失败，无法保存该企业档案。');
      const status = item.status === 'pending' && item.id === waitingItemId ? '等待本项回执' : rowLabels[item.status];
      html += '<li><div><strong>' + escape(item.displayName) + '</strong><p>' + status + reference +
        (reason ? ' · ' + escape(reason) : '') + '</p><small>' + usage(item.attemptUsage) + '</small></div>' +
        (canView ? button('view', currentRunId === batch.runId ? '查看档案' : '打开本批发现结果并查看档案', 'data-item-id="' + escape(item.id) + '"') : '') + '</li>';
    }
    html += '</ul>';
  }
  if (batchId && busy !== 'create') {
    html += '<div class="batch-actions">';
    html += button('read', '回读批次', busy ? 'disabled' : '');
    if (!terminalBatch(batch)) html += button('stop', '停止本批', busy === 'stop' || batch?.status === 'stopping' ? 'disabled' : '');
    if (canContinue) html += button('continue', '继续未开始项', busy ? 'disabled' : '');
    html += '</div>';
  }
  return html;
}
