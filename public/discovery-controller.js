import { toDiscoveryView } from './discovery-model.js';

export const lastDiscoveryKey = 'recon-ai:last-discovery-run:v1';
const discoveryPath = '/api/lead-discovery';
const validId = (id) => typeof id === 'string' && /^[A-Za-z0-9-]{1,100}$/.test(id);
const runPath = (id) => discoveryPath + '/runs/' + id;
const hsStatuses = ['proposed', 'confirmed', 'rejected'];
const leadStatuses = ['pending', 'approved', 'rejected'];

function searchPayload(fields) {
  return {
    product: { name: fields.product, description: fields.description },
    country: fields.country,
    hsCode: fields.hsCode,
    targetCompanyTypes: [fields.targetCompanyType].filter(Boolean),
    ...(fields.marketReportId ? { marketReportId: fields.marketReportId } : {})
  };
}

function parseResult(response, expectedId) {
  const run = response?.run;
  if (response?.ok !== true || !validId(run?.id) || (expectedId && run.id !== expectedId)
    || !Array.isArray(run.leads) || !Array.isArray(run.companies)
    || (run.hsCodes != null && !Array.isArray(run.hsCodes))) {
    throw new Error('服务返回的结果无法与当前请求对应。');
  }
  const view = toDiscoveryView(run);
  if (view.resultStatus === 'empty' && view.prospects.length) throw new Error('服务返回了不一致的空结果。');
  return { run, view };
}

export function createDiscoveryController({ request, storage, onChange = () => {} }) {
  let result = null;
  let displayedVersion = 0;
  let contextRevision = 0;
  let requestVersion = 0;
  let readVersion = 0;
  let attempt = null;
  let review = null;
  let recoveryNotice = null;
  let selectedLead = null;
  let checkedLeadIds = new Set();
  let savedNavigation = 0;
  const saving = new Set();

  function snapshot() {
    return {
      displayedRun: result?.run ?? null, view: result?.view ?? null, displayedVersion, contextRevision,
      attempt, selectedLead, checkedLeadIds: new Set(checkedLeadIds),
      checkedLeads: (result?.view.prospects ?? []).filter(({ leadId }) => checkedLeadIds.has(leadId))
        .map(({ runId, companyId, leadId }) => ({ runId, companyId, leadId })),
      review, recoveryNotice, saving: saving.has(result?.run.id)
    };
  }
  const notify = () => onChange(snapshot());

  function readPointer() {
    try {
      const raw = storage()?.getItem(lastDiscoveryKey);
      if (raw == null) return null;
      const pointer = JSON.parse(raw);
      if (pointer?.version !== 1 || !validId(pointer.runId)) throw new Error('Invalid discovery pointer');
      recoveryNotice = null;
      return pointer.runId;
    } catch {
      recoveryNotice = '本浏览器暂不能自动恢复最近结果。';
      return null;
    }
  }

  function remember(runId) {
    try {
      storage().setItem(lastDiscoveryKey, JSON.stringify({ version: 1, runId }));
      recoveryNotice = null;
    } catch {
      recoveryNotice = '本浏览器暂不能自动恢复最近结果。';
    }
  }

  function updateResult(next) {
    if (JSON.stringify(result?.run) !== JSON.stringify(next.run)) contextRevision += 1;
    result = next;
    const prospects = next.view.prospects;
    selectedLead = prospects.find((item) => sameLead(item, selectedLead)) ?? prospects[0] ?? null;
    const ids = new Set(prospects.map((item) => item.leadId));
    checkedLeadIds = new Set([...checkedLeadIds].filter((id) => ids.has(id)));
  }

  function adopt(next, persist) {
    displayedVersion += 1;
    readVersion += 1;
    review = null;
    selectedLead = null;
    checkedLeadIds.clear();
    updateResult(next);
    if (persist) remember(next.run.id);
  }

  function isDuplicate(fields) {
    return attempt?.kind === 'search' && attempt.status === 'loading'
      && attempt.key === JSON.stringify(searchPayload(fields));
  }

  async function startSearch(fields) {
    cancelSavedRunNavigation();
    if (isDuplicate(fields)) return;
    const payload = searchPayload(fields);
    const version = ++requestVersion;
    const current = { kind: 'search', status: 'loading', payload, key: JSON.stringify(payload) };
    attempt = current;
    notify();
    try {
      const next = parseResult(await request(discoveryPath, 'POST', payload));
      if (version !== requestVersion) return;
      const preserved = !next.view.prospects.length && next.view.resultStatus !== 'empty' && Boolean(result?.view.prospects.length);
      if (!preserved) adopt(next, true);
      attempt = { ...current, status: 'finished', resultStatus: next.view.resultStatus, reasons: next.view.reasons, preserved };
    } catch (error) {
      if (version !== requestVersion) return;
      attempt = { ...current, status: 'failed', message: error.message, preserved: Boolean(result) };
    }
    notify();
  }

  async function restoreLastRun() {
    // The startup read and any explicit retry can only replace an idle result slot.
    if (result || attempt?.status === 'loading') return;
    const runId = readPointer();
    if (!runId) { notify(); return; }
    const version = ++requestVersion;
    attempt = { kind: 'restore', status: 'loading', runId };
    notify();
    try {
      const next = parseResult(await request(runPath(runId)), runId);
      if (version !== requestVersion) return;
      adopt(next, false);
      attempt = { kind: 'restore', status: 'finished', runId };
    } catch (error) {
      if (version !== requestVersion) return;
      const missing = error.status === 404;
      if (missing && readPointer() === runId) {
        try { storage().removeItem(lastDiscoveryKey); } catch {
          recoveryNotice = '本浏览器暂不能自动恢复最近结果。';
        }
      }
      attempt = { kind: 'restore', status: 'failed', runId, missing };
    }
    notify();
  }

  function cancelSavedRunNavigation() {
    savedNavigation++;
  }

  async function openSavedRun(runId, expectedLead) {
    if (!validId(runId)) return false;
    const navigation = ++savedNavigation;
    const version = ++requestVersion;
    if (attempt?.status === 'loading') {
      attempt = null;
      notify();
    }
    try {
      const next = parseResult(await request(runPath(runId)), runId);
      if (navigation !== savedNavigation || version !== requestVersion
        || (expectedLead && !next.view.prospects.some((item) => sameLead(item, expectedLead)))) return false;
      adopt(next, false);
      attempt = null;
      notify();
      return true;
    } catch {
      return false;
    }
  }

  function selectLead(identity) {
    cancelSavedRunNavigation();
    const match = result?.view.prospects.find((item) => sameLead(item, identity));
    if (!match) return false;
    selectedLead = match;
    return true;
  }

  function setChecked(identities, checked) {
    for (const identity of identities) {
      if (!identity.leadId || !result?.view.prospects.some((item) => sameLead(item, identity))) continue;
      if (checked) checkedLeadIds.add(identity.leadId);
      else checkedLeadIds.delete(identity.leadId);
    }
  }

  async function reloadRun() {
    const runId = result?.run.id;
    if (!runId || saving.has(runId)) return;
    const version = ++readVersion;
    const priorReview = review;
    review = { status: 'reading', needsRead: Boolean(priorReview?.needsRead) };
    notify();
    try {
      const next = parseResult(await request(runPath(runId)), runId);
      if (version !== readVersion) return;
      updateResult(next);
      review = { status: 'read' };
    } catch (error) {
      if (version !== readVersion) return;
      review = { status: 'readFailed', needsRead: Boolean(priorReview?.needsRead), missing: error.status === 404,
        saved: priorReview?.status === 'savedUnread' || priorReview?.saved };
    }
    notify();
  }

  function checkTarget(identity, matches) {
    if (identity.runId === result?.run.id && matches) return true;
    if (result && !saving.has(result.run.id) && !review?.needsRead) {
      review = { status: 'invalidTarget', needsRead: true };
      notify();
    }
    return false;
  }

  function reviewHs(identity, changes) {
    const { candidateIndex, globalCode, countryCode } = identity;
    const candidate = result?.view.hsCandidates.find((item) => item.candidateIndex === candidateIndex);
    const matches = candidate && (globalCode || countryCode)
      && (candidate.globalHsCode?.code ?? null) === globalCode && (candidate.countryHsCode?.code ?? null) === countryCode;
    if (!checkTarget(identity, matches) || !hsStatuses.includes(changes.status)) return;
    return saveReview(identity.runId, '/hs/' + candidateIndex, changes);
  }

  function reviewLead(identity, changes) {
    const matches = validId(identity.leadId) && result?.view.prospects.some((item) => sameLead(item, identity));
    if (!checkTarget(identity, matches) || !leadStatuses.includes(changes.status)) return;
    return saveReview(identity.runId, '/leads/' + identity.leadId, changes);
  }

  async function saveReview(runId, target, { status, reviewNote }) {
    if (saving.has(runId) || review?.needsRead) return;
    saving.add(runId);
    const version = ++readVersion;
    review = { status: 'saving' };
    notify();
    let saved = false;
    try {
      const updated = parseResult(await request(runPath(runId) + target, 'PATCH', { status, reviewNote }), runId);
      saved = true;
      if (version === readVersion) updateResult(updated);
      if (version === readVersion) notify();
      const confirmed = parseResult(await request(runPath(runId)), runId);
      if (version !== readVersion) return;
      updateResult(confirmed);
      review = { status: 'saved' };
    } catch (error) {
      if (version !== readVersion) return;
      if (saved) review = { status: 'savedUnread', needsRead: true };
      else if (error.status === 401) review = { status: 'auth', needsRead: true };
      else if (error.status === 404) review = { status: 'missing', needsRead: true };
      else if (error.status >= 400 && error.status < 500) review = { status: 'rejected', message: error.message };
      else review = { status: 'unconfirmed', needsRead: true };
    } finally {
      saving.delete(runId);
      if (result?.run.id === runId) notify();
    }
  }

  return { snapshot, startSearch, restoreLastRun, openSavedRun, cancelSavedRunNavigation,
    isDuplicate, selectLead, setChecked, reloadRun, reviewHs, reviewLead };
}

function sameLead(item, identity) {
  return identity && item.runId === identity.runId && item.companyId === identity.companyId && item.leadId === identity.leadId;
}
