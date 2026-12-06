import { extractCompany } from '../../src/lead-discovery/company/company-extractor.js';

export const origin = 'fixture';
export const observedAt = '2025-02-07T12:30:00Z';
export const url = 'https://www.alphasupplies.example/';
export const country = { country: 'VN', name: 'Vietnam', countryAliases: ['Viet Nam'], buyerRoles: { importer: ['importer'], distributor: ['distributor'] } };
export const term = 'stainless steel kitchen sink';
export const product = { originalName: term, vocabulary: { en: [term] } };
export const alphaId = 'company_alpha';

export function html({ name = 'Alpha Supplies Ltd', contacts = '', location = 'Vietnam',
  statement = 'We are an importer and distribute stainless steel kitchen sinks.', extra = '', organization = {} } = {}) {
  const schema = { '@context': 'https://schema.org', '@type': 'Organization', name,
    address: { '@type': 'PostalAddress', addressCountry: location }, ...organization };
  return '<title>' + name + '</title><script type="application/ld+json">' + JSON.stringify(schema) +
    '</script><h1>' + name + '</h1><p>' + statement + '</p><section><h2>' + name +
    ' contact</h2>' + contacts + '</section>' + extra;
}

export function extract(body, sourceUrl = url, timestamp = observedAt) {
  const company = extractCompany({ page: { url: sourceUrl, html: body, status: 200, retrievedAt: timestamp },
    searchResult: { url: sourceUrl }, country, productVocabulary: product.vocabulary, hsCodes: [], evidenceOrigin: origin });
  return { ...company, evidenceRecordIds: company.evidenceRecords.map(({ id }) => id) };
}

export function runFor(...companies) {
  const records = companies.map(({ evidenceRecords, ...company }) => company);
  return { id: 'run-alpha', country, product, hsCodes: [], companies: records,
    leads: records.map((company, i) => ({ id: 'lead-' + i, companyId: company.id, leadScore: 40, scoreBreakdown: { contactAvailability: 0 },
      qualificationTier: 'probable', reviewStatus: 'rejected', reviewedAt: observedAt, reviewNote: 'sample review' })),
    evidenceRecords: companies.flatMap(({ evidenceRecords }) => evidenceRecords || []) };
}

export function alpha(options) { return { ...extract(html(options)), id: alphaId }; }
