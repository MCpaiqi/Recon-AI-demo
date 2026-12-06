import path from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import { reportIdPattern } from '../market-research/report-model.js';
import { matchedTradeContext, demoTradeProjection } from '../market-statistics/trade-report-projection.js';

export function createMarketTradeAccess(env = process.env) {
  const root = env.RECON_TRADE_ARCHIVE_ROOT;
  const token = env.RECON_TRADE_INTERNAL_TOKEN;
  if (typeof root !== 'string' || !path.isAbsolute(root) || !/^[A-Za-z0-9_-]{32,128}$/.test(token ?? '')) return null;
  return { root, token };
}

function localRequest(req) {
  const { headers, socket } = req;
  const permittedHost = new Set(['127.0.0.1:' + socket.localPort, 'localhost:' + socket.localPort]);
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(socket.remoteAddress) ||
    !permittedHost.has(headers.host) ||
    Object.keys(headers).some((name) => name === 'forwarded' || name.startsWith('x-forwarded-')) ||
    (headers['sec-fetch-site'] && !['same-origin', 'none'].includes(headers['sec-fetch-site']))) return false;
  return !headers.origin || headers.origin === 'http://' + headers.host;
}

function authorized(req, token) {
  const supplied = req.headers.authorization;
  if (typeof supplied !== 'string' || !/^Bearer [A-Za-z0-9_-]{32,128}$/.test(supplied)) return false;
  const attempt = Buffer.from(supplied.slice(7));
  const expected = Buffer.from(token);
  return attempt.length === expected.length && timingSafeEqual(attempt, expected);
}

export async function handleMarketTradeRoute(req, res, { reportRepository, access, loadInternal, sendJson }) {
  const match = /^\/api\/market-research\/([^/?]+)\/trade-statistics(?:\?([^#]*))?$/.exec(req.url);
  if (!match) return false;
  const send = (status, payload, headers = {}) => {
    sendJson(res, status, payload, { 'Cache-Control': 'private, no-store', Vary: 'Authorization, Origin', ...headers }, req);
    return true;
  };
  const deny = (status, code, extra) => send(status, { ok: false, code }, extra);
  if (req.method !== 'GET') return deny(405, 'TRADE_STATISTICS_READ_ONLY', { Allow: 'GET' });
  const [, reportId, search] = match;
  if (!reportIdPattern.test(reportId)) return deny(400, 'INVALID_MARKET_REPORT_ID');
  const params = [...new URLSearchParams(search)];
  const mode = params[0]?.[1] ?? 'demo';
  if (params.length > 1 || (params.length === 1 && params[0][0] !== 'mode') || !['demo', 'internal'].includes(mode)) {
    return deny(400, 'INVALID_TRADE_STATISTICS_QUERY');
  }
  if (mode === 'internal') {
    if (!localRequest(req)) return deny(403, 'TRADE_STATISTICS_LOCAL_ONLY');
    if (!access) return deny(503, 'TRADE_STATISTICS_INTERNAL_DISABLED');
    if (!authorized(req, access.token)) return deny(401, 'TRADE_STATISTICS_UNAUTHORIZED');
  }

  try {
    const report = await reportRepository.getReport(reportId);
    if (report?.id !== reportId) return deny(404, 'MARKET_REPORT_NOT_FOUND');
    const context = matchedTradeContext(report);
    if (!context || (mode === 'internal' && report.evidenceOrigin !== 'live')) {
      return send(200, { ok: true, statistics: null });
    }
    const statistics = mode === 'demo' ? demoTradeProjection(context) : await loadInternal(access.root, context);
    return send(200, { ok: true, statistics });
  } catch (error) {
    if (error?.marketCode === 'MARKET_REPORT_NOT_FOUND') return deny(404, error.marketCode);
    return deny(503, 'TRADE_STATISTICS_UNAVAILABLE');
  }
}
