import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'dotenv';
import { prepareSaTrendPlan, prepareTradePlan, verifyTradePlan } from '../src/market-statistics/request-plan.js';

import { createTradeUsagePolicy } from '../src/market-statistics/contract.js';
import { loadFrozenSaTrendBaseline } from '../src/market-statistics/trend-baseline.js';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));

async function configuration(envFile) {
  // No other entries are loaded into process.env or persisted.
  if (Object.hasOwn(process.env, 'UN_COMTRADE_API_KEY')) return process.env.UN_COMTRADE_API_KEY;
  if (!envFile) return null;
  return parse(await fs.readFile(envFile)).UN_COMTRADE_API_KEY ?? null;
}

async function main() {
  const [, , mode = 'prepare', ...args] = process.argv;
  const flags = new Map();
  for (let index = 0; index < args.length; index += 2) {
    const [name, value] = args.slice(index, index + 2);
    if (!['--out-dir', '--env-file', '--plan-sha256', '--r1-dir', '--r2-dir'].includes(name) || !value || value.startsWith('--') ||
      flags.has(name)) throw new Error('Invalid trade statistics CLI arguments');
    flags.set(name, value);
  }
  const directory = flags.get('--out-dir');
  if (!directory || !path.isAbsolute(directory)) throw new Error('Pass an absolute --out-dir');
  const r1 = flags.get('--r1-dir');
  const r2 = flags.get('--r2-dir');
  if (['prepare', 'prepare-sa-trend'].includes(mode) && !flags.has('--plan-sha256') &&
    (mode === 'prepare' ? !r1 && !r2 : r1 && r2 && path.isAbsolute(r1) && path.isAbsolute(r2))) {
    const git = (argsToGit) => execFileSync('git', argsToGit, { cwd: repoRoot, encoding: 'utf8' }).trim();
    if (git(['status', '--porcelain', '--untracked-files=all']) !== '') throw new Error('Prepare requires a clean worktree');
    const apiKey = await configuration(flags.get('--env-file'));
    const options = { directory, repoRoot, apiKey, codeSha: git(['rev-parse', 'HEAD']) };
    const saved = mode === 'prepare' ? await prepareTradePlan(options) : await prepareSaTrendPlan({ ...options,
      baseline: await loadFrozenSaTrendBaseline({ originalDirectory: r1, supplementDirectory: r2,
        policy: createTradeUsagePolicy({ retainRecords: true, retainRawResponse: true }) })
    });
    const { plan, planSha256 } = saved;
    const { initialReceiptSha256 } = await verifyTradePlan(directory, planSha256);
    return { runId: plan.runId, planSha256, initialReceiptSha256, codeSha: plan.codeSha, directory: plan.directory.realPath,
      configuration: plan.configuration, keyConfigured: plan.keyConfigured, budget: plan.budget, state: plan.state,
      requestCount: 0 };
  }
  if (mode === 'verify-only' && flags.has('--plan-sha256') && !flags.has('--env-file') && !r1 && !r2) {
    const verified = await verifyTradePlan(directory, flags.get('--plan-sha256'));
    return {
      runId: verified.plan.runId, planSha256: verified.planSha256, initialReceiptSha256: verified.initialReceiptSha256, codeSha: verified.plan.codeSha,
      executionStarted: verified.executionStarted, requestCount: verified.requestCount,
      unconfirmed: verified.unconfirmed, state: verified.plan.state
    };
  }
  throw new Error('Use prepare, prepare-sa-trend or verify-only. Live execution is a later stage.');
}

main().then((result) => console.log(JSON.stringify(result))).catch(() => {
  console.error('Trade statistics plan failed. Check the command, clean worktree, directory and plan binding.');
  process.exitCode = 1;
});
