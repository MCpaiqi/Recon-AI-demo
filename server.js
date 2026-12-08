import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { normalizeResearchReport } from './public/research-report.js';
import { normalizeProspectDetails } from './public/prospect-model.js';
import { normalizeKeywordPlan } from './public/keyword-model.js';
import { createLeadDiscoveryEngine } from './src/lead-discovery/index.js';
import { LocalLeadDiscoveryAiProvider } from './src/lead-discovery/ai/local-ai-provider.js';
import { HttpPageFetcher } from './src/lead-discovery/acquisition/page-fetcher.js';
import { SerpApiSearchProvider } from './src/lead-discovery/acquisition/providers/serpapi-provider.js';
import { ApiTradeDataProvider } from './src/lead-discovery/acquisition/providers/api-trade-data-provider.js';
import { JsonCompanyIndex } from './src/lead-discovery/storage/json-company-index.js';
import { JsonLeadRepository } from './src/lead-discovery/storage/json-lead-repository.js';
import { OpenAIJsonProvider } from './src/providers/openai-json-provider.js';
import { checkedCapability, httpFailureState, initialCapability } from './src/providers/capability-state.js';
import { JsonDossierRepository } from './src/company-research/json-dossier-repository.js';
import { handleCompanyResearchRoute } from './src/http/company-research-routes.js';
import { JsonBatchRepository } from './src/company-research/json-batch-repository.js';
import { handleCompanyResearchBatchRoute } from './src/http/company-research-batch-routes.js';
import { handleLeadDiscoveryRoute } from './src/http/lead-discovery-routes.js';
import { handleMarketResearchRoute } from './src/http/market-research-routes.js';
import { createMarketTradeAccess, handleMarketTradeRoute } from './src/http/market-trade-routes.js';
import { loadInternalTradeProjection } from './src/market-statistics/trade-report-archive.js';
import { JsonMarketReportRepository } from './src/market-research/json-report-repository.js';
import { marketBudgetFromEnv, researchMarket } from './src/market-research/service.js';
import { createHackathonDemo } from './src/demo/hackathon-demo.js';
import { handleOutreachRoute } from './src/http/outreach-routes.js';
import { createZhihuOAuth } from './src/auth/zhihu-oauth.js';
import { enforceZhihuOAuthGate, handleZhihuOAuthRoute } from './src/http/zhihu-oauth-routes.js';

// The demo selects a fresh fixture-only workspace before dotenv or production config can load.
const demo = process.argv.includes('--demo') ? await createHackathonDemo({ port: process.env.PORT }) : null;
if (!demo) await import('dotenv/config');
const settings = demo?.env ?? process.env;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(__dirname, 'public');
const dataDir = demo?.directory ?? path.join(__dirname, 'data');
const usersFile = settings.RECON_USERS_FILE ? path.resolve(settings.RECON_USERS_FILE) : path.join(dataDir, 'users.json');
const port = Number(settings.PORT || 3000);
const openAIBaseUrl = (settings.OPENAI_BASE_URL || settings.OPENAI_API_BASE || 'https://api.openai.com').replace(/\/+$/, '');
const openAIModel = settings.OPENAI_MODEL || 'gpt-5.5';
const reasoningEffort = settings.OPENAI_REASONING_EFFORT || 'xhigh';
const allowTunFakeIp = /^(1|true|yes|on)$/i.test(settings.LEAD_DISCOVERY_ALLOW_TUN_FAKE_IP || '');
const zhihuLoginRequired = /^(1|true|yes|on)$/i.test(settings.ZHIHU_OAUTH_REQUIRED || '');
const zhihuOAuth = demo ? null : createZhihuOAuth({
  appId: settings.ZHIHU_OAUTH_APP_ID,
  appKey: settings.ZHIHU_OAUTH_APP_KEY,
  redirectUri: settings.ZHIHU_OAUTH_REDIRECT_URI,
  accessSecret: settings.ZHIHU_ACCESS_SECRET,
  loginRequired: zhihuLoginRequired,
  cookieSecure: /^(1|true|yes|on)$/i.test(settings.COOKIE_SECURE || '')
});
const openAIProvider = new OpenAIJsonProvider({
  apiKey: settings.OPENAI_API_KEY,
  baseUrl: openAIBaseUrl,
  model: openAIModel,
  reasoningEffort
});
const localLeadDiscoveryAiProvider = new LocalLeadDiscoveryAiProvider();
const leadDiscoveryAiProvider = {
  honorsDiscoverySignal: true,
  async generateJson(request, recordMode, context) {
    const remote = await openAIProvider.generateJson(request, context);
    if (remote != null) {
      recordMode?.('openai');
      return remote;
    }
    recordMode?.(openAIProvider.apiKey ? 'local_fallback' : 'local');
    return localLeadDiscoveryAiProvider.generateJson(request);
  }
};
const leadRunsDirectory = settings.LEAD_DISCOVERY_DATA_DIR
  ? path.resolve(settings.LEAD_DISCOVERY_DATA_DIR)
  : path.join(dataDir, 'lead-discovery', 'runs');
const leadRepository = new JsonLeadRepository({ directory: leadRunsDirectory });
const companyIndexFile = settings.LEAD_DISCOVERY_COMPANY_INDEX_FILE
  ? path.resolve(settings.LEAD_DISCOVERY_COMPANY_INDEX_FILE)
  : settings.LEAD_DISCOVERY_DATA_DIR
    ? path.join(path.resolve(settings.LEAD_DISCOVERY_DATA_DIR), 'company-index.json')
    : path.join(dataDir, 'lead-discovery', 'company-index.json');
const companyIndex = new JsonCompanyIndex({ file: companyIndexFile });
const searchCacheFile = settings.SERPAPI_CACHE_FILE
  ? path.resolve(settings.SERPAPI_CACHE_FILE)
  : settings.LEAD_DISCOVERY_DATA_DIR
    ? path.join(path.resolve(settings.LEAD_DISCOVERY_DATA_DIR), 'search-cache.json')
    : path.join(dataDir, 'lead-discovery', 'search-cache.json');
const defaultSearchCacheTtlMs = settings.RECON_EVIDENCE_FIXTURE === '1' ? 0 : 24 * 60 * 60 * 1000;
const searchCacheTtlMs = settings.SERPAPI_CACHE_TTL_MS === undefined || String(settings.SERPAPI_CACHE_TTL_MS).trim() === ''
  ? defaultSearchCacheTtlMs
  : Math.max(0, Number(settings.SERPAPI_CACHE_TTL_MS) || 0);
const leadSearchProviders = demo ? [demo.searchProvider] : settings.SERPAPI_API_KEY
  ? [new SerpApiSearchProvider({
      apiKey: settings.SERPAPI_API_KEY,
      cacheTtlMs: searchCacheTtlMs,
      cacheFile: searchCacheFile
    })]
  : [];
const searchNotConfigured = initialCapability(false);
const tradeDataProviderName = String(settings.TRADE_DATA_PROVIDER || '').trim().toLowerCase();
const tradeProvider = tradeDataProviderName === 'api'
  ? new ApiTradeDataProvider({
      name: settings.TRADE_DATA_API_NAME || 'configured-trade-data-api',
      endpoint: settings.TRADE_DATA_ENDPOINT,
      apiKey: settings.TRADE_DATA_API_KEY,
      timeoutMs: Number(settings.TRADE_DATA_TIMEOUT_MS) || 15000,
      retry: settings.TRADE_DATA_RETRY === undefined ? 1 : Number(settings.TRADE_DATA_RETRY),
      maxResponseBytes: Number(settings.TRADE_DATA_MAX_RESPONSE_BYTES) || 2 * 1024 * 1024,
      pagination: { maxPages: Number(settings.TRADE_DATA_MAX_PAGES) || 1 }
    })
  : null;
let tradeCapability = initialCapability(tradeProvider?.endpoint && tradeProvider?.apiKey);
const leadTradeDataProviders = tradeProvider ? [{
  name: tradeProvider.name,
  metadata: tradeProvider.metadata,
  honorsDiscoverySignal: true,
  async searchImporters(query, context) {
    try {
      const result = await tradeProvider.searchImporters(query, context);
      if (result.status === 'success') {
        const failure = result.metadata.pageFailure;
        tradeCapability = failure
          ? checkedTradeFailure(failure.code, failure.httpStatus)
          : checkedCapability('ready', result.metadata.httpStatus);
      }
      return result;
    } catch (error) {
      tradeCapability = checkedTradeFailure(error?.code, error?.status);
      throw error;
    }
  }
}] : [];

function checkedTradeFailure(code, httpStatus) {
  const capabilityState = ['TRADE_DATA_TIMEOUT', 'deadline_exceeded'].includes(code) && httpStatus !== 429
    ? 'timeout' : httpFailureState(httpStatus);
  return checkedCapability(capabilityState, httpStatus);
}

const httpPageFetcher = demo?.pageFetcher ?? new HttpPageFetcher({ allowTunFakeIp });
let pageCapability = initialCapability(true);
const pageFetcher = {
  managesPageRequests: true,
  async fetch(url, options) {
    try {
      const page = await httpPageFetcher.fetch(url, options);
      if (page.status < 200 || page.status >= 300) {
        throw Object.assign(new Error('Company page returned an unsuccessful HTTP status'), { status: page.status });
      }
      pageCapability = checkedCapability('ready', page.status);
      return page;
    } catch (error) {
      if (error?.skipped) throw error;
      const httpStatus = Number.isInteger(error?.status) && error.status > 0 ? error.status : null;
      const failedHttpStatus = httpStatus !== null && (httpStatus < 200 || httpStatus >= 300);
      const timedOut = ['ETIMEDOUT', 'deadline_exceeded'].includes(error?.code) || /timed out/i.test(error?.message);
      const capabilityState = failedHttpStatus ? httpFailureState(httpStatus) : timedOut ? 'timeout' : 'error';
      pageCapability = checkedCapability(capabilityState, httpStatus);
      if (failedHttpStatus && error.code !== 'PAGE_REDIRECT_LIMIT') error.message = '企业网页抓取失败（HTTP ' + httpStatus + '）。';
      throw error;
    }
  }
};
const evidenceOrigin = settings.RECON_EVIDENCE_FIXTURE === '1' ? 'fixture' : 'live';
const companyResearch = {
  leadRepository,
  dossierRepository: new JsonDossierRepository({
    directory: settings.COMPANY_RESEARCH_DATA_DIR || path.join(dataDir, 'company-research', 'dossiers')
  }),
  searchProviders: leadSearchProviders,
  pageFetcher,
  evidenceOrigin,
  budgetLimits: {
    maxSearchCalls: numericSetting('COMPANY_RESEARCH_MAX_SEARCH_CALLS'),
    maxPageRequests: numericSetting('COMPANY_RESEARCH_MAX_PAGE_REQUESTS'),
    pageConcurrency: numericSetting('COMPANY_RESEARCH_PAGE_CONCURRENCY'),
    perHostConcurrency: numericSetting('COMPANY_RESEARCH_PER_HOST_CONCURRENCY'),
    activeTimeoutMs: numericSetting('COMPANY_RESEARCH_ACTIVE_TIMEOUT_MS')
  }
};
const companyResearchBatch = {
  ...companyResearch,
  batchRepository: new JsonBatchRepository({
    directory: settings.COMPANY_RESEARCH_BATCH_DATA_DIR || path.join(dataDir, 'company-research', 'batches'), evidenceOrigin
  }),
  batchLimits: {
    maxCompanies: numericSetting('COMPANY_RESEARCH_BATCH_MAX_COMPANIES'),
    maxSearchCalls: numericSetting('COMPANY_RESEARCH_BATCH_MAX_SEARCH_CALLS'),
    maxPageRequests: numericSetting('COMPANY_RESEARCH_BATCH_MAX_PAGE_REQUESTS'),
    activeTimeoutMs: numericSetting('COMPANY_RESEARCH_BATCH_ACTIVE_TIMEOUT_MS')
  }
};
const leadDiscoveryEngine = await createLeadDiscoveryEngine({
  aiProvider: leadDiscoveryAiProvider,
  searchProviders: leadSearchProviders,
  dataProviders: leadTradeDataProviders,
  pageFetcher,
  companyIndex,
  repository: leadRepository,
  evidenceOrigin,
  maxSearchQueries: Number(settings.LEAD_DISCOVERY_MAX_QUERIES) || 12,
  budgetLimits: {
    maxSearchCalls: numericSetting('LEAD_DISCOVERY_MAX_SEARCH_CALLS'),
    maxPageRequests: numericSetting('LEAD_DISCOVERY_MAX_PAGE_REQUESTS'),
    pageConcurrency: numericSetting('LEAD_DISCOVERY_PAGE_CONCURRENCY'),
    perHostConcurrency: numericSetting('LEAD_DISCOVERY_PER_HOST_CONCURRENCY'),
    activeTimeoutMs: numericSetting('LEAD_DISCOVERY_ACTIVE_TIMEOUT_MS')
  }
});

const marketTradeAccess = createMarketTradeAccess(settings);
const marketResearch = {
  countryRegistry: leadDiscoveryEngine.countryRegistry,
  searchProviders: leadSearchProviders,
  pageFetcher: httpPageFetcher,
  aiProvider: openAIProvider,
  evidenceOrigin,
  reportRepository: new JsonMarketReportRepository({
    directory: settings.MARKET_RESEARCH_DATA_DIR || path.join(dataDir, 'market-research', 'reports'), evidenceOrigin
  }),
  budgetLimits: marketBudgetFromEnv(settings)
};

const outreach = {
  reportRepository: marketResearch.reportRepository, leadRepository,
  dossierRepository: companyResearch.dossierRepository, evidenceOrigin
};
const demoInput = { product: '不锈钢厨房水槽', country: 'SA' };
let demoMarketReportId = null;
if (demo) {
  await researchMarket(demoInput, marketResearch);
  const { report } = await researchMarket({ ...demoInput, refresh: true }, marketResearch);
  demoMarketReportId = report.id;
}

function numericSetting(name) {
  const value = settings[name]?.trim();
  return /^\d+$/.test(value || '') ? Number(value) : undefined;
}
const sessions = new Map();
const scrypt = promisify(crypto.scrypt);
const sessionMaxAge = 60 * 60 * 24 * 7;
const maxBodyBytes = 64 * 1024;
const authAttempts = new Map();
const authWindowMs = 60 * 1000;
const authAttemptLimit = 10;
const discoveryAttempts = new Map();
const acquisitionWindowMs = 60 * 1000;
const discoveryAttemptLimit = Math.max(1, Number(settings.LEAD_DISCOVERY_RATE_LIMIT) || 10);
const researchAttempts = new Map();
const researchAttemptLimit = Math.max(1, Number(settings.COMPANY_RESEARCH_RATE_LIMIT) || 10);
const marketAttempts = new Map();
const outreachAttempts = new Map();
const configuredMarketRate = numericSetting('MARKET_RESEARCH_RATE_LIMIT');
const marketAttemptLimit = Number.isSafeInteger(configuredMarketRate) && configuredMarketRate >= 1 ? Math.min(configuredMarketRate, 10) : 10;
const avatarColors = new Set(['peach', 'lime', 'cyan', 'violet', 'rose']);

const catalog = [
  { name: '美妆工具 / 收纳配件', aliases: ['美妆', '化妆', 'lash', 'beauty'] },
  { name: '家居收纳 / 清洁小工具', aliases: ['收纳', '清洁', '家居', 'home'] },
  { name: '宠物非食品用品', aliases: ['宠物', 'pet', '狗', '猫'] },
  { name: '车载配件', aliases: ['车载', '汽车', 'car', '行车'] },
  { name: '个人降温 / 夏季小电器', aliases: ['风扇', '降温', '夏季', 'cooling'] },
  { name: '氛围灯 / 智能香薰', aliases: ['氛围灯', '投影', '香薰', '灯'] },
  { name: '小家电 / 清洁电器', aliases: ['吸尘', '小家电', '清洁电器'] },
  { name: '手机 / 消费电子配件', aliases: ['手机', '充电', '耳机', '电子'] }
];
const researchMarkets = new Set([
  '美国', 'us', 'usa', 'united states', '英国', 'uk', 'united kingdom', '德国', 'de', 'germany',
  '东南亚', 'southeast asia', '欧洲', 'europe', '中东', 'middle east'
]);

function securityHeaders() {
  return {
    'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY'
  };
}

function corsHeaders(req) {
  const origin = req?.headers?.origin;
  const expectedOrigin = req?.headers?.host ? `${req.socket?.encrypted ? 'https' : 'http'}://${req.headers.host}` : '';
  return origin && origin === expectedOrigin ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : {};
}

function json(res, status, payload, extraHeaders = {}, req = null) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'GET,POST,PATCH,OPTIONS',
    ...securityHeaders(),
    ...corsHeaders(req),
    ...extraHeaders
  });
  res.end(JSON.stringify(payload));
}

async function loadUsers() {
  try {
    return JSON.parse(await fs.readFile(usersFile, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    await fs.mkdir(dataDir, { recursive: true });
    await fs.writeFile(usersFile, '[]\n', 'utf8');
    return [];
  }
}

async function saveUsers(users) {
  await fs.mkdir(dataDir, { recursive: true });
  await fs.writeFile(usersFile, `${JSON.stringify(users, null, 2)}\n`, 'utf8');
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = await scrypt(password, salt, 64);
  return `${salt}:${Buffer.from(derived).toString('hex')}`;
}

async function verifyPassword(password, stored) {
  const [salt, hash] = String(stored || '').split(':');
  if (!salt || !hash) return false;
  const derived = Buffer.from(await scrypt(password, salt, 64));
  const expected = Buffer.from(hash, 'hex');
  return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
}

function parseCookies(req) {
  return Object.fromEntries(String(req.headers.cookie || '').split(';').map((part) => part.trim()).filter(Boolean).map((part) => {
    const index = part.indexOf('=');
    return index > 0 ? [decodeURIComponent(part.slice(0, index)), decodeURIComponent(part.slice(index + 1))] : [part, ''];
  }));
}

function publicUser(user) {
  if (!user) return null;
  return { id: user.id, name: user.name, email: user.email, role: user.role, avatarColor: user.avatarColor, createdAt: user.createdAt };
}

async function currentUser(req) {
  const token = parseCookies(req).recon_session;
  const session = token && sessions.get(token);
  if (!session || session.expiresAt < Date.now()) {
    if (token) sessions.delete(token);
    return null;
  }
  return (await loadUsers()).find((user) => user.id === session.userId) || null;
}

function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, { userId, expiresAt: Date.now() + sessionMaxAge * 1000 });
  return token;
}

function sessionCookie(token, maxAge = sessionMaxAge) {
  const secure = settings.NODE_ENV === 'production' || settings.COOKIE_SECURE === 'true' ? '; Secure' : '';
  return `recon_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure}`;
}

setInterval(() => {
  const now = Date.now();
  for (const [token, session] of sessions) if (session.expiresAt < now) sessions.delete(token);
  for (const [key, attempt] of authAttempts) if (attempt.resetAt < now) authAttempts.delete(key);
  for (const attempts of [discoveryAttempts, researchAttempts, marketAttempts]) {
    for (const [key, attempt] of attempts) if (attempt.resetAt < now) attempts.delete(key);
  }
}, 60 * 60 * 1000).unref();

function allowAuthAttempt(req) {
  const key = `${req.url}:${req.socket.remoteAddress || 'unknown'}`;
  const now = Date.now();
  const current = authAttempts.get(key);
  if (!current || current.resetAt <= now) {
    authAttempts.set(key, { count: 1, resetAt: now + authWindowMs });
    return true;
  }
  current.count += 1;
  return current.count <= authAttemptLimit;
}

function allowDiscoveryAttempt(req) {
  return allowAcquisitionAttempt(req, discoveryAttempts, discoveryAttemptLimit);
}

function allowResearchAttempt(req) {
  return allowAcquisitionAttempt(req, researchAttempts, researchAttemptLimit);
}

function allowAcquisitionAttempt(req, attempts, limit) {
  const key = req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const current = attempts.get(key);
  if (!current || current.resetAt <= now) {
    attempts.set(key, { count: 1, resetAt: now + acquisitionWindowMs });
    return true;
  }
  current.count += 1;
  return current.count <= limit;
}

function validateProfile(input) {
  const name = normalizeText(input.name, '');
  const role = normalizeText(input.role, 'Growth operator');
  const avatarColor = avatarColors.has(input.avatarColor) ? input.avatarColor : 'peach';
  if (name.length < 2 || name.length > 40) throw new Error('姓名需要 2–40 个字符');
  if (role.length > 50) throw new Error('职位名称不能超过 50 个字符');
  return { name, role, avatarColor };
}

function normalizeText(value, fallback) {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}

function limitedText(value, fallback, maxLength, fieldName) {
  const result = normalizeText(value, fallback).replace(/[\u0000-\u001f\u007f]/g, ' ');
  if (result.length > maxLength) throw new Error(`${fieldName} is too long`);
  return result;
}

function chooseCategory(product) {
  const query = product.toLowerCase();
  return catalog.find((item) => item.aliases.some((alias) => query.includes(alias))) || catalog[1];
}

const keywordCatalog = {
  '美妆工具 / 收纳配件': {
    primaryKeywords: ['beauty tools', 'makeup accessories', 'cosmetic organizer'],
    longTailKeywords: ['professional makeup tool set', 'portable cosmetic organizer', 'private label beauty accessories'],
    buyerIntentKeywords: ['beauty tools wholesale', 'makeup accessories importer', 'cosmetic organizer supplier'],
    hsCodes: [
      { code: '960329', description: 'Shaving, hair, nail, eyelash and other toilet brushes', confidence: 0.65 },
      { code: '392490', description: 'Other household and toilet articles of plastics', confidence: 0.45 }
    ]
  },
  '家居收纳 / 清洁小工具': {
    primaryKeywords: ['home organization products', 'storage organizer', 'household cleaning tools'],
    longTailKeywords: ['space saving home organizers', 'foldable storage bins with lids', 'multi purpose household cleaning tools'],
    buyerIntentKeywords: ['home organization products wholesale', 'storage organizer importer', 'household cleaning tools supplier'],
    hsCodes: [
      { code: '392490', description: 'Other household articles of plastics', confidence: 0.75 },
      { code: '630790', description: 'Other made-up textile articles', confidence: 0.45 }
    ]
  },
  '宠物非食品用品': {
    primaryKeywords: ['pet accessories', 'pet travel products', 'pet grooming supplies'],
    longTailKeywords: ['portable pet travel water bottle', 'private label pet accessories', 'pet grooming tools for dogs'],
    buyerIntentKeywords: ['pet accessories wholesale', 'pet products importer', 'pet supplies distributor'],
    hsCodes: [
      { code: '420100', description: 'Saddlery and harness for animals, including leads and collars', confidence: 0.65 },
      { code: '392690', description: 'Other articles of plastics', confidence: 0.4 }
    ]
  },
  '车载配件': {
    primaryKeywords: ['car accessories', 'automotive interior accessories', 'vehicle organizers'],
    longTailKeywords: ['car seat storage organizer', 'automotive interior convenience accessories', 'private label car accessories'],
    buyerIntentKeywords: ['car accessories wholesale', 'automotive accessories importer', 'vehicle accessories distributor'],
    hsCodes: [{ code: '870899', description: 'Other parts and accessories of motor vehicles', confidence: 0.6 }]
  },
  '个人降温 / 夏季小电器': {
    primaryKeywords: ['portable cooling products', 'personal fan', 'mini electric fan'],
    longTailKeywords: ['rechargeable handheld personal fan', 'portable neck fan wholesale', 'USB mini fan private label'],
    buyerIntentKeywords: ['portable fan wholesale', 'personal cooling products importer', 'mini fan supplier'],
    hsCodes: [{ code: '841451', description: 'Table, floor, wall, window, ceiling or roof fans', confidence: 0.8 }]
  },
  '氛围灯 / 智能香薰': {
    primaryKeywords: ['ambient lighting', 'decorative LED lamp', 'smart aroma diffuser'],
    longTailKeywords: ['USB rechargeable ambient lamp', 'smart essential oil diffuser', 'private label mood lighting'],
    buyerIntentKeywords: ['ambient lighting wholesale', 'LED lamp importer', 'aroma diffuser distributor'],
    hsCodes: [
      { code: '940521', description: 'Electric table, desk, bedside or floor-standing lamps', confidence: 0.7 },
      { code: '850980', description: 'Other electro-mechanical domestic appliances', confidence: 0.45 }
    ]
  },
  '小家电 / 清洁电器': {
    primaryKeywords: ['small home appliances', 'household cleaning appliances', 'portable vacuum cleaner'],
    longTailKeywords: ['cordless handheld vacuum cleaner', 'compact home cleaning appliance', 'private label small appliances'],
    buyerIntentKeywords: ['small appliances wholesale', 'vacuum cleaner importer', 'home appliance distributor'],
    hsCodes: [{ code: '850811', description: 'Vacuum cleaners with self-contained electric motor', confidence: 0.8 }]
  },
  '手机 / 消费电子配件': {
    primaryKeywords: ['mobile phone accessories', 'consumer electronics accessories', 'charging accessories'],
    longTailKeywords: ['fast charging mobile accessories', 'private label phone accessories', 'portable consumer electronics accessories'],
    buyerIntentKeywords: ['phone accessories wholesale', 'electronics accessories importer', 'charging accessories supplier'],
    hsCodes: [{ code: '851779', description: 'Other parts of telephone sets and communication apparatus', confidence: 0.55 }]
  }
};

function generateKeywordPlan(input) {
  const product = normalizeText(input.product, '家居收纳 / 清洁小工具');
  const category = chooseCategory(product);
  const template = keywordCatalog[category.name] || keywordCatalog['家居收纳 / 清洁小工具'];
  return normalizeKeywordPlan({
    productName: product,
    ...template,
    rationale: 'HS codes are candidates based on the broad product category. Verify material, function and destination-country tariff rules before customs declaration.'
  });
}

function generateResearch(input) {
  const topic = limitedText(input.topic, '', 200, 'topic');
  const market = limitedText(input.market, '', 80, 'market');
  const horizon = limitedText(input.horizon, '', 80, 'horizon');
  const reasons = [];
  if (!market) {
    reasons.push({ code: 'MARKET_REQUIRED', message: '请输入目标市场。' });
  } else if (!researchMarkets.has(market.toLowerCase())) {
    reasons.push({ code: 'MARKET_UNSUPPORTED', message: '当前不支持调研该市场。' });
  } else {
    if (!topic) reasons.push({ code: 'MARKET_TOPIC_REQUIRED', message: '请输入调研主题。' });
    reasons.push({ code: 'MARKET_EVIDENCE_UNAVAILABLE', message: '市场资料来源尚未接入，暂时无法形成市场结论。' });
  }
  return normalizeResearchReport({
    title: [topic, market, '市场调研'].filter(Boolean).join(' · '),
    meta: horizon,
    market,
    resultStatus: 'unavailable',
    reasons
  });
}

async function readBody(req) {
  const declaredLength = Number(req.headers['content-length'] || 0);
  if (declaredLength > maxBodyBytes) throw Object.assign(new Error('Request body too large'), { statusCode: 413 });
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBodyBytes) throw Object.assign(new Error('Request body too large'), { statusCode: 413 });
    chunks.push(chunk);
  }
  const body = Buffer.concat(chunks).toString('utf8');
  return body ? JSON.parse(body) : {};
}

async function serveStatic(req, res) {
  let requestPath;
  try {
    requestPath = decodeURIComponent(req.url.split('?')[0]);
  } catch {
    return json(res, 400, { error: 'Bad request' }, {}, req);
  }
  const relative = requestPath === '/' ? 'index.html' : requestPath.replace(/^\/+/, '');
  const filePath = path.resolve(publicDir, relative);
  const relativePath = path.relative(publicDir, filePath);
  if (relativePath.startsWith('..') || path.isAbsolute(relativePath)) return json(res, 403, { error: 'Forbidden' }, {}, req);
  try {
    const content = await fs.readFile(filePath);
    const ext = path.extname(filePath);
    const type = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml' }[ext] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache', ...securityHeaders() });
    res.end(content);
  } catch {
    if (requestPath !== '/') return serveStatic({ ...req, url: '/' }, res);
    json(res, 404, { error: 'Not found' }, {}, req);
  }
}

async function handleRequest(req, res) {
  if (req.method === 'OPTIONS') return json(res, 204, {}, {}, req);
  const zhihuOAuthHandled = await handleZhihuOAuthRoute(req, res, { oauth: zhihuOAuth, sendJson: json });
  if (zhihuOAuthHandled !== false) return zhihuOAuthHandled;
  if (req.method === 'GET' && req.url === '/api/auth/me') {
    return json(res, 200, { ok: true, user: publicUser(await currentUser(req)) });
  }
  if (req.method === 'POST' && req.url === '/api/auth/register') {
    if (!allowAuthAttempt(req)) return json(res, 429, { ok: false, error: 'Too many authentication attempts' }, { 'Retry-After': '60' }, req);
    try {
      const input = await readBody(req);
      const email = normalizeText(input.email, '').toLowerCase();
      const password = String(input.password || '');
      const profile = validateProfile(input);
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json(res, 400, { ok: false, error: '请输入有效邮箱' });
      if (password.length < 8 || password.length > 128) return json(res, 400, { ok: false, error: '密码需要 8–128 个字符' });
      const users = await loadUsers();
      if (users.some((user) => user.email === email)) return json(res, 409, { ok: false, error: '该邮箱已经注册' });
      const user = { id: crypto.randomUUID(), email, passwordHash: await hashPassword(password), ...profile, createdAt: new Date().toISOString() };
      users.push(user);
      await saveUsers(users);
      const token = createSession(user.id);
      return json(res, 201, { ok: true, user: publicUser(user) }, { 'Set-Cookie': sessionCookie(token) });
    } catch (error) {
      return json(res, error.statusCode || 400, { ok: false, error: error.message });
    }
  }
  if (req.method === 'POST' && req.url === '/api/auth/login') {
    if (!allowAuthAttempt(req)) return json(res, 429, { ok: false, error: 'Too many authentication attempts' }, { 'Retry-After': '60' }, req);
    try {
      const input = await readBody(req);
      const email = normalizeText(input.email, '').toLowerCase();
      const users = await loadUsers();
      const user = users.find((candidate) => candidate.email === email);
      if (!user || !(await verifyPassword(String(input.password || ''), user.passwordHash))) return json(res, 401, { ok: false, error: '邮箱或密码不正确' });
      const token = createSession(user.id);
      return json(res, 200, { ok: true, user: publicUser(user) }, { 'Set-Cookie': sessionCookie(token) });
    } catch (error) {
      return json(res, error.statusCode || 400, { ok: false, error: error.message });
    }
  }
  if (req.method === 'POST' && req.url === '/api/auth/logout') {
    const token = parseCookies(req).recon_session;
    if (token) sessions.delete(token);
    return json(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', 0) });
  }
  if (req.method === 'PATCH' && req.url === '/api/profile') {
    try {
      const activeUser = await currentUser(req);
      if (!activeUser) return json(res, 401, { ok: false, error: '请先登录' });
      const profile = validateProfile(await readBody(req));
      const users = await loadUsers();
      const index = users.findIndex((user) => user.id === activeUser.id);
      if (index < 0) return json(res, 404, { ok: false, error: '账户不存在' });
      users[index] = { ...users[index], ...profile, updatedAt: new Date().toISOString() };
      await saveUsers(users);
      return json(res, 200, { ok: true, user: publicUser(users[index]) });
    } catch (error) {
      return json(res, error.statusCode || 400, { ok: false, error: error.message });
    }
  }
  if (Number(req.headers['content-length'] || 0) > maxBodyBytes) return json(res, 413, { ok: false, error: 'Request body too large' }, {}, req);
  if (enforceZhihuOAuthGate(req, res, { oauth: zhihuOAuth, sendJson: json })) return;
  const tradeHandled = await handleMarketTradeRoute(req, res, {
    reportRepository: marketResearch.reportRepository, access: marketTradeAccess,
    loadInternal: loadInternalTradeProjection, sendJson: json
  });
  if (tradeHandled !== false) return tradeHandled;
  const marketHandled = await handleMarketResearchRoute(req, res, {
    readBody, sendJson: json, research: marketResearch,
    allowMarketAttempt: (request) => allowAcquisitionAttempt(request, marketAttempts, marketAttemptLimit)
  });
  if (marketHandled !== false) return marketHandled;
  const outreachHandled = await handleOutreachRoute(req, res, {
    ...outreach, readBody, sendJson: json,
    allowDraftAttempt: (request) => allowAcquisitionAttempt(request, outreachAttempts, 10)
  });
  if (outreachHandled !== false) return outreachHandled;
  const batchHandled = await handleCompanyResearchBatchRoute(req, res, {
    readBody, sendJson: json, allowResearchAttempt, research: companyResearchBatch
  });
  if (batchHandled !== false) return batchHandled;
  const companyResearchHandled = await handleCompanyResearchRoute(req, res, {
    readBody, sendJson: json, allowResearchAttempt, research: companyResearch
  });
  if (companyResearchHandled !== false) return companyResearchHandled;
  try {
    const leadDiscoveryHandled = await handleLeadDiscoveryRoute(req, res, {
      engine: leadDiscoveryEngine,
      repository: leadRepository,
      marketReportRepository: marketResearch.reportRepository,
      evidenceOrigin,
      readBody,
      sendJson: json,
      getCurrentUser: currentUser,
      allowDiscoveryAttempt
    });
    if (leadDiscoveryHandled !== false) return leadDiscoveryHandled;
  } catch (error) {
    return json(res, error.statusCode || 400, { ok: false, error: error.message }, {}, req);
  }
  if (req.url === '/api/health') return json(res, 200, {
    ok: true,
    mode: demo ? 'fixture' : settings.OPENAI_API_KEY ? 'openai' : 'local',
    ...(demo && { demoMode: true, demoMarketReportId }),
    model: settings.OPENAI_API_KEY ? openAIModel : null,
    provider: openAIProvider.status,
    capabilities: {
      model: openAIProvider.status,
      search: leadSearchProviders[0]?.status || searchNotConfigured,
      pageFetch: pageCapability,
      tradeData: tradeCapability
    },
    leadDiscovery: {
      searchProviders: leadSearchProviders.map((provider) => provider.name),
      allowTunFakeIp,
      companyIndex: true,
      countries: leadDiscoveryEngine.countryRegistry.list().map((country) => country.country)
    },
    oauth: zhihuOAuth ? { provider: 'zhihu', ...zhihuOAuth.summary() } : null,
    now: new Date().toISOString()
  });
  if (req.method === 'POST' && req.url === '/api/keyword-plan') {
    try {
      const input = await readBody(req);
      if (!normalizeText(input.product, '')) return json(res, 400, { ok: false, error: '请先输入产品或品线' });
      const modelResult = normalizeKeywordPlan(await openAIProvider.generateJson({
        task: 'legacy_keyword_plan', input, accepts: normalizeKeywordPlan
      }));
      return json(res, 200, { ok: true, mode: modelResult ? 'openai' : 'local', plan: modelResult || generateKeywordPlan(input) });
    } catch (error) {
      return json(res, error.statusCode || 400, { ok: false, error: error.message });
    }
  }
  if (req.method === 'POST' && req.url === '/api/prospects') {
    return json(res, 410, { ok: false, error: 'Use /api/lead-discovery; legacy fabricated prospect generation is disabled.' });
  }
  if (req.method === 'POST' && req.url === '/api/prospect-details') {
    try {
      const input = await readBody(req);
      if (!normalizeText(input.name, '')) return json(res, 400, { ok: false, error: '缺少公司名称' });
      const details = normalizeProspectDetails({
        ...input,
        phone: undefined,
        contactStatus: '',
        signal: normalizeText(input.signal, '经营范围待复核'),
        reason: normalizeText(input.reason, '匹配依据待复核'),
        nextAction: normalizeText(input.nextAction, '复核公开企业资料'),
        sourceNotes: '资料来自本次请求，联系方式待复核。'
      });
      if (!details) return json(res, 400, { ok: false, error: '缺少公司名称' });
      const score = input.fitScore ?? input.score;
      const hasScore = (typeof score === 'number' || typeof score === 'string')
        && String(score).trim() && Number.isFinite(Number(score));
      details.fitScore = hasScore ? details.fitScore : null;
      details.phone = input.phone;
      return json(res, 200, { ok: true, mode: 'local', details });
    } catch (error) {
      return json(res, error.statusCode || 400, { ok: false, error: error.message });
    }
  }
  if (req.method === 'POST' && req.url === '/api/research') {
    try {
      const input = await readBody(req);
      return json(res, 200, { ok: true, mode: 'local', report: generateResearch(input) });
    } catch (error) {
      return json(res, error.statusCode || 400, { ok: false, error: error.message });
    }
  }
  if (req.url.startsWith('/api/')) return json(res, 404, { ok: false, error: 'API endpoint not found' }, {}, req);
  if (!['GET', 'HEAD'].includes(req.method)) return json(res, 405, { ok: false, error: 'Method not allowed' }, { Allow: 'GET, HEAD' }, req);
  return serveStatic(req, res);
}

const server = http.createServer((req, res) => {
  Promise.resolve(handleRequest(req, res)).catch((error) => {
    console.error('Request failed:', error);
    if (!res.headersSent) json(res, error?.statusCode || 400, { ok: false, error: error?.statusCode === 413 ? 'Request body too large' : 'Bad request' }, {}, req);
    else res.destroy();
  });
});

server.listen({ port, ...(demo || marketTradeAccess || settings.RECON_OUTREACH_MODEL_ENABLED === '1' ? { host: '127.0.0.1' } : {}) }, () => {
  console.log(`Recon AI running at http://localhost:${server.address().port}`);
  if (demo) console.log('Fixture demo: http://127.0.0.1:' + server.address().port + '/?marketReport=' + demoMarketReportId + '#research');
  else console.log(settings.OPENAI_API_KEY ? 'Remote model configured; awaiting first call' : 'Local inference rules enabled');
});
