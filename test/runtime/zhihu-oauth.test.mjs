import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { createZhihuOAuth } from '../../src/auth/zhihu-oauth.js';
import { enforceZhihuOAuthGate, handleZhihuOAuthRoute } from '../../src/http/zhihu-oauth-routes.js';

function sendJson(res, status, payload, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers });
  res.end(JSON.stringify(payload));
}

async function withOAuthServer(oauth, fn) {
  const server = http.createServer((req, res) => {
    Promise.resolve(handleZhihuOAuthRoute(req, res, { oauth, sendJson })).then((handled) => {
      if (handled) return;
      if (enforceZhihuOAuthGate(req, res, { oauth, sendJson })) return;
      if (req.url === '/api/health') return sendJson(res, 200, { ok: true });
      if (req.url === '/api/lead-discovery' || req.url === '/api/market-research' || req.url === '/api/keyword-plan') {
        return sendJson(res, 200, { ok: true, allowed: true });
      }
      sendJson(res, 404, { ok: false, error: 'not found' });
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    return await fn(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('Zhihu OAuth start, callback, status, and logout work without leaking secrets', async () => {
  const secretAppKey = 'synthetic-app-key-do-not-leak';
  const secretToken = 'synthetic-oauth-token-do-not-leak';
  const calls = [];
  const oauth = createZhihuOAuth({
    appId: '1488',
    appKey: secretAppKey,
    redirectUri: 'https://reconai.example.com/auth/callback',
    async fetchImpl(url, options) {
      calls.push({ url, method: options?.method, body: options?.body });
      return new Response(JSON.stringify({ access_token: secretToken, expires_in: 3600 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }
  });

  await withOAuthServer(oauth, async (baseUrl) => {
    const startRes = await fetch(`${baseUrl}/api/oauth/start`, { redirect: 'manual' });
    assert.equal(startRes.status, 302);
    const location = new URL(startRes.headers.get('location'));
    assert.equal(location.origin, 'https://openapi.zhihu.com');
    assert.equal(location.pathname, '/authorize');
    assert.equal(location.searchParams.get('app_id'), '1488');
    assert.equal(location.searchParams.get('redirect_uri'), 'https://reconai.example.com/auth/callback');
    assert.equal(location.searchParams.get('response_type'), 'code');
    const state = location.searchParams.get('state');
    assert.ok(state && state.length >= 16);

    const cookie = startRes.headers.get('set-cookie')?.split(';')[0];
    assert.ok(cookie?.startsWith('zhihu_hackathon_session='));

    // Mismatched state must be rejected.
    const badStateRes = await fetch(`${baseUrl}/auth/callback?authorization_code=abc&state=wrong-state`, {
      headers: { cookie },
      redirect: 'manual'
    });
    assert.equal(badStateRes.status, 302);
    assert.equal(badStateRes.headers.get('location'), '/?oauth=error');
    assert.equal(calls.length, 0);

    // Valid callback with authorization_code and matching state succeeds.
    const cbRes = await fetch(`${baseUrl}/auth/callback?authorization_code=valid-code-1&state=${encodeURIComponent(state)}`, {
      headers: { cookie },
      redirect: 'manual'
    });
    assert.equal(cbRes.status, 302);
    assert.equal(cbRes.headers.get('location'), '/?oauth=success');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://openapi.zhihu.com/access_token');
    assert.match(calls[0].body, /code=valid-code-1/);
    assert.match(calls[0].body, /grant_type=authorization_code/);

    const statusRes = await fetch(`${baseUrl}/api/oauth/status`, { headers: { cookie } });
    const statusText = await statusRes.text();
    assert.ok(!statusText.includes(secretAppKey), 'status must never expose appKey');
    assert.ok(!statusText.includes(secretToken), 'status must never expose access_token');
    const status = JSON.parse(statusText);
    assert.equal(status.ok, true);
    assert.equal(status.configured, true);
    assert.equal(status.authorized, true);
    assert.equal(status.stateVerified, true);
    assert.equal(status.profile, null);

    // Logout clears session state.
    const logoutRes = await fetch(`${baseUrl}/api/oauth/logout`, { method: 'POST', headers: { cookie } });
    assert.equal(logoutRes.status, 200);
    const afterLogout = await (await fetch(`${baseUrl}/api/oauth/status`, { headers: { cookie } })).json();
    assert.equal(afterLogout.authorized, false);
  });
});

test('Zhihu OAuth callback without returned state marks stateVerified=false and rejects localhost redirectUri', async () => {
  const localOAuth = createZhihuOAuth({
    appId: '1488',
    appKey: 'synthetic-key',
    redirectUri: 'http://localhost:3000/auth/callback'
  });
  assert.equal(localOAuth.summary().callbackConfigured, false);
  assert.equal(localOAuth.summary().configured, false);

  const oauth = createZhihuOAuth({
    appId: '1488',
    appKey: 'synthetic-key',
    redirectUri: 'https://reconai.example.com/auth/callback',
    async fetchImpl() {
      return new Response(JSON.stringify({ Data: { access_token: 'tok-no-state', expires_in: 1800 } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }
  });

  await withOAuthServer(oauth, async (baseUrl) => {
    const startRes = await fetch(`${baseUrl}/api/oauth/start`, { redirect: 'manual' });
    const cookie = startRes.headers.get('set-cookie')?.split(';')[0];
    const cbRes = await fetch(`${baseUrl}/auth/callback?code=legacy-code`, {
      headers: { cookie },
      redirect: 'manual'
    });
    assert.equal(cbRes.headers.get('location'), '/?oauth=success');
    const status = await (await fetch(`${baseUrl}/api/oauth/status`, { headers: { cookie } })).json();
    assert.equal(status.authorized, true);
    assert.equal(status.stateVerified, false);
  });
});

test('enforceZhihuOAuthGate blocks feature APIs until Zhihu OAuth login succeeds', async () => {
  const oauth = createZhihuOAuth({
    appId: '1488',
    appKey: 'synthetic-key',
    redirectUri: 'https://reconai.example.com/auth/callback',
    loginRequired: true,
    async fetchImpl() {
      return new Response(JSON.stringify({ access_token: 'tok-gated', expires_in: 3600 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }
  });

  await withOAuthServer(oauth, async (baseUrl) => {
    // Public health and OAuth status remain accessible without login.
    assert.equal((await fetch(`${baseUrl}/api/health`)).status, 200);
    const statusBefore = await (await fetch(`${baseUrl}/api/oauth/status`)).json();
    assert.equal(statusBefore.loginRequired, true);
    assert.equal(statusBefore.authorized, false);

    // Feature endpoints are blocked with 401 ZHIHU_LOGIN_REQUIRED before login.
    for (const endpoint of ['/api/lead-discovery', '/api/market-research', '/api/keyword-plan']) {
      const blocked = await fetch(`${baseUrl}${endpoint}`, { method: 'POST' });
      assert.equal(blocked.status, 401);
      const body = await blocked.json();
      assert.equal(body.code, 'ZHIHU_LOGIN_REQUIRED');
      assert.equal(body.loginUrl, '/api/oauth/start');
    }

    // Complete Zhihu OAuth login.
    const startRes = await fetch(`${baseUrl}/api/oauth/start`, { redirect: 'manual' });
    const cookie = startRes.headers.get('set-cookie')?.split(';')[0];
    const state = new URL(startRes.headers.get('location')).searchParams.get('state');
    const cbRes = await fetch(`${baseUrl}/auth/callback?authorization_code=ok-code&state=${encodeURIComponent(state)}`, {
      headers: { cookie },
      redirect: 'manual'
    });
    assert.equal(cbRes.headers.get('location'), '/?oauth=success');

    // Feature endpoints are now allowed with the authenticated Zhihu OAuth session cookie.
    const allowed = await fetch(`${baseUrl}/api/lead-discovery`, { method: 'POST', headers: { cookie } });
    assert.equal(allowed.status, 200);
    assert.equal((await allowed.json()).allowed, true);

    // Logout re-enforces the gate.
    await fetch(`${baseUrl}/api/oauth/logout`, { method: 'POST', headers: { cookie } });
    const blockedAgain = await fetch(`${baseUrl}/api/lead-discovery`, { method: 'POST', headers: { cookie } });
    assert.equal(blockedAgain.status, 401);
    assert.equal((await blockedAgain.json()).code, 'ZHIHU_LOGIN_REQUIRED');
  });
});
