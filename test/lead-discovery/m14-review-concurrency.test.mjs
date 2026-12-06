import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { JsonLeadRepository } from '../../src/lead-discovery/storage/json-lead-repository.js';

function gate() {
  let open;
  const promise = new Promise((resolve) => { open = resolve; });
  return { promise, open };
}

async function withRepository(check) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'recon-review-'));
  try {
    const repo = new JsonLeadRepository({ directory });
    const fixture = (id) => ({
      id, hsCodes: [{ globalHsCode: { code: '732410' }, reviewStatus: 'proposed' }],
      leads: ['one', 'two'].map((id) => ({ id, reviewStatus: 'pending' }))
    });
    await Promise.all(['same', 'other'].map((id) => repo.saveRun(fixture(id))));
    await check(repo, new JsonLeadRepository({ directory }), directory);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

for (const firstIsHs of [true, false]) {
  test(`concurrent ${firstIsHs ? 'HS and Lead' : 'two Leads'} retain both reviews on disk`, async () => {
    await withRepository(async (repo, secondRepo, directory) => {
      const captured = gate();
      const release = gate();
      const get = repo.getRun.bind(repo);
      repo.getRun = async (id) => {
        const staleSnapshot = await get(id);
        captured.open();
        await release.promise;
        return staleSnapshot;
      };
      const first = firstIsHs
        ? repo.reviewHsCandidate('same', 0, { status: 'confirmed' })
        : repo.reviewLead('same', 'one', { status: 'approved' });
      await captured.promise;
      let secondReadStarted = false;
      const secondGet = secondRepo.getRun.bind(secondRepo);
      secondRepo.getRun = (id) => {
        if (id === 'same') secondReadStarted = true;
        return secondGet(id);
      };
      const second = secondRepo.reviewLead('same', 'two', { status: 'rejected' });
      try {
        // Unrelated work completes with the first read held. In the baseline,
        // the second write can also complete before the first writes its snapshot.
        await secondRepo.reviewLead('other', 'one', { status: 'approved' });
        if (secondReadStarted) await second;
      } finally {
        release.open();
        await Promise.all([first, second]);
      }
      const stored = JSON.parse(await fs.readFile(path.join(directory, 'same.json'), 'utf8'));
      assert.deepEqual(await secondRepo.getRun('same'), stored);
      assert.equal(stored.leads[1].reviewStatus, 'rejected');
      if (firstIsHs) {
        assert.equal(stored.hsCodes[0].reviewStatus, 'confirmed');
        assert.equal(stored.evidenceRecords[0].origin, 'user');
        assert.equal(stored.evidenceRecords.length, 1);
      } else {
        assert.equal(stored.leads[0].reviewStatus, 'approved');
      }
    });
  });
}

test('a failed write rejects while the queued review still saves', async () => {
  await withRepository(async (repo, secondRepo) => {
    const entered = gate();
    const release = gate();
    repo.saveRun = async () => {
      entered.open();
      await release.promise;
      throw new Error('fixture write failed');
    };
    const failure = assert.rejects(repo.reviewHsCandidate('same', 0, { status: 'confirmed' }), /fixture write failed/);
    await entered.promise;
    const second = secondRepo.reviewLead('same', 'one', { status: 'approved' });
    release.open();
    await Promise.all([failure, second]);
    const run = await repo.getRun('same');
    assert.equal(run.hsCodes[0].reviewStatus, 'proposed');
    assert.equal(run.leads[0].reviewStatus, 'approved');
  });
});
