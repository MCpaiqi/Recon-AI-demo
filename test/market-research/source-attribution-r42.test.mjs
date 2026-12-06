import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { collectMarketEvidence } from '../../src/market-research/acquisition.js';
import { JsonMarketReportRepository } from '../../src/market-research/json-report-repository.js';
import { deriveAttribution, readMarketPage } from '../../src/market-research/page-context.js';
import { buildMarketReportDraft, validateMarketReport } from '../../src/market-research/report-model.js';
import { synthesizeMarketEvidence } from '../../src/market-research/synthesis.js';
import { setup, withMarketDirectory } from './fixtures.mjs';

const version = 'market-report-v13';
const facts = {
  supply: 'Jawdah Industrial Co. Ltd. supplies stainless steel kitchen sinks for residential, commercial, hospitality, food service and industrial projects in Saudi Arabia.',
  table: 'Those tables are reproduced on this page as Jawdah supplied them.',
  matrix: 'Hinox positions itself as a manufacturer of stainless steel kitchen sinks and restaurant equipment in Saudi Arabia.'
};

function replay(url, html, recipeVersion = version) {
  const page = readMarketPage({ html }, url, undefined, recipeVersion);
  const records = page.fragments.map(({ excerpt }, id) => ({ excerpt, id }));
  const context = page.fragments.map(({ block, sentence, scope, links, table, quoted }, evidenceId) => ({ evidenceId, block, sentence, scope, links, table, quoted }));
  const attribution = deriveAttribution(records, context, url, true, recipeVersion, page.publisherContext);
  return { ...attribution, claims: Object.fromEntries((attribution.evidenceAttribution ?? []).map((claim) => [records[claim.evidenceId].excerpt, claim])) };
}

function site({ url, siteName, homeLogo = '', body }) {
  return `<html><head><meta property="og:site_name" content="${siteName}"><link rel="canonical" href="${url}"></head>`
    + `<body><header>${homeLogo}</header><main>${body}</main></body></html>`;
}

test('product-table reproduction leaves named first-party supply prose attributable', () => {
  const url = 'https://jawdah.example/en/products/sinks/';
  const html = site({ url, siteName: 'Jawdah Industrial', homeLogo: '<a href="/en/"><img alt="Jawdah Industrial Co. Ltd."></a>',
    body: `<p>${facts.supply}</p><h2>What the Jawdah sink range covers</h2>
      <p>The product data groups the range into three tables. ${facts.table}</p>
      <table><tr><td>Jawdah Industrial supplies stainless steel kitchen sinks in Saudi Arabia.</td></tr></table>` });
  for (const recipeVersion of ['market-report-v13', 'market-report-v14']) {
    const result = replay(url, html, recipeVersion);
    assert.equal(result.publisher, 'Jawdah Industrial');
    assert.equal(result.isReproduction, false);
    assert.equal(result.claims[facts.supply]?.kind, 'first_party');
    assert.equal(result.claims[facts.supply]?.originalSource, 'Jawdah Industrial');
    assert.equal(result.claims[facts.table]?.kind, 'reprint');
    assert.equal(result.claims['Jawdah Industrial supplies stainless steel kitchen sinks in Saudi Arabia.']?.kind, 'reprint');
  }
  const old = replay(url, html, 'market-report-v12');
  assert.equal(old.publisher, null);
  assert.equal(old.isReproduction, true);
});

test('a branded article publisher does not become the original publisher of attributed claims', () => {
  const url = 'https://matrix.example/top-kitchen-sink-suppliers/';
  const result = replay(url, site({ url, siteName: 'Custom Kitchen &amp; Bath Manufacturer | Matrix',
    homeLogo: '<a href="https://matrix.example/"><img alt="Matrix Logo"></a>',
    body: `<article><h1>Kitchen Sink Suppliers</h1><p>Matrix Team</p><h2>Hinox</h2><p>${facts.matrix}
      Its site states that it manufactures stainless steel kitchen sinks and restaurant equipment using high-quality stainless steel.</p>
      <h2>Other suppliers</h2><p>Its site states that it supplies stainless steel kitchen sinks in Saudi Arabia.</p></article>` }));
  assert.equal(result.publisher, 'Matrix');
  assert.equal(result.originalSource, null);
  assert.equal(result.claims[facts.matrix]?.kind, 'third_party');
  assert.equal(result.claims[facts.matrix]?.subject, 'Hinox');
  assert.equal(result.claims[facts.matrix]?.originalSource, null);
  assert.equal(result.claims[facts.matrix]?.originalSourceUrl, null);
  assert.equal(result.claims['Its site states that it manufactures stainless steel kitchen sinks and restaurant equipment using high-quality stainless steel.']?.subject, 'Hinox');
  assert.equal(result.claims['Its site states that it supplies stainless steel kitchen sinks in Saudi Arabia.'], undefined);
});

test('first-person manufacturer text has a corroborated publisher while a lone or conflicting brand cue does not', () => {
  const url = 'https://hinox.example/en/';
  const excerpt = 'We are the largest manufacturer of stainless steel kitchen sink and restaurant equipment using the best quality stainless steel.';
  const claim = `<p>${excerpt}</p>`;
  const footer = '<div><p>All rights reserved to HINOX | 2024</p></div>';
  const direct = replay(url, site({ url, siteName: 'HINOX', body: claim + footer }));
  assert.equal(direct.claims[excerpt]?.subject, 'HINOX');
  assert.equal(direct.claims[excerpt]?.originalSource, 'HINOX');
  for (const html of [
    site({ url, siteName: 'HINOX', body: claim }),
    site({ url, siteName: 'HINOX', body: claim, homeLogo: '<a href="/"><img alt="Different company logo"></a>' }),
    site({ url, siteName: 'HINOX', body: claim, homeLogo: '<div hidden><a href="/"><img alt="Hinox Logo"></a></div>' }),
    site({ url, siteName: 'HINOX', body: claim, homeLogo: '<a href="https://another.example/"><img alt="Hinox Logo"></a>' }),
    site({ url: 'https://another.example/en/', siteName: 'HINOX', body: claim + footer })
  ]) {
    const result = replay(url, html);
    assert.equal(result.publisher, null);
    assert.equal(result.claims[excerpt], undefined);
  }
});

test('a branded Vietnamese distributor can attribute its own mixed-material distribution statement', () => {
  const url = 'https://carysil.example/blogs/article';
  const excerpt = 'Carysil Việt Nam được biết đến là nhà nhập khẩu và phân phối chính hãng chậu rửa chén đá granite và inox chính hãng từ thương hiệu Carysil.';
  const publicationLink = '<p>Bài viết được đăng chi tiết trên trang Báo 24h, quý khách hàng có thể tham khảo <a href="https://press.example/story">tại đây</a>.</p>';
  const result = replay(url, site({ url, siteName: 'Carysil Việt Nam',
    homeLogo: '<a href="/"><img alt="logo Bồn Rửa Chén Bằng Đá Granite Nhập Khẩu Cao Cấp - Carysil Việt Nam"></a>',
    body: `<p>${excerpt}</p>` + publicationLink }));
  assert.equal(result.claims[excerpt]?.kind, 'first_party');
  assert.equal(result.claims[excerpt]?.originalSource, 'Carysil Việt Nam');
  assert.equal(result.isReproduction, false);
  assert.equal(result.originalSourceUrl, null);
});

test('an explicit publisher declaration leaves an externally credited observation unresolved', () => {
  const url = 'https://market-review.example/report';
  const excerpt = 'According to Hinox, stainless steel kitchen sinks are manufactured in Saudi Arabia.';
  const result = replay(url, `<p>Publisher: Market Review</p><p>${excerpt}</p>`);
  assert.equal(result.publisher, 'Market Review');
  assert.notEqual(result.claims[excerpt]?.kind, 'first_party');
});

test('archive reads reject a fabricated first-party observation and a conflicting publisher cue', () => withMarketDirectory(async (directory) => {
  const { input, deps, budget } = await setup({ rows: [{ publisher: null }] });
  input.country = { raw: 'SA', code: 'SA', name: 'Saudi Arabia' };
  const originalFetch = deps.pageFetcher.fetch;
  deps.pageFetcher.fetch = async (url) => ({ ...await originalFetch(url), html: site({
    url, siteName: 'Matrix', homeLogo: '<a href="/"><img alt="Matrix Logo"></a>',
    body: '<p>' + facts.matrix + '</p>'
  }) });
  try {
    const acquisition = await collectMarketEvidence({ input, budget }, deps);
    const synthesis = await synthesizeMarketEvidence({ input, acquisition, budget }, deps);
    const { used, ...snapshot } = budget.snapshot();
    const draft = buildMarketReportDraft({ input, acquisition, synthesis, evidenceOrigin: 'fixture', previousReportId: null,
      budgetUsage: { ...snapshot, ...used, modelRequests: 0, activeDurationMs: 0, wallDurationMs: 0, cost: null } });
    const repository = new JsonMarketReportRepository({ directory, evidenceOrigin: 'fixture' });
    const original = await repository.withScope(draft.inputHash, () => repository.saveVersion(draft));
    assert.deepEqual(await repository.getReport(original.id), original);
    assert.equal(original.coverage.independentBodySources, 0);
    const file = path.join(directory, 'fixture', draft.inputHash, original.id + '.json');
    const fabricated = structuredClone(original);
    Object.assign(fabricated.sourceDocuments[0].evidenceAttribution[0], { kind: 'first_party', originalSource: 'Matrix', subject: 'Matrix' });
    await fs.writeFile(file, JSON.stringify(fabricated));
    await assert.rejects(repository.getReport(original.id), /source attribution/);
    const wrongCue = structuredClone(original);
    wrongCue.sourceDocuments[0].publisherContext.corroboration.text = 'Other company logo';
    await fs.writeFile(file, JSON.stringify(wrongCue));
    await assert.rejects(repository.getReport(original.id), /publisher context/);
  } finally {
    budget.dispose();
  }
}));


const hinoxReports = [
  'Hinox supplies stainless steel kitchen sinks in Saudi Arabia.',
  'Hinox sells stainless steel kitchen sinks in Saudi Arabia through local distributors.'
];
const ownSurvey = 'We collected the following observations in our original survey.';

async function collectSaudi(rows) {
  const { input, deps, budget } = await setup({ rows });
  input.country = { raw: 'SA', code: 'SA', name: 'Saudi Arabia' };
  try {
    const acquisition = await collectMarketEvidence({ input, budget }, deps);
    const synthesis = await synthesizeMarketEvidence({ input, acquisition, budget }, deps);
    const { used, ...snapshot } = budget.snapshot();
    const report = buildMarketReportDraft({ input, acquisition, synthesis, evidenceOrigin: 'fixture', previousReportId: null,
      budgetUsage: { ...snapshot, ...used, modelRequests: 0, activeDurationMs: 0, wallDurationMs: 0, cost: null } });
    return report;
  } finally {
    budget.dispose();
  }
}

test('publisher labels do not turn two different retellings about Hinox into independent sources', async (t) => {
  const rows = hinoxReports.map((text, index) => ({
    text, publisher: ['First Trade Journal', 'Second Industry Notes'][index]
  }));
  const report = await collectSaudi(rows);
  const control = await collectSaudi(rows.map((row) => ({ ...row, publisher: null })));
  const facts = (item) => item.facts.map(({ citations }) => citations[0].quote);
  assert.deepEqual(facts(report), hinoxReports);
  assert.deepEqual(facts(control), hinoxReports);
  t.diagnostic(JSON.stringify({ recipe: report.recipeVersion, groups: report.coverage.independentBodySources,
    status: report.resultStatus, attribution: report.sourceDocuments.map(({ evidenceAttribution }) => evidenceAttribution.map(({ kind, subject }) => [kind, subject])),
    controlGroups: control.coverage.independentBodySources, controlStatus: control.resultStatus }));
  assert.equal(report.coverage.independentBodySources, 0);
  assert.equal(report.resultStatus, 'partial');
  assert.equal(control.coverage.independentBodySources, 0);
  assert.equal(control.resultStatus, 'partial');
  assert.ok(report.sourceDocuments.every(({ originalSource, evidenceAttribution }) =>
    originalSource === null && evidenceAttribution.some(({ kind, subject }) => kind === 'third_party' && subject === 'Hinox')));
});

test('statistical authorship is scoped to a sourced observation, while unrelated prose stays unqualified', async () => {
  const number = 'In 2024, Saudi Arabia imports of stainless steel kitchen sinks totaled SAR 2.4 million.';
  const report = await collectSaudi([
    { text: ownSurvey + '</p><p>' + number, publisher: 'Statistics Bureau' },
    { text: ownSurvey + '</p><p>' + hinoxReports[0], publisher: 'Industry Journal' },
    { text: number.replace('2024', '2023'), publisher: 'Market Review' }
  ]);
  assert.equal(report.coverage.independentBodySources, 1);
  assert.equal(report.facts.filter(({ numeric }) => numeric).length, 2);
  assert.equal(report.sourceDocuments[0].originalSource, 'Statistics Bureau');
  assert.equal(report.sourceDocuments[1].originalSource, null);
  assert.equal(report.sourceDocuments[2].originalSource, null);
});

test('two direct businesses count separately and repeated pages from one business count once', async () => {
  const report = await collectSaudi([
    { text: 'Jawdah Industrial supplies stainless steel kitchen sinks in Saudi Arabia.', publisher: 'Jawdah Industrial' },
    { text: 'We sell stainless steel kitchen sinks in Saudi Arabia through local distributors.', publisher: 'Jawdah Industrial' },
    { text: 'Oasis Sinks distributes stainless steel kitchen sinks in Saudi Arabia.', publisher: 'Oasis Sinks' }
  ]);
  assert.equal(report.coverage.independentBodySources, 2);
  assert.equal(report.resultStatus, 'complete');
  assert.ok(report.coverage.independentSourceGroups.some(({ documentIds }) => documentIds.length === 2));
});

test('corroborated business identity does not adopt an unrelated supplier or a conflicting publisher label', () => {
  const url = 'https://jawdah.example/en/sinks';
  const supply = 'We supply stainless steel kitchen sinks in Saudi Arabia.';
  const head = { url, siteName: 'Jawdah Industrial', homeLogo: '<a href="/"><img alt="Jawdah Industrial logo"></a>' };
  const direct = replay(url, site({ ...head, body: '<p>' + supply + '</p><p>' + hinoxReports[0] + '</p>' }), 'market-report-v14');
  assert.equal(direct.claims[supply]?.kind, 'first_party');
  assert.equal(direct.claims[hinoxReports[0]]?.kind, 'third_party');
  assert.equal(direct.claims[hinoxReports[0]]?.subject, 'Hinox');
  const conflict = replay(url, site({ ...head, body: '<p>Publisher: Matrix</p><p>' + supply + '</p>' }), 'market-report-v14');
  assert.equal(conflict.publisher, null);
  assert.notEqual(conflict.claims[supply]?.kind, 'first_party');
});

test('template-provider copyright and directory location do not establish first-party sales', async () => {
  const url = 'https://template-user.example/en/';
  const statement = 'We sell stainless steel kitchen sinks in Saudi Arabia.';
  const copyright = '<div>All rights reserved to Template Host | 2024</div>';
  const result = replay(url, site({ url, siteName: 'Template Host', body: '<p>' + statement + '</p>' + copyright }), 'market-report-v14');
  assert.notEqual(result.claims[statement]?.kind, 'first_party');
  const catalog = await collectSaudi([{ text: 'Office address: Riyadh, Saudi Arabia.</p><h2>Stainless steel kitchen sinks</h2><p>Catalog only.',
    publisher: 'Catalog Publisher' }]);
  assert.equal(catalog.coverage.independentBodySources, 0);
  assert.equal(catalog.facts.length, 0);
  assert.equal(catalog.sourceDocuments[0].catalogEntries.length, 1);
});

test('safe explicit reprints share a group while homepage, contact, and unsafe links do not qualify', async () => {
  const factsWithSource = (urls) => hinoxReports.map((text, index) => ({
    text, original: '<a href="' + urls[index] + '">Original distributor disclosure</a>'
  }));
  const linked = await collectSaudi(factsWithSource(['https://original.example/reports/sa-sinks', 'https://original.example/reports/sa-sinks']));
  assert.equal(linked.coverage.independentBodySources, 1);
  assert.equal(linked.coverage.independentSourceGroups[0].documentIds.length, 2);
  const unrelated = await collectSaudi(factsWithSource(['https://original.example/contact', 'http://127.0.0.1/private']));
  assert.equal(unrelated.coverage.independentBodySources, 0);
  const home = await collectSaudi(factsWithSource(['https://original.example/', 'https://other.example/en/']));
  assert.equal(home.coverage.independentBodySources, 0);
});

test('v13 qualification remains exact while altered historical attribution is rejected', async () => {
  const raw = await fs.readFile(new URL('./fixtures/market-report-v13.json', import.meta.url), 'utf8');
  const report = JSON.parse(raw);
  assert.equal(validateMarketReport(report), true);
  assert.equal(report.coverage.independentBodySources, 2);
  const forged = structuredClone(report);
  forged.sourceDocuments[0].evidenceAttribution[0].originalSource = 'Hinox';
  assert.throws(() => validateMarketReport(forged), /source attribution/);
});

test('quotation markup and quotation marks do not make another voice first-party', () => {
  const url = 'https://trade-journal.example/sa';
  const quote = 'We supply stainless steel kitchen sinks in Saudi Arabia.';
  const observation = 'In 2024, Saudi Arabia imports of stainless steel kitchen sinks totaled SAR 2.4 million.';
  const html = '<p>Publisher: Trade Journal</p><blockquote><p>' + quote + '</p><p>' + ownSurvey + '</p></blockquote>'
    + '<p>' + observation + '</p><p>“We sell stainless steel kitchen sinks in Saudi Arabia.”</p>';
  const result = replay(url, html, 'market-report-v14');
  assert.equal(result.publisher, 'Trade Journal');
  assert.equal(result.originalSource, null);
  for (const excerpt of [quote, observation, '“We sell stainless steel kitchen sinks in Saudi Arabia.”']) {
    assert.notEqual(result.claims[excerpt]?.kind, 'first_party');
  }
});
