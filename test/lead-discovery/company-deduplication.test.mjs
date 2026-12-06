import assert from 'node:assert/strict';
import test from 'node:test';
import { deduplicateCompanies } from '../../src/lead-discovery/company/company-deduplicator.js';
import { createCompanyId } from '../../src/lead-discovery/company/company-identity.js';
import { createEvidence, createFact } from '../../src/evidence/evidence-record.js';

const companies = deduplicateCompanies([
  {
    ...profile('ABC COMPANY LTD', 'https://www.abc.vn/about', { identity: 'registration:vn:abc' }),
    companyName: 'ABC COMPANY LTD',
    country: 'Vietnam',
    website: 'https://www.abc.vn/about',
    domain: 'abc.vn',
    email: ['sales@abc.vn'],
    phone: [],
    sourceUrls: ['https://directory.example/abc'],
    evidence: {
      companyNameConfidence: 0.95,
      companyNameSource: 'open_graph',
      websiteIdentityConfidence: 0.9
    }
  },
  {
    ...profile('ABC Company Limited', 'https://abc.vn/contact', { identity: 'registration:vn:abc' }),
    companyName: 'ABC Company Limited',
    country: 'VN',
    website: 'https://abc.vn/',
    domain: 'www.abc.vn',
    email: ['info@abc.vn'],
    phone: ['+84 28 1234 5678'],
    sourceUrls: ['https://abc.vn/contact']
  },
  {
    ...profile('ABC CO., LTD.', 'https://trade.example/abc-company', { identity: 'registration:vn:abc' }),
    companyName: 'ABC CO., LTD.',
    country: 'Vietnam',
    website: null,
    domain: null,
    email: [],
    phone: [],
    sourceUrls: ['https://trade.example/abc-company']
  }
], {
  countryAliases: ['VN', 'Vietnam'],
  companySuffixes: ['Công ty TNHH', 'Công ty Cổ phần', 'JSC', 'Co., Ltd']
});

assert.equal(companies.length, 1);
assert.equal(companies[0].domain, 'abc.vn');
assert.deepEqual(companies[0].email.sort(), ['info@abc.vn', 'sales@abc.vn']);
assert.deepEqual(companies[0].phone, ['+84 28 1234 5678']);
assert.equal(companies[0].sourceUrls.length, 3);
assert.deepEqual(companies[0].aliases.sort(), ['ABC CO., LTD.', 'ABC COMPANY LTD', 'ABC Company Limited'].sort());
assert.equal(companies[0].evidence.companyNameConfidence, 0.95, 'deduplication must preserve the strongest company-name confidence');
assert.equal(companies[0].evidence.companyNameSource, 'open_graph');
assert.equal(companies[0].evidence.websiteIdentityConfidence, 0.9);

const publicMailboxCompanies = deduplicateCompanies([
  { companyName: 'Alpha Imports', country: 'Vietnam', email: ['alpha@gmail.com'] },
  { companyName: 'Beta Distribution', country: 'Vietnam', email: ['beta@gmail.com'] }
], { countryAliases: ['VN', 'Vietnam'] });
assert.equal(publicMailboxCompanies.length, 2, 'shared public email domains must not merge unrelated companies');

for (const [label, left, right] of [
  ['group domain', { domain: 'group.example' }, { domain: 'group.example' }],
  ['switchboard', { phone: ['+84 28 1234 5678'] }, { phone: ['+84 28 1234 5678'] }],
  ['address', { address: '25 Office Center' }, { address: '25 Office Center' }],
  ['group mailbox', { email: ['alpha@group.example'] }, { email: ['beta@group.example'] }],
  ['same name and country', { companyName: 'Common Imports Ltd' }, { companyName: 'Common Imports Ltd' }]
]) {
  test('identity does not merge on ' + label + ' alone', () => {
    const alpha = { companyName: 'Alpha Imports Ltd', country: 'Vietnam', ...left };
    const beta = { companyName: 'Beta Distribution Ltd', country: 'Vietnam', ...right };
    assert.equal(deduplicateCompanies([alpha, beta]).length, 2);
  });
}

test('weak phone and address links do not form a transitive company', () => {
  const switchboard = ['+84 28 1234 5678'];
  const address = '25 Office Center';
  const alpha = { companyName: 'Alpha Imports', phone: switchboard };
  const beta = { companyName: 'Beta Distribution', phone: switchboard, address };
  const gamma = { companyName: 'Gamma Manufacturing', address };
  assert.equal(deduplicateCompanies([alpha, beta, gamma]).length, 3);
  assert.equal(deduplicateCompanies([gamma, beta, alpha]).length, 3);
});

function profile(name, url, { names = [name], identity, officialDomains = [] } = {}) {
  const evidence = createEvidence({ sourceType: 'company_website', sourceUrl: url,
    title: name, excerpt: [name, ...names, identity].filter(Boolean).join(' · '), origin: 'fixture' });
  return { companyName: name, domain: new URL(url).hostname, country: 'Vietnam', sourceUrls: [url],
    evidenceRecords: [evidence], facts: [createFact('companyName', name, evidence)],
    identityProfile: { names, identifiers: identity ? [identity] : [], profileUrls: [url], officialDomains, evidenceIds: [evidence.id] } };
}

test('different entity profiles keep unique stable IDs on one directory, even with the same name', () => {
  const first = profile('Common Imports Ltd', 'https://directory.example/company-a', { identity: 'tax:vn:111' });
  const second = profile('Common Imports Ltd', 'https://directory.example/company-b', { identity: 'tax:vn:222' });
  assert.notEqual(createCompanyId(first), createCompanyId(second));
  assert.equal(deduplicateCompanies([first, second]).length, 2);
  assert.deepEqual(deduplicateCompanies([second, first]).map(createCompanyId).sort(), [createCompanyId(first), createCompanyId(second)].sort());
});

test('explicit aliases and a corroborated organization identifier merge deterministically', () => {
  const identity = { names: ['Acme Kitchen Ltd', 'Acme Sinks'], identity: 'tax:vn:333', officialDomains: ['acme.example'] };
  const first = profile('Acme Kitchen Ltd', 'https://acme.example/products', identity);
  const second = profile('Acme Sinks', 'https://acme.example/contact', identity);
  const [left] = deduplicateCompanies([first, second]);
  const [right] = deduplicateCompanies([second, first]);
  assert.deepEqual(left.sourceUrls.slice().sort(), ['https://acme.example/contact', 'https://acme.example/products']);
  assert.equal(createCompanyId(left), createCompanyId(right));
  assert.equal(left.evidenceRecords.length, 2);
});

test('a shared source-local organization code never makes two confirmed tax identities share an ID', () => {
  const first = profile('Common Imports Ltd', 'https://registry.example/company-a', { identity: 'tax:vn:123' });
  const second = profile('Common Imports Ltd', 'https://registry.example/company-b', { identity: 'tax:vn:456' });
  for (const company of [first, second]) company.identityProfile.identifiers.push('organization:provider:shared');
  assert.notEqual(createCompanyId(first), createCompanyId(second));
  assert.deepEqual(deduplicateCompanies([first, second]).map(createCompanyId).sort(),
    [createCompanyId(first), createCompanyId(second)].sort());
});

console.log('lead discovery company deduplication: pass');
