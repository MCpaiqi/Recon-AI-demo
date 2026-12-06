import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { JsonDossierRepository } from '../../src/company-research/json-dossier-repository.js';
import { buildDossierDraft } from '../../src/company-research/dossier-model.js';
import { restoreResearchSource } from '../../src/company-research/source-company.js';
import { alpha, alphaId, origin, runFor } from './fixture.mjs';

test('atomic version publications share the scope across repository instances and preserve existing files', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'recon-dossier-'));
  try {
    const location = path.join(directory, 'dossiers');
    const scope = { runId: 'run-alpha', companyId: alphaId, evidenceOrigin: origin };
    const first = new JsonDossierRepository({ directory: location });
    const second = new JsonDossierRepository({ directory: location });
    const source = restoreResearchSource(runFor(alpha()), alphaId, { evidenceOrigin: origin });
    const acquisition = { company: source.company, queryPlan: [], queryExecutions: [], reasons: [], acquisitionIncomplete: false,
      successfulLookups: 0, budgetUsage: { allocationId: 'test', used: { page: 0, search: 0 } } };
    const save = (repo) => repo.withScope(scope, async () => {
      const previousDossier = await repo.findLatest(scope);
      return repo.saveVersion(buildDossierDraft({ source, acquisition, previousDossier }));
    });
    await fs.writeFile(location, 'occupied');
    await assert.rejects(save(first));
    await fs.unlink(location);
    const [one, two] = await Promise.all([save(first), save(second)]);
    assert.equal(one.version, 1);
    assert.equal(two.version, 2);
    assert.equal(two.previousDossierId, one.id);
    assert.deepEqual(await second.getDossier(one.id), one);
    await fs.writeFile(path.join(location, 'ignored.json.tmp'), 'incomplete JSON');
    assert.deepEqual(await first.findLatest({ ...scope, inputHash: one.inputHash }), two);
    await assert.rejects(first.withScope(scope, () => first.saveVersion(one)));
    assert.deepEqual(await second.getDossier(one.id), one);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
