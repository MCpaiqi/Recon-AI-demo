import { Readable } from 'node:stream';
import { createTradeQuery, createTradeUsagePolicy } from '../../src/market-statistics/contract.js';
import { UnComtradeProvider } from '../../src/market-statistics/providers/un-comtrade-provider.js';

export const key = 'fixture-key-for-in-memory-tests';
export const syntheticRelease = '2025-07-01T10:11:12.123';
export const stats = (partner = '0', country = 'VN') => createTradeQuery({ country, partner });
export const availability = (country = 'VN') => createTradeQuery({ country });
export const usagePolicy = createTradeUsagePolicy({ retainRecords: true, retainRawResponse: true, cache: true });
export const operation = (options = {}) => ({
  usagePolicy, authorized: true, reserve: async () => true, ...options
});
export const envelope = (rows, extra = {}) => JSON.stringify({ count: rows.length, error: '', data: rows, ...extra });
const release = {
  reporterCode: 704, period: 2024, typeCode: 'C', freqCode: 'A', classificationCode: 'H6',
  classificationSearchCode: 'HS', isOriginalClassification: true, datasetCode: '20842202201202100',
  datasetChecksum: 1234567, lastReleased: syntheticRelease
};
export const availabilityBody = envelope([{ ...release, totalRecords: 32_192 }]);
export const notesBody = Buffer.from(envelope([{ datasetCode: release.datasetCode, notes: [{
  ...release, publicationDate: syntheticRelease, importPartnerCountry: 'Origin', tradeSystem: 'General', importValuation: 'CIF'
}] }]));
export const syntheticRow = (partner = 0, amount = 1000, override = {}) => ({
  ...release, partnerCode: partner, partner2Code: 0, flowCode: 'M', cmdCode: '732410',
  customsCode: 'C00', motCode: 0, mosCode: '0', aggrLevel: 6, isReported: true, isAggregate: false,
  cifvalue: amount, primaryValue: amount, fobvalue: null, qty: 0, qtyUnitCode: -1, altQty: '1.25e2', altQtyUnitCode: 5,
  netWgt: '33.00', grossWgt: '', isNetWgtEstimated: true, isQtyEstimated: false, ...override
});

export function reply(body, statusCode = 200, headers = {}) {
  return Object.assign(Readable.from([Buffer.from(body)]), {
    statusCode, headers: { 'content-type': 'application/json', ...headers }
  });
}

export async function runFixture(bodies, settings = {}) {
  const requests = [];
  const fixtureOperation = operation({ publicationNotes: notesBody, ...settings });
  const provider = new UnComtradeProvider({
    apiKey: key, transport: async (request) => {
      requests.push(request);
      const body = bodies.shift();
      return typeof body === 'string' ? reply(body) : body;
    }
  });
  const catalog = await provider.fetchAvailability(availability(), fixtureOperation);
  return { provider, fixtureOperation, catalog, requests };
}
