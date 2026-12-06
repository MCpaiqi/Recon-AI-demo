import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decimal, numberText, parseTradeJson, percentage } from '../../src/market-statistics/decimal.js';

test('preserves raw large integers, decimal fractions and exponent literals', () => {
  const parsed = parseTradeJson(Buffer.from('{"a":900719925474099312345,"b":1.00230000e-5,"c":10.00,"d":1e1,"s":"9007199254740993"}'));
  assert.equal(numberText(parsed.a), '900719925474099312345');
  assert.equal(decimal(numberText(parsed.b)), '0.000010023');
  assert.equal(decimal(numberText(parsed.c)), decimal(numberText(parsed.d)));
  assert.notEqual(numberText(parsed.c), numberText(parsed.d));
  assert.equal(numberText(parsed.s), null);
});

test('rejects malformed JSON, duplicate decoded keys, bad UTF-8 and unreasonable nesting', () => {
  const malformed = [
    '{"qty":12,"\\u0071ty":13}', '{"x":1,}', '[1,]', '[NaN]', '[01]', '[1.]', '[1e+]',
    '{"a": true false}', '{}{}', '{"a":}', '{"a":"\\u00w3"}', '[1\u00a0]',
    '['.repeat(32) + ']'.repeat(32)
  ];
  for (const body of malformed) assert.throws(() => parseTradeJson(Buffer.from(body)), SyntaxError, body);
  assert.throws(() => parseTradeJson(Buffer.from([0xff])), SyntaxError);
  assert.equal(Object.getPrototypeOf(parseTradeJson(Buffer.from('{"__proto__":2}'))), null);
});

test('bounds numeric expansion and keeps zero, negative and illegal input separate', () => {
  assert.equal(decimal('-0.00'), '0');
  assert.equal(decimal('-1.25'), '-1.25');
  for (const value of ['', null, ' 1', '1,200', '1e99999', '9'.repeat(129), '1'.padEnd(130, '0')]) {
    assert.equal(decimal(value), null);
  }
});

test('uses exact integer division and rounds ties to even at display precision', () => {
  assert.equal(percentage('250', '1000'), '25.00');
  assert.equal(percentage('1', '32'), '3.12');
  assert.equal(percentage('3', '32'), '9.38');
  assert.equal(percentage('900719925474099300000.01', '900719925474099300000.02'), '100.00');
  assert.equal(percentage('0', '500'), '0.00');
});
