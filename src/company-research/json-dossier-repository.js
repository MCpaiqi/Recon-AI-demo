import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { validateDossier } from './dossier-model.js';
import { researchError } from './source-company.js';

const writes = new Map();
const activeScope = new AsyncLocalStorage();
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export class JsonDossierRepository {
  constructor({ directory }) {
    if (!directory) throw new Error('JSON dossier directory is required');
    this.directory = path.resolve(directory);
  }

  #scopeKey({ runId, companyId, evidenceOrigin }) {
    const directory = process.platform === 'win32' ? this.directory.toLowerCase() : this.directory;
    return JSON.stringify([directory, runId, companyId, evidenceOrigin]);
  }

  async withScope(scope, work) {
    const key = this.#scopeKey(scope);
    const previous = writes.get(key);
    const task = Promise.resolve(previous).catch(() => {}).then(() => activeScope.run({ key, open: true }, async () => {
      try {
        return await work();
      } finally {
        activeScope.getStore().open = false;
      }
    }));
    writes.set(key, task);
    try {
      return await task;
    } finally {
      if (writes.get(key) === task) writes.delete(key);
    }
  }

  async findLatest({ runId, companyId, evidenceOrigin, inputHash, batch }) {
    let files;
    try {
      files = await fs.readdir(this.directory, { withFileTypes: true });
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
    let latest = null;
    for (const file of files) {
      if (!file.isFile() || !file.name.endsWith('.json')) continue;
      const id = file.name.slice(0, -5);
      if (!uuid.test(id)) continue;
      const dossier = await this.getDossier(id);
      if (dossier.runId !== runId || dossier.companyId !== companyId || dossier.evidenceOrigin !== evidenceOrigin
        || (inputHash !== undefined && dossier.inputHash !== inputHash)) continue;
      if (batch) {
        const association = dossier.budgetUsage?.batch;
        if (!association || Object.keys(batch).some((key) => association[key] !== batch[key])) continue;
        if (latest) throw new Error('Multiple dossiers for one batch allocation');
      }
      if (!latest || dossier.version > latest.version) latest = dossier;
    }
    return latest;
  }

  async saveVersion(draft) {
    const scope = activeScope.getStore();
    if (!scope?.open || scope.key !== this.#scopeKey(draft)) throw new Error('Version publishing requires the dossier scope lock');
    if (Object.hasOwn(draft, 'id') || Object.hasOwn(draft, 'version')) throw new Error('Existing dossier versions cannot be overwritten');
    const { runId, companyId, evidenceOrigin } = draft;
    const previous = await this.findLatest({ runId, companyId, evidenceOrigin });
    if ((previous?.id ?? null) !== draft.previousDossierId) throw new Error('Dossier predecessor changed');
    const dossier = { ...draft, id: randomUUID(), version: (previous?.version || 0) + 1 };
    validateDossier(dossier);
    await fs.mkdir(this.directory, { recursive: true });
    const destination = path.join(this.directory, dossier.id + '.json');
    const temporary = destination + '.' + randomUUID() + '.tmp';
    try {
      await fs.writeFile(temporary, JSON.stringify(dossier, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' });
      // Publish the complete file atomically; link fails if the immutable ID already exists.
      await fs.link(temporary, destination);
    } finally {
      await fs.unlink(temporary).catch(() => {});
    }
    return dossier;
  }

  async getDossier(id) {
    if (typeof id !== 'string' || !uuid.test(id)) throw researchError(400, 'INVALID_DOSSIER_ID', 'Invalid dossier ID');
    let dossier;
    try {
      dossier = JSON.parse(await fs.readFile(path.join(this.directory, id + '.json'), 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') throw researchError(404, 'DOSSIER_NOT_FOUND', 'Company dossier not found');
      throw error;
    }
    if (dossier.id !== id || !Number.isSafeInteger(dossier.version) || dossier.version < 1) throw new Error('Invalid saved dossier version');
    validateDossier(dossier);
    return dossier;
  }
}
