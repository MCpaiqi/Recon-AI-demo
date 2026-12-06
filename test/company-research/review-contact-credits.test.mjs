import test from 'node:test';
import assert from 'node:assert/strict';
import { collectCompanyResearch } from '../../src/company-research/acquisition.js';
import { buildDossierDraft, validateDossier } from '../../src/company-research/dossier-model.js';
import { restoreResearchSource } from '../../src/company-research/source-company.js';
import { extract, html, origin, runFor, url } from './fixture.mjs';

const observedAt = '2026-12-02T12:00:00Z';
const alphaContacts = '<a href="mailto:sales@alphasupplies.example">Sales</a><a href="tel:+84281234567">Telephone</a>';
const vendor = '<a href="mailto:studio@webstudio.example">Web Studio</a>';
async function research(credit, { name = 'Alpha Supplies Ltd', sourceUrl = url, ownContacts = alphaContacts } = {}) {
  const company = { ...extract(html({ name }), sourceUrl), id: 'company_under_review' };
  const source = restoreResearchSource(runFor(company), company.id, { evidenceOrigin: origin });
  const content = html({ name, contacts: '<div>' + ownContacts + credit + '</div>' });
  const acquisition = await collectCompanyResearch({ source, refresh: true }, {
    searchProviders: [{ name: 'injected-no-network', async search() { return []; } }],
    pageFetcher: { async fetch(link) { return { url: link, status: 200, html: content, retrievedAt: observedAt }; } },
  });
  const dossier = buildDossierDraft({ source, acquisition });
  validateDossier(dossier);
  assert.ok(dossier.contacts.every(({ value, evidenceIds }) => evidenceIds.some((id) =>
    dossier.evidenceRecords.some((record) => record.id === id && record.retrievedAt === observedAt
      && record.excerpt.includes(value)))));
  return { values: [...new Set(dossier.contacts.map(({ value }) => value))].sort(),
    contacts: dossier.contacts, resultStatus: dossier.resultStatus };
}

const expectedAlpha = ['+84281234567', 'sales@alphasupplies.example'];

test('control: separate nested credit excludes vendor and preserves business contacts', async () => {
  const result = await research('<div>Website developed by ' + vendor + '</div>');
  assert.deepEqual(result.values, expectedAlpha);
  assert.equal(result.resultStatus, 'complete');
  assert.ok(result.contacts.every(({ status, observedAt: timestamp }) => status === 'observed' && timestamp === observedAt));
});

test('control: a Beta subject keeps its own email, phone and LinkedIn through real extraction', async () => {
  const betaContacts = '<a href="mailto:sales@beta.example">Sales</a><a href="tel:+84289991234">Telephone</a>'
    + '<a href="https://www.linkedin.com/company/beta-llc/">LinkedIn</a>';
  const result = await research('', { name: 'Beta LLC', sourceUrl: 'https://beta.example/', ownContacts: betaContacts });
  assert.deepEqual(result.values, ['+84289991234', 'https://www.linkedin.com/company/beta-llc/', 'sales@beta.example']);
  assert.equal(result.resultStatus, 'complete');
  assert.ok(result.contacts.every(({ status, observedAt: timestamp }) => status === 'observed' && timestamp === observedAt));
});

test('business contacts beside an inline website credit must remain observed', async () => {
  const result = await research('<span>Website developed by ' + vendor + '</span>');
  assert.deepEqual(result.values, expectedAlpha);
  assert.equal(result.resultStatus, 'complete');
});

test('an explicit designed-and-developed-by credit must exclude the technical vendor', async () => {
  const result = await research('<div>Website designed and developed by ' + vendor + '</div>');
  assert.deepEqual(result.values, expectedAlpha);
  assert.equal(result.resultStatus, 'complete');
});

test('a credit label in its own inline wrapper still excludes the adjacent vendor link', async () => {
  for (const credit of [
    'Website developed by ' + vendor,
    '<span>Website developed by </span>' + vendor,
    '<small>Website developed by </small> <span>' + vendor + '</span>',
    '<span>Website </span><small>developed by </small>' + vendor
  ]) {
    const result = await research('<div>' + credit + '</div>');
    assert.deepEqual(result.values, expectedAlpha, credit);
    assert.equal(result.resultStatus, 'complete');
    assert.ok(result.contacts.every(({ status, observedAt: time }) => status === 'observed' && time === observedAt));
  }
  const contactsAfterCredit = await research('', {
    ownContacts: '<div>Website developed by <span>' + vendor + alphaContacts + '</span></div>'
  });
  assert.deepEqual(contactsAfterCredit.values, expectedAlpha);
  assert.equal(contactsAfterCredit.resultStatus, 'complete');
  const separateBlock = await research('', {
    ownContacts: '<div><span>Website developed by </span></div><div>' + alphaContacts + '</div>'
  });
  assert.deepEqual(separateBlock.values, expectedAlpha);
  assert.equal(separateBlock.resultStatus, 'complete');
});

const vendorPhone = '<a href="tel:+442079460123">Studio telephone</a>';
for (const [layout, credit] of [
  ['direct links', '<span>Website developed by ' + vendor + vendorPhone + '</span>'],
  ['a nested link group', '<span>Website developed by <small>' + vendor + vendorPhone + '</small></span>'],
  ['a wrapped label', '<small><span>Website developed by </span>' + vendor + vendorPhone + '</small>'],
  ['individually wrapped links', '<small>Website developed by <span>' + vendor + '</span><span>' + vendorPhone + '</span></small>']
]) {
  test('an explicit website credit region excludes both vendor contacts with ' + layout, async () => {
    for (const ownContacts of [alphaContacts + credit, credit + alphaContacts]) {
      const result = await research('', { ownContacts });
      assert.deepEqual(result.values, expectedAlpha);
      assert.equal(result.resultStatus, 'complete');
      assert.ok(result.contacts.every(({ status, observedAt: time }) => status === 'observed' && time === observedAt));
    }
  });
}

const wrappedBetaContacts = '<a href="mailto:sales@beta.example">Sales</a><a href="tel:+84289991234">Telephone</a>'
  + '<a href="https://www.linkedin.com/company/beta-llc/">LinkedIn</a>';
const betaBlocks = [wrappedBetaContacts, '<span>' + wrappedBetaContacts + '</span>',
  '<span><small>' + wrappedBetaContacts + '</small></span>']
  .map((contacts) => '<div>Contacts for Beta LLC: ' + contacts + '</div>');

test('an inline link wrapper inherits the enclosing Beta label on the Alpha site', async () => {
  for (const block of betaBlocks) {
    const result = await research('', { ownContacts: block });
    assert.deepEqual(result.values, [], block);
    assert.equal(result.resultStatus, 'partial');
  }
});

test('the same inline-wrapped contacts remain observed when Beta is the actual subject', async () => {
  for (const block of betaBlocks) {
    const result = await research('', { name: 'Beta LLC', sourceUrl: 'https://beta.example/', ownContacts: block });
    assert.deepEqual(result.values, ['+84289991234', 'https://www.linkedin.com/company/beta-llc/', 'sales@beta.example']);
    assert.equal(result.resultStatus, 'complete');
    assert.ok(result.contacts.every(({ status, observedAt: time }) => status === 'observed' && time === observedAt));
  }
});
