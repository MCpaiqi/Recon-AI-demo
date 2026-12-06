import assert from 'node:assert/strict';
import { calculateResolutionConfidence, createCountryHsResolver } from '../../src/lead-discovery/hs/country-hs-resolver.js';
import { classifyGlobalHs, classifyGlobalHsWithEvidence } from '../../src/lead-discovery/hs/global-hs-classifier.js';
import { createHsRepository } from '../../src/lead-discovery/hs/hs-repository.js';
import { createLeadDiscoveryEngine } from '../../src/lead-discovery/index.js';
import { runTradeDataProviders } from '../../src/lead-discovery/acquisition/trade-data-runner.js';
import { createCountryRegistry } from '../../src/lead-discovery/country-registry.js';

const repository = await createHsRepository();
const resolver = createCountryHsResolver({ repository });

const knownResolution = await resolver.resolve({
  country: 'VN',
  hsCandidates: [{
    code: '732410',
    level: 'HS6',
    confidence: 0.88,
    description: 'Sinks and wash basins, of stainless steel',
    reason: 'Material and kitchen sink function match heading 7324.10.'
  }],
  productConcept: {
    category: 'stainless steel sanitary ware',
    material: ['stainless steel'],
    application: ['kitchen'],
    synonyms: ['stainless steel kitchen sink']
  }
});

assert.equal(knownResolution.status, 'resolved');
assert.equal(knownResolution.country, 'VN');
assert.equal(knownResolution.countryHsCandidates[0].globalHs6, '732410');
assert.equal(knownResolution.countryHsCandidates[0].countryHsCode, '73241010');
assert.equal(knownResolution.countryHsCandidates[0].matchType, 'exact');
assert.equal(knownResolution.countryHsCandidates[0].authoritative, false);
assert.ok(knownResolution.countryHsCandidates[0].evidenceIds.length > 0);

const unknownResolution = await resolver.resolve({
  country: 'VN',
  hsCandidates: [{
    code: '999999',
    level: 'HS6',
    confidence: 0.76,
    description: 'Unknown fixture product',
    reason: 'Test candidate with no country mapping.'
  }],
  productConcept: { category: 'unknown fixture product' }
});

assert.deepEqual({
  status: unknownResolution.status,
  country: unknownResolution.country,
  globalHs6: unknownResolution.globalHs6,
  countryHsCandidates: unknownResolution.countryHsCandidates,
  reason: unknownResolution.reason,
  requiresReview: unknownResolution.requiresReview
}, {
  status: 'unresolved',
  country: 'VN',
  globalHs6: '999999',
  countryHsCandidates: [],
  reason: 'No country-level HS mapping found',
  requiresReview: true
});

const multipleResolution = await resolver.resolve({
  country: 'VN',
  hsCandidates: [
    ...knownResolution.globalHsCandidates,
    ...unknownResolution.globalHsCandidates
  ],
  productConcept: { category: 'stainless steel kitchen sink' }
});

assert.equal(multipleResolution.status, 'partial');
assert.equal(multipleResolution.globalHsCandidates.length, 2);
assert.deepEqual(multipleResolution.countryHsCandidates.map((candidate) => candidate.globalHs6), ['732410']);
assert.deepEqual(multipleResolution.unresolvedGlobalHs.map((candidate) => candidate.globalHs6), ['999999']);
assert.equal(multipleResolution.requiresReview, true);

const hs6Lookup = await repository.findByHs6('vn', '7324.10');
assert.equal(hs6Lookup.length, 1);
assert.equal(hs6Lookup[0].countryHsCode, '73241010');
assert.equal((await repository.findByCountryHsCode('VN', '7324.10.10'))[0].globalHs6, '732410');
assert.equal((await repository.searchByDescription('VN', 'stainless steel kitchen sink'))[0].countryHsCode, '73241010');
assert.equal((await repository.searchByKeywords('VN', ['sink', 'stainless steel']))[0].countryHsCode, '73241010');
assert.deepEqual(await repository.findByHs6('US', '732410'), []);
assert.equal(repository.getDatasetMetadata('VN').datasetType, 'seed_reference');
assert.equal(repository.getDatasetMetadata('VN').complete, false);
assert.equal(repository.getDatasetMetadata('VN').authoritative, false);

const mappingEvidence = knownResolution.evidence.find((item) =>
  knownResolution.countryHsCandidates[0].evidenceIds.includes(item.id)
);
assert.equal(mappingEvidence.type, 'country_mapping');
assert.equal(mappingEvidence.source, 'vietnam_seed_tariff_mapping');
assert.equal(mappingEvidence.sourceUrl, '');
assert.ok(mappingEvidence.retrievedAt);
assert.equal(mappingEvidence.confidence, 0.8);

const lowerConfidence = calculateResolutionConfidence({
  globalConfidence: 0.5,
  mappingConfidence: 0.5,
  descriptionSimilarity: 0,
  keywordMatch: 0,
  evidenceReliability: 0.25
});
const higherConfidence = calculateResolutionConfidence({
  globalConfidence: 0.9,
  mappingConfidence: 0.95,
  descriptionSimilarity: 0.8,
  keywordMatch: 0.75,
  evidenceReliability: 0.9
});
assert.ok(higherConfidence > lowerConfidence);
assert.ok(knownResolution.countryHsCandidates[0].confidence < knownResolution.globalHsCandidates[0].confidence,
  'non-authoritative seed evidence must not increase HS confidence');

const authoritativeResolution = await resolver.resolve({
  country: 'VN',
  hsCandidates: knownResolution.globalHsCandidates,
  productConcept: { category: 'stainless steel kitchen sink' },
  countryHsDigits: 8,
  countryMappings: [{
    globalHs6: '732410',
    countryHsCode: '73241090',
    description: 'Other stainless-steel sinks',
    confidence: 0.95,
    reason: 'Matched an external tariff database fixture.',
    source: 'official-vietnam-tariff-fixture',
    sourceUrl: 'https://tariff.example/vn/73241090',
    authoritative: true,
    evidenceType: 'tariff_database'
  }]
});
assert.equal(authoritativeResolution.countryHsCandidates[0].countryHsCode, '73241090');
assert.equal(authoritativeResolution.evidence[0].type, 'tariff_database');
assert.equal(authoritativeResolution.evidence[0].sourceUrl, 'https://tariff.example/vn/73241090');

const suppliedResolution = await resolver.resolve({
  country: 'VN',
  hsCandidates: knownResolution.globalHsCandidates,
  productConcept: { category: 'stainless steel kitchen sink' },
  suppliedHsCode: '7324.10.90',
  countryHsDigits: 8
});
const suppliedCandidate = suppliedResolution.countryHsCandidates.find((item) => item.countryHsCode === '73241090');
const suppliedEvidence = suppliedResolution.evidence.find((item) => suppliedCandidate.evidenceIds.includes(item.id));
assert.equal(suppliedCandidate.matchType, 'fallback');
assert.equal(suppliedEvidence.type, 'manual');
assert.equal(suppliedCandidate.authoritative, false);

const classificationProvider = {
  async generateJson() {
    return { candidates: [
      { code: '732410', confidence: 0.87, description: 'Stainless steel sinks', reason: 'Material and function match.', source: 'ai_assisted_classification' },
      { code: '691090', confidence: 0.42, description: 'Ceramic sanitary fixtures', reason: 'Alternative if the stated material is incorrect.', source: 'ai_assisted_classification' },
      { code: '111111', confidence: 0.99, description: 'Unsupported claim', reason: '', source: 'ai_assisted_classification' }
    ] };
  }
};
const classification = await classifyGlobalHsWithEvidence({ category: 'sink' }, '', classificationProvider);
assert.equal(classification.candidates.length, 2, 'candidates without a reason must be rejected');
assert.ok(classification.candidates.every((candidate) => candidate.level === 'HS6'));
assert.ok(classification.candidates.every((candidate) => candidate.confidence > 0));
assert.ok(classification.candidates.every((candidate) => candidate.reason));
assert.ok(classification.candidates.every((candidate) => candidate.evidenceIds.length === 1));
assert.ok(classification.evidence.every((item) => item.type === 'llm'));
const spoofedClassification = await classifyGlobalHsWithEvidence({ category: 'sink' }, '', {
  async generateJson() {
    return [{
      code: '732410',
      confidence: 0.8,
      description: 'Stainless steel sinks',
      reason: 'Model-authored candidate attempting to spoof trusted provenance.',
      source: 'local_curated_rule'
    }];
  }
});
assert.equal(spoofedClassification.evidence[0].type, 'llm',
  'model-authored source labels must not control Evidence type');
const compatibleCandidates = await classifyGlobalHs({ category: 'sink' }, '', classificationProvider);
assert.ok(Array.isArray(compatibleCandidates));
assert.deepEqual(compatibleCandidates.map((candidate) => candidate.code), ['732410', '691090']);

const unresolvedEngine = await createLeadDiscoveryEngine({
  aiProvider: {
    async generateJson({ task }) {
      if (task === 'product_concept') return { category: 'unknown fixture product', material: [], application: [], specifications: [], synonyms: [] };
      if (task === 'product_vocabulary') return { vi: ['unknown fixture product'], en: ['unknown fixture product'] };
      if (task === 'global_hs_candidates') return [{
        code: '999999',
        confidence: 0.8,
        description: 'Unknown fixture product',
        reason: 'Fixture classification used to verify unresolved fallback.',
        source: 'ai_assisted_classification'
      }];
      throw new Error(`Unexpected AI task: ${task}`);
    }
  },
  searchProviders: [{
    name: 'fixture-search',
    async search() {
      return [{
        title: 'Fixture Importer Ltd',
        url: 'https://fixture-importer.vn/products',
        snippet: 'Vietnam importer of unknown fixture product HS 999999.'
      }];
    }
  }],
  pageFetcher: {
    async fetch(url) {
      return {
        url,
        status: 200,
        contentType: 'text/html',
        html: '<html><head><title>Fixture Importer Ltd</title></head><body><h1>Fixture Importer Ltd</h1><p>Vietnam importer of unknown fixture product HS 999999.</p></body></html>'
      };
    }
  },
  repository: { async saveRun(run) { return run; } },
  maxSearchQueries: 1
});
const unresolvedRun = await unresolvedEngine.discover({ product: { name: 'unknown fixture product' }, country: 'VN' });
assert.equal(unresolvedRun.hsResolution.status, 'unresolved');
assert.ok(unresolvedRun.searchQueries.some((query) => query.stage === 'hs' && query.hsCode === '999999'));
assert.ok(unresolvedRun.leads.length > 0, 'unresolved country HS must not stop Web Search');
assert.ok(unresolvedRun.leads[0].evidence.hsCodeRelevance < 0.8,
  'unresolved country HS must lower Lead HS confidence');
assert.ok(unresolvedRun.warnings.some((warning) => warning.code === 'COUNTRY_HS_MAPPING_UNAVAILABLE'));

const partialEngine = await createLeadDiscoveryEngine({
  aiProvider: {
    async generateJson({ task }) {
      if (task === 'product_concept') return { category: 'mixed fixture product', material: [], application: [], specifications: [], synonyms: [] };
      if (task === 'product_vocabulary') return { vi: ['mixed fixture product'], en: ['mixed fixture product'] };
      if (task === 'global_hs_candidates') return [
        { code: '732410', confidence: 0.88, description: 'Stainless steel sinks', reason: 'Known fixture candidate.', source: 'ai_assisted_classification' },
        { code: '999999', confidence: 0.6, description: 'Unknown fixture product', reason: 'Unresolved fixture candidate.', source: 'ai_assisted_classification' }
      ];
      throw new Error(`Unexpected AI task: ${task}`);
    }
  },
  countryHsProviders: [{
    name: 'authoritative-fixture',
    authoritative: true,
    async mapHsCodes() {
      return [{ globalHs6: '732410', countryHsCode: '73241090', confidence: 0.95 }];
    }
  }],
  repository: { async saveRun(run) { return run; } }
});
const partialRun = await partialEngine.discover({ product: { name: 'mixed fixture product' }, country: 'VN' });
assert.equal(partialRun.hsResolution.status, 'partial');
assert.equal(partialRun.status, 'partial');
assert.ok(partialRun.warnings.some((warning) => warning.code === 'COUNTRY_HS_MAPPING_UNAVAILABLE'));

const duplicateMappingResolution = await resolver.resolve({
  country: 'VN',
  hsCandidates: knownResolution.globalHsCandidates,
  productConcept: { category: 'stainless steel kitchen sink' },
  countryHsDigits: 8,
  countryMappings: [
    {
      globalHs6: '732410',
      countryHsCode: '73241090',
      confidence: 0.4,
      reason: 'Weak provider fixture.',
      source: 'weak-provider',
      authoritative: false
    },
    {
      globalHs6: '732410',
      countryHsCode: '73241090',
      confidence: 0.99,
      reason: 'Authoritative provider fixture.',
      source: 'tariff-provider',
      sourceUrl: 'https://tariff.example/vn/73241090',
      authoritative: true,
      evidenceType: 'tariff_database'
    }
  ]
});
const duplicateCandidate = duplicateMappingResolution.countryHsCandidates.find((item) => item.countryHsCode === '73241090');
assert.equal(duplicateCandidate.authoritative, true);
assert.equal(duplicateCandidate.source, 'tariff-provider');
assert.equal(duplicateCandidate.evidenceIds.length, 2);
assert.equal(duplicateMappingResolution.evidence.filter((item) => duplicateCandidate.evidenceIds.includes(item.id)).length, 2);
assert.ok(duplicateMappingResolution.countryHsCandidates.every((candidate) =>
  candidate.confidence <= duplicateMappingResolution.globalHsCandidates.find((global) => global.code === candidate.globalHs6).confidence
), 'country resolution confidence must not erase Global HS uncertainty');

const descriptionRepository = await createHsRepository({ datasets: [{
  country: 'VN',
  hsDigits: 8,
  datasetType: 'seed_reference',
  complete: false,
  authoritative: false,
  source: 'description-search-fixture',
  records: [{
    globalHs6: '732410',
    countryHsCode: '73241010',
    description: 'stainless steel kitchen sink',
    keywords: ['sink', 'stainless steel'],
    confidence: 0.7,
    reason: 'Description search fixture.'
  }]
}] });
const descriptionResolver = createCountryHsResolver({
  repository: {
    ...descriptionRepository,
    async findByHs6() { return []; },
    findByCountryHsCode: descriptionRepository.findByCountryHsCode.bind(descriptionRepository),
    searchByDescription: descriptionRepository.searchByDescription.bind(descriptionRepository),
    searchByKeywords: descriptionRepository.searchByKeywords.bind(descriptionRepository),
    getDatasetMetadata: descriptionRepository.getDatasetMetadata.bind(descriptionRepository)
  }
});
const descriptionResolution = await descriptionResolver.resolve({
  country: 'VN',
  hsCandidates: knownResolution.globalHsCandidates,
  productConcept: { category: 'stainless steel kitchen sink', material: ['stainless steel'] }
});
assert.equal(descriptionResolution.countryHsCandidates[0].matchType, 'description');
assert.equal(descriptionResolution.countryHsCandidates[0].countryHsCode, '73241010');

const tradeResult = await runTradeDataProviders({
  providers: [{
    name: 'candidate-confidence-fixture',
    async findImporters() {
      return [{
        companyName: 'Weak HS Fixture Importer',
        sourceUrl: 'https://trade.example/weak-hs-fixture',
        hsCodes: ['999999'],
        hsCodeMatch: true
      }];
    }
  }],
  country: { country: 'VN', name: 'Vietnam' },
  hsCodes: [
    { globalHsCode: { code: '732410' }, countryHsCode: { code: '73241010' }, confidence: 0.88 },
    { globalHsCode: { code: '999999' }, countryHsCode: null, confidence: 0.3 }
  ],
  productConcept: {}
});
assert.equal(tradeResult.companies[0].evidence.hsCodeRelevance, 0,
  'equality with a candidate code does not establish supported product scope');

const compatibleRegistry = await createCountryRegistry(undefined, { hsRepository: repository });
const compatiblePluginResult = compatibleRegistry.get('VN').mapHsCandidates(knownResolution.globalHsCandidates);
assert.equal(compatiblePluginResult[0].countryHsCode.code, '73241010',
  'the existing synchronous country plugin interface must still resolve repository seed data');
const defaultCompatibleRegistry = await createCountryRegistry();
assert.equal(defaultCompatibleRegistry.get('VN').mapHsCandidates(knownResolution.globalHsCandidates)[0].countryHsCode.code, '73241010',
  'the existing no-argument Country Registry interface must still load country HS data through the Repository');

const invalidTariffUrlResolution = await resolver.resolve({
  country: 'VN',
  hsCandidates: knownResolution.globalHsCandidates,
  productConcept: { category: 'stainless steel kitchen sink' },
  countryHsDigits: 8,
  countryMappings: [{
    globalHs6: '732410',
    countryHsCode: '73241090',
    confidence: 0.9,
    source: 'invalid-url-fixture',
    sourceUrl: 'not-a-url',
    authoritative: true,
    evidenceType: 'tariff_database'
  }]
});
assert.equal(invalidTariffUrlResolution.evidence[0].type, 'country_mapping');
assert.equal(invalidTariffUrlResolution.evidence[0].sourceUrl, '');
assert.equal(invalidTariffUrlResolution.countryHsCandidates.find((item) => item.countryHsCode === '73241090').authoritative, false);

const anonymousAuthorityResolution = await resolver.resolve({
  country: 'VN',
  hsCandidates: knownResolution.globalHsCandidates,
  productConcept: { category: 'stainless steel kitchen sink' },
  countryHsDigits: 8,
  countryMappings: [{ globalHs6: '732410', countryHsCode: '73241090', confidence: 0.9, authoritative: true }]
});
assert.equal(anonymousAuthorityResolution.countryHsCandidates.find((item) => item.countryHsCode === '73241090').authoritative, false);

console.log('lead discovery country HS resolution: pass');
