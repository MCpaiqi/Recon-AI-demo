import { marketError } from '../market-research/report-model.js';
import { parseMarketResearchInput, researchMarket } from '../market-research/service.js';

const route = '/api/market-research';

export async function handleMarketResearchRoute(req, res, { readBody, sendJson, allowMarketAttempt, research }) {
  const pathname = req.url.split('?')[0];
  const post = req.method === 'POST' && pathname === route;
  const get = req.method === 'GET' && pathname.startsWith(route + '/');
  if (!post && !get) return false;

  const controller = new AbortController();
  const disconnect = () => { if (!res.writableEnded) controller.abort(); };
  res.once('close', disconnect);
  if (res.destroyed) disconnect();
  const send = (status, body, headers = {}) => {
    if (!res.destroyed && !controller.signal.aborted) sendJson(res, status, body, { 'Cache-Control': 'no-store', ...headers }, req);
    return true;
  };
  try {
    if (get) {
      const report = await research.reportRepository.getReport(pathname.slice(route.length + 1));
      return send(200, { ok: true, report });
    }
    let body;
    try {
      body = await readBody(req);
    } catch (error) {
      if (error.statusCode === 413) throw marketError(413, 'MARKET_REQUEST_BODY_TOO_LARGE', 'Request body too large');
      throw marketError(400, 'INVALID_MARKET_RESEARCH_INPUT', 'Expected a valid JSON request body');
    }
    parseMarketResearchInput(body, research.countryRegistry);
    const result = await researchMarket({ ...body, signal: controller.signal },
      { ...research, allowAttempt: () => allowMarketAttempt(req) });
    return send(200, { ok: true, ...result });
  } catch (error) {
    if (error.marketCode) {
      return send(error.statusCode, { ok: false, code: error.marketCode, error: error.message },
        error.statusCode === 429 ? { 'Retry-After': '60' } : {});
    }
    return send(500, { ok: false, code: 'MARKET_REPORT_STORAGE_ERROR', error: 'Could not complete the market report operation' });
  } finally {
    res.removeListener('close', disconnect);
  }
}
