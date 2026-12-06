import crypto from 'node:crypto';
import { normalizeProductInput } from './product/product-normalizer.js';
import { buildProductConcept, buildProductVocabulary } from './product/product-intelligence.js';
import { classifyGlobalHsWithEvidence } from './hs/global-hs-classifier.js';
import { runCountryHsProviders } from './hs/country-hs-provider-runner.js';
import { createCountryHsResolver } from './hs/country-hs-resolver.js';
import { createHsRepository } from './hs/hs-repository.js';
import { generateCompanyEnrichmentQueries, generateSearchQueries } from './query/query-generator.js';
import { runSearchQueries } from './acquisition/search-runner.js';
import { confidenceByHsCode, rescopeCompanyTrade, runTradeDataProviders } from './acquisition/trade-data-runner.js';
import { enrichCompaniesFromSearch } from './acquisition/company-enrichment-runner.js';
import { shareDocumentFetches } from './acquisition/document-fetcher.js';
import { HttpPageFetcher } from './acquisition/page-fetcher.js';
import { createRunBudget } from './acquisition/run-budget.js';
import { createPageScheduler } from './acquisition/page-scheduler.js';
import { LocalLeadDiscoveryAiProvider } from './ai/local-ai-provider.js';
import { isRunStop, waitForSignal } from '../providers/operation-context.js';
import { extractCompany } from './company/company-extractor.js';
import { deduplicateCompanies, mergeTradeObservations } from './company/company-deduplicator.js';
import { scoreLead } from './scoring/lead-scorer.js';
import { companyDisambiguator, companyIdentityProfile, createCompanyId, hashCompanyKey, matchCompanyIdentity } from './company/company-identity.js';
import { isPlausibleCompanyCandidate, qualificationTierForCompany } from './company/company-qualifier.js';
import { assessCompanyScope } from './company/company-scope.js';
import { countryKey } from './company/country-scope.js';
import { isolateIndexedCompany } from './storage/indexed-company.js';
import { createEvidence, isEvidenceDate, mergeCompanyEvidence, mergeEvidenceRecords, safeEvidenceUrl } from '../evidence/evidence-record.js';
import { adaptHsEvidence, evidenceLink, linkHsCandidate, mergeLegacyTradeHistory } from '../evidence/legacy-evidence-adapters.js';

export class LeadDiscoveryEngine {
  constructor({ aiProvider, countryRegistry, countryHsResolver, hsRepository, searchProviders = [], dataProviders = [],
    tradeDataProviderRegistry, countryHsProviders = [], pageFetcher, repository, companyIndex, maxSearchQueries = 12, evidenceOrigin,
    budgetLimits }) {
    if (!aiProvider?.generateJson) throw new Error('LeadDiscoveryEngine requires an AI Provider');
    if (!countryRegistry?.get) throw new Error('LeadDiscoveryEngine requires a Country Registry');
    this.aiProvider = aiProvider;
    this.countryRegistry = countryRegistry;
    this.countryHsResolver = countryHsResolver?.resolve ? countryHsResolver : null;
    this.hsRepository = hsRepository || null;
    this.searchProviders = searchProviders.filter((provider) => provider?.search);
    const registeredDataProviders = tradeDataProviderRegistry?.list ? tradeDataProviderRegistry.list() : [];
    this.dataProviders = [...dataProviders, ...registeredDataProviders]
      .filter((provider, index, values) => (provider?.searchImporters || provider?.findImporters) && values.indexOf(provider) === index);
    this.countryHsProviders = countryHsProviders.filter((provider) => provider?.mapHsCodes);
    this.pageFetcher = pageFetcher || new HttpPageFetcher();
    this.repository = repository || { async saveRun(run) { return run; } };
    this.companyIndex = companyIndex?.findCandidates && companyIndex?.upsert ? companyIndex : null;
    this.maxSearchQueries = Math.max(1, Math.min(40, Number(maxSearchQueries) || 12));
    this.evidenceOrigin = ['live', 'fixture'].includes(evidenceOrigin) ? evidenceOrigin : null;
    this.budgetLimits = budgetLimits;
  }

  async discover(input, { budget: borrowedBudget, signal, clock, marketContext } = {}) {
    const budget = borrowedBudget || createRunBudget({ limits: this.budgetLimits, signal, clock });
    const pageScheduler = createPageScheduler(budget);
    try {
      return await this.#discover(input, budget, pageScheduler, marketContext);
    } finally {
      pageScheduler.dispose();
      if (!borrowedBudget) budget.dispose();
    }
  }

  async #discover(input, budget, pageScheduler, marketContext) {
    const requestedAt = new Date(budget.now()).toISOString();
    const modelModes = new Set();
    const localAi = new LocalLeadDiscoveryAiProvider();
    const modelContext = { ...budget.context, onRunStop(reason) { if (isRunStop(reason)) budget.noteStop(reason.code); } };
    const aiProvider = {
      generateJson: async (request) => {
        if (!budget.stopReason()) {
          const invoke = () => this.aiProvider.generateJson(request, (mode) => modelModes.add(mode), modelContext);
          try {
            const result = await (this.aiProvider.honorsDiscoverySignal ? invoke() : waitForSignal(budget.signal, invoke));
            if (result != null || !budget.signal.aborted) return result;
          } catch (error) {
            const reason = isRunStop(error) ? error : budget.signal.reason;
            if (!isRunStop(reason)) throw error;
            budget.noteStop(reason.code);
          }
          modelModes.add('local_fallback');
        }
        budget.noteStop(budget.stopReason());
        if (!modelModes.size) modelModes.add('local');
        return localAi.generateJson(request);
      }
    };
    const productInput = normalizeProductInput(input?.product);
    const countryPlugin = this.countryRegistry.get(input?.country);
    const productConcept = await buildProductConcept(productInput, aiProvider);
    const vocabulary = await buildProductVocabulary(productConcept, countryPlugin, aiProvider);
    const extractionVocabulary = { ...vocabulary, requested: [productConcept.originalName].filter(Boolean) };
    const globalHsClassification = await classifyGlobalHsWithEvidence(productConcept, input?.hsCode, aiProvider);
    const globalCandidates = globalHsClassification.candidates;
    const countryHsProviders = await runCountryHsProviders({
      providers: this.countryHsProviders,
      country: countryPlugin.config,
      globalCandidates,
      suppliedHsCode: input?.hsCode,
      budget
    });
    if (!this.countryHsResolver) {
      this.hsRepository ||= await createHsRepository();
      this.countryHsResolver = createCountryHsResolver({ repository: this.hsRepository });
    }
    const countryHsResolution = await this.countryHsResolver.resolve({
      country: countryPlugin.config.country,
      hsCandidates: globalCandidates,
      productConcept,
      suppliedHsCode: input?.hsCode,
      countryHsDigits: countryPlugin.config.hsDigits,
      countryMappings: countryHsProviders.mappings
    });
    const hsCodes = countryPlugin.mapHsCandidates(globalCandidates, {
      resolution: countryHsResolution
    });
    const scopeContext = {
      country: countryPlugin.config, productConcept, productVocabulary: vocabulary, evidenceOrigin: this.evidenceOrigin,
      hsConfidence: confidenceByHsCode(hsCodes),
      ...trustedTariffScope(countryHsProviders.mappings, this.hsRepository, countryPlugin.config.country, this.evidenceOrigin)
    };
    let searchQueries = generateSearchQueries({
      productVocabulary: vocabulary,
      hsCodes,
      country: countryPlugin.config,
      targetCompanyTypes: input?.targetCompanyTypes
    });
    const warnings = [...countryHsProviders.warnings];
    let companies = [];
    let indexedCompanies = [];
    let reusedCompanyCount = 0;
    let successfulSearchCalls = 0;
    const acquisitionEvidence = [];
    const searchObservations = [];
    const pageFetcher = shareDocumentFetches(this.pageFetcher, budget, pageScheduler);

    if (this.companyIndex) {
      const cached = await this.companyIndex.findCandidates({
        country: countryPlugin.config.name,
        countryCode: countryPlugin.config.country,
        countryAliases: countryPlugin.config.countryAliases,
        evidenceOrigin: this.evidenceOrigin,
        productTerms: Object.values(vocabulary).flat(),
        hsCodes: hsCodes.flatMap((item) => [item.globalHsCode?.code, item.countryHsCode?.code]).filter(Boolean),
        companyTypes: input?.targetCompanyTypes || [],
        limit: 50
      });
      indexedCompanies = cached.flatMap((company) => prepareIndexedCompany(company, scopeContext) || []);
      reusedCompanyCount = indexedCompanies.length;
      companies.push(...indexedCompanies);
    }

    if (!(vocabulary[countryPlugin.config.primaryLanguage] || []).length) {
      warnings.push({
        code: 'LOCAL_VOCABULARY_UNAVAILABLE',
        message: `No verified ${countryPlugin.config.primaryLanguage} product vocabulary was generated.`
      });
    }
    if (!globalCandidates.length) {
      warnings.push({
        code: 'HS_CANDIDATE_UNAVAILABLE',
        message: 'No defensible HS6 candidate was produced; add product details or supply an HS code for review.'
      });
    } else if (countryHsResolution.status !== 'resolved') {
      warnings.push({
        code: 'COUNTRY_HS_MAPPING_UNAVAILABLE',
        message: `At least one global HS6 candidate has no ${countryPlugin.config.country} tariff mapping; Web Search will continue with global HS6 evidence.`
      });
    } else if (!countryHsResolution.countryHsCandidates.some((item) => item.authoritative)) {
      warnings.push({
        code: hsCodes.some((item) => item.countryHsCode)
          ? 'COUNTRY_HS_MAPPING_UNVERIFIED'
          : 'COUNTRY_HS_MAPPING_UNAVAILABLE',
        message: `No authoritative ${countryPlugin.config.country} tariff mapping was returned; country codes remain review candidates.`
      });
    }

    const tradeData = await runTradeDataProviders({
      providers: this.dataProviders,
      hsCodes,
      budget,
      ...scopeContext
    });
    companies.push(...tradeData.companies);
    warnings.push(...tradeData.warnings);

    const acquisition = await runSearchQueries({
      queries: searchQueries,
      providers: this.searchProviders,
      country: countryPlugin.config,
      maxQueries: this.maxSearchQueries,
      evidenceOrigin: this.evidenceOrigin,
      budget
    });
    const { queryPlan, queryExecutions } = acquisition;
    if (!this.searchProviders.length) {
      warnings.push({
        code: 'SEARCH_PROVIDER_UNAVAILABLE',
        message: 'No Search Provider is configured; no companies were fabricated.'
      });
    } else {
      warnings.push(...acquisition.warnings);
      searchObservations.push(...acquisition.searchObservations);
      acquisitionEvidence.push(...acquisition.results.flatMap(({ hits }) => hits.map(({ evidence }) => evidence).filter(Boolean)));
      successfulSearchCalls = acquisition.successfulCalls;
      if (!acquisition.searchedQueries) {
        warnings.push({ code: 'SEARCH_NO_QUERIES', message: '本次未生成可执行的搜索词。' });
      }
      const pages = await Promise.allSettled(acquisition.results.map(({ url }) => pageFetcher.fetch(url)));
      for (const [index, searchResult] of acquisition.results.entries()) {
        const outcome = pages[index];
        if (outcome.status === 'rejected' && !outcome.reason?.skipped && !isRunStop(outcome.reason)) {
          warnings.push({
            code: 'COMPANY_PAGE_FETCH_ERROR',
            sourceUrl: searchResult.url,
            message: outcome.reason?.code === 'PAGE_REDIRECT_LIMIT'
              ? 'Company page exceeded redirect limit.' : 'Company page fetch failed.'
          });
        }
        const company = extractCompany({ searchResult, page: outcome.status === 'fulfilled' ? outcome.value : null,
          country: countryPlugin.config, productVocabulary: extractionVocabulary, hsCodes, evidenceOrigin: this.evidenceOrigin });
        acquisitionEvidence.push(...company.evidenceRecords);
        companies.push(company);
      }
    }

    companies = deduplicateCompanies(companies);
    const extractedCompanyCount = companies.length;
    companies = companies.filter(isPlausibleCompanyCandidate);
    if (this.searchProviders.length && companies.length) {
      const enrichmentQueries = generateCompanyEnrichmentQueries(companies, countryPlugin.config);
      const enrichment = await enrichCompaniesFromSearch({
        companies,
        queries: enrichmentQueries,
        providers: this.searchProviders,
        country: countryPlugin.config,
        pageFetcher,
        productVocabulary: extractionVocabulary,
        hsCodes,
        evidenceOrigin: this.evidenceOrigin,
        budget,
        maxQueries: Math.min(12, this.maxSearchQueries)
      });
      companies = enrichment.companies;
      warnings.push(...enrichment.warnings);
      acquisitionEvidence.push(...enrichment.evidenceRecords);
      searchObservations.push(...enrichment.searchObservations);
      queryPlan.push(...enrichment.queryPlan);
      queryExecutions.push(...enrichment.queryExecutions);
      successfulSearchCalls += enrichment.queryExecutions.filter(({ status }) => status === 'succeeded').length;
      searchQueries = [...searchQueries, ...enrichmentQueries.map(({ candidateRefs, ...query }) => query)];
    }
    companies = deduplicateCompanies(companies).filter(isPlausibleCompanyCandidate);
    companies = assignCompanyIds(companies.map((company) =>
      finalizeCompany(company.fromCache ? rescopeCompanyTrade(company, scopeContext) : company, scopeContext)), indexedCompanies, warnings);
    const scoredLeads = companies.map((company) => {
      const companyHasTradeData = Boolean(company.tradeDataStatus);
      const tradeDataStatus = company.tradeDataStatus
        || (tradeData.status === 'unavailable' ? 'unavailable' : 'unknown');
      const evidence = {
        ...(company.evidence || {}),
        importActivity: companyHasTradeData ? Boolean(company.importActivity) : false,
        shipmentCount: companyHasTradeData ? company.shipmentCount ?? null : null,
        lastImportDate: companyHasTradeData ? company.lastImportDate || null : null,
        tradeDataStatus
      };
      return {
        id: crypto.randomUUID(),
        companyId: company.id,
        evidenceRecordIds: company.evidenceRecordIds,
        scopeAssessment: company.scopeAssessment,
        qualificationTier: company.qualificationTier,
        evidence,
        ...scoreLead(evidence),
        sources: company.sources,
        tradeData: {
          status: tradeDataStatus,
          shipmentCount: companyHasTradeData ? company.shipmentCount ?? null : null,
          supplierCount: companyHasTradeData ? company.supplierCount ?? null : null,
          lastImportDate: companyHasTradeData ? company.lastImportDate || null : null,
          evidenceIds: company.evidenceIds || []
        },
        reviewStatus: 'pending',
        reviewedAt: null,
        reviewedBy: null
      };
    });
    const leads = scoredLeads;
    const companyRecords = companies.map(({ evidence, evidenceRecords, legacyTradeEvidence, legacyTradeLinks, ...company }) => company);
    const candidateTierCounts = { verified: 0, probable: 0, exploratory: 0 };
    for (const company of companies) candidateTierCounts[company.qualificationTier] += 1;

    const acquisitionFailed = warnings.some((warning) => ['SEARCH_PROVIDER_ERROR', 'TRADE_DATA_PROVIDER_ERROR'].includes(warning.code));
    const classificationIncomplete = warnings.some((warning) => [
      'HS_CANDIDATE_UNAVAILABLE',
      'COUNTRY_HS_MAPPING_UNAVAILABLE',
      'COUNTRY_HS_MAPPING_UNVERIFIED'
    ].includes(warning.code));
    const hasAcquisitionProvider = Boolean(this.searchProviders.length || this.dataProviders.length || reusedCompanyCount);
    const modelMode = modelModes.size > 1 ? 'mixed' : ([...modelModes][0] || null);
    const resultGaps = warnings.filter(({ code }) => code !== 'COMPANY_ENRICHMENT_IDENTITY_UNRESOLVED');
    const budgetUsage = { ...budget.snapshot(), ...pageScheduler.snapshot() };
    for (const reason of budgetUsage.reasons) resultGaps.push({ code: reason.toUpperCase(), message: budgetMessage(reason) });
    const liveTradeSucceeded = tradeData.providerRuns.some(({ status, sourceType }) =>
      status === 'success' && ['api', 'csv'].includes(sourceType));
    const tradeProviderFailed = tradeData.providerRuns.some(({ status, reason }) =>
      status !== 'success' && reason !== 'TRADE_DATA_PROVIDER_NOT_CONFIGURED');
    const tradePagingIncomplete = tradeData.providerRuns.some(({ status, hasMore, total, resultCount }) =>
      status === 'success' && (hasMore || (resultCount === 0 && total > 0)));
    if (tradeProviderFailed && !tradeData.warnings.length) {
      resultGaps.push({ code: 'TRADE_DATA_PROVIDER_UNAVAILABLE', message: '贸易数据服务未返回可用结果。' });
    }
    if (tradePagingIncomplete) {
      resultGaps.push({ code: 'TRADE_DATA_RESULTS_INCOMPLETE', message: '本次未能取得全部可用的贸易数据记录。' });
    }
    if (tradeData.invalidRecordCount) {
      resultGaps.push({ code: 'TRADE_DATA_RECORDS_INVALID', message: '贸易数据包含无法识别的记录。' });
    }
    const retrievalIncomplete = budgetUsage.reasons.length > 0 || tradeProviderFailed || tradePagingIncomplete || tradeData.invalidRecordCount > 0 || warnings.some(({ code }) => [
      'SEARCH_NO_QUERIES', 'SEARCH_PROVIDER_ERROR', 'COMPANY_PAGE_FETCH_ERROR', 'COMPANY_ENRICHMENT_FETCH_ERROR'
    ].includes(code));
    let resultStatus = 'unavailable';
    if (leads.length) resultStatus = resultGaps.length ? 'partial' : 'complete';
    else if ((successfulSearchCalls || liveTradeSucceeded) && !retrievalIncomplete) resultStatus = 'empty';

    const reasons = modelModes.has('local_fallback')
      ? [...resultGaps, { code: 'MODEL_LOCAL_FALLBACK', message: '远程模型调用未能提供可用响应，已使用本地规则。' }]
      : resultGaps;
    const hsEvidence = [...globalHsClassification.evidence, ...countryHsResolution.evidence];
    const dataset = this.hsRepository?.getDatasetMetadata?.(countryPlugin.config.country);
    const hsRecords = hsEvidence.map((legacy) => {
      if (legacy.type === 'manual') return adaptHsEvidence(legacy, { origin: 'user' });
      const fromSeed = dataset?.datasetType === 'seed_reference' && dataset.source === legacy.source;
      const origin = fromSeed || this.evidenceOrigin === 'fixture' ? 'fixture' : null;
      return adaptHsEvidence(legacy, { origin, retrievedAt: null });
    });
    const hsLinks = hsEvidence.map((legacy, index) => evidenceLink(legacy, hsRecords[index]));
    const evidenceRecords = mergeEvidenceRecords(
      hsRecords.filter(Boolean), scopeContext.hsMappingEvidenceRecords, tradeData.evidenceRecords, acquisitionEvidence,
      ...companies.map((company) => company.evidenceRecords)
    );
    const { legacyTradeEvidence, legacyTradeLinks } = mergeLegacyTradeHistory({
      legacyTradeEvidence: tradeData.evidence, legacyTradeLinks: tradeData.evidenceLinks
    }, ...companies);
    const run = {
      id: crypto.randomUUID(),
      ...(marketContext && { marketContext }),
      status: hasAcquisitionProvider && ((!acquisitionFailed && !budgetUsage.reasons.length) || leads.length)
        && !classificationIncomplete ? 'completed' : 'partial',
      modelMode,
      resultStatus,
      reasons,
      evidenceRecords,
      evidenceLinks: { hs: hsLinks, trade: legacyTradeLinks },
      requestedAt,
      completedAt: new Date().toISOString(),
      country: countryPlugin.config,
      product: {
        ...productConcept,
        vocabulary,
        hsCandidates: globalCandidates.map((candidate) => linkHsCandidate(candidate, hsLinks))
      },
      hsResolution: {
        ...countryHsResolution,
        globalHsCandidates: (countryHsResolution.globalHsCandidates || []).map((candidate) => linkHsCandidate(candidate, hsLinks)),
        countryHsCandidates: (countryHsResolution.countryHsCandidates || []).map((candidate) => linkHsCandidate(candidate, hsLinks))
      },
      hsEvidence,
      hsCodes: hsCodes.map((item) => ({
        ...linkHsCandidate(item, hsLinks),
        globalHsCode: linkHsCandidate(item.globalHsCode, hsLinks),
        countryHsCode: linkHsCandidate(item.countryHsCode, hsLinks)
      })),
      tradeData: {
        status: tradeData.status,
        reason: tradeData.reason,
        importers: tradeData.importers,
        evidence: legacyTradeEvidence,
        observations: companies.filter(({ fromCache }) => fromCache).reduce((observations, company) =>
          mergeTradeObservations(observations, company.tradeObservations), tradeData.observations || []),
        providerRuns: tradeData.providerRuns,
        invalidRecordCount: tradeData.invalidRecordCount
      },
      searchQueries,
      queryPlan,
      queryExecutions,
      budgetUsage,
      searchObservations,
      companies: companyRecords,
      leads,
      reusedCompanyCount,
      candidateTierCounts,
      filteredLeadCount: Math.max(0, extractedCompanyCount - companies.length),
      warnings
    };

    if (this.companyIndex) {
      await this.companyIndex.upsert(companies, {
        country: countryPlugin.config.name,
        countryCode: countryPlugin.config.country,
        evidenceOrigin: this.evidenceOrigin,
        productTerms: Object.values(vocabulary).flat(),
        hsCodes: hsCodes.flatMap((item) => [item.globalHsCode?.code, item.countryHsCode?.code]).filter(Boolean)
      });
    }
    await this.repository.saveRun(run);
    return run;
  }
}

function budgetMessage(reason) {
  return { search_budget_exhausted: '部分搜索因本次发现的搜索额度用尽而跳过。',
    page_budget_exhausted: '部分网页因本次发现的抓取额度用尽而跳过。',
    deadline_exceeded: '本次发现达到主动执行期限。', cancelled: '本次发现已取消。' }[reason];
}

function trustedTariffScope(providerMappings, repository, country, origin) {
  const hsMappings = [];
  const hsMappingEvidenceRecords = [];
  if (!origin) return { hsMappings, hsMappingEvidenceRecords };
  // A local fixture can model a documented tariff source. Bundled seed and bare candidate codes are never used here.
  const repositoryMappings = origin === 'fixture' ? repository?.getCountryRecords?.(country) || [] : [];
  const seen = new Set();
  for (const mapping of [...providerMappings, ...repositoryMappings]) {
    const sourceUrl = safeEvidenceUrl(mapping.sourceUrl);
    const code = mapping.countryHsCode;
    const productDescription = mapping.description;
    if (!mapping.authoritative || mapping.datasetType === 'seed_reference' || !sourceUrl || !code || !productDescription
      || !mapping.source || ['user_input', 'country_hs_provider'].includes(mapping.source)) continue;
    const key = JSON.stringify([code, productDescription, sourceUrl]);
    if (seen.has(key)) continue;
    seen.add(key);
    const record = createEvidence({ sourceType: 'hs_tariff_database', sourceUrl, title: mapping.source,
      excerpt: code + ' · ' + productDescription, origin, provider: mapping.source, sourceRecordId: mapping.sourceRecordId,
      retrievedAt: isEvidenceDate(mapping.retrievedAt) ? mapping.retrievedAt : null,
      publishedAt: isEvidenceDate(mapping.publishedAt) ? mapping.publishedAt : null });
    hsMappings.push({ code, productDescription, evidenceIds: [record.id] });
    hsMappingEvidenceRecords.push(record);
  }
  return { hsMappings, hsMappingEvidenceRecords };
}

function prepareIndexedCompany(record, context) {
  const company = isolateIndexedCompany(record, context.evidenceOrigin);
  if (!company) return null;
  const ids = new Set((company.evidenceRecords || []).map(({ id }) => id));
  const backed = (company.facts || []).filter(({ status, evidenceIds }) =>
    status === 'supported' && evidenceIds?.some((id) => ids.has(id)));
  const values = (field) => backed.filter((fact) => fact.field === field).map(({ value }) => value);
  const scoped = rescopeCompanyTrade(company, context);
  const { product, country } = assessCompanyScope(scoped, context);
  const role = values('businessRole')[0] || values('companyType')[0]
    || (scoped.importActivity || (country.relation === 'importer_country' && product.status === 'matched') ? 'importer' : null);
  return { ...scoped, fromCache: true, scopeAssessment: undefined, qualificationTier: undefined,
    companyType: role || (ids.size ? 'unknown' : company.companyType), ...scoringContacts(company.contacts || [], ids),
    productKeywords: values('productMention'), hsCodes: values('tradeHsCode'),
    evidence: { ...company.evidence, companyType: role || 'unknown', countryMatch: false, countryHint: country.status === 'matched'
        || country.reasonCodes.includes('COUNTRY_OFFICE_ACTIVITY_UNKNOWN'),
      productHint: false, productRelevance: product.status === 'matched' ? 0.7 : 0, hsCodeRelevance: 0,
      importActivity: scoped.importActivity, shipmentCount: scoped.shipmentCount, lastImportDate: scoped.lastImportDate } };
}

function finalizeCompany(company, context) {
  const prepared = { ...company, ...mergeCompanyEvidence(company) };
  prepared.facts = restoreEquivalentCountryFacts(prepared.facts, context.country);
  const scopeAssessment = assessCompanyScope(prepared, context);
  const productMatched = scopeAssessment.product.status === 'matched';
  const matchingHs = productMatched && scopeAssessment.product.reasonCodes.includes('TRADE_HS_SCOPE_MATCH');
  const currentHsConfidence = matchingHs ? Math.max(0, ...prepared.facts.filter(({ field, evidenceIds }) =>
    field === 'tradeHsCode' && evidenceIds.some((id) => scopeAssessment.product.evidenceIds.includes(id)))
    .map(({ value }) => context.hsConfidence.get(value) || 0)) : 0;
  const evidence = {
    ...prepared.evidence,
    countryHint: Boolean(prepared.evidence?.countryHint || prepared.evidence?.countryMatch),
    productHint: Boolean(prepared.evidence?.productHint || prepared.evidence?.productRelevance || prepared.evidence?.hsCodeRelevance),
    countryMatch: scopeAssessment.country.status === 'matched',
    productRelevance: productMatched ? prepared.evidence?.productRelevance || 0.7 : 0,
    hsCodeRelevance: matchingHs ? currentHsConfidence || 0.7 : 0,
    companyType: prepared.fromCache && !prepared.evidenceRecords.length ? 'unknown' : prepared.evidence?.companyType,
    contacts: scoringContacts(prepared.contacts, new Set(prepared.evidenceRecords.filter((record) =>
      context.evidenceOrigin !== 'live' || record.origin !== 'fixture').map(({ id }) => id)))
  };
  const scopeEvidenceIds = new Set(Object.values({ identity: scopeAssessment.identity, country: scopeAssessment.country,
    product: scopeAssessment.product }).flatMap(({ evidenceIds }) => evidenceIds));
  const evidenceRecords = mergeEvidenceRecords(prepared.evidenceRecords,
    context.hsMappingEvidenceRecords.filter(({ id }) => scopeEvidenceIds.has(id)));
  const headquarters = prepared.facts.filter(({ field }) => field === 'country');
  const result = { ...prepared, evidence, scopeAssessment, identityProfile: companyIdentityProfile(prepared),
    country: headquarters.some(({ status }) => status === 'conflicting') ? ''
      : selectedFactValue(headquarters, 'country') || (prepared.tradeDataStatus ? prepared.country : ''),
    city: selectedFactValue(prepared.facts, 'city'), address: selectedFactValue(prepared.facts, 'address'),
    evidenceRecords, evidenceRecordIds: evidenceRecords.map(({ id }) => id) };
  return { ...result, qualificationTier: qualificationTierForCompany(result) };
}

function selectedFactValue(facts, field) {
  const values = facts.filter((fact) => fact.field === field);
  return values.some(({ status }) => status === 'conflicting') ? ''
    : values.find(({ status }) => status === 'supported')?.value || '';
}

function restoreEquivalentCountryFacts(facts, target) {
  const locations = facts.filter(({ field, status }) => field === 'country' && ['conflicting', 'supported'].includes(status));
  if (locations.length < 2 || new Set(locations.map(({ value }) => countryKey(value, target))).size !== 1) return facts;
  return facts.map((fact) => locations.includes(fact) ? { ...fact, status: 'supported' } : fact);
}

function scoringContacts(contacts, verifiedIds) {
  const observed = contacts.filter(({ status, evidenceIds }) => status === 'observed'
    && evidenceIds.some((id) => verifiedIds.has(id)));
  const values = (type) => observed.filter((item) => item.type === type).map(({ value }) => value);
  return { email: values('email'), phone: values('phone'), whatsapp: values('whatsapp'), linkedin: values('linkedin')[0] || null };
}

function assignCompanyIds(companies, indexed, warnings) {
  const seen = new Set();
  const bases = new Map();
  const oldIdClaims = new Map();
  const matchedOldIds = companies.map((company) => {
    const ids = [...new Set(indexed.filter((prior) => prior.id && matchCompanyIdentity(prior, company).decision === 'same')
      .map(({ id }) => id))].sort();
    for (const id of ids) oldIdClaims.set(id, (oldIdClaims.get(id) || 0) + 1);
    return ids;
  });
  for (const company of companies) {
    const id = createCompanyId(company);
    bases.set(id, (bases.get(id) || 0) + 1);
  }
  return companies.flatMap((company, index) => {
    const base = createCompanyId(company);
    const historical = matchedOldIds[index].find((id) => oldIdClaims.get(id) === 1 && !seen.has(id));
    const generated = bases.get(base) > 1 ? hashCompanyKey(JSON.stringify([base, companyDisambiguator(company)])) : base;
    const id = historical || generated;
    if (seen.has(id)) {
      warnings.push({ code: 'COMPANY_IDENTITY_UNRESOLVED', companyName: company.companyName,
        message: 'Available source information cannot distinguish this candidate from another candidate.' });
      return [];
    }
    seen.add(id);
    return [{ ...company, id }];
  });
}
