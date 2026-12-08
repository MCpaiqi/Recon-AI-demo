import { randomBytes, timingSafeEqual } from 'node:crypto';

export const ZHIHU_USER_INTERFACES = Object.freeze([
  { id: 'contents', name: '我的创作', endpoint: '/api/v1/user/contents' },
  { id: 'followees', name: '我的关注', endpoint: '/api/v1/user/followees' },
  { id: 'favlists', name: '收藏夹', endpoint: '/api/v1/user/favlists' },
  { id: 'favlist_contents', name: '收藏内容', endpoint: '/api/v1/user/favlist_contents' },
  { id: 'collections', name: '近期收藏', endpoint: '/api/v1/user/collections' }
]);

const SESSION_COOKIE = 'zhihu_hackathon_session';
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;

function parseCookieHeader(header) {
  const cookies = {};
  for (const part of String(header || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      cookies[key] = decodeURIComponent(val);
    } catch {
      cookies[key] = val;
    }
  }
  return cookies;
}

function constantTimeEqual(left, right) {
  const a = Buffer.from(String(left || ''));
  const b = Buffer.from(String(right || ''));
  return a.length === b.length && timingSafeEqual(a, b);
}

function isPublicHttpsCallback(uri) {
  if (!uri) return false;
  try {
    const parsed = new URL(uri);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '0.0.0.0') return false;
    return host.includes('.');
  } catch {
    return false;
  }
}

function payloadError(payload, fallback) {
  const data = payload?.data ?? payload?.Data;
  const message = typeof data === 'string'
    ? data
    : data?.message || payload?.message || payload?.Message || fallback;
  const error = new Error(String(message || fallback).slice(0, 200));
  error.code = String(payload?.code ?? payload?.Code ?? 'OAUTH_FAILED');
  return error;
}

function firstItem(payload) {
  return Array.isArray(payload?.Data?.Items) ? payload.Data.Items[0] || null : null;
}

function sessionCookieHeader(value, maxAgeSeconds, secure) {
  return `${SESSION_COOKIE}=${encodeURIComponent(value)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}${secure ? '; Secure' : ''}`;
}

export function createZhihuOAuth({
  appId = '',
  appKey = '',
  redirectUri = '',
  accessSecret = '',
  loginRequired = false,
  cookieSecure = false,
  authorizeUrl = 'https://openapi.zhihu.com/authorize',
  tokenUrl = 'https://openapi.zhihu.com/access_token',
  userProfileUrl = 'https://openapi.zhihu.com/user',
  developerBaseUrl = 'https://developer.zhihu.com',
  fetchImpl = globalThis.fetch,
  clock = Date.now
} = {}) {
  const config = {
    appId: String(appId || '').trim(),
    appKey: String(appKey || '').trim(),
    redirectUri: String(redirectUri || '').trim(),
    accessSecret: String(accessSecret || '').trim(),
    loginRequired: Boolean(loginRequired)
  };
  const sessions = new Map();

  function cleanupExpired() {
    const now = clock();
    for (const [id, entry] of sessions.entries()) {
      if (entry.sessionExpiresAt <= now) sessions.delete(id);
    }
  }

  function getOrCreateSession(req) {
    cleanupExpired();
    const cookies = parseCookieHeader(req.headers?.cookie);
    const existingId = cookies[SESSION_COOKIE];
    let current = existingId ? sessions.get(existingId) : null;
    let setCookie = null;
    if (!current) {
      const id = randomBytes(24).toString('base64url');
      current = {
        id,
        state: null,
        token: null,
        expiresAt: null,
        profile: null,
        stateVerified: null,
        error: null,
        sessionExpiresAt: clock() + SESSION_TTL_MS
      };
      sessions.set(id, current);
      setCookie = sessionCookieHeader(id, Math.floor(SESSION_TTL_MS / 1000), cookieSecure);
    } else {
      current.sessionExpiresAt = clock() + SESSION_TTL_MS;
    }
    return { session: current, setCookie };
  }

  function checkTokenExpiry(current) {
    if (current.expiresAt && current.expiresAt <= clock()) {
      current.token = null;
      current.expiresAt = null;
      current.profile = null;
      current.error = { code: 'TOKEN_EXPIRED', message: '知乎授权已过期，请重新登录。' };
    }
  }

  function summary() {
    const callbackConfigured = isPublicHttpsCallback(config.redirectUri);
    const configured = Boolean(config.appId && config.appKey && callbackConfigured);
    return {
      configured,
      callbackConfigured,
      accessSecretConfigured: Boolean(config.accessSecret),
      loginRequired: Boolean(config.loginRequired && configured),
      appId: config.appId || null,
      redirectUri: callbackConfigured ? config.redirectUri : null
    };
  }

  function isAuthorized(req) {
    cleanupExpired();
    const cookies = parseCookieHeader(req.headers?.cookie);
    const existingId = cookies[SESSION_COOKIE];
    if (!existingId) return false;
    const current = sessions.get(existingId);
    if (!current) return false;
    checkTokenExpiry(current);
    return Boolean(current.token);
  }

  async function status(req) {
    const { session: current, setCookie } = getOrCreateSession(req);
    checkTokenExpiry(current);
    const meta = summary();
    return {
      setCookie,
      payload: {
        ...meta,
        authorized: Boolean(current.token),
        profile: current.profile,
        stateVerified: current.stateVerified,
        expiresAt: current.expiresAt ? new Date(current.expiresAt).toISOString() : null,
        error: current.error,
        interfaces: ZHIHU_USER_INTERFACES
      }
    };
  }

  async function start(req) {
    const { session: current, setCookie } = getOrCreateSession(req);
    if (!isPublicHttpsCallback(config.redirectUri)) {
      throw Object.assign(new Error('本地地址无法完成知乎登录，请配置公网 HTTPS 回调地址。'), { code: 'DEPLOYMENT_REQUIRED', setCookie });
    }
    if (!config.appId || !config.appKey) {
      throw Object.assign(new Error('知乎 OAuth App ID 或 App Key 尚未配置。'), { code: 'APP_KEY_REQUIRED', setCookie });
    }
    current.state = randomBytes(24).toString('base64url');
    current.error = null;
    const url = new URL(authorizeUrl);
    url.searchParams.set('redirect_uri', config.redirectUri);
    url.searchParams.set('app_id', config.appId);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('state', current.state);
    return { location: url.toString(), setCookie };
  }

  async function requestJson(url, options) {
    const response = await fetchImpl(url, options);
    const text = await response.text();
    let payload = null;
    try {
      payload = text ? JSON.parse(text) : null;
    } catch {
      throw Object.assign(new Error('知乎开放平台返回了无法解析的响应。'), { code: 'INVALID_UPSTREAM_RESPONSE' });
    }
    if (!response.ok && !payload) {
      throw Object.assign(new Error(`知乎开放平台请求失败（HTTP ${response.status}）。`), { code: 'UPSTREAM_HTTP_ERROR' });
    }
    return payload;
  }

  async function callback(req, url) {
    const { session: current, setCookie } = getOrCreateSession(req);
    const code = url.searchParams.get('authorization_code') || url.searchParams.get('code');
    const returnedState = url.searchParams.get('state');
    if (!code) {
      throw Object.assign(new Error('回调缺少 authorization_code 参数。'), { code: 'CODE_MISSING', setCookie });
    }
    if (returnedState && (!current.state || !constantTimeEqual(returnedState, current.state))) {
      throw Object.assign(new Error('OAuth state 校验失败，请重新发起登录。'), { code: 'STATE_MISMATCH', setCookie });
    }
    if (!config.appId || !config.appKey || !isPublicHttpsCallback(config.redirectUri)) {
      throw Object.assign(new Error('后端知乎 OAuth 配置不完整。'), { code: 'OAUTH_NOT_CONFIGURED', setCookie });
    }
    const form = new URLSearchParams({
      app_id: config.appId,
      app_key: config.appKey,
      grant_type: 'authorization_code',
      redirect_uri: config.redirectUri,
      code: String(code)
    });
    const payload = await requestJson(tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString()
    });
    const token = payload?.access_token || payload?.data?.access_token || payload?.Data?.access_token;
    if (!token) {
      const err = payloadError(payload, '未获得知乎 OAuth access_token');
      err.setCookie = setCookie;
      throw err;
    }
    const expiresIn = Number(payload?.expires_in ?? payload?.data?.expires_in ?? payload?.Data?.expires_in);
    current.token = String(token);
    current.expiresAt = Number.isFinite(expiresIn) && expiresIn > 0 ? clock() + expiresIn * 1000 : null;
    current.stateVerified = Boolean(returnedState && current.state);
    current.state = null;
    current.error = null;
    current.profile = null;

    if (config.accessSecret) {
      try {
        const profilePayload = await requestJson(userProfileUrl, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${config.accessSecret}`,
            'X-OAuth-Token': current.token,
            'X-Request-Timestamp': String(Math.floor(clock() / 1000)),
            'Content-Type': 'application/json'
          }
        });
        const source = profilePayload?.data || profilePayload?.Data || profilePayload?.user || null;
        if (source && typeof source === 'object') {
          const name = source.name || source.Fullname || source.fullname || null;
          const avatarUrl = source.avatar_url || source.AvatarUrl || null;
          const headline = source.headline || source.Headline || null;
          const profileUrl = source.url || source.Url || null;
          if (name || avatarUrl || headline || profileUrl) {
            current.profile = { name, avatarUrl, headline, url: profileUrl };
          }
        }
      } catch {
        current.profile = null;
      }
    }
    return { setCookie };
  }

  async function runAll(req) {
    const { session: current, setCookie } = getOrCreateSession(req);
    checkTokenExpiry(current);
    if (!current.token) {
      throw Object.assign(new Error('请先完成知乎账号授权。'), { code: 'LOGIN_REQUIRED', statusCode: 401, setCookie });
    }
    if (!config.accessSecret) {
      throw Object.assign(new Error('尚未配置知乎开放平台 ZHIHU_ACCESS_SECRET，暂无法调用用户内容接口。'), { code: 'ACCESS_SECRET_REQUIRED', statusCode: 400, setCookie });
    }
    const context = {};
    const results = [];
    for (const definition of ZHIHU_USER_INTERFACES) {
      const query = new URLSearchParams({ Limit: '1' });
      if (definition.id === 'contents') {
        query.set('ContentType', 'all');
        query.set('Offset', '0');
        query.set('SortField', 'ts');
        query.set('SortOrder', 'desc');
      } else if (definition.id === 'followees') {
        query.set('Offset', '0');
      } else if (definition.id === 'favlist_contents') {
        if (!context.favlistToken) {
          results.push({ ...definition, status: 'empty', item: null, message: '账号没有可用于测试的收藏夹。' });
          continue;
        }
        query.set('FavlistUrlToken', String(context.favlistToken));
        query.set('Offset', '0');
      }
      try {
        const endpointUrl = `${developerBaseUrl.replace(/\/+$/, '')}${definition.endpoint}?${query.toString()}`;
        const payload = await requestJson(endpointUrl, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${config.accessSecret}`,
            'X-OAuth-Token': current.token,
            'X-Request-Timestamp': String(Math.floor(clock() / 1000)),
            'Content-Type': 'application/json'
          }
        });
        if (payload?.Code !== 0) throw payloadError(payload, '用户数据接口调用失败');
        const item = firstItem(payload);
        if (definition.id === 'favlists' && item?.UrlToken) context.favlistToken = item.UrlToken;
        results.push({
          ...definition,
          status: item ? 'success' : 'empty',
          item,
          message: item ? null : '接口调用成功，但暂无数据。'
        });
      } catch (error) {
        results.push({ ...definition, status: 'error', item: null, message: String(error?.message || '接口调用失败').slice(0, 200) });
      }
    }
    return { results, setCookie };
  }

  function logout(req) {
    const cookies = parseCookieHeader(req.headers?.cookie);
    const existingId = cookies[SESSION_COOKIE];
    if (existingId) sessions.delete(existingId);
    return { setCookie: sessionCookieHeader('', 0, cookieSecure) };
  }

  function recordError(req, error) {
    const { session: current, setCookie } = getOrCreateSession(req);
    current.error = {
      code: String(error?.code || 'OAUTH_FAILED'),
      message: String(error?.message || '知乎授权失败').slice(0, 200)
    };
    return setCookie || error?.setCookie || null;
  }

  return { summary, isAuthorized, status, start, callback, runAll, logout, recordError };
}
