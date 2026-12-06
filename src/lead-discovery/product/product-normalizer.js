export function normalizeProductInput(value) {
  const source = typeof value === 'string' ? { name: value } : value || {};
  const name = cleanText(source.name || source.originalName);
  if (!name) throw new Error('Product name is required');
  return {
    originalName: name,
    description: cleanText(source.description)
  };
}

function cleanText(value) {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
}

