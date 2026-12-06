import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { marketReportSessionKey } from '../../public/market-research-controller.js';
import { AcceptanceError, requireAcceptance } from './market-live-contract.mjs';

const api = '/api/market-research';
const display = (value) => value == null || value === '' ? '未知' : String(value);
const time = (value) => value == null ? '未知' : value + ' ms';
const measures = { import_value: '进口额', export_value: '出口额', retail_sales: '零售销售额',
  market_size: '市场规模', import_volume: '进口量', export_volume: '出口量' };
const valueKinds = { observed: '已观察', forecast: '预测' };
const coverageKinds = { reported_aggregate: '来源披露的总体', sample: '样本', single_observation: '单个观察', unknown: '未知' };
const applicabilityLabels = { target: '匹配目标', broader: '范围更广', other: '其他范围', unknown: '未知', body: '正文', snippet: '摘要' };

async function matchesFields(container, expected, code) {
  const actual = await container.locator('dt').evaluateAll((labels) => Object.fromEntries(
    labels.map((label) => [label.textContent, label.nextElementSibling.textContent])));
  requireAcceptance(Object.entries(expected).every(([key, value]) => actual[key] === display(value)), code);
}

async function inspectReport(page, market, report) {
  const article = market.locator('[data-market-report-id="' + report.id + '"]');
  await article.waitFor({ state: 'visible' });
  const header = article.locator('.market-report-header');
  requireAcceptance(await header.locator('h2').textContent() === report.input.product
    && await header.locator('.market-summary').textContent() === report.summary.text
    && await header.locator('[data-result-status]').getAttribute('data-result-status') === report.resultStatus, 'BROWSER_REPORT_HEADER');

  const { country, horizon } = report.input;
  await matchesFields(header, {
    '目标国家': [...new Set([country.raw, country.name, country.code])].filter(Boolean).join(' · '),
    '关注窗口': horizon, '版本': 'v' + report.version, '生成时间': report.generatedAt, '取证模式': '实时采集',
    '报告 ID': report.id, '上一版 ID': report.previousReportId
  }, 'BROWSER_REPORT_IDENTITY');

  const section = (title) => article.locator('section').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
  const coverage = section('覆盖与缺口');
  await matchesFields(coverage, {
    '独立正文来源': report.coverage.independentBodySources,
    '已取得的来源统计期': report.coverage.applicability.sourcePeriods.join(' · '),
    '采集停止原因': report.collectionState
  }, 'BROWSER_REPORT_COVERAGE');
  const visibleGapCodes = await coverage.locator(':scope > .market-diagnostics').first().allTextContents();
  for (const { code } of report.coverage.materialGaps) {
    requireAcceptance(visibleGapCodes.some((text) => text.includes(code)), 'BROWSER_REPORT_GAP');
  }
  if (report.analysis.length) {
    const paragraphs = await section('分析').locator('.market-text-entries > li > div > p').allTextContents();
    requireAcceptance(isDeepStrictEqual(paragraphs, report.analysis.map(({ text }) => text)), 'BROWSER_REPORT_ANALYSIS');
  }
  const { search, page: pages, modelRequests, activeDurationMs, wallDurationMs, cost } = report.budgetUsage;
  await matchesFields(section('报告生成用量'), {
    '搜索': search, '抓页': pages, '模型请求': modelRequests, '主动耗时': time(activeDurationMs),
    '总耗时': time(wallDurationMs), '费用': cost
  }, 'BROWSER_REPORT_USAGE');
  requireAcceptance(!(await market.locator('#market-receipt').isVisible()), 'BROWSER_UNEXPECTED_POST_RECEIPT');

  const factIds = await article.locator('[data-market-fact-id]').evaluateAll((nodes) => nodes.map((node) => node.dataset.marketFactId));
  requireAcceptance(isDeepStrictEqual(factIds, report.facts.map(({ id }) => id)), 'BROWSER_REPORT_FACTS');
  const factCards = article.locator('[data-market-fact-id]');
  for (const [index, { value, numeric, citations, applicability }] of report.facts.entries()) {
    const fact = factCards.nth(index);
    const quoteRows = await fact.locator('[data-market-citation]').evaluateAll((items) => items.map((item) =>
      ({ evidenceId: item.dataset.marketCitation, quote: item.querySelector('blockquote').textContent })));
    requireAcceptance(isDeepStrictEqual(quoteRows, citations), 'BROWSER_REPORT_QUOTES');
    const numberFields = numeric ? {
      '原读数': numeric.rawValue, '记录值': value, '量级（乘数）': numeric.scale, '单位': numeric.unit, '币种': numeric.currency,
      '指标': measures[numeric.measure] ?? numeric.measure, '统计地区': numeric.geography, '产品或 HS': numeric.productOrHs,
      '来源统计期': numeric.period, '观测类型': valueKinds[numeric.valueKind], '覆盖口径': coverageKinds[numeric.coverage], '依据': numeric.basis
    } : {};
    await matchesFields(fact, {
      ...numberFields, '目标国家关系': applicabilityLabels[applicability.country],
      '目标产品关系': applicabilityLabels[applicability.product], '资料形式': applicabilityLabels[applicability.source]
    }, 'BROWSER_REPORT_SCOPE');
    if (!numeric) requireAcceptance(await fact.locator(':scope > p').textContent() === display(value), 'BROWSER_REPORT_FACT_VALUE');
  }
  requireAcceptance(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'BROWSER_HORIZONTAL_OVERFLOW');
}

async function inspectContext(browser, baseUrl, report, previous, width, folder) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: 'block' });
  const result = { width, reportId: report.id, status: 'verified', requests: [], blockedExternal: 0, blockedWrites: 0, pageErrors: 0 };
  const rawPageErrors = [];
  try {
    await context.route('**/*', (route) => {
      const request = route.request();
      const { origin, pathname } = new URL(request.url());
      if (origin !== baseUrl) {
        result.blockedExternal += 1;
        return route.abort();
      }
      if (pathname.startsWith(api) || pathname === '/api/research') result.requests.push({ method: request.method(), pathname });
      if (!['GET', 'HEAD'].includes(request.method())) {
        result.blockedWrites += 1;
        return route.abort();
      }
      return route.continue();
    });
    if (context.routeWebSocket) await context.routeWebSocket('**/*', (socket) => socket.close());
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    page.on('pageerror', (error) => { result.pageErrors += 1; rawPageErrors.push(error.message); });
    const market = page.locator('#view-research');
    const open = () => page.locator('[data-view="research"]').click();
    const expected = [];

    const read = async (target, action) => {
      const pathname = api + '/' + target.id;
      expected.push({ method: 'GET', pathname });
      const [res] = await Promise.all([page.waitForResponse((candidate) => candidate.url() === baseUrl + pathname
        && candidate.request().method() === 'GET'), action()]);
      const body = await res.json();
      requireAcceptance(res.status() === 200 && body.ok === true && isDeepStrictEqual(body.report, target), 'BROWSER_GET_MISMATCH');
      await inspectReport(page, market, target);
    };

    await page.goto(baseUrl + '/');
    await page.evaluate(([key, reportId]) => sessionStorage.setItem(key, JSON.stringify({ schemaVersion: 1, reportId })),
      [marketReportSessionKey, report.id]);
    await read(report, open);
    await read(report, async () => { await page.reload(); await open(); });
    if (previous) {
      await read(previous, () => market.locator('[data-market-action="readPrevious"]').click());
      await read(report, () => market.locator('[data-market-action="returnToCurrent"]').click());
    }
    await page.screenshot({ path: path.join(folder, report.id + '-' + width + '.png'), fullPage: true });
    requireAcceptance(!result.blockedWrites && isDeepStrictEqual(result.requests, expected), 'BROWSER_REQUEST_SEQUENCE');
    requireAcceptance(!result.pageErrors, 'BROWSER_PAGE_ERROR');
    result.screenshot = path.basename(folder) + '/' + report.id + '-' + width + '.png';
  } catch (error) {
    result.status = 'failed';
    result.reason = error instanceof AcceptanceError ? error.code : 'BROWSER_READ_FAILED';
  } finally {
    await context.close();
  }
  if (rawPageErrors.length) {
    await fs.writeFile(path.join(folder, report.id + '-' + width + '-errors.json'), JSON.stringify(rawPageErrors, null, 2), { mode: 0o600 });
  }
  return result;
}

export async function verifyMarketBrowser({ baseUrl, reports, outputDir, env }) {
  requireAcceptance(/^http:\/\/127\.0\.0\.1:\d+$/u.test(baseUrl)
    && reports.length && reports.every((report) => report.evidenceOrigin === 'live'), 'BROWSER_REQUIRES_LOCAL_LIVE_ARCHIVE');
  let chromium;
  try {
    const modulePath = env.RECON_PLAYWRIGHT_MODULE;
    ({ chromium } = await import(modulePath ? pathToFileURL(path.resolve(modulePath)).href : 'playwright'));
  } catch {
    return { status: 'not_run', reason: 'PLAYWRIGHT_UNAVAILABLE' };
  }
  if (!chromium?.launch) return { status: 'not_run', reason: 'PLAYWRIGHT_UNAVAILABLE' };

  let browser;
  try {
    browser = await chromium.launch({ headless: true, timeout: 15000, args: ['--no-proxy-server'],
      ...(env.RECON_CHROMIUM_PATH ? { executablePath: env.RECON_CHROMIUM_PATH } : {}) });
  } catch (error) {
    return { status: 'not_run', reason: /executable (?:doesn't exist|not found)|could not find chromium/iu.test(error.message)
      ? 'CHROMIUM_UNAVAILABLE' : 'CHROMIUM_START_FAILED' };
  }
  try {
    const folder = await fs.mkdtemp(path.join(outputDir, 'browser-'));
    const cases = [];
    for (const width of [1440, 390]) {
      for (const report of reports) {
        const previous = reports.find(({ id }) => id === report.previousReportId);
        cases.push(await inspectContext(browser, baseUrl, report, previous, width, folder));
      }
    }
    return { status: cases.some(({ status }) => status === 'failed') ? 'failed' : 'verified', version: browser.version(), cases };
  } finally {
    await browser.close();
  }
}
