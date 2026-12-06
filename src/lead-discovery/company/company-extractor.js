import { contactEvidenceBlocks, describesWebsiteCredit, extractContacts } from './contact-extractor.js';
import { assessCompanyWebsite, canBeCompanyWebsite } from './website-identity.js';
import { identifyCompanyName } from './company-name.js';
import { countryKey, countryRelationshipsInText, jurisdictionCode } from './country-scope.js';
import { documentKey } from '../acquisition/search-runner.js';
import { createEvidence, createFact, createContact, safeEvidenceUrl } from '../../evidence/evidence-record.js';

export function extractCompany({ searchResult, page, country, productVocabulary, hsCodes,
  evidenceOrigin, evidenceHits = searchResult.hits || [], preserveContactObservations = false }) {
  const fetchedPage = page?.status >= 200 && page.status < 300 ? page : null;
  const html = fetchedPage?.html || '';
  const text = cleanText(stripTags(html));
  const searchSources = searchResult.sources || [];
  const pageUrl = normalizeWebsite(page?.url || searchResult.url);
  const structured = extractStructuredObjects(html);
  const subject = identifyPageSubject(html, pageUrl, structured);
  const searchDocument = documentKey(searchResult.url);
  const sameDocument = !fetchedPage?.url || (searchDocument && searchDocument === documentKey(fetchedPage.url));
  const companyIdentity = subject.identity.confidence >= 0.5 || !sameDocument
    ? subject.identity : identifyCompanyName({ searchTitle: searchResult.title, website: pageUrl });
  const companyName = companyIdentity.name;
  const websiteAssessment = assessCompanyWebsite(pageUrl, companyName, searchSources);
  const declaredWebsite = structuredUrl(subject.organization?.url, pageUrl);
  const profileHost = evidenceHost(declaredWebsite);
  const portalProfile = subject.explicitProfile && profileHost && (profileHost !== evidenceHost(pageUrl?.href)
    || documentKey(declaredWebsite) === documentKey(pageUrl?.href) && pageUrl?.pathname !== '/');
  const isCompanyWebsite = Boolean(fetchedPage && !portalProfile && websiteAssessment.isLikelyOfficial && subject.identity.confidence >= 0.5);
  const isSubjectProfile = Boolean(fetchedPage && subject.organization && (subject.explicitProfile
    || (!isCompanyWebsite && subject.hasNamedHeading)));
  const pageOwnsSubject = isCompanyWebsite || isSubjectProfile;
  const subjectHits = sameDocument ? evidenceHits.filter((hit) => identifiesSubject(hit, companyName)) : [];
  const searchText = sameDocument && identifiesSubject(searchResult, companyName)
    ? [searchResult.title, searchResult.snippet] : [];
  const normalizedText = comparable([text, ...searchText, ...subjectHits.flatMap(({ title, snippet }) => [title, snippet])].join(' '));
  const contacts = pageOwnsSubject ? extractContacts(html) : { email: [], phone: [], whatsapp: [], linkedin: null, facebook: null };
  const website = isCompanyWebsite ? pageUrl : null;
  const productTerms = Object.values(productVocabulary).flat();
  const matchedProductTerms = productTerms.filter((term) => termMatches(normalizedText, term));
  const hsConfidenceByCode = new Map();
  for (const item of hsCodes) {
    for (const code of [item.globalHsCode?.code, item.countryHsCode?.code].filter(Boolean)) {
      hsConfidenceByCode.set(code, Math.max(hsConfidenceByCode.get(code) || 0, normalizeRatio(item.confidence)));
    }
  }
  const candidateHsCodes = [...hsConfidenceByCode.keys()];
  const matchedHsCodes = candidateHsCodes.filter((code) => normalizedText.includes(code));
  const hsCodeRelevance = Math.max(0, ...matchedHsCodes.map((code) => hsConfidenceByCode.get(code) || 0));
  const location = extractLocation(html, country, structured);
  const observedUrls = searchSources.map(({ sourceUrl }) => sourceUrl).filter(Boolean);
  const sourceUrls = unique([...(observedUrls.length ? observedUrls : [searchResult.url]), page?.url].filter(Boolean));
  const websiteSource = pageOwnsSubject ? [{
    sourceType: 'company_website',
    sourceUrl: page.url || searchResult.url,
    discoveredAt: page.retrievedAt ?? new Date().toISOString(),
    ...(page.provider ? { provider: page.provider } : {}),
    ...(page.sourceRecordId ? { sourceRecordId: page.sourceRecordId } : {})
  }] : [];
  const buyerRoles = {
    ...(country.buyerRoles || {}),
    ...(country.adjacentBuyerRoles || {})
  };
  const countryMatch = location.countryMatch || containsTerm(normalizedText, country.name)
    || (country.countryAliases || []).filter((alias) => comparable(alias).length > 2).some((alias) => containsTerm(normalizedText, alias))
    || (country.country && website?.hostname.endsWith(`.${country.country.toLowerCase()}`));

  const provenance = companyEvidence({
    page: fetchedPage, html, text, evidenceOrigin, evidenceHits, subjectHits, companyName, isCompanyWebsite,
    isSubjectProfile, subject, website, contacts, structured, matchedProductTerms, countryConfig: country, buyerRoles, preserveContactObservations
  });
  const { observedRole, ...companyProvenance } = provenance;
  const companyType = pageOwnsSubject ? observedRole : detectCompanyType(normalizedText, buyerRoles);
  const publicContacts = isSubjectProfile && !isCompanyWebsite ? observedProfileContacts(provenance.contacts) : contacts;
  const locationCountries = provenance.facts.filter(({ field, status }) => field === 'country' && status === 'supported');
  const countryNames = new Set(locationCountries.map(({ value }) => countryKey(value, country)));
  return {
    companyName,
    country: countryNames.size === 1 ? locationCountries[0].value : '',
    city: location.city,
    address: location.address,
    website: website?.href || null,
    domain: website?.hostname.replace(/^www\./, '') || '',
    ...publicContacts,
    productKeywords: unique(matchedProductTerms),
    hsCodes: unique(matchedHsCodes),
    companyType,
    sourceUrls,
    sources: [...searchSources, ...websiteSource],
    ...companyProvenance,
    evidence: {
      productRelevance: productTerms.length ? Math.min(1, matchedProductTerms.length / Math.min(3, productTerms.length)) : 0,
      hsCodeRelevance,
      importActivity: false,
      shipmentCount: 0,
      lastImportDate: null,
      companyType,
      countryMatch,
      indexCountryHint: countryMatch ? country.name : '',
      websiteQuality: page?.status === 200 && text.length >= 100 ? 0.8 : page?.status === 200 ? 0.6 : 0.2,
      websiteIdentityConfidence: websiteAssessment.confidence,
      companyNameConfidence: companyIdentity.confidence,
      companyNameSource: companyIdentity.source,
      contacts: publicContacts,
      discoveredAt: searchSources[0]?.discoveredAt,
      sources: [...searchSources, ...websiteSource]
    }
  };
}

function normalizeRatio(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.min(1, number > 1 ? number / 100 : number)) : 0;
}

function extractLocation(html, country, structured) {
  const addressTag = cleanText(stripTags(firstGroup(html, /<address\b[^>]*>([\s\S]*?)<\/address>/i)));
  const candidate = structured.find((value) => listedTypes(value).includes('PostalAddress') || value?.streetAddress || value?.addressLocality) || {};
  const address = formatAddress(candidate) || addressTag;
  const city = cleanText(candidate.addressLocality)
    || (country.cities || []).find((name) => containsTerm(comparable(address), name))
    || '';
  const structuredCountry = cleanText(typeof candidate.addressCountry === 'object'
    ? candidate.addressCountry?.name || candidate.addressCountry?.alternateName
    : candidate.addressCountry);
  const locationText = comparable(`${address} ${city} ${structuredCountry}`);
  const countryMatch = containsTerm(locationText, country.name)
    || (country.countryAliases || []).filter((alias) => comparable(alias).length > 2).some((alias) => containsTerm(locationText, alias))
    || comparable(structuredCountry) === comparable(country.country);
  return { address, city, structuredCountry, countryMatch };
}

function companyEvidence({ page, html, text, evidenceOrigin, evidenceHits, subjectHits, companyName,
  isCompanyWebsite, isSubjectProfile, subject, website, contacts, structured, matchedProductTerms, countryConfig, buyerRoles, preserveContactObservations }) {
  const evidenceRecords = evidenceHits.map(({ evidence }) => evidence).filter(Boolean);
  const sourceUrl = safeEvidenceUrl(page?.url);
  const pageTitle = cleanText(stripTags(firstGroup(html, /<title\b[^>]*>([\s\S]*?)<\/title>/i)));
  const retrievedAt = page?.retrievedAt ?? null;
  const pageEvidence = (excerpt) => {
    if (!evidenceOrigin || !sourceUrl || !excerpt) return null;
    const record = createEvidence({
      sourceType: 'company_website', sourceUrl, title: pageTitle, excerpt, retrievedAt, origin: evidenceOrigin,
      provider: page.provider, sourceRecordId: page.sourceRecordId, publishedAt: page.publishedAt, eventAt: page.eventAt
    });
    evidenceRecords.push(record);
    return record;
  };
  const pageOwnsSubject = isCompanyWebsite || isSubjectProfile;
  const pageSubject = pageOwnsSubject ? pageEvidence(literalExcerpt(text, companyName) || companyName) : null;
  if (page && !pageSubject) pageEvidence(pageTitle || text.slice(0, 320));
  const searchEvidence = subjectHits.map(({ evidence }) => evidence).filter(Boolean);
  const blocks = pageOwnsSubject ? contactEvidenceBlocks(html, { includeContactCredits: preserveContactObservations }) : [];
  const owners = pageOwnsSubject ? ownedOrganizations(structured, companyName, sourceUrl,
    isSubjectProfile ? subject.organization : null) : [];
  const addresses = new Map(structured.filter((node) => typeof node?.['@id'] === 'string'
    && (schemaTypes(node).includes('PostalAddress') || node.streetAddress || node.addressLocality || node.addressCountry))
    .map((node) => [node['@id'], node]));
  const locations = pageOwnsSubject ? ownedLocations(owners, addresses, blocks, companyName, countryConfig.cities || []) : [];
  const ownedText = blocks.filter((block) => block.text && !ownerContext(block, companyName).foreign).map(({ text }) => cleanText(text));
  const companyTexts = [...ownedText, ...owners.map(({ description }) => cleanText(description)).filter(Boolean),
    ...owners.flatMap(ownedOffices).map(({ description }) => cleanText(description)).filter(Boolean)];
  const statements = companyTexts.flatMap((source) => companyStatements(source, countryConfig)).filter(operatingStatement);
  const operations = statements.map((statement) => ({ statement, role: detectCompanyType(comparable(statement), buyerRoles) }))
    .filter(({ role }) => role !== 'unknown');
  const observedRole = detectCompanyType(comparable(operations.map(({ statement }) => statement).join(' ')), buyerRoles);
  const facts = [
    createFact('companyName', companyName || null, pageSubject || searchEvidence[0]),
    createFact('website', website ? safeEvidenceUrl(website.href) : null, pageSubject),
    ...(locations.length ? locations : [{}]).flatMap(({ country, city, address, context }) =>
      [['country', country], ['city', city], ['address', address]].map(([field, value]) => {
        const excerpt = context?.includes(value) ? context : [context, value].join(' · ');
        return createFact(field, value || null, value ? pageEvidence(excerpt) : null);
      }))
  ];
  for (const { statement, role } of operations) facts.push(createFact('businessRole', role, pageEvidence(companyName + ' · ' + statement)));
  for (const claim of ownedCountryClaims(owners, addresses, ownedText, countryConfig, matchedProductTerms)) {
    const fact = createFact(claim.field, claim.value, pageEvidence(companyName + ' · ' + claim.excerpt));
    facts.push(claim.conflicting && fact.evidenceIds.length ? { ...fact, status: 'conflicting' } : fact);
  }
  for (const term of matchedProductTerms) {
    const pageExcerpt = statements.map((source) => literalExcerpt(source, term)).find(Boolean);
    const snippetEvidence = searchEvidence.find(({ excerpt }) => companyStatements(excerpt, countryConfig)
      .some((statement) => operatingStatement(statement) && literalExcerpt(statement, term)));
    if (pageExcerpt || snippetEvidence) facts.push(createFact('productMention', term, pageEvidence(pageExcerpt) || snippetEvidence));
  }
  for (const source of statements) {
    for (const phrase of declaredProducts(source)) facts.push(createFact('productMention', phrase, pageEvidence(source)));
  }
  const linkedIn = blocks.map(({ href }) => safeEvidenceUrl(href)).filter((href) => href
    && /^https?:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/company\/[a-z0-9_.%-]+(?:[/?#]|$)/i.test(href));
  const contactRecords = Object.entries({
    email: preserveContactObservations ? unique(blocks.flatMap(({ text, href }) => {
      const link = /^mailto:/i.test(href || '') ? decodeEntities(href).slice(7).split('?')[0] : '';
      return [text, link].flatMap((value) => value.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) || []);
    })) : contacts.email, phone: contacts.phone, whatsapp: contacts.whatsapp,
    linkedin: unique([contacts.linkedin, ...linkedIn].filter(Boolean))
  }).flatMap(([type, values]) => values.flatMap((value) => {
    const observations = blocks.flatMap((block) => {
      const text = cleanText(block.text);
      const excerpt = contactExcerpt(type, value, block.href ? [decodeEntities(block.href)] : [], text, preserveContactObservations);
      if (!excerpt) return [];
      if (preserveContactObservations && (block.websiteCredit || describesWebsiteCredit(
        block.href ? text : text.slice(0, text.lastIndexOf(value))))) return [];
      const owner = ownerContext(block, companyName);
      const directEmail = isCompanyWebsite && type === 'email' && sameEmailDomain(value, sourceUrl);
      const context = owner.context || (directEmail ? literalExcerpt(pageTitle, companyName) : null);
      return [{ foreign: owner.foreign, excerpt: context && [context, excerpt].join(' · ') }];
    });
    if (preserveContactObservations && !observations.some(({ foreign }) => foreign)) {
      return unique(observations.map(({ excerpt }) => excerpt).filter(Boolean))
        .map((excerpt) => createContact(type, value, pageEvidence(excerpt), { observed: true }));
    }
    const owned = observations.find(({ foreign, excerpt }) => !foreign && excerpt);
    if (observations.some(({ foreign }) => foreign)) return owned ? [createContact(type, value)] : [];
    return [createContact(type, value, pageEvidence(owned?.excerpt), { observed: true })];
  }));
  const identityProfile = createIdentityProfile({ companyName, subject, website, sourceUrl,
    isSubjectProfile, pageSubject, pageEvidence, addresses });
  return { evidenceRecords, facts, contacts: contactRecords, identityProfile, observedRole };
}

function ownerContext(block, companyName) {
  const name = escapeRegExp(comparable(companyName));
  const mentionsOwner = new RegExp('(?:^|[^\\p{L}\\p{N}])' + name + '(?=$|[^\\p{L}\\p{N}])', 'gu');
  const namesOwner = new RegExp('^' + name + '(?=$|[^\\p{L}\\p{N}])', 'u');
  const otherOrganization = /[\p{L}\p{N}][\p{L}\p{N}.'&-]*\s+(?:l\.?l\.?c\.?|ltd\.?|limited|inc\.?|corp\.?|corporation|gmbh|plc|sarl|jsc|pte\.?|llp)\b/iu;
  const labels = [block.text, ...block.context].map(cleanText).filter(Boolean);
  const foreign = [...labels, ...block.enclosingLabels].some((label) => {
    const normalized = comparable(label);
    const claimed = normalized.match(/\b(?:belongs? to\s+|contacts? for\s+|(?:distributor|reseller|partner|supplier|agent)\s+contacts?\s*[:：-]\s*)([^:;!?]+)/u)?.[1]?.trim();
    return (claimed && !namesOwner.test(claimed)) || otherOrganization.test(normalized.replace(mentionsOwner, ' '));
  });
  const context = labels.map((label) => literalExcerpt(label, companyName)).find(Boolean);
  return { foreign, context };
}

function sameEmailDomain(value, sourceUrl) {
  const host = evidenceHost(sourceUrl);
  const domain = value.toLowerCase().split('@')[1];
  return Boolean(host && domain && (domain === host || domain.endsWith('.' + host)));
}

function evidenceHost(value) {
  return normalizeWebsite(value)?.hostname.toLowerCase().replace(/^www\./i, '');
}

function ownedOrganizations(structured, companyName, pageUrl, profileOrganization) {
  const organizations = structured.filter(isOrganization);
  const pageHost = evidenceHost(pageUrl);
  const hostMatches = (node) => {
    const declared = evidenceHost(node.url || node['@id']);
    return !declared || declared === pageHost;
  };
  const matching = organizations.filter((node) => hostMatches(node)
    && organizationNames(node).some((name) => comparable(name) === comparable(companyName)));
  const sole = organizations.length === 1 ? organizations[0] : null;
  return profileOrganization ? [profileOrganization] : matching.length ? matching
    : sole && !organizationNames(sole).length && hostMatches(sole) ? [sole] : [];
}

function ownedLocations(owners, addressesById, blocks, companyName, knownCities) {
  const locations = owners.flatMap((owner) => {
    const addresses = Array.isArray(owner.address) ? owner.address : [owner.address];
    return addresses.map((value) => {
      const node = addressesById.get(value?.['@id'] || value) || value;
      const country = addressCountry(node);
      const city = cleanText(node?.addressLocality);
      const address = typeof node === 'string' && !/^(?:#|https?:)/i.test(node) ? cleanText(node)
        : unique([cleanText(node?.streetAddress), city, cleanText(node?.addressRegion), cleanText(node?.postalCode), country]
          .filter(Boolean)).join(', ');
      return { country, city, address, context: companyName };
    }).filter(({ address }) => address);
  });
  if (locations.length) return locations;
  return blocks.filter(({ tag, text }) => tag === 'address' && cleanText(text)).flatMap((block) => {
    const owner = ownerContext(block, companyName);
    if (owner.foreign || !owner.context) return [];
    const address = cleanText(block.text);
    const cities = knownCities.filter((city) => containsTerm(comparable(address), city));
    return [{ address, city: cities.length === 1 ? cities[0] : null, context: owner.context }];
  });
}

function ownedCountryClaims(owners, addresses, sources, country, productTerms) {
  const texts = [...sources, ...owners.map(({ description }) => cleanText(description)).filter(Boolean)];
  const claims = texts.flatMap((text) => companyStatements(text, country)).filter(operatingStatement).flatMap((text) => {
    const relations = countryRelationshipsInText(text, country);
    const offices = relations.filter(locationSubject);
    const office = only(offices);
    if (office?.field === 'officeCountry' && localProductOperation(text, productTerms)) {
      relations.push({ ...office, field: 'officeOperatingCountry', excerpt: text });
    }
    return relations;
  });
  for (const owner of owners) {
    for (const office of ownedOffices(owner)) {
      const title = cleanText(office.name);
      const description = cleanText(office.description);
      const values = unique([].concat(office.address || []).map((address) =>
        addressCountry(addresses.get(address?.['@id'] || address) || address)));
      const conflicting = new Set(values.map((value) => countryKey(value, country))).size > 1;
      for (const value of values) {
        const excerpt = [title, value, description].filter(Boolean).join(' · ');
        claims.push({ field: 'officeCountry', value, excerpt, conflicting });
        for (const statement of companyStatements(description, country)) {
          if (localProductOperation(statement, productTerms) && officeLocationMatches(statement, value, country, true)) {
            claims.push({ field: 'officeOperatingCountry', value,
              excerpt: [title, value, statement].filter(Boolean).join(' · '), conflicting });
          }
        }
      }
    }
  }
  return claims;
}

function ownedOffices(owner) {
  return [].concat(owner.department || [], owner.location || []).filter((office) => office && typeof office === 'object'
    && /\b(?:office|branch)\b/i.test(cleanText(office.name) + ' ' + cleanText(office.description)));
}

function locationSubject({ field }) {
  return field === 'officeCountry' || field === 'country';
}

function addressCountry(address) {
  const value = address?.addressCountry;
  return cleanText(typeof value === 'object' ? value?.name || value?.alternateName : value);
}

function operatingStatement(text) {
  return !/\b(?:do not|does not|doesn't|don't|no longer|never|(?:am|is|are|was|were) not|neither)\b/i.test(text);
}

function companyStatements(text, country) {
  return String(text || '').split(/(?<=[.!?;])\s+|[。！？；]|,\s*(?:while|whereas|but)\s+/iu)
    .flatMap((statement) => splitLocationSubjects(statement, country)).map((statement) => statement.trim()).filter(Boolean);
}

function splitLocationSubjects(statement, country) {
  const joins = [...statement.matchAll(/\s*,?\s*\b(?:and|or)\s+/gi)];
  if (!joins.length) return [statement];
  const places = countryRelationshipsInText(statement, country).filter(locationSubject).map(({ index }) => index);
  if (places.length < 2) return [statement];
  const clauses = [];
  let start = 0;
  for (const join of joins) {
    const next = join.index + join[0].length;
    const subjectPrefix = /^(?:(?:our|the|its|their)\s+)?/i.exec(statement.slice(next))[0].length;
    // Split only when the conjunction introduces another explicit location subject.
    if (places.includes(next + subjectPrefix) && places.some((index) => index >= start && index < join.index)) {
      clauses.push(statement.slice(start, join.index));
      start = next;
    }
  }
  return [...clauses, statement.slice(start)];
}

function localProductOperation(text, productTerms) {
  return hasOperatingActivity(text) && productTerms.some((term) => literalExcerpt(text, term));
}

function hasOperatingActivity(text) {
  return operatingStatement(text) && /\b(?:distribut\w*|import\w*|supply|sell\w*|sales|wholesal\w*|manufactur\w*)\b/i.test(text);
}

function officeLocationMatches(statement, value, country, structured) {
  const locations = countryRelationshipsInText(statement, country).filter(locationSubject);
  if (!structured && only(locations)?.field !== 'officeCountry') return false;
  const key = countryKey(value, country);
  return locations.every(({ value: location }) => countryKey(location, country) === key);
}

export function officeActivityStatements(excerpt, value, country) {
  if (typeof excerpt !== 'string') return [];
  const parts = excerpt.split(' · ');
  const text = parts.length > 1 ? parts.slice(1) : parts;
  // Structured branch observations are formatted as organization, optional branch name, branch country, statement.
  const structured = text.length > 1 && countryKey(text.at(-2), country) === countryKey(value, country)
    && /\b(?:office|branch)\b/i.test(text.join(' '));
  return companyStatements(structured ? text.at(-1) : text.join(' · '), country)
    .filter((statement) => hasOperatingActivity(statement) && officeLocationMatches(statement, value, country, structured));
}

function declaredProducts(text) {
  return [...text.matchAll(/\b(?:products? (?:include|are)|manufactur(?:e|es)|distribut(?:e|es|ors? of)|suppl(?:y|ies|iers? of)|sell(?:s)?|import(?:s|ers? of))\s+([^.!?;]{4,96})/gi)]
    .map(([, product]) => cleanText(product));
}

function identifiesSubject({ title, url }, companyName) {
  if (!title || !literalExcerpt(title, companyName)) return false;
  const subject = identifyCompanyName({ searchTitle: title, website: normalizeWebsite(url) });
  return comparable(subject.name) === comparable(companyName);
}

function identifyPageSubject(html, pageUrl, structured) {
  const heading = cleanText(stripTags(firstGroup(html, /<h1\b[^>]*>([\s\S]*?)<\/h1>/i)));
  const pageIdentity = identifyCompanyName({ html: html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ''), website: pageUrl });
  const headingIdentity = identifyCompanyName({ searchTitle: heading, website: pageUrl });
  const visible = pageIdentity.confidence < 0.5 && headingIdentity.confidence >= 0.5
    ? { ...headingIdentity, source: 'heading' } : pageIdentity;
  const organizations = structured.filter((node) => isOrganization(node) && organizationNames(node).length);
  const pageKey = documentKey(pageUrl?.href);
  const orgKey = (node) => structuredUrl(node?.['@id'], pageUrl);
  const refersToPage = (value) => pageKey && documentKey(structuredUrl(value, pageUrl)) === pageKey;
  const entities = structured.filter((node) => schemaTypes(node).some((type) =>
    ['WebPage', 'ProfilePage', 'AboutPage', 'ContactPage'].includes(type))
    && (!(node.url || node['@id']) || refersToPage(node.url || node['@id'])))
    .flatMap((node) => [].concat(node.mainEntity || []));
  const main = only(organizations.filter((node) => entities.some((entity) =>
    node === entity || (orgKey(node) && orgKey(node) === structuredUrl(entity, pageUrl)))));
  const document = only(organizations.filter((node) => refersToPage(node.mainEntityOfPage)
    || ((pageUrl?.pathname !== '/' || pageUrl?.search) && refersToPage(node['@id']))));
  const namedHeading = only(organizations.filter((node) => organizationNames(node).some((name) => comparable(name) === comparable(heading))));
  const namedTitle = only(organizations.filter((node) => organizationNames(node).some((name) => comparable(name) === comparable(visible.name))));
  const pageHost = pageUrl?.hostname;
  const matchingHost = only(organizations.filter((node) => pageHost && normalizeWebsite(structuredUrl(node.url, pageUrl))?.hostname === pageHost));
  const organization = main || document || namedHeading || namedTitle
    || (visible.confidence < 0.5 && (matchingHost || only(organizations))) || null;
  return {
    identity: organization ? { name: organizationNames(organization)[0], confidence: 1, source: 'structured_data' } : visible,
    organization,
    explicitProfile: Boolean(main || document),
    organizationProfileAssociation: main ? 'Page.mainEntity'
      : document && refersToPage(document.mainEntityOfPage) ? 'Organization.mainEntityOfPage' : 'Organization.@id',
    hasNamedHeading: Boolean(namedHeading && namedHeading === organization)
  };
}

function only(values) {
  return values.length === 1 ? values[0] : null;
}

function isOrganization(node) {
  return schemaTypes(node).some((type) => ['Organization', 'Corporation', 'LocalBusiness'].includes(type));
}

function organizationNames(node) {
  return unique([node.name, node.legalName, ...[].concat(node.alternateName || [])]
    .filter((name) => typeof name === 'string').map(cleanText).filter((name) => name && name.length <= 180));
}

function structuredUrl(value, pageUrl) {
  const text = typeof value === 'string' ? value.trim() : value?.['@id'];
  if (typeof text !== 'string' || !/^(?:https?:\/\/|[\/#])/i.test(text)) return null;
  try { return safeEvidenceUrl(new URL(text, pageUrl).href); } catch { return null; }
}

function createIdentityProfile({ companyName, subject, website, sourceUrl, isSubjectProfile,
  pageSubject, pageEvidence, addresses }) {
  const { organization } = subject;
  const base = pageSubject;
  const identity = { names: base ? [companyName] : [], identifiers: [], profileUrls: [], organizationProfileUrls: [], officialDomains: [],
    evidenceIds: base ? [base.id] : [] };
  if (!pageSubject) return identity;
  const declaredUrl = structuredUrl(organization?.url, sourceUrl);
  const pageHost = normalizeWebsite(sourceUrl)?.hostname;
  const declaredHost = normalizeWebsite(declaredUrl)?.hostname;
  const records = [];
  const bind = (field, value, excerpt) => {
    if (!value || identity[field]?.includes(value)) return;
    const evidence = pageEvidence(`${companyName} · ${excerpt}`);
    if (!evidence) return;
    (identity[field] ||= []).push(value);
    records.push(evidence.id);
  };
  if (isSubjectProfile) bind('profileUrls', sourceUrl, `Company profile: ${sourceUrl}`);
  if (website) bind('officialDomains', website.hostname, `Website: ${website.href}`);
  if (isSubjectProfile && declaredHost !== pageHost && canBeCompanyWebsite(normalizeWebsite(declaredUrl))) {
    bind('officialDomains', declaredHost, `Organization.url: ${declaredUrl}`);
  }
  if (organization && (isSubjectProfile || !declaredHost || evidenceHost(declaredUrl) === evidenceHost(sourceUrl))) {
    for (const name of organizationNames(organization)) bind('names', name, `Organization name: ${name}`);
    const organizationUrl = structuredUrl(organization['@id'], sourceUrl);
    bind('profileUrls', organizationUrl, `Organization.@id: ${organizationUrl}`);
    if (subject.explicitProfile && organizationUrl) {
      bind('organizationProfileUrls', organizationUrl, `${subject.organizationProfileAssociation} identifies Organization.@id ${organizationUrl}`);
      if (website && declaredHost && evidenceHost(declaredUrl) === evidenceHost(sourceUrl)) {
        for (const value of [].concat(organization.sameAs || [])) {
          const sameAs = structuredUrl(value, sourceUrl);
          bind('officialSameAsUrls', sameAs, `Organization.sameAs: ${sameAs}`);
        }
      }
    }
    for (const [identifier, label] of organizationIdentifiers(organization, pageHost, addresses)) bind('identifiers', identifier, label);
  }
  identity.evidenceIds.push(...records);
  return identity;
}

function organizationIdentifiers(organization, host, addresses) {
  const declarations = [].concat(organization.address || []).flatMap((address) => {
    const declaredAddress = addresses.get(address?.['@id'] || address) || address;
    const value = declaredAddress?.addressCountry;
    return typeof value === 'string' ? [value] : [value?.alternateName, value?.name];
  }).map(cleanText).filter(Boolean);
  const codes = declarations.map(jurisdictionCode);
  const jurisdiction = codes.every(Boolean) ? only(unique(codes)) : null;
  const tax = organization.taxID;
  const registration = organization.registrationNumber;
  const entries = [
    [`tax${jurisdiction ? `:${jurisdiction}` : ''}`, tax, 'Organization.taxID'],
    [`registration:${jurisdiction || host}`, registration, 'Organization.registrationNumber'],
    ...[].concat(organization.identifier || []).map((identifier) =>
      [`organization:${host}`, typeof identifier === 'object' ? identifier?.value : identifier, 'Organization.identifier'])
  ];
  return entries.filter(([, value]) => typeof value === 'string' && /^[\p{L}\p{N}][\p{L}\p{N}_. /-]{0,119}$/u.test(value.trim()))
    .map(([namespace, value, field]) => [`${namespace}:${value.trim()}`, `${field}: ${value.trim()}`]);
}

function observedProfileContacts(records) {
  const values = (type) => unique(records.filter((item) => item.type === type && item.status === 'observed').map((item) => item.value));
  return { email: values('email'), phone: values('phone'), whatsapp: values('whatsapp'), linkedin: values('linkedin')[0] || null, facebook: null };
}

function contactExcerpt(type, value, hrefs, text, exactEmail = false) {
  const digits = (input) => input.replace(/\D/g, '');
  if (type === 'email') {
    const emailKey = (input) => exactEmail ? input : input.toLowerCase();
    return hrefs.find((href) => /^mailto:/i.test(href) && emailKey(href.slice(7).split('?')[0]) === emailKey(value))
      ?.split('?')[0] || (!exactEmail || text.includes(value) ? literalExcerpt(text, value) : null);
  }
  if (type === 'phone') {
    const label = new RegExp('(?:^|[^\\p{L}])(?:telephone|phone|tel|hotline|điện thoại|teléfono|电话|هاتف)\\s*[:：.]?\\s*'
      + escapeRegExp(value), 'iu');
    return hrefs.find((href) => /^tel:/i.test(href) && digits(href) === digits(value)) || text.match(label)?.[0].trim();
  }
  if (type === 'whatsapp') {
    return hrefs.find((href) => {
      const match = /^https?:\/\/(?:wa\.me\/|api\.whatsapp\.com\/send\?phone=)(\+?\d{7,16})(?:[/?&#]|$)/i.exec(href);
      return match && digits(match[1]) === digits(value);
    })?.match(/^https?:\/\/(?:wa\.me\/|api\.whatsapp\.com\/send\?phone=)\+?\d{7,16}/i)?.[0];
  }
  return hrefs.find((href) => safeEvidenceUrl(href) === value);
}

function literalExcerpt(text, value) {
  const index = value ? text.toLowerCase().indexOf(value.toLowerCase()) : -1;
  return index < 0 ? null : text.slice(Math.max(0, index - 42), index + value.length + 55).trim();
}

function extractStructuredObjects(html) {
  const objects = [];
  for (const match of String(html || '').matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      walkJson(JSON.parse(decodeEntities(match[1])), (value) => objects.push(value));
    } catch { /* Ignore malformed structured data and continue with visible address text. */ }
  }
  return objects;
}

function schemaTypes(node) {
  return listedTypes(node)
    .filter((type) => typeof type === 'string').map((type) => type.split(/[\/#]/).at(-1));
}

function listedTypes(node) {
  return Array.isArray(node?.['@type']) ? node['@type'] : [node?.['@type']];
}
function walkJson(value, visitor) {
  if (!value || typeof value !== 'object') return;
  visitor(value);
  for (const child of Object.values(value)) {
    if (Array.isArray(child)) child.forEach((item) => walkJson(item, visitor));
    else walkJson(child, visitor);
  }
}

function formatAddress(value) {
  return unique([
    cleanText(value?.streetAddress),
    cleanText(value?.addressLocality),
    cleanText(value?.addressRegion),
    cleanText(value?.postalCode),
    cleanText(typeof value?.addressCountry === 'object' ? value.addressCountry?.name : value?.addressCountry)
  ]).join(', ');
}

function detectCompanyType(text, buyerRoles = {}) {
  const priority = ['importer', 'distributor', 'supplier', 'wholesaler', 'trading_company', 'system_integrator', 'contractor', 'automation_company', 'manufacturer', 'retailer'];
  for (const type of priority) {
    const terms = [type.replace(/_/g, ' '), ...Object.values(buyerRoles[type] || {})];
    if (terms.some((term) => text.includes(comparable(term)))) return type;
  }
  if (/\bwe\s+(?:import|purchase abroad)\b/u.test(text)) return 'importer';
  if (/\bwe\s+distribute\b/u.test(text)) return 'distributor';
  if (/\bwe\s+manufacture\b/u.test(text)) return 'manufacturer';
  return 'unknown';
}

function normalizeWebsite(value) {
  const safe = safeEvidenceUrl(value);
  return safe ? new URL(safe) : null;
}

function firstGroup(value, pattern) {
  return String(value || '').match(pattern)?.[1] || '';
}

function stripTags(value) {
  return String(value || '').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ').replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ');
}

function cleanText(value) {
  return decodeEntities(String(value || '')).trim().replace(/\s+/g, ' ');
}

function decodeEntities(value) {
  return String(value || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>');
}

function comparable(value) {
  return cleanText(value).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function containsTerm(text, value) {
  const term = comparable(value);
  if (!term) return false;
  return new RegExp(`(?:^|[^\\p{L}\\p{N}])${escapeRegExp(term)}(?:$|[^\\p{L}\\p{N}])`, 'u').test(text);
}

function termMatches(text, term) {
  const normalizedTerm = comparable(term);
  if (!normalizedTerm) return false;
  if (text.includes(normalizedTerm)) return true;
  const tokens = normalizedTerm.split(/[^\p{L}\p{N}]+/u).filter((token) => token.length > 2);
  return tokens.length > 1 && tokens.every((token) => text.includes(token));
}

function unique(values) {
  return [...new Set(values)];
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
