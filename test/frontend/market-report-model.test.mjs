import assert from 'node:assert/strict';
import test from 'node:test';
import { collect, product } from '../market-research/fixtures.mjs';
import { projectMarketReport, safeMarketSourceUrl } from '../../public/market-report-model.js';

const report = async (options) => ({
  ...await collect(options), id: 'bdf12132-92cc-4aa0-ab90-5cb276262a45', version: 1
});
const first = 'Vietnam retailers carry stainless steel kitchen sinks in specialist showrooms.';

test('preserves all fact quotes and numeric scope, including same-URL qualifiers', async () => {
  const input = await report({ rows: [
    { text: 'In 2024, Vietnam imports of stainless steel kitchen sinks totaled USD 2.4 million. These figures represent a sample.' },
    { text: 'In 2024, Vietnam imports of stainless steel kitchen sinks totaled USD 3.4 million. These figures represent a sample.' },
    { text: 'In 2025, Vietnam imports of stainless steel kitchen sinks are forecast at USD 2 million.' }
  ] });
  const reading = input.facts.find(({ numeric }) => numeric?.rawValue === '2.4');
  const sameUrl = input.evidenceRecords.find((record) => record.excerpt === reading.citations[0].quote).sourceUrl;
  const qualifier = { id: 'qualifier', sourceUrl: sameUrl, excerpt: 'Additional sample qualification', sourceType: 'public_page' };
  input.evidenceRecords.push(qualifier);
  reading.citations.push({ evidenceId: qualifier.id, quote: qualifier.excerpt });
  reading.evidenceIds.push(qualifier.id);
  reading.numeric.coverage = 'sample';
  const rival = input.facts.find(({ numeric }) => numeric?.rawValue === '3.4');
  reading.status = rival.status = 'conflicting';
  const before = structuredClone(input);
  const view = projectMarketReport(input);
  assert.deepEqual(input, before);
  assert.equal(view.input.product, product);
  assert.notEqual(view.input.horizon, reading.numeric.period);
  const fact = view.facts.find(({ id }) => id === reading.id);
  assert.deepEqual(fact.numeric, reading.numeric);
  assert.equal(fact.numeric.scale, 1000000);
  assert.equal(fact.numeric.currency, 'USD');
  assert.equal(fact.status, 'conflicting');
  assert.ok(view.facts.some(({ value, status }) => value === 3.4 && status === 'conflicting'));
  assert.ok(view.facts.some(({ numeric }) => numeric?.valueKind === 'forecast'));
  assert.deepEqual(fact.citations.map(({ quote, evidenceId }) => ({ quote, evidenceId })), reading.citations);
  assert.equal(fact.citations.at(-1).evidence.href, sameUrl);
  assert.ok(fact.citations.every(({ referenceStatus }) => referenceStatus === 'resolved'));
});

test('shows code-only reasons, zero readings and unknown values', async () => {
  const input = await report({ rows: [{ text: 'In 2024, Vietnam imports of stainless steel kitchen sinks totaled USD 0 million.' }] });
  input.reasons.push({ code: 'UNRECOGNIZED_REASON', queryId: 'query_test', documentId: 'doc_1' });
  const view = projectMarketReport(input);
  assert.equal(view.facts.find(({ numeric }) => numeric).value, 0);
  assert.equal(view.budgetUsage.cost, null);
  assert.equal(view.reasons.find(({ code }) => code === 'UNRECOGNIZED_REASON').label, 'UNRECOGNIZED_REASON');
  assert.equal(view.reasons.at(-1).queryId, 'query_test');
  assert.equal(view.reasons.at(-1).documentId, 'doc_1');
  assert.ok(view.uncertainties.every(({ label }) => label));
  const unavailable = projectMarketReport(await report({ rows: [] }));
  assert.equal(unavailable.resultStatus, 'unavailable');
  assert.ok(unavailable.reasons.some(({ code, label }) => code === 'MARKET_NO_OBSERVATIONS' && label !== code));
});

test('uses server coverage and links summary, analysis and follow-ups for qualitative reports', async () => {
  const rows = [
    { text: 'We supply stainless steel kitchen sinks in Vietnam through specialist showrooms.' },
    { text: 'We sell stainless steel kitchen sinks in Vietnam through kitchen equipment wholesalers.' }
  ];
  const complete = projectMarketReport(await report({ rows }));
  assert.equal(complete.resultStatus, 'complete');
  assert.ok(complete.facts.every(({ numeric }) => numeric === null));
  const input = await report({ rows, failQuery: 3 });
  const partial = projectMarketReport(input);
  assert.equal(partial.resultStatus, 'partial');
  assert.equal(partial.coverage.independentBodySources, 2);
  assert.deepEqual(partial.coverage.independentSourceGroups, input.coverage.independentSourceGroups);
  assert.ok(partial.coverage.materialGaps.some(({ queryId }) => queryId));
  assert.ok(partial.summary.factLinks.every(({ referenceStatus }) => referenceStatus === 'resolved'));
  assert.ok(partial.analysis.flatMap(({ factLinks }) => factLinks).length > 0);
  assert.ok(partial.nextSteps.flatMap(({ evidenceLinks }) => evidenceLinks).length > 0);
});

test('reads legacy optional fields without filling values or mutating the report', async () => {
  const input = await report({ rows: [{ text: first }] });
  input.recipeVersion = 'market-report-v1';
  delete input.sourceDocuments[0].originalSourceUrl;
  delete input.budgetUsage.limits.maxModelRequests;
  input.evidenceRecords.forEach((record) => { delete record.publishedAt; });
  const before = structuredClone(input);
  const legacy = projectMarketReport(input);
  assert.deepEqual(input, before);
  assert.equal(legacy.identity.recipeVersion, 'market-report-v1');
  assert.equal(legacy.sourceDocuments[0].originalSourceUrl, null);
  assert.equal(legacy.budgetUsage.limits.maxModelRequests, null);
  assert.equal(legacy.evidenceRecords[0].publishedAt, null);
  assert.equal(legacy.evidenceRecords[0].retrievedAt, input.evidenceRecords[0].retrievedAt);
  assert.equal(legacy.evidenceRecords[0].attribution, undefined);
  assert.equal(legacy.sourceDocuments[0].evidenceAttribution, undefined);
});

test('projects publishers and origins per quote for mixed v14 evidence', async () => {
  const own = 'We supply stainless steel kitchen sinks in Vietnam.';
  const thirdParty = 'Hinox supplies stainless steel kitchen sinks in Vietnam.';
  const republished = 'In 2024, Vietnam imports of stainless steel kitchen sinks totaled USD 2.4 million.';
  const input = await report({ rows: [
    { publisher: 'Mixed Industry Desk', text: [own, thirdParty, republished, 'Fixture methodology.'].join(' ') }
  ] });
  input.recipeVersion = 'market-report-v14';
  const [doc] = input.sourceDocuments;
  const evidenceId = (quote) => input.evidenceRecords.find(({ excerpt }) => excerpt === quote).id;
  doc.originalSource = null;
  doc.evidenceAttribution = [
    { evidenceId: evidenceId(own), subject: doc.publisher, originalSource: doc.publisher, originalSourceUrl: null, kind: 'first_party' },
    { evidenceId: evidenceId(thirdParty), subject: 'Hinox', originalSource: null, originalSourceUrl: null, kind: 'third_party' },
    { evidenceId: evidenceId(republished), subject: null, originalSource: 'Statistical bulletin', originalSourceUrl: 'https://statistics.example/bulletin', kind: 'reprint' }
  ];
  const before = structuredClone(input);
  const view = projectMarketReport(input);
  assert.deepEqual(input, before);
  const [projected] = view.sourceDocuments;
  const [self, external, reprint] = doc.evidenceAttribution;
  assert.deepEqual(projected.evidenceAttribution, [
    { ...self, originalHref: null }, { ...external, originalHref: null },
    { ...reprint, originalHref: reprint.originalSourceUrl }
  ]);
  for (const attribution of projected.evidenceAttribution) {
    const evidence = view.evidenceRecords.find(({ id }) => id === attribution.evidenceId);
    assert.equal(evidence.publisher, 'Mixed Industry Desk');
    assert.deepEqual(evidence.attribution, attribution);
  }
  const untouched = view.evidenceRecords.find(({ excerpt }) => excerpt === 'Fixture methodology.');
  assert.equal(untouched.attribution, null);
  const citation = view.facts.flatMap(({ citations }) => citations).find(({ evidenceId }) => evidenceId === external.evidenceId);
  assert.deepEqual(citation.evidence.attribution, { ...external, originalHref: null });

  reprint.originalSourceUrl = 'javascript:alert(1)';
  const unsafe = projectMarketReport(input).sourceDocuments[0].evidenceAttribution[2];
  assert.equal(unsafe.originalSourceUrl, reprint.originalSourceUrl);
  assert.equal(unsafe.originalHref, null);
});

test('flags missing references and blocks unsafe href while retaining source text', async () => {
  const input = await report({ rows: [{ text: first }] });
  const fact = input.facts.find(({ status }) => status === 'supported');
  const [citation] = fact.citations;
  input.evidenceRecords.find(({ id }) => id === citation.evidenceId).sourceUrl = 'javascript:alert(1)';
  fact.citations.push({ evidenceId: 'missing', quote: '<img src=x>' },
    { evidenceId: citation.evidenceId, quote: 'not the stored quote' });
  const view = projectMarketReport(input);
  const shown = view.facts.find(({ id }) => id === fact.id);
  assert.equal(shown.status, 'supported');
  assert.equal(shown.referenceStatus, 'missing');
  assert.equal(shown.citations[0].evidence.href, null);
  assert.equal(shown.citations[0].evidence.sourceUrl, 'javascript:alert(1)');
  assert.deepEqual(shown.citations.slice(1).map(({ referenceStatus }) => referenceStatus), ['missing', 'missing']);
  assert.equal(shown.citations[1].quote, '<img src=x>');
  for (const unsafe of ['https://name:pass@example.test', '//example.test', 'https:example.test', '/example', 'data:text/plain,hi']) {
    assert.equal(safeMarketSourceUrl(unsafe), null);
  }
  assert.equal(safeMarketSourceUrl('https://example.test/a'), 'https://example.test/a');
  for (const invalid of [{ facts: null }, { schemaVersion: 2 }, { id: '' }, { input: {} }, { resultStatus: 'empty' },
    { summary: { text: 'missing reference lists' } }, { facts: [{}] }, { evidenceRecords: [{ id: '\uD800' }] },
    { sourceDocuments: [input.sourceDocuments[0], input.sourceDocuments[0]] }]) {
    assert.throws(() => projectMarketReport({ ...input, ...invalid }), { code: 'INVALID_MARKET_REPORT_RESPONSE' });
  }
});
