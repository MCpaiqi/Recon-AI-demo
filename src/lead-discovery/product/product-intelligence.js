export async function buildProductConcept(product, aiProvider) {
  const result = await aiProvider.generateJson({
    task: 'product_concept',
    input: product
  });
  return {
    originalName: product.originalName,
    description: product.description,
    category: cleanText(result?.category),
    material: cleanList(result?.material),
    application: cleanList(result?.application),
    specifications: cleanList(result?.specifications),
    synonyms: cleanList(result?.synonyms)
  };
}

export async function buildProductVocabulary(productConcept, countryPlugin, aiProvider) {
  const result = await aiProvider.generateJson({
    task: 'product_vocabulary',
    input: {
      productConcept,
      country: countryPlugin.config.country,
      languages: countryPlugin.config.languages
    }
  });
  return Object.fromEntries(countryPlugin.config.languages.map((language) => [
    language,
    cleanList(result?.[language])
  ]));
}

function cleanText(value) {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
}

function cleanList(value) {
  const seen = new Set();
  return (Array.isArray(value) ? value : []).map(cleanText).filter((item) => {
    const key = item.toLocaleLowerCase();
    if (!item || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

