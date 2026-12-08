const PROTECTED_API_PREFIXES = [
  '/api/market-research',
  '/api/lead-discovery',
  '/api/company-research',
  '/api/outreach',
  '/api/keyword-plan',
  '/api/prospect-details',
  '/api/research'
];

function isProtectedFeaturePath(pathname, method) {
  if (method === 'GET' && pathname === '/api/lead-discovery/countries') return false;
  return PROTECTED_API_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

export function enforceZhihuOAuthGate(req, res, { oauth, sendJson }) {
  if (!oauth?.summary?.().loginRequired) return false;
  let pathname;
  try {
    pathname = new URL(req.url, 'http://localhost').pathname;
  } catch {
    return false;
  }
  if (!isProtectedFeaturePath(pathname, req.method)) return false;
  if (oauth.isAuthorized(req)) return false;
  sendJson(res, 401, {
    ok: false,
    code: 'ZHIHU_LOGIN_REQUIRED',
    error: '请先使用知乎账号登录后再使用本功能。',
    loginUrl: '/api/oauth/start'
  }, { 'Cache-Control': 'no-store' }, req);
  return true;
}

function redirect(res, location, setCookie) {
  const headers = {
    Location: location,
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer'
  };
  if (setCookie) headers['Set-Cookie'] = setCookie;
  res.writeHead(302, headers);
  res.end();
}

export async function handleZhihuOAuthRoute(req, res, { oauth, sendJson }) {
  if (!oauth) return false;
  let parsedUrl;
  try {
    parsedUrl = new URL(req.url, 'http://localhost');
  } catch {
    return false;
  }
  const { pathname } = parsedUrl;

  if (pathname === '/api/oauth/status') {
    if (req.method !== 'GET') {
      sendJson(res, 405, { ok: false, error: 'Method not allowed' }, { Allow: 'GET', 'Cache-Control': 'no-store' }, req);
      return true;
    }
    const { payload, setCookie } = await oauth.status(req);
    const headers = { 'Cache-Control': 'no-store', ...(setCookie ? { 'Set-Cookie': setCookie } : {}) };
    sendJson(res, 200, { ok: true, ...payload }, headers, req);
    return true;
  }

  if (pathname === '/api/oauth/start') {
    if (req.method !== 'GET') {
      sendJson(res, 405, { ok: false, error: 'Method not allowed' }, { Allow: 'GET', 'Cache-Control': 'no-store' }, req);
      return true;
    }
    try {
      const { location, setCookie } = await oauth.start(req);
      redirect(res, location, setCookie);
    } catch (error) {
      const setCookie = oauth.recordError(req, error);
      redirect(res, '/?oauth=error', setCookie);
    }
    return true;
  }

  if (pathname === '/auth/callback') {
    if (req.method !== 'GET') {
      sendJson(res, 405, { ok: false, error: 'Method not allowed' }, { Allow: 'GET', 'Cache-Control': 'no-store' }, req);
      return true;
    }
    try {
      const { setCookie } = await oauth.callback(req, parsedUrl);
      redirect(res, '/?oauth=success', setCookie);
    } catch (error) {
      const setCookie = oauth.recordError(req, error);
      redirect(res, '/?oauth=error', setCookie);
    }
    return true;
  }

  if (pathname === '/api/oauth/run-all') {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: 'Method not allowed' }, { Allow: 'POST', 'Cache-Control': 'no-store' }, req);
      return true;
    }
    try {
      const { results, setCookie } = await oauth.runAll(req);
      const headers = { 'Cache-Control': 'no-store', ...(setCookie ? { 'Set-Cookie': setCookie } : {}) };
      sendJson(res, 200, { ok: true, results }, headers, req);
    } catch (error) {
      const headers = { 'Cache-Control': 'no-store', ...(error?.setCookie ? { 'Set-Cookie': error.setCookie } : {}) };
      sendJson(res, error?.statusCode || 400, { ok: false, code: error?.code || 'OAUTH_FAILED', error: error.message }, headers, req);
    }
    return true;
  }

  if (pathname === '/api/oauth/logout') {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: 'Method not allowed' }, { Allow: 'POST', 'Cache-Control': 'no-store' }, req);
      return true;
    }
    const { setCookie } = oauth.logout(req);
    sendJson(res, 200, { ok: true }, { 'Cache-Control': 'no-store', 'Set-Cookie': setCookie }, req);
    return true;
  }

  return false;
}
