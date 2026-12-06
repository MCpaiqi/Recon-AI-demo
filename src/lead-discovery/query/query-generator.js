const defaultCompanyTypes = ['importer', 'distributor', 'wholesaler', 'trading_company'];

export function generateSearchQueries({ productVocabulary, hsCodes, country, targetCompanyTypes, limit = 80 }) {
  const requestedTypes = normalizeCompanyTypes(targetCompanyTypes);
  const queries = [];

  for (const language of country.languages) {
    const productTerms = (productVocabulary[language] || []).slice(0, 4);
    for (const productTerm of productTerms) {
      queries.push(queryRecord('broad', language, quote(productTerm), { productTerm }));
    }

    const roles = roleRecords(country.buyerRoles, requestedTypes, language);

    for (const productTerm of productTerms.slice(0, 3)) {
      for (const role of roles.slice(0, 4)) {
        const query = language === 'en'
          ? `${quote(productTerm)} ${country.name} ${role.term}`
          : `${quote(productTerm)} ${quote(role.term)}`;
        queries.push(queryRecord('b2b', language, query, {
          productTerm,
          companyType: role.type,
          buyerRole: role.term
        }));
      }
    }

    const discoveryRoles = uniqueRoles([
      ...roles,
      ...roleRecords(country.adjacentBuyerRoles, Object.keys(country.adjacentBuyerRoles || {}), language)
    ]).slice(0, 4);
    for (const productTerm of (productVocabulary[language] || []).slice(0, 4)) {
      for (const role of discoveryRoles) {
        const query = language === 'en'
          ? `${productTerm} ${country.name} ${role.term}`
          : `${productTerm} ${role.term}`;
        queries.push(queryRecord('industry', language, query, {
          productTerm,
          companyType: role.type,
          buyerRole: role.term
        }));
      }
    }

    if (country.searchDomainSuffix && discoveryRoles.length) {
      for (const [index, productTerm] of (productVocabulary[language] || []).slice(0, 4).entries()) {
        const role = discoveryRoles[index % discoveryRoles.length];
        queries.push(queryRecord('site', language, `site:${country.searchDomainSuffix} ${productTerm} ${role.term}`, {
          productTerm,
          companyType: role.type,
          buyerRole: role.term
        }));
      }
    }
  }

  const englishRole = requestedTypes
    .map((type) => country.buyerRoles?.[type]?.en)
    .find(Boolean) || 'importer';
  const hsProductTerms = (productVocabulary.en?.length
    ? productVocabulary.en
    : productVocabulary[country.primaryLanguage] || []).slice(0, 2);
  for (const item of hsCodes.slice(0, 3)) {
    for (const candidate of [item.globalHsCode, item.countryHsCode].filter(Boolean)) {
      queries.push(queryRecord('hs', 'en', `${candidate.code} ${country.name} ${englishRole}`, {
        hsCode: candidate.code,
        companyType: requestedTypes[0] || 'importer'
      }));
      queries.push(queryRecord('hs', 'en', `${quote(`HS CODE ${candidate.code}`)} ${country.name}`, {
        hsCode: candidate.code
      }));
      for (const productTerm of hsProductTerms) {
        queries.push(queryRecord('hs', 'en', `${candidate.code} ${quote(productTerm)} ${country.name}`, {
          hsCode: candidate.code,
          productTerm
        }));
      }
    }
  }

  const seen = new Set();
  return queries.filter((item) => {
    const key = item.query.toLocaleLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, limit);
}

export function generateCompanyEnrichmentQueries(companies, country, limit = 20) {
  const queries = new Map();
  const addQuery = (stage, query, companyName, candidateRef, contactType) => {
    const key = query.toLocaleLowerCase();
    const existing = queries.get(key);
    if (existing) {
      if (!existing.candidateRefs.includes(candidateRef)) existing.candidateRefs.push(candidateRef);
      return;
    }
    queries.set(key, queryRecord(stage, 'en', query, { companyName, candidateRefs: [candidateRef],
      ...(contactType ? { contactType } : {}) }));
  };
  const candidates = Array.isArray(companies) ? companies : [];
  for (const [index, company] of candidates.entries()) {
    const companyName = String(company.companyName || '').trim();
    if (!companyName) continue;
    const candidateRef = companyEnrichmentRef(company, index);
    if (!company.website) addQuery('company', `${quote(companyName)} ${country.name} website`, companyName, candidateRef);
    if (!(company.email || []).length) addQuery('contact', `${quote(companyName)} email`, companyName, candidateRef, 'email');
    if (!(company.whatsapp || []).length) addQuery('contact', `${quote(companyName)} WhatsApp`, companyName, candidateRef, 'whatsapp');
    if (!company.linkedin) addQuery('contact', `${quote(companyName)} LinkedIn`, companyName, candidateRef, 'linkedin');
  }
  return [...queries.values()].slice(0, limit);
}

// Direct callers can pass the original ordered candidate list to both the generator and the runner.
export function companyEnrichmentRef(company, index) {
  return (typeof company.candidateRef === 'string' && company.candidateRef.trim()) || `candidate:${index}`;
}

function normalizeCompanyTypes(value) {
  const values = Array.isArray(value) && value.length ? value : defaultCompanyTypes;
  return [...new Set(values.map((item) => String(item || '').trim().toLowerCase()).filter(Boolean))];
}

function roleRecords(roleConfig = {}, types = [], language) {
  return types.map((type) => ({ type, term: roleConfig?.[type]?.[language] })).filter((role) => role.term);
}

function uniqueRoles(roles) {
  const seen = new Set();
  return roles.filter((role) => {
    const key = `${role.type}:${role.term.toLocaleLowerCase()}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function queryRecord(stage, language, query, evidence = {}) {
  return { stage, language, query, ...evidence };
}

function quote(value) {
  return `"${String(value).replace(/"/g, '')}"`;
}
