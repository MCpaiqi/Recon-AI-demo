import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { effectiveCompanyResearchLimits } from './acquisition.js';
import { researchError } from './source-company.js';

export const batchUuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const runIdPattern = /^[A-Za-z0-9-]{1,100}$/;
const entityId = /^[A-Za-z0-9_-]{1,160}$/;
const hashPattern = /^[0-9a-f]{64}$/;
const statuses = ['pending', 'running', 'completed', 'failed', 'skipped', 'interrupted'];
const resultStatuses = ['complete', 'partial', 'empty', 'unavailable'];
const resources = { search: 'maxSearchCalls', page: 'maxPageRequests', activeDurationMs: 'activeTimeoutMs' };
const defaults = { maxSearchCalls: 15, maxPageRequests: 30, activeTimeoutMs: 300000 };
const nonnegative = (value) => Number.isSafeInteger(value) && value >= 0;
const matches = (value, pattern) => typeof value === 'string' && pattern.test(value);
const bounded = (value, max) => nonnegative(value) ? Math.min(value, max) : max;
export const zeroUsage = Object.freeze({ search: 0, page: 0, activeDurationMs: 0 });
export const unknownUsage = Object.freeze({ search: null, page: null, activeDurationMs: null });

export function batchHash(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function parseBatchRequest(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || (input.refresh !== undefined && input.refresh !== false)) {
    throw researchError(400, 'INVALID_BATCH_REQUEST', 'Expected a batch request without refresh');
  }
  return input;
}

export function parseTargets(input) {
  const { targets } = parseBatchRequest(input);
  if (!Array.isArray(targets) || !targets.length) throw researchError(400, 'INVALID_BATCH_REQUEST', 'Select at least one lead');
  const runId = targets[0]?.runId;
  return targets.map((target) => {
    if (!matches(target?.runId, runIdPattern) || !matches(target.companyId, entityId) || !matches(target.leadId, entityId)
      || target.runId !== runId) {
      throw researchError(400, 'INVALID_BATCH_REQUEST', 'All targets must have valid IDs from one saved run');
    }
    return { runId, companyId: target.companyId, leadId: target.leadId };
  });
}

export function parseBatchId(value) {
  if (!matches(value, batchUuid)) throw researchError(400, 'INVALID_BATCH_REQUEST', 'Invalid batch or item ID');
  return value.toLowerCase();
}

export function parseQuoteHash(value) {
  if (!matches(value, hashPattern)) throw researchError(400, 'INVALID_BATCH_REQUEST', 'Invalid preview hash');
  return value;
}

export function batchPolicy(budgetLimits = {}, batchLimits = {}) {
  return {
    maxCompanies: bounded(batchLimits.maxCompanies, 5),
    perCompanyLimits: effectiveCompanyResearchLimits(budgetLimits),
    stageLimits: Object.fromEntries(Object.entries(defaults).map(([key, max]) => [key, bounded(batchLimits[key], max)]))
  };
}

export function quoteBudget(companies, policy) {
  const { maxCompanies, perCompanyLimits, stageLimits } = policy;
  const required = { companies };
  const shortfall = { companies: Math.max(0, companies - maxCompanies) };
  let capacity = maxCompanies;
  for (const [resource, limit] of Object.entries(resources)) {
    const allocation = perCompanyLimits[limit];
    required[resource] = companies * allocation;
    shortfall[resource] = Math.max(0, required[resource] - stageLimits[limit]);
    if (allocation > 0) capacity = Math.min(capacity, Math.floor(stageLimits[limit] / allocation));
  }
  return { required, shortfall, capacity: { maxCompanies: capacity, executableCount: Math.min(companies, capacity) },
    canStart: companies > 0 && companies <= capacity };
}

export function newBatch(id, requestHash, preview) {
  const { runId, evidenceOrigin, targets, excludedTargets, policy, quoteHash, required, companies } = preview;
  const now = new Date().toISOString();
  const reserved = Object.fromEntries(Object.keys(resources).map((resource) => [resource, required[resource]]));
  return deriveBatch({
    schemaVersion: 1, id, revision: 1, runId, evidenceOrigin, requestHash, quoteHash, targets, excludedTargets, policy,
    status: 'open', createdAt: now, updatedAt: now, stopRequestedAt: null,
    budget: { reserved }, items: companies.map((company) => ({
      ...company, id: randomUUID(), allocationId: randomUUID(), limits: policy.perCompanyLimits,
      status: 'pending', startedAt: null, completedAt: null, outcome: null,
      attemptUsage: { ...zeroUsage }, usageComplete: true, terminationReason: null, dossier: null, error: null, wallDurationMs: null
    }))
  });
}

export function deriveBatch(batch) {
  const counts = { total: batch.items.length, ...Object.fromEntries(statuses.map((status) => [status, 0])) };
  const used = { ...zeroUsage };
  let usageComplete = true;
  for (const item of batch.items) {
    counts[item.status]++;
    usageComplete &&= item.usageComplete;
    for (const resource of Object.keys(resources)) {
      const value = item.attemptUsage[resource];
      used[resource] = value === null || used[resource] === null ? null : used[resource] + value;
    }
  }
  batch.counts = counts;
  batch.budget = { reserved: batch.budget.reserved, used, usageComplete };
  if (batch.status !== 'interrupted') {
    if (batch.stopRequestedAt) batch.status = counts.running ? 'stopping' : 'stopped';
    else if (counts.running) batch.status = 'running';
    else batch.status = counts.pending ? 'open' : 'completed';
  }
  return batch;
}

export const isClosed = ({ status }) => ['completed', 'stopped', 'interrupted'].includes(status);
export const dossierReference = ({ id, version, evidenceOrigin, resultStatus }) => ({ dossierId: id, version, evidenceOrigin, resultStatus });

export function validateBatch(batch, id, origin) {
  const check = (valid) => { if (!valid) throw new Error('Invalid stored batch'); };
  const date = (value) => typeof value === 'string' && Number.isFinite(Date.parse(value));
  check(batch?.schemaVersion === 1 && batch.id === id && batch.evidenceOrigin === origin && ['live', 'fixture'].includes(origin)
    && matches(batch.runId, runIdPattern) && matches(batch.requestHash, hashPattern) && matches(batch.quoteHash, hashPattern)
    && nonnegative(batch.revision) && batch.revision > 0 && date(batch.createdAt) && date(batch.updatedAt)
    && (batch.stopRequestedAt === null || date(batch.stopRequestedAt))
    && Array.isArray(batch.items) && Array.isArray(batch.excludedTargets));
  const targets = parseTargets(batch);
  check(targets[0].runId === batch.runId && batchHash({ targets, quoteHash: batch.quoteHash }) === batch.requestHash);
  const selected = new Map();
  const byCompany = new Map();
  for (const { leadId, companyId } of targets) {
    if (selected.has(leadId)) check(selected.get(leadId) === companyId);
    else {
      selected.set(leadId, companyId);
      if (!byCompany.has(companyId)) byCompany.set(companyId, []);
      byCompany.get(companyId).push(leadId);
    }
  }
  const excluded = new Set();
  for (const target of batch.excludedTargets) {
    check(target.runId === batch.runId && selected.get(target.leadId) === target.companyId
      && target.reason === 'lead_rejected' && !excluded.has(target.leadId));
    excluded.add(target.leadId);
  }
  const admitted = [...byCompany].filter(([, leadIds]) => leadIds.some((leadId) => !excluded.has(leadId)));
  check(admitted.length === batch.items.length && admitted.every(([companyId, leadIds], index) => {
    const item = batch.items[index];
    return companyId === item?.companyId && isDeepStrictEqual(leadIds, item.leadIds)
      && item.primaryLeadId === leadIds.find((leadId) => !excluded.has(leadId));
  }));
  const { policy } = batch;
  check(isDeepStrictEqual(policy, batchPolicy(policy.perCompanyLimits, { ...policy.stageLimits, maxCompanies: policy.maxCompanies })));
  const { required, canStart } = quoteBudget(batch.items.length, policy);
  const reserved = Object.fromEntries(Object.keys(resources).map((resource) => [resource, required[resource]]));
  check(canStart && isDeepStrictEqual(batch.budget?.reserved, reserved));
  const itemIds = new Set();
  const allocations = new Set();
  const companyIds = new Set();
  for (const item of batch.items) {
    check(matches(item.id, batchUuid) && !itemIds.has(item.id) && matches(item.allocationId, batchUuid) && !allocations.has(item.allocationId)
      && matches(item.companyId, entityId) && !companyIds.has(item.companyId) && typeof item.displayName === 'string'
      && Array.isArray(item.leadIds) && new Set(item.leadIds).size === item.leadIds.length && item.leadIds.includes(item.primaryLeadId)
      && item.leadIds.every((leadId) => selected.get(leadId) === item.companyId) && statuses.includes(item.status)
      && isDeepStrictEqual(item.limits, policy.perCompanyLimits)
      && (item.startedAt === null || date(item.startedAt)) && (item.completedAt === null || date(item.completedAt))
      && (item.wallDurationMs === null || nonnegative(item.wallDurationMs)));
    const inProgress = ['pending', 'running'].includes(item.status);
    check(inProgress === (item.completedAt === null));
    check(item.status !== 'pending' || item.startedAt === null);
    check(!['running', 'completed', 'failed', 'interrupted'].includes(item.status) || item.startedAt !== null);
    for (const [resource, limit] of Object.entries(resources)) {
      const value = item.attemptUsage?.[resource];
      check(value === null || (nonnegative(value) && value <= item.limits[limit]));
    }
    check(item.usageComplete === Object.keys(resources).every((resource) => item.attemptUsage[resource] !== null));
    check(item.status !== 'running' || !item.usageComplete);
    check((item.status === 'completed') === Boolean(item.dossier));
    if (item.dossier) {
      const { dossierId, version, evidenceOrigin, resultStatus } = item.dossier;
      check(matches(dossierId, batchUuid) && nonnegative(version) && version > 0 && evidenceOrigin === origin
        && resultStatuses.includes(resultStatus) && ['reused', 'generated'].includes(item.outcome));
    } else check(item.outcome === null && item.dossier === null);
    if (item.error !== null) check(typeof item.error?.code === 'string' && typeof item.error.message === 'string');
    check(item.terminationReason === null || typeof item.terminationReason === 'string');
    itemIds.add(item.id);
    allocations.add(item.allocationId);
    companyIds.add(item.companyId);
  }
  const derived = deriveBatch(structuredClone(batch));
  check(derived.status === batch.status && derived.counts.running <= 1
    && (!(batch.stopRequestedAt || batch.status === 'interrupted') || derived.counts.pending === 0)
    && (batch.status !== 'interrupted' || derived.counts.running === 0)
    && isDeepStrictEqual(derived.budget, batch.budget) && isDeepStrictEqual(derived.counts, batch.counts));
  return batch;
}
