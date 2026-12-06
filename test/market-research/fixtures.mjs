import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRunBudget } from '../../src/lead-discovery/acquisition/run-budget.js';
import { createCountryRegistry } from '../../src/lead-discovery/country-registry.js';
import { collectMarketEvidence } from '../../src/market-research/acquisition.js';
import { buildMarketReportDraft } from '../../src/market-research/report-model.js';
import { synthesizeMarketEvidence } from '../../src/market-research/synthesis.js';

export const product = 'stainless steel kitchen sinks';
export const date = '2025-06-17T12:00:00.000Z';
export const numericSentence = 'In 2024, Vietnam imports of stainless steel kitchen sinks totaled USD 1.2 million.';
export const ownSurvey = 'We collected the following observations in our original survey.';
export const surveyedParagraph = (quote) => '<p>' + ownSurvey + '</p><p>' + quote + '</p>';
const defaultRows = [{ text: numericSentence, surveyed: true },
  { text: 'Vietnam retailers carry stainless steel kitchen sinks in specialist showrooms.', surveyed: true }];
export const limits = { maxSearchCalls: 6, maxPageRequests: 12, activeTimeoutMs: 180000, pageConcurrency: 3, perHostConcurrency: 1 };

export async function withMarketDirectory(work) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'market-report-fixture-'));
  try {
    return await work(directory);
  } finally {
    await fs.rm(directory, { force: true, recursive: true });
  }
}

export async function setup({ rows = defaultRows, failQuery, limits: override, signal, aiProvider, clock, targetProduct = product } = {}) {
  const countryRegistry = await createCountryRegistry();
  const documents = rows.map((row, i) => ({ publisher: 'Fixture desk ' + (i + 1), ...row,
    url: 'https://' + (row.host || (i === 0 ? 'one' : 'source-' + i) + '.example') + '/fixture/' + i }));
  const calls = { search: 0, page: 0 };
  const deps = { countryRegistry, evidenceOrigin: 'fixture', aiProvider, maxModelRequests: override?.maxModelRequests ?? 2,
    searchProviders: [{ name: 'fixture', async search() {
      calls.search += 1;
      if (calls.search === failQuery) throw Object.assign(new Error('private fixture detail'), { code: 'FIXTURE_SEARCH_ERROR', httpStatus: 503 });
      return documents.map((row) => ({ url: row.url, title: 'Fixture market page', snippet: row.snippet, retrievedAt: date }));
    } }],
    pageFetcher: { async fetch(url) {
      calls.page += 1;
      const row = documents.find((item) => item.url === url);
      return { url, status: row.status ?? 200, retrievedAt: date, contentType: 'text/html',
        html: '<html><body>' + (row.publisher ? '<p>Publisher: ' + row.publisher + '</p>' : '')
          + (row.original ? '<p>Original source: ' + row.original + '</p>' : '')
          + (row.surveyed ? surveyedParagraph(row.text) : '<p>' + row.text + '</p>') + '</body></html>' };
    } }
  };
  const input = { product: targetProduct, country: { raw: 'VN', code: 'VN', name: 'Vietnam' }, horizon: '未来 90 天' };
  const budget = createRunBudget({ limits: { ...limits, ...override }, signal, clock });
  return { budget, deps, input, calls };
}

export async function collect(options) {
  const { budget, deps, input } = await setup(options);
  try {
    const acquisition = await collectMarketEvidence({ input, budget }, deps);
    const synthesis = await synthesizeMarketEvidence({ input, acquisition, budget }, deps);
    const { used, ...snapshot } = budget.snapshot();
    return buildMarketReportDraft({ input, acquisition, synthesis, previousReportId: null, evidenceOrigin: 'fixture',
      budgetUsage: { ...snapshot, ...used, modelRequests: synthesis.modelExecutions.length, activeDurationMs: 10, wallDurationMs: 10, cost: null } });
  } finally {
    budget.dispose();
  }
}
