import fs from 'node:fs/promises';
import path from 'node:path';
import { tradeAnalysisSchema, tradeAnalysisSchemaV2, tradeAnalysisVersion } from './analysis-versions.js';
import { createTradeUsagePolicy, digest, permits } from './contract.js';
import { maxResponseBytes } from './decimal.js';
import { encodeJson, writeImmutable } from './storage.js';

const hash = /^[a-f0-9]{64}$/;
const namedHash = /^[a-f0-9]{64}\.json$/;

function denied() {
  return Object.assign(new Error('Trade statistics use is not permitted'), { code: 'policy_blocked' });
}

export class StatisticsRepository {
  constructor({ directory, evidenceOrigin }) {
    if (!path.isAbsolute(directory) || !['fixture', 'live'].includes(evidenceOrigin)) {
      throw new TypeError('A separate absolute trade storage location and evidence origin are required');
    }
    this.directory = path.join(directory, 'market-statistics-v1', evidenceOrigin);
    this.derivedDirectory = path.join(directory, 'market-statistics-derived-v1', evidenceOrigin);
    this.analysisDirectory = path.join(directory, 'market-statistics-analysis-v1', evidenceOrigin);
    this.analysisDirectoryV2 = path.join(directory, 'market-statistics-analysis-v2', evidenceOrigin);
    this.evidenceOrigin = evidenceOrigin;
  }

  async save(result, policy) {
    if (!permits(policy, 'recordRetention')) throw denied();
    if (result?.evidenceOrigin !== this.evidenceOrigin || !result.provenance ||
      !['ok', 'empty'].includes(result.acquisitionStatus) || !hash.test(result.provenance.responseSha256)) {
      throw new Error('Invalid trade archive result');
    }
    const { rawResponse, ...normalized } = result;
    const archive = {
      schemaVersion: 'trade-statistics-archive-v1',
      policy: createTradeUsagePolicy({
        retainRecords: true, retainRawResponse: permits(policy, 'rawResponseRetention'), cache: permits(policy, 'cache')
      }),
      result: normalized,
      rawBase64: null
    };
    if (rawResponse && permits(policy, 'rawResponseRetention')) {
      if (!Buffer.isBuffer(rawResponse) || rawResponse.length > maxResponseBytes ||
        digest(rawResponse) !== normalized.provenance.responseSha256) throw new Error('Trade raw response hash mismatch');
      archive.rawBase64 = rawResponse.toString('base64');
    }
    const bytes = encodeJson(archive);
    const id = digest(bytes);
    await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
    try {
      await writeImmutable(path.join(this.directory, id + '.json'), bytes);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      await this.#load(id);
    }
    return id;
  }

  async #load(id) {
    if (typeof id !== 'string' || !hash.test(id) || id.length !== 64) throw new Error('Invalid trade archive ID');
    const bytes = await fs.readFile(path.join(this.directory, id + '.json'));
    if (digest(bytes) !== id) throw new Error('Trade archive hash mismatch');
    const archive = JSON.parse(bytes);
    if (archive.schemaVersion !== 'trade-statistics-archive-v1' ||
      archive.result?.evidenceOrigin !== this.evidenceOrigin) throw new Error('Trade archive namespace mismatch');
    return archive;
  }

  async read(id, { policy, use = 'internalResearch', includeRaw = false } = {}) {
    if (!['internalResearch', 'cache', 'derivativeAnalysis'].includes(use) || !permits(policy, use)) throw denied();
    const archive = await this.#load(id);
    if (!permits(archive.policy, use)) throw denied();
    const { result } = archive;
    if (includeRaw) {
      if (!permits(policy, 'rawResponseRetention') || !permits(archive.policy, 'rawResponseRetention')) throw denied();
      if (archive.rawBase64 !== null) {
        const raw = Buffer.from(archive.rawBase64, 'base64');
        if (digest(raw) !== result.provenance.responseSha256) throw new Error('Trade raw response hash mismatch');
        result.rawResponse = raw;
      }
    }
    return result;
  }

  async findRecordVersions(logicalKey, options) {
    if (typeof logicalKey !== 'string' || logicalKey.length !== 64 || !hash.test(logicalKey)) {
      throw new Error('Invalid logical trade record ID');
    }
    if (!permits(options?.policy, 'internalResearch')) throw denied();
    const files = await fs.readdir(this.directory).catch((error) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    const versions = new Map();
    for (const file of files.sort()) {
      if (!namedHash.test(file) || file.length !== 69) continue;
      const archiveId = file.slice(0, -5);
      const result = await this.read(archiveId, options);
      for (const record of result.statistics) {
        if (record.logicalKey !== logicalKey) continue;
        const version = versions.get(record.recordVersionId) ?? { record, references: [] };
        version.references.push({ archiveId, evidenceId: record.evidenceId, location: record.location });
        versions.set(record.recordVersionId, version);
      }
    }
    return { versions: [...versions.values()], conflict: versions.size > 1 };
  }

  saveDerived(review, policy) {
    return this.#saveAnalysisArtifact(review, policy, this.derivedDirectory, 'sa-publication-review-v1');
  }

  async saveAnalysis(review, policy) {
    const schemaVersion = tradeAnalysisVersion(review?.schemaVersion);
    const directory = schemaVersion === tradeAnalysisSchemaV2 ? this.analysisDirectoryV2 : this.analysisDirectory;
    return this.#saveAnalysisArtifact(review, policy, directory, schemaVersion);
  }

  readDerived(id, options) {
    return this.#readAnalysisArtifact(id, options, this.derivedDirectory, 'sa-publication-review-v1');
  }

  async readAnalysis(id, options) {
    const { validationVersion = tradeAnalysisSchema } = options ?? {};
    const schemaVersion = tradeAnalysisVersion(validationVersion);
    const directory = schemaVersion === tradeAnalysisSchemaV2 ? this.analysisDirectoryV2 : this.analysisDirectory;
    return this.#readAnalysisArtifact(id, options, directory, schemaVersion);
  }

  async #saveAnalysisArtifact(review, policy, directory, schemaVersion) {
    if (!permits(policy, 'recordRetention') || !permits(policy, 'derivativeAnalysis')) throw denied();
    const validFields = schemaVersion === 'sa-publication-review-v1' ? review?.evidence && review?.metrics :
      Array.isArray(review?.annual) && review?.partnerStructure;
    if (review?.schemaVersion !== schemaVersion || review.evidenceOrigin !== this.evidenceOrigin ||
      review.usage !== 'internal_research' || !validFields) {
      throw new Error('Invalid derived trade review');
    }
    const bytes = encodeJson({ review, policy: createTradeUsagePolicy({ retainRecords: true }) });
    const id = digest(bytes);
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    try {
      await writeImmutable(path.join(directory, id + '.json'), bytes);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      await this.#readAnalysisArtifact(id, { policy }, directory, schemaVersion);
    }
    return id;
  }

  async #readAnalysisArtifact(id, { policy, use = 'internalResearch' } = {}, directory, schemaVersion) {
    if (!['internalResearch', 'derivativeAnalysis'].includes(use) || !permits(policy, use)) throw denied();
    if (typeof id !== 'string' || id.length !== 64 || !hash.test(id)) throw new Error('Invalid derived archive ID');
    const bytes = await fs.readFile(path.join(directory, id + '.json'));
    if (digest(bytes) !== id) throw new Error('Derived trade archive hash mismatch');
    const archive = JSON.parse(bytes);
    if (!permits(archive.policy, use)) throw denied();
    const { review } = archive;
    if (review?.schemaVersion !== schemaVersion || review.evidenceOrigin !== this.evidenceOrigin ||
      review.usage !== 'internal_research') throw new Error('Derived trade archive namespace mismatch');
    return review;
  }
}
