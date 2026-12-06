import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const currentSource = fileURLToPath(new URL('../../', import.meta.url));
export const fixtureDate = '2026-12-05T13:17:00.000Z';
const limits = { maxSearchCalls: 6, maxPageRequests: 12, pageConcurrency: 3, perHostConcurrency: 1, activeTimeoutMs: 180000 };
const receiptSha = '59b95759e4cb9cd9641612fdece9bbf717629bedd28cd38b675c81ac1842262f';
const expectedPages = [
  ['carysil', 'bcb8a47e8f396500eee5562d14062f44b937d9c76d57eadcee98543aedc4f151'],
  ['jawdah', 'a2211e3b30d917ad394acb4d99666d47e9b32eae7171a5e286956db13f87d32d'],
  ['matrix', '090e78128127a410930b6ae0080195a4793f1351aad8c4ea2c1529695bac9d43'],
  ['hinox', '0e3588659dcaf63461a2382a73a87919c23f792d1b51cfb6d822c491da0d5ff2']
];

export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

export async function readArchivedPages(directory) {
  const receiptBytes = await fs.readFile(path.join(directory, 'diagnostic-receipt.json'));
  assert.equal(sha256(receiptBytes), receiptSha, 'sealed R4.2 diagnostic receipt SHA-256');
  const receipt = JSON.parse(receiptBytes.toString('utf8'));
  assert.deepEqual(receipt.targets.map(({ id }) => id), expectedPages.map(([id]) => id));
  assert.equal(receipt.state, 'completed');
  assert.equal(receipt.transports.length, 4);
  assert.equal(receipt.authorization.limits.maxPageTransports, 4);
  return Promise.all(receipt.targets.map(async (target, index) => {
    const { id, finalUrl, retrievedAt, sha256: expected, file, httpStatus, contentType, truncated } = target;
    assert.equal(target.state, 'saved');
    assert.equal(httpStatus, 200);
    assert.equal(truncated, false);
    assert.equal(file, id + '.html');
    const bytes = await fs.readFile(path.join(directory, file));
    assert.equal(sha256(bytes), expected);
    assert.equal(expected, expectedPages[index][1]);
    assert.equal(bytes.length, target.bytes);
    return { id, url: finalUrl, status: httpStatus, contentType, retrievedAt, html: bytes.toString('utf8') };
  }));
}

export async function loadReplaySource(root, expectedRecipe) {
  assert.ok(path.isAbsolute(root), 'Pass an absolute source tree for ' + expectedRecipe);
  const load = (filename) => import(pathToFileURL(path.join(root, filename)).href);
  const reportModel = await load('src/market-research/report-model.js');
  if (reportModel.marketRecipeVersion !== expectedRecipe) {
    throw new Error(`Replay source recipe mismatch at ${root}. Expected ${expectedRecipe}, found ${reportModel.marketRecipeVersion}. Use the matching source tree before replaying evidence or building a draft.`);
  }
  return { load, reportModel };
}

export async function collectArchivedMarket({ load }, country, pages) {
  const [{ createCountryRegistry }, { createRunBudget }, { collectMarketEvidence }] = await Promise.all([
    load('src/lead-discovery/country-registry.js'), load('src/lead-discovery/acquisition/run-budget.js'),
    load('src/market-research/acquisition.js')
  ]);
  const countryRegistry = await createCountryRegistry();
  const input = { product: '不锈钢厨房水槽', horizon: '当前公开资料', country: {
    code: country, raw: country, name: countryRegistry.get(country).config.name
  } };
  const budget = createRunBudget({ limits, clock: () => Date.parse(fixtureDate) });
  const savedFetch = globalThis.fetch;
  let blocked = 0;
  globalThis.fetch = () => {
    blocked += 1;
    throw new Error('External transport is forbidden while collecting archived HTML.');
  };
  try {
    const acquisition = await collectMarketEvidence({ input, budget }, {
      countryRegistry, evidenceOrigin: 'fixture',
      searchProviders: [{ name: 'sealed-page-replay', async search() {
        return pages.map(({ url, id, retrievedAt }) => ({ url, title: id, snippet: '', retrievedAt }));
      } }],
      pageFetcher: { async fetch(url) {
        const page = pages.find((entry) => entry.url === url);
        assert(page, 'Replay page request must be satisfied solely by the local input.');
        return page;
      } }
    });
    assert.equal(blocked, 0, 'all replay page transport was satisfied by the local archive');
    const { used, ...snapshot } = budget.snapshot();
    assert.deepEqual(used, { search: 6, page: pages.length });
    const budgetUsage = { ...snapshot, ...used, modelRequests: 0, activeDurationMs: 0, wallDurationMs: 0, cost: null };
    return { input, acquisition, budget, budgetUsage };
  } catch (error) {
    budget.dispose();
    throw error;
  } finally {
    globalThis.fetch = savedFetch;
  }
}
