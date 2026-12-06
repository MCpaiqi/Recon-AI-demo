import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { registerFixtureReviewer, withFixtureServer } from '../runtime/fixture-server.mjs';
import { assertReviewWorkflow, assertSavedIdentityAndDiagnostics, assertSearchOwnership } from './discovery-m14-browser.mjs';

const modulePath = process.env.RECON_PLAYWRIGHT_MODULE;
const { chromium } = await import(modulePath ? pathToFileURL(path.resolve(modulePath)).href : 'playwright');
const browser = await chromium.launch({
  headless: true,
  ...(process.env.RECON_CHROMIUM_PATH ? { executablePath: process.env.RECON_CHROMIUM_PATH } : {})
});
console.log('Browser version:', browser.version());

async function withDiscoveryPage(baseUrl, width, check) {
  const context = await browser.newContext({ viewport: { width, height: 900 } });
  try {
    await context.route(/https?:\/\/(?!127\.0\.0\.1:)/, (route) => route.abort());
    const page = await context.newPage();
    const errors = [];
    const detailCalls = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('request', (entry) => {
      if (new URL(entry.url()).pathname === '/api/prospect-details') detailCalls.push(entry.url());
    });
    await page.goto(baseUrl);
    await page.locator('[data-view="prospects"]').click();
    await check(page);
    assert.deepEqual(detailCalls, []);
    assert.deepEqual(errors, []);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  } finally {
    await context.close();
  }
}

async function submitDiscovery(page) {
  await page.locator('[data-prospect-suggestion][data-country="VN"]').click();
  await page.locator('#prospect-form textarea').fill('厨房用不锈钢水槽');
  await page.locator('#prospect-form [name="targetCompanyType"]').selectOption('distributor');
  await page.locator('#prospect-form button[type="submit"]').click();
}

async function assertScopeDetails(page) {
  const pendingResponse = page.waitForResponse((response) =>
    new URL(response.url()).pathname === '/api/lead-discovery' && response.request().method() === 'POST');
  await submitDiscovery(page);
  const response = await pendingResponse;
  assert.ok(response.ok());
  const { run } = await response.json();
  const names = ['Alpha Sink Supply Ltd', 'Beta Export Supply Ltd'];
  const [alpha, beta] = names.map((name) => run.companies.find(({ companyName }) => companyName === name));
  assert.ok(alpha && beta, 'Expected both directory companies, received ' +
    run.companies.map(({ companyName }) => companyName).join(', '));
  assert.notEqual(alpha.id, beta.id);
  assert.deepEqual([alpha.scopeAssessment.country.status, alpha.scopeAssessment.country.relation], ['matched', 'office']);
  assert.deepEqual([beta.scopeAssessment.country.status, beta.scopeAssessment.country.relation], ['mismatched', null]);
  assert.deepEqual([alpha.scopeAssessment.product.status, beta.scopeAssessment.product.status], ['matched', 'mismatched']);

  const rows = names.map((name) => page.locator('.prospect-table-row').filter({ has: page.getByText(name, { exact: true }) }));
  const drawer = page.locator('#prospect-drawer-backdrop [role="dialog"]');
  const scope = drawer.locator('.detail-scope');
  const companyInfo = (label) => drawer.locator('.detail-info-list > div').filter({ hasText: label }).locator('strong');
  const countryCriterion = scope.locator('.criteria-card').filter({ hasText: '目标国家关系' });
  const productCriterion = scope.locator('.criteria-card').filter({ hasText: '商品范围' });
  for (const [index, row] of rows.entries()) {
    const company = index === 0 ? alpha : beta;
    const domain = index === 0 ? 'alpha-scope.example' : 'beta-scope.example';
    const path = index === 0 ? '/company-a' : '/company-b';
    const otherPath = index === 0 ? '/company-b' : '/company-a';
    await row.getByText(index === 0 ? /办事处匹配.*商品匹配/ : /国家关系不符.*商品不符/).waitFor();
    await row.locator('button').click();
    await drawer.getByRole('heading', { name: company.companyName, exact: true }).waitFor();
    assert.match(await companyInfo('企业所在地').innerText(), /^(?:CN|China|中国)$/);
    assert.equal(await companyInfo('目标市场').innerText(), 'Vietnam');
    assert.equal(await drawer.locator('.contact-list a[href="mailto:sales@' + domain + '"]').count(), 1);
    assert.equal(await drawer.locator('.contact-list a[href^="mailto:"]').count(), 1);
    if (index === 0) {
      await row.getByText('证据达标', { exact: false }).waitFor();
      await countryCriterion.getByText('办事处匹配', { exact: true }).waitFor();
      await countryCriterion.getByText(/办事处开展相关业务/).waitFor();
      await productCriterion.getByText('商品匹配', { exact: true }).waitFor();
      assert.match(await companyInfo('经营办事处').innerText(), /^(?:VN|Vietnam|越南)$/);
      assert.equal(await drawer.getByText('已通过人工审核', { exact: true }).count(), 0);
    } else {
      await countryCriterion.getByText('国家关系不符', { exact: true }).waitFor();
      await countryCriterion.getByText(/仅支持出口或服务市场关系/).waitFor();
      await productCriterion.getByText('商品不符', { exact: true }).waitFor();
      assert.match(await companyInfo('出口市场').innerText(), /^(?:VN|Vietnam|越南)$/);
    }
    for (const [criterion, field] of [[countryCriterion, 'country'], [productCriterion, 'product']]) {
      const disclosure = criterion.locator('summary');
      await disclosure.click();
      const source = criterion.locator('a[href^="https://directory.example' + path + '"]').first();
      await source.waitFor();
      assert.equal(await criterion.locator('a[href^="https://directory.example' + otherPath + '"]').count(), 0);
      await criterion.getByText('固定样本', { exact: false }).first().waitFor();
      const expectedIds = company.scopeAssessment[field].evidenceIds;
      const sources = await criterion.locator('.detail-source').allTextContents();
      assert.equal(sources.length, new Set(expectedIds).size);
      for (const record of run.evidenceRecords.filter(({ id }) => expectedIds.includes(id))) {
        assert.ok(sources.some((text) => (!record.excerpt || text.includes(record.excerpt))
          && (!record.retrievedAt || text.includes(record.retrievedAt))), 'scope evidence ' + record.id);
      }
    }
    const evidence = drawer.locator('.detail-evidence');
    await evidence.locator('summary').click();
    if (index === 1) await evidence.getByText(/来源提及的产品.*cotton socks/i).first().waitFor();
    assert.ok(await evidence.locator('a[href^="https://directory.example' + path + '"]').count());
    assert.equal(await evidence.locator('a[href^="https://directory.example' + otherPath + '"]').count(), 0);
    assert.equal(await drawer.evaluate((element) => element.scrollWidth <= element.clientWidth), true);
    await page.locator('#close-prospect-drawer').click();
  }
}

async function assertCountryAliasDetails(page) {
  const name = 'Alpha Supplies Ltd';
  await submitDiscovery(page);
  const row = page.locator('.prospect-table-row').filter({ has: page.getByText(name, { exact: true }) });
  await row.locator('button').click();
  const drawer = page.locator('#prospect-drawer-backdrop [role="dialog"]');
  await drawer.getByRole('heading', { name, exact: true }).waitFor();
  const companyInfo = (label) => drawer.locator('.detail-info-list > div').filter({ hasText: label }).locator('strong');
  assert.match(await companyInfo('企业所在地').innerText(), /^(?:China|中国)$/);
  assert.equal(await companyInfo('目标市场').innerText(), 'Vietnam');
  assert.equal(await companyInfo('出口市场').innerText(), 'Vietnam');
  const scope = drawer.locator('.detail-scope');
  await scope.getByText('国家关系不符', { exact: true }).waitFor();
  await scope.getByText(/仅支持出口或服务市场关系/).waitFor();

  const evidence = drawer.locator('.detail-evidence');
  await evidence.locator('summary').click();
  for (const [value, path] of [['China', 'products'], ['中国', 'contact']]) {
    const fact = evidence.locator('li').filter({ has: page.getByText('所在地 · ' + value, { exact: true }) });
    await fact.waitFor();
    const sourceUrls = await fact.locator('a').evaluateAll((links) => links.map((link) => link.href));
    assert.deepEqual([...new Set(sourceUrls)], ['https://alphasupplies.example/' + path]);
  }
  assert.equal(await drawer.evaluate((element) => element.scrollWidth <= element.clientWidth), true);
}

try {
  for (const width of [1440, 390]) {
    await withFixtureServer({ search: 'evidence', trade: 'source_observations' }, async ({ baseUrl, get }) => {
      const cookie = await registerFixtureReviewer(baseUrl);
      await withDiscoveryPage(baseUrl, width, async (page) => {
        await page.route('**/api/lead-discovery', async (route) => {
          const response = await route.fetch();
          assert.equal(response.status(), 200, 'legacy control POST /api/lead-discovery');
          const { run } = await response.json();
          const company = run.companies.find(({ domain }) => domain === 'vietsink.vn');
          const lead = run.leads.find(({ companyId }) => companyId === company.id);
          const runPath = '/api/lead-discovery/runs/' + run.id;
          for (const suffix of ['/hs/0', '/leads/' + lead.id]) {
            await get(runPath + suffix, {
              method: 'PATCH', headers: { Cookie: cookie, 'Content-Type': 'application/json' },
              body: JSON.stringify({ status: 'rejected', reviewNote: 'Fixture browser review' })
            });
          }
          const reviewed = (await get(runPath)).run;
          // Presentation controls exercise historical scope, zero and absent scores, and standalone HS.
          const historicalLead = reviewed.leads.find(({ id }) => id === lead.id);
          historicalLead.leadScore = 0;
          historicalLead.qualificationTier = 'verified';
          delete historicalLead.scopeAssessment;
          delete reviewed.companies.find(({ id }) => id === company.id).scopeAssessment;
          const delta = reviewed.companies.find(({ domain }) => domain === 'delta-sink.example');
          delete reviewed.leads.find(({ companyId }) => companyId === delta.id).leadScore;
          reviewed.product.vocabulary = {};
          const shared = reviewed.companies.find(({ domain }) => domain === 'shared-source.example');
          const [sharedEmail] = shared.contacts.filter(({ type }) => type === 'email');
          assert.equal(sharedEmail.evidenceIds.length, 2);
          sharedEmail.evidenceIds.push(sharedEmail.evidenceIds[0]);
          await route.fulfill({ response, json: { ok: true, run: reviewed } });
          if (width === 1440) {
            const fact = company.facts.find(({ field }) => field === 'companyName');
            const contact = company.contacts.find(({ type }) => type === 'email');
            const evidenceRecords = run.evidenceRecords.filter(({ id, sourceUrl }) =>
              [...fact.evidenceIds, ...contact.evidenceIds].includes(id) || sourceUrl === 'https://www.vietsink.vn/contact');
            const uniqueSample = evidenceRecords.filter((record, index) =>
              evidenceRecords.findIndex(({ sourceUrl, sourceType, excerpt }) => sourceUrl === record.sourceUrl
                && sourceType === record.sourceType && excerpt === record.excerpt) === index);
            console.log('API fixture sample:', JSON.stringify({ fact, contact, evidenceRecords: uniqueSample }));
          }
        });
        await submitDiscovery(page);

        const row = page.locator('.prospect-table-row').filter({ hasText: 'Viet Sink' });
        await row.getByText('人工拒绝', { exact: false }).waitFor();
        await row.getByText('历史 · 已验证', { exact: false }).waitFor();
        assert.equal(await row.locator('.match-pill small').innerText(), '0');
        assert.equal(await page.locator('.prospect-table-row').filter({ hasText: 'Delta Sink' }).locator('.match-pill small').innerText(), '—');
        await page.locator('#keyword-plan').getByText('已人工拒绝', { exact: false }).first().waitFor();
        await row.locator('button').click();
        const drawer = page.locator('#prospect-drawer-backdrop [role="dialog"]');
        await drawer.getByText('已被人工拒绝', { exact: true }).waitFor();
        assert.equal(await drawer.locator('.detail-info-list > div').filter({ hasText: '企业所在地' }).locator('strong').innerText(), '待核验');
        assert.equal(await drawer.locator('.detail-info-list > div').filter({ hasText: '目标市场' }).locator('strong').innerText(), 'Vietnam');
        const legacyScope = drawer.locator('.detail-scope');
        await legacyScope.getByText('历史结果缺少本次范围评估。', { exact: true }).waitFor();
        for (const reason of ['主体待核验', '国家关系待核验', '商品待核验']) {
          await legacyScope.getByText(reason, { exact: true }).waitFor();
        }
        assert.equal(await legacyScope.locator('a').count(), 0);
        assert.equal(await drawer.locator('.contact-list a[href^="mailto:"]').count(), 2);
        assert.equal(await drawer.locator('.contact-list a[href^="tel:"]').count(), 2);
        assert.equal(await drawer.locator('.contact-list a[href^="https://wa.me/"]').count(), 1);
        assert.equal(await drawer.locator('.contact-list a[href*="linkedin.com/company/"]').count(), 1);
        const evidence = drawer.locator('.detail-evidence');
        await evidence.locator('summary').click();
        await evidence.getByText('Contact desk handles dealer enquiries.', { exact: true }).first().waitFor();
        await evidence.getByText('固定样本', { exact: false }).first().waitFor();
        await page.locator('#close-prospect-drawer').click();
        await page.locator('.prospect-table-row').filter({ hasText: 'Shared Source Importer' }).locator('button').click();
        const sharedContact = drawer.locator('.contact-item').filter({ hasText: 'sales@shared-source.example' });
        await sharedContact.waitFor();
        const sources = sharedContact.locator('.detail-source');
        assert.equal(await sources.count(), 2, 'E must show both trade record IDs even when their URLs and excerpts match');
        const sourceText = await sources.allTextContents();
        for (const [id, time, event] of [
          ['row-1', '2024-01-02T03:04:05Z', '2024-01-01'],
          ['row-2', '2025-06-07T08:09:10Z', '2025-06-01']
        ]) assert.ok(sourceText.some((text) => text.includes(id) && text.includes(time) && text.includes(event)));
      });
      console.log('Chromium ' + width + 'px: historical and rejected results, contact channels, and both original trade observations.');
    });
  }
  for (const width of [1440, 390]) {
    await withFixtureServer({ search: 'scope_browser' }, async ({ baseUrl }) => {
      await withDiscoveryPage(baseUrl, width, assertScopeDetails);
      console.log('Chromium ' + width + 'px: same-domain companies, distinct office and export relationships, product scope and company-specific sources.');
    });
  }
  for (const width of [1440, 390]) {
    await withFixtureServer({ search: 'm12_regression_country_aliases' }, async ({ baseUrl }) => {
      await withDiscoveryPage(baseUrl, width, assertCountryAliasDetails);
      console.log('Chromium ' + width + 'px: China location, Vietnam export market and both original country facts and sources.');
    });
  }
  for (const width of [1440, 390]) {
    await withFixtureServer({ search: 'evidence', authoritativeHs: true,
      budget: { maxSearchCalls: 1, maxPageRequests: 1 } }, async ({ baseUrl }) => {
      await withDiscoveryPage(baseUrl, width, async (page) => {
        let companyId;
        let originalEvidence;
        for (const index of [0, 1]) {
          const pending = page.waitForResponse((response) =>
            new URL(response.url()).pathname === '/api/lead-discovery' && response.request().method() === 'POST');
          await submitDiscovery(page);
          const { run } = await (await pending).json();
          assert.equal(run.resultStatus, 'partial');
          assert.deepEqual(run.budgetUsage.used, { search: 1, page: 1 });
          const company = run.companies.find(({ domain }) => domain === 'vietsink.vn');
          assert.ok(company);
          if (index === 0) {
            companyId = company.id;
            originalEvidence = run.evidenceRecords.find(({ id, sourceType }) =>
              company.evidenceRecordIds.includes(id) && sourceType === 'company_website');
            assert.ok(originalEvidence);
          } else {
            assert.ok(run.reusedCompanyCount > 0);
            assert.equal(company.id, companyId);
            assert.deepEqual(run.evidenceRecords.find(({ id }) => id === originalEvidence.id), originalEvidence);
          }
          const row = page.locator('.prospect-table-row').filter({ hasText: 'Viet Sink' });
          await row.locator('button').click();
          const drawer = page.locator('#prospect-drawer-backdrop [role="dialog"]');
          await drawer.getByRole('heading', { name: company.companyName, exact: true }).waitFor();
          const evidence = drawer.locator('.detail-evidence');
          await evidence.locator('summary').click();
          await evidence.locator('a[href^="https://www.vietsink.vn/products/"]').first().waitFor();
          assert.equal(await drawer.evaluate((element) => element.scrollWidth <= element.clientWidth), true);
          await page.locator('#close-prospect-drawer').click();
        }
      });
      console.log('Chromium ' + width + 'px: truncated acquisition and cached company details preserve the original source.');
    });
  }
  for (const width of [1440, 390, 1560]) {
    await withFixtureServer({ search: 'evidence', trade: 'source_observations', authoritativeHs: true,
      budget: { maxSearchCalls: 1, maxPageRequests: 1 } }, async (fixture) => {
      await withDiscoveryPage(fixture.baseUrl, width, (page) => assertReviewWorkflow(page, fixture, submitDiscovery, width));
      console.log('Chromium ' + width + 'px: real UI review, read failures, session expiry, drawer/inline identity and saved-run restore.');
    });
  }
  await withFixtureServer({ search: 'evidence' }, async ({ baseUrl }) => {
    await withDiscoveryPage(baseUrl, 1440, (page) => assertSearchOwnership(page, submitDiscovery));
    console.log('Chromium 1440px: duplicate input protection and different-input searches with out-of-order responses.');
  });
  await withFixtureServer({ search: 'evidence' }, async (fixture) => {
    await withDiscoveryPage(fixture.baseUrl, 1440, (page) => assertSavedIdentityAndDiagnostics(page, fixture, submitDiscovery));
    console.log('Chromium 1440px: saved diagnostics, same-name companies, original HS slot and late restore 404.');
  });
} finally {
  await browser.close();
}
