import test from 'node:test';
import assert from 'node:assert/strict';
import { collectCompanyResearch } from '../../src/company-research/acquisition.js';
import { restoreResearchSource } from '../../src/company-research/source-company.js';
import { buildDossierDraft } from '../../src/company-research/dossier-model.js';
import { alpha, extract, html, origin, observedAt, runFor, url } from './fixture.mjs';

const phone = '<a href="tel:+84281234567">Telephone</a>';
const address = (name, email) => '<section><h2>' + name + ' contact</h2><a href="mailto:' + email + '">Sales</a></section>';
const otherContacts = '<a href="mailto:sales@beta.example">Sales</a>' + phone
  + '<a href="https://www.linkedin.com/company/beta-llc/">LinkedIn</a>';

async function research(company, content, finalUrl = url) {
  const source = restoreResearchSource(runFor(company), company.id, { evidenceOrigin: origin });
  const acquisition = await collectCompanyResearch({ source, refresh: true }, { budgetLimits: { maxPageRequests: 1 },
    pageFetcher: { async fetch() { return { url: finalUrl, status: 200, html: content, retrievedAt: '2025-02-09T12:30:00Z' }; } } });
  return buildDossierDraft({ source, acquisition });
}

test('nested and plain foreign contact blocks are excluded, with a positive Beta subject control', async () => {
  for (const block of ['<div><h2>Beta LLC</h2><p>Contacts for Beta LLC:</p></div>',
    '<div><div><h2>Beta LLC</h2></div><div><p>Contacts for Beta LLC:</p></div></div>']) {
    const body = html({ extra: '<section>' + block + '<div>' + otherContacts + '</div></section>' });
    const negative = await research(alpha(), body);
    assert.deepEqual(negative.contacts, []);
    const betaUrl = 'https://beta.example/';
    const beta = { ...extract(html({ name: 'Beta LLC' }), betaUrl), id: 'company_beta' };
    const accepted = await research(beta, html({ name: 'Beta LLC', contacts: otherContacts }), betaUrl);
    assert.deepEqual(new Set(accepted.contacts.map(({ type }) => type)), new Set(['phone', 'email', 'linkedin']));
    assert.ok(accepted.contacts.every(({ observedAt }) => observedAt === '2025-02-09T12:30:00Z'));
  }
});

test('website credits and non-contact identifiers are excluded; WhatsApp requires an explicit channel', async () => {
  const credits = '<p>Website developed by <a href="mailto:webmaster@alphasupplies.example">Web Support</a></p>';
  const content = phone + '<script>var x="script@alphasupplies.example"</script><style>/* css@alphasupplies.example */</style>'
    + credits + '<p>Tax ID: 123456789 Order ID: 88888888</p>';
  const ordinary = await research(alpha(), html({ contacts: content }));
  assert.deepEqual(ordinary.contacts.map(({ value, type }) => [value, type]), [['+84281234567', 'phone']]);
  const explicit = await research(alpha(), html({ contacts: content + '<a href="https://wa.me/84281234567">WhatsApp</a>' }));
  assert.ok(explicit.contacts.some(({ type, value }) => type === 'whatsapp' && value === '+84281234567'));
});

test('same URL, multiple values, case differences and repeat observations retain IDs and time', async () => {
  const company = alpha({ contacts: phone + '<a href="mailto:sales@alphasupplies.example">Sales</a>' });
  const content = html({ contacts: phone + '<a href="tel:+84281234568">Second phone</a>' })
    + address('Alpha Supplies Ltd', 'SALES@alphasupplies.example') + address('Alpha Supplies Ltd', 'sales@alphasupplies.example');
  const dossier = await research(company, content);
  const sales = dossier.contacts.filter(({ type }) => type === 'email');
  assert.deepEqual(new Set(sales.map(({ value }) => value)), new Set(['sales@alphasupplies.example', 'SALES@alphasupplies.example']));
  assert.equal(sales.length, 3);
  assert.equal(new Set(sales.map(({ id }) => id)).size, 3);
  assert.deepEqual(new Set(sales.map((contact) => contact.observedAt)), new Set([observedAt, '2025-02-09T12:30:00Z']));
  assert.deepEqual(new Set(dossier.contacts.filter(({ type }) => type === 'phone').map(({ value }) => value)), new Set(['+84281234567', '+84281234568']));
  assert.ok(dossier.contacts.every(({ evidenceIds }) => evidenceIds.every((id) =>
    dossier.evidenceRecords.find((record) => record.id === id)?.sourceUrl === url)));
});

test('same directory and same name do not override separate organization URIs', async () => {
  const directory = 'https://directory.example/';
  const profile = (suffix, links = '') => '<title>Alpha Supplies Ltd</title><h1>Alpha Supplies Ltd</h1>'
    + '<script type="application/ld+json">' + JSON.stringify({ '@context': 'https://schema.org', '@type': 'ProfilePage',
      mainEntity: { '@type': 'Organization', '@id': directory + 'org#' + suffix, name: 'Alpha Supplies Ltd',
        url: 'https://alphasupplies.example/' } }) + '</script>' + links;
  const company = { ...extract(profile('one'), directory + 'one'), id: 'company_alpha' };
  const output = await research(company, profile('two', address('Alpha Supplies Ltd', 'other@alphasupplies.example')), directory + 'two');
  assert.ok(output.reasons.some(({ code }) => code === 'PAGE_IDENTITY_UNRESOLVED'));
  assert.deepEqual(output.contacts, []);
});

test('target market, office activity and a local product match are evaluated independently', async () => {
  const china = alpha({ location: 'China', statement: 'We are an importer and distribute stainless steel kitchen sinks. We export to Vietnam.' });
  const office = alpha({ location: 'China', statement: 'We distribute stainless steel kitchen sinks. Our Vietnam office sells floor tiles.' });
  const local = alpha({ contacts: phone });
  for (const company of [china, office, local]) {
    const source = restoreResearchSource(runFor(company), company.id, { evidenceOrigin: origin });
    const acquisition = await collectCompanyResearch({ source }, { searchProviders: [{ async search() { return []; } }] });
    const { scopeAssessment } = buildDossierDraft({ source, acquisition });
    assert.equal(scopeAssessment.product.status, 'matched');
    assert.equal(scopeAssessment.eligibleForVerified, company === local);
    assert.equal(scopeAssessment.country.status === 'matched', company === local);
  }
});

test('an inline distributor label still binds its links when website credits are scoped locally', async () => {
  const body = html({ extra: '<section><h2>Alpha Supplies Ltd contact</h2>'
    + '<div><span>Contacts for Beta LLC:</span>' + otherContacts + '</div></section>' });
  const dossier = await research(alpha(), body);
  assert.deepEqual(dossier.contacts, []);
});
