import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTradeUsagePolicy, digest } from './contract.js';
import { verifyTradePlan } from './request-plan.js';
import { StatisticsRepository } from './statistics-repository.js';
import { encodeJson, writeImmutable } from './storage.js';
import { analyzeSaTradeArchives, tradeAnalysisSchemaV2 as validationVersion, verifySaTradeAnalysis } from './trend-analysis.js';
import { internalTradeProjection } from './trade-report-projection.js';

const frozen = Object.freeze({
  runId: 'bb3ef58a-8b3f-4325-af9d-38283c3d8a06',
  planSha256: '0a5590e84a9aacd0eb8b3b4749d565836f0739eae5259790844c7299870a3fe6',
  initialReceiptSha256: 'af04786cf47a0cc6d18f52d6da38e08192eab0d03934e69220d64ae14000eb1a',
  analysisId: 'ccd6994b0a6ab9efc9aae790a150fbf77a0e64620f021970794244753b1330cf',
  authorizationSha256: '398ee63d4a858b406b0a3252130568eb6d56ddf17370f9238a675f44500570c8',
  claimSha256: '3dea5d2725902d893b02e261ee50a985bc797caa543634b2a1dcc72507663ea4',
  summarySha256: '0af96d0e94d56fb1519b7a93ad1d19a16b24249d6193b1efb18e1d33fb9f37ff',
  partnerReservationSha256: 'd9b14f7495a3f1cafb08b311a1f897039e4cfdf065626eaec8a892f0f1ac6694',
  partnerReceiptSha256: '8a7f6c8b11068f71d769199ed7d6c9e8438951990709dcea6bf024b3ef860049'
});
const policy = createTradeUsagePolicy({ retainRecords: true, retainRawResponse: true });
const checkout = fileURLToPath(new URL('../../', import.meta.url));
const manifestName = 'internal-trade-analysis.json';

function within(parent, child) {
  const relative = path.relative(parent, child);
  return !relative || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
}

async function privateDirectory(configured) {
  if (!path.isAbsolute(configured)) throw new Error('Trade archive requires an absolute local directory');
  const root = await fs.realpath(configured);
  const project = await fs.realpath(checkout);
  if (within(project, root)) throw new Error('Trade archive must be outside the checkout');
  for (let current = root; ; current = path.dirname(current)) {
    const inGit = await fs.lstat(path.join(current, '.git')).then(() => true, (error) => {
      if (error.code !== 'ENOENT') throw error;
      return false;
    });
    if (inGit) throw new Error('Trade archive must be outside Git checkouts');
    if (current === path.dirname(current)) break;
  }
  return root;
}

async function trustedJson(directory, file, expected) {
  const bytes = await fs.readFile(path.join(directory, file));
  if (digest(bytes) !== expected) throw new Error('Frozen trade evidence mismatch');
  return JSON.parse(bytes);
}

async function openedSources(root) {
  const tradeRoot = path.join(root, 'trade-acceptance');
  const directory = path.join(tradeRoot, 'm3-4-3-sa-trend-2026-12-06');
  const [executed, summary, claim, approval, reservation, failure] = await Promise.all([
    verifyTradePlan(directory, frozen.planSha256),
    trustedJson(directory, 'run-summary.audit.json', frozen.summarySha256),
    trustedJson(directory, 'execution-claim.json', frozen.claimSha256),
    trustedJson(directory, 'execution-authorization.audit.json', frozen.authorizationSha256),
    trustedJson(directory, 'request-11.reserved.json', frozen.partnerReservationSha256),
    trustedJson(directory, 'request-11.result.json', frozen.partnerReceiptSha256)
  ]);
  const step = executed.plan.requests[10];
  if (executed.initialReceiptSha256 !== frozen.initialReceiptSha256 || executed.plan.runId !== frozen.runId ||
    !executed.executionStarted || executed.requestCount !== 7 || executed.unconfirmed !== 0 ||
    ![summary, claim, approval, reservation, failure].every((item) => item.runId === frozen.runId
      && item.planSha256 === frozen.planSha256) || claim.authorizationSha256 !== frozen.authorizationSha256 ||
    summary.authorizationSha256 !== frozen.authorizationSha256 || step.role !== 'statistics' ||
    step.query.period !== '2024' || step.query.partnerMode !== 'all_detail' || failure.number !== 11 ||
    reservation.number !== 11 || failure.queryHash !== step.queryHash || reservation.queryHash !== step.queryHash ||
    failure.acquisitionStatus !== 'upstream_error' || failure.httpStatus !== 400 ||
    failure.transportAttempts !== 1 || failure.responseSha256 !== null) {
    throw new Error('Frozen trade execution mismatch');
  }
  const sources = {
    originalDirectory: path.join(tradeRoot, 'm3-4-2-registered-r1-2026-12-06'),
    supplementDirectory: path.join(tradeRoot, 'm3-4-2-sa-metadata-r2-2026-12-06'),
    sourceRun: { directory, planSha256: frozen.planSha256, authorizationSha256: frozen.authorizationSha256,
      archiveIds: summary.archiveIds },
    policy
  };
  const historical = new StatisticsRepository({ directory, evidenceOrigin: 'live' });
  await verifySaTradeAnalysis(frozen.analysisId, historical, sources);
  return { sources, partnerHttpStatus: failure.httpStatus };
}

async function derivedDirectory(root, create) {
  const target = path.join(root, 'hackathon-h1-trade');
  if (create) await fs.mkdir(target, { mode: 0o700 }).catch((error) => { if (error.code !== 'EEXIST') throw error; });
  const resolved = await privateDirectory(target);
  if (path.relative(target, resolved) !== '') throw new Error('Unexpected trade analysis location');
  return target;
}

async function readManifest(directory) {
  const manifest = JSON.parse(await fs.readFile(path.join(directory, manifestName)));
  if (manifest.validationVersion !== validationVersion || manifest.runId !== frozen.runId ||
    !/^[a-f0-9]{64}$/.test(manifest.analysisId ?? '')) throw new Error('Invalid trade analysis manifest');
  return manifest;
}

async function loadVerified(configured) {
  const root = await privateDirectory(configured);
  const [opened, directory] = await Promise.all([openedSources(root), derivedDirectory(root, false)]);
  const manifest = await readManifest(directory);
  const repo = new StatisticsRepository({ directory, evidenceOrigin: 'live' });
  const analysis = await verifySaTradeAnalysis(manifest.analysisId, repo, { ...opened.sources, validationVersion });
  if (analysis.schemaVersion !== validationVersion) throw new Error('Unexpected validation version');
  return { analysis, analysisId: manifest.analysisId, partnerHttpStatus: opened.partnerHttpStatus };
}

export async function prepareInternalTradeArchive(configured) {
  const root = await privateDirectory(configured);
  const { sources } = await openedSources(root);
  const directory = await derivedDirectory(root, true);
  const repo = new StatisticsRepository({ directory, evidenceOrigin: 'live' });
  let manifest;
  try {
    manifest = await readManifest(directory);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const analysis = await analyzeSaTradeArchives({ ...sources, validationVersion });
    if (analysis.schemaVersion !== validationVersion) throw new Error('Unexpected validation version');
    manifest = { validationVersion, runId: frozen.runId, analysisId: await repo.saveAnalysis(analysis, policy) };
    await writeImmutable(path.join(directory, manifestName), encodeJson(manifest));
  }
  const analysis = await verifySaTradeAnalysis(manifest.analysisId, repo, { ...sources, validationVersion });
  return { ...manifest, historicalAnalysisId: frozen.analysisId, release2023: analysis.acquisition
    .find(({ year }) => year === 2023)?.release.level, tradeHttpRequests: 0 };
}

export async function loadInternalTradeProjection(root, context) {
  const { analysis, analysisId, partnerHttpStatus } = await loadVerified(root);
  return internalTradeProjection(context, analysisId, analysis, partnerHttpStatus);
}
