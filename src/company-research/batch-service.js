import { createResearchInputHash } from './dossier-model.js';
import { researchBatchCompany } from './service.js';
import { researchError, restoreResearchSource } from './source-company.js';
import { batchHash, batchPolicy, dossierReference, isClosed, newBatch, parseBatchId, parseQuoteHash,
  parseTargets, quoteBudget, unknownUsage, zeroUsage } from './batch-model.js';

const end = (item, fields) => Object.assign(item, { completedAt: new Date().toISOString(), ...fields });
const associationFor = (batch, item) => ({ batchId: batch.id, itemId: item.id, allocationId: item.allocationId });
const notFound = (kind) => researchError(404, kind.toUpperCase() + '_NOT_FOUND', kind + ' not found');
const conflict = (code, message, details) => Object.assign(researchError(409, code, message), { details });

export async function previewCompanyResearchBatch(input, { leadRepository, evidenceOrigin = 'live', budgetLimits, batchLimits }) {
  const targets = parseTargets(input);
  const { runId } = targets[0];
  const run = await leadRepository.getRun(runId);
  if (!run || run.id !== runId) throw notFound('Run');
  const selectedLeads = new Map();
  for (const lead of run.leads || []) {
    const matches = selectedLeads.get(lead.id) || [];
    matches.push(lead);
    selectedLeads.set(lead.id, matches);
  }
  const selectedCompanies = new Map();
  const excludedTargets = [];
  for (const target of targets) {
    const { companyId, leadId } = target;
    const leads = selectedLeads.get(leadId);
    if (!leads?.length) throw notFound('Lead');
    if (leads.length !== 1 || leads[0].companyId !== companyId) {
      throw conflict('BATCH_SOURCE_CONFLICT', 'Selected lead does not uniquely belong to the saved company');
    }
    if (!selectedCompanies.has(companyId)) {
      let source;
      try {
        source = restoreResearchSource(run, companyId, { evidenceOrigin });
      } catch (error) {
        if (error.statusCode === 409) throw conflict('BATCH_SOURCE_CONFLICT', 'Saved company or source evidence is inconsistent');
        throw error;
      }
      const name = source.company.companyName;
      if (name != null && typeof name !== 'string') throw conflict('BATCH_SOURCE_CONFLICT', 'Saved company has an invalid name');
      selectedCompanies.set(companyId, { companyId, leadIds: [], primaryLeadId: null,
        displayName: name || companyId, sourceHash: createResearchInputHash(source) });
    }
    const company = selectedCompanies.get(companyId);
    if (company.leadIds.includes(leadId)) continue;
    company.leadIds.push(leadId);
    if (leads[0].reviewStatus === 'rejected') excludedTargets.push({ ...target, displayName: company.displayName, reason: 'lead_rejected' });
    else company.primaryLeadId ??= leadId;
  }
  const companies = [...selectedCompanies.values()].filter(({ primaryLeadId }) => primaryLeadId)
    .map(({ sourceHash, ...company }) => company);
  const policy = batchPolicy(budgetLimits, batchLimits);
  const preview = { runId, evidenceOrigin, targets, companies, excludedTargets, policy, ...quoteBudget(companies.length, policy) };
  return { ...preview, quoteHash: batchHash([preview, [...selectedCompanies.values()].map(({ sourceHash }) => sourceHash)]) };
}

export async function createCompanyResearchBatch(input, deps) {
  const targets = parseTargets(input);
  const batchId = parseBatchId(input.batchId);
  const quoteHash = parseQuoteHash(input.quoteHash);
  const requestHash = batchHash({ targets, quoteHash });
  return deps.batchRepository.withBatch(batchId, async (tx) => {
    if (tx.batch) {
      if (tx.batch.requestHash !== requestHash) throw conflict('BATCH_ID_CONFLICT', 'Batch ID is already in use for a different request');
      return { created: false, batch: await readBatch(tx, deps) };
    }
    const preview = await previewCompanyResearchBatch({ targets }, deps);
    if (preview.quoteHash !== quoteHash) throw conflict('BATCH_PREVIEW_STALE', 'Preview has changed', { preview });
    if (!preview.canStart) throw conflict('BATCH_BUDGET_INSUFFICIENT', 'The confirmed selection cannot start', { preview });
    return { created: true, batch: await tx.save(newBatch(batchId, requestHash, preview)) };
  });
}

export async function getCompanyResearchBatch({ batchId }, deps) {
  return deps.batchRepository.withBatch(batchId, (tx) => readBatch(tx, deps));
}

async function readBatch(tx, deps) {
  const batch = tx.batch;
  if (!batch) throw notFound('Batch');
  if (tx.active?.settled) {
    if (!isClosed(batch) && !batch.counts.running && !batch.stopRequestedAt) {
      markStopped(batch, 'client_disconnected');
      const stopped = await tx.save(batch);
      tx.active.release();
      return stopped;
    }
    tx.active.release();
  } else if (tx.active) return batch;
  if (isClosed(batch) || (!tx.previousProcess && !batch.counts.running)) return batch;
  const reason = tx.previousProcess ? 'service_restarted' : 'receipt_not_saved';
  for (const item of batch.items) {
    if (item.status === 'pending') end(item, { status: 'skipped', terminationReason: reason });
    if (item.status !== 'running') continue;
    const scope = { runId: batch.runId, companyId: item.companyId, evidenceOrigin: batch.evidenceOrigin };
    // The ledger can recover only an immutable artifact published for this allocation.
    const dossier = await deps.dossierRepository.findLatest({ ...scope, batch: associationFor(batch, item) }).catch(() => null);
    if (dossier) {
      end(item, { status: 'completed', outcome: 'generated', dossier: dossierReference(dossier),
        attemptUsage: dossier.budgetUsage.attemptUsage, usageComplete: true,
        terminationReason: reason });
    } else {
      end(item, { status: 'interrupted', attemptUsage: { ...unknownUsage }, usageComplete: false, terminationReason: reason });
    }
  }
  batch.status = 'interrupted';
  return tx.save(batch);
}

export async function stopCompanyResearchBatch({ batchId }, deps) {
  return stopBatch(batchId, deps, 'batch_stopped');
}

async function stopBatch(batchId, deps, reason) {
  return deps.batchRepository.withBatch(batchId, async (tx) => {
    const batch = await readBatch(tx, deps);
    if (isClosed(batch) || batch.stopRequestedAt) return batch;
    markStopped(batch, reason);
    const saved = await tx.save(batch);
    tx.active?.controller.abort(reason);
    return saved;
  });
}

function markStopped(batch, reason) {
  batch.stopRequestedAt = new Date().toISOString();
  for (const item of batch.items) {
    if (item.status === 'pending') end(item, { status: 'skipped', terminationReason: reason });
  }
}

export async function runCompanyResearchBatchItem({ batchId, itemId, signal, allowAttempt = () => true }, deps) {
  const id = parseBatchId(itemId);
  const controller = new AbortController();
  const active = { controller, disconnected: false, settled: false, release: null };
  const claim = await deps.batchRepository.withBatch(batchId, async (tx) => {
    const batch = await readBatch(tx, deps);
    const item = batch.items.find((entry) => entry.id === id);
    if (!item) throw notFound('Item');
    if (item.status === 'running') throw conflict('BATCH_ITEM_RUNNING', 'This item is already running');
    if (item.status !== 'pending') return { batch, item };
    if (isClosed(batch) || batch.stopRequestedAt || signal?.aborted) throw conflict('BATCH_CLOSED', 'The batch has been closed');
    if (batch.counts.running || batch.items.find(({ status }) => status === 'pending') !== item) {
      throw conflict('BATCH_ITEM_OUT_OF_ORDER', 'Only the next pending item can run');
    }
    if (!allowAttempt()) throw researchError(429, 'RESEARCH_RATE_LIMITED', 'Too many company research requests');
    Object.assign(item, { status: 'running', startedAt: new Date().toISOString(),
      attemptUsage: { ...unknownUsage }, usageComplete: false });
    const saved = await tx.save(batch);
    active.release = tx.setActive(active);
    return { batch: saved, item, claimed: true };
  });
  if (!claim.claimed) return { batch: claim.batch, item: claim.item };

  const disconnect = () => {
    // Keep the handle registered through receipt publication so a queued claim sees the disconnect.
    active.disconnected = true;
    void stopBatch(batchId, deps, 'client_disconnected').catch(() => controller.abort('client_disconnected'));
  };
  signal?.addEventListener('abort', disconnect, { once: true });
  if (signal?.aborted) disconnect();

  const { item, batch } = claim;
  const attempt = { association: associationFor(batch, item), leadIds: item.leadIds, limits: item.limits };
  const started = performance.now();
  let result;
  try {
    if (signal?.aborted) controller.abort('client_disconnected');
    const dossier = await researchBatchCompany({ runId: batch.runId, companyId: item.companyId, signal: controller.signal }, deps, attempt);
    result = dossier ? { status: 'completed', outcome: attempt.outcome, dossier: dossierReference(dossier),
      terminationReason: controller.signal.reason ?? dossier.budgetUsage?.reasons?.find((reason) => attempt.outcome === 'generated' && reason === 'deadline_exceeded') ?? null }
      : { status: 'skipped', terminationReason: 'selected_leads_rejected' };
  } catch (error) {
    result = error.researchCode === 'RESEARCH_CANCELLED'
      ? { status: 'skipped', terminationReason: controller.signal.reason ?? 'cancelled' }
      : { status: 'failed', terminationReason: controller.signal.reason ?? null,
        error: { code: error.researchCode || 'DOSSIER_STORAGE_ERROR', message: 'Company research could not save a dossier' } };
  }

  try {
    return await deps.batchRepository.withBatch(batchId, async (tx) => {
      try {
        const current = tx.batch;
        if (signal?.aborted && !current.stopRequestedAt) markStopped(current, 'client_disconnected');
        const row = current.items.find((entry) => entry.id === id);
        end(row, { ...result, attemptUsage: attempt.usage ?? { ...zeroUsage }, usageComplete: true,
          wallDurationMs: Math.round(performance.now() - started) });
        return { batch: await tx.save(current), item: row };
      } finally {
        settle();
      }
    });
  } finally {
    settle();
    signal?.removeEventListener('abort', disconnect);
  }

  function settle() {
    if (active.settled) return;
    active.settled = true;
    if (!active.disconnected) active.release();
  }
}
