import fs from 'node:fs/promises';
import path from 'node:path';
import { createTradeUsagePolicy } from '../src/market-statistics/contract.js';
import { StatisticsRepository } from '../src/market-statistics/statistics-repository.js';
import { analyzeSaTradeArchives, verifySaTradeAnalysis } from '../src/market-statistics/trend-analysis.js';

// The current stage replays only the previously authorized 2024 sources. No credential is loaded.
async function main() {
  const [mode, originalDirectory, supplementDirectory, outputDirectory, id, ...extra] = process.argv.slice(2);
  if (extra.length || ![originalDirectory, supplementDirectory, outputDirectory].every((dir) => dir && path.isAbsolute(dir)) ||
    !(mode === 'save' && !id || mode === 'verify' && id)) {
    throw new Error('Usage: save|verify r1Directory r2Directory isolatedAnalysisDirectory [analysisId]');
  }
  const [oldRoot, supplementRoot, outputRoot] = await Promise.all(
    [originalDirectory, supplementDirectory, outputDirectory].map((dir) => fs.realpath(dir)));
  if (mode === 'save') {
    for (const source of [oldRoot, supplementRoot]) {
      const relative = path.relative(source, outputRoot);
      if (!relative || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative))) {
        throw new Error('Analysis must be stored outside the historical archives');
      }
    }
  }
  const policy = createTradeUsagePolicy({ retainRecords: true, retainRawResponse: true });
  const repo = new StatisticsRepository({ directory: outputRoot, evidenceOrigin: 'live' });
  const sources = { originalDirectory: oldRoot, supplementDirectory: supplementRoot, policy };
  const analysisId = id ?? await repo.saveAnalysis(await analyzeSaTradeArchives(sources), policy);
  const result = await verifySaTradeAnalysis(analysisId, repo, sources);
  const year = result.annual.find((entry) => entry.year === 2024);
  return {
    analysisId, status2024: { world: year.world.status, china: year.china.status, share: year.chinaShare.status },
    releaseEvidenceLevel: year.releaseEvidence.level, confirmedReleaseId: year.releaseEvidence.confirmedReleaseId,
    actualClassification: year.world.records[0].dimensions.classificationCode,
    tradeSystem: year.world.records[0].dimensions.tradeSystem,
    partnerRole: year.world.records[0].dimensions.partnerRole,
    currency: year.world.records[0].currency, valuation: year.world.records[0].valuation,
    cagr: result.cagr.world.status, partnerStructure: result.partnerStructure.status, tradeHttpRequests: 0
  };
}

main().then((result) => console.log(JSON.stringify(result))).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
