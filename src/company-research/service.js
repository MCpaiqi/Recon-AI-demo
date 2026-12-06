import { collectCompanyResearch } from './acquisition.js';
import { buildDossierDraft, createResearchInputHash } from './dossier-model.js';
import { researchError, restoreResearchSource } from './source-company.js';

export function parseCompanyResearchInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw researchError(400, 'INVALID_RESEARCH_REQUEST', 'Expected a company research request object');
  }
  const { runId, companyId, refresh = false } = input;
  if (typeof runId !== 'string' || !/^[A-Za-z0-9-]{1,100}$/.test(runId)
    || typeof companyId !== 'string' || !/^[A-Za-z0-9_-]{1,160}$/.test(companyId) || typeof refresh !== 'boolean') {
    throw researchError(400, 'INVALID_RESEARCH_REQUEST', 'Expected valid runId and companyId and an optional boolean refresh');
  }
  return { runId, companyId, refresh };
}

export async function researchCompany(input, dependencies) {
  return research(input, dependencies);
}

export async function researchBatchCompany(input, dependencies, attempt) {
  return research({ ...input, refresh: false }, dependencies, attempt);
}

async function research(input, dependencies, attempt) {
  const { runId, companyId, refresh } = parseCompanyResearchInput(input);
  const { signal } = input;
  const { leadRepository, dossierRepository, evidenceOrigin = 'live' } = dependencies;
  const scope = { runId, companyId, evidenceOrigin };
  return dossierRepository.withScope(scope, async () => {
    checkCancelled(signal);
    let run;
    try {
      run = await leadRepository.getRun(runId);
    } catch (error) {
      if (error.statusCode === 404) throw runNotFound();
      throw error;
    }
    if (!run || run.id !== runId) throw runNotFound();
    if (attempt) {
      const selected = attempt.leadIds.map((id) => {
        const matches = (run.leads || []).filter((lead) => lead.id === id);
        if (matches.length !== 1 || matches[0].companyId !== companyId) {
          throw researchError(409, 'BATCH_SOURCE_CONFLICT', 'Selected leads no longer match the saved company');
        }
        return matches[0];
      });
      if (selected.every(({ reviewStatus }) => reviewStatus === 'rejected')) return null;
    }
    const source = restoreResearchSource(run, companyId, { evidenceOrigin });
    const inputHash = createResearchInputHash(source);
    if (!refresh) {
      const cached = await dossierRepository.findLatest({ ...scope, inputHash });
      checkCancelled(signal);
      if (cached) {
        if (attempt) attempt.outcome = 'reused';
        return cached;
      }
    }
    const previousDossier = await dossierRepository.findLatest(scope);
    checkCancelled(signal);
    const acquisition = await collectCompanyResearch({ source, previousDossier, refresh, signal, attempt }, dependencies);
    const dossier = await dossierRepository.saveVersion(buildDossierDraft({ source, acquisition, previousDossier }));
    if (attempt) attempt.outcome = 'generated';
    return dossier;
  });
}

function runNotFound() {
  return researchError(404, 'RUN_NOT_FOUND', 'Lead discovery run not found');
}

function checkCancelled(signal) {
  if (signal?.aborted) throw researchError(499, 'RESEARCH_CANCELLED', 'The request ended before research started');
}
