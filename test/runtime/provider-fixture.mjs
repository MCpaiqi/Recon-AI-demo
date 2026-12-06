import dns from 'node:dns/promises';
import https from 'node:https';
import fs from 'node:fs/promises';
import { appendFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough, Readable } from 'node:stream';
import { HsRepository } from '../../src/lead-discovery/hs/hs-repository.js';
import { ApiTradeDataProvider } from '../../src/lead-discovery/acquisition/providers/api-trade-data-provider.js';
import { createProviderResponse } from '../../src/lead-discovery/acquisition/trade-data-provider.js';
import { LeadDiscoveryEngine } from '../../src/lead-discovery/engine.js';

const searchFixture = process.env.M0_SEARCH_FIXTURE;
const modelFixture = process.env.M0_MODEL_FIXTURE;
const researchTracePath = process.env.RECON_M21_TRACE_PATH;
const holdResearchContact = process.env.RECON_M21_HOLD_CONTACT === '1';
const researchBusinessError = process.env.RECON_M21_BUSINESS_ERROR === '1';
const publicationFailure = process.env.RECON_M21_FAIL_PUBLICATION;
const refreshFailure = process.env.RECON_M21_FAIL_REFRESH;
const uppercasePageName = process.env.RECON_M21_UPPERCASE_PAGE_NAME === '1';
if (publicationFailure) {
  const link = fs.link;
  fs.link = async (temporary, destination) => {
    if (existsSync(publicationFailure) && path.dirname(destination) === process.env.COMPANY_RESEARCH_DATA_DIR) {
      await fs.unlink(publicationFailure);
      // Let the real filesystem reject publication to a missing parent.
      return link(temporary, path.join(path.dirname(destination), 'missing', path.basename(destination)));
    }
    return link(temporary, destination);
  };
}
function traceResearch(kind, url) {
  if (researchTracePath) appendFileSync(researchTracePath, JSON.stringify({ kind, host: url.hostname, pathname: url.pathname }) + '\n');
}
const tradeFixture = process.env.M0_TRADE_FIXTURE;
const followupModel = {
  m12_followup_web: { concept: { category: 'sink' }, vocabulary: { en: ['stainless steel kitchen sinks'] } },
  m12_identity_merge: { concept: { category: 'sink', material: ['stainless steel'], application: ['kitchen'], synonyms: [] },
    vocabulary: { en: ['stainless steel kitchen sink'] }, hsCandidates: [] },
  m12_regression_office: { concept: { category: 'sink' },
    vocabulary: { en: ['stainless steel kitchen sinks'], vi: ['stainless steel kitchen sinks'] }, hsCandidates: [] },
  m12_followup_trade: {
    concept: { category: 'stainless steel kitchen sinks', material: ['stainless steel'], application: ['kitchen'],
      synonyms: ['stainless steel kitchen sink', 'kitchen sink'] },
    vocabulary: { en: ['stainless steel kitchen sink', 'kitchen sink'] }
  }
}[modelFixture === 'm12_regression_trade' ? 'm12_followup_trade' : modelFixture];
const successful = { search_metadata: { status: 'Success' } };
const company = {
  title: 'Viet Sink Import Export Co., Ltd | Chậu rửa inox',
  link: 'https://www.vietsink.vn/products/kitchen-sinks',
  snippet: 'Vietnam importer and distributor of stainless steel kitchen sinks. HS 732410.'
};
const evidenceHits = [
  { ...company, snippet: 'Products page lists stainless steel kitchen sinks. Vietnam distributor. HS 732410.' },
  { title: 'Viet Sink contact directory', link: 'https://www.vietsink.vn/contact', snippet: 'Contact desk handles dealer enquiries.' },
  {
    title: 'Delta Sink Distribution Co., Ltd', link: 'https://delta-sink.example/products',
    snippet: 'Vietnam distributor of stainless steel kitchen sinks. HS 732410.'
  },
  {
    title: 'Lotus Sink Supply Co., Ltd', link: 'https://lotus-sink.example/wholesale',
    snippet: 'Wholesale stainless steel kitchen sinks. Vietnam importer and distributor. HS 732410.'
  }
];
const scopeDirectory = [
  { id: 'a', name: 'Alpha Sink Supply Ltd', email: 'sales@alpha-scope.example',
    text: 'We distribute stainless steel kitchen sinks. Headquarters in China.',
    office: { '@type': 'Organization', name: 'Alpha Sink Supply Ltd Vietnam Office',
      address: { '@type': 'PostalAddress', addressCountry: 'Vietnam', addressLocality: 'Hanoi' },
      description: 'Vietnam operating office distributing stainless steel kitchen sinks.' } },
  { id: 'b', name: 'Beta Export Supply Ltd', email: 'sales@beta-scope.example',
    text: 'We distribute cotton socks. We export to Vietnam. Headquarters in China.' }
].map(({ id, name, email, text, office }) => {
  const url = 'https://directory.example/company-' + id;
  const organization = { '@context': 'https://schema.org', '@type': 'Organization', '@id': url + '#organization', name, url,
    address: { '@type': 'PostalAddress', addressCountry: 'China', addressLocality: 'Shanghai' }, department: office };
  const html = '<title>' + name + '</title><script type="application/ld+json">' + JSON.stringify(organization)
    + '</script><body><h1>' + name + '</h1><p>' + text + '</p><a href="mailto:' + email + '">Sales</a></body>';
  return { title: name, link: url, snippet: text, html };
});
const followupPages = scopePages([
  { name: 'Acme Ltd', host: 'acmegroup.example', path: 'trading', country: 'Vietnam',
    text: 'We distribute industrial goods.', mailbox: 'trading', profile: true },
  { name: 'Acme Ltd', host: 'acmegroup.example', path: 'distribution',
    text: 'We distribute stainless steel kitchen sinks.', mailbox: 'distribution', profile: true },
  { name: 'Alpha LLC', host: 'alpha.example', country: 'China', taxID: '12345678',
    text: 'We distribute stainless steel kitchen sinks.' },
  { name: 'Beta LLC', host: 'beta.example', country: 'Vietnam', taxID: '12345678',
    text: 'We distribute stainless steel kitchen sinks.' },
  { name: 'Alpha Supplies Ltd', host: 'alphasupplies.example', path: 'products', country: 'China',
    text: 'We are a distributor. Our Vietnam office sells chairs, and our China office distributes stainless steel kitchen sinks.' }
]);
const regressionGroup = scopePages([
  { name: 'Acme Ltd', host: 'acmegroup.example', path: 'trading', country: 'Vietnam',
    organizationId: 'https://acmegroup.example/organizations#trading', text: 'We distribute industrial goods.', mailbox: 'trading', profile: true },
  { name: 'Acme Ltd', host: 'acmegroup.example', path: 'distribution',
    organizationId: 'https://acmegroup.example/organizations#distribution', text: 'We distribute stainless steel kitchen sinks.', mailbox: 'distribution', profile: true }
]);
const regressionOffice = scopePages([
  { name: 'Alpha Supplies Ltd', host: 'alphasupplies.example', path: 'products', country: 'China', organizationId: null,
    text: 'We are a distributor. Our Vietnam office sells chairs, and our China office distributes stainless steel kitchen sinks.' }
]);
const countryAliasPages = scopePages([['products', 'China'], ['contact', '中国']].map(([path, country]) => ({
  name: 'Alpha Supplies Ltd', host: 'alphasupplies.example', path, country, profile: true,
  organizationId: 'https://alphasupplies.example/entities#company',
  text: 'We are a distributor of stainless steel kitchen sinks. We export to Vietnam.'
})));
const identityMergePages = scopePages([
  { name: 'Alpine Ltd', host: 'alpine.example', path: 'products', country: 'Vietnam', profile: true, email: null,
    organizationId: 'https://alpine.example/entities#company', sameAs: 'https://suppliers.example/alpine#organization',
    text: 'We are a distributor. We distribute stainless steel kitchen sinks.' },
  { name: 'Alpine Ltd', host: 'suppliers.example', path: 'alpine', profile: true, email: 'sales@alpine.example', contactHeading: true,
    website: 'https://alpine.example/', organizationId: 'https://suppliers.example/alpine#organization', text: 'We are a distributor.' }
]);
const directoryPages = {
  scope_browser: scopeDirectory, m12_followup_web: followupPages,
  m12_regression_group: regressionGroup, m12_regression_office: regressionOffice,
  m12_regression_country_aliases: countryAliasPages, m12_identity_merge: identityMergePages
}[searchFixture] || [];
let searchCalls = 0;

function scopePages(rows) {
  return rows.map(({ name, host, path = '', country, taxID, text, mailbox = 'sales',
    email = mailbox + '@' + host, contactHeading, profile, organizationId, sameAs, website }) => {
    const site = 'https://' + host + '/';
    const link = site + path;
    const nodeId = organizationId === null ? undefined : organizationId || link;
    const address = country ? { '@type': 'PostalAddress', addressCountry: country } : undefined;
    const organization = { '@type': 'Organization', '@id': nodeId, name, url: website || site, address, taxID, sameAs };
    const graph = [organization];
    if (profile) graph.push({ '@type': 'ProfilePage', url: link, mainEntity: { '@id': nodeId } });
    const contact = email ? '<a href="mailto:' + email + '">Sales</a>' : '';
    const contactBlock = contactHeading ? '<section><h2>Contact ' + name + '</h2>' + contact + '</section>' : contact;
    const html = '<title>' + name + '</title><script type="application/ld+json">'
      + JSON.stringify({ '@context': 'https://schema.org', '@graph': graph })
      + '</script><body><h1>' + name + '</h1><p>' + text + '</p>' + contactBlock + '</body>';
    return { title: name, link, html };
  });
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const modelPaths = [];
globalThis.fetch = async (input, options) => {
  const url = new URL(input);
  if (url.hostname === 'model.fixture.invalid' && modelFixture) {
    if (modelFixture === 'error') return jsonResponse({ error: { message: 'private fixture detail' } }, 502);
    if (modelFixture === 'primitive') return jsonResponse({ output_text: '"unexpected plain text"' });
    if (modelFixture === 'empty_object') return jsonResponse({ output_text: '{}' });
    const { input: messages, messages: chat } = JSON.parse(options.body);
    const prompt = (messages || chat)[1].content;
    if (modelFixture === 'm13_stop_last') {
      modelPaths.push(url.pathname);
      if (prompt.includes('international HS6')) {
        await fs.writeFile(path.join(process.env.LEAD_DISCOVERY_DATA_DIR, 'model-started'), JSON.stringify(modelPaths));
        return new Promise((resolve, reject) => {
          const complete = setTimeout(() => resolve(jsonResponse({ output_text: '[]' })), 1500);
          const abort = () => { clearTimeout(complete); reject(options.signal.reason); };
          if (options.signal.aborted) abort();
          else options.signal.addEventListener('abort', abort, { once: true });
        });
      }
    }
    const data = prompt.includes('ProductConcept')
      ? followupModel?.concept ?? { category: 'stainless steel sanitary ware', material: ['stainless steel'], application: ['kitchen'], synonyms: ['stainless steel kitchen sink'] }
      : prompt.includes('local B2B product vocabulary')
        ? followupModel?.vocabulary ?? { vi: ['chậu rửa inox'], en: ['stainless steel sink'] }
        : modelFixture === 'm12_regression_trade' ? [] : followupModel?.hsCandidates
          ?? [{ code: '732490', description: 'Other iron or steel sanitary ware', confidence: 0.8, reason: 'Other kitchen sanitary ware may need review.' }];
    if (modelFixture === 'wrong_vocabulary' && Array.isArray(data.vi)) {
      return jsonResponse({ output_text: JSON.stringify({ keywords: ['wrong shape'] }) });
    }
    if (modelFixture === 'incomplete' || modelFixture === 'chat_recovered') {
      if (messages) return jsonResponse({ status: 'incomplete', output_text: JSON.stringify(data) });
      if (modelFixture === 'incomplete') return new Response(null, { status: 503 });
      return jsonResponse({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(data) } }] });
    }
    if (modelFixture === 'chat_truncated') {
      if (messages) return new Response(null, { status: 404 });
      return jsonResponse({ choices: [{ finish_reason: 'length', message: { content: JSON.stringify(data) } }] });
    }
    return jsonResponse({ output_text: JSON.stringify(data) });
  }

  if (url.hostname === 'serpapi.com' && searchFixture) {
    searchCalls += 1;
    if (searchFixture === 'm13_cancel_pending') {
      await fs.writeFile(path.join(process.env.LEAD_DISCOVERY_DATA_DIR, 'search-started'), String(searchCalls));
      return new Promise((resolve, reject) => {
        const complete = setTimeout(() => resolve(jsonResponse({ ...successful, organic_results: [] })), 800);
        const abort = () => { clearTimeout(complete); reject(options.signal.reason); };
        if (options.signal?.aborted) abort();
        else options.signal?.addEventListener('abort', abort, { once: true });
      });
    }
    if (searchFixture === 'http') return jsonResponse({ error: 'private fixture detail' }, 503);
    if (searchFixture === 'rate_limit') return jsonResponse({ error: 'Your account has run out of searches.' });
    if (searchFixture === 'timeout') throw new DOMException('fixture timed out', 'TimeoutError');
    if (searchFixture === 'invalid') return jsonResponse({ ...successful, organic_results: null });
    if (searchFixture === 'invalid_link') return jsonResponse({ ...successful, organic_results: [{ ...company, link: 'not a URL' }] });
    if (searchFixture === 'mixed_links') {
      return jsonResponse({ ...successful, organic_results: [company, { link: 'not a URL' }] });
    }
    traceResearch('search', url);
    if (refreshFailure && existsSync(refreshFailure)) return jsonResponse({ error: 'Unavailable fixture search' }, 503);
    if (searchFixture === 'm21') {
      if (uppercasePageName && searchCalls > 1) return jsonResponse({ ...successful, organic_results: [] });
      if (researchBusinessError && url.searchParams.get('q')?.endsWith('contact phone')) {
        return jsonResponse({ ...successful, error: 'Fixture search operation failed' });
      }
      return jsonResponse({ ...successful, organic_results: [company] });
    }
    if (searchFixture === 'evidence') return jsonResponse({ ...successful, organic_results: evidenceHits });
    if (searchFixture === 'm12_identity_merge' && /^"Alpine Ltd" /i.test(url.searchParams.get('q') || '')) {
      return jsonResponse({ ...successful, organic_results: [] });
    }
    if (directoryPages.length) return jsonResponse({ ...successful, organic_results: directoryPages
      .map(({ title, link, snippet }) => ({ title, link, snippet })) });
    if (searchFixture === 'business' || (searchFixture === 'incomplete' && searchCalls === 2)
      || (searchFixture === 'companies' && searchCalls === 2)) {
      return jsonResponse({ ...successful, ...(searchFixture === 'business' && { organic_results: [company] }), error: 'private fixture detail' });
    }
    if (['companies', 'company_success'].includes(searchFixture)) return jsonResponse({ ...successful, organic_results: [company] });
    if (searchCalls === 1) return jsonResponse({ ...successful, organic_results: [] });
    return jsonResponse({
      ...successful,
      search_information: { organic_results_state: 'Fully empty' },
      error: "Google hasn't returned any results for this query."
    });
  }

  throw new Error('Unexpected outbound call in runtime fixture');
};

if (tradeFixture) {
  const bodies = {
    business: { error: 'private fixture detail' },
    malformed: { results: null },
    invalid: { results: [{}] },
    paginated: { results: [], nextPage: 2 },
    empty: { results: [] },
    accepted: { results: [] }
  };
  const importer = {
    companyName: 'Verified Vietnam Importer Ltd',
    importerCountry: 'Vietnam',
    website: 'https://verified-importer.vn/',
    companyType: 'importer',
    email: ['contact@verified-importer.example'],
    productDescription: 'stainless steel kitchen sinks',
    hsCodes: ['732410'],
    shipmentDate: '2025-02-07',
    retrievedAt: '2025-02-09T22:14:00+07:00',
    sourceRecordId: 'fixture-trade-7',
    hsCodeMatch: true,
    importActivity: true,
    sourceUrl: 'https://trade.fixture.invalid/importers/verified-vietnam-importer'
  };
  let tradeCalls = 0;
  ApiTradeDataProvider.prototype.executeWithRetry = async function ({ url }) {
    if (url.hostname !== 'trade.fixture.invalid') throw new Error('Unexpected fixture trade request');
    if (['source_observations', 'm22_observations'].includes(tradeFixture)) {
      const rows = [
        ['row-1', '2024-01-01', '2024-01-02T03:04:05Z'],
        ['row-2', '2025-06-01', '2025-06-07T08:09:10Z']
      ];
      if (tradeFixture === 'm22_observations') rows.push(['row-unlinked', '2025-06-02', '2025-06-08T08:09:10Z']);
      const results = rows.map(([sourceRecordId, shipmentDate, retrievedAt]) => ({
        ...importer, companyName: 'Shared Source Importer Ltd', website: 'https://shared-source.example/',
        importerOrganizationId: 'shared-source-importer',
        email: ['sales@shared-source.example'], products: ['stainless steel kitchen sink', 'bathroom sink'],
        sourceUrl: sourceRecordId === 'row-unlinked' ? null : 'https://trade.fixture.invalid/observations',
        sourceRecordId, shipmentDate, retrievedAt
      }));
      return { status: 200, body: { results } };
    }
    if (['scope_trade', 'scope_hs'].includes(tradeFixture)) {
      const row = { ...importer, importerOrganizationId: 'scope-importer', companyName: 'Scope Trade Importer Ltd',
        website: 'https://scope-trade.example/', email: ['sales@scope-trade.example'] };
      const record = (sourceRecordId, fields) => ({ ...row, sourceRecordId,
        sourceUrl: 'https://trade.fixture.invalid/records/' + sourceRecordId, ...fields });
      const results = tradeFixture === 'scope_hs' ? [record('scope-hs-only', {
        productDescription: undefined, hsCode: '73241010', hsCodes: [], shipmentCount: 3
      })] : [
        record('scope-sink', { shipmentCount: 7 }),
        record('scope-socks', { productDescription: 'cotton socks', hsCodes: [], shipmentCount: 400 }),
        record('scope-needs-evidence', { importerOrganizationId: 'needs-evidence-importer', companyName: 'Needs Evidence Importer Ltd',
          website: 'https://needs-evidence.example/', importerCountry: undefined, productDescription: undefined, hsCodes: [], shipmentCount: 65 })
      ];
      return { status: 200, body: { results } };
    }
    if (['m12_followup_trade', 'm12_regression_trade'].includes(tradeFixture)) {
      const row = { importerName: 'Harbour Supply Ltd', importerOrganizationId: 'harbour-review', importerCountry: 'VN',
        website: 'https://harbour-review.example/', shipmentCount: 100, totalValue: 5000, currency: 'USD',
        retrievedAt: '2025-02-09T22:14:00+07:00' };
      const mixed = 'Stainless steel kitchen sinks. Ceramic floor tiles.';
      const productMetrics = [
        { productDescription: 'Stainless steel kitchen sinks', shipmentCount: 3, totalValue: 150, currency: 'USD' },
        { productDescription: 'Ceramic floor tiles', shipmentCount: 97, totalValue: 4850, currency: 'USD' }
      ];
      const descriptions = tradeFixture === 'm12_regression_trade' ? [
        ['body-material', 'Kitchen sinks with stainless steel bodies'],
        ['optional-feature', 'Stainless steel kitchen sinks (no overflow hole)'],
        ['coordinated-denial', 'We do not import cotton socks or stainless steel kitchen sinks.']
      ] : [
        ['accessory', 'ceramic kitchen sinks with stainless steel drain covers'],
        ['material-denied', 'Kitchen sinks made of plastic, not stainless steel.'],
        ['product-denied', 'No stainless steel kitchen sinks are imported.'],
        ['comma', 'Stainless steel kitchen sinks, ceramic floor tiles'],
        ['period', mixed],
        ['newline', 'Stainless steel kitchen sinks\nCeramic floor tiles'],
        ['ideographic-period', 'stainless steel kitchen sinks。ceramic floor tiles'],
        ['allocated', mixed, productMetrics]
      ];
      const results = descriptions.map(([sourceRecordId, productDescription, productMetrics]) => ({ ...row, sourceRecordId, productDescription, productMetrics,
        sourceUrl: 'https://trade.fixture.invalid/records/' + sourceRecordId }));
      return { status: 200, body: { results } };
    }
    if (tradeFixture === 'm13_tax_jurisdiction') {
      tradeCalls += 1;
      const row = { ...importer, importerTaxCountry: 'Singapore', importerTaxId: '12345678' };
      return { status: 200, body: { results: tradeCalls === 1 ? [row] : [] } };
    }
    if (tradeFixture === 'cache_reuse') {
      tradeCalls += 1;
      return { status: 200, body: { results: tradeCalls === 1 ? [importer] : [] } };
    }
    if (tradeFixture === 'later_page_error') {
      if (url.searchParams.get('page') === '2') return { status: 200, body: bodies.business };
      return { status: 200, body: { nextPage: 2, results: [importer] } };
    }
    if (!(tradeFixture in bodies)) throw new Error('Unexpected fixture trade request');
    return { status: tradeFixture === 'accepted' ? 201 : 200, body: bodies[tradeFixture] };
  };
}

if (tradeFixture === 'scope_trade') {
  const discover = LeadDiscoveryEngine.prototype.discover;
  const mock = { name: 'fixture-mock', async searchImporters(query) {
    return createProviderResponse({ query, provider: this.name, sourceType: 'mock', results: [{
      importerName: 'Needs Evidence Importer Ltd', website: 'https://needs-evidence.example/', importerCountry: 'VN',
      productDescription: 'stainless steel kitchen sinks', shipmentCount: 999, dataStatus: 'confirmed',
      sourceRecordId: 'scope-mock-only', sourceUrl: 'https://mock.fixture.invalid/needs-evidence'
    }] });
  } };
  LeadDiscoveryEngine.prototype.discover = function (input, options) {
    if (!this.dataProviders.includes(mock)) this.dataProviders.push(mock);
    return discover.call(this, input, options);
  };
}

if (process.env.M0_AUTHORITATIVE_HS_FIXTURE === '1') {
  const loadHs = HsRepository.prototype.load;
  HsRepository.prototype.load = function () {
    this.suppliedDatasets = [{
      country: 'VN',
      hsDigits: 8,
      authoritative: true,
      source: 'm0_authoritative_tariff_fixture',
      ...(tradeFixture === 'scope_hs' && { sourceUrl: 'https://tariff.fixture.invalid/73241010' }),
      records: [{
        globalHs6: '732410',
        countryHsCode: '73241010',
        description: 'Stainless steel kitchen sinks',
        keywords: ['kitchen sink'],
        confidence: 1
      }]
    }];
    return loadHs.call(this);
  };
}

const pageFixture = process.env.M0_PAGE_FIXTURE || '200_html';
const companyHtml = '<html><head><title>Viet Sink Import Export Co., Ltd</title></head><body><h1>Viet Sink Import Export Co., Ltd</h1><p>Nhà nhập khẩu và nhà phân phối chậu rửa inox tại Vietnam. Stainless steel kitchen sinks, HS 732410.</p><a href="mailto:sales@vietsink.vn">sales@vietsink.vn</a></body></html>';
const productPageHtml = companyHtml.replace('<a href="mailto:sales@vietsink.vn">sales@vietsink.vn</a>', '');
const contactPageHtml = companyHtml.replace(/<p>.*?<\/p>/, '<p>Contact desk handles dealer enquiries.</p>').replace('</body>', [
  '<a href="mailto:orders@vietsink.vn">Sales orders</a>',
  '<a href="tel:+842812345678">First telephone</a>', '<a href="tel:+842887654321">Second telephone</a>',
  '<a href="https://wa.me/84901234567">WhatsApp</a>',
  '<a href="https://www.linkedin.com/company/viet-sink/">LinkedIn</a>', '</body>'
].join(''));
const researchMainHtml = companyHtml.replace('</head>', '<script type="application/ld+json">' + JSON.stringify({
  '@context': 'https://schema.org', '@type': 'Organization', name: 'Viet Sink Import Export Co., Ltd',
  description: 'We are an importer and distribute stainless steel kitchen sinks.',
  address: { '@type': 'PostalAddress', addressCountry: 'Vietnam' }
}) + '</script></head>').replace('</body>', '<a href="/contact">Contact</a></body>');
const researchRefreshPage = uppercasePageName ? researchMainHtml.replaceAll('Viet Sink Import Export Co., Ltd', 'VIET SINK IMPORT EXPORT CO., LTD')
  : researchMainHtml;
const researchRefreshHtml = researchRefreshPage.replace('</body>',
  '<a href="tel:+842812345678">Telephone</a></body>');
const researchContactHtml = contactPageHtml.replace('<p>Contact desk handles dealer enquiries.</p>',
  '<h2>Viet Sink Import Export Co., Ltd contact</h2><p>Contact desk handles dealer enquiries.</p>');
const deltaHtml = '<html><title>Delta Sink Distribution Co., Ltd</title><p>Vietnam distributor of stainless steel kitchen sinks, HS 732410.</p><a href="mailto:sales@delta-sink.example">Sales</a></html>';
const pageHosts = new Set(searchFixture === 'evidence'
  ? ['www.vietsink.vn', 'delta-sink.example', 'lotus-sink.example']
  : directoryPages.length ? directoryPages.map(({ link }) => new URL(link).hostname) : ['www.vietsink.vn']);
const privatePageBody = 'Authorization: Bearer fixture-page-secret';
const tooLarge = 1024 * 1024 + 1;

dns.lookup = async (hostname) => {
  if (!pageHosts.has(hostname)) throw new Error('Unexpected fixture DNS lookup');
  return [{ address: '192.0.2.23', family: 4 }];
};

https.request = (url, _options, onResponse) => {
  if (!pageHosts.has(url.hostname)) throw new Error('Unexpected fixture page request');
  const request = new EventEmitter();
  let onTimeout;
  let delayedResponse;
  let heldResearchContact = false;
  request.setTimeout = (_timeout, callback) => { onTimeout = callback; };
  request.destroy = (error) => {
    if (heldResearchContact) traceResearch('page_cancelled', url);
    request.emit('error', error);
    delayedResponse?.destroy(Object.assign(new Error('aborted'), { code: 'ECONNRESET' }));
  };
  request.end = () => {
    traceResearch('page', url);
    if (holdResearchContact && url.pathname === '/contact') {
      heldResearchContact = true;
      return;
    }
    if (pageFixture === 'network_timeout') {
      onTimeout();
      return;
    }

    const status = refreshFailure && existsSync(refreshFailure) ? 503
      : uppercasePageName && url.href !== company.link ? 404
      : researchBusinessError && url.pathname === '/contact' ? 404
      : url.hostname === 'lotus-sink.example' ? 504 : Number(pageFixture.split('_')[0]);
    const contentType = status === 504 || pageFixture.endsWith('_json') ? 'application/json' : 'text/html';
    const profile = directoryPages.find(({ link }) => link === url.href);
    const html = profile?.html || (url.hostname === 'delta-sink.example' ? deltaHtml
      : searchFixture === 'm21' ? (refreshFailure ? researchRefreshHtml : url.pathname === '/contact' ? researchContactHtml : researchMainHtml)
    : searchFixture === 'evidence' ? (url.pathname === '/contact' ? contactPageHtml : productPageHtml) : companyHtml);
    const body = status === 200 && pageFixture === '200_html' ? html
      : pageFixture === '200_large_stream' ? Buffer.alloc(tooLarge)
      : contentType === 'application/json' ? JSON.stringify({ error: privatePageBody }) : '<html>' + privatePageBody + '</html>';
    const delayedBody = pageFixture.includes('_body_');
    const response = delayedBody ? new PassThrough() : Readable.from([body]);
    if (delayedBody) delayedResponse = response;
    response.statusCode = status;
    response.headers = { 'content-type': contentType };
    if (pageFixture === '200_large_header') response.headers['content-length'] = String(tooLarge);
    if (pageFixture === '302_redirect_limit') response.headers.location = '/fixture-redirect';
    onResponse(response);
    if (delayedBody) {
      setImmediate(() => {
        if (pageFixture.endsWith('_timeout')) onTimeout();
        else request.destroy(new Error('Fixture connection reset'));
      });
    }
  };
  return request;
};

process.env.RECON_EVIDENCE_FIXTURE = '1';
await import('../../server.js');
