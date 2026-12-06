import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const observedAt = '2026-12-06T00:00:00.000Z';
const companies = [
  ['cedar-basin', 'Cedar Basin Distribution LLC', 'Riyadh', 'distributor'],
  ['oasis-kitchen', 'Oasis Kitchen Equipment Trading LLC', 'Jeddah', 'wholesaler'],
  ['juniper-fixtures', 'Juniper Wholesale Fixtures LLC', 'Dammam', 'wholesaler'],
  ['harbor-kitchen', 'Harbor Kitchen Fixtures Ltd', 'Riyadh', 'distributor'],
  ['summit-sink', 'Summit Sink Distribution Co', 'Jeddah', 'distributor'],
  ['palm-basin', 'Palm Basin Supplies LLC', 'Al Khobar', 'wholesaler']
].map(([id, name, city, role]) => {
  const host = id + '.demo.invalid';
  return { host, name, city, role, url: 'https://' + host + '/products',
    description: 'We are a Saudi Arabia ' + role + ' of stainless steel kitchen sinks and kitchen installation accessories.' };
});
const byHost = new Map(companies.map((company) => [company.host, company]));
const paths = new Set(['/', '/about', '/contact', '/products']);

function htmlFor(company) {
  const identity = { '@context': 'https://schema.org', '@type': 'Organization',
    name: company.name, url: 'https://' + company.host + '/',
    address: { '@type': 'PostalAddress', addressCountry: 'Saudi Arabia', addressLocality: company.city },
    description: company.description };
  const email = 'sales@' + company.host;
  return '<!doctype html><html lang="en"><head><title>' + company.name + '</title><script type="application/ld+json">' +
    JSON.stringify(identity) + '</script></head><body><main><h1>' + company.name + '</h1><p>Publisher: ' + company.name +
    '</p><p>' + company.description + '</p><p>We supply stainless steel kitchen sinks in Saudi Arabia through local trade showrooms.' +
    '</p><section><h2>Contact ' + company.name + '</h2><a href="mailto:' + email + '">' + email +
    '</a></section><p>Fictional sample for the Recon-AI workflow demonstration.</p></main></body></html>';
}

const searchProvider = {
  name: 'hackathon-demo-catalogue',
  async search(query, { country = 'SA', limit = companies.length } = {}) {
    if (country !== 'SA') return [];
    const text = String(query ?? '');
    const direct = companies.find(({ name, host }) => text.toLowerCase().includes(name.toLowerCase()) || text.includes(host));
    if (!direct && !/sink|basin|732410|حوض|أحواض|水槽/iu.test(text)) return [];
    const candidates = direct ? [direct] : companies;
    return candidates.slice(0, limit).map(({ url, name, description }) =>
      ({ url, title: name, snippet: description, retrievedAt: observedAt }));
  }
};
const pageFetcher = {
  async fetch(url) {
    const target = new URL(url);
    const company = byHost.get(target.hostname);
    const pathname = target.pathname.replace(/\/$/, '') || '/';
    if (target.protocol !== 'https:' || target.username || target.password || target.port || target.search ||
      !company || !paths.has(pathname)) throw new Error('URL is outside the demo catalogue');
    return { url: target.href, status: 200, contentType: 'text/html', retrievedAt: observedAt, html: htmlFor(company) };
  }
};

export async function createHackathonDemo({ port } = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'recon-h2-demo-'));
  const env = {
    PORT: port ?? '3000',
    RECON_EVIDENCE_FIXTURE: '1',
    RECON_USERS_FILE: path.join(directory, 'users.json'),
    LEAD_DISCOVERY_DATA_DIR: path.join(directory, 'discovery'),
    COMPANY_RESEARCH_DATA_DIR: path.join(directory, 'dossiers'),
    COMPANY_RESEARCH_BATCH_DATA_DIR: path.join(directory, 'batches'),
    MARKET_RESEARCH_DATA_DIR: path.join(directory, 'market'),
    MARKET_RESEARCH_MAX_MODEL_REQUESTS: '0',
    LEAD_DISCOVERY_MAX_QUERIES: '5'
  };
  return { directory, env, searchProvider, pageFetcher };
}
