const baseUrl = process.env.APP_BASE_URL || 'http://localhost:3000';

try {
  const discoveryResponse = await fetch(`${baseUrl}/api/lead-discovery`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      product: { name: 'stainless steel kitchen sink', description: 'single bowl stainless steel kitchen sink' },
      country: 'VN',
      targetCompanyTypes: ['importer']
    })
  });
  const discovery = await discoveryResponse.json();
  if (!discoveryResponse.ok || !discovery.run?.product?.vocabulary) throw new Error(discovery.error || 'Lead discovery smoke test failed');
  if (!Array.isArray(discovery.run.companies) || !Array.isArray(discovery.run.leads)) throw new Error('Lead discovery response model is incomplete');

  const detailsResponse = await fetch(`${baseUrl}/api/prospect-details`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'The Container Store',
      website: 'https://www.containerstore.com/',
      market: 'United States',
      type: 'Home organization retailer',
      fitScore: 94
    })
  });
  const details = await detailsResponse.json();
  if (!detailsResponse.ok) throw new Error(details.error || 'Prospect details smoke test failed');

  console.log(JSON.stringify({
    ok: true,
    discoveryStatus: discovery.run.status,
    languages: Object.keys(discovery.run.product.vocabulary),
    hsCandidates: discovery.run.hsCodes?.length || 0,
    companies: discovery.run.companies.length,
    leads: discovery.run.leads.length,
    detailMode: details.mode,
    detailName: details.details?.name
  }));
} catch (error) {
  console.error(JSON.stringify({ ok: false, error: error?.message || 'unknown' }));
  process.exitCode = 1;
}
