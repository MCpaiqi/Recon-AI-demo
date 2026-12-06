import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const port = 3600 + Math.floor(Math.random() * 400);
const baseUrl = `http://127.0.0.1:${port}`;
const dataDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'lead-discovery-server-test-'));
const server = spawn(process.execPath, ['server.js'], {
  cwd: new URL('..', import.meta.url),
  env: {
    ...process.env,
    PORT: String(port),
    OPENAI_API_KEY: '',
    SERPAPI_API_KEY: '',
    LEAD_DISCOVERY_DATA_DIR: dataDirectory,
    LEAD_DISCOVERY_RATE_LIMIT: '1'
  },
  stdio: ['ignore', 'pipe', 'pipe']
});
const serverExit = new Promise((resolve) => server.once('exit', resolve));

async function waitForServer() {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      if ((await fetch(`${baseUrl}/api/health`)).ok) return;
    } catch { /* Server is still starting. */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Test server did not start');
}

try {
  await waitForServer();
  const countries = await fetch(`${baseUrl}/api/lead-discovery/countries`).then((response) => response.json());
  assert.deepEqual(countries.countries.map((country) => country.country).sort(), ['MX', 'SA', 'US', 'VN']);
  assert.equal(countries.countries.find((country) => country.country === 'VN').primaryLanguage, 'vi');
  assert.equal(countries.countries.find((country) => country.country === 'US').primaryLanguage, 'en');
  assert.equal(countries.countries.find((country) => country.country === 'SA').primaryLanguage, 'ar');
  assert.equal(countries.countries.find((country) => country.country === 'MX').primaryLanguage, 'es');

  const discoveryResponse = await fetch(`${baseUrl}/api/lead-discovery`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      product: { name: '不锈钢厨房水槽', description: '用于厨房洗涤' },
      country: 'VN',
      targetCompanyTypes: ['importer', 'distributor']
    })
  });
  assert.equal(discoveryResponse.status, 200);
  const discovery = await discoveryResponse.json();
  assert.equal(discovery.run.status, 'partial');
  assert.equal(discovery.run.hsCodes[0].globalHsCode.code, '732410');
  assert.equal(discovery.run.hsCodes[0].countryHsCode.code, '73241010');
  assert.ok(discovery.run.searchQueries.some((item) => item.language === 'vi'));
  assert.deepEqual(discovery.run.leads, []);

  const rateLimitedResponse = await fetch(`${baseUrl}/api/lead-discovery`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ product: { name: 'stainless steel sink' }, country: 'VN' })
  });
  assert.equal(rateLimitedResponse.status, 429);

  const stored = await fetch(`${baseUrl}/api/lead-discovery/runs/${discovery.run.id}`).then((response) => response.json());
  assert.equal(stored.run.id, discovery.run.id);

  const reviewedResponse = await fetch(`${baseUrl}/api/lead-discovery/runs/${discovery.run.id}/hs/0`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: 'confirmed', reviewedBy: 'regression-test' })
  });
  assert.equal(reviewedResponse.status, 401, 'review endpoints must require an authenticated session');

  console.log('lead discovery regression: pass');
} finally {
  if (server.exitCode === null && server.signalCode === null) server.kill();
  await serverExit;
  await fs.rm(dataDirectory, { recursive: true, force: true });
}
