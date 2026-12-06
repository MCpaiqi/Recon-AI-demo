import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { hashPattern, marketError, reportIdPattern, validateMarketReport } from './report-model.js';

const locks = new Map();
const activeScope = new AsyncLocalStorage();

export class JsonMarketReportRepository {
  constructor({ directory = 'data/market-research/reports', evidenceOrigin }) {
    if (!['live', 'fixture'].includes(evidenceOrigin)) throw new Error('Invalid market report origin');
    this.directory = path.resolve(directory, evidenceOrigin);
    this.evidenceOrigin = evidenceOrigin;
  }

  #directoryFor(inputHash) {
    if (typeof inputHash !== 'string' || !hashPattern.test(inputHash)) throw new Error('Invalid market input hash');
    return path.join(this.directory, inputHash);
  }

  #key(inputHash) {
    const directory = this.#directoryFor(inputHash);
    return process.platform === 'win32' ? directory.toLowerCase() : directory;
  }

  async withScope(inputHash, work) {
    const key = this.#key(inputHash);
    const previous = locks.get(key);
    const scope = { key, open: true };
    const next = Promise.resolve(previous).catch(() => {}).then(() => activeScope.run(scope, async () => {
      try {
        return await work();
      } finally {
        scope.open = false;
      }
    }));
    locks.set(key, next);
    try {
      return await next;
    } finally {
      if (locks.get(key) === next) locks.delete(key);
    }
  }

  async findLatest(inputHash) {
    const versions = [];
    for (const file of await listDirectory(this.#directoryFor(inputHash))) {
      const id = file.name.endsWith('.json') && file.name.slice(0, -5);
      if (file.isFile() && reportIdPattern.test(id)) {
        const report = await this.#read(inputHash, id);
        if (!report) throw new Error('Market report disappeared during read');
        versions.push(report);
      }
    }
    versions.sort((left, right) => left.version - right.version);
    for (const [index, version] of versions.entries()) {
      if (version.version !== index + 1 || version.previousReportId !== (versions[index - 1]?.id ?? null)) {
        throw new Error('Invalid market report version chain');
      }
    }
    return versions.at(-1) ?? null;
  }

  async saveVersion(draft) {
    const scope = activeScope.getStore();
    if (!scope?.open || scope.key !== this.#key(draft.inputHash)) throw new Error('Publishing requires the market report scope lock');
    if (Object.hasOwn(draft, 'id') || Object.hasOwn(draft, 'version')) throw new Error('Market reports are immutable');
    if (draft.evidenceOrigin !== this.evidenceOrigin) throw new Error('Invalid market report namespace');
    const previous = await this.findLatest(draft.inputHash);
    if ((previous?.id ?? null) !== draft.previousReportId) throw new Error('Market report predecessor changed');
    const report = { ...draft, id: randomUUID(), version: (previous?.version ?? 0) + 1 };
    validateMarketReport(report);
    const directory = this.#directoryFor(report.inputHash);
    await fs.mkdir(directory, { recursive: true });
    const destination = path.join(directory, report.id + '.json');
    const temporary = destination + '.' + randomUUID() + '.tmp';
    try {
      const file = await fs.open(temporary, 'wx');
      try {
        await file.writeFile(JSON.stringify(report, null, 2) + '\n', 'utf8');
        await file.sync();
      } finally {
        await file.close();
      }
      // A link publishes the complete file atomically and fails if the immutable ID already exists.
      await fs.link(temporary, destination);
    } finally {
      await fs.unlink(temporary).catch(() => {});
    }
    return report;
  }

  async getReport(reportId) {
    if (typeof reportId !== 'string' || !reportIdPattern.test(reportId)) {
      throw marketError(400, 'INVALID_MARKET_REPORT_ID', 'Invalid market report ID');
    }
    let matched = null;
    for (const directory of await listDirectory(this.directory)) {
      if (!directory.isDirectory() || !hashPattern.test(directory.name)) continue;
      const report = await this.#read(directory.name, reportId);
      if (!report) continue;
      if (matched) throw new Error('Duplicate market report identity');
      matched = report;
    }
    if (!matched) throw marketError(404, 'MARKET_REPORT_NOT_FOUND', 'Market report not found');
    let current = matched;
    while (current.version > 1) {
      const previous = await this.#read(current.inputHash, current.previousReportId);
      if (!previous || previous.version !== current.version - 1) throw new Error('Invalid market report version chain');
      current = previous;
    }
    return matched;
  }

  async #read(inputHash, id) {
    const file = path.join(this.#directoryFor(inputHash), id + '.json');
    let raw;
    try {
      raw = await fs.readFile(file, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
    const report = JSON.parse(raw);
    validateMarketReport(report);
    if (report.id !== id || report.inputHash !== inputHash || report.evidenceOrigin !== this.evidenceOrigin) {
      throw new Error('Invalid market report identity or namespace');
    }
    return report;
  }
}

async function listDirectory(directory) {
  try {
    return await fs.readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}
