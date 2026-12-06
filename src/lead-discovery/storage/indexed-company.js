import { retainCompanyFacts, safeEvidenceUrl } from '../../evidence/evidence-record.js';
import { retainIdentityProfile } from '../company/company-identity.js';

export function isolateIndexedCompany(company, origin) {
  if (!origin) return company;
  const records = company.evidenceRecords || [];
  const allows = (value) => value === origin || value === 'user';
  const trusted = records.filter((record) => allows(record.origin));
  if (records.length && !trusted.length) return null;

  const ids = new Set(trusted.map(({ id }) => id));
  const sources = (company.sources || []).filter((source) => sourceCanBeAttributed(source, trusted, allows));
  const evidenceSources = (company.evidence?.sources || sources).filter((source) => sourceCanBeAttributed(source, trusted, allows));
  const tradeIds = new Set(trusted.filter(({ sourceType }) => sourceType === 'trade_data').map(({ id }) => id));
  const legacyTradeLinks = (company.legacyTradeLinks || []).filter(({ evidenceRecordId }) => tradeIds.has(evidenceRecordId));
  const legacyIds = new Set(legacyTradeLinks.map(({ legacyId }) => legacyId));
  const tradeObservations = (company.tradeObservations || []).filter((row) =>
    allows(row.origin) && row.evidenceIds?.length && row.evidenceIds.every((id) => tradeIds.has(id)));
  const provenance = {
    sources, evidenceRecords: trusted, evidenceRecordIds: [...ids], evidenceIds: [...legacyIds], tradeObservations, legacyTradeLinks,
    sourceUrls: [...new Set(trusted.map(({ sourceUrl }) => sourceUrl).filter(Boolean))],
    legacyTradeEvidence: (company.legacyTradeEvidence || []).filter(({ id }) => legacyIds.has(id))
  };
  if (records.length && records.length === trusted.length) {
    const evidence = { ...company.evidence, sources: evidenceSources, evidenceIds: [...legacyIds] };
    if (tradeObservations.length !== (company.tradeObservations || []).length
      || evidenceSources.length !== (company.evidence?.sources || sources).length) {
      evidence.discoveredAt = latestEvidenceTime(trusted.map(({ retrievedAt }) => retrievedAt));
    }
    return { ...company, ...provenance, evidence };
  }

  const refs = (claims = []) => claims.flatMap((claim) => {
    const evidenceIds = (claim.evidenceIds || []).filter((id) => ids.has(id));
    return evidenceIds.length ? [{ ...claim, evidenceIds }] : [];
  });
  const facts = retainCompanyFacts(company.facts, ids);
  const contacts = refs(company.contacts);
  const value = (...fields) => facts.find((fact) => fields.includes(fact.field) && fact.status === 'supported')?.value;
  const companyName = value('companyName');
  if (records.length && !companyName) return null;
  const identityProfile = retainIdentityProfile({ facts, evidenceRecords: trusted }, company.identityProfile);
  return {
    ...provenance,
    id: !records.length || identityProfile === company.identityProfile ? company.id : undefined,
    companyName: companyName || company.companyName,
    website: value('website') || null,
    country: value('country', 'importerCountry') || '',
    companyType: value('businessRole', 'companyType') || (records.length ? 'unknown' : company.companyType),
    facts, contacts,
    identityProfile,
    email: contacts.filter(({ type, status }) => type === 'email' && status === 'observed').map(({ value }) => value),
    phone: contacts.filter(({ type, status }) => type === 'phone' && status === 'observed').map(({ value }) => value),
    whatsapp: contacts.filter(({ type, status }) => type === 'whatsapp' && status === 'observed').map(({ value }) => value),
    tradeDataStatus: tradeObservations.length ? 'unknown' : null,
    evidence: {
      sources: evidenceSources,
      discoveredAt: latestEvidenceTime(trusted.map(({ retrievedAt }) => retrievedAt)),
      companyNameConfidence: records.length ? null : company.evidence?.companyNameConfidence
    },
    recallTerms: company.recallTerms || company.indexTerms || company.productKeywords,
    recallHsCodes: company.recallHsCodes || company.indexedHsCodes,
    recallCountry: records.length ? undefined : company.recallCountry || company.evidence?.indexCountryHint || company.country
  };
}

function sourceCanBeAttributed(source, records, allows) {
  if (source.origin && !allows(source.origin)) return false;
  if (source.sourceType === 'company_index') return true;
  const recordTypes = { company_website: ['company_website', 'company_profile'], b2b_directory: ['search_snippet'],
    search_engine: ['search_snippet'], mock: ['trade_data'] }[source.sourceType] || [source.sourceType];
  const url = safeEvidenceUrl(source.sourceUrl);
  return records.some((record) => recordTypes.includes(record.sourceType)
    && (!source.sourceUrl || (url && url === record.sourceUrl))
    && (!source.sourceRecordId || source.sourceRecordId === record.sourceRecordId)
    && (source.evidenceRecordId ? record.id === source.evidenceRecordId
      : Boolean(url || (source.sourceRecordId && source.provider === record.provider))));
}

export function latestEvidenceTime(values) {
  return values.filter((value) => value && Number.isFinite(Date.parse(value)))
    .sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1) || null;
}
