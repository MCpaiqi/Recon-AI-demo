const regionNames = new Intl.DisplayNames('en', { type: 'region', fallback: 'none' });
const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const regions = [...letters].flatMap((first) => [...letters].map((last) => first + last))
  .map((code) => ({ code, name: regionNames.of(code) })).filter(({ name }) => name && name !== 'Unknown Region');
const nonJurisdictions = new Set(['EU', 'EZ', 'QO', 'UN', 'XA', 'XB', 'ZZ', 'ZZZ']);
const countryLabels = ['vi', 'zh', 'es', 'ar'].map((locale) => new Intl.DisplayNames(locale, { type: 'region', fallback: 'none' }));
const jurisdictions = new Map();

export const englishRegionNames = regions.map(({ name }) => name);

for (const { code, name } of regions) {
  const canonical = new Intl.Locale('und-' + code).region;
  if (nonJurisdictions.has(canonical)) continue;
  const aliases = [code, name, ...countryLabels.map((labels) => labels.of(code))];
  for (const alias of aliases.map(normalizeCountryLabel).filter(Boolean)) {
    jurisdictions.set(alias, !jurisdictions.has(alias) || jurisdictions.get(alias) === canonical ? canonical : null);
  }
}

export function jurisdictionCode(value) {
  return jurisdictions.get(normalizeCountryLabel(value)) || null;
}

export function countryKey(value, target = {}) {
  const key = normalizeCountryLabel(value);
  const targetKey = normalizeCountryLabel(regionName(target.country) || target.name);
  const aliases = [target.country, target.name, ...(target.countryAliases || [])].map(normalizeCountryLabel);
  if (key && targetKey && aliases.includes(key)) return targetKey;
  return normalizeCountryLabel(regionName(jurisdictionCode(value)) || value);
}

export function regionName(value) {
  return /^[a-z]{2}$/i.test(value || '') ? regionNames.of(value.toUpperCase()) : undefined;
}

export function normalizeCountryLabel(value) {
  return String(value || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}
