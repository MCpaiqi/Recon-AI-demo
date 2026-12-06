import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { createLeadDiscoveryEngine } from '../../src/lead-discovery/index.js';
import { SerpApiSearchProvider } from '../../src/lead-discovery/acquisition/providers/serpapi-provider.js';

test('partially invalid search results preserve an explicit retrieval gap', async () => {
  const invalid = { title: 'Alpha Sink Supplies Ltd', link: 'https://synthetic:only@alpha.example/',
    snippet: 'We distribute stainless steel sinks in Vietnam.' };
  const validCompany = { title: 'Alpha Sink Supplies Ltd', link: 'https://alpha.example/products',
    snippet: invalid.snippet };
  const validNonCompany = { title: 'Privacy Policy', link: 'https://directory.example/privacy', snippet: 'Privacy Policy' };
  let rows;
  let calls = 0;
  const server = http.createServer((_req, res) => {
    calls += 1;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    const query = new URL(_req.url, 'http://localhost').searchParams.get('q');
    const hits = query.includes('Alpha Sink Supplies Ltd') ? [] : rows;
    res.end(JSON.stringify({ search_metadata: { status: 'Success' }, organic_results: hits }));
  });
  const sockets = new Set();
  server.on('connection', (socket) => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const provider = new SerpApiSearchProvider({ apiKey: 'synthetic-only',
    endpoint: 'http://127.0.0.1:' + server.address().port });
  const aiProvider = { async generateJson({ task }) {
    if (task === 'product_concept') return { category: 'sink' };
    if (task === 'product_vocabulary') return { vi: ['stainless steel sinks'], en: ['stainless steel sinks'] };
    return [{ code: '732410', description: 'Stainless steel sinks', confidence: 0.9, reason: 'Fixture match' }];
  } };
  try {
    const engine = await createLeadDiscoveryEngine({ aiProvider, evidenceOrigin: 'fixture', maxSearchQueries: 1,
      searchProviders: [provider],
      countryHsProviders: [{ name: 'authoritative-tariff-fixture', async mapHsCodes() {
        return [{ globalHs6: '732410', countryHsCode: '73241010', description: 'Stainless steel sinks',
          authoritative: true, source: 'fixed-tariff', evidenceType: 'tariff_database', sourceUrl: 'https://tariff.example/73241010' }];
      } }],
      pageFetcher: { async fetch(url) {
        const org = { '@type': 'Organization', name: validCompany.title, url, address: { addressCountry: 'Vietnam' } };
        const html = url === validCompany.link ? '<title>' + validCompany.title + '</title><script type="application/ld+json">'
          + JSON.stringify(org) + '</script><p>' + validCompany.snippet + '</p>' : '<title>Privacy Policy</title><h1>Privacy Policy</h1>';
        return { url, status: 200, html };
      } }
    });
    for (const [label, inputRows] of [['empty', []], ['all invalid', [invalid]], ['mixed invalid', [invalid, validNonCompany]]]) {
      rows = inputRows;
      const before = calls;
      const run = await engine.discover({ country: 'VN', product: 'stainless steel sinks' });
      const executed = run.queryExecutions?.filter(({ status }) => status !== 'skipped');
      assert.equal(calls - before, 1);
      assert.equal(run.leads.length, 0);
      if (label === 'empty') {
        assert.equal(run.resultStatus, 'empty');
        assert.equal(executed[0].resultCount, 0);
      } else if (label === 'all invalid') {
        assert.equal(run.resultStatus, 'unavailable');
        assert.equal(executed[0].status, 'failed');
      } else {
        // Preserve valid results and their original count while reporting the incomplete retrieval.
        assert.equal(executed[0].errorCode, 'SEARCH_INVALID_RESULT');
        assert.equal(executed[0].reason, 'provider_warning');
        assert.ok(run.reasons.length > 0, 'the run must explain the rejected portion of the provider response');
        assert.equal(run.resultStatus, 'unavailable');
        assert.equal(executed[0].resultCount, 2);
        assert.ok(run.evidenceRecords.some(({ sourceUrl }) => sourceUrl === validNonCompany.link));
      }
    }
    rows = [invalid, validCompany];
    const withCompany = await engine.discover({ country: 'VN', product: 'stainless steel sinks' });
    assert.equal(withCompany.resultStatus, 'partial');
    assert.equal(withCompany.companies[0].companyName, validCompany.title);
    assert.equal(withCompany.queryExecutions.find(({ status }) => status === 'succeeded').resultCount, 2);
    assert.ok(withCompany.reasons.some(({ providerErrorCode }) => providerErrorCode === 'SEARCH_INVALID_RESULT'));
    assert.ok(withCompany.evidenceRecords.some(({ sourceUrl }) => sourceUrl === validCompany.link));
    assert.ok(!JSON.stringify(withCompany).includes('synthetic:only'));
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  }

});
