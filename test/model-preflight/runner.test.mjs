import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { withMarketDirectory } from '../market-research/fixtures.mjs';
import { runModelProviderPreflight } from '../../scripts/model-provider-preflight.mjs';

const execute = promisify(execFile);
const fixtureBase = 'http://127.0.0.1:43219/probe/v1';
const fixtureKey = 'R2-fixture-key-SENTINEL-never-serialize';
const failureBody = 'R2-sensitive-failure-SENTINEL-never-serialize';
const safeHash = (value) => createHash('sha256').update(value).digest('hex');
const planFile = 'preflight-plan.json';
const receiptFile = 'preflight-receipt.json';
const attemptFile = (index) => 'preflight-attempt-' + index + '.json';
const authFile = 'preflight-authorization.json';
const localTest = (name, perform) => test(name, () => withMarketDirectory(perform));
const jsonResponse = (value) => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
const responsesSuccess = () => jsonResponse({
  object: 'response', status: 'completed',
  output: [{ type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: '{"ok":true}' }] }]
});
const chatSuccess = () => jsonResponse({
  object: 'chat.completion', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '{"ok":true}' } }]
});

async function sandbox(root, { env = {}, reply } = {}) {
  const outputDir = path.join(root, 'probe');
  const repoRoot = path.join(root, 'repo');
  await fs.mkdir(repoRoot);
  const configured = { OPENAI_API_KEY: fixtureKey, OPENAI_BASE_URL: fixtureBase,
    OPENAI_MODEL: 'fixture-model-r2', OPENAI_REASONING_EFFORT: 'high', ...env };
  const historicalPlanPath = path.join(root, 'historical', 'acceptance-plan.json');
  await fs.mkdir(path.dirname(historicalPlanPath));
  await fs.writeFile(historicalPlanPath, JSON.stringify({
    acceptanceRunId: randomUUID(),
    config: { modelConfigured: true, model: 'fixture-model-r2', reasoningEffort: 'high', modelEndpointFingerprint: safeHash(fixtureBase) }
  }));
  const deps = { env: configured, cwd: repoRoot, argv: [],
    identity: { repoRoot, worktrees: [repoRoot], protectedPaths: [repoRoot], codeSha: 'a'.repeat(40), codeFingerprint: 'b'.repeat(64), dirty: false }
  };
  const requests = [];
  deps.transport = async (url, options) => {
    const target = new URL(url);
    assert.equal(target.origin, new URL(fixtureBase).origin);
    const reservation = JSON.parse(await fs.readFile(path.join(outputDir, attemptFile(requests.length + 1)), 'utf8'));
    const authorization = JSON.parse(await fs.readFile(path.join(outputDir, authFile), 'utf8'));
    assert.equal(authorization.runId, reservation.runId);
    assert.equal(authorization.planSha256, reservation.planSha256);
    assert.equal(reservation.index, requests.length + 1);
    assert.equal(typeof reservation.reservedAt, 'string');
    assert.equal(options.redirect, 'manual');
    requests.push({ path: target.pathname, body: JSON.parse(options.body), reservation });
    return reply ? reply({ target, index: requests.length, outputDir }) : responsesSuccess();
  };
  const prepare = (inputs = {}) => runModelProviderPreflight({ outputDir, historicalPlanPath, ...inputs }, deps);
  const run = (receipt, inputs = {}) => runModelProviderPreflight({
    mode: 'live', outputDir, historicalPlanPath, runId: receipt.runId, authorizationDigest: receipt.planSha256, ...inputs
  }, deps);
  const verify = (receipt, inputs = {}) => runModelProviderPreflight({
    mode: 'verify-only', outputDir, runId: receipt.runId, expectedPlanDigest: receipt.planSha256, ...inputs
  }, deps);
  const files = async () => (await fs.readdir(outputDir)).sort();
  return { outputDir, repoRoot, historicalPlanPath, deps, requests, prepare, run, verify, files };
}

async function serializedArtifacts(folder) {
  const names = (await fs.readdir(folder)).sort();
  return Object.fromEntries(await Promise.all(names.map(async (name) =>
    [name, await fs.readFile(path.join(folder, name), 'utf8')])));
}

localTest('default prepare and verify-only preserve the exact filesystem and use zero transport', async (root) => {
  const probe = await sandbox(root);
  const prepared = await probe.prepare();
  assert.equal(prepared.status, 'prepared');
  assert.ok(prepared.runId && /^[a-f0-9]{64}$/.test(prepared.planSha256));
  assert.equal(prepared.authorization, null);
  assert.deepEqual(prepared.attempts, []);
  const snapshot = await serializedArtifacts(probe.outputDir);
  assert.deepEqual(Object.keys(snapshot), [planFile, receiptFile]);
  assert.deepEqual(await probe.prepare(), prepared);
  await assert.rejects(probe.verify(prepared, { expectedPlanDigest: 'f'.repeat(64) }));
  probe.deps.env.OPENAI_API_KEY = '';
  probe.deps.cwd = path.join(root, 'missing-cwd');
  assert.deepEqual(await probe.verify(prepared), prepared);
  assert.deepEqual(await serializedArtifacts(probe.outputDir), snapshot);
  assert.deepEqual(probe.requests, []);
  assert.doesNotMatch(JSON.stringify(snapshot), new RegExp(fixtureKey));
});

localTest('missing or invalid config remains blocked without disclosing credential-like inputs', async (root) => {
  const variants = [
    { OPENAI_API_KEY: '' },
    { OPENAI_API_KEY: fixtureKey + '\r\nX-Injection: true' },
    { OPENAI_BASE_URL: 'https://user:R2-SENSITIVE-URL@example.invalid/v1' },
    { OPENAI_BASE_URL: 'https://example.invalid/v1?token=R2-SENSITIVE-URL' },
    { OPENAI_BASE_URL: 'https://example.invalid/R2-SENSITIVE-URL', OPENAI_MODEL: 'https://example.invalid/R2-SENSITIVE-URL' },
    { OPENAI_API_KEY: ' ' + fixtureKey + ' ', OPENAI_MODEL: fixtureKey }
  ];
  for (const [index, env] of variants.entries()) {
    const dir = path.join(root, String(index));
    await fs.mkdir(dir);
    const probe = await sandbox(dir, { env });
    const result = await probe.prepare();
    assert.equal(result.status, 'blocked_config');
    const snapshot = await serializedArtifacts(probe.outputDir);
    assert.doesNotMatch(JSON.stringify(snapshot), /R2-SENSITIVE-URL|R2-fixture-key-SENTINEL-never-serialize|X-Injection/);
    await assert.rejects(probe.run(result));
    assert.deepEqual(probe.requests, []);
    assert.deepEqual(await serializedArtifacts(probe.outputDir), snapshot);
  }
});

localTest('model settings follow actual dotenv defaults, process values and string overrides', async (root) => {
  const probe = await sandbox(root);
  const dotenvConfig = fileURLToPath(new URL('../../node_modules/dotenv/config.js', import.meta.url));
  await fs.writeFile(path.join(probe.repoRoot, '.env'), [
    'OPENAI_API_KEY=from-file-secret', 'OPENAI_BASE_URL=' + fixtureBase,
    'OPENAI_MODEL=fixture-model-r2', 'OPENAI_REASONING_EFFORT=high'
  ].join('\n') + '\n');
  const alternate = path.join(root, 'alternate.env');
  await fs.writeFile(alternate, 'OPENAI_API_KEY=alternate-secret\nOPENAI_API_BASE=' + fixtureBase + '\nOPENAI_MODEL=alternate-model\nOPENAI_REASONING_EFFORT=low\n');
  const comparisons = [
    { OPENAI_API_KEY: 'from-env-secret', OPENAI_MODEL: 'env-model' },
    { OPENAI_MODEL: 'env-model', OPENAI_API_KEY: 'from-env-secret', DOTENV_CONFIG_OVERRIDE: 'false' },
    { DOTENV_CONFIG_PATH: alternate },
    { DOTENV_CONFIG_PATH: alternate, OPENAI_BASE_URL: fixtureBase + '/preferred', OPENAI_MODEL: 'preferred-model' }
  ];
  for (const [index, values] of comparisons.entries()) {
    const source = { ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}), ...values };
    const child = await execute(process.execPath, ['-e', 'require(' + JSON.stringify(dotenvConfig) + ');' +
      'const e=process.env;const base=(e.OPENAI_BASE_URL||e.OPENAI_API_BASE||"https://api.openai.com").replace(/\\/+$/,"");' +
      'console.log(JSON.stringify({model:e.OPENAI_MODEL||"gpt-5.5",reasoningEffort:e.OPENAI_REASONING_EFFORT||"xhigh",endpointFingerprint:require("node:crypto").createHash("sha256").update(base).digest("hex")}));'
    ], { cwd: probe.repoRoot, env: source, windowsHide: true });
    const expected = JSON.parse(child.stdout.trim().split(/\r?\n/).at(-1));
    const outputDir = path.join(root, 'config-' + index);
    await runModelProviderPreflight({ outputDir, historicalPlanPath: probe.historicalPlanPath }, { ...probe.deps, env: source });
    const saved = JSON.stringify(await serializedArtifacts(outputDir));
    for (const value of Object.values(expected)) assert.ok(saved.includes(value), 'Prepared fields must match real dotenv/config');
    assert.doesNotMatch(saved, /from-file-secret|from-env-secret|alternate-secret/);
  }
  assert.deepEqual(probe.requests, []);
});

localTest('authorization, exact run identity, digest, config and directory bind calls before any reservation', async (root) => {
  const probe = await sandbox(root);
  const prepared = await probe.prepare();
  const original = await serializedArtifacts(probe.outputDir);
  for (const change of [
    { authorizationDigest: null }, { authorizationDigest: '8'.repeat(64) }, { runId: randomUUID() }
  ]) await assert.rejects(probe.run(prepared, change));
  probe.deps.env.OPENAI_REASONING_EFFORT = 'high-modified';
  await assert.rejects(probe.run(prepared));
  probe.deps.env.OPENAI_REASONING_EFFORT = 'high';
  probe.deps.identity.codeFingerprint = 'c'.repeat(64);
  await assert.rejects(probe.run(prepared));
  probe.deps.identity.codeFingerprint = 'b'.repeat(64);
  const copy = path.join(root, 'copied-plan');
  await fs.cp(probe.outputDir, copy, { recursive: true });
  await assert.rejects(probe.run(prepared, { outputDir: copy }));
  const symlink = path.join(root, 'historical-alias');
  await fs.symlink(path.dirname(probe.historicalPlanPath), symlink, 'junction');
  await assert.rejects(probe.prepare({ outputDir: path.join(symlink, 'must-not-create') }));
  assert.deepEqual(await fs.readdir(path.dirname(probe.historicalPlanPath)), ['acceptance-plan.json']);
  assert.deepEqual(probe.requests, []);
  assert.deepEqual(await serializedArtifacts(probe.outputDir), original);
});

localTest('plan and receipt tampering are rejected by read-only verification', async (root) => {
  const probe = await sandbox(root);
  const prepared = await probe.prepare();
  for (const filename of [planFile, receiptFile]) {
    const full = path.join(probe.outputDir, filename);
    const original = await fs.readFile(full, 'utf8');
    const dirty = { ...JSON.parse(original), runId: randomUUID(), planSha256: '7'.repeat(64) };
    await fs.writeFile(full, JSON.stringify(dirty));
    await assert.rejects(probe.verify(prepared));
    await assert.rejects(probe.run(prepared));
    assert.equal(await fs.readFile(full, 'utf8'), JSON.stringify(dirty));
    await fs.writeFile(full, original);
  }
  const filename = path.join(probe.outputDir, receiptFile);
  const genuine = await fs.readFile(filename, 'utf8');
  const fabricated = { ...JSON.parse(genuine),
    status: 'complete', remoteModelVerification: { status: 'verified', transport: 'real_provider' } };
  await fs.writeFile(filename, JSON.stringify(fabricated));
  await assert.rejects(probe.verify(prepared));
  assert.equal(await fs.readFile(filename, 'utf8'), JSON.stringify(fabricated));
  await fs.writeFile(filename, genuine);
  assert.deepEqual(probe.requests, []);
});

localTest('Responses success consumes a durable slot once and remains offline verification', async (root) => {
  const probe = await sandbox(root);
  const prepared = await probe.prepare();
  const result = await probe.run(prepared, { allowChat: true });
  assert.deepEqual(probe.requests.map(({ path }) => path), ['/probe/v1/responses']);
  const [sent] = probe.requests;
  assert.equal(sent.body.model, 'fixture-model-r2');
  assert.deepEqual(sent.body.reasoning, { effort: 'high' });
  assert.equal(sent.body.max_output_tokens, 512);
  assert.equal(result.attempts.length, 1);
  assert.equal(result.attempts[0].result.status, 'verified');
  assert.equal(result.remoteModelVerification.status, 'not_verified');
  assert.ok(['fixture', 'loopback'].includes(result.remoteModelVerification.transport));
  assert.doesNotMatch(JSON.stringify(await serializedArtifacts(probe.outputDir)), new RegExp(fixtureKey));
  const original = await serializedArtifacts(probe.outputDir);
  assert.deepEqual(await probe.verify(prepared), result);
  await assert.rejects(probe.run(prepared));
  assert.equal(probe.requests.length, 1);
  assert.deepEqual(await serializedArtifacts(probe.outputDir), original);
});

localTest('fallback requires both Responses HTTP 410 and permission and is limited to one Chat request', async (root) => {
  const cases = [
    { status: 410, allowChat: false, follow: false },
    { status: 410, allowChat: true, follow: true },
    { status: 410, allowChat: true, follow: true, doubleGone: true },
    { status: 401, allowChat: true, follow: false },
    { status: 403, allowChat: true, follow: false },
    { status: 429, allowChat: true, follow: false },
    { status: 307, allowChat: true, follow: false }
  ];
  for (const [index, example] of cases.entries()) {
    const dir = path.join(root, String(index));
    await fs.mkdir(dir);
    const probe = await sandbox(dir, {
      reply({ index }) {
        if (index > 1 && !example.doubleGone) return chatSuccess();
        return new Response(failureBody, { status: index === 1 ? example.status : 410, headers: { Location: 'https://example.invalid/unwanted' } });
      }
    });
    const prepared = await probe.prepare();
    const receipt = await probe.run(prepared, { allowChat: example.allowChat });
    assert.equal(receipt.attempts.length, example.follow ? 2 : 1);
    assert.deepEqual(probe.requests.map(({ path }) => path), example.follow
      ? ['/probe/v1/responses', '/probe/v1/chat/completions'] : ['/probe/v1/responses']);
    if (example.follow) {
      assert.equal(receipt.attempts[0].result.status, 'endpoint_gone');
      assert.equal(receipt.attempts[1].result.status, example.doubleGone ? 'endpoint_gone' : 'verified');
      const chat = probe.requests[1].body;
      assert.equal(chat.model, 'fixture-model-r2');
      assert.equal(chat.max_completion_tokens, 512);
      assert.equal(Object.hasOwn(chat, 'reasoning'), false);
    }
    assert.equal(receipt.remoteModelVerification.status, 'not_verified');
    const stored = await serializedArtifacts(probe.outputDir);
    assert.doesNotMatch(JSON.stringify(stored), /R2-sensitive-failure-SENTINEL|example.invalid\/unwanted/);
  }
});

localTest('ambiguous response loss never triggers fallback or produces a verified receipt', async (root) => {
  const probe = await sandbox(root, { reply() { throw Object.assign(new Error(failureBody), { code: 'ECONNRESET' }); } });
  const prepared = await probe.prepare();
  const result = await probe.run(prepared, { allowChat: true });
  assert.equal(result.status, 'unconfirmed');
  assert.equal(result.attempts.length, 1);
  assert.equal(result.attempts[0].result.status, 'unconfirmed');
  assert.equal(result.remoteModelVerification.status, 'not_verified');
  assert.deepEqual(await probe.verify(prepared), result);
  await assert.rejects(probe.run(prepared, { allowChat: true }));
  assert.equal(probe.requests.length, 1);
  assert.doesNotMatch(JSON.stringify(await serializedArtifacts(probe.outputDir)), /R2-sensitive-failure-SENTINEL/);
});

localTest('an existing reservation before the second send consumes the opportunity without a duplicate request', async (root) => {
  const probe = await sandbox(root, { async reply({ outputDir }) {
    await fs.writeFile(path.join(outputDir, attemptFile(2)), '{}', { flag: 'wx' });
    return new Response(failureBody, { status: 410 });
  } });
  const prepared = await probe.prepare();
  let completed;
  try { completed = await probe.run(prepared, { allowChat: true }); } catch (error) { assert.ok(error instanceof Error); }
  assert.notEqual(completed?.status, 'complete');
  await assert.rejects(probe.run(prepared, { allowChat: true }));
  assert.equal(probe.requests.length, 1);
});

localTest('simultaneous live starts do not duplicate a reservation or transport', async (root) => {
  const probe = await sandbox(root);
  const prepared = await probe.prepare();
  const results = await Promise.allSettled([probe.run(prepared), probe.run(prepared)]);
  assert.equal(results.filter(({ status }) => status === 'fulfilled').length, 1);
  assert.equal(probe.requests.length, 1);
});

localTest('restoring a prepared snapshot at the original path cannot replay a consumed authorization', async (root) => {
  const probe = await sandbox(root);
  const prepared = await probe.prepare();
  const snapshot = await serializedArtifacts(probe.outputDir);
  await probe.run(prepared);
  await fs.rename(probe.outputDir, path.join(root, 'completed-original'));
  await fs.mkdir(probe.outputDir);
  for (const [name, value] of Object.entries(snapshot)) await fs.writeFile(path.join(probe.outputDir, name), value);
  await assert.rejects(probe.run(prepared));
  await assert.rejects(probe.verify(prepared));
  assert.equal(probe.requests.length, 1);
});

localTest('changing only a stopped receipt cannot invent a successful attempt', async (root) => {
  const probe = await sandbox(root, { reply: () => new Response(failureBody, { status: 401 }) });
  const prepared = await probe.prepare();
  const stopped = await probe.run(prepared);
  assert.equal(stopped.status, 'stopped');
  assert.equal(stopped.attempts[0].result.status, 'auth_or_quota_error');
  const fake = structuredClone(stopped);
  fake.status = 'complete';
  fake.stopReason = null;
  fake.attempts[0].result = { status: 'verified', reason: null, httpStatus: 200, durationMs: 1 };
  const filename = path.join(probe.outputDir, receiptFile);
  await fs.writeFile(filename, JSON.stringify(fake));
  await assert.rejects(probe.verify(prepared));
  assert.equal(await fs.readFile(filename, 'utf8'), JSON.stringify(fake));
  assert.equal(probe.requests.length, 1);
});

localTest('CLI output for default preparation and missing authorization contains no fixture secrets', async (root) => {
  const script = fileURLToPath(new URL('../../scripts/model-provider-preflight.mjs', import.meta.url));
  const outputDir = path.join(root, 'cli-probe');
  const env = { ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
    ...(process.env.PATH ? { PATH: process.env.PATH } : {}),
    OPENAI_API_KEY: fixtureKey, OPENAI_BASE_URL: 'https://user:R2-sensitive-credential@example.invalid/v1' };
  const initial = await execute(process.execPath, [script, '--output', outputDir], { env, windowsHide: true })
    .catch((error) => error);
  const publicOutput = initial.stdout + '\n' + initial.stderr;
  assert.doesNotMatch(publicOutput, /R2-fixture-key-SENTINEL|R2-sensitive-credential/);
  const receipt = JSON.parse(await fs.readFile(path.join(outputDir, receiptFile), 'utf8'));
  assert.equal(receipt.authorization, null);
  assert.deepEqual(receipt.attempts, []);
  const before = await serializedArtifacts(outputDir);
  const denied = await execute(process.execPath, [script, 'live', '--output', outputDir, '--run-id', receipt.runId],
    { env, windowsHide: true }).catch((error) => error);
  assert.ok(Number.isInteger(denied.code) && denied.code !== 0);
  assert.doesNotMatch(denied.stdout + '\n' + denied.stderr, /R2-fixture-key-SENTINEL|R2-sensitive-credential/);
  assert.deepEqual(await serializedArtifacts(outputDir), before);
});

localTest('an explicit current-config baseline is prepared offline and bound to the approved configuration', async (root) => {
  const probe = await sandbox(root, { env: { OPENAI_MODEL: 'new-configured-model' } });
  const historical = await probe.prepare({ outputDir: path.join(root, 'historical-check') });
  assert.equal(historical.stopReason, 'HISTORICAL_MODEL_CONFIG_NOT_MATCHED');

  const prepared = await probe.prepare({ currentConfigBaseline: true, historicalPlanPath: undefined });
  assert.equal(prepared.status, 'prepared');
  const snapshot = await serializedArtifacts(probe.outputDir);
  const plan = JSON.parse(snapshot[planFile]);
  assert.deepEqual(plan.historicalConfig, { status: 'current_config', planSha256: null });
  assert.equal(plan.config.model, 'new-configured-model');
  assert.equal(plan.config.modelEndpointFingerprint, safeHash(fixtureBase));
  assert.doesNotMatch(JSON.stringify(snapshot), new RegExp(fixtureKey));
  assert.deepEqual(await probe.verify(prepared), prepared);

  const live = { historicalPlanPath: undefined };
  await assert.rejects(probe.run(prepared, { ...live, authorizationDigest: undefined }), { code: 'INVALID_MODE_OPTIONS' });
  await assert.rejects(probe.run(prepared, { ...live, currentConfigBaseline: true }), { code: 'INVALID_MODE_OPTIONS' });
  await assert.rejects(probe.run(prepared, { ...live, authorizationDigest: 'f'.repeat(64) }),
    { code: 'AUTHORIZATION_DIGEST_MISMATCH' });
  probe.deps.env.OPENAI_BASE_URL = fixtureBase + '/changed';
  await assert.rejects(probe.run(prepared, live), { code: 'PLAN_CHANGED' });
  assert.deepEqual(probe.requests, []);
  assert.deepEqual(await serializedArtifacts(probe.outputDir), snapshot);

  probe.deps.env.OPENAI_BASE_URL = fixtureBase;
  const completed = await probe.run(prepared, live);
  assert.equal(completed.status, 'complete');
  assert.equal(completed.remoteModelVerification.status, 'not_verified');
  assert.equal(probe.requests.length, 1);
  assert.equal(probe.requests[0].body.model, 'new-configured-model');
});

localTest('a current-config baseline still blocks missing credentials and conflicting baseline options', async (root) => {
  const probe = await sandbox(root, { env: { OPENAI_API_KEY: '' } });
  await assert.rejects(probe.prepare({ currentConfigBaseline: true }), { code: 'INVALID_MODE_OPTIONS' });
  const blocked = await probe.prepare({ currentConfigBaseline: true, historicalPlanPath: undefined });
  assert.equal(blocked.status, 'blocked_config');
  assert.equal(blocked.stopReason, 'MISSING_OPENAI_API_KEY');
  await assert.rejects(probe.run(blocked, { historicalPlanPath: undefined }), { code: 'PLAN_BLOCKED' });
  assert.deepEqual(probe.requests, []);
});
