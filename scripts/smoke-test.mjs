const baseUrl = process.env.APP_BASE_URL || 'http://localhost:3000';

const health = await fetch(`${baseUrl}/api/health`).then((response) => response.json());
console.log('health', JSON.stringify(health));

try {
  const response = await fetch(`${baseUrl}/api/research`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ topic: 'pet travel products', market: 'United States', horizon: 'next 90 days' })
  });
  const result = await response.json();
  console.log('research', JSON.stringify({ status: response.status, ok: result.ok, mode: result.mode, score: result.report?.score }));

  const finalHealth = await fetch(`${baseUrl}/api/health`).then((healthResponse) => healthResponse.json());
  console.log('provider', JSON.stringify(finalHealth.provider));
} catch (error) {
  console.error('smoke_error', error?.name || 'Error', error?.message || 'unknown');
  process.exitCode = 1;
}
