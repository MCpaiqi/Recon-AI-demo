import { findMarketProduct, foldMarketSearchText } from '../market-research/product-lexicon.js';

export async function handleLeadDiscoveryRoute(req, res, dependencies) {
  const url = new URL(req.url, 'http://localhost');
  const {
    engine,
    repository,
    marketReportRepository,
    evidenceOrigin,
    readBody,
    sendJson,
    getCurrentUser = async () => null,
    allowDiscoveryAttempt = () => true
  } = dependencies;

  if (req.method === 'GET' && url.pathname === '/api/lead-discovery/countries') {
    return sendJson(res, 200, { ok: true, countries: engine.countryRegistry.list() }, {}, req);
  }

  if (req.method === 'POST' && url.pathname === '/api/lead-discovery') {
    if (!allowDiscoveryAttempt(req)) {
      return sendJson(res, 429, { ok: false, error: 'Too many lead discovery requests' }, { 'Retry-After': '60' }, req);
    }
    const input = await readBody(req);
    const request = normalizeDiscoveryRequest(input);
    const marketContext = await marketBinding(input.marketReportId, request, engine.countryRegistry,
      marketReportRepository, evidenceOrigin);
    const controller = new AbortController();
    const disconnect = () => { if (!res.writableEnded) controller.abort(); };
    res.once('close', disconnect);
    if (res.destroyed) disconnect();
    try {
      const run = await engine.discover(request, { signal: controller.signal, ...(marketContext && { marketContext }) });
      if (!res.destroyed) return sendJson(res, 200, { ok: true, run }, {}, req);
      return true;
    } finally {
      res.removeListener('close', disconnect);
    }
  }

  const runMatch = url.pathname.match(/^\/api\/lead-discovery\/runs\/([A-Za-z0-9-]+)$/);
  if (req.method === 'GET' && runMatch) {
    return sendJson(res, 200, { ok: true, run: await repository.getRun(runMatch[1]) }, {}, req);
  }

  const hsReviewMatch = url.pathname.match(/^\/api\/lead-discovery\/runs\/([A-Za-z0-9-]+)\/hs\/(\d+)$/);
  if (req.method === 'PATCH' && hsReviewMatch) {
    const user = await getCurrentUser(req);
    if (!user) return sendJson(res, 401, { ok: false, error: 'Authentication required for review' }, {}, req);
    const run = await repository.reviewHsCandidate(hsReviewMatch[1], Number(hsReviewMatch[2]), {
      ...await readBody(req),
      reviewedBy: reviewerIdentity(user)
    });
    return sendJson(res, 200, { ok: true, run }, {}, req);
  }

  const leadReviewMatch = url.pathname.match(/^\/api\/lead-discovery\/runs\/([A-Za-z0-9-]+)\/leads\/([A-Za-z0-9-]+)$/);
  if (req.method === 'PATCH' && leadReviewMatch) {
    const user = await getCurrentUser(req);
    if (!user) return sendJson(res, 401, { ok: false, error: 'Authentication required for review' }, {}, req);
    const run = await repository.reviewLead(leadReviewMatch[1], leadReviewMatch[2], {
      ...await readBody(req),
      reviewedBy: reviewerIdentity(user)
    });
    return sendJson(res, 200, { ok: true, run }, {}, req);
  }

  return false;
}

function reviewerIdentity(user) {
  return [user.id, user.email || user.name].filter(Boolean).join(':');
}

function normalizeDiscoveryRequest(input) {
  const product = typeof input.product === 'object' && input.product
    ? input.product
    : { name: input.product, description: input.description };
  const targetCompanyTypes = Array.isArray(input.targetCompanyTypes)
    ? input.targetCompanyTypes
    : input.targetCompanyType ? [input.targetCompanyType] : [];
  return {
    product,
    country: input.country,
    hsCode: input.hsCode,
    targetCompanyTypes
  };
}


async function marketBinding(marketReportId, request, countryRegistry, marketReportRepository, evidenceOrigin) {
  if (marketReportId === undefined) return undefined;
  const report = await marketReportRepository.getReport(marketReportId);
  const submitted = request.product?.name ?? request.product?.originalName;
  const countryCode = countryRegistry.get(request.country).config.country;
  const productId = findMarketProduct(report.input.product)?.id ?? null;
  const equivalent = typeof submitted === 'string' && (productId ? findMarketProduct(submitted)?.id === productId :
    foldMarketSearchText(submitted) === foldMarketSearchText(report.input.product));
  if (report.id !== marketReportId || report.evidenceOrigin !== evidenceOrigin ||
    !equivalent || report.input.country.code !== countryCode) {
    throw Object.assign(new Error('Product or target country does not match the saved market report'), { statusCode: 409 });
  }
  return { marketReportId, productId, countryCode };
}
