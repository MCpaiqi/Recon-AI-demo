import assert from 'node:assert/strict';
import test from 'node:test';
import { collectMarketEvidence } from '../../src/market-research/acquisition.js';
import { describeObservation } from '../../src/market-research/observations.js';
import { readMarketPage } from '../../src/market-research/page-context.js';
import { idReferenceMarketRecipeVersion, sourceScopedMarketRecipeVersion } from '../../src/market-research/recipe.js';
import { buildMarketFacts } from '../../src/market-research/report-model.js';
import { date, setup } from './fixtures.mjs';

const url = 'https://supplier.example.vn/press/sink-range';
const input = { product: 'stainless steel kitchen sinks', country: { code: 'VN', name: 'Vietnam' } };
const footnote = 'Công ty chúng tôi cung cấp chậu rửa chén inox tại Việt Nam.';
const companyOnly = 'Sen Việt Nam được biết đến là nhà nhập khẩu và phân phối chính hãng chậu rửa chén đá granite và inox chính hãng từ thương hiệu Sen.';
const explicit = 'Tại Việt Nam, công ty chúng tôi nhập khẩu và phân phối chính hãng chậu rửa chén đá granite và inox.';
const article = (content) => '<article itemscope itemtype="https://schema.org/Article">' + content + '</article>';
const htmlPage = (html) => ({ url, status: 200, html, retrievedAt: date, contentType: 'text/html' });

function observation(excerpt, recipeVersion, sourceType = 'public_page') {
  return describeObservation({ excerpt, sourceType }, input, recipeVersion);
}

async function collectArticle(html, snippet = '', marketInput = input) {
  const { deps, budget } = await setup({ rows: [], limits: { maxSearchCalls: 1 } });
  deps.searchProviders[0].search = async () => [{ url, title: 'Distribution of sink materials', snippet, retrievedAt: date }];
  deps.pageFetcher.fetch = async () => htmlPage(html);
  try {
    return await collectMarketEvidence({ input: marketInput, budget }, deps);
  } finally {
    budget.dispose();
  }
}

test('typed article body is found past template text while preserving the scanner ceiling for v12', async () => {
  const html = '<html><body><header>' + '<p>Generic documentation text.</p>'.repeat(820) + '</header>'
    + '<aside aria-hidden="true">' + article('<p>' + footnote + '</p>') + '</aside>'
    + article('<h1>Sen sink range</h1><p>' + explicit + '</p>')
    + '<aside>' + article('<p>' + footnote + '</p>') + '</aside></body></html>';
  const old = readMarketPage(htmlPage(html), url, input, idReferenceMarketRecipeVersion);
  assert.equal(old.truncated, true);
  assert.equal(old.fragments.some(({ excerpt }) => excerpt === explicit), false);

  const result = await collectArticle(html);
  const records = result.evidenceRecords.filter(({ sourceType }) => sourceType === 'public_page');
  assert.equal(records.some(({ excerpt }) => excerpt === explicit), true);
  assert.equal(records.some(({ excerpt }) => excerpt === footnote || excerpt.includes('Generic documentation')), false);
  assert.deepEqual(buildMarketFacts(input, result, sourceScopedMarketRecipeVersion).map(({ value }) => value), [explicit]);
});

test('literal coordinated import/distribution is kept as context when Vietnam only names the company', async () => {
  const html = article('<h1>Company press release</h1>'
    + '<p>Dành cho bạn.</p>'.repeat(10)
    + '<p>' + companyOnly + '</p>'
    + '<p>Chậu rửa chén bằng inox 304 VN-N200</p>'
    + '<p>Mục tiêu của Sen Việt Nam là trở thành đơn vị số 1 trong lĩnh vực cung cấp chậu rửa chén tại Việt Nam.</p>');
  const result = await collectArticle(html, companyOnly);
  const [document] = result.sourceDocuments;
  const pageRecords = result.evidenceRecords.filter(({ id }) => document.evidenceIds.includes(id));
  assert.equal(document.evidenceIds.length, 8);
  assert.equal(pageRecords.some(({ excerpt }) => excerpt === companyOnly), true);
  assert.ok(result.searchObservations.some(({ snippet }) => snippet === companyOnly));
  assert.equal(observation(companyOnly, sourceScopedMarketRecipeVersion, 'search_snippet'), null);
  assert.deepEqual(buildMarketFacts(input, result, sourceScopedMarketRecipeVersion), []);
});

test('coordinated sink materials require an explicit Vietnamese sales location and asserted activity', () => {
  const rv = sourceScopedMarketRecipeVersion;
  for (const excerpt of [
    explicit,
    'Nhà phân phối bán chậu rửa chén inox và đá granite tại Việt Nam.',
    'Tại thị trường Việt Nam, chúng tôi phân phối chậu rửa bát bằng đá granite và thép không gỉ.',
    'Chậu rửa nhà bếp inox và đá granite được nhập khẩu và phân phối vào Việt Nam.'
  ]) {
    assert.equal(observation(excerpt, rv)?.country, 'target', excerpt);
    assert.equal(observation(excerpt, idReferenceMarketRecipeVersion), null, excerpt);
  }
  for (const excerpt of [
    companyOnly,
    explicit.replace('Tại Việt Nam', 'Tại Thái Lan'),
    explicit.replace('công ty chúng tôi', 'nhà máy'),
    explicit.replace('nhập khẩu và phân phối', 'sản xuất'),
    explicit.replace('nhập khẩu', 'chưa nhập khẩu'),
    explicit.replace('Tại Việt Nam', 'Tại địa chỉ công ty ở Việt Nam'),
    explicit.replace('inox', 'phụ kiện inox'),
    explicit.replace('inox', 'inox chỉ dành cho xuất khẩu'),
    explicit.replace('inox', 'inox cho biết trong danh mục'),
    explicit.replace('đá granite và inox', 'đá granite'),
    explicit.replace('và inox', ''),
    explicit.replace(/\.$/u, ''),
    'Ví dụ minh họa: ' + explicit,
    'Tại Việt Nam, chậu rửa chén inox và đá granite.'
  ]) {
    assert.equal(observation(excerpt, rv), null, excerpt);
  }
});

test('adjacent Vietnamese denial within the scoped article cannot turn a disputed claim into a fact', async () => {
  const result = await collectArticle(article('<p>' + explicit + ' Tuyên bố trên chưa được xác minh.</p>'));
  assert.equal(result.sourceDocuments[0].evidenceIds.length, 1);
  assert.deepEqual(buildMarketFacts(input, result, sourceScopedMarketRecipeVersion), []);
});

test('a visible report-wide qualification outside the article still applies to the article reading', async () => {
  const warning = 'This report contains illustrative data.';
  const result = await collectArticle('<p>' + warning + '</p>' + article('<p>' + explicit + '</p>'));
  const excerpts = result.evidenceRecords.filter(({ sourceType }) => sourceType === 'public_page').map(({ excerpt }) => excerpt);
  assert.ok(excerpts.includes(warning));
  assert.deepEqual(buildMarketFacts(input, result, sourceScopedMarketRecipeVersion), []);
});

test('an informational press reference and generalized channels survive evidence selection', async () => {
  const network = 'Công ty Sen đã xây dựng được hệ thống đại lý và showroom trải dài khắp các tỉnh thành Bắc – Trung - Nam.';
  const reference = 'Bài viết được đăng chi tiết trên trang Bản Tin Sản Phẩm, quý khách hàng có thể tham khảo tại đây.';
  const details = 'Công ty dùng thiết kế tiện dụng, hiện đại và không ngừng cập nhật các xu hướng kiểu dáng mới từ các thị trường.';
  const result = await collectArticle(article('<p>Chi tiết thông tin sản phẩm.</p>'.repeat(8)
    + '<p>' + details.repeat(4) + ' ' + network + '</p><p>' + reference + '</p>'));
  const excerpts = result.evidenceRecords.filter(({ sourceType }) => sourceType === 'public_page').map(({ excerpt }) => excerpt);
  assert.ok(excerpts.includes(network));
  assert.ok(excerpts.includes(reference));
  assert.equal(result.sourceDocuments[0].isReproduction, false);
  assert.deepEqual(buildMarketFacts(input, result, sourceScopedMarketRecipeVersion), []);
});

test('manufacturer and reported website wording survive unrelated page text as product context', async () => {
  const market = { ...input, country: { code: 'SA', name: 'Saudi Arabia' } };
  const direct = 'We are a manufacturer of stainless steel kitchen sinks and restaurant equipment.';
  const indirect = 'Its site states that it manufactures stainless steel kitchen sinks and restaurant equipment.';
  const result = await collectArticle('<p>General information.</p>'.repeat(9) + '<p>' + direct + '</p><p>' + indirect + '</p>', '', market);
  const excerpts = result.evidenceRecords.filter(({ sourceType }) => sourceType === 'public_page').map(({ excerpt }) => excerpt);
  assert.ok(excerpts.includes(direct));
  assert.ok(excerpts.includes(indirect));
  assert.deepEqual(buildMarketFacts(market, result, sourceScopedMarketRecipeVersion), []);
});
