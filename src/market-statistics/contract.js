import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

const origin = 'https://comtradeapi.un.org';
const reporters = Object.freeze({ VN: '704', SA: '682' });
const paths = Object.freeze({
  availability: '/data/v1/getDA/C/A/HS',
  statistics: '/data/v1/get/C/A/HS',
  metadata: '/data/v1/getMetadata/C/A/HS'
});
export const maxRecords = 10;
export const maxPartnerRecords = 500;
export const annualYears = Object.freeze([2022, 2023, 2024]);
export const annualQuerySchema = 'market-trade-query-v2';
export const requestTimeoutMs = 15000;
export const subscriptionHeader = 'Ocp-Apim-Subscription-Key';
export const scope = Object.freeze({
  targetProduct: '不锈钢厨房水槽',
  code: '732410',
  level: 6,
  label: '不锈钢水槽及洗面盆',
  scopeRelation: 'broader',
  reviewStatus: 'pending',
  classificationEvidence: Object.freeze([
    'https://unstats.un.org/unsd/classifications/Econ/Structure/Detail/EN/2089/732410',
    'https://www.wcoomd.org/-/media/wco/public/global/pdf/topics/nomenclature/instruments-and-tools/hs-nomenclature-2022/2022/1573_2022e.pdf?la=en#page=6'
  ])
});
const dataset = Object.freeze({
  datasetId: 'un-comtrade:final:goods:annual:hs-as-reported',
  publisher: 'United Nations Statistics Division',
  originalPublisherRole: 'national_reporting_authority',
  distributionProvider: 'UN Comtrade',
  tier: 'registered_basic',
  credential: 'UN_COMTRADE_API_KEY',
  profileVersion: 'un-comtrade-annual-hs-v1',
  datasetUrl: 'https://comtrade.un.org/en/trade-statistics',
  metadataUrl: 'https://comtrade.un.org/en/publication-notes',
  countries: Object.freeze(Object.keys(reporters)),
  year: 2024,
  scope,
  currency: 'USD',
  paths
});

export function describeDataset() {
  return structuredClone(dataset);
}

export function createTradeQuery({ country, partner } = {}) {
  if (!Object.hasOwn(reporters, country) || !['0', '156', undefined].includes(partner)) {
    throw new TypeError('Unsupported trade query');
  }
  return {
    schemaVersion: 'market-trade-query-v1',
    country, reporterCode: reporters[country], partnerCode: partner ?? null,
    period: '2024', typeCode: 'C', freqCode: 'A', classificationSearchCode: 'HS',
    cmdCode: scope.code, flowCode: 'M', partner2Code: '0', customsCode: 'C00', motCode: '0'
  };
}


export function createAnnualTradeQuery({ country = 'SA', year, mode = null, partners } = {}) {
  if (country !== 'SA' || !annualYears.includes(year) || ![null, 'world', 'explicit', 'all_detail'].includes(mode) ||
    (mode === 'all_detail' && year !== 2024)) throw new TypeError('Unsupported Saudi annual query');
  if (mode === 'explicit' ? !Array.isArray(partners) || partners.length < 1 || partners.length > 2 ||
      new Set(partners).size !== partners.length || partners.some((code) => !['0', '156'].includes(code))
    : partners !== undefined) throw new TypeError('Unsupported annual partner selection');
  const partnerCodes = mode === 'world' ? ['0'] : mode === 'explicit' ? [...partners].sort() : [];
  return {
    ...createTradeQuery({ country: 'SA' }), schemaVersion: annualQuerySchema, period: String(year),
    partnerCode: mode === 'all_detail' ? 'all' : partnerCodes.join(',') || null, partnerMode: mode, partnerCodes
  };
}

export function buildTradeRequest(kind, query) {
  if (!Object.hasOwn(paths, kind)) throw new TypeError('Unsupported trade operation');
  const annual = query?.schemaVersion === annualQuerySchema;
  const canonical = annual ? createAnnualTradeQuery({ year: Number(query.period), mode: query.partnerMode,
    partners: query.partnerMode === 'explicit' ? query.partnerCodes : undefined }) :
    createTradeQuery({ country: query?.country, partner: query?.partnerCode ?? undefined });
  if (kind === 'statistics' ? canonical.partnerCode === null : canonical.partnerCode !== null) {
    throw new TypeError('Missing or unexpected trade partner');
  }
  if (kind === 'metadata' && canonical.country !== 'SA') throw new TypeError('Unsupported publication scope');
  // Match the exact canonical object, independent of caller field insertion order.
  if (!isDeepStrictEqual(query, canonical)) {
    throw new TypeError('Invalid trade query scope');
  }
  const { period, reporterCode, partnerCode, cmdCode, flowCode, partner2Code, customsCode, motCode } = canonical;
  const params = kind !== 'statistics' ? { period, reporterCode } : {
    period, reporterCode, partnerCode, cmdCode, flowCode, partner2Code, customsCode, motCode,
    breakdownMode: 'plus', includeDesc: 'true', maxRecords: String(canonical.partnerMode === 'all_detail' ? maxPartnerRecords : maxRecords)
  };
  const url = origin + paths[kind] + '?' + new URLSearchParams(params).toString();
  return { kind, method: 'GET', url, params, query: canonical, queryHash: digest(url) };
}

export function configState(key = process.env.UN_COMTRADE_API_KEY) {
  if (key == null || key === '') return 'not_configured';
  return typeof key === 'string' && /^[A-Za-z0-9._~-]{8,256}$/.test(key) && !/[\r\n]/.test(key)
    ? 'configured_untested' : 'invalid_configuration';
}

export function createTradeUsagePolicy({ retainRecords = false, retainRawResponse = false, cache = false } = {}) {
  return Object.freeze({
    version: 'un-comtrade-internal-v1',
    termsUrl: 'https://uncomtrade.org/docs/policy-on-comtrade-data-use/',
    request: 'conditional',
    internalResearch: true,
    recordRetention: retainRecords === true,
    rawResponseRetention: retainRawResponse === true,
    cache: retainRecords === true && cache === true,
    derivativeAnalysis: 'internal_only',
    publicDisplay: false,
    userExport: false,
    commercialRedistribution: false
  });
}

export function permits(policy, use) {
  if (policy?.version !== 'un-comtrade-internal-v1' || policy.internalResearch !== true) return false;
  switch (use) {
    case 'request': return policy.request === 'conditional';
    case 'internalResearch': return true;
    case 'derivativeAnalysis': return policy.derivativeAnalysis === 'internal_only';
    case 'recordRetention':
    case 'rawResponseRetention': return policy[use] === true;
    case 'cache': return policy.cache === true && policy.recordRetention === true;
    default: return false;
  }
}

export function digest(value) {
  return createHash('sha256').update(typeof value === 'string' || value instanceof Uint8Array ? value : JSON.stringify(value))
    .digest('hex');
}
