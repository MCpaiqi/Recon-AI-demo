import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { spawn } from 'node:child_process';

const port = 3100 + Math.floor(Math.random() * 500);
const baseUrl = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ['server.js'], {
  cwd: new URL('..', import.meta.url),
  env: { ...process.env, PORT: String(port), OPENAI_API_KEY: '' },
  stdio: ['ignore', 'pipe', 'pipe']
});
const serverExit = new Promise((resolve) => server.once('exit', resolve));

async function waitForServer() {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) return;
    } catch { /* Server is still starting. */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Test server did not start');
}

try {
  await waitForServer();

  const malformed = await fetch(`${baseUrl}/%zz`);
  assert.equal(malformed.status, 400, 'malformed URL encoding must return 400');
  assert.equal((await fetch(`${baseUrl}/api/health`)).status, 200, 'malformed URL must not terminate the server');

  const oversized = await fetch(`${baseUrl}/api/research`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ topic: 'x'.repeat(70 * 1024) })
  });
  assert.equal(oversized.status, 413, 'request bodies over 64 KiB must be rejected');

  const viewSource = await fs.readFile(new URL('../public/market-report-view.js', import.meta.url), 'utf8');
  assert.doesNotMatch(viewSource, /\b(?:innerHTML|outerHTML|insertAdjacentHTML|parseFromString)\b/,
    'market report text and errors must never enter an HTML parsing sink');
  assert.match(viewSource, /node\.append\(/, 'market text is appended as DOM text');
  assert.match(viewSource, /status\.textContent = message/, 'operation errors are rendered as DOM text');
  assert.match(viewSource, /rel: 'noopener noreferrer'/, 'market source links isolate external windows');

  const normalizedSource = await fs.readFile(new URL('../public/research-report.js', import.meta.url), 'utf8');
  assert.doesNotMatch(normalizedSource, /\.\.\.report/, 'normalized reports must use an explicit field allowlist');

  const page = await fetch(baseUrl);
  assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
  assert.match(page.headers.get('content-security-policy') || '', /default-src 'self'/);

  console.log('security regression: pass');
} finally {
  if (server.exitCode === null && server.signalCode === null) server.kill();
  await serverExit;
}
