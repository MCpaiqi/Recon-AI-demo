import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { registerFixtureReviewer, withFixtureServer } from './fixture-server.mjs';

function stripReviewFields({ reviewStatus, reviewedBy, reviewedAt, reviewNote, ...record }) {
  return record;
}

test('authenticated concurrent HS and Lead PATCH preserve business fields and all saved reviews', async (t) => {
  await withFixtureServer({ search: 'evidence', trade: 'source_observations', authoritativeHs: true,
    budget: { maxSearchCalls: 1, maxPageRequests: 1 } }, async ({ baseUrl, get, request, directory }) => {
    const { run: before } = await get('/api/lead-discovery', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ product: { name: 'stainless steel kitchen sink', description: 'kitchen use' },
        country: 'VN', targetCompanyTypes: ['distributor'] })
    });
    assert.equal(before.resultStatus, 'partial');
    assert.ok(before.leads.length >= 2);
    const [first, second] = before.leads;
    const candidateIndex = before.hsCodes.findIndex((candidate) => candidate.globalHsCode?.code);
    assert.ok(candidateIndex >= 0);
    const runPath = '/api/lead-discovery/runs/' + before.id;
    const changes = [['/hs/' + candidateIndex, 'confirmed'], ['/leads/' + first.id, 'approved'], ['/leads/' + second.id, 'rejected']];
    const patch = ([suffix, status], cookie) => request(runPath + suffix, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
      body: JSON.stringify({ status, reviewNote: 'fixture check', reviewedBy: 'forged reviewer' })
    });
    assert.equal((await patch(changes[0])).status, 401);
    assert.deepEqual((await get(runPath)).run, before);
    const cookie = await registerFixtureReviewer(baseUrl);
    const responses = await Promise.all(changes.map((change) => patch(change, cookie)));
    assert.deepEqual(responses.map(({ status }) => status), [200, 200, 200]);
    const read = (await get(runPath)).run;
    const disk = JSON.parse(await fs.readFile(path.join(directory, before.id + '.json'), 'utf8'));
    assert.deepEqual(read, disk);
    const targets = [read.hsCodes[candidateIndex], read.leads[0], read.leads[1]];
    assert.deepEqual(targets.map(({ reviewStatus }) => reviewStatus), changes.map(([, status]) => status));
    for (const target of targets) {
      assert.match(target.reviewedBy, /:reviewer@example\.test$/);
      assert.ok(target.reviewedAt);
      assert.equal(target.reviewNote, 'fixture check');
    }
    assert.deepEqual(read.leads.map(stripReviewFields), before.leads.map(stripReviewFields));
    for (const key of Object.keys(before).filter((key) =>
      !['leads', 'hsCodes', 'hsEvidence', 'hsResolution', 'evidenceRecords', 'evidenceLinks'].includes(key))) {
      assert.deepEqual(read[key], before[key], key);
    }
    assert.equal(read.hsEvidence.length, before.hsEvidence.length + 1);
    assert.deepEqual(read.hsEvidence.slice(0, -1), before.hsEvidence);
    assert.deepEqual(read.evidenceLinks.trade, before.evidenceLinks.trade);
    assert.deepEqual(read.evidenceLinks.hs.slice(0, -1), before.evidenceLinks.hs);
    assert.equal(read.evidenceRecords.length, before.evidenceRecords.length + 1);
    for (const record of before.evidenceRecords) assert.deepEqual(read.evidenceRecords.find(({ id }) => id === record.id), record);
    const { evidenceRecordId } = read.evidenceLinks.hs.at(-1);
    assert.ok(read.hsCodes[candidateIndex].evidenceRecordIds.includes(evidenceRecordId));
    const manual = read.evidenceRecords.find(({ id }) => id === evidenceRecordId);
    assert.equal(manual.origin, 'user');
    assert.equal(manual.retrievedAt, targets[0].reviewedAt);
    t.diagnostic(JSON.stringify({ fixture: 'M14_HTTP_CONCURRENT', runId: read.id, candidateIndex, companyId: first.companyId,
      leadIds: [first.id, second.id], statuses: targets.map(({ reviewStatus }) => reviewStatus),
      reviewTimes: targets.map(({ reviewedAt }) => reviewedAt), manual: { id: manual.id, origin: manual.origin },
      budgetUsage: read.budgetUsage.used, unchangedOriginalEvidence: before.evidenceRecords.length }));
  });
});
