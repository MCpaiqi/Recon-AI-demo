import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { h3Configuration, h3ExecutionScope, h3SourceReport, prepareH3, verifyH3 } from '../../scripts/hackathon-h3-prepare.mjs';
import { sha256 } from '../../scripts/lib/market-live-contract.mjs';

const config = { SERPAPI_API_KEY: 'test-search-key', OPENAI_API_KEY: 'test-model-key', OPENAI_MODEL: 'model-test',
  OPENAI_BASE_URL: 'https://fixture-model.invalid', OPENAI_REASONING_EFFORT: 'high' };
const tool = fileURLToPath(new URL('../../scripts/hackathon-h3-prepare.mjs', import.meta.url));
const historicalRoot = process.env.RECON_H3_TEST_HISTORICAL_REPORT_ROOT;

async function withTemporaryDirectory(run) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'recon-h3-prepare-test-'));
  try { await run(root); } finally { await fs.rm(root, { recursive: true, force: true }); }
}

test('H3 scopes every charged transport and restricts model use to the final approved dossier', () => {
  const issues = [];
  const scope = h3ExecutionScope({}, issues);
  assert.deepEqual(issues, []);
  assert.deepEqual(scope.totals, { searchRequests: 12, pageTransports: 30, modelRequests: 1,
    marketResearchPosts: 0, countryTradeRequests: 0, enterpriseTradeRequests: 0, emails: 0 });
  assert.deepEqual(scope.stages.map(({ id, limits }) => [id, limits.searchRequests, limits.pageTransports, limits.modelRequests]),
    [['discovery', 8, 18, 0], ['dossier_1', 2, 6, 0], ['dossier_2', 2, 6, 0], ['outreach', 0, 0, 1]]);
  assert.equal(scope.stages[0].ai, 'local_rules_only');
  assert.equal(scope.stages[3].protocol, 'responses');
  assert.equal(scope.stages[3].supplier, null);
  assert.ok(scope.stages[3].approvalBinding.includes('dossierSha256'));
  assert.equal(scope.input.hsCode, undefined);
  assert.equal(scope.input.hsCandidate.reviewStatus, 'unreviewed');
  assert.deepEqual(scope.transport.page, { provider: 'http_page_fetcher', deadlineMs: 15000, maxBytes: 1048576,
    maxRedirectsPerPage: 5, redirectsConsumeTransport: true, allowTunFakeIp: false, retries: 0 });

  const lowered = h3ExecutionScope({ LEAD_DISCOVERY_MAX_SEARCH_CALLS: '5', COMPANY_RESEARCH_MAX_PAGE_REQUESTS: '2',
    COMPANY_RESEARCH_MAX_SEARCH_CALLS: '400', LEAD_DISCOVERY_ACTIVE_TIMEOUT_MS: 'invalid' }, issues);
  assert.deepEqual(issues, ['INVALID_LEAD_DISCOVERY_ACTIVE_TIMEOUT_MS']);
  assert.equal(lowered.totals.searchRequests, 9);
  assert.equal(lowered.totals.pageTransports, 22);
  assert.equal(lowered.stages[0].activeTimeoutMs, 0);
});

test('H3 configuration reads dotenv without mutation and binds redacted endpoint and configuration fingerprints', () => withTemporaryDirectory(async (cwd) => {
  const dotenvFile = path.join(cwd, 'fixture.env');
  await fs.writeFile(dotenvFile, `OPENAI_API_KEY=${config.OPENAI_API_KEY}\nSERPAPI_API_KEY=${config.SERPAPI_API_KEY}\nOPENAI_MODEL=file-model\n`);
  const first = await h3Configuration({ cwd, env: { ...config, DOTENV_CONFIG_PATH: dotenvFile }, execArgv: [] });
  assert.equal(first.summary.status, 'configured_untested');
  assert.equal(first.summary.model.model, config.OPENAI_MODEL);
  assert.equal(first.summary.model.endpointFingerprint, sha256(config.OPENAI_BASE_URL));
  assert.ok(!JSON.stringify(first).includes(config.OPENAI_API_KEY));
  assert.ok(!JSON.stringify(first).includes(config.SERPAPI_API_KEY));
  assert.ok(!JSON.stringify(first.summary).includes(config.OPENAI_BASE_URL));
  assert.ok(!JSON.stringify(first.summary).includes(dotenvFile));
  const override = await h3Configuration({ cwd, env: { ...config, DOTENV_CONFIG_PATH: dotenvFile,
    DOTENV_CONFIG_OVERRIDE: 'true' }, execArgv: [] });
  assert.equal(override.summary.model.model, 'file-model');
  assert.notEqual(first.summary.dotenvSourceFingerprint, override.summary.dotenvSourceFingerprint);
  const bad = await h3Configuration({ cwd, env: { OPENAI_BASE_URL: 'http://localhost:8888',
    NODE_TLS_REJECT_UNAUTHORIZED: '0', RECON_EVIDENCE_FIXTURE: '1' }, execArgv: [] });
  assert.equal(bad.summary.status, 'blocked_config');
  for (const blocker of ['MISSING_OPENAI_API_KEY', 'MISSING_SERPAPI_API_KEY', 'TEST_INJECTION',
    'MODEL_ENDPOINT_NOT_REMOTE_HTTPS', 'TLS_VERIFICATION_DISABLED']) assert.ok(bad.issues.includes(blocker));
}));

test('H3 CLI has no live or authorization path', () => {
  assert.throws(() => execFileSync(process.execPath, [tool, 'live'], { stdio: 'pipe' }), (error) =>
    error.status === 1 && error.stderr.toString().trim() === 'H3_ONLY_PREPARE_OR_VERIFY_ONLY');
  assert.throws(() => execFileSync(process.execPath, [tool, 'prepare', '--out', './unused', '--authorize'], { stdio: 'pipe' }), (error) =>
    error.status === 1 && error.stderr.toString().trim() === 'H3_INVALID_OPTION');
});

test('H3 historical opt-in pins exact bytes, requires a clean bound commit and verifies an unclaimed immutable plan', {
  skip: !historicalRoot && 'Explicit RECON_H3_TEST_HISTORICAL_REPORT_ROOT required'
}, () => withTemporaryDirectory(async (root) => {
  const cwd = path.join(root, 'test-checkout');
  const out = path.join(root, 'private-run');
  await fs.mkdir(cwd);
  const git = (...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=Recon Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'commit.gpgsign=false', ...args], { stdio: 'pipe', encoding: 'utf8' }).trim();
  git('init');
  await fs.writeFile(path.join(cwd, 'code.txt'), 'test implementation');
  git('add', 'code.txt');
  git('commit', '-m', 'test snapshot');
  const sourceFile = path.join(historicalRoot, 'live', h3SourceReport.inputHash, h3SourceReport.id + '.json');
  const original = await fs.readFile(sourceFile);
  const options = { cwd, out, reportRoot: historicalRoot, env: config };
  await assert.rejects(prepareH3({ ...options, out: path.join(cwd, 'blocked') }), { code: 'H3_OUTPUT_OVERLAPS_PROTECTED_PATH' });
  const prepared = await prepareH3(options);
  const verification = { ...options, planSha256: prepared.planSha256, receiptSha256: prepared.initialReceiptSha256 };
  assert.equal(prepared.state, 'prepared');
  assert.equal(prepared.implementationSha, git('rev-parse', 'HEAD'));
  assert.equal(prepared.usage.modelRequests, 0);
  assert.equal(prepared.authorized, false);
  assert.equal(prepared.claimed, false);
  assert.ok(prepared.stages.every(({ state, reservedAt }) => state === 'not_run' && reservedAt === null));
  assert.equal((await verifyH3(verification)).runId, prepared.runId);
  await assert.rejects(prepareH3(options), { code: 'H3_OUTPUT_ALREADY_EXISTS' });
  await assert.rejects(verifyH3({ ...verification, receiptSha256: '0'.repeat(64) }), { code: 'H3_RECEIPT_HASH_MISMATCH' });
  await assert.rejects(verifyH3({ ...verification, env: { ...config, OPENAI_MODEL: 'changed-model' } }), { code: 'H3_CONFIGURATION_CHANGED' });
  const copyPath = path.join(out, 'reports', 'live', h3SourceReport.inputHash, h3SourceReport.id + '.json');
  assert.deepEqual(await fs.readFile(copyPath), original);
  await fs.appendFile(copyPath, '\n');
  await assert.rejects(verifyH3(verification), { code: 'H3_HISTORICAL_REPORT_HASH_MISMATCH' });
  await fs.writeFile(copyPath, original);
  await fs.writeFile(path.join(out, 'authorization.json'), '{}');
  await assert.rejects(verifyH3(verification), { code: 'H3_NOT_AN_UNCLAIMED_WORKSPACE' });
  await fs.unlink(path.join(out, 'authorization.json'));
  await fs.mkdir(path.join(cwd, 'docs'));
  await fs.writeFile(path.join(cwd, 'docs', 'notes.md'), 'documentation only');
  await assert.rejects(verifyH3(verification), { code: 'H3_DIRTY_CHECKOUT' });
  git('add', 'docs/notes.md');
  git('commit', '-m', 'test docs-only follow-up');
  assert.equal((await verifyH3(verification)).runId, prepared.runId);
  await fs.writeFile(path.join(cwd, 'code.txt'), 'different implementation');
  git('add', 'code.txt');
  git('commit', '-m', 'test implementation mismatch');
  await assert.rejects(verifyH3(verification), { code: 'H3_IMPLEMENTATION_CHANGED' });
  assert.deepEqual(await fs.readFile(sourceFile), original);
}));
