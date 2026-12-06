import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHsEvidence } from '../hs/hs-evidence.js';
import { mergeEvidenceRecords } from '../../evidence/evidence-record.js';
import { adaptHsEvidence, evidenceLink, linkHsCandidate } from '../../evidence/legacy-evidence-adapters.js';

const hsReviewStatuses = new Set(['proposed', 'confirmed', 'rejected']);
const leadReviewStatuses = new Set(['pending', 'approved', 'rejected']);
const reviewWrites = new Map();

async function serializeReview(filePath, update) {
  const previous = reviewWrites.get(filePath);
  const write = previous ? previous.catch(() => {}).then(update) : Promise.resolve().then(update);
  reviewWrites.set(filePath, write);
  try {
    return await write;
  } finally {
    if (reviewWrites.get(filePath) === write) reviewWrites.delete(filePath);
  }
}

export class JsonLeadRepository {
  constructor({ directory }) {
    if (!directory) throw new Error('JSON Lead Repository directory is required');
    this.directory = path.resolve(directory);
  }

  async saveRun(run) {
    validateRunId(run?.id);
    validateRunScope(run);
    await fs.mkdir(this.directory, { recursive: true });
    const filePath = this.filePath(run.id);
    const temporaryPath = `${filePath}.${crypto.randomUUID()}.tmp`;
    await fs.writeFile(temporaryPath, `${JSON.stringify(run, null, 2)}\n`, 'utf8');
    await fs.rename(temporaryPath, filePath);
    return run;
  }

  async getRun(runId) {
    validateRunId(runId);
    try {
      return JSON.parse(await fs.readFile(this.filePath(runId), 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') throw Object.assign(new Error('Lead discovery run not found'), { statusCode: 404 });
      throw error;
    }
  }

  async reviewHsCandidate(runId, candidateIndex, review) {
    return this.#updateReview(runId, (run) => {
      this.#applyHsReview(run, candidateIndex, review);
    });
  }

  #applyHsReview(run, candidateIndex, review) {
    const index = Number(candidateIndex);
    if (!Number.isInteger(index) || !run.hsCodes?.[index]) throw Object.assign(new Error('HS candidate not found'), { statusCode: 404 });
    if (!hsReviewStatuses.has(review?.status)) throw new Error('Invalid HS review status');
    run.hsCodes[index] = {
      ...run.hsCodes[index],
      reviewStatus: review.status,
      reviewedAt: new Date().toISOString(),
      reviewedBy: cleanReviewer(review.reviewedBy),
      reviewNote: cleanText(review.reviewNote)
    };
    const manualEvidence = createHsEvidence({
      type: 'manual',
      source: 'manual_hs_review',
      retrievedAt: run.hsCodes[index].reviewedAt,
      description: cleanText(review.reviewNote) || `HS candidate manually ${review.status}.`,
      confidence: review.status === 'confirmed' ? 1 : 0
    });
    run.hsEvidence = [...(run.hsEvidence || []), manualEvidence];
    run.hsCodes[index].evidenceIds = [...new Set([...(run.hsCodes[index].evidenceIds || []), manualEvidence.id])];
    const manualRecord = adaptHsEvidence(manualEvidence, { origin: 'user' });
    const hsLinks = [...(run.evidenceLinks?.hs || []), evidenceLink(manualEvidence, manualRecord)];
    run.evidenceRecords = mergeEvidenceRecords(run.evidenceRecords, [manualRecord]);
    run.evidenceLinks = { trade: [], ...run.evidenceLinks, hs: hsLinks };
    run.hsCodes[index] = linkHsCandidate(run.hsCodes[index], hsLinks);
    const reviewedGlobalHs6 = run.hsCodes[index].globalHsCode?.code;
    const reviewedCountryHsCode = run.hsCodes[index].countryHsCode?.code;
    const resolvedCandidate = run.hsResolution?.countryHsCandidates?.find((candidate) =>
      candidate.globalHs6 === reviewedGlobalHs6 && candidate.countryHsCode === reviewedCountryHsCode
    );
    if (resolvedCandidate) {
      resolvedCandidate.evidenceIds = [...new Set([...(resolvedCandidate.evidenceIds || []), manualEvidence.id])];
      Object.assign(resolvedCandidate, linkHsCandidate(resolvedCandidate, hsLinks));
    }
  }

  async reviewLead(runId, leadId, review) {
    return this.#updateReview(runId, (run) => {
      const lead = run.leads?.find((candidate) => candidate.id === leadId);
      if (!lead) throw Object.assign(new Error('Lead not found'), { statusCode: 404 });
      if (!leadReviewStatuses.has(review?.status)) throw new Error('Invalid lead review status');
      Object.assign(lead, {
        reviewStatus: review.status,
        reviewedAt: new Date().toISOString(),
        reviewedBy: cleanReviewer(review.reviewedBy),
        reviewNote: cleanText(review.reviewNote)
      });
    });
  }

  #updateReview(runId, update) {
    validateRunId(runId);
    const filePath = this.filePath(runId);
    // Windows resolves case variants to the same run file.
    const key = process.platform === 'win32' ? filePath.toLowerCase() : filePath;
    return serializeReview(key, async () => {
      const run = await this.getRun(runId);
      update(run);
      return this.saveRun(run);
    });
  }

  filePath(runId) {
    return path.join(this.directory, `${runId}.json`);
  }
}

function validateRunScope(run) {
  const companies = run.companies || [];
  const leads = run.leads || [];
  const observations = run.tradeData?.observations || [];
  if (!companies.some(({ scopeAssessment }) => scopeAssessment) && !leads.some(({ scopeAssessment }) => scopeAssessment)
    && !observations.length) return;

  const records = new Set((run.evidenceRecords || []).map(({ id }) => id));
  const byCompanyId = new Map(companies.map((company) => [company.id, company]));
  if (byCompanyId.size !== companies.length) throw new Error('Duplicate company ID in discovery run');
  const verifyIds = (ids, ownerIds) => {
    if (!Array.isArray(ids) || ids.some((id) => !records.has(id) || !ownerIds.has(id))) {
      throw new Error('Unknown scope evidence ID');
    }
  };
  const verifyJudgment = (judgment, ownerIds) => {
    if (!judgment || !['unknown', 'supported', 'matched', 'mismatched', 'conflicting'].includes(judgment.status)) {
      throw new Error('Invalid discovery scope judgment');
    }
    verifyIds(judgment.evidenceIds, ownerIds);
    if (judgment.status !== 'unknown' && !judgment.evidenceIds.length) throw new Error('Discovery scope requires evidence');
  };
  const verifyAssessment = (assessment, ownerIds) => {
    if (!assessment) return;
    for (const dimension of ['identity', 'country', 'product']) verifyJudgment(assessment[dimension], ownerIds);
  };
  for (const company of companies) {
    const ownerIds = new Set(company.evidenceRecordIds || []);
    verifyAssessment(company.scopeAssessment, ownerIds);
    if (company.identityProfile) verifyIds(company.identityProfile.evidenceIds, ownerIds);
  }
  for (const lead of leads) {
    const company = byCompanyId.get(lead.companyId);
    if (!company) throw new Error('Discovery lead refers to an unknown company');
    verifyAssessment(lead.scopeAssessment, new Set(company.evidenceRecordIds || []));
  }
  for (const observation of observations) {
    verifyIds(observation.evidenceIds, records);
    verifyJudgment(observation.country, records);
    verifyJudgment(observation.product, records);
    for (const metric of observation.targetMetrics || []) verifyIds(metric.evidenceIds, records);
  }
}

function validateRunId(value) {
  if (!/^[A-Za-z0-9-]{1,100}$/.test(String(value || ''))) throw new Error('Invalid run id');
}

function cleanReviewer(value) {
  return cleanText(value) || 'manual-review';
}

function cleanText(value) {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').slice(0, 500) : '';
}
