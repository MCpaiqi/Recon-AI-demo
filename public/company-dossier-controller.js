import { isCompanyId, isDossierId, isDossierOrigin, isDossierVersion, isRunId, toCompanyDossierView } from './company-dossier.js';

export const companyDossierPointersKey = 'recon-ai:company-dossier-pointers:v1';
export const dossierRestoreRetryNotice = '暂未能恢复上次档案，可重新读取。';
const storageNotice = '本浏览器暂不能自动恢复已保存档案。';
const endpoint = '/api/company-research';
const maxScopes = 20;
const sameCompany = (a, b) => a && b && a.runId === b.runId && a.companyId === b.companyId;
const sameLead = (a, b) => sameCompany(a, b) && a.leadId === b.leadId;
const sameScope = (a, b) => sameCompany(a, b) && a.evidenceOrigin === b.evidenceOrigin;
const validLeadId = (value) => typeof value === 'string' && value.length > 0;
const validScope = (scope) => isRunId(scope?.runId) && isCompanyId(scope.companyId) && isDossierOrigin(scope.evidenceOrigin);
const validVersion = (value) => isDossierId(value?.dossierId) && isDossierVersion(value.version);
const validTarget = (target) => isRunId(target?.runId) && isCompanyId(target.companyId) && validLeadId(target.leadId)
  && Number.isSafeInteger(target.contextRevision) && target.contextRevision >= 0;
const companyKey = ({ runId, companyId }) => JSON.stringify([runId, companyId]);
const scopeKey = ({ runId, companyId, evidenceOrigin }) => JSON.stringify([runId, companyId, evidenceOrigin]);
const versionOf = ({ id, version }) => ({ dossierId: id, version });
const copyVersion = ({ dossierId, version }) => ({ dossierId, version });
const emptyPointers = () => ({ schemaVersion: 1, lastAdopted: null, scopes: [] });

function parsePointers(raw) {
  if (raw == null) return emptyPointers();
  const { schemaVersion, lastAdopted, scopes } = JSON.parse(raw);
  if (schemaVersion !== 1 || !Array.isArray(scopes) || scopes.length > maxScopes
    || (lastAdopted !== null && (!validScope(lastAdopted) || !validLeadId(lastAdopted.leadId)))) {
    throw new Error('Invalid dossier pointers');
  }
  const clean = scopes.map((scope) => {
    if (!validScope(scope) || !validVersion(scope.viewed) || !validVersion(scope.newestKnown)
      || scope.viewed.version > scope.newestKnown.version
      || (scope.viewed.version === scope.newestKnown.version && scope.viewed.dossierId !== scope.newestKnown.dossierId)) {
      throw new Error('Invalid dossier scope');
    }
    const { runId, companyId, evidenceOrigin, viewed, newestKnown } = scope;
    return { runId, companyId, evidenceOrigin, viewed: copyVersion(viewed), newestKnown: copyVersion(newestKnown) };
  });
  if (new Set(clean.map(scopeKey)).size !== clean.length || (lastAdopted && !clean.some((scope) => sameScope(scope, lastAdopted)))) {
    throw new Error('Inconsistent dossier pointers');
  }
  const { runId, companyId, leadId, evidenceOrigin } = lastAdopted || {};
  return { schemaVersion, scopes: clean, lastAdopted: lastAdopted ? { runId, companyId, leadId, evidenceOrigin } : null };
}

function requestError(failure, reading) {
  const status = Number.isInteger(failure?.status) ? failure.status : null;
  const code = typeof failure?.code === 'string' ? failure.code : null;
  let message;
  if (code === 'INVALID_DOSSIER_RESPONSE' || code === 'INVALID_JSON') message = '服务返回的档案无法读取或与请求不符。';
  else if (status === 429) {
    const seconds = typeof failure.retryAfter === 'string' && /^\d+$/.test(failure.retryAfter) ? failure.retryAfter : null;
    message = seconds ? `研究请求过于频繁，请在 ${seconds} 秒后重试。` : '研究请求过于频繁，请稍后重试。';
  } else if (status === 404) message = reading ? '找不到该已保存档案。' : '找不到该企业或已保存的发现结果。';
  else if (status === 409) message = '发现结果中的企业归属或证据存在冲突。';
  else if (status === 400 || status === 413) message = '档案请求参数无效。';
  else message = reading ? '暂未能读取该档案。' : '尚未确认到本次研究结果。';
  return { message, status, code };
}

export function createCompanyDossierController({ request, storage, onChange = () => {} }) {
  let target = null;
  let selectionSequence = 0;
  let operationSequence = 0;
  let userTouched = false;
  let status = null;
  let error = null;
  let recoveryNotice = null;
  let savedRaw = null;
  let pointers = emptyPointers();
  let loaded = false;
  let restoring = null;
  const latestOrigin = new Map();
  const viewed = new Map();
  const posts = new Map();
  const unsavedNewest = new Map();

  function loadPointers() {
    if (loaded) return;
    loaded = true;
    try {
      savedRaw = storage().getItem(companyDossierPointersKey);
      pointers = parsePointers(savedRaw);
    } catch {
      recoveryNotice = storageNotice;
    }
  }

  function persist(destination) {
    try {
      const raw = JSON.stringify(pointers);
      (destination ?? storage()).setItem(companyDossierPointersKey, raw);
      savedRaw = raw;
      recoveryNotice = null;
      return true;
    } catch {
      recoveryNotice = storageNotice;
      return false;
    }
  }

  function pointerFor(who, origin = latestOrigin.get(companyKey(who))) {
    return pointers.scopes.find((scope) => sameCompany(scope, who) && (!origin || scope.evidenceOrigin === origin));
  }

  function newestFor(scope) {
    if (!scope) return null;
    const unsaved = unsavedNewest.get(scopeKey(scope));
    return unsaved && unsaved.version > scope.newestKnown.version ? unsaved : scope.newestKnown;
  }

  function snapshot() {
    const pointer = target ? pointerFor(target) : null;
    const origin = target && (latestOrigin.get(companyKey(target)) || pointer?.evidenceOrigin);
    const adopted = origin && viewed.get(scopeKey({ ...target, evidenceOrigin: origin }));
    const locked = target && posts.get(companyKey(target));
    const newestKnown = newestFor(pointer);
    return {
      selectedTarget: target ? { ...target } : null,
      dossier: adopted?.dossier ?? null, view: adopted?.view ?? null,
      request: status?.status === 'loading' ? { ...status } : locked ? { ...locked } : status ? { ...status } : null,
      error: error ? { ...error } : null, recoveryNotice,
      viewedVersion: adopted ? versionOf(adopted.view) : pointer ? copyVersion(pointer.viewed) : null,
      newestKnownVersion: newestKnown ? copyVersion(newestKnown) : null,
      contextChanged: Boolean(adopted && adopted.contextRevision !== target.contextRevision)
    };
  }

  const notify = () => onChange(snapshot());

  function selectTarget(next, { userInitiated = false } = {}) {
    loadPointers();
    if (userInitiated) {
      userTouched = true;
      if (recoveryNotice === dossierRestoreRetryNotice) recoveryNotice = null;
    }
    const selected = validTarget(next) ? next : null;
    if ((selected === null && target === null) || (sameLead(target, selected) && target.contextRevision === selected.contextRevision)) {
      if (userInitiated) notify();
      return;
    }
    target = selected ? { runId: selected.runId, companyId: selected.companyId, leadId: selected.leadId,
      contextRevision: selected.contextRevision } : null;
    selectionSequence += 1;
    status = null;
    error = null;
    notify();
  }

  function close() {
    selectTarget(null, { userInitiated: true });
  }

  function parseResponse(response, who, { dossierId, evidenceOrigin, version }) {
    try {
      if (response?.ok !== true) throw new Error();
      const dossier = response.dossier;
      const view = toCompanyDossierView(dossier);
      if (!sameCompany(view, who) || (dossierId && view.id !== dossierId)
        || (evidenceOrigin && view.evidenceOrigin !== evidenceOrigin) || (version != null && view.version !== version)) throw new Error();
      return { view, dossier };
    } catch {
      throw Object.assign(new Error('Invalid dossier response'), { code: 'INVALID_DOSSIER_RESPONSE' });
    }
  }

  function adopt(who, { dossier, view }, reading) {
    const { evidenceOrigin } = view;
    const key = scopeKey(view);
    const prior = viewed.get(key);
    const revisions = prior?.revisions ?? new Map();
    const contextRevision = reading ? revisions.get(view.id) ?? prior?.contextRevision ?? who.contextRevision : who.contextRevision;
    revisions.set(view.id, contextRevision);
    viewed.set(key, { dossier, view, revisions, contextRevision });
    latestOrigin.set(companyKey(who), evidenceOrigin);

    let shared = pointers;
    let destination;
    try {
      const store = storage();
      const raw = store.getItem(companyDossierPointersKey);
      destination = store;
      // Start from the latest valid shared scopes so an old tab cannot overwrite another tab's work.
      if (raw !== savedRaw) shared = parsePointers(raw);
    } catch {
      recoveryNotice = storageNotice;
    }

    const storedNewest = shared.scopes.find((scope) => sameScope(scope, view))?.newestKnown;
    const version = versionOf(view);
    const newestKnown = [storedNewest, unsavedNewest.get(key)].reduce(
      (highest, candidate) => candidate && candidate.version > highest.version ? candidate : highest, version);
    const { runId, companyId, leadId } = who;
    const scope = { runId, companyId, evidenceOrigin, viewed: version, newestKnown };
    pointers = { schemaVersion: 1, lastAdopted: { runId, companyId, leadId, evidenceOrigin },
      scopes: [scope, ...shared.scopes.filter((previous) => !sameScope(previous, scope))].slice(0, maxScopes) };
    if (destination && persist(destination)) unsavedNewest.delete(key);
    else if (newestKnown === version && version.version > (storedNewest?.version ?? 0)) {
      unsavedNewest.set(key, version);
    }
  }

  function discardMissingPointer(scope, dossierId, rawAtStart) {
    if (!scope || !pointers.scopes.includes(scope)) return;
    const key = scopeKey(scope);
    const adopted = viewed.get(key);
    if (adopted?.view.id === dossierId) adopted.missing = true;
    if (unsavedNewest.get(key)?.dossierId === dossierId) {
      // The currently displayed dossier can still be newer than either surviving shared pointer.
      const surviving = [scope.newestKnown, scope.viewed].find((version) => version.dossierId !== dossierId);
      if (adopted && !adopted.missing && adopted.view.version > (surviving?.version ?? 0)) {
        unsavedNewest.set(key, versionOf(adopted.view));
      } else unsavedNewest.delete(key);
    }
    if (![scope.viewed.dossierId, scope.newestKnown.dossierId].includes(dossierId)) return;
    try {
      // Another operation or tab may have written a new pointer while the GET was outstanding.
      if (savedRaw !== rawAtStart || storage().getItem(companyDossierPointersKey) !== rawAtStart) return;
    } catch {
      recoveryNotice = storageNotice;
      return;
    }
    const viewedMissing = scope.viewed.dossierId === dossierId;
    const newestMissing = scope.newestKnown.dossierId === dossierId;
    if (viewedMissing && newestMissing) {
      pointers = { ...pointers, scopes: pointers.scopes.filter((item) => item !== scope),
        lastAdopted: sameScope(pointers.lastAdopted, scope) ? null : pointers.lastAdopted };
    } else {
      const replacement = viewedMissing ? { ...scope, viewed: scope.newestKnown } : { ...scope, newestKnown: scope.viewed };
      pointers = { ...pointers, scopes: pointers.scopes.map((item) => item === scope ? replacement : item) };
    }
    persist();
  }

  const requestState = (who, kind, dossierId = null) =>
    ({ kind, status: 'loading', runId: who.runId, companyId: who.companyId, dossierId });

  async function operate(kind, dossierId, explicitOrigin, expectedVersion) {
    if (!target) return;
    const who = target;
    const reading = kind === 'read';
    const key = companyKey(who);
    if ((!reading && posts.has(key)) || (reading && status?.status === 'loading'
      && status.kind === 'read' && status.dossierId === dossierId && status.expectedVersion === expectedVersion
      && (expectedVersion === undefined || status.evidenceOrigin === explicitOrigin))) return;
    const exact = expectedVersion !== undefined;
    const pointer = exact ? pointerFor(who, explicitOrigin) : pointerFor(who);
    const origin = exact && explicitOrigin ? explicitOrigin : latestOrigin.get(key) || pointer?.evidenceOrigin;
    if (!exact && explicitOrigin && origin && explicitOrigin !== origin) return;
    userTouched = true;
    if (recoveryNotice === dossierRestoreRetryNotice) recoveryNotice = null;
    const selection = selectionSequence;
    const sequence = ++operationSequence;
    const ownsSelection = () => selection === selectionSequence && sequence === operationSequence;
    const evidenceOrigin = origin || explicitOrigin;
    const rawAtStart = savedRaw;
    const expected = [pointer?.viewed, pointer?.newestKnown, newestFor(pointer)].find((item) => item?.dossierId === dossierId);
    const pending = { ...requestState(who, kind, dossierId), ...(exact && { expectedVersion, evidenceOrigin }) };
    if (!reading) posts.set(key, pending);
    status = pending;
    error = null;
    notify();
    try {
      const response = reading ? await request(endpoint + '/' + encodeURIComponent(dossierId))
        : await request(endpoint, 'POST', { runId: who.runId, companyId: who.companyId, refresh: kind === 'refresh' });
      const result = parseResponse(response, who, { dossierId, evidenceOrigin, version: expectedVersion ?? expected?.version });
      if (!ownsSelection()) return;
      adopt(who, result, reading);
      status = { ...pending, status: 'finished', dossierId: result.view.id };
    } catch (failure) {
      if (!ownsSelection()) return;
      if (reading && failure?.status === 404) discardMissingPointer(pointer, dossierId, rawAtStart);
      error = requestError(failure, reading);
      status = { ...pending, status: 'failed' };
    } finally {
      if (!reading) posts.delete(key);
      if (ownsSelection() || (!reading && sameCompany(target, who))) notify();
    }
  }

  function research({ refresh = false } = {}) {
    return operate(refresh ? 'refresh' : 'research', null);
  }

  async function readVersion({ dossierId, evidenceOrigin, expectedVersion } = {}) {
    if (!isDossierId(dossierId) || (evidenceOrigin !== undefined && !isDossierOrigin(evidenceOrigin))
      || (expectedVersion !== undefined && (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1))) return;
    await operate('read', dossierId, evidenceOrigin, expectedVersion);
  }

  async function restoreForRun({ runId, targets, contextRevision }) {
    if (userTouched || restoring) return null;
    loadPointers();
    const last = pointers.lastAdopted;
    const matched = last?.runId === runId && targets.find((item) => sameLead(item, last));
    const who = matched && { runId, companyId: matched.companyId, leadId: matched.leadId, contextRevision };
    if (!validTarget(who)) {
      notify();
      return null;
    }
    const pointer = pointers.scopes.find((scope) => sameScope(scope, last));
    const { dossierId, version } = pointer.viewed;
    const started = { selection: selectionSequence, sequence: ++operationSequence, raw: savedRaw };
    const canAdopt = () => !userTouched && started.selection === selectionSequence && started.sequence === operationSequence;
    restoring = requestState(who, 'restore', dossierId);
    recoveryNotice = null;
    notify();
    try {
      const result = parseResponse(await request(endpoint + '/' + encodeURIComponent(dossierId)), who,
        { dossierId, evidenceOrigin: last.evidenceOrigin, version });
      if (!canAdopt()) return null;
      target = who;
      selectionSequence += 1;
      adopt(who, result, true);
      status = { ...restoring, status: 'finished' };
      error = null;
      return { ...who };
    } catch (failure) {
      if (canAdopt()) {
        if (failure?.status === 404) {
          discardMissingPointer(pointer, dossierId, started.raw);
          recoveryNotice ||= '找不到上次保存的档案。';
        } else recoveryNotice = dossierRestoreRetryNotice;
      }
      return null;
    } finally {
      restoring = null;
      notify();
    }
  }

  return { selectTarget, research, readVersion, restoreForRun, close, snapshot };
}
