import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { deriveBatch, parseBatchId, validateBatch } from './batch-model.js';

const transactions = new Map();
const running = new Map();
const processId = randomUUID();

export class JsonBatchRepository {
  constructor({ directory, evidenceOrigin }) {
    if (!directory || !['live', 'fixture'].includes(evidenceOrigin)) throw new Error('Batch directory and server origin are required');
    this.directory = path.resolve(directory, evidenceOrigin);
    this.evidenceOrigin = evidenceOrigin;
  }

  async withBatch(value, work) {
    const id = parseBatchId(value);
    const directoryKey = process.platform === 'win32' ? this.directory.toLowerCase() : this.directory;
    const key = path.join(directoryKey, id);
    const filename = path.join(this.directory, id + '.json');
    const task = Promise.resolve(transactions.get(key)).catch(() => {}).then(async () => {
      let stored;
      try {
        stored = JSON.parse(await fs.readFile(filename, 'utf8'));
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      let batch = null;
      if (stored !== undefined) {
        if (typeof stored?.processId !== 'string') throw new Error('Invalid stored batch owner');
        try {
          batch = validateBatch(stored.batch, id, this.evidenceOrigin);
        } catch (error) {
          throw new Error('Invalid stored batch', { cause: error });
        }
      }
      return work({
        batch,
        previousProcess: Boolean(stored && stored.processId !== processId),
        active: running.get(key),
        setActive: (handle) => {
          running.set(key, handle);
          return () => {
            if (running.get(key) === handle) running.delete(key);
          };
        },
        save: async (next) => {
          next = deriveBatch({ ...next, revision: batch ? batch.revision + 1 : 1, updatedAt: new Date().toISOString() });
          validateBatch(next, id, this.evidenceOrigin);
          await this.publish(filename, { processId, batch: next });
          batch = next;
          return next;
        }
      });
    });
    transactions.set(key, task);
    try {
      return await task;
    } finally {
      if (transactions.get(key) === task) transactions.delete(key);
    }
  }

  async publish(filename, record) {
    await fs.mkdir(this.directory, { recursive: true });
    const temporary = filename + '.' + randomUUID() + '.tmp';
    try {
      await fs.writeFile(temporary, JSON.stringify(record, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' });
      await fs.rename(temporary, filename);
    } finally {
      await fs.unlink(temporary).catch(() => {});
    }
  }
}
