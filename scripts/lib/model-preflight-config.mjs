import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parse as parseDotenv } from 'dotenv';
import { dataSettings, hasTestInjection, sha256 } from './market-live-contract.mjs';

const knownArchivePlanSha256 = 'a93541a91a1820b8e25146bed7eb7eb63d72fcafd7f6e3442b2dec0d6adecc0d';
const dotenvOptions = /^dotenv_config_(encoding|path|quiet|debug|override|DOTENV_KEY)=(.+)$/u;
const hashPattern = /^[a-f0-9]{64}$/u;
export const modelLabelPattern = /^(?!.*:\/\/)[\w./:-]{1,160}$/u;
export const isDotenvOption = (argument) => dotenvOptions.test(argument);
const identityKey = (value) => process.platform === 'win32' ? value.toUpperCase() : value;
const pathFingerprint = (value) => sha256(identityKey(value));
export const samePath = (first, second) => identityKey(first) === identityKey(second);

export async function statMaybe(filename) {
  try { return await fs.lstat(filename); } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

export async function canonicalPath(filename) {
  if (await statMaybe(filename)) return fs.realpath(filename);
  const parent = path.dirname(filename);
  if (parent === filename) throw new Error('Path root not found');
  return path.join(await canonicalPath(parent), path.basename(filename));
}

export function containsPath(root, target) {
  const relative = path.relative(root, target);
  return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
}

function dotenvConfigOptions(env, argv) {
  const options = {
    path: env.DOTENV_CONFIG_PATH,
    encoding: env.DOTENV_CONFIG_ENCODING,
    override: env.DOTENV_CONFIG_OVERRIDE,
    DOTENV_KEY: env.DOTENV_CONFIG_DOTENV_KEY
  };
  for (const argument of argv) {
    const match = dotenvOptions.exec(argument);
    if (match) options[match[1]] = match[2];
  }
  return options;
}

async function readDotenv(env, cwd, argv) {
  const options = dotenvConfigOptions(env, argv);
  const selected = options.path || '.env';
  const source = path.resolve(cwd, selected.startsWith('~') ? path.join(os.homedir(), selected.slice(1)) : selected);
  const encoding = options.encoding || 'utf8';
  const protectedPaths = [source];
  let configIssue = null;
  let sourceIdentity = source;
  let present = false;
  if (options.DOTENV_KEY || env.DOTENV_KEY) {
    configIssue = 'DOTENV_VAULT_UNSUPPORTED';
    protectedPaths.push(source + '.vault');
  } else if (!Buffer.isEncoding(encoding)) {
    configIssue = 'INVALID_DOTENV_ENCODING';
  } else {
    try {
      sourceIdentity = await fs.realpath(source);
      const stat = await fs.stat(sourceIdentity);
      if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error('Invalid configuration source');
      const parsed = parseDotenv(await fs.readFile(sourceIdentity, encoding));
      present = true;
      // Dotenv treats every nonempty override string as true, including "false".
      for (const [key, value] of Object.entries(parsed)) {
        const name = identityKey(key);
        if (options.override || !Object.hasOwn(env, name)) env[name] = value;
      }
    } catch (error) {
      if (error.code !== 'ENOENT' || options.path) configIssue = 'DOTENV_UNREADABLE';
    }
  }
  return { configIssue, protectedPaths, sourceFingerprint: sha256(JSON.stringify({
    cwd: pathFingerprint(cwd), dotenv: pathFingerprint(sourceIdentity), encoding, override: Boolean(options.override), present
  })) };
}

function acceptsModelUrl(base) {
  try {
    const url = new URL(base);
    return /^https?:\/\//iu.test(base) && !/[\s\p{Cc}?#\\]/u.test(base) && !url.username && !url.password;
  } catch { return false; }
}

export function isLoopbackModel(base) {
  const host = new URL(base).hostname.replace(/\.$/u, '');
  return host === 'localhost' || host === '[::1]' || /^127(?:\.\d{1,3}){3}$/u.test(host);
}

export async function loadModelPreflightConfig({
  env: inherited = process.env, cwd = process.cwd(), argv = process.argv.slice(2), execArgv = process.execArgv
} = {}) {
  // Case-insensitive process.env on Windows also affects the second entry of a case-variant pair in .env.
  const env = Object.assign(Object.create(null), Object.fromEntries(Object.entries(inherited)
    .map(([key, value]) => [identityKey(key), value])));
  const inheritedInjection = hasTestInjection(env, execArgv);
  const source = await readDotenv(env, await fs.realpath(cwd), argv);
  const config = {
    apiKey: env.OPENAI_API_KEY,
    baseUrl: (env.OPENAI_BASE_URL || env.OPENAI_API_BASE || 'https://api.openai.com').replace(/\/+$/u, ''),
    model: env.OPENAI_MODEL || 'gpt-5.5',
    reasoningEffort: env.OPENAI_REASONING_EFFORT || 'xhigh'
  };
  const issues = source.configIssue ? [source.configIssue] : [];
  const modelConfigured = Boolean(config.apiKey?.trim());
  if (!modelConfigured) issues.push('MISSING_OPENAI_API_KEY');
  else if (!/^[\x21-\x7e]+$/u.test(config.apiKey)) issues.push('INVALID_MODEL_AUTH_HEADER');
  const validBase = acceptsModelUrl(config.baseUrl);
  if (!validBase) issues.push('INVALID_MODEL_BASE_URL');
  const secrets = Object.entries(env).filter(([key, value]) => value && /(?:KEY|PASSWORD|SECRET|TOKEN|CREDENTIAL|AUTHORIZATION|COOKIE)$/iu.test(key))
    .flatMap(([, value]) => [value, value.trim()]).filter(Boolean);
  const safeLabel = (label) => modelLabelPattern.test(label) && !secrets.some((value) => label.includes(value));
  const model = safeLabel(config.model) ? config.model : null;
  const reasoningEffort = safeLabel(config.reasoningEffort) ? config.reasoningEffort : null;
  if (!model || !reasoningEffort) issues.push('INVALID_MODEL_LABEL');
  if (inheritedInjection || hasTestInjection(env, execArgv)) issues.push('TEST_INJECTION');
  const status = issues.some((issue) => issue !== 'MISSING_OPENAI_API_KEY') ? 'invalid_configuration'
    : modelConfigured ? 'configured_untested' : 'not_configured';
  return { env, config, issues,
    summary: { status, modelConfigured, model, reasoningEffort,
      modelEndpointFingerprint: validBase ? sha256(config.baseUrl) : null, sourceFingerprint: source.sourceFingerprint },
    protectedPaths: [...source.protectedPaths, ...Object.keys(dataSettings)
      .map((key) => env[key]).filter(Boolean).map((value) => path.resolve(cwd, value))] };
}

export function archivedMarketAcceptanceRoot(env = process.env) {
  return env.LOCALAPPDATA ? path.resolve(env.LOCALAPPDATA, 'Recon-AI', 'market-acceptance') : null;
}

export async function compareHistoricalModelConfig({ filename, current, requireKnownArchive }) {
  if (!filename) return { status: 'unavailable', planSha256: null };
  try {
    const source = await fs.realpath(filename);
    const stat = await fs.stat(source);
    if (!stat.isFile() || stat.size > 1024 * 1024) return { status: 'invalid', planSha256: null };
    const bytes = await fs.readFile(source);
    const planSha256 = sha256(bytes);
    if (requireKnownArchive && planSha256 !== knownArchivePlanSha256) return { status: 'unrecognized', planSha256: null };
    const { config } = JSON.parse(bytes.toString('utf8'));
    if (typeof config?.modelConfigured !== 'boolean' || !modelLabelPattern.test(config.model ?? '')
      || !modelLabelPattern.test(config.reasoningEffort ?? '') || !hashPattern.test(config.modelEndpointFingerprint ?? '')) {
      return { status: 'invalid', planSha256: null };
    }
    const matched = ['modelConfigured', 'model', 'reasoningEffort', 'modelEndpointFingerprint']
      .every((key) => config[key] === current[key]);
    return { status: matched ? 'matched' : 'mismatch', planSha256 };
  } catch (error) {
    return { status: error.code === 'ENOENT' ? 'unavailable' : 'invalid', planSha256: null };
  }
}
