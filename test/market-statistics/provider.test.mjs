import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { request as httpRequest } from 'node:http';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { buildTradeRequest, createTradeQuery, subscriptionHeader } from '../../src/market-statistics/contract.js';
import { calculateTradeMetrics } from '../../src/market-statistics/metrics.js';
import { UnComtradeProvider } from '../../src/market-statistics/providers/un-comtrade-provider.js';
import { requestTradeData } from '../../src/market-statistics/transport.js';

import { availability, availabilityBody, envelope, key, operation, reply, runFixture, stats, syntheticRow, usagePolicy } from './fixture.mjs';

test('fixed registered data paths, aggregation, subscription header and reservation ordering', async () => {
  const calls = [];
  const provider = new UnComtradeProvider({ apiKey: key, transport: async (request) => {
    calls.push(request);
    return reply(availabilityBody);
  } });
  const result = await provider.fetchAvailability(availability(), operation({ reserve: async (request) => {
    assert.equal(calls.length, 0);
    assert.doesNotMatch(request.url, new RegExp(key));
    calls.push('reservation');
    return true;
  } }));
  assert.equal(result.acquisitionStatus, 'ok');
  assert.equal(result.availabilityVerification, 'available');
  assert.equal(result.release.datasetRows, '32192');
  assert.equal(result.release.datasetCode, '20842202201202100');
  assert.equal(result.coverage.declaredPartitionRows, null);
  assert.deepEqual(provider.describeDataset().countries, ['VN', 'SA']);
  assert.equal(calls[1].url, 'https://comtradeapi.un.org/data/v1/getDA/C/A/HS?period=2024&reporterCode=704');
  assert.equal(calls[1].method, 'GET');
  assert.equal(calls[1].headers[subscriptionHeader], key);
  assert.doesNotMatch(JSON.stringify(result), new RegExp(key));
  const request = buildTradeRequest('statistics', stats('156', 'SA'));
  assert.deepEqual(request.params, {
    period: '2024', reporterCode: '682', partnerCode: '156', cmdCode: '732410', flowCode: 'M',
    partner2Code: '0', customsCode: 'C00', motCode: '0', breakdownMode: 'plus', includeDesc: 'true', maxRecords: '10'
  });
  assert.throws(() => createTradeQuery({ country: 'US', partner: '0' }), /Unsupported/);
});

test('no key, invalid key, modified scope, unapproved or exhausted budget cannot start transport', async () => {
  const never = () => assert.fail('transport should have no calls');
  for (const [apiKey, status] of [[null, 'not_configured'], ['test\r\nkey', 'invalid_configuration']]) {
    const provider = new UnComtradeProvider({ apiKey, transport: never });
    assert.equal((await provider.fetchStatistics(stats(), operation())).acquisitionStatus, status);
  }
  const provider = new UnComtradeProvider({ apiKey: key, transport: never });
  assert.equal((await provider.fetchStatistics({ ...stats(), period: '2025' }, operation())).acquisitionStatus, 'invalid_query');
  assert.equal((await provider.fetchStatistics({ ...stats(), url: 'https://example.invalid' }, operation())).acquisitionStatus, 'invalid_query');
  assert.equal((await provider.fetchStatistics(stats())).acquisitionStatus, 'policy_blocked');
  assert.equal((await provider.fetchStatistics(stats(), operation({ reserve: async () => false }))).transportAttempts, 0);
  const failed = await provider.fetchStatistics(stats(), operation({ reserve: async () => { throw new Error(key); } }));
  assert.equal(failed.acquisitionStatus, 'reservation_failed');
  assert.doesNotMatch(JSON.stringify(failed), new RegExp(key));
  const production = new UnComtradeProvider({ apiKey: key });
  assert.equal((await production.fetchStatistics(stats(), operation())).acquisitionStatus, 'policy_blocked');
  await assert.rejects(requestTradeData({ url: 'https://example.invalid/data/v1/get/C/A/HS', method: 'GET' }), { code: 'security_blocked' });
  await assert.rejects(requestTradeData({ url: 'https://comtradeapi.un.org/public/v1/preview/C/A/HS', method: 'GET' }), { code: 'security_blocked' });
});

test('accurate positive fixture, original numeric literals, origin, field evidence and quality flags', async () => {
  const { provider, fixtureOperation } = await runFixture([
    availabilityBody,
    envelope([syntheticRow()]).replace('"cifvalue":1000', '"cifvalue":1000.00'),
    envelope([syntheticRow(156, 250)])
  ]);
  const world = await provider.fetchStatistics(stats(), fixtureOperation);
  const china = await provider.fetchStatistics(stats('156'), fixtureOperation);
  assert.equal(world.availabilityVerification, 'available');
  assert.equal(world.recordVerification, 'verified');
  assert.equal(world.partitionCoverage, 'unknown');
  const row = world.statistics[0];
  assert.equal(row.scope.scopeRelation, 'broader');
  assert.equal(row.scope.classificationVersion, 'HS 2022');
  assert.equal(row.measures.cifvalue.rawLiteral, '1000.00');
  assert.equal(row.measures.cifvalue.value, '1000');
  assert.equal(row.measures.fobvalue.availability, 'missing');
  assert.equal(row.measures.qty.availability, 'unknown');
  assert.equal(row.measures.grossWgt.rawLiteral, '');
  assert.equal(row.measures.altQty.value, '125');
  assert.equal(row.measures.netWgt.estimated, 'yes');
  assert.equal(row.dimensions.partnerRole, 'origin');
  assert.equal(row.dimensions.tradeSystem, 'general');
  assert.ok(row.candidateReleaseEvidenceId);
  assert.ok(row.publicationNotesEvidenceId);
  const metrics = calculateTradeMetrics({ country: 'VN', results: [world, china], policy: usagePolicy });
  assert.equal(metrics.annualImport.amount.value, '1000');
  assert.equal(metrics.chinaShare.value, '25.00');
  assert.equal(metrics.chinaShare.partitionCoverage, 'unknown');
  assert.equal(metrics.chinaShare.numerator.evidenceId, china.statistics[0].measures.cifvalue.evidenceId);
  assert.equal(metrics.chinaShare.denominator.location, '/data/0/cifvalue');
  assert.equal(metrics.chinaShare.evidenceOrigin, 'fixture');
});

for (const [field, value] of [
  ['reporterCode', 682], ['partnerCode', 156], ['cmdCode', '732411'], ['period', 2023],
  ['freqCode', 'M'], ['flowCode', 'X'], ['aggrLevel', 4], ['partner2Code', 156],
  ['customsCode', 'C01'], ['motCode', 1000], ['mosCode', '2'], ['isMirror', true],
  ['refYear', 2023], ['isOriginalClassification', false]
]) {
  test('rejects wrong actual row dimension ' + field, async () => {
    const { provider, fixtureOperation } = await runFixture([availabilityBody, envelope([syntheticRow(0, 1000, { [field]: value })])]);
    const result = await provider.fetchStatistics(stats(), fixtureOperation);
    assert.equal(result.statistics[0].verification, 'rejected');
    assert.equal(result.directSliceUsable, false);
  });
}

test('keeps missing, null, negative, invalid and suppressed distinct, with confirmed monetary zero only', async () => {
  const { provider, fixtureOperation } = await runFixture([
    availabilityBody,
    envelope([syntheticRow(0, 0, { grossWgt: '-7', netWgt: 'nan', altQty: undefined, qty: 0 })]),
    envelope([syntheticRow(0, 1, { isSuppressed: true })]),
    envelope([syntheticRow(0, 1, { cifvalue: 0, fobvalue: 1 })])
  ]);
  const zero = (await provider.fetchStatistics(stats(), fixtureOperation)).statistics[0].measures;
  assert.equal(zero.cifvalue.availability, 'confirmed_zero');
  assert.equal(zero.qty.availability, 'unknown');
  assert.equal(zero.grossWgt.availability, 'invalid');
  assert.equal(zero.netWgt.availability, 'invalid');
  assert.equal(zero.fobvalue.rawType, 'null');
  assert.equal(zero.altQty.rawType, 'absent');
  const hidden = (await provider.fetchStatistics(stats(), fixtureOperation)).statistics[0].measures;
  assert.equal(hidden.cifvalue.availability, 'suppressed');
  assert.equal(hidden.cifvalue.value, null);
  const alternative = (await provider.fetchStatistics(stats(), fixtureOperation)).statistics[0].measures;
  assert.equal(alternative.cifvalue.availability, 'unknown');
  assert.equal(alternative.primaryValue.valuation, 'FOB');
});

test('large data values survive full adapter read and same values retain different lexical evidence', async () => {
  const body = envelope([syntheticRow()]).replace('"cifvalue":1000', '"cifvalue":900719925474099312345.00500');
  const second = body.replace('900719925474099312345.00500', '900719925474099312345005e-3');
  const { provider, fixtureOperation } = await runFixture([availabilityBody, body, second]);
  const left = (await provider.fetchStatistics(stats(), fixtureOperation)).statistics[0];
  const right = (await provider.fetchStatistics(stats(), fixtureOperation)).statistics[0];
  assert.equal(left.measures.cifvalue.value, '900719925474099312345.005');
  assert.notEqual(left.measures.cifvalue.rawLiteral, right.measures.cifvalue.rawLiteral);
  assert.notEqual(left.evidenceId, right.evidenceId);
  assert.equal(left.recordVersionId, right.recordVersionId);
});

test('separates catalog availability, empty data, count mismatch and bounded/paginated results', async () => {
  const { provider, fixtureOperation, catalog } = await runFixture([
    availabilityBody, envelope([]), envelope([syntheticRow()], { count: 2 }),
    envelope([syntheticRow()], { nextCursor: 'synthetic-cursor' }),
    envelope(Array.from({ length: 10 }, () => syntheticRow()))
  ]);
  assert.equal(catalog.availabilityVerification, 'available');
  const empty = await provider.fetchStatistics(stats(), fixtureOperation);
  assert.equal(empty.acquisitionStatus, 'empty');
  assert.equal(empty.emptyReason, 'unknown');
  assert.equal(empty.recordVerification, 'no_records');
  assert.equal(empty.availabilityVerification, 'available');
  for (const cause of ['count', 'pagination', 'limit']) {
    const result = await provider.fetchStatistics(stats(), fixtureOperation);
    assert.equal(result.partitionCoverage, 'partial', cause);
    assert.equal(result.directSliceUsable, false, cause);
  }
});

test('counts failures, obeys Retry-After without resending and keeps failure bodies and errors private', async () => {
  for (const [status, expected] of [
    [401, 'unauthorized'], [403, 'forbidden'], [429, 'rate_limited'], [302, 'redirect_blocked'], [503, 'upstream_error']
  ]) {
    let invoked = 0;
    const provider = new UnComtradeProvider({ apiKey: key, transport: async () => {
      invoked++;
      return reply(key, status, { location: 'https://example.invalid', 'retry-after': '7' });
    } });
    const result = await provider.fetchAvailability(availability(), operation());
    assert.equal(invoked, 1);
    assert.equal(result.transportAttempts, 1);
    assert.equal(result.acquisitionStatus, expected);
    assert.deepEqual(result.retryAfter, { seconds: 7, at: null });
    assert.doesNotMatch(JSON.stringify(result), new RegExp(key + '|example\\.invalid'));
  }
});

test('rejects HTTP 200 business errors, invalid JSON and responses echoing the subscription key', async () => {
  for (const [body, expected] of [
    [envelope([], { error: 'service message not for output' }), 'business_error'],
    ['{"count": 1, "data": [', 'invalid_response'],
    [envelope([], { other: key }), 'security_blocked']
  ]) {
    const provider = new UnComtradeProvider({ apiKey: key, transport: async () => reply(body) });
    const result = await provider.fetchAvailability(availability(), operation());
    assert.equal(result.acquisitionStatus, expected);
    assert.equal(result.httpStatus, 200);
    assert.doesNotMatch(JSON.stringify(result), new RegExp(key + '|service message'));
  }
});

test('enforces response streaming limit and rejects compressed data before reading', async () => {
  let streamed = 0;
  const stream = Readable.from((async function* () {
    for (let index = 0; index < 20; index++) {
      streamed++;
      yield Buffer.alloc(512 * 1024);
    }
  })(), { highWaterMark: 1 });
  Object.assign(stream, { statusCode: 200, headers: { 'content-type': 'application/json' } });
  let response = stream;
  const provider = new UnComtradeProvider({ apiKey: key, transport: async () => response });
  assert.equal((await provider.fetchAvailability(availability(), operation())).acquisitionStatus, 'response_too_large');
  assert.ok(streamed < 20 && streamed >= 5);
  assert.equal(stream.destroyed, true);
  response = reply('encoded', 200, { 'content-encoding': 'gzip' });
  assert.equal((await provider.fetchAvailability(availability(), operation())).acquisitionStatus, 'unsupported_encoding');
});

test('times out and closes a stalled loopback request without following or repeating it', async () => {
  let hits = 0;
  const server = createServer((_request, response) => {
    hits++;
    response.writeHead(200, { 'content-type': 'application/json' });
    response.write('{"data":[');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const sockets = new Set();
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  const provider = new UnComtradeProvider({ apiKey: key, timeoutMs: 200, transport: ({ signal }) =>
    new Promise((resolve, reject) => {
      const request = httpRequest({ host: '127.0.0.1', port: server.address().port, signal, agent: false }, resolve);
      request.once('error', reject);
      request.end();
    })
  });
  try {
    const pending = provider.fetchAvailability(availability(), operation());
    const busy = await provider.fetchAvailability(availability(), operation());
    assert.equal(busy.acquisitionStatus, 'busy');
    const result = await pending;
    assert.equal(result.acquisitionStatus, 'timeout');
    assert.equal(result.transportAttempts, 1);
    assert.equal(hits, 1);
    for (let poll = 0; sockets.size && poll < 20; poll++) await pause(10);
    assert.equal(sockets.size, 0);
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('cancelled requests do not return their reservations or leak the abort reason', async () => {
  const controller = new AbortController();
  let reserveCount = 0;
  const provider = new UnComtradeProvider({ apiKey: key, transport: () => {
    controller.abort(new Error(key));
    return new Promise(() => {});
  } });
  const result = await provider.fetchAvailability(availability(), operation({
    signal: controller.signal, reserve: async () => { reserveCount++; return true; }
  }));
  assert.equal(result.acquisitionStatus, 'cancelled');
  assert.equal(result.transportAttempts, 1);
  assert.equal(result.reserved, true);
  assert.equal(reserveCount, 1);
  assert.doesNotMatch(JSON.stringify(result), new RegExp(key));
});
