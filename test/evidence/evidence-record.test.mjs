import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createEvidence, validateEvidence, validateFact, validateContact, mergeCompanyEvidence, mergeEvidenceRecords
} from '../../src/evidence/evidence-record.js';
import { adaptHsEvidence, adaptTradeEvidence } from '../../src/evidence/legacy-evidence-adapters.js';

const input = { id: 'page-1', sourceType: 'company_website', origin: 'fixture', sourceUrl: 'https://example.test/contact' };

test('evidence uses explicit fields, bounded excerpts, and preserves date precision', () => {
  const original = { ...input, excerpt: 'catalog '.repeat(100), eventAt: '2025-02-07', raw: { secret: 'fixture-only' } };
  const copy = structuredClone(original);
  const evidence = createEvidence(original);
  assert.equal(evidence.id, input.id);
  assert.equal(evidence.retrievedAt, null);
  assert.equal(evidence.publishedAt, null);
  assert.equal(evidence.eventAt, '2025-02-07');
  assert.ok(evidence.excerpt.length <= 320);
  assert.ok(!('raw' in evidence));
  assert.deepEqual(original, copy);
  assert.equal(validateEvidence(JSON.parse(JSON.stringify(evidence))), true);
  assert.notEqual(createEvidence({ ...input, id: undefined }).id, input.id);
  assert.throws(() => createEvidence({ ...input, origin: 'inferred' }), /origin/);
  assert.throws(() => createEvidence({ ...input, sourceUrl: 'javascript:alert(0)' }), /sourceUrl/);
  assert.throws(() => createEvidence({ ...input, eventAt: '2025-02-30' }), /eventAt/);
  assert.throws(() => validateEvidence({ ...evidence, sourceType: ['company_website'] }), /sourceType/);
  assert.deepEqual(mergeEvidenceRecords([{ ...evidence, raw: { omitted: true } }]), [evidence]);
});

test('facts and contacts retain unknown values and reject unsupported or missing references', () => {
  const evidence = createEvidence(input);
  const fact = { field: 'companyName', value: 'Fixture Importer', status: 'supported', evidenceIds: [evidence.id], verifiedAt: null };
  const contact = { id: 'contact-1', type: 'phone', value: '+84 28 1234 5678', status: 'observed', evidenceIds: [evidence.id], observedAt: null };
  assert.equal(validateFact(fact, [evidence]), true);
  assert.equal(validateFact({ ...fact, status: 'inferred', evidenceIds: [] }, []), true);
  assert.equal(validateFact({ ...fact, value: null, status: 'unknown', evidenceIds: [] }, []), true);
  assert.throws(() => validateFact({ ...fact, evidenceIds: [] }, [evidence]), /supported/);
  assert.throws(() => validateFact({ ...fact, evidenceIds: ['missing-id'] }, [evidence]), /missing-id/);
  assert.throws(() => validateFact({ ...fact, status: 'unknown' }, [evidence]), /unknown/);
  assert.equal(validateContact(contact, [evidence]), true);
  assert.equal(validateContact({ ...contact, status: 'unverified', evidenceIds: [] }, []), true);
  assert.throws(() => validateContact(contact, []), /page-1/);
  assert.throws(() => validateContact({ ...contact, evidenceIds: [] }, []), /observed/);
  assert.throws(() => validateContact({ ...contact, type: 'facebook' }, [evidence]), /type/);
});

test('legacy adapters keep unknown origins out and retain fixture, namespace, and original time', () => {
  const legacy = { id: 'same-id', source: 'fixture-provider', sourceUrl: 'https://example.test/records/7', retrievedAt: '2025-03-01T16:25:00+07:00' };
  const hs = { ...legacy, type: 'country_mapping', description: 'Fixture HS reference' };
  const trade = { ...legacy, shipmentDate: '2025-02-07', providerSourceType: 'mock', sourceRecordId: '7', productDescription: 'Fixture sink record' };
  assert.equal(adaptHsEvidence(hs), null);
  assert.equal(adaptTradeEvidence(trade), null);
  const mappedHs = adaptHsEvidence(hs, { origin: 'fixture', retrievedAt: null });
  const mappedTrade = adaptTradeEvidence(trade, { origin: 'fixture' });
  assert.notEqual(mappedHs.id, mappedTrade.id);
  assert.notEqual(mappedHs.id, hs.id);
  assert.equal(mappedHs.retrievedAt, null);
  assert.equal(mappedTrade.origin, 'fixture');
  assert.equal(mappedTrade.eventAt, trade.shipmentDate);
  assert.equal(mappedTrade.publishedAt, null);
  assert.equal(mappedTrade.retrievedAt, trade.retrievedAt);
  assert.deepEqual(adaptTradeEvidence(structuredClone(trade), { origin: 'fixture' }), mappedTrade);
  assert.equal(adaptTradeEvidence(trade, { origin: 'live' }).origin, 'fixture');
  assert.equal(adaptHsEvidence({ ...hs, type: 'llm' }, { origin: 'live' }), null);
  assert.equal(adaptHsEvidence({ ...hs, type: 'llm' }, { origin: 'fixture' }).sourceUrl, null);
});

test('merging cached evidence retains dates and flags conflicting records and country facts', () => {
  const a = createEvidence({ ...input, retrievedAt: '2024-08-02T09:00:00Z', eventAt: '2024-08-01' });
  const b = createEvidence({ ...input, id: 'page-2', sourceUrl: 'https://example.test/about' });
  const fact = { field: 'country', value: 'Vietnam', status: 'supported', evidenceIds: [a.id], verifiedAt: '2024-08-03' };
  const initial = { evidenceRecords: [a], facts: [fact] };
  const stored = JSON.parse(JSON.stringify(initial));
  const combined = mergeCompanyEvidence(stored, { evidenceRecords: [b], facts: [{ ...fact, value: 'Malaysia', evidenceIds: [b.id], verifiedAt: null }] });
  assert.deepEqual(combined.evidenceRecords[0], a);
  assert.deepEqual(combined.facts.map(({ status, evidenceIds, verifiedAt }) => ({ status, evidenceIds, verifiedAt })), [
    { status: 'conflicting', evidenceIds: [a.id], verifiedAt: fact.verifiedAt },
    { status: 'conflicting', evidenceIds: [b.id], verifiedAt: null }
  ]);
  assert.deepEqual(stored, initial);
  assert.throws(() => mergeCompanyEvidence(initial, { evidenceRecords: [{ ...a, excerpt: 'Different claim' }] }), /Conflicting evidence.*page-1/);
});
