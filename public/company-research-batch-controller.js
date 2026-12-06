import { batchEndpoint, batchIdentity, sameBatchValue, terminalBatch, terminalItem,
  validBatch, validBatchId, validBatchPreview } from './company-research-batch.js';

export const batchLocatorKey = 'recon-ai:company-research-batch:v1';

export function createCompanyResearchBatchController({ request, storage, onChange = () => {}, newId = () => crypto.randomUUID() }) {
  let selection = { contextRevision: null, targets: [] };
  let selectionVersion = 0;
  let preview = null;
  let previewRequest = null;
  let batch = null;
  let batchId = null;
  let confirmedQuote = null;
  let generation = 0;
  let driveVersion = 0;
  let driving = false;
  let waitingItemId = null;
  let busy = null;
  let limitedItemId = null;
  let stopUnconfirmed = false;
  let notice = null;
  let storageNotice = null;

  const canContinue = () => Boolean(limitedItemId && batch?.status === 'open' && !stopUnconfirmed
    && batch.items.find(({ status }) => status === 'pending')?.id === limitedItemId);
  const snapshot = () => ({ batch, batchId, preview, driving, busy: busy ?? (previewRequest && 'preview'),
    notice, storageNotice, waitingItemId, canContinue: canContinue() });
  const notify = () => onChange(snapshot());
  const path = (id) => batchEndpoint + '/' + id;

  function updateSelection({ checkedLeads, contextRevision }) {
    const targets = checkedLeads.map(({ runId, companyId, leadId }) => ({ runId, companyId, leadId }));
    const next = { targets, contextRevision };
    if (sameBatchValue(selection, next)) return;
    selection = next;
    selectionVersion++;
    if (preview || previewRequest) {
      preview = null;
      previewRequest = null;
      notice = '选择或发现结果已变更，请重新预检。';
      notify();
    }
  }

  async function requestPreview() {
    if (!selection.targets.length || busy || previewRequest || driving || batch?.status === 'stopping') return;
    const marked = { version: selectionVersion, targets: selection.targets };
    previewRequest = marked;
    preview = null;
    notice = '正在核对选择和额度…';
    notify();
    try {
      const response = await request(batchEndpoint + '/preview', 'POST', { targets: marked.targets });
      if (previewRequest !== marked) return;
      if (response?.ok !== true || !validBatchPreview(response.preview, marked.targets)) throw new Error('Invalid batch preview');
      preview = response.preview;
      notice = null;
    } catch {
      if (previewRequest !== marked) return;
      notice = '暂时无法读取批次预检，请重新预检。';
    } finally {
      if (previewRequest === marked) {
        previewRequest = null;
        notify();
      }
    }
  }

  function persist(id) {
    try {
      if (id) storage().setItem(batchLocatorKey, JSON.stringify({ schemaVersion: 1, batchId: id }));
      else storage().removeItem(batchLocatorKey);
      storageNotice = null;
    } catch {
      storageNotice = '本页仍可操作，刷新后可能无法找回此批次。';
    }
  }

  function accept(response, expectedId) {
    const next = response?.batch;
    if (response?.ok !== true || !validBatch(next, expectedId)) throw new Error('Invalid batch response');
    if (confirmedQuote && (next.runId !== confirmedQuote.runId || next.evidenceOrigin !== confirmedQuote.evidenceOrigin
      || next.quoteHash !== confirmedQuote.quoteHash || !sameBatchValue(next.targets, confirmedQuote.targets)
      || !sameBatchValue(next.excludedTargets, confirmedQuote.excludedTargets) || !sameBatchValue(next.policy, confirmedQuote.policy)
      || !next.items.every((item, index) => {
        const { companyId, leadIds, primaryLeadId, displayName } = item;
        return sameBatchValue({ companyId, leadIds, primaryLeadId, displayName }, confirmedQuote.companies[index]);
      }) || next.items.length !== confirmedQuote.companies.length)) throw new Error('Batch does not match the confirmed preview');
    if (batch) {
      if (!sameBatchValue(batchIdentity(next), batchIdentity(batch))) throw new Error('Batch allocation changed');
      if (next.revision < batch.revision) return 'older';
      if (next.revision === batch.revision) {
        if (!sameBatchValue(next, batch)) throw new Error('Conflicting batch revision');
        return 'same';
      }
      if (terminalBatch(batch) || (batch.stopRequestedAt && batch.stopRequestedAt !== next.stopRequestedAt)
        || batch.items.some((row, index) => terminalItem(row) && !sameBatchValue(row, next.items[index])
          || row.status === 'running' && next.items[index].status === 'pending')) throw new Error('Batch status regressed');
    }
    batch = next;
    if (!canContinue()) limitedItemId = null;
    return 'new';
  }

  async function start() {
    if (!preview?.canStart || busy || previewRequest || driving || batch?.status === 'stopping') return;
    const previous = { batch, batchId, confirmedQuote, limitedItemId, stopUnconfirmed };
    const quote = preview;
    const version = selectionVersion;
    const id = newId();
    const owner = ++generation;
    busy = 'create';
    batch = null;
    batchId = id;
    confirmedQuote = quote;
    limitedItemId = null;
    stopUnconfirmed = false;
    preview = null;
    notice = '正在保存批次清单…';
    persist(id);
    notify();
    let ready = false;
    try {
      const response = await request(batchEndpoint, 'POST', { batchId: id, targets: quote.targets, quoteHash: quote.quoteHash });
      if (owner !== generation) return;
      accept(response, id);
      ready = true;
      notice = null;
    } catch (error) {
      if (owner !== generation) return;
      if (['BATCH_PREVIEW_STALE', 'BATCH_BUDGET_INSUFFICIENT'].includes(error?.code)) {
        ({ batch, batchId, confirmedQuote, limitedItemId, stopUnconfirmed } = previous);
        persist(batchId);
        if (version === selectionVersion && validBatchPreview(error.details?.preview, quote.targets)) preview = error.details.preview;
        notice = '服务端清单或额度已更新，请核对当前预检。';
      } else {
        notice = '创建结果尚未确认。请按原批次 ID 回读。';
        await readKnown(id, owner).catch(() => {});
      }
    } finally {
      if (owner === generation) {
        busy = null;
        if (ready) await drive();
        else notify();
      }
    }
  }

  async function drive() {
    if (driving || !batch || batch.status !== 'open') { notify(); return; }
    const owner = generation;
    const loop = ++driveVersion;
    const id = batchId;
    driving = true;
    limitedItemId = null;
    notice = null;
    const ownsDrive = () => owner === generation && loop === driveVersion;
    notify();
    try {
      while (ownsDrive() && batch.status === 'open') {
        const item = batch.items.find(({ status }) => status === 'pending');
        waitingItemId = item.id;
        notify();
        try {
          const response = await request(path(id) + '/items/' + item.id + '/run', 'POST', {});
          if (!ownsDrive()) return;
          const returned = response?.batch?.items?.find((row) => row.id === item.id);
          if (!terminalItem(returned) || !sameBatchValue(returned, response.item)) throw new Error('Missing finished row');
          accept(response, id);
          if (!sameBatchValue(batch.items.find((row) => row.id === item.id), returned)) throw new Error('Batch row changed');
        } catch (error) {
          if (!ownsDrive()) return;
          if (error.status === 429 && error.code === 'RESEARCH_RATE_LIMITED' && batch.items.find((row) => row.id === item.id)?.status === 'pending') {
            limitedItemId = item.id;
            notice = '研究限流，已暂停。Retry-After ' + String(error.retryAfter || '未知') + '，请稍后手动继续。';
          } else {
            notice = '当前项结果尚未确认，已暂停。可回读或停止本批。';
            await readKnown(id, owner).catch(() => {});
          }
          break;
        }
      }
    } finally {
      if (ownsDrive()) {
        driving = false;
        waitingItemId = null;
        notify();
      }
    }
  }

  async function continuePending() {
    if (busy || driving || !canContinue()) return;
    return drive();
  }

  async function readKnown(id, owner) {
    const response = await request(path(id), 'GET');
    if (owner !== generation) return;
    accept(response, id);
  }

  async function read() {
    if (!batchId || busy) return;
    const owner = generation;
    busy = 'read';
    notify();
    try {
      await readKnown(batchId, owner);
      if (owner !== generation || busy !== 'read') return;
      if (batch?.stopRequestedAt || terminalBatch(batch)) stopUnconfirmed = false;
      if (!driving && !canContinue()) notice = stopUnconfirmed ? '停止状态待确认。'
        : terminalBatch(batch) ? null : '已回读批次，未继续采集。';
    } catch {
      if (owner === generation && busy === 'read') notice = stopUnconfirmed ? '停止状态待确认，暂时无法回读批次。' : '暂时无法回读批次，保留最近确认的结果。';
    } finally {
      if (owner === generation && busy === 'read') { busy = null; notify(); }
    }
  }

  async function stop() {
    if (!batchId || busy === 'stop' || busy === 'create' || terminalBatch(batch)) return;
    driveVersion++;
    driving = false;
    waitingItemId = null;
    limitedItemId = null;
    stopUnconfirmed = true;
    const owner = generation;
    const id = batchId;
    busy = 'stop';
    notice = '正在确认停止请求…';
    notify();
    try {
      const response = await request(path(id) + '/stop', 'POST', {});
      if (owner !== generation) return;
      accept(response, id);
    } catch {
      await readKnown(id, owner).catch(() => {});
    } finally {
      if (owner === generation) {
        stopUnconfirmed = !batch?.stopRequestedAt && !terminalBatch(batch);
        notice = stopUnconfirmed ? '停止状态待确认，请回读批次。' : null;
        busy = null;
        notify();
      }
    }
  }

  async function restore() {
    if (batchId || busy) return;
    try {
      const raw = storage().getItem(batchLocatorKey);
      if (raw === null) return;
      const locator = JSON.parse(raw);
      if (locator?.schemaVersion !== 1 || !validBatchId(locator.batchId)) throw new Error('Invalid batch locator');
      batchId = locator.batchId;
      generation++;
    } catch {
      storageNotice = '无法从本次浏览器会话恢复批次。';
      notify();
      return;
    }
    await read();
  }

  function blocksResearch(target) {
    return Boolean((driving || batch?.status === 'stopping' || stopUnconfirmed) && batch?.runId === target?.runId
      && batch?.items.some(({ companyId }) => companyId === target.companyId));
  }

  return { snapshot, updateSelection, preview: requestPreview, start, continuePending, read, stop, restore, blocksResearch };
}
