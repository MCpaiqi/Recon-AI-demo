import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { JsonLeadRepository } from '../../src/lead-discovery/storage/json-lead-repository.js';

const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'lead-discovery-test-'));

try {
  const repository = new JsonLeadRepository({ directory });
  await repository.saveRun({
    id: 'run-1',
    hsCodes: [{
      globalHsCode: { code: '732410' },
      countryHsCode: { code: '73241010' },
      evidenceIds: [],
      reviewStatus: 'proposed',
      reviewedAt: null,
      reviewedBy: null
    }],
    hsResolution: {
      countryHsCandidates: [{ globalHs6: '732410', countryHsCode: '73241010', evidenceIds: [] }]
    },
    leads: [{ id: 'lead-1', reviewStatus: 'pending', reviewedAt: null, reviewedBy: null }]
  });

  assert.equal((await repository.getRun('run-1')).id, 'run-1');

  const hsReviewed = await repository.reviewHsCandidate('run-1', 0, {
    status: 'confirmed',
    reviewedBy: 'operator@example.com'
  });
  assert.equal(hsReviewed.hsCodes[0].reviewStatus, 'confirmed');
  assert.ok(hsReviewed.hsCodes[0].reviewedAt);
  assert.equal(hsReviewed.hsEvidence.length, 1);
  assert.equal(hsReviewed.hsEvidence[0].type, 'manual');
  assert.equal(hsReviewed.hsEvidence[0].source, 'manual_hs_review');
  assert.ok(hsReviewed.hsCodes[0].evidenceIds.includes(hsReviewed.hsEvidence[0].id));
  assert.ok(hsReviewed.hsResolution.countryHsCandidates[0].evidenceIds.includes(hsReviewed.hsEvidence[0].id));
  const manualLink = hsReviewed.evidenceLinks.hs.find(({ legacyId }) => legacyId === hsReviewed.hsEvidence[0].id);
  const manualRecord = hsReviewed.evidenceRecords.find(({ id }) => id === manualLink.evidenceRecordId);
  assert.equal(manualRecord.origin, 'user');
  assert.equal(manualRecord.sourceUrl, null);
  assert.equal(manualRecord.retrievedAt, hsReviewed.hsCodes[0].reviewedAt);
  assert.deepEqual(hsReviewed.hsCodes[0].evidenceRecordIds, [manualRecord.id]);
  assert.deepEqual(hsReviewed.hsResolution.countryHsCandidates[0].evidenceRecordIds, [manualRecord.id]);

  const leadReviewed = await repository.reviewLead('run-1', 'lead-1', {
    status: 'approved',
    reviewedBy: 'operator@example.com'
  });
  assert.equal(leadReviewed.leads[0].reviewStatus, 'approved');
  assert.equal(leadReviewed.leads[0].reviewedBy, 'operator@example.com');
  assert.equal(leadReviewed.leads[0].scopeAssessment, undefined);

  const foreignId = 'ev_outside_company';
  const ungrounded = { status: 'unknown', evidenceIds: [], reasonCodes: [] };
  await assert.rejects(() => repository.saveRun({ id: 'scope-invalid',
    evidenceRecords: [{ id: foreignId }],
    companies: [{ id: 'first', evidenceRecordIds: [], scopeAssessment: { targetCountry: 'VN',
      identity: ungrounded, country: { ...ungrounded, relation: null }, eligibleForVerified: false,
      product: { status: 'matched', evidenceIds: [foreignId], reasonCodes: ['PRODUCT_TEXT_MATCH'] } } },
    { id: 'second', evidenceRecordIds: [foreignId] }], leads: []
  }), /Unknown scope evidence ID/);
  await assert.rejects(() => repository.getRun('scope-invalid'), /not found/);

  await assert.rejects(() => repository.getRun('../outside'), /Invalid run id/);
} finally {
  await fs.rm(directory, { recursive: true, force: true });
}

console.log('lead discovery JSON repository: pass');
