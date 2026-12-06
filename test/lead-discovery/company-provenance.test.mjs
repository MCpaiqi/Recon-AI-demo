import assert from 'node:assert/strict';
import test from 'node:test';
import { extractCompany } from '../../src/lead-discovery/company/company-extractor.js';
import { contactEvidenceBlocks } from '../../src/lead-discovery/company/contact-extractor.js';

const target = { country: 'SG', name: 'Singapore', countryAliases: ['Singapore', 'SG'], cities: ['Singapore'] };
const betaContacts = [
  ['email', 'sales@beta.example'],
  ['phone', '+6567890123'],
  ['linkedin', 'https://www.linkedin.com/company/beta-llc/']
];
const betaSection = '<section><h2>Distributor contact: Beta LLC</h2><p>These contact channels belong to Beta LLC:</p>'
  + '<a href="mailto:sales@beta.example">Beta LLC sales email</a>'
  + '<a href="tel:+6567890123">Beta LLC telephone</a>'
  + '<a href="https://www.linkedin.com/company/beta-llc/">Beta LLC LinkedIn</a></section>';
const alphaSection = '<section><h2>Alpha LLC contact desk</h2><a href="mailto:office@alpha.example">Alpha LLC email</a></section>';
const alpha = { '@type': 'Organization', name: 'Alpha LLC', url: 'https://alpha.example/' };
const beta = { '@type': 'Organization', name: 'Beta LLC', url: 'https://beta.example/' };
const betaAddress = { '@type': 'PostalAddress', streetAddress: '12 Beta Road', addressLocality: 'Singapore', addressCountry: 'Singapore' };

function extract({ owner = 'Alpha', body = '', graph } = {}) {
  const pageUrl = 'https://' + owner.toLowerCase() + '.example/contact';
  const structured = graph ? '<script type="application/ld+json">'
    + JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }) + '</script>' : '';
  return extractCompany({
    searchResult: { url: pageUrl, title: owner + ' LLC', snippet: '', sources: [] },
    page: { url: pageUrl, status: 200, retrievedAt: '2025-02-01T10:15:00Z',
      html: '<html><title>' + owner + ' LLC</title>' + structured + '<body><h1>' + owner + ' LLC</h1>' + body + '</body></html>' },
    country: target, productVocabulary: {}, hsCodes: [], evidenceOrigin: 'fixture'
  });
}

test('A excludes explicitly attributed distributor contacts from the page owner evidence', () => {
  const company = extract({ body: betaSection + alphaSection });
  assert.equal(company.companyName, 'Alpha LLC');
  assert.ok(company.email.includes('sales@beta.example'), 'legacy scoring input is preserved');
  for (const [type, value] of betaContacts) {
    assert.ok(!company.contacts.some((contact) => contact.type === type && contact.value === value),
      value + ' belongs to Beta LLC');
  }
  const own = company.contacts.find(({ value }) => value === 'office@alpha.example');
  assert.equal(own.status, 'observed');
  const evidence = company.evidenceRecords.find(({ id }) => id === own.evidenceIds[0]);
  assert.match(evidence.excerpt, /Alpha LLC/);
  assert.match(evidence.excerpt, /office@alpha\.example/);
});

test('A keeps the same explicit Beta contacts observed when Beta owns the page', () => {
  const company = extract({ owner: 'Beta', body: betaSection });
  for (const [type, value] of betaContacts) {
    const record = company.contacts.find((contact) => contact.type === type && contact.value === value);
    assert.equal(record?.status, 'observed', value);
    const evidence = company.evidenceRecords.find(({ id }) => id === record.evidenceIds[0]);
    assert.match(evidence.excerpt, /Beta LLC/);
    assert.ok(evidence.excerpt.includes(value));
    assert.equal(record.observedAt, '2025-02-01T10:15:00Z');
  }
});

test('A does not inherit the page owner for a short or overlapping named distributor', () => {
  const company = extract({ body: [
    '<section><h2>Distributor contact: Beta</h2><a href="tel:+6561234567">Telephone</a></section>',
    '<section><h2>Partner contact: Beta Alpha LLC</h2><a href="mailto:orders@alpha.example">Orders</a></section>',
    alphaSection
  ].join('') });
  assert.ok(!company.contacts.some(({ value }) => ['+6561234567', 'orders@alpha.example'].includes(value)));
  assert.equal(company.contacts.find(({ value }) => value === 'office@alpha.example')?.status, 'observed');
});

test('A retains distributor ownership across a nested header or a standalone label', () => {
  const company = extract({ body: [
    '<section><header><h2>Distributor contact: Beta LLC</h2></header>',
    '<div><a href="tel:+6567890123">Call</a></div></section>',
    '<section><div>Distributor contact: Beta LLC</div>',
    '<div><a href="mailto:sales@beta.example">Email</a></div></section>',
    alphaSection
  ].join('') });
  assert.ok(!company.contacts.some(({ value }) => ['+6567890123', 'sales@beta.example'].includes(value)));
  assert.equal(company.contacts.find(({ value }) => value === 'office@alpha.example')?.status, 'observed');
});

test('A recognizes an owner-labeled telephone in an ordinary div', () => {
  const company = extract({ body: '<section><h2>Contact Alpha LLC</h2><div>Phone: +6567890123</div></section>' });
  const phone = company.contacts.find(({ value }) => value === '+6567890123');
  assert.equal(phone?.status, 'observed');
  assert.match(company.evidenceRecords.find(({ id }) => id === phone.evidenceIds[0]).excerpt, /Alpha LLC.*Phone: \+6567890123/);
});

test('A does not use a page heading as ownership of an unlabeled contact inside a separate section', () => {
  const company = extract({ body: '<section><h2>Office directory</h2><a href="tel:+6567890123">Call</a></section>' });
  const phone = company.contacts.find(({ value }) => value === '+6567890123');
  assert.equal(phone?.status, 'unverified');
  assert.deepEqual(phone.evidenceIds, []);
});

const directoryRetrievedAt = '2025-02-07T12:30:00Z';
const distributorHeading = 'Distributor contact: Beta LLC';
const distributorNote = 'These contact channels belong to Beta LLC:';
const directoryLabels = '<h3>' + distributorHeading + '</h3><p>' + distributorNote + '</p>';
const directoryLinks = '<a href="mailto:sales@beta.example">Email</a><a href="tel:+6567890123">Call</a>';
const alphaDirectoryLinks = '<a href="mailto:office@alpha-mail.example">Email</a><a href="tel:+6561234567">Call</a>';

function contactDirectory(contents, owner = 'Alpha') {
  const name = owner + ' LLC';
  return '<title>' + name + '</title><h1>' + name + '</h1><section><h2>' + name + ' contact directory</h2>'
    + contents + '</section>';
}

function extractDirectory(html, owner = 'Alpha') {
  const url = 'https://' + owner.toLowerCase() + '.example/contact';
  return extractCompany({
    searchResult: { url, title: owner + ' LLC', snippet: '', sources: [] },
    page: { url, status: 200, retrievedAt: directoryRetrievedAt, html },
    country: { country: 'VN', name: 'Vietnam', countryAliases: [], cities: [], buyerRoles: {}, adjacentBuyerRoles: {} },
    productVocabulary: {}, hsCodes: [], evidenceOrigin: 'fixture'
  });
}

function assertDirectoryObservations(company, values, owner, context) {
  for (const value of values) {
    const contact = company.contacts.find((item) => item.value === value);
    assert.equal(contact?.status, 'observed', value);
    assert.equal(contact.observedAt, directoryRetrievedAt);
    const evidence = company.evidenceRecords.find(({ id }) => id === contact.evidenceIds[0]);
    assert.equal(evidence.sourceUrl, 'https://' + owner + '.example/contact');
    assert.equal(evidence.origin, 'fixture');
    assert.equal(evidence.retrievedAt, directoryRetrievedAt);
    assert.ok(evidence.excerpt.includes(context), evidence.excerpt);
    assert.ok(evidence.excerpt.includes(value), evidence.excerpt);
  }
}

for (const [label, before, after] of [
  ['ordinary div', '<div>', '</div>'], ['header', '<header>', '</header>'],
  ['no wrapper', '', ''], ['nested divs', '<div><div>', '</div></div>']
]) {
  test('A excludes distributor contacts and retains both labels with ' + label, () => {
    const html = contactDirectory(before + directoryLabels + after + '<div>' + directoryLinks + '</div>');
    const company = extractDirectory(html);
    assert.equal(company.companyName, 'Alpha LLC');
    assert.deepEqual(company.email, ['sales@beta.example']);
    assert.deepEqual(company.phone, ['+6567890123']);
    assert.deepEqual(company.evidence.contacts.email, company.email);
    assert.deepEqual(company.evidence.contacts.phone, company.phone);
    assert.deepEqual(company.contacts.map(({ type, value, status }) => ({ type, value, status })), []);

    const links = contactEvidenceBlocks(html).filter(({ href }) => href);
    assert.equal(links.length, 2);
    for (const { context } of links) {
      assert.ok(context.includes(distributorHeading));
      assert.ok(context.includes(distributorNote));
    }
  });
}

test('A cites the wrapped ownership note when Beta is the page subject', () => {
  const html = contactDirectory('<div>' + directoryLabels + '</div><div>' + directoryLinks + '</div>', 'Beta');
  const company = extractDirectory(html, 'Beta');
  assert.equal(company.companyName, 'Beta LLC');
  assertDirectoryObservations(company, ['sales@beta.example', '+6567890123'], 'beta', distributorNote);
});

test('A keeps ownership within its section when an independent Alpha section follows', () => {
  const html = contactDirectory('<div>' + directoryLabels + '</div><div>' + directoryLinks + '</div>')
    + '<section><h2>Alpha LLC sales desk</h2><div>' + alphaDirectoryLinks + '</div></section>';
  const company = extractDirectory(html);
  assertDirectoryObservations(company, ['office@alpha-mail.example', '+6561234567'], 'alpha', 'Alpha LLC sales desk');
  assert.deepEqual(company.contacts.map(({ value }) => value).sort(), ['+6561234567', 'office@alpha-mail.example']);
});

for (const [mode, card] of [
  ['links', directoryLabels + directoryLinks],
  ['a visible email', '<h3>' + distributorHeading + '</h3><p>' + distributorNote + ' sales@beta.example</p>']
]) {
  test('A keeps a card with ' + mode + ' from passing its labels to a sibling div', () => {
    const html = contactDirectory('<div>' + card + '</div>'
      + '<div><h3>Alpha LLC sales desk</h3>' + alphaDirectoryLinks + '</div>');
    const company = extractDirectory(html);
    assertDirectoryObservations(company, ['office@alpha-mail.example', '+6561234567'], 'alpha', 'Alpha LLC sales desk');
    assert.deepEqual(company.contacts.map(({ value }) => value).sort(), ['+6561234567', 'office@alpha-mail.example']);
  });
}

test('B leaves Alpha location unknown when the only structured address belongs to Beta', () => {
  const company = extract({ graph: [alpha, { ...beta, address: betaAddress }] });
  assert.equal(company.companyName, 'Alpha LLC');
  assert.match(company.address, /12 Beta Road/, 'legacy extraction remains separate');
  for (const field of ['country', 'city', 'address']) {
    assert.deepEqual(company.facts.find((fact) => fact.field === field), {
      field, value: null, status: 'unknown', evidenceIds: [], verifiedAt: null
    });
  }
});

test('B supports the same address when the Alpha organization owns it', () => {
  const company = extract({ graph: [{ ...alpha, address: betaAddress }, beta] });
  for (const [field, value] of [['country', 'Singapore'], ['city', 'Singapore'], ['address', '12 Beta Road, Singapore']]) {
    const fact = company.facts.find((fact) => fact.field === field);
    assert.equal(fact?.status, 'supported', field);
    assert.equal(fact.value, value);
    const evidence = company.evidenceRecords.find(({ id }) => id === fact.evidenceIds[0]);
    assert.match(evidence.excerpt, /Alpha LLC/);
    assert.ok(evidence.excerpt.includes(value));
  }
});

test('B cites an explicit Country.alternateName in the supported location evidence', () => {
  const address = { ...betaAddress, streetAddress: '12 Alpha Road', addressLocality: 'Hanoi',
    addressCountry: { '@type': 'Country', alternateName: 'VN' } };
  const company = extract({ graph: [{ ...alpha, address }, beta] });
  const fact = company.facts.find(({ field }) => field === 'country');
  assert.equal(fact.status, 'supported');
  assert.equal(fact.value, 'VN');
  const evidence = company.evidenceRecords.find(({ id }) => id === fact.evidenceIds[0]);
  assert.match(evidence.excerpt, /\bVN\b/);
});

test('B cites country and city even when the street is longer than an evidence excerpt', () => {
  const address = { ...betaAddress, streetAddress: 'Long street segment '.repeat(25), addressLocality: 'Saigon',
    addressCountry: { '@type': 'Country', alternateName: 'VN' } };
  const company = extract({ graph: [{ ...alpha, address }] });
  for (const [field, value] of [['country', 'VN'], ['city', 'Saigon']]) {
    const fact = company.facts.find((item) => item.field === field);
    assert.equal(fact.status, 'supported');
    assert.equal(fact.value, value);
    assert.match(company.evidenceRecords.find(({ id }) => id === fact.evidenceIds[0]).excerpt,
      new RegExp('Alpha LLC.*\\b' + value + '\\b'));
  }
});

test('B declines an address record explicitly tied to a different site despite the same name', () => {
  const company = extract({ graph: [{ ...alpha, url: 'https://unrelated.example/', address: betaAddress }] });
  assert.equal(company.facts.find(({ field }) => field === 'country')?.status, 'unknown');
});

test('B retains the explicit city of an owner-labeled visible address', () => {
  const company = extract({ body: '<address>Alpha LLC, 12 Alpha Road, Singapore</address>' });
  const city = company.facts.find(({ field }) => field === 'city');
  assert.equal(city.status, 'supported');
  assert.equal(city.value, 'Singapore');
  assert.match(company.evidenceRecords.find(({ id }) => id === city.evidenceIds[0]).excerpt, /Alpha LLC.*Singapore/);
  assert.equal(company.facts.find(({ field }) => field === 'country').value, null);
});
