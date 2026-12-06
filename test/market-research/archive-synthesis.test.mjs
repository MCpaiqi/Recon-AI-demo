import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { collectArchivedMarket, currentSource, fixtureDate, loadReplaySource, readArchivedPages, sha256 } from './archived-page-replay.mjs';

const reports = [
  ['b04a9077-19d2-41eb-9e91-7a2406fa4777', 'c5ede9b8ece56ed41daa569a4f6802dbcbd3e012dac0e6f18a4c6c6dc7c1d285'],
  ['af661d4e-c3cf-403c-96cb-fe5a4de73f53', '8198cd5a7b8703353609a581a7bbaeae565f0fc5ec1afd7f6c91c02871acc3a4'],
  ['2af769eb-b7bb-415c-b7c4-df022223725b', '0745547daf1b795d06da4db7384890384bcd2e08b31b34652376ce44bea37257']
];
const saReportId = reports[1][0];
const unknownFactId = 'fact_ev_00000000-0000-4000-8000-000000000000';
const scopeEvidenceId = 'ev_00000000-0000-4000-8000-000000000001';
const scopeFactId = 'fact_' + scopeEvidenceId;
const editMarker = 'FORGED_FACT_EDIT';
const numberMarker = 'FORGED_NUMBER_FACT';
const routes = ['/v1/responses', '/v1/chat/completions'];

const exact = (actual, expected, label) => assert.ok(isDeepStrictEqual(actual, expected), label);
const sortEvidenceReferences = (items) => items.map((item) => ({ ...item, evidenceIds: [...item.evidenceIds].sort() }));

async function copyArchive(archive, isolatedDirectory) {
  const source = path.join(archive, 'reports', 'live');
  const scopes = (await fs.readdir(source, { withFileTypes: true }))
    .filter((item) => item.isDirectory() && /^[a-f\d]{64}$/u.test(item.name));
  const originals = new Map();
  for (const { name } of scopes) {
    const scope = path.join(source, name);
    const fileNames = await fs.readdir(scope);
    for (const [id, hash] of reports) {
      const file = id + '.json';
      if (!fileNames.includes(file)) continue;
      assert.ok(!originals.has(id), 'unexpected duplicate report');
      const original = path.join(scope, file);
      const bytes = await fs.readFile(original);
      assert.equal(sha256(bytes), hash, 'documented archive SHA-256 for ' + id);
      const copyDirectory = path.join(isolatedDirectory, 'live', name);
      await fs.mkdir(copyDirectory, { recursive: true });
      const copy = path.join(copyDirectory, file);
      await fs.writeFile(copy, bytes);
      originals.set(id, { original, copy, bytes, hash });
    }
  }
  assert.equal(originals.size, reports.length);
  return originals;
}

async function withModel(OpenAIJsonProvider, candidates, checkInput, work) {
  const requests = [];
  let requestError;
  const server = http.createServer(async (request, response) => {
    try {
      const index = requests.push(request.url) - 1;
      assert.equal(request.method, 'POST');
      assert.equal(request.url, routes[index]);
      assert.ok(index < candidates.length, 'unexpected extra model attempt');
      let raw = '';
      for await (const chunk of request) raw += chunk;
      const payload = JSON.parse(raw);
      const messages = payload.input ?? payload.messages;
      const prompt = messages.find(({ role }) => role === 'user').content;
      checkInput(JSON.parse(prompt.slice(prompt.indexOf('\n') + 1)));
      const content = JSON.stringify(candidates[index]);
      const envelope = index === 0 ? { output_text: content } : { choices: [{ message: { content } }] };
      response.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' });
      response.end(JSON.stringify(envelope));
    } catch (error) {
      requestError = error instanceof SyntaxError ? new Error('Unexpected loopback request format') : error;
      response.writeHead(400, { Connection: 'close' });
      response.end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const baseUrl = 'http://127.0.0.1:' + server.address().port;
  const fetch = globalThis.fetch;
  let blocked = 0;
  globalThis.fetch = (target, options) => {
    if (!routes.some((route) => target === baseUrl + route)) {
      blocked += 1;
      throw new Error('Unexpected external transport during replay');
    }
    return fetch(target, options);
  };
  try {
    const provider = new OpenAIJsonProvider({ apiKey: 'offline-replay', baseUrl, model: 'gpt-6.1-sol' });
    const result = await work(provider);
    if (requestError) throw requestError;
    assert.equal(blocked, 0);
    assert.deepEqual(requests, routes.slice(0, candidates.length));
    return result;
  } finally {
    globalThis.fetch = fetch;
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections?.();
    await closed;
  }
}

async function replay({ load }, input, acquisition, candidates, checkInput) {
  const [{ createRunBudget }, { synthesizeMarketEvidence }, { OpenAIJsonProvider }] = await Promise.all([
    load('src/lead-discovery/acquisition/run-budget.js'), load('src/market-research/synthesis.js'),
    load('src/providers/openai-json-provider.js')
  ]);
  const budget = createRunBudget({ limits: { maxSearchCalls: 0, maxPageRequests: 0, activeTimeoutMs: 10000 } });
  try {
    const synthesis = await withModel(OpenAIJsonProvider, candidates, checkInput, (aiProvider) => synthesizeMarketEvidence(
      { input, acquisition, budget }, { aiProvider, maxModelRequests: candidates.length }
    ));
    assert.deepEqual(budget.snapshot().used, { search: 0, page: 0 });
    return synthesis;
  } finally { budget.dispose(); }
}

function assertModelOutcome(synthesis, codes) {
  const accepted = codes.at(-1) === null;
  assert.equal(synthesis.modelMode, accepted ? 'openai' : 'local_fallback');
  assert.deepEqual(synthesis.modelExecutions.map(({ attemptId, protocol, status, httpStatus, reason, validation }) =>
    ({ attemptId, protocol, status, httpStatus, reason, validation })), codes.map((rejectionCode, index) => ({
    attemptId: 'model_' + (index + 1), protocol: ['responses', 'chat_completions'][index], httpStatus: 200,
    status: rejectionCode ? 'failed' : 'succeeded', reason: rejectionCode ? 'model_candidate_rejected' : null,
    validation: { json: 'parsed', business: rejectionCode ? 'rejected' : 'accepted', rejectionCode }
  })));
  assert.equal(synthesis.reasons.some(({ code }) => code === 'MARKET_MODEL_PROTOCOL_FALLBACK'), accepted && codes.length > 1);
  assert.equal(synthesis.reasons.some(({ code }) => code === 'MARKET_MODEL_LOCAL_FALLBACK'), !accepted);
  return accepted;
}

async function withArchive({ load }, archivedDirectory, t, work) {
  const { JsonMarketReportRepository } = await load('src/market-research/json-report-repository.js');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'market-archive-replay-'));
  try {
    const originals = await copyArchive(archivedDirectory, directory);
    try {
      const repository = new JsonMarketReportRepository({ directory, evidenceOrigin: 'live' });
      for (const [id] of reports) {
        exact(await repository.getReport(id), JSON.parse(originals.get(id).bytes.toString('utf8')), 'exact historical readback for ' + id);
      }
      await work(await repository.getReport(saReportId));
    } finally {
      for (const [id, { original, copy, bytes, hash }] of originals) {
        const current = await fs.readFile(original);
        assert.ok(current.equals(bytes), 'unchanged archive report bytes for ' + id);
        assert.ok((await fs.readFile(copy)).equals(bytes), 'unchanged isolated report bytes for ' + id);
        assert.equal(sha256(current), hash);
        t.diagnostic(id + ' SHA-256 ' + hash);
      }
    }
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

const [mode, reportArchive, replayDirectory, ...extra] = process.argv.slice(2);
if (mode && (!['--legacy-v12', '--current-v14'].includes(mode) || extra.length || !reportArchive || !replayDirectory
  || ![reportArchive, replayDirectory].every((directory) => path.isAbsolute(directory)))) {
  throw new Error('Usage: archive-synthesis.test.mjs --legacy-v12 <absolute-R3.2-report-archive> <absolute-sealed-v12-source>\n'
    + '       archive-synthesis.test.mjs --current-v14 <absolute-R3.2-report-archive> <absolute-R4.2-HTML-archive>');
}
if (!mode) test('archived market synthesis', { skip: 'Use --legacy-v12 or --current-v14 with the sealed archive directories' }, () => {});

if (mode === '--legacy-v12') test('R3.2 v11 SA archive model replay through sealed v12 production code', async (t) => {
  const sourceTree = await loadReplaySource(replayDirectory, 'market-report-v12');
  const { buildMarketReportDraft, defaultSummaryFactIds, validateMarketReport } = sourceTree.reportModel;
  await withArchive(sourceTree, reportArchive, t, async (archived) => {
    assert.equal(archived.recipeVersion, 'market-report-v11');
    assert.equal(archived.resultStatus, 'partial');
    assert.equal(archived.modelMode, 'local_fallback');
    assert.equal(archived.coverage.independentBodySources, 0);
    assert.deepEqual(archived.facts.map(({ status }) => status).sort(), ['inferred', 'supported', 'supported']);
    assert.ok(archived.facts.every(({ applicability }) => applicability.country === 'target' && applicability.product === 'target'));

    const { input, evidenceRecords, sourceDocuments, queryPlan, queryExecutions, searchObservations, pageExecutions } = archived;
    const acquisition = { evidenceRecords, sourceDocuments, queryPlan, queryExecutions, searchObservations, pageExecutions, reasons: [] };
    const body = archived.facts.filter(({ applicability }) => applicability.source === 'body').at(-1);
    const snippet = archived.facts.find(({ applicability }) => applicability.source === 'snippet');
    const valid = { selectedFactIds: [body.id, snippet.id], summaryFactIds: [body.id],
      analysis: [{ kind: 'source_scope', factIds: [body.id] }, { kind: 'verify_snippet', factIds: [snippet.id] }] };
    const unknown = { ...valid, selectedFactIds: [unknownFactId, snippet.id] };
    const wrongSemantics = { ...valid, analysis: [{ kind: 'verify_snippet', factIds: [body.id] }] };

    // Every real SA fact is in scope. This one additional test-only observation is never archived or published.
    const scopeFixture = { id: scopeEvidenceId, sourceType: 'search_snippet', sourceUrl: 'https://replay.example/scope',
      title: 'Replay scope test', origin: 'fixture', retrievedAt: archived.generatedAt, publishedAt: null, eventAt: null,
      excerpt: 'Middle East retailers carry stainless steel kitchen sinks in specialist showrooms.',
      provider: 'replay', sourceRecordId: null };
    const scopeCandidate = { ...valid, selectedFactIds: [...valid.selectedFactIds, scopeFactId], summaryFactIds: [scopeFactId] };
    const cases = [
      { name: '01 accepts a grounded partial selection', candidates: [valid], codes: [null] },
      { name: '02 rejects an unknown ID', candidates: [unknown], codes: ['UNKNOWN_FACT_ID'] },
      { name: '03 rejects a repeated ID', candidates: [{ ...valid, selectedFactIds: [body.id, body.id] }], codes: ['DUPLICATE_FACT_ID'] },
      { name: '04 rejects non-target summary with an isolated scope fixture',
        candidates: [scopeCandidate], codes: ['INVALID_SUMMARY_SCOPE'], fixture: true },
      { name: '05 rejects an unknown analysis kind',
        candidates: [{ ...valid, analysis: [{ kind: 'invented_analysis', factIds: [body.id] }] }], codes: ['INVALID_ANALYSIS_KIND'] },
      { name: '06 rejects snippet analysis grounded only by a body fact',
        candidates: [wrongSemantics], codes: ['INVALID_ANALYSIS_SEMANTICS'] },
      { name: '07 rejects a fact text modification',
        candidates: [{ ...valid, [editMarker]: [{ factId: body.id, value: editMarker }] }], codes: ['INVALID_OUTPUT_SHAPE'] },
      { name: '08 rejects an invented numeric fact',
        candidates: [{ ...valid, facts: [{ field: numberMarker, value: 99 }] }], codes: ['INVALID_OUTPUT_SHAPE'] },
      { name: '09 falls back to accepted Chat after a Responses business rejection',
        candidates: [unknown, valid], codes: ['UNKNOWN_FACT_ID', null] },
      { name: '10 falls back locally after both protocols reject candidates',
        candidates: [unknown, wrongSemantics], codes: ['UNKNOWN_FACT_ID', 'INVALID_ANALYSIS_SEMANTICS'] }
    ];
    for (const { name, candidates, codes, fixture } of cases) {
      await t.test(name, async () => {
        const source = structuredClone(acquisition);
        if (fixture) source.evidenceRecords.push(scopeFixture);
        const synthesis = await replay(sourceTree, input, source, candidates, (selection) => {
          exact(selection.input, input, 'unchanged prompt market input');
          const observations = new Map(selection.observations.map((fact) => [fact.factId, fact]));
          const promptEvidence = new Map(selection.evidence.map((record) => [record.id, record]));
          assert.equal(observations.size, archived.facts.length + Number(Boolean(fixture)));
          for (const fact of archived.facts) {
            const proposed = observations.get(fact.id);
            assert.ok(proposed, 'expected archived fact in prompt');
            exact(proposed.value, fact.value, 'unchanged prompt fact value');
            exact(proposed.citations, fact.citations, 'unchanged prompt citations');
            exact(proposed.applicability, fact.applicability, 'unchanged prompt applicability');
            assert.equal(proposed.status, fact.status);
            for (const id of fact.evidenceIds) {
              const observed = evidenceRecords.find((record) => record.id === id);
              const document = sourceDocuments.find(({ evidenceIds }) => evidenceIds.includes(id));
              const entry = promptEvidence.get(id);
              assert.ok(entry, 'expected provenance for prompt citation');
              assert.ok(entry.sourceUrl === observed.sourceUrl && entry.sourceType === observed.sourceType,
                'unchanged prompt source and scope');
              assert.ok(entry.publisher === (document?.publisher ?? null)
                && entry.originalSource === (document?.originalSource ?? null)
                && entry.originalSourceUrl === (document?.originalSourceUrl ?? null)
                && entry.isReproduction === (document?.isReproduction ?? null), 'unchanged prompt source attribution');
            }
          }
          if (fixture) {
            assert.equal(observations.get(scopeFactId).applicability.country, 'broader');
          }
        });

        const accepted = assertModelOutcome(synthesis, codes);
        const byId = new Map(synthesis.facts.map((fact) => [fact.id, fact]));
        assert.equal(byId.size, archived.facts.length + Number(Boolean(fixture)));
        assert.equal(synthesis.facts.length, byId.size);
        for (const fact of archived.facts) exact(byId.get(fact.id), fact, 'unchanged archived fact and citations');

        if (fixture) {
          assert.equal(byId.get(scopeFactId).applicability.country, 'broader');
          assert.deepEqual(synthesis.summaryFactIds, defaultSummaryFactIds(archived.facts));
          return;
        }
        const draft = buildMarketReportDraft({ input, acquisition: source, synthesis, previousReportId: null,
          evidenceOrigin: archived.evidenceOrigin, generatedAt: archived.generatedAt,
          budgetUsage: { ...archived.budgetUsage, modelRequests: codes.length } });
        assert.equal(validateMarketReport({ ...draft, id: archived.id, version: 1 }), true);
        assert.equal(draft.recipeVersion, 'market-report-v12');
        assert.equal(draft.resultStatus, 'partial');
        assert.equal(draft.coverage.independentBodySources, 0);
        exact(draft.evidenceRecords, evidenceRecords, 'unchanged source evidence');
        exact(draft.sourceDocuments, sourceDocuments, 'unchanged source attribution');
        // Server follow-up hyperlinks may follow the selected report facts in a different order.
        exact(sortEvidenceReferences(draft.uncertainties), sortEvidenceReferences(archived.uncertainties),
          'unchanged server-derived uncertainties and reference membership');
        exact(sortEvidenceReferences(draft.nextSteps), sortEvidenceReferences(archived.nextSteps),
          'unchanged server-derived next steps and reference membership');
        assert.ok(!JSON.stringify(draft).includes(editMarker) && !JSON.stringify(draft).includes(numberMarker));
        if (accepted) {
          assert.deepEqual(draft.summary.factIds, valid.summaryFactIds);
          assert.deepEqual(draft.facts.slice(0, valid.selectedFactIds.length).map(({ id }) => id), valid.selectedFactIds);
          assert.deepEqual(draft.analysis.map(({ kind, factIds }) => ({ kind, factIds })), valid.analysis);
        } else {
          exact(draft.summary, archived.summary, 'unchanged local summary');
          exact(draft.analysis, archived.analysis, 'unchanged local analysis');
        }
      });
    }
  });
});

if (mode === '--current-v14') test('R4.2 SA HTML rebuilds current v14 evidence for offline model replay', async (t) => {
  const sourceTree = await loadReplaySource(currentSource, 'market-report-v14');
  const { buildMarketReportDraft, validateMarketReport } = sourceTree.reportModel;
  const { synthesizeMarketEvidence } = await sourceTree.load('src/market-research/synthesis.js');
  await withArchive(sourceTree, reportArchive, t, async () => {
    const pages = await readArchivedPages(replayDirectory);
    const { input, acquisition, budget, budgetUsage } = await collectArchivedMarket(sourceTree, 'SA', pages.slice(1));
    const storedAcquisition = structuredClone(acquisition);
    let local;
    try {
      local = await synthesizeMarketEvidence({ input, acquisition, budget }, { maxModelRequests: 0 });
      assert.equal(local.modelExecutions.length, 0);
    } finally {
      budget.dispose();
    }
    const buildDraft = (synthesis, modelRequests) => {
      const draft = { ...buildMarketReportDraft({ input, acquisition, synthesis, previousReportId: null,
        evidenceOrigin: 'fixture', generatedAt: fixtureDate, budgetUsage: { ...budgetUsage, modelRequests } }),
        id: '1ccafe00-9b6f-472e-985c-26760a39a1e9', version: 1 };
      assert.equal(validateMarketReport(draft), true);
      assert.equal(draft.recipeVersion, 'market-report-v14');
      return draft;
    };
    const baseline = buildDraft(local, 0);
    const facts = new Map(baseline.facts.map((fact) => [fact.id, fact]));
    const docs = new Map(pages.slice(1).map(({ id, url }) => [id, acquisition.sourceDocuments.find((doc) => doc.url === url)]));
    const jawdah = baseline.facts.find(({ evidenceIds }) => docs.get('jawdah').evidenceIds.includes(evidenceIds[0]));
    const matrix = baseline.facts.find(({ evidenceIds }) => docs.get('matrix').evidenceIds.includes(evidenceIds[0]));
    assert.equal(facts.size, 2);
    assert.equal(jawdah.citations[0].quote,
      'Jawdah Industrial Co. Ltd. supplies stainless steel kitchen sinks for residential, commercial, hospitality, food service and industrial projects in Saudi Arabia.');
    assert.equal(matrix.citations[0].quote, 'Hinox positions itself as a manufacturer of stainless steel kitchen sinks and restaurant equipment in Saudi Arabia.');
    assert.ok(!baseline.facts.some(({ numeric }) => numeric));
    assert.equal(baseline.resultStatus, 'partial');
    assert.equal(baseline.coverage.independentBodySources, 1);
    assert.deepEqual(baseline.coverage.independentSourceGroups.filter(({ qualifies }) => qualifies).map(({ originKeys }) => originKeys),
      [['jawdah industrial']]);
    assert.ok(acquisition.evidenceRecords.every(({ origin }) => origin === 'fixture'));

    const valid = { selectedFactIds: [jawdah.id], summaryFactIds: [jawdah.id], analysis: [{ kind: 'source_scope', factIds: [jawdah.id] }] };
    const unknown = { ...valid, selectedFactIds: [unknownFactId] };
    const wrongSemantics = { ...valid, analysis: [{ kind: 'verify_snippet', factIds: [jawdah.id] }] };
    const cases = [
      ['accepts a grounded selection and retains the unselected Matrix observation', [valid], [null]],
      ['rejects an unknown observation ID', [unknown], ['UNKNOWN_FACT_ID']],
      ['rejects duplicate selected IDs', [{ ...valid, selectedFactIds: [jawdah.id, jawdah.id] }], ['DUPLICATE_FACT_ID']],
      ['rejects a summary citing a known but unselected observation', [{ ...valid, summaryFactIds: [matrix.id] }], ['INVALID_SUMMARY_SCOPE']],
      ['rejects an unknown analysis kind',
        [{ ...valid, analysis: [{ kind: 'invented_analysis', factIds: [jawdah.id] }] }], ['INVALID_ANALYSIS_KIND']],
      ['rejects analysis citing a known but unselected observation',
        [{ ...valid, analysis: [{ kind: 'source_scope', factIds: [matrix.id] }] }], ['INVALID_ANALYSIS_REFERENCE']],
      ['rejects snippet analysis citing a body observation', [wrongSemantics], ['INVALID_ANALYSIS_SEMANTICS']],
      ['rejects a proposed edit to a grounded fact',
        [{ ...valid, facts: [{ ...jawdah, value: editMarker }] }], ['INVALID_OUTPUT_SHAPE']],
      ['rejects a proposed fabricated numeric fact',
        [{ ...valid, facts: [{ field: numberMarker, value: 99 }] }], ['INVALID_OUTPUT_SHAPE']],
      ['accepts Chat after Responses rejects an unknown observation', [unknown, valid], ['UNKNOWN_FACT_ID', null]],
      ['uses local synthesis when both protocols reject the result', [unknown, wrongSemantics],
        ['UNKNOWN_FACT_ID', 'INVALID_ANALYSIS_SEMANTICS']]
    ];
    const expectedObservations = baseline.facts.map(({ id: factId, field, value, citations, applicability, status }) =>
      ({ factId, field, value, citations, applicability, status }));
    const records = new Map(acquisition.evidenceRecords.map((record) => [record.id, record]));
    const expectedEvidence = baseline.facts.flatMap(({ evidenceIds }) => evidenceIds.map((id) => {
      const { sourceType, sourceUrl, retrievedAt, publishedAt } = records.get(id);
      const { publisher, originalSource, originalSourceUrl, isReproduction } = acquisition.sourceDocuments
        .find(({ evidenceIds }) => evidenceIds.includes(id));
      return { id, sourceType, sourceUrl, retrievedAt, publishedAt, publisher, originalSource, originalSourceUrl, isReproduction };
    }));
    for (const [name, candidates, codes] of cases) {
      await t.test(name, async () => {
        const synthesis = await replay(sourceTree, input, acquisition, candidates, (selection) => {
          exact(selection.input, input, 'unchanged prompt market input');
          assert.deepEqual(selection.observations, expectedObservations, 'exact observations and citations');
          assert.deepEqual(selection.evidence, expectedEvidence, 'exact evidence provenance');
        });
        const accepted = assertModelOutcome(synthesis, codes);
        const draft = buildDraft(synthesis, codes.length);
        exact(acquisition, storedAcquisition, 'unchanged rebuilt acquisition');
        exact(new Map(draft.facts.map((fact) => [fact.id, fact])), facts, 'all grounded facts and citations retained');
        assert.equal(draft.facts.length, facts.size);
        exact(draft.evidenceRecords, baseline.evidenceRecords, 'unchanged source evidence');
        exact(draft.sourceDocuments, baseline.sourceDocuments, 'unchanged per-evidence attribution');
        exact(draft.coverage, baseline.coverage, 'unchanged coverage');
        assert.equal(draft.resultStatus, 'partial');
        exact(sortEvidenceReferences(draft.uncertainties), sortEvidenceReferences(baseline.uncertainties), 'unchanged server-derived uncertainties');
        exact(sortEvidenceReferences(draft.nextSteps), sortEvidenceReferences(baseline.nextSteps), 'unchanged server-derived next steps');
        assert.ok(!JSON.stringify(draft).includes(editMarker) && !JSON.stringify(draft).includes(numberMarker));
        if (accepted) {
          assert.deepEqual(draft.facts.map(({ id }) => id), [jawdah.id, matrix.id]);
          assert.deepEqual(draft.summary.factIds, valid.summaryFactIds);
          assert.deepEqual(draft.analysis.map(({ kind, factIds }) => ({ kind, factIds })), valid.analysis);
        } else {
          exact(draft.summary, baseline.summary, 'unchanged local summary');
          exact(draft.analysis, baseline.analysis, 'unchanged local analysis');
        }
      });
    }
    assert.deepEqual(await readArchivedPages(replayDirectory), pages, 'unchanged HTML archive');
  });
});
