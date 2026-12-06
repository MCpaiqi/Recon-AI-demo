import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { JsonMarketReportRepository } from '../src/market-research/json-report-repository.js';
import { findMarketProduct } from '../src/market-research/product-lexicon.js';
import { AcceptanceError, requireAcceptance, sha256 } from './lib/market-live-contract.mjs';
import { canonicalPath, containsPath, isLoopbackModel, loadModelPreflightConfig, samePath, statMaybe } from './lib/model-preflight-config.mjs';

const planFile = 'plan.json';
const receiptFile = 'initial-receipt.json';
const reportsDir = 'reports';
const product = '不锈钢厨房水槽';
const productId = 'stainless_steel_kitchen_sink';
const countryCode = 'SA';
const idPattern = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/u;
const commitPattern = /^[a-f\d]{40}$/u;
const digestPattern = /^[a-f\d]{64}$/u;
const searchEndpoint = 'https://serpapi.com/search.json';
const reportLimit = 8 * 1024 * 1024;
const workspaceLayout = Object.freeze({ marketReport: reportsDir, leadRuns: 'lead-runs', companyIndex: 'company-index.json',
  dossiers: 'dossiers', modelReceipts: 'model-receipts', drafts: 'drafts', publicDemo: false });
const pendingAuthorization = 'awaiting_new_approval_for_this_run_id_and_plan_sha256';

export const h3SourceReport = Object.freeze({
  id: 'af661d4e-c3cf-403c-96cb-fe5a4de73f53',
  inputHash: 'c14cfda22d741c2a857dde40ece7d00dc6b1dfea5fb7544305f0b0924d479ac0',
  sha256: '8198cd5a7b8703353609a581a7bbaeae565f0fc5ec1afd7f6c91c02871acc3a4',
  version: 1,
  recipeVersion: 'market-report-v11',
  evidenceOrigin: 'live'
});

const zeroUsage = Object.freeze({
  searchRequests: 0, pageTransports: 0, modelRequests: 0,
  marketResearchPosts: 0, countryTradeRequests: 0, enterpriseTradeRequests: 0, emails: 0
});

const control = (env, name, ceiling, issues, minimum = 0) => {
  if (env[name] === undefined) return ceiling;
  const value = /^\d+$/u.test(env[name].trim()) ? Number(env[name]) : NaN;
  if (Number.isSafeInteger(value) && value >= minimum) return Math.min(value, ceiling);
  issues.push('INVALID_' + name);
  return 0;
};

export function h3ExecutionScope(env, issues) {
  const stage = (id, prefix, search, page, time) => ({
    id,
    limits: {
      ...zeroUsage,
      searchRequests: control(env, prefix + '_MAX_SEARCH_CALLS', search, issues),
      pageTransports: control(env, prefix + '_MAX_PAGE_REQUESTS', page, issues)
    },
    activeTimeoutMs: control(env, prefix + '_ACTIVE_TIMEOUT_MS', time, issues),
    pageConcurrency: control(env, prefix + '_PAGE_CONCURRENCY', 3, issues, 1),
    perHostConcurrency: control(env, prefix + '_PER_HOST_CONCURRENCY', 1, issues, 1)
  });
  const discovery = stage('discovery', 'LEAD_DISCOVERY', 8, 18, 180000);
  discovery.maxQueryCount = control(env, 'LEAD_DISCOVERY_MAX_QUERIES', 8, issues, 1);
  discovery.ai = 'local_rules_only';
  discovery.gate = 'fresh_isolated_workspace_and_matching_frozen_market_report';
  const research = stage('dossier_1', 'COMPANY_RESEARCH', 2, 6, 60000);
  research.gate = 'distinct_company_selected_from_this_run_after_local_business_evidence_review';
  const outreach = {
    id: 'outreach', limits: { ...zeroUsage, modelRequests: 1 }, activeTimeoutMs: 15000,
    protocol: 'responses', maxOutputTokens: 1200, language: 'English', supplier: null,
    gate: 'one_verified_dossier_from_this_run_and_human_approved_exact_evidence_for_model_transfer',
    approvalBinding: ['discoveryRunId', 'companyId', 'dossierId', 'dossierSha256', 'approved_kind_value_evidenceId']
  };
  const stages = [discovery, research, { ...research, id: 'dossier_2' }, outreach];
  return {
    input: { marketReportId: h3SourceReport.id, product: { name: product }, productId, country: countryCode,
      targetCompanyTypes: ['importer', 'distributor', 'wholesaler'], hsCandidate: { code: '732410', relation: 'broader', reviewStatus: 'unreviewed' } },
    stages,
    totals: Object.fromEntries(Object.keys(zeroUsage).map((kind) => [kind, stages.reduce((total, item) => total + item.limits[kind], 0)])),
    activeTimeoutMs: stages.reduce((total, item) => total + item.activeTimeoutMs, 0),
    transport: {
      search: { provider: 'serpapi', deadlineMs: 20000, automaticRedirects: false, retries: 0 },
      page: { provider: 'http_page_fetcher', deadlineMs: 15000, maxBytes: 1048576, maxRedirectsPerPage: 5,
        redirectsConsumeTransport: true, allowTunFakeIp: false, retries: 0 },
      model: { provider: 'openai_json_provider', deadlineMs: outreach.activeTimeoutMs,
        protocol: outreach.protocol, automaticRedirects: false, retries: 0 }
    },
    authorizeBefore: ['claim_run', 'reserve_stage', 'dispatch_each_search_request', 'dispatch_each_page_http_hop', 'dispatch_model_responses'],
    stopOn: ['missing_plan_authorization_or_mismatch', 'claim_reservation_or_storage_failure', 'stage_or_total_budget_exhausted',
      'deadline_or_cancellation', 'provider_auth_or_quota', 'provider_transport_failure', 'unconfirmed_stage_result'],
    prohibited: ['reuse_old_authorization', 'follow_search_or_model_redirect', 'retry_or_refund_reservation',
      'country_hs_provider', 'country_or_enterprise_trade_provider', 'market_research_post', 'smtp_or_email',
      'provider_verification_outside_budget', 'send_restricted_data_to_model', 'public_live_http_entry'],
    progress: 'prepared_only_runner_requires_explicit_authorization_and_transport_guard_rehearsal'
  };
}

export async function h3Configuration({ env, cwd, execArgv } = {}) {
  const loaded = await loadModelPreflightConfig({ env, cwd, execArgv, argv: [] });
  const config = loaded.summary;
  const issues = [...loaded.issues];
  const searchKey = loaded.env.SERPAPI_API_KEY;
  const searchConfigured = Boolean(searchKey?.trim());
  if (!searchConfigured) issues.push('MISSING_SERPAPI_API_KEY');
  else if (!/^[\x21-\x7e]+$/u.test(searchKey)) issues.push('INVALID_SEARCH_KEY');
  const secureRemoteModel = Boolean(config.modelEndpointFingerprint && new URL(loaded.config.baseUrl).protocol === 'https:'
    && !isLoopbackModel(loaded.config.baseUrl));
  if (!secureRemoteModel) issues.push('MODEL_ENDPOINT_NOT_REMOTE_HTTPS');
  const tlsVerification = !['0', 'false'].includes(String(loaded.env.NODE_TLS_REJECT_UNAUTHORIZED || '').toLowerCase());
  if (!tlsVerification) issues.push('TLS_VERIFICATION_DISABLED');
  const scope = h3ExecutionScope(loaded.env, issues);
  if (!scope.stages[0].limits.searchRequests || !scope.stages[0].activeTimeoutMs) issues.push('DISCOVERY_ACQUISITION_DISABLED');
  return { protectedPaths: loaded.protectedPaths, scope, issues,
    summary: {
      status: issues.length ? 'blocked_config' : 'configured_untested',
      search: { provider: 'serpapi', configured: searchConfigured, endpointFingerprint: sha256(searchEndpoint) },
      model: { provider: 'openai_json_provider', configured: config.modelConfigured, model: config.model,
        reasoningEffort: config.reasoningEffort, endpointFingerprint: config.modelEndpointFingerprint, secureRemoteModel },
      dotenvSourceFingerprint: config.sourceFingerprint, tlsVerification, keyBinding: 'presence_only'
    }
  };
}

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function checkImplementation(cwd, implementationSha) {
  try {
    const repoRoot = git(cwd, 'rev-parse', '--show-toplevel');
    const head = git(repoRoot, 'rev-parse', 'HEAD');
    requireAcceptance(!git(repoRoot, 'status', '--porcelain=v1', '--untracked-files=normal'), 'H3_DIRTY_CHECKOUT');
    if (implementationSha) {
      requireAcceptance(commitPattern.test(implementationSha), 'H3_INVALID_IMPLEMENTATION_SHA');
      git(repoRoot, 'merge-base', '--is-ancestor', implementationSha, head);
      requireAcceptance(!git(repoRoot, 'diff', '--name-only', implementationSha, head, '--', '.', ':(exclude)docs/**'), 'H3_IMPLEMENTATION_CHANGED');
    }
    const worktrees = git(repoRoot, 'worktree', 'list', '--porcelain', '-z').split('\0')
      .filter((entry) => entry.startsWith('worktree ')).map((entry) => entry.slice('worktree '.length));
    return { head, repoRoot, worktrees };
  } catch (error) {
    if (error instanceof AcceptanceError) throw error;
    throw new AcceptanceError('H3_IMPLEMENTATION_UNVERIFIED');
  }
}

function reportPath(root) {
  return path.join(root, h3SourceReport.evidenceOrigin, h3SourceReport.inputHash, h3SourceReport.id + '.json');
}

async function readRegularFile(filename, limit) {
  const info = await statMaybe(filename);
  requireAcceptance(info?.isFile() && info.size <= limit && samePath(await fs.realpath(filename), filename), 'H3_ARTIFACT_MISSING_OR_UNSAFE');
  return fs.readFile(filename);
}

async function readFrozenReport(directory) {
  const bytes = await readRegularFile(reportPath(directory), reportLimit);
  requireAcceptance(sha256(bytes) === h3SourceReport.sha256, 'H3_HISTORICAL_REPORT_HASH_MISMATCH');
  const repository = new JsonMarketReportRepository({ directory, evidenceOrigin: h3SourceReport.evidenceOrigin });
  const report = await repository.getReport(h3SourceReport.id);
  const raw = JSON.parse(bytes);
  requireAcceptance(isDeepStrictEqual(raw, report) && report.inputHash === h3SourceReport.inputHash
    && report.recipeVersion === h3SourceReport.recipeVersion && report.version === h3SourceReport.version
    && report.input?.product === product && findMarketProduct(report.input.product)?.id === productId
    && report.input.country?.code === countryCode, 'H3_HISTORICAL_REPORT_IDENTITY_MISMATCH');
  return bytes;
}

async function writeNew(filename, content) {
  const file = await fs.open(filename, 'wx', 0o600);
  try { await file.writeFile(content); await file.sync(); } finally { await file.close(); }
}

const jsonFile = (value) => Buffer.from(JSON.stringify(value, null, 2) + '\n');

async function directoryIdentity(directory) {
  const stat = await fs.stat(directory, { bigint: true });
  return { dev: String(stat.dev), ino: String(stat.ino), birthtimeNs: String(stat.birthtimeNs) };
}

function makeInitialReceipt(plan, planSha256) {
  return {
    schemaVersion: 'hackathon-h3-initial-receipt-v1', runId: plan.runId, planSha256,
    implementationSha: plan.implementationSha, state: plan.configuration.status === 'blocked_config' ? 'blocked_config' : 'prepared',
    authorization: null, claim: null, reservations: [], usage: zeroUsage,
    stages: plan.scope.stages.map(({ id }) => ({ id, state: 'not_run', reservedAt: null }))
  };
}

async function getInputs({ cwd = process.cwd(), out, reportRoot, env = process.env, implementationSha }) {
  const checkout = checkImplementation(cwd, implementationSha);
  const configuration = await h3Configuration({ cwd: checkout.repoRoot, env });
  const source = await fs.realpath(path.resolve(reportRoot));
  const output = await canonicalPath(path.resolve(out));
  const gitCommon = path.resolve(checkout.repoRoot, git(checkout.repoRoot, 'rev-parse', '--git-common-dir'));
  const protectedPaths = [...checkout.worktrees, gitCommon, source, ...configuration.protectedPaths];
  if (env.LOCALAPPDATA) {
    const reconRoot = path.join(env.LOCALAPPDATA, 'Recon-AI');
    for (const name of ['market-acceptance', 'model-preflight', 'model-business-acceptance', 'source-diagnostics', 'trade-preview', 'trade-acceptance', 'hackathon-h1-trade']) {
      protectedPaths.push(path.join(reconRoot, name));
    }
  }
  for (const location of protectedPaths) {
    const target = await canonicalPath(location);
    requireAcceptance(!containsPath(target, output) && !containsPath(output, target), 'H3_OUTPUT_OVERLAPS_PROTECTED_PATH');
  }
  const reportBytes = await readFrozenReport(source);
  return { checkout, configuration, source, output, reportBytes };
}

function resultSummary(plan, receipt, planSha256, receiptSha256, action) {
  return { action, runId: plan.runId, planSha256, initialReceiptSha256: receiptSha256,
    implementationSha: plan.implementationSha, outputDir: plan.outputDir, state: receipt.state,
    report: plan.report, configuration: plan.configuration, issues: plan.issues, totals: plan.scope.totals,
    stages: receipt.stages, authorized: receipt.authorization !== null, claimed: receipt.claim !== null,
    reservations: receipt.reservations.length, usage: receipt.usage };
}

export async function prepareH3(options) {
  const { checkout, configuration, output, reportBytes } = await getInputs(options);
  requireAcceptance(!(await statMaybe(output)), 'H3_OUTPUT_ALREADY_EXISTS');
  await fs.mkdir(path.dirname(output), { recursive: true });
  await fs.mkdir(output, { mode: 0o700 });
  requireAcceptance(samePath(await fs.realpath(output), output), 'H3_OUTPUT_IDENTITY_MISMATCH');
  const plan = {
    schemaVersion: 'hackathon-h3-plan-v1', runId: randomUUID(), implementationSha: checkout.head,
    nodeVersion: process.version, createdAt: new Date().toISOString(), outputDir: output,
    directoryIdentity: await directoryIdentity(output), report: h3SourceReport,
    configuration: configuration.summary, issues: configuration.issues, scope: configuration.scope,
    isolation: workspaceLayout,
    authorization: pendingAuthorization
  };
  const sourceCopy = reportPath(path.join(output, reportsDir));
  await fs.mkdir(path.dirname(sourceCopy), { recursive: true });
  await writeNew(sourceCopy, reportBytes);
  await readFrozenReport(path.join(output, reportsDir));
  const planBytes = jsonFile(plan);
  const planSha256 = sha256(planBytes);
  const receipt = makeInitialReceipt(plan, planSha256);
  const receiptBytes = jsonFile(receipt);
  await writeNew(path.join(output, planFile), planBytes);
  await writeNew(path.join(output, receiptFile), receiptBytes);
  return resultSummary(plan, receipt, planSha256, sha256(receiptBytes), 'prepare');
}

function exact(actual, expected, code) {
  requireAcceptance(isDeepStrictEqual(actual, expected), code);
}

export async function verifyH3(options) {
  const { planSha256, receiptSha256 } = options;
  requireAcceptance(digestPattern.test(planSha256 ?? '') && digestPattern.test(receiptSha256 ?? ''), 'H3_EXPECTED_HASHES_REQUIRED');
  const output = await fs.realpath(path.resolve(options.out));
  const [planBytes, receiptBytes] = await Promise.all([planFile, receiptFile].map((item) => readRegularFile(path.join(output, item), 131072)));
  requireAcceptance(sha256(planBytes) === planSha256, 'H3_PLAN_HASH_MISMATCH');
  requireAcceptance(sha256(receiptBytes) === receiptSha256, 'H3_RECEIPT_HASH_MISMATCH');
  const plan = JSON.parse(planBytes);
  const receipt = JSON.parse(receiptBytes);
  requireAcceptance(plan.schemaVersion === 'hackathon-h3-plan-v1' && idPattern.test(plan.runId)
    && samePath(plan.outputDir, output) && plan.nodeVersion === process.version, 'H3_PLAN_IDENTITY_MISMATCH');
  exact(plan.directoryIdentity, await directoryIdentity(output), 'H3_OUTPUT_IDENTITY_MISMATCH');
  exact((await fs.readdir(output)).sort(), [planFile, receiptFile, reportsDir].sort(), 'H3_NOT_AN_UNCLAIMED_WORKSPACE');
  exact(plan.report, h3SourceReport, 'H3_REPORT_BINDING_MISMATCH');
  exact(plan.isolation, workspaceLayout, 'H3_ISOLATION_CHANGED');
  exact(plan.authorization, pendingAuthorization, 'H3_NOT_AN_UNCLAIMED_WORKSPACE');
  const { configuration } = await getInputs({ ...options, out: output, implementationSha: plan.implementationSha });
  exact(plan.configuration, configuration.summary, 'H3_CONFIGURATION_CHANGED');
  exact(plan.issues, configuration.issues, 'H3_CONFIGURATION_CHANGED');
  exact(plan.scope, configuration.scope, 'H3_SCOPE_CHANGED');
  exact(receipt, makeInitialReceipt(plan, planSha256), 'H3_RECEIPT_IDENTITY_MISMATCH');
  await readFrozenReport(path.join(output, reportsDir));
  return resultSummary(plan, receipt, planSha256, receiptSha256, 'verify-only');
}

function parseCli(args, env) {
  const mode = args[0]?.startsWith('--') || !args.length ? 'prepare' : args.shift();
  requireAcceptance(['prepare', 'verify-only'].includes(mode), 'H3_ONLY_PREPARE_OR_VERIFY_ONLY');
  const allowed = { '--out': 'out', '--report-root': 'reportRoot', '--plan-sha256': 'planSha256', '--receipt-sha256': 'receiptSha256' };
  const options = {};
  while (args.length) {
    const key = allowed[args.shift()];
    const value = args.shift();
    requireAcceptance(key && value && !value.startsWith('--') && !Object.hasOwn(options, key), 'H3_INVALID_OPTION');
    options[key] = value;
  }
  requireAcceptance(options.out, 'H3_OUT_REQUIRED');
  if (!options.reportRoot && env.LOCALAPPDATA) options.reportRoot = path.join(env.LOCALAPPDATA, 'Recon-AI', 'market-acceptance', 'm3-3-r3-2-2026-12-05', 'reports');
  requireAcceptance(options.reportRoot, 'H3_REPORT_ROOT_REQUIRED');
  if (mode === 'prepare') requireAcceptance(!options.planSha256 && !options.receiptSha256, 'H3_INVALID_OPTION');
  return { mode, options };
}

if (process.argv[1] && samePath(path.resolve(process.argv[1]), fileURLToPath(import.meta.url))) {
  try {
    const { mode, options } = parseCli(process.argv.slice(2), process.env);
    const outcome = await (mode === 'prepare' ? prepareH3(options) : verifyH3(options));
    console.log(JSON.stringify(outcome, null, 2));
  } catch (error) {
    console.error(error instanceof AcceptanceError ? error.code : 'H3_ARTIFACT_OR_SETUP_FAILED');
    process.exitCode = 1;
  }
}
