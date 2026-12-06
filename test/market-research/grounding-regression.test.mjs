import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { createRunBudget } from '../../src/lead-discovery/acquisition/run-budget.js';
import { createCountryRegistry } from '../../src/lead-discovery/country-registry.js';
import { collectMarketEvidence } from '../../src/market-research/acquisition.js';
import { synthesizeMarketEvidence } from '../../src/market-research/synthesis.js';
import { buildMarketReportDraft, validateMarketReport } from '../../src/market-research/report-model.js';
import { surveyedParagraph } from './fixtures.mjs';

const countryRegistry = await createCountryRegistry();
const defaultInput = { product: 'office furniture', country: { raw: 'SA', code: 'SA', name: 'Saudi Arabia' }, horizon: 'Current public information' };
const date = '2026-12-03T00:00:00.000Z';
const limits = { maxSearchCalls: 6, maxPageRequests: 12, activeTimeoutMs: 180000, pageConcurrency: 3, perHostConcurrency: 1 };
const numericSentence = 'In 2024, Saudi Arabia imports of office furniture totaled SAR 2.4 million.';
const firstQualitative = 'Saudi Arabia retailers carry office furniture in specialist showrooms.';
const secondQualitative = 'In Saudi Arabia, office furniture is listed by equipment wholesalers.';
const independentRow = { html: surveyedParagraph(secondQualitative) };

function inMemoryModel(mutate = null) {
  return {
    apiKey: 'review-memory-fixture', honorsDiscoverySignal: true,
    async generateJson(request, context) {
      const reservation = context.beforeModelRequest({ protocol: 'responses' });
      assert.ok(reservation);
      const supplied = JSON.parse(request.prompt.slice(request.prompt.indexOf('\n') + 1));
      const chosen = supplied.observations;
      assert.ok(chosen.every(({ citations }) => citations.every(({ evidenceId }) => supplied.evidence.some(({ id }) => id === evidenceId))));
      const summary = chosen.filter(({ status, applicability }) => status !== 'conflicting'
        && applicability.country === 'target' && applicability.product === 'target');
      const candidate = { selectedFactIds: chosen.map(({ factId }) => factId),
        summaryFactIds: summary.slice(0, 3).map(({ factId }) => factId), analysis: [] };
      if (mutate) mutate(candidate, structuredClone(chosen));
      const rejectionCode = request.validateCandidate(candidate);
      const accepted = rejectionCode === null;
      context.afterModelRequest({ ...reservation, protocol: 'responses', status: accepted ? 'succeeded' : 'failed',
        httpStatus: 200, reason: accepted ? null : 'model_candidate_rejected', startedAt: date, completedAt: date, durationMs: 0,
        validation: { json: 'parsed', business: accepted ? 'accepted' : 'rejected', rejectionCode } });
      return accepted ? candidate : null;
    }
  };
}

async function reportFor(rows, { aiProvider, input = defaultInput } = {}) {
  const pages = rows.map((row, i) => ({ url: `https://review-source-${i + 1}.example/article`, publisher: `Review publishing bureau ${i + 1}`, ...row }));
  const calls = { search: 0, page: 0 };
  const budget = createRunBudget({ limits, clock: () => Date.parse(date) });
  const deps = { countryRegistry, evidenceOrigin: 'fixture', aiProvider,
    searchProviders: [{ name: 'review-memory-fixture', async search() {
      calls.search += 1;
      return pages.map(({ url }) => ({ url, title: 'Review-only synthetic page', snippet: '', retrievedAt: date }));
    } }], pageFetcher: { async fetch(url) {
      calls.page += 1;
      const page = pages.find((candidate) => candidate.url === url);
      assert.ok(page, 'Only explicitly supplied fixture URLs may be fetched.');
      return { url: page.finalUrl || url, status: 200, retrievedAt: date, contentType: 'text/html', html: '<html><body>'
        + (page.publisher ? `<p>Publisher: ${page.publisher}</p>` : '') + page.html + '</body></html>' };
    } }
  };
  try {
    const acquisition = await collectMarketEvidence({ input, budget }, deps);
    const synthesis = await synthesizeMarketEvidence({ input, acquisition, budget }, deps);
    const { used, ...snapshot } = budget.snapshot();
    const report = { ...buildMarketReportDraft({ input, acquisition, synthesis, previousReportId: null,
      evidenceOrigin: 'fixture', generatedAt: date, budgetUsage: { ...snapshot, ...used,
        modelRequests: synthesis.modelExecutions.length, activeDurationMs: 0, wallDurationMs: 0, cost: null } }),
      id: randomUUID(), version: 1 };
    assert.equal(validateMarketReport(report), true, 'The delivered report validator accepted this report.');
    assert.deepEqual(calls, { search: 6, page: rows.length });
    assert.equal(report.evidenceOrigin, 'fixture');
    return report;
  } finally { budget.dispose(); }
}

const readings = (report) => report.facts.filter(({ numeric }) => numeric);
const observation = (report) => ({ resultStatus: report.resultStatus, modelMode: report.modelMode,
  numbers: readings(report).map(({ value, status, numeric }) => ({ value, status, ...numeric })),
  independentBodySources: report.coverage.independentBodySources, materialGaps: report.coverage.materialGaps,
  originalSources: report.sourceDocuments.map(({ originalSource }) => originalSource) });

test('control: unqualified numeric value and independent qualitative source remain supported and complete', async () => {
  const report = await reportFor([{ html: surveyedParagraph(numericSentence) }, independentRow]);
  assert.equal(report.resultStatus, 'complete');
  assert.equal(report.coverage.independentBodySources, 2);
  assert.equal(readings(report)[0].value, 2.4);
  assert.equal(readings(report)[0].numeric.coverage, 'reported_aggregate');
  assert.equal(readings(report)[0].numeric.valueKind, 'observed');
});

test('control: explicit denial in the same paragraph excludes the unsupported numeric claim', async () => {
  const report = await reportFor([{ html: `<p>${numericSentence} This figure is not correct.</p>` }, independentRow]);
  assert.equal(readings(report).length, 0);
  assert.equal(report.facts.some(({ value }) => value === secondQualitative), true);
});

test('control: already-recognized forecast heading excludes an observed numeric claim', async () => {
  const report = await reportFor([{ html: `<h2>Forecast only.</h2><p>${numericSentence}</p>` }, independentRow]);
  assert.equal(readings(report).length, 0);
  assert.equal(report.facts.some(({ value }) => value === secondQualitative), true);
});

test('control: inline sample qualifier remains attached to its numeric observation', async () => {
  const report = await reportFor([{ html: '<p>In 2024, a sample of Saudi Arabia imports of office furniture totaled SAR 2.4 million.</p>' }, independentRow]);
  assert.equal(readings(report)[0].numeric.coverage, 'sample');
});

test('control: one visible original URL collapses both reproductions into one source', async () => {
  const original = '<p>Original source: https://origin-bureau.example/report</p>';
  const report = await reportFor([{ html: original + `<p>${firstQualitative}</p>` }, { html: original + `<p>${secondQualitative}</p>` }]);
  assert.equal(report.coverage.independentBodySources, 1);
  assert.equal(report.resultStatus, 'partial');
  assert.equal(report.facts.length, 2);
});

test('control: valid model selection is accepted and same-ID mutations fall back to the original correct fact', async () => {
  const rows = [{ html: surveyedParagraph(numericSentence) }, independentRow];
  const good = await reportFor(rows, { aiProvider: inMemoryModel() });
  assert.equal(good.modelMode, 'openai');
  assert.equal(good.resultStatus, 'complete');
  const factContent = ({ id, evidenceIds, citations, ...content }) => ({ ...content, quotes: citations.map(({ quote }) => quote) });
  for (const mutate of [
    (fact) => { fact.value = 24; },
    (fact) => { fact.numeric.period = '2026'; },
    (fact) => { fact.numeric.currency = 'USD'; },
    (fact) => { fact.numeric.geography = 'Vietnam'; },
    (fact) => { fact.numeric.measure = 'market_size'; },
    (fact) => { fact.numeric.productOrHs = 'all furniture'; },
    (fact) => { fact.citations[0].quote = 'An invented source quote.'; }
  ]) {
    const report = await reportFor(rows, { aiProvider: inMemoryModel((candidate, observations) => {
      mutate(observations.find(({ numeric }) => numeric));
      candidate.facts = observations;
    }) });
    assert.equal(report.modelMode, 'local_fallback');
    assert.equal(report.modelExecutions[0].validation.rejectionCode, 'INVALID_OUTPUT_SHAPE');
    assert.deepEqual(readings(report).map(factContent), readings(good).map(factContent));
    assert.equal(report.resultStatus, 'complete');
  }
});

test('regression R1: an adjacent explicit denial must constrain the numerical claim', async (t) => {
  const report = await reportFor([{ html: `<p>${numericSentence}</p><p>This figure is not correct.</p>` }, independentRow]);
  t.diagnostic(JSON.stringify(observation(report)));
  assert.equal(readings(report).some(({ status }) => status === 'supported'), false,
    'An explicit rejection of this figure in the adjacent paragraph must prevent a supported numeric fact.');
});

test('regression R1: a separate sample heading must not become a national reported aggregate', async (t) => {
  const report = await reportFor([{ html: `<h2>Sample only.</h2><p>${numericSentence}</p>` }, independentRow]);
  t.diagnostic(JSON.stringify(observation(report)));
  assert.equal(readings(report).some(({ status, numeric }) => status === 'supported' && numeric.coverage === 'reported_aggregate'), false,
    'The explicit sample restriction must be retained or the numeric fact must stay unadopted.');
});

test('regression R1: an explicit separate forecast statement must not become an observed numeric fact', async (t) => {
  const report = await reportFor([{ html: `<p>${numericSentence}</p><p>This figure is a forecast.</p>` }, independentRow]);
  t.diagnostic(JSON.stringify(observation(report)));
  assert.equal(readings(report).some(({ status, numeric }) => status === 'supported' && numeric.valueKind === 'observed'), false,
    'The explicit forecast restriction must be retained or the numeric fact must stay unadopted.');
});

for (const mode of ['local', 'local_fallback']) {
  test(`regression R1: document-level hypothetical qualifier constrains ${mode} output`, async (t) => {
    const options = mode === 'local' ? {} : { aiProvider: inMemoryModel((candidate) => { candidate.field = 'unrecognized_review_field'; }) };
    const report = await reportFor([{ html: `<p>All figures below are hypothetical.</p><p>${numericSentence}</p>` }, independentRow], options);
    t.diagnostic(JSON.stringify(observation(report)));
    assert.equal(report.modelMode, mode);
    assert.equal(readings(report).some(({ status }) => status === 'supported'), false,
      'A disclosed hypothetical value must not become a supported numeric fact during local synthesis.');
  });
}

test('regression R2: identical original href with different link labels must collapse the reproductions', async (t) => {
  const report = await reportFor([
    { html: `<p>Original source: <a href="https://origin-bureau.example/report">Original market report</a></p><p>${firstQualitative}</p>` },
    { html: `<p>Original source: <a href="https://origin-bureau.example/report">Annual trade briefing</a></p><p>${secondQualitative}</p>` }
  ]);
  t.diagnostic(JSON.stringify(observation(report)));
  assert.equal(report.facts.length, 2, 'Both acquired observations should remain available for review.');
  assert.ok(report.coverage.independentBodySources < 2,
    'Two explicit links to the same original report are not independent original sources.');
  assert.equal(report.resultStatus, 'partial');
});

const unitedStatesInput = { ...defaultInput, country: { raw: 'US', code: 'US', name: 'United States' } };
const conflictRows = (otherCountry) => [
  { html: surveyedParagraph('In 2024, United States imports of office furniture totaled USD 2.4 million.') },
  { html: surveyedParagraph(`In 2024, ${otherCountry} imports of office furniture totaled USD 3.6 million.`) }
];

test('control: conflicting readings of the same scope retain both values and mark the conflict', async () => {
  const report = await reportFor(conflictRows('United States'), { input: unitedStatesInput });
  assert.deepEqual(readings(report).map(({ value }) => value), [2.4, 3.6]);
  assert.equal(readings(report).every(({ status }) => status === 'conflicting'), true);
  assert.equal(report.coverage.materialGaps.some(({ code }) => code === 'MARKET_NUMERIC_CONFLICT'), true);
  assert.equal(report.resultStatus, 'partial');
});

test('regression R3: an already-recognized country alias must not hide a same-scope numeric conflict', async (t) => {
  const report = await reportFor(conflictRows('USA'), { input: unitedStatesInput });
  t.diagnostic(JSON.stringify(observation(report)));
  assert.deepEqual(readings(report).map(({ value }) => value), [2.4, 3.6], 'Retain both source-reported readings.');
  assert.equal(readings(report).every(({ applicability }) => applicability.country === 'target'), true);
  assert.equal(readings(report).every(({ status }) => status === 'conflicting'), true,
    'USA and United States already match one target country; different spellings cannot remove the numeric conflict.');
  assert.equal(report.coverage.materialGaps.some(({ code }) => code === 'MARKET_NUMERIC_CONFLICT'), true);
  assert.equal(report.resultStatus, 'partial');
});


test('R1: a qualified section leaves an independent observed section and the original excerpts intact', async () => {
  const valid = numericSentence.replace('2024', '2023').replace('2.4', '3.6');
  const report = await reportFor([{ html: '<h2>Forecast only.</h2><p>' + numericSentence + '</p>'
    + '<h2>Observed trade figures</h2>' + surveyedParagraph(valid) }, independentRow]);
  assert.deepEqual(readings(report).map(({ value }) => value), [3.6]);
  assert.equal(report.resultStatus, 'complete');
  assert.ok(report.evidenceRecords.some(({ excerpt }) => excerpt === numericSentence));
  assert.ok(report.evidenceRecords.some(({ excerpt }) => excerpt === 'Forecast only.'));
});

test('R1: a late document-wide restriction excludes the number while a sample heading supplies a cited scope', async () => {
  const report = await reportFor([{ html: '<p>' + numericSentence + '</p><p>This report uses hypothetical figures.</p>' }, independentRow]);
  assert.equal(readings(report).length, 0);
  assert.equal(report.facts.some(({ value }) => value === secondQualitative), true);

  const sample = await reportFor([{ html: '<section><h2>Sample only.</h2><p>' + numericSentence + '</p></section>' }, independentRow]);
  const [fact] = readings(sample);
  assert.equal(fact.value, 2.4);
  assert.equal(fact.numeric.coverage, 'sample');
  assert.deepEqual(fact.citations.map(({ quote }) => quote), [numericSentence, 'Sample only.']);
});

test('R1: an explicitly forecast reading retains both the value and the contextual citation', async () => {
  const forecast = 'In 2024, Saudi Arabia imports of office furniture are forecast at SAR 2.4 million.';
  const report = await reportFor([{ html: '<h2>Forecast only.</h2><p>' + forecast + '</p>' }, independentRow],
    { aiProvider: inMemoryModel() });
  const [fact] = readings(report);
  assert.equal(report.modelMode, 'openai');
  assert.equal(fact.numeric.valueKind, 'forecast');
  assert.deepEqual(fact.citations.map(({ quote }) => quote), [forecast, 'Forecast only.']);
  assert.ok(fact.citations.every(({ evidenceId }) => report.evidenceRecords.some(({ id }) => id === evidenceId)));
});

test('R2: relative attributions resolve against each final URL, while unidentifiable labels and unsafe targets do not qualify', async () => {
  const make = (html, text) => ({ html: '<p>Original source: ' + html + '</p><p>' + text + '</p>' });
  const rel = '<a title="Secondary description" data-href="https://wrong.example/" href="../reports/current">Same link text</a>';
  const distinct = await reportFor([
    { ...make(rel, firstQualitative), finalUrl: 'https://final-first.example/docs/region/article' },
    { ...make(rel, secondQualitative), finalUrl: 'https://final-second.example/archive/region/article' }
  ]);
  assert.deepEqual(distinct.sourceDocuments.map(({ originalSourceUrl }) => originalSourceUrl),
    ['https://final-first.example/docs/reports/current', 'https://final-second.example/archive/reports/current']);
  assert.equal(distinct.resultStatus, 'complete');
  const unknown = await reportFor([
    make('<a href="javascript:void(0)">First report title</a>', firstQualitative),
    make('<a href="http://127.0.0.1/report">Second report title</a>', secondQualitative)
  ]);
  assert.deepEqual(unknown.sourceDocuments.map(({ originalSourceUrl }) => originalSourceUrl), [null, null]);
  assert.equal(unknown.coverage.independentBodySources, 0);
  assert.equal(unknown.facts.length, 2);
  assert.ok(unknown.evidenceRecords.some(({ excerpt }) => excerpt === 'Original source: First report title'));
  assert.equal((await reportFor([make('Report title A', firstQualitative), make('Report title B', secondQualitative)]))
    .coverage.independentBodySources, 0);
});

test('R3: equal country aliases retain original geography, and different periods or currencies remain separate', async () => {
  const [first, second] = conflictRows('USA');
  const equal = await reportFor([first, { html: second.html.replace('3.6', '2.4') }], { input: unitedStatesInput });
  assert.equal(equal.resultStatus, 'complete');
  assert.deepEqual(readings(equal).map(({ status, numeric }) => [status, numeric.geography]),
    [['supported', 'United States'], ['supported', 'USA']]);
  for (const html of [second.html.replace('2024', '2025'), second.html.replace('USD', 'SAR')]) {
    const separate = await reportFor([first, { html }], { input: unitedStatesInput });
    assert.ok(readings(separate).every(({ status }) => status === 'supported'));
  }
});

const ordinaryFigure = 'In 2023, Saudi Arabia imports of office furniture totaled SAR 3.6 million.';
const denial = 'This figure is not correct.';
const figureFacts = (report) => report.facts.filter(({ numeric }) => numeric);

for (const mode of ['local', 'openai', 'local_fallback']) {
  const aiProvider = mode === 'local' ? undefined : inMemoryModel(mode === 'local_fallback'
    ? (candidate) => { candidate.field = 'unverified_fixture_field'; } : null);
  test('R1-A: the immediately following denial still qualifies the closed section figure in ' + mode, async () => {
    const report = await reportFor([{ html: '<section><p>' + numericSentence + '</p></section><p>' + denial + '</p>' }, independentRow],
      { aiProvider });
    assert.equal(report.modelMode, mode);
    assert.equal(report.resultStatus, 'partial');
    assert.deepEqual(figureFacts(report), []);
    assert.ok(report.facts.some(({ value }) => value === secondQualitative));
    for (const text of [numericSentence, denial]) {
      assert.ok(report.evidenceRecords.some(({ excerpt, retrievedAt }) => excerpt === text && retrievedAt === date));
    }
  });

  test('R1-B: the in-paragraph denial only qualifies its own figure in ' + mode, async () => {
    const report = await reportFor([{ html: surveyedParagraph(ordinaryFigure) + '<p>' + numericSentence + ' ' + denial + '</p>' }, independentRow],
      { aiProvider });
    assert.equal(report.modelMode, mode);
    assert.equal(report.resultStatus, 'complete');
    assert.deepEqual(figureFacts(report).map(({ value, numeric, citations }) => [value, numeric.period, numeric.coverage,
      citations.map(({ quote }) => quote)]), [[3.6, '2023', 'reported_aggregate', [ordinaryFigure]]]);
  });
}

test('R1: a heading or independent intervening content breaks backward adjacency', async () => {
  for (const barrier of ['<h2>Methodological notes</h2>', '<p>For wholesale enquiries, consult the public directory.</p>',
    '<section><h2>Additional material</h2></section>']) {
    const report = await reportFor([{ html: '<section>' + surveyedParagraph(numericSentence) + '</section>' + barrier + '<p>' + denial + '</p>' }, independentRow]);
    assert.deepEqual(figureFacts(report).map(({ value }) => value), [2.4]);
    assert.equal(report.resultStatus, 'complete');
  }
});

test('R1: only the nearest figure receives the sample or forecast qualifier', async () => {
  const sample = await reportFor([{ html: '<p>' + ordinaryFigure + '</p><p>' + numericSentence + ' This figure is a sample.</p>' }, independentRow]);
  assert.deepEqual(figureFacts(sample).map(({ value, numeric, citations }) => [value, numeric.coverage,
    citations.map(({ quote }) => quote)]), [
    [3.6, 'reported_aggregate', [ordinaryFigure]], [2.4, 'sample', [numericSentence, 'This figure is a sample.']]
  ]);
  const forecast = numericSentence.replace('totaled', 'are forecast at');
  const observed = await reportFor([{ html: '<p>' + ordinaryFigure + ' ' + forecast + ' This figure is a forecast.</p>' }, independentRow]);
  assert.deepEqual(figureFacts(observed).map(({ value, numeric }) => [value, numeric.valueKind]), [[3.6, 'observed'], [2.4, 'forecast']]);
  assert.ok(figureFacts(observed)[0].citations.every(({ quote }) => quote !== 'This figure is a forecast.'));
});

test('R1: successive references qualify the same figure without spilling into the prior paragraph', async () => {
  const report = await reportFor([{ html: '<p>' + ordinaryFigure + '</p><p>' + numericSentence
    + ' This figure is a sample. This figure is not correct.</p>' }, independentRow]);
  assert.deepEqual(figureFacts(report).map(({ value }) => value), [3.6]);
});

test('R2: only a source value anchor belongs to a line-broken or inline original declaration', async () => {
  const original = 'https://shared-bureau.example/report';
  const linked = await reportFor([
    { html: '<p>Original source:<br><a href="' + original + '">Market Bureau report</a></p><p>' + firstQualitative + '</p>' },
    { html: '<p>Original source:<br><a href="' + original + '">Annual trade briefing</a>. See <a href="/help">notes</a>.</p><p>' + secondQualitative + '</p>' }
  ]);
  assert.equal(linked.resultStatus, 'partial');
  assert.equal(linked.coverage.independentBodySources, 1);
  assert.equal(linked.facts.length, 2);
  assert.ok(linked.sourceDocuments.every((doc) => doc.isReproduction && doc.originalSourceUrl === original));
  for (const label of ['Market Bureau report', 'Annual trade briefing']) {
    const record = linked.evidenceRecords.find(({ excerpt }) => excerpt === 'Original source: ' + label);
    assert.ok(record && linked.sourceDocuments.some(({ evidenceContext }) =>
      evidenceContext.some(({ evidenceId, links }) => evidenceId === record.id && links.includes(original))));
  }

  const unresolved = await reportFor([
    { html: '<p>Original source: Unidentified report. See <a href="/help">methodology</a>.</p><p>' + firstQualitative + '</p>' },
    { html: '<p>Original source:<br></p><p><a href="/terms">terms</a></p><p>' + secondQualitative + '</p>' }
  ]);
  assert.equal(unresolved.resultStatus, 'partial');
  assert.equal(unresolved.facts.length, 2);
  assert.ok(unresolved.sourceDocuments.every((doc) => doc.isReproduction && doc.originalSourceUrl === null));
  assert.ok(unresolved.evidenceRecords.some(({ excerpt }) => excerpt.includes('See methodology')));
});

test('R2: ordinary shared body anchors do not merge independent originals', async () => {
  const link = '<a href="https://shared-bureau.example/help">methodology</a>';
  const report = await reportFor([
    { html: '<p>See ' + link + '.</p>' + surveyedParagraph(firstQualitative) },
    { html: '<p>Read ' + link + '.</p>' + surveyedParagraph(secondQualitative) }
  ]);
  assert.equal(report.resultStatus, 'complete');
  assert.equal(report.coverage.independentBodySources, 2);
  assert.ok(report.sourceDocuments.every(({ isReproduction, originalSourceUrl }) => !isReproduction && originalSourceUrl === null));
});

test('R2-C: a period in the first source label does not settle a continuing multi-value declaration', async () => {
  const common = 'https://common-original.example/report';
  for (const punctuation of ['', '.']) {
    const report = await reportFor([firstQualitative, secondQualitative].map((observation, index) => ({
      html: '<p>Original source: <a href="https://original-' + index + '.example/report">First research' + punctuation
        + '</a> / <a href="' + common + '">Shared market bulletin</a></p><p>' + observation + '</p>'
    })));
    assert.equal(report.resultStatus, 'partial');
    assert.equal(report.coverage.independentBodySources, 0);
    assert.deepEqual(report.coverage.materialGaps, []);
    assert.deepEqual(report.facts.map(({ value }) => value), [firstQualitative, secondQualitative]);
    assert.ok(report.sourceDocuments.every(({ isReproduction, originalSourceUrl }) => isReproduction && originalSourceUrl === null));
    assert.equal(report.evidenceRecords.filter(({ excerpt }) => excerpt.startsWith('Original source:')
      && excerpt.includes('First research' + punctuation) && excerpt.includes('Shared market bulletin')).length, 2);
  }
});

test('R2-D: whitespace before the declaration period preserves targets and excludes the next sentence', async () => {
  const common = 'https://common-original.example/report';
  const distinct = ['https://original-one.example/report', 'https://original-two.example/report'];
  for (const [targets, count, status] of [[distinct, 2, 'complete'], [[common, common], 1, 'partial']]) {
    const report = await reportFor([firstQualitative, secondQualitative].map((observation, index) => ({
      html: '<p>Original source: <a href="' + targets[index] + '">Trade briefing ' + (index + 1)
        + '</a> &nbsp; . See <a href="https://ordinary.example/help">our methods</a>.</p><p>' + observation + '</p>'
    })));
    assert.deepEqual(report.sourceDocuments.map(({ originalSourceUrl }) => originalSourceUrl), targets);
    assert.equal(report.coverage.independentBodySources, count);
    assert.equal(report.resultStatus, status);
    assert.deepEqual(report.facts.map(({ value }) => value), [firstQualitative, secondQualitative]);
    assert.ok(report.evidenceRecords.some(({ excerpt }) => excerpt === 'See our methods.'));
  }
});

test('R2-E: punctuation inside or outside the anchor preserves attribution and the ordinary sentence', async () => {
  const own = ['https://original-one.example/report', 'https://original-two.example/report'];
  const shared = ['https://shared-original.example/report', 'https://shared-original.example/report'];
  const bodies = [firstQualitative, secondQualitative];
  for (const [targets, groups, status] of [[own, 2, 'complete'], [shared, 1, 'partial']]) {
    for (const inside of [false, true]) {
      const report = await reportFor(bodies.map((body, index) => {
        const label = 'Industry bulletin ' + (index + 1);
        const anchor = '<a href="' + targets[index] + '">' + label + (inside ? '.</a>' : '</a>.');
        return { html: '<p>Original source: ' + anchor + ' Browse <a href="https://ordinary.example/help">our methodology</a>.</p><p>' + body + '</p>' };
      }));
      assert.equal(report.resultStatus, status);
      assert.equal(report.coverage.independentBodySources, groups);
      assert.deepEqual(report.sourceDocuments.map(({ originalSource, originalSourceUrl }) => [originalSource, originalSourceUrl]),
        targets.map((url, index) => ['Industry bulletin ' + (index + 1), url]));
      assert.ok(report.evidenceRecords.some(({ excerpt }) => excerpt === 'Browse our methodology.'));
      const facts = report.facts.map(({ value, citations, status, applicability }) =>
        [value, citations.map(({ quote }) => quote), status, applicability.country]);
      assert.deepEqual(facts, bodies.map((body) => [body, [body], 'supported', 'target']));
      for (const body of bodies) {
        assert.ok(report.evidenceRecords.some(({ excerpt, retrievedAt }) => excerpt === body && retrievedAt === date));
      }
    }
  }
});

test('R2-E: a second direct source candidate cannot start a new sentence based on capitalization alone', async () => {
  const bodies = [firstQualitative, secondQualitative];
  for (const connector of ['', '<em>And</em> ']) {
    const report = await reportFor(bodies.map((body, index) => ({
      html: '<p>Original source: <a href="https://original-' + index + '.example/report"><strong>Trade bureau.</strong></a> '
        + connector + '<span><a href="https://shared-original.example/report">Shared bulletin</a></span></p><p>' + body + '</p>'
    })));
    assert.equal(report.resultStatus, 'partial');
    assert.equal(report.coverage.independentBodySources, 0);
    assert.ok(report.sourceDocuments.every(({ originalSourceUrl }) => originalSourceUrl === null));
    assert.equal(report.evidenceRecords.filter(({ excerpt }) =>
      excerpt.startsWith('Original source: Trade bureau.') && excerpt.endsWith('Shared bulletin')).length, 2);
    assert.deepEqual(report.facts.map(({ value }) => value), bodies);
  }
});

test('R2-C: unrecognized text between source candidates does not establish an independent sentence', async () => {
  const bodies = [firstQualitative, secondQualitative];
  for (const connector of ['and also', 'And also', '<em>And also</em>', 'Together with']) {
    const report = await reportFor(bodies.map((body, index) => ({
      html: '<p>Original source: <a href="https://original-' + index + '.example/report">Trade bureau.</a> '
        + connector + ' <span><a href="https://shared-original.example/report">Shared bulletin</a></span></p><p>' + body + '</p>'
    })));
    assert.equal(report.resultStatus, 'partial');
    assert.equal(report.coverage.independentBodySources, 0);
    assert.deepEqual(report.coverage.materialGaps, []);
    assert.ok(report.sourceDocuments.every(({ originalSourceUrl }) => originalSourceUrl === null));
    const declaration = 'Original source: Trade bureau. ' + connector.replace(/<[^>]+>/g, '') + ' Shared bulletin';
    assert.equal(report.sourceDocuments.filter(({ attributionEvidenceIds }) => attributionEvidenceIds.some((id) =>
      report.evidenceRecords.some((record) => record.id === id && record.excerpt === declaration))).length, 2);
    const facts = report.facts.map(({ value, citations, status, applicability }) =>
      [value, citations.map(({ quote }) => quote), status, applicability.country]);
    assert.deepEqual(facts, bodies.map((body) => [body, [body], 'supported', 'target']));
  }
});

test('R2-E: an inline link in a market observation preserves the same sentence and original source', async () => {
  const product = 'stainless steel kitchen sinks';
  const input = { ...defaultInput, product, country: { raw: 'VN', code: 'VN', name: 'Vietnam' } };
  const bodies = [
    'Vietnam retailers sell stainless steel kitchen sinks through specialist stores.',
    'In Vietnam, stainless steel kitchen sinks are distributed by home improvement wholesalers.'
  ];
  const targets = ['https://original-one.example/report', 'https://original-two.example/report'];
  const ordinary = 'https://ordinary.example/catalog';
  for (const [inside, linked] of [[true, false], [false, true], [true, true]]) {
    const report = await reportFor(bodies.map((body, index) => {
      const source = '<a href="' + targets[index] + '">Trade briefing' + (inside ? '.</a>' : '</a>.');
      const sentence = linked ? body.replace(product, '<a href="' + ordinary + '"><em>' + product + '</em></a>') : body;
      return { html: '<p>Original source: ' + source + ' ' + sentence + '</p>' };
    }), { input });
    assert.equal(report.resultStatus, 'complete');
    assert.equal(report.coverage.independentBodySources, 2);
    assert.deepEqual(report.coverage.materialGaps, []);
    assert.deepEqual(report.sourceDocuments.map(({ originalSource, originalSourceUrl }) => [originalSource, originalSourceUrl]),
      targets.map((url) => ['Trade briefing', url]));
    const facts = report.facts.map(({ value, citations, status, applicability }) =>
      [value, citations.map(({ quote }) => quote), status, applicability.country]);
    assert.deepEqual(facts, bodies.map((body) => [body, [body], 'supported', 'target']));
    assert.ok(report.sourceDocuments.every(({ evidenceContext }) => evidenceContext.every(({ links }) => !links.includes(ordinary))));
  }
});

test('R2-C: a coordinated source topic stays in the attribution excerpt across anchor layouts', async () => {
  const bodies = [firstQualitative, secondQualitative];
  const topic = ' on Saudi Arabia office furniture.';
  const title = 'Shared market bulletin';
  for (const layout of ['none', 'inside', 'outside']) {
    const candidate = '<a href="https://shared-original.example/report">' + title
      + (layout === 'inside' ? topic : '') + '</a>' + (layout === 'outside' ? topic : '');
    const report = await reportFor(bodies.map((body, index) => ({
      html: '<p>Original source: <a href="https://original-' + index + '.example/report">Trade bureau.</a> '
        + '<em>And also</em> ' + candidate + '</p><p>' + body + '</p>'
    })));
    assert.equal(report.resultStatus, 'partial');
    assert.equal(report.coverage.independentBodySources, 0);
    assert.deepEqual(report.coverage.materialGaps, []);
    const declaration = 'Original source: Trade bureau. And also ' + title + (layout === 'none' ? '' : topic);
    for (const { originalSourceUrl, attributionEvidenceIds } of report.sourceDocuments) {
      assert.equal(originalSourceUrl, null);
      assert.ok(report.evidenceRecords.some(({ id, excerpt }) => attributionEvidenceIds.includes(id) && excerpt === declaration));
    }
    const facts = report.facts.map(({ value, citations, status, applicability }) =>
      [value, citations.map(({ quote }) => quote), status, applicability.country]);
    assert.deepEqual(facts, bodies.map((body) => [body, [body], 'supported', 'target']));
  }
});

test('R2-E: a coordinated market sentence is preserved with punctuation on either side of the anchor', async () => {
  const bodies = ['And also ' + firstQualitative, 'And also ' + secondQualitative.replace(/^In /, 'in ')];
  const targets = ['https://original-one.example/report', 'https://original-two.example/report'];
  const ordinary = 'https://ordinary.example/catalog';
  for (const punctuation of ['</a>.', '.</a>']) {
    const report = await reportFor(bodies.map((body, index) => {
      const source = '<a href="' + targets[index] + '">Market briefing' + punctuation;
      const sentence = body.replace('office furniture', '<a href="' + ordinary + '">office furniture</a>');
      return { html: '<p>Original source: ' + source + ' ' + sentence + '</p>' };
    }));
    assert.equal(report.resultStatus, 'complete');
    assert.equal(report.coverage.independentBodySources, 2);
    assert.deepEqual(report.coverage.materialGaps, []);
    assert.deepEqual(report.sourceDocuments.map(({ originalSource, originalSourceUrl }) => [originalSource, originalSourceUrl]),
      targets.map((url) => ['Market briefing', url]));
    for (const { attributionEvidenceIds, evidenceContext } of report.sourceDocuments) {
      assert.ok(report.evidenceRecords.some(({ id, excerpt }) =>
        attributionEvidenceIds.includes(id) && /^Original source: Market briefing\.?$/u.test(excerpt)));
      assert.ok(evidenceContext.every(({ links }) => !links.includes(ordinary)));
    }
    const facts = report.facts.map(({ value, citations, status, applicability }) =>
      [value, citations.map(({ quote }) => quote), status, applicability.country]);
    assert.deepEqual(facts, bodies.map((body) => [body, [body], 'supported', 'target']));
  }
});


const localizedCases = [
  {
    language: 'Vietnamese',
    input: { ...defaultInput, product: '不锈钢厨房水槽', country: { raw: 'VN', code: 'VN', name: 'Vietnam' } },
    direct: 'Tại Việt Nam, các nhà phân phối cung cấp chậu rửa chén inox qua các đại lý địa phương.',
    passive: 'Chậu rửa bát bằng thép không gỉ được phân phối tại Việt Nam qua các cửa hàng chuyên doanh.',
    display: 'Tại Việt Nam, các nhà bán lẻ trưng bày chậu rửa chén inox tại các phòng trưng bày chuyên doanh.',
    displayWithoutChannel: 'Tại Việt Nam, các nhà bán lẻ trưng bày chậu rửa chén inox.',
    seller: 'Chúng tôi cung cấp chậu rửa bếp inox tại Việt Nam.',
    catalog: 'Chậu rửa chén inox',
    headings: ['Ví dụ minh họa.', 'Dự báo thị trường.', 'Chỉ dành cho xuất khẩu.'],
    sourceLabel: 'Đăng lại từ',
    rejects: [
      'Các nhà phân phối không cung cấp chậu rửa chén inox tại Việt Nam.',
      'Các nhà phân phối cung cấp chậu rửa chén inox tại Việt Nam chỉ để xuất khẩu.',
      'Các nhà phân phối tại Việt Nam cung cấp chậu rửa chén inox cho thị trường Đức.',
      'Văn phòng tại Việt Nam giới thiệu chậu rửa chén inox trong danh mục.',
      'Danh mục: Chậu rửa chén inox tại Việt Nam.',
      'Ví dụ: các nhà phân phối cung cấp chậu rửa chén inox tại Việt Nam.',
      'Các nhà phân phối dự kiến cung cấp chậu rửa chén inox tại Việt Nam.',
      'Tại Việt Nam, công ty từng ngừng cung cấp chậu rửa chén inox.',
      'Các nhà phân phối cung cấp chậu rửa chén tại Việt Nam.',
      'Các nhà phân phối cung cấp vòi nước inox và chậu rửa chén tại Việt Nam.',
      'Các nhà phân phối cung cấp chậu rửa chén inox tại Việt Nam và Thái Lan.',
      'Các nhà phân phối cung cấp 120 chậu rửa chén inox tại Việt Nam.',
      'Các nhà phân phối cung cấp chậu rửa chén inox tại Việt Nam?'
    ]
  },
  {
    language: 'Arabic',
    input: defaultInput,
    direct: 'في السعودية، يبيع تجار التجزئة أثاث المكاتب عبر صالات عرض متخصصة.',
    passive: 'يُوَزَّع الأثاث المكتبي في المملكة العربية السعودية عبر موزعين محليين.',
    display: 'في السعودية، يعرض تجار التجزئة أثاث المكاتب في صالات عرض متخصصة.',
    displayWithoutChannel: 'في السعودية، يعرض تجار التجزئة أثاث المكاتب.',
    seller: 'نبيع أثاثًا مكتبيًا في السعودية.',
    catalog: 'الأثاث المكتبي',
    headings: ['مثال افتراضي.', 'توقعات السوق.', 'للتصدير فقط.'],
    sourceLabel: 'إعادة نشر عن',
    rejects: [
      'لا يبيع تجار التجزئة أثاث المكاتب في السعودية.',
      'يبيع تجار التجزئة أثاث المكاتب في السعودية للتصدير فقط.',
      'يبيع تجار التجزئة في السعودية أثاث المكاتب إلى ألمانيا.',
      'مكتبنا في السعودية يعرض أثاث المكاتب في الكتالوج.',
      'كتالوج أثاث المكاتب في السعودية.',
      'على سبيل المثال، يبيع تجار التجزئة أثاث المكاتب في السعودية.',
      'من المتوقع أن يبيع تجار التجزئة أثاث المكاتب في السعودية.',
      'في السعودية، شركة توقفت عن أن تبيع أثاث المكاتب.',
      'يبيع تجار التجزئة أثاث المنازل في السعودية.',
      'يبيع تجار التجزئة أثاث المكاتب في السعودية والإمارات.',
      'يبيع تجار التجزئة ١٢٠ قطعة من أثاث المكاتب في السعودية.',
      'يبيع تجار التجزئة أثاث المكاتب في السعودية؟'
    ]
  }
];

for (const { language, input, direct, passive, seller, display, displayWithoutChannel, catalog, headings, sourceLabel, rejects } of localizedCases) {
  test('R3.1: literal ' + language + ' market claims require the new recipe and retain the source wording', async () => {
    const { describeObservation } = await import('../../src/market-research/observations.js');
    for (const excerpt of [direct, passive, seller, display]) {
      const record = { excerpt, sourceType: 'public_page' };
      const fact = describeObservation(record, input, 'market-report-v11');
      assert.equal(fact?.value, excerpt);
      assert.deepEqual([fact.country, fact.product, fact.strength, fact.numeric], ['target', 'target', 'body', undefined]);
      assert.equal(describeObservation({ ...record, sourceType: 'search_snippet' }, input, 'market-report-v11')?.strength, 'snippet');
      for (let version = 1; version <= 10; version++) {
        assert.equal(describeObservation(record, input, 'market-report-v' + version), null);
      }
    }
  });

  test('R3.1: ' + language + ' addresses, mixed destinations, examples, quantities and other unsupported text stay out of facts', async () => {
    const { describeObservation } = await import('../../src/market-research/observations.js');
    for (const excerpt of [...rejects, displayWithoutChannel]) {
      assert.equal(describeObservation({ excerpt, sourceType: 'public_page' }, input, 'market-report-v11'), null, excerpt);
    }
  });

  test('R3.1: ' + language + ' market facts retain citations and same-source or directory evidence cannot increase the independent count', async () => {
    const report = await reportFor([
      { html: surveyedParagraph(direct) },
      { html: surveyedParagraph(passive) },
      { publisher: 'Review publishing bureau 1', html: surveyedParagraph(direct) },
      { html: '<ul><li>' + catalog + '</li></ul>' }
    ], { input });
    assert.equal(report.recipeVersion, 'market-report-v14');
    assert.equal(report.resultStatus, 'complete');
    assert.equal(report.coverage.independentBodySources, 2);
    assert.deepEqual([...new Set(report.facts.map(({ value }) => value))].sort(), [direct, passive].sort());
    for (const { value, numeric, citations, applicability, status } of report.facts) {
      assert.equal(numeric, undefined);
      assert.equal(status, 'supported');
      assert.deepEqual(applicability, { country: 'target', product: 'target', source: 'body' });
      assert.equal(citations[0].quote, value);
      assert.ok(report.evidenceRecords.some(({ id, excerpt, retrievedAt }) =>
        id === citations[0].evidenceId && excerpt === value && retrievedAt === date));
    }
    const directory = report.sourceDocuments.find(({ url }) => url === 'https://review-source-4.example/article');
    assert.ok(directory?.catalogEntries?.some(({ evidenceId, marketApplicability }) => marketApplicability === 'unknown'
      && report.evidenceRecords.some(({ id, excerpt }) => id === evidenceId && excerpt === catalog)));
  });

  test('R3.1: scoped ' + language + ' examples, forecasts and export-only labels keep their excerpts out of market facts', async () => {
    const report = await reportFor([{
      publisher: null,
      html: '<p>Original source: <a href="https://original-bulletin.example/market-report">Market bulletin</a></p>'
        + headings.map((heading) => '<h2>' + heading + '</h2><p>' + direct + '</p>').join('')
        + '<h2>Market bulletin</h2><p>' + passive + '</p>'
    }], { input });
    assert.deepEqual(report.facts.map(({ value }) => value), [passive]);
    assert.equal(report.coverage.independentBodySources, 1);
    for (const excerpt of [...headings, direct, passive]) {
      assert.ok(report.evidenceRecords.some((record) => record.excerpt === excerpt));
    }
  });

  test('R3.1: native ' + language + ' attribution ties differently worded reposts to one original source', async () => {
    const url = 'https://common-language-source.example/report';
    const label = sourceLabel + ': Market bulletin';
    const report = await reportFor([direct, passive].map((excerpt) => ({
      html: '<p>' + sourceLabel + ': <a href="' + url + '">Market bulletin</a>.</p><p>' + excerpt + '</p>'
    })), { input });
    assert.equal(report.resultStatus, 'partial');
    assert.equal(report.coverage.independentBodySources, 1);
    assert.deepEqual(report.facts.map(({ value }) => value), [direct, passive]);
    for (const { isReproduction, originalSourceUrl, attributionEvidenceIds } of report.sourceDocuments) {
      assert.equal(isReproduction, true);
      assert.equal(originalSourceUrl, url);
      assert.ok(report.evidenceRecords.some(({ id, excerpt }) => attributionEvidenceIds.includes(id) && excerpt === label));
    }
  });
}

test('R3.1: an input using a known local alias still accepts English source observations, figures and catalogs', async () => {
  const { describeObservation, matchesCatalogTitle } = await import('../../src/market-research/observations.js');
  const input = { ...localizedCases[0].input, product: 'chậu rửa bát inox' };
  const sentence = 'In Việt Nam, specialist retailers sell stainless steel kitchen sinks through hardware stores.';
  const amount = 'In 2024, Vietnam imports of stainless steel kitchen sinks totaled VND 2 million.';
  for (const excerpt of [sentence, amount]) {
    const record = { excerpt, sourceType: 'public_page' };
    assert.equal(describeObservation(record, input, 'market-report-v11')?.product, 'target');
    assert.notEqual(describeObservation(record, input, 'market-report-v10')?.product, 'target');
  }
  assert.equal(matchesCatalogTitle('Stainless steel kitchen sink undermount', input, 'market-report-v11'), true);
  assert.equal(matchesCatalogTitle('Chậu rửa bát inox lắp âm', input, 'market-report-v11'), true);
});
