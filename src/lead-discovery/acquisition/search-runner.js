import { createEvidence, isEvidenceDate, safeEvidenceUrl } from '../../evidence/evidence-record.js';
import { isRunStop, waitForSignal } from '../../providers/operation-context.js';

export async function runSearchQueries({ queries, providers, country, maxQueries = 12, resultsPerQuery = 10, evidenceOrigin, budget, phase = 'initial', trackSearchTransport = false, bypassCache = false }) {
  const discoveredAt = new Date().toISOString();
  const resultsByDocument = new Map();
  const warnings = [];
  const queryPlan = queries.map((query, index) => ({ ...query, id: phase + ':' + (index + 1), phase, purpose: query.stage }));
  const selectedQueries = selectBalancedQueries(queryPlan, maxQueries);
  const selected = new Set(selectedQueries);
  const queryExecutions = [];
  const now = budget?.now || Date.now;
  const skipped = (query, provider, reason) => queryExecutions.push({
    queryId: query.id, phase, stage: query.stage, provider, attempt: 1, status: 'skipped',
    resultCount: null, reason, errorCode: null, httpStatus: null, startedAt: null, completedAt: null, durationMs: null
  });
  let successfulCalls = 0;

  for (const query of selectedQueries) {
    if (!providers.length) skipped(query, null, 'provider_not_configured');
    for (const provider of providers) {
      const name = providerName(provider);
      const deferred = trackSearchTransport && provider.tracksSearchTransport;
      const stopped = deferred ? budget?.checkRemaining('search') : budget?.tryConsume('search');
      if (stopped) {
        skipped(query, name, budget.noteStop(stopped));
        continue;
      }
      const start = now();
      const recordFailure = (error) => warnings.push({
        code: 'SEARCH_PROVIDER_ERROR',
        provider: name,
        query: query.query,
        providerErrorCode: safeErrorCode(error?.code),
        capabilityState: error?.capabilityState || 'error',
        httpStatus: error?.httpStatus ?? providerHttpStatus,
        message: 'Search Provider returned an error.'
      });
      let providerResultCount = null;
      let providerHttpStatus = null;
      let diagnostic = null;
      let transportStarted = !deferred;
      const finish = (status, resultCount, error) => {
        const end = now();
        queryExecutions.push({ queryId: query.id, phase, stage: query.stage, provider: name, attempt: 1, status, resultCount,
          reason: error ? (status === 'failed' ? (isRunStop(error) ? error.code : 'provider_error') : 'provider_warning') : null,
          errorCode: safeErrorCode(error?.code), httpStatus: error?.httpStatus ?? providerHttpStatus,
          startedAt: new Date(start).toISOString(), completedAt: new Date(end).toISOString(), durationMs: Math.max(0, end - start),
          ...(trackSearchTransport ? { transportStarted } : {}) });
      };
      try {
        const invoke = () => provider.search(query.query, {
          country: country.country,
          language: query.language,
          stage: query.stage,
          limit: resultsPerQuery,
          ...(bypassCache ? { bypassCache: true } : {}),
          ...budget?.context,
          ...(deferred ? { beforeSearchRequest() {
            const reason = budget?.tryConsume('search');
            if (!reason) transportStarted = true;
            return reason;
          } } : {}),
          onWarning(error) { if (!incompleteSearch(diagnostic)) diagnostic = error; },
          onResultCount(count, httpStatus) {
            if (Number.isSafeInteger(count) && count >= 0) providerResultCount = count;
            if (Number.isInteger(httpStatus) && httpStatus >= 100 && httpStatus < 600) providerHttpStatus = httpStatus;
          }
        });
        const results = await (provider.honorsDiscoverySignal ? invoke() : waitForSignal(budget?.signal, invoke));
        if (!Array.isArray(results)) throw invalidResult('SEARCH_INVALID_RESPONSE');
        providerResultCount ??= results.length;
        const invalid = results.filter((raw) => !documentKey(raw?.url || raw?.link)).length;
        if (invalid && invalid === results.length) throw invalidResult('SEARCH_INVALID_RESULT');
        if (invalid && !incompleteSearch(diagnostic)) diagnostic = invalidResult('SEARCH_INVALID_RESULT');
        if (incompleteSearch(diagnostic)) recordFailure(diagnostic);
        const retrievedAt = new Date().toISOString();
        for (const raw of results.slice(0, resultsPerQuery)) {
          const link = raw?.url || raw?.link;
          const resultKey = documentKey(link);
          if (!resultKey) continue;
          const url = link.trim();
          const observedAt = isEvidenceDate(raw.retrievedAt) ? raw.retrievedAt : retrievedAt;
          const source = {
            sourceType: provider.sourceType || 'search_engine',
            sourceUrl: url,
            discoveredAt,
            retrievedAt: observedAt,
            provider: name,
            query: query.query,
            queryId: query.id,
            companyName: query.companyName || null,
            language: query.language,
            stage: query.stage,
            ...(raw.sourceRecordId ? { sourceRecordId: raw.sourceRecordId } : {})
          };
          const title = cleanText(raw.title);
          const snippet = cleanText(raw.snippet || raw.description);
          const sourceUrl = safeEvidenceUrl(url);
          const hit = {
            url, title, snippet, retrievedAt: observedAt,
            ...(Array.isArray(query.candidateRefs) ? { candidateRefs: query.candidateRefs } : {}),
            evidence: evidenceOrigin && sourceUrl ? createEvidence({
              sourceType: 'search_snippet', sourceUrl, title, excerpt: snippet,
              provider: source.provider, retrievedAt: observedAt, origin: evidenceOrigin,
              sourceRecordId: raw.sourceRecordId,
              publishedAt: isEvidenceDate(raw.publishedAt) ? raw.publishedAt : null,
              eventAt: isEvidenceDate(raw.eventAt) ? raw.eventAt : null
            }) : null
          };
          if (hit.evidence) source.evidenceRecordId = hit.evidence.id;
          const existing = resultsByDocument.get(resultKey);
          if (existing) {
            existing.sources.push(source);
            existing.hits.push(hit);
          } else resultsByDocument.set(resultKey, { title, url: resultKey, snippet, sources: [source], hits: [hit] });
        }
        successfulCalls += 1;
        finish('succeeded', providerResultCount, diagnostic);
      } catch (error) {
        if (deferred && !transportStarted && (isRunStop(error) || error?.code === 'search_budget_exhausted')) {
          skipped(query, name, error.code);
          continue;
        }
        if (budget?.stopReason() || isRunStop(error)) budget?.noteStop(budget.stopReason() || error.code);
        else recordFailure(error);
        finish('failed', providerResultCount, error);
      }
    }
  }
  for (const query of queryPlan) {
    if (selected.has(query)) continue;
    for (const name of providers.length ? providers.map(providerName) : [null]) skipped(query, name, 'stage_limit');
  }

  const results = [...resultsByDocument.values()];
  return { results, searchObservations: results.flatMap(({ sources }) => sources),
    queryPlan, queryExecutions, warnings, searchedQueries: selectedQueries.length, successfulCalls };
}

function providerName(provider) {
  return provider.name || provider.constructor?.name || 'search_provider';
}

function safeErrorCode(code) {
  return typeof code === 'string' && /^(?:[A-Z][A-Z0-9_]{0,79}|deadline_exceeded|cancelled)$/.test(code) ? code : null;
}

function invalidResult(code) {
  return Object.assign(new Error(code), { code });
}

function incompleteSearch(diagnostic) {
  return ['SEARCH_INVALID_RESULT', 'SERPAPI_INVALID_RESULT'].includes(diagnostic?.code);
}

function selectBalancedQueries(queries, limit) {
  const stageOrder = new Map(['broad', 'b2b', 'hs', 'industry', 'site', 'company', 'contact'].map((stage, index) => [stage, index]));
  const buckets = new Map();
  for (const query of queries) {
    const key = `${query.stage}:${query.language}`;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(query);
  }
  const keys = [...buckets.keys()].sort((left, right) => {
    const [leftStage] = left.split(':');
    const [rightStage] = right.split(':');
    return (stageOrder.get(leftStage) ?? 99) - (stageOrder.get(rightStage) ?? 99);
  });
  const selected = [];
  while (selected.length < limit) {
    let added = false;
    for (const key of keys) {
      const next = buckets.get(key).shift();
      if (!next) continue;
      selected.push(next);
      added = true;
      if (selected.length === limit) break;
    }
    if (!added) break;
  }
  return selected;
}

export function documentKey(value) {
  if (typeof value !== 'string' || !/^https?:\/\/[^/\\\s]/i.test(value.trim())) return null;
  try {
    const url = new URL(value.trim());
    if (!url.hostname || url.username || url.password) return null;
    url.hash = '';
    return url.href;
  } catch {
    return null;
  }
}

function cleanText(value) {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
}
