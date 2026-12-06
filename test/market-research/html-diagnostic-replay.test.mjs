import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { collectArchivedMarket, currentSource, fixtureDate, loadReplaySource, readArchivedPages } from './archived-page-replay.mjs';

const [archiveDir, v12Source, v13Source, ...extra] = process.argv.slice(2);
if (!archiveDir || !v12Source || !v13Source || extra.length || ![archiveDir, v12Source, v13Source].every((directory) => path.isAbsolute(directory))) {
  throw new Error('Usage: html-diagnostic-replay.test.mjs <absolute-R4.2-HTML-archive> <absolute-sealed-v12-source> <absolute-sealed-v13-source>');
}
const canReadProduct = (value) =>
  /stainless steel kitchen sinks?|(?:chậu|bồn)\s+rửa\s+(?:chén|bát|bếp)[^.!?]{0,48}\b(?:inox|thép không gỉ)\b/iu.test(value);

async function replay(source, country, pages) {
  const { load, reportModel } = source;
  const [{ readMarketPage }, { synthesizeMarketEvidence }] = await Promise.all([
    load('src/market-research/page-context.js'), load('src/market-research/synthesis.js')
  ]);
  const { input, acquisition, budget, budgetUsage } = await collectArchivedMarket(source, country, pages);
  try {
    const synthesis = await synthesizeMarketEvidence({ input, acquisition, budget }, { maxModelRequests: 0 });
    const report = { ...reportModel.buildMarketReportDraft({ input, acquisition, synthesis,
      previousReportId: null, evidenceOrigin: 'fixture', generatedAt: fixtureDate, budgetUsage }),
      id: '1ccafe00-9b6f-472e-985c-26760a39a1e9', version: 1 };
    assert.equal(reportModel.validateMarketReport(report), true);
    assert.equal(report.modelExecutions.length, 0);
    const evidence = new Map(report.evidenceRecords.map((record) => [record.id, record.excerpt]));
    for (const fact of report.facts) for (const { evidenceId, quote } of fact.citations) {
      assert.equal(evidence.get(evidenceId), quote, 'Fact must preserve the exact archived excerpt.');
    }
    const byPage = {};
    for (const page of pages) {
      const doc = report.sourceDocuments.find(({ url }) => url === page.url);
      assert(doc);
      const extracted = readMarketPage(page, page.url, input, report.recipeVersion);
      const savedText = doc.evidenceIds.map((id) => evidence.get(id));
      const localFacts = report.facts.filter(({ evidenceIds }) => doc.evidenceIds.includes(evidenceIds[0]));
      byPage[page.id] = {
        documentId: doc.id, scanTruncated: extracted.truncated,
        candidateFragments: extracted.fragments.length, savedFragments: savedText.length,
        relatedFragments: savedText.filter(canReadProduct).length, marketFacts: localFacts.length,
        targetBodyFacts: localFacts.filter(({ status }) => status === 'supported').length,
        catalogEntries: (doc.catalogEntries ?? []).length, publisher: doc.publisher,
        pageReproduction: doc.isReproduction, originalSource: doc.originalSource,
        factAttribution: (doc.evidenceAttribution ?? []).filter(({ evidenceId }) => localFacts.some(({ evidenceIds }) => evidenceIds[0] === evidenceId))
          .map(({ kind, subject, originalSource, originalSourceUrl }) => ({ kind, subject, originalSource, originalSourceUrl })),
        quotes: localFacts.map(({ citations }) => citations[0].quote),
        savedCarysilDistribution: savedText.some((quote) => /nhà nhập khẩu và phân phối chính hãng chậu rửa chén đá granite và inox/iu.test(quote)),
        carysilBusinessContext: page.id === 'carysil' ? savedText.filter((quote) =>
          /được biết đến là nhà nhập khẩu và phân phối chính hãng|hệ thống đại lý và showroom|^Bài viết được đăng chi tiết trên trang Báo 24h/iu.test(quote)) : [],
        numericFacts: localFacts.filter(({ numeric }) => numeric).length,
        retainedManufacturingContext: savedText.some((quote) => /^(?:we are the largest manufacturer of|its site states that it manufactures) stainless steel kitchen sinks?\b/iu.test(quote))
      };
    }
    return { recipe: report.recipeVersion, byPage, independentBodySources: report.coverage.independentBodySources,
      independentGroups: report.coverage.independentSourceGroups, resultStatus: report.resultStatus };
  } finally {
    budget.dispose();
  }
}

test('four captured pages replay offline through sealed v12 and v13 and current v14', async (t) => {
  const v12 = await loadReplaySource(v12Source, 'market-report-v12');
  const v13 = await loadReplaySource(v13Source, 'market-report-v13');
  const v14 = await loadReplaySource(currentSource, 'market-report-v14');
  const pages = await readArchivedPages(archiveDir);
  const savedFetch = globalThis.fetch;
  globalThis.fetch = () => { throw new Error('Network fetch is forbidden in archived HTML replay.'); };
  try {
    const group = async (root) => ({
      VN: await replay(root, 'VN', pages.slice(0, 1)),
      SA: await replay(root, 'SA', pages.slice(1))
    });
    const replayed = { v12: await group(v12), v13: await group(v13), v14: await group(v14) };
    assert.equal(replayed.v12.VN.byPage.carysil.savedCarysilDistribution, false);
    assert.equal(replayed.v12.VN.byPage.carysil.targetBodyFacts, 0);
    assert.equal(replayed.v12.SA.byPage.jawdah.pageReproduction, true);
    assert.equal(replayed.v12.SA.independentBodySources, 0);
    for (const { VN, SA } of [replayed.v13, replayed.v14]) {
      assert.equal(VN.byPage.carysil.savedCarysilDistribution, true);
      assert.equal(VN.byPage.carysil.carysilBusinessContext.length, 3);
      assert.ok([...Object.values(VN.byPage), ...Object.values(SA.byPage)].every(({ numericFacts }) => numericFacts === 0));
      assert.equal(VN.byPage.carysil.targetBodyFacts, 0, 'Carysil brand name does not establish the mixed range’s sales market.');
      assert.equal(VN.resultStatus, 'unavailable');
      assert.equal(SA.byPage.jawdah.pageReproduction, false);
      assert.deepEqual(SA.byPage.jawdah.factAttribution, [
        { kind: 'first_party', subject: 'Jawdah Industrial', originalSource: 'Jawdah Industrial', originalSourceUrl: null }
      ]);
      assert.equal(SA.byPage.matrix.originalSource, null);
      assert.deepEqual(SA.byPage.matrix.factAttribution, [
        { kind: 'third_party', subject: 'Hinox', originalSource: null, originalSourceUrl: null }
      ]);
      assert.equal(SA.byPage.matrix.retainedManufacturingContext, true);
      assert.equal(SA.byPage.hinox.retainedManufacturingContext, true);
      assert.equal(SA.byPage.hinox.targetBodyFacts, 0);
      assert.equal(SA.byPage.hinox.catalogEntries, 1);
      assert.equal(SA.independentBodySources, 1);
      assert.deepEqual(SA.independentGroups.filter(({ qualifies }) => qualifies).map(({ originKeys }) => originKeys),
        [['jawdah industrial']]);
      assert.equal(SA.resultStatus, 'partial');
    }
    assert.deepEqual(replayed.v14.VN.byPage.carysil.carysilBusinessContext, replayed.v13.VN.byPage.carysil.carysilBusinessContext);
    for (const id of ['jawdah', 'matrix', 'hinox']) {
      assert.deepEqual(replayed.v14.SA.byPage[id].quotes, replayed.v13.SA.byPage[id].quotes);
    }
    assert.deepEqual(await readArchivedPages(archiveDir), pages, 'unchanged HTML archive');
    t.diagnostic(JSON.stringify(replayed));
  } finally {
    globalThis.fetch = savedFetch;
  }
});
