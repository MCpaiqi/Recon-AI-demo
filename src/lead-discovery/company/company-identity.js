import crypto from 'node:crypto';
import { safeEvidenceUrl } from '../../evidence/evidence-record.js';
import { jurisdictionCode } from './country-scope.js';

export function createCompanyId(company) {
  return hashCompanyKey(companyIdentityKey(company));
}

export function scopedTradeTaxIdentifier(taxId, jurisdiction) {
  const code = jurisdictionCode(jurisdiction);
  return taxId && code ? 'tax:' + code.toLowerCase() + ':' + encodeURIComponent(taxId).toLowerCase() : null;
}

export function hashCompanyKey(key) {
  return 'company_' + crypto.createHash('sha256').update(key).digest('hex').slice(0, 24);
}

export function companyIdentityKey(company) {
  const profile = companyIdentityProfile(company);
  const name = profile.names.map(normalizeName).sort()[0] || normalizeName(company?.companyName);
  const identifiers = comparableIdentifiers(profile);
  const identifier = identifiers.find((id) => id.startsWith('tax:'))
    || identifiers.find((id) => id.startsWith('registration:')) || identifiers[0];
  if (identifier) return JSON.stringify(['identifier', identifier]);
  const organizationProfile = declaredOrganizationProfiles(profile)[0];
  if (organizationProfile) return JSON.stringify(['profile', organizationProfile, name]);
  if (name && profile.officialDomains.length) return JSON.stringify(['official_site', profile.officialDomains[0], name]);
  if (profile.profileUrls.length) return JSON.stringify(['profile', profile.profileUrls[0], name]);
  return JSON.stringify(['unresolved', name, companyDisambiguator(company)]);
}

export function companyDisambiguator(company) {
  const records = company?.evidenceRecords || [];
  const webDocuments = records.filter(({ sourceType }) => ['search_snippet', 'company_website', 'company_profile'].includes(sourceType))
    .map(({ sourceUrl }) => safeEvidenceUrl(sourceUrl));
  const profile = companyIdentityProfile(company);
  return [comparableIdentifiers(profile), profile.profileUrls, sorted(webDocuments), normalizeName(company?.address),
    sorted((company?.phone || []).map((value) => String(value).replace(/\D/g, ''))),
    sorted((company?.email || []).map((value) => String(value).toLowerCase()))];
}

export function matchCompanyIdentity(left, right, { enrichmentObservation } = {}) {
  const a = companyIdentityProfile(left);
  const b = companyIdentityProfile(right);
  const evidenceIds = sorted([...a.evidenceIds, ...b.evidenceIds]);
  const verdict = (decision, reason) => ({ decision, evidenceIds, reasonCodes: [reason] });
  const aIdentifiers = comparableIdentifiers(a);
  const bIdentifiers = comparableIdentifiers(b);
  const aScopes = identifierScopes(aIdentifiers);
  const bScopes = identifierScopes(bIdentifiers);
  for (const [scope, identifiers] of aScopes) {
    if (bScopes.has(scope) && !intersects(identifiers, bScopes.get(scope))) {
      return verdict('different', 'IDENTITY_CONFLICTING_IDENTIFIER');
    }
  }
  if (intersects(aIdentifiers, bIdentifiers)) return verdict('same', 'IDENTITY_SHARED_IDENTIFIER');
  const sameName = intersects(a.names.map(normalizeName), b.names.map(normalizeName));
  const sameSite = intersects(a.officialDomains, b.officialDomains);
  const aProfiles = declaredOrganizationProfiles(a);
  const bProfiles = declaredOrganizationProfiles(b);
  const sharedProfile = intersects(aProfiles, bProfiles);
  const distinctProfiles = aProfiles.length > 0 && bProfiles.length > 0 && !sharedProfile;
  if (distinctProfiles && intersects(aProfiles.map(officialDomain), bProfiles.map(officialDomain))) {
    return verdict('different', 'IDENTITY_DISTINCT_ORG_PROFILES');
  }
  const aTax = unscopedTaxIdentifiers(a);
  const bTax = unscopedTaxIdentifiers(b);
  if (sameName && sameSite && aTax.length && bTax.length && !intersects(aTax, bTax)) {
    return verdict('different', 'IDENTITY_CONFLICTING_IDENTIFIER');
  }
  if (sameName && (sharedProfile || (!distinctProfiles && intersects(a.profileUrls, b.profileUrls)))) {
    return verdict('same', 'IDENTITY_SHARED_PROFILE');
  }
  if (sameName && sameSite) {
    if (!distinctProfiles) return verdict('same', 'IDENTITY_OFFICIAL_SITE_AND_NAME');
    // An official page may name the same organization in another source's namespace.
    if (intersects(a.officialSameAsUrls || [], bProfiles) || intersects(b.officialSameAsUrls || [], aProfiles)) {
      return verdict('same', 'IDENTITY_OFFICIAL_PROFILE_LINK');
    }
  }
  if (!distinctProfiles && enrichmentObservation && intersects(aTax, bTax)
    && namesCorroborateUnscopedTax(a, b, companyIdentityProfile(enrichmentObservation), aTax, bTax)) {
    return verdict('same', 'IDENTITY_CORROBORATED_UNSCOPED_TAX');
  }
  if (!sameName && a.names.length && b.names.length) return verdict('different', 'IDENTITY_DIFFERENT_SUBJECT');
  return verdict('unknown', 'IDENTITY_UNCORROBORATED');
}

function namesCorroborateUnscopedTax(a, b, page, aTax, bTax) {
  // Route enrichment only when the fetched site independently names both candidates.
  if (!page.officialDomains.length || !unscopedTaxIdentifiers(page).some((tax) => aTax.includes(tax) && bTax.includes(tax))) return false;
  const names = page.names.map(normalizeName);
  return [a, b].every((profile) => intersects(profile.names.map(normalizeName), names)
    && (!profile.officialDomains.length || intersects(profile.officialDomains, page.officialDomains)));
}

function unscopedTaxIdentifiers(profile) {
  return profile.identifiers.filter((identifier) => /^tax:[^:]+$/.test(identifier));
}

function declaredOrganizationProfiles(profile) {
  if (profile.organizationProfileUrls.length) {
    return sorted(profile.organizationProfileUrls.flatMap((value) => {
      if (new URL(value).hash) return [value];
      // Older index rows stored the same-page document key here and the original node URI in profileUrls.
      const nodes = profile.profileUrls.filter((url) => url.startsWith(value + '#'));
      return nodes.length ? nodes : [value];
    }));
  }
  return profile.profileUrls.filter((value) => {
    const url = new URL(value);
    return url.hash && (url.pathname !== '/' || url.search);
  });
}

export function hasContradictoryCompanyIdentifiers(profile) {
  return [...identifierScopes(comparableIdentifiers(profile))]
    .some(([scope, ids]) => /^(?:tax|registration)(?::|$)/.test(scope) && ids.length > 1);
}

export function companyIdentityProfile(company) {
  const records = new Map((company?.evidenceRecords || []).map((record) => [record.id, record]));
  const explicit = company?.identityProfile || {};
  const supplied = boundProfileReferences(explicit, records);
  const proved = (company?.facts || []).filter(({ field, status, evidenceIds }) =>
    (field === 'companyName' || field === 'website') && status === 'supported' && evidenceIds.some((id) => boundIdentitySource(records.get(id))));
  const nameFacts = proved.filter(({ field }) => field === 'companyName');
  const domainsFromFacts = nameFacts.length ? proved.filter(({ field }) => field === 'website')
    .map(({ value }) => officialDomain(safeEvidenceUrl(value))) : [];
  const officialSameAsUrls = supplied.length ? sorted((explicit.officialSameAsUrls || []).map(safeEvidenceUrl)) : [];
  return {
    names: sorted([...nameFacts.map(({ value }) => value), ...(supplied.length ? explicit.names || [] : [])]),
    identifiers: supplied.length ? sorted((explicit.identifiers || []).map((identifier) => identifier.trim().toLowerCase())) : [],
    profileUrls: supplied.length ? sorted((explicit.profileUrls || []).map(safeEvidenceUrl)) : [],
    organizationProfileUrls: supplied.length ? sorted((explicit.organizationProfileUrls || []).map(safeEvidenceUrl)) : [],
    ...(officialSameAsUrls.length ? { officialSameAsUrls } : {}),
    officialDomains: sorted([...domainsFromFacts, ...(supplied.length ? (explicit.officialDomains || []).map(officialDomain) : [])]),
    evidenceIds: sorted([...supplied, ...proved.flatMap(({ evidenceIds }) => evidenceIds.filter((id) => boundIdentitySource(records.get(id))))])
  };
}

export function mergeCompanyIdentityProfiles(...companies) {
  const profiles = companies.map(companyIdentityProfile);
  const merged = Object.fromEntries(['names', 'identifiers', 'profileUrls', 'organizationProfileUrls', 'officialDomains', 'evidenceIds']
    .map((field) => [field, sorted(profiles.flatMap((profile) => profile[field]))]));
  const officialSameAsUrls = sorted(profiles.flatMap((profile) => profile.officialSameAsUrls || []));
  if (officialSameAsUrls.length) merged.officialSameAsUrls = officialSameAsUrls;
  return merged;
}

export function retainIdentityProfile({ facts, evidenceRecords }, profile = {}) {
  const referenced = new Set(profile.evidenceIds || []);
  const records = evidenceRecords.filter((record) => referenced.has(record.id) && boundIdentitySource(record));
  const byId = new Map(records.map((record) => [record.id, record]));
  if (boundProfileReferences(profile, byId).length) return profile;
  // When any original reference was removed, prove each retained value separately.
  const supported = facts.filter(({ status }) => status === 'supported');
  const fromFact = (fields, value, record) => supported.some((fact) => fields.includes(fact.field)
    && fact.value === value && fact.evidenceIds.includes(record.id));
  const declared = (record, labels, value) => record.sourceType !== 'trade_data'
    && labels.some((label) => record.excerpt.endsWith(' · ' + label + value));
  const hasWebJurisdiction = (code, record) => {
    const sourceIds = new Set(evidenceRecords.filter((item) => item.sourceType === record.sourceType && item.sourceUrl === record.sourceUrl
      && item.retrievedAt === record.retrievedAt && item.origin === record.origin).map(({ id }) => id));
    const codes = sorted(supported.filter((fact) => fact.field === 'country' && fact.evidenceIds.some((id) => sourceIds.has(id)))
      .map(({ value }) => jurisdictionCode(value)?.toLowerCase()));
    return codes.length === 1 && codes[0] === code;
  };
  const provesIdentifier = (identifier, record) => {
    const [, type, namespace, value] = /^([^:]+):(?:(.*):)?([^:]+)$/.exec(identifier) || [];
    if (!type) return false;
    if (record.sourceType === 'trade_data') {
      if (type === 'tax') return fromFact(['importerScopedTaxId'], identifier, record);
      return type === 'organization' && supported.some((fact) => fact.field === 'importerOrganizationId' && fact.evidenceIds.includes(record.id)
        && encodeURIComponent(fact.value).toLowerCase() === value
        && encodeURIComponent(record.provider).toLowerCase() === namespace);
    }
    const label = { organization: 'Organization.identifier: ', tax: 'Organization.taxID: ',
      registration: 'Organization.registrationNumber: ' }[type];
    const claim = label && record.excerpt.slice(record.excerpt.lastIndexOf(' · ') + 3).toLowerCase() === label.toLowerCase() + value;
    if (!claim) return false;
    const host = new URL(record.sourceUrl).hostname;
    if (type === 'organization') return namespace === host;
    if (type === 'registration' && namespace === host) return true;
    return namespace ? hasWebJurisdiction(namespace, record) : type === 'tax';
  };
  const evidenceIds = new Set();
  const retain = (field, proves) => (profile[field] || []).filter((value) => {
    const refs = records.filter((record) => proves(value, record));
    for (const { id } of refs) evidenceIds.add(id);
    return refs.length > 0;
  });
  const names = retain('names', (value, record) => fromFact(['companyName', 'companyAlias'], value, record)
    || declared(record, ['Organization name: '], value));
  const identifiers = retain('identifiers', (value, record) => provesIdentifier(value.toLowerCase(), record));
  const profileUrls = retain('profileUrls', (value, record) => fromFact(['importerProfileUrl'], value, record)
    || declared(record, ['Company profile: ', 'Organization.@id: '], value));
  const organizationProfileUrls = retain('organizationProfileUrls', (value, record) => declared(record, [
    'Page.mainEntity identifies Organization.@id ', 'Organization.mainEntityOfPage identifies Organization.@id ',
    'Organization.@id identifies Organization.@id '
  ], value));
  const officialDomains = retain('officialDomains', (value, record) => {
    if (record.sourceType === 'trade_data') return supported.some((fact) => fact.field === 'website'
      && fact.evidenceIds.includes(record.id) && officialDomain(fact.value) === value);
    const url = / · (?:Website|Organization\.url): (https?:\/\/\S+)$/.exec(record.excerpt)?.[1];
    return Boolean(url && officialDomain(url) === value);
  });
  const officialSameAsUrls = retain('officialSameAsUrls', (value, record) => declared(record, ['Organization.sameAs: '], value));
  for (const fact of supported.filter(({ field }) => ['companyName', 'website'].includes(field))) {
    for (const id of fact.evidenceIds) if (byId.has(id)) evidenceIds.add(id);
  }
  return { names, identifiers, profileUrls, organizationProfileUrls, officialDomains, officialSameAsUrls, evidenceIds: [...evidenceIds] };
}

function comparableIdentifiers(profile) {
  return sorted(profile.identifiers.flatMap((identifier) => {
    if (!identifier.startsWith('tax:')) return [identifier];
    const scoped = /^tax:([a-z]{2}):([^:]+)$/.exec(identifier);
    const jurisdiction = scoped && jurisdictionCode(scoped[1]);
    return jurisdiction ? ['tax:' + jurisdiction.toLowerCase() + ':' + scoped[2]] : [];
  }));
}

function boundIdentitySource(record) {
  if (!record) return false;
  return (['company_website', 'company_profile'].includes(record.sourceType) && Boolean(record.sourceUrl))
    || (record.sourceType === 'trade_data' && Boolean(record.provider && (record.sourceUrl || record.sourceRecordId)));
}

function boundProfileReferences(profile, records) {
  const ids = profile.evidenceIds || [];
  return ids.every((id) => boundIdentitySource(records.get(id))) ? ids : [];
}

function identifierScopes(identifiers) {
  const scopes = new Map();
  for (const identifier of identifiers) {
    const end = identifier.lastIndexOf(':');
    if (end < 1) continue;
    const scope = identifier.slice(0, end);
    if (!scopes.has(scope)) scopes.set(scope, []);
    scopes.get(scope).push(identifier);
  }
  return scopes;
}

function officialDomain(value) {
  if (!value) return '';
  const url = safeEvidenceUrl(/^https?:\/\//i.test(value) ? value : 'https://' + value);
  return url ? new URL(url).hostname.replace(/^www\./i, '') : '';
}

function normalizeName(value) {
  return String(value || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function intersects(left, right) {
  return left.some((value) => value && right.includes(value));
}

function sorted(values) {
  return [...new Set(values.filter((value) => typeof value === 'string' && value.trim()))].sort();
}

