import { countryKey, englishRegionNames, jurisdictionCode, normalizeCountryLabel, regionName } from '../../../public/country-normalization.js';

export { countryKey, jurisdictionCode, regionName };

export function countryRelationshipsInText(text, target) {
  const names = [...new Set([target.name, ...(target.countryAliases || []), ...englishRegionNames]
    .filter((name) => typeof name === 'string' && name.length > 2))].sort((a, b) => b.length - a.length);
  const name = '(' + names.map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')';
  const declared = [
    ['country', '\\b(?:headquarters|headquartered|based)\\s*(?:in\\s+|[:：]\\s*)' + name],
    ['country', name + '\\s+(?:corporate\\s+)?headquarters\\b'],
    ['officeCountry', '\\b(?:office|branch)\\s*(?:in\\s+|[:：]\\s*)' + name],
    ['officeCountry', name + '\\s+(?:operating\\s+|sales\\s+|distribution\\s+)?(?:office|branch)\\b'],
    ['exportMarket', '\\b(?:exports?|exporting|ships?|shipping)\\b[^.;:!?]{0,65}?\\bto\\s+' + name],
    ['serviceMarket', '\\b(?:serves?|serving|service markets?|markets served)\\s*(?:[:：]\\s*)?' + name]
  ];
  return declared.flatMap(([field, expression]) => [...text.matchAll(new RegExp(expression + '(?![\\p{L}\\p{N}])', 'giu'))]
    .map((match) => {
      const [excerpt, found] = match;
      return { field, value: names.find((candidate) => normalizeCountryLabel(candidate) === normalizeCountryLabel(found)) || found,
        excerpt, index: match.index };
    }));
}

export function assessCountryScope(facts, target) {
  const targetKey = countryKey(target.country, target);
  const causes = (...rows) => [...new Set(rows.flat().flatMap(({ evidenceIds }) => evidenceIds))];
  const verdict = (status, relation, rows, reasonCode) => ({ status, relation, evidenceIds: causes(rows), reasonCodes: [reasonCode] });
  const locations = facts.filter(({ field }) => field === 'country');
  const importers = facts.filter(({ field }) => field === 'importerCountry');
  const offices = facts.filter(({ field }) => field === 'officeCountry');
  const officeActivity = facts.filter(({ field }) => field === 'officeOperatingCountry');
  const markets = facts.filter(({ field }) => ['exportMarket', 'serviceMarket'].includes(field));
  const keys = (rows) => new Set(rows.map(({ value }) => countryKey(value, target)));
  const contested = [locations, importers].filter((rows) => keys(rows).size > 1 || rows.some(({ status }) => status === 'conflicting'));
  const contestedOffices = offices.filter(({ status }) => status === 'conflicting');
  if (contested.length || contestedOffices.length) {
    return verdict('conflicting', null, [...contested.flat(), ...contestedOffices], 'COUNTRY_CONFLICT');
  }

  const matches = (rows) => rows.filter(({ value }) => targetKey && countryKey(value, target) === targetKey);
  const localImporters = matches(importers);
  if (localImporters.length) return verdict('matched', 'importer_country', localImporters, 'COUNTRY_MATCH_IMPORTER');
  const localLocations = matches(locations);
  if (localLocations.length) return verdict('matched', 'location', localLocations, 'COUNTRY_MATCH_LOCATION');
  const localOffices = matches(offices);
  const localActivity = matches(officeActivity);
  if (localOffices.length && localActivity.length) return verdict('matched', 'office', [...localOffices, ...localActivity], 'COUNTRY_MATCH_OFFICE');
  if (localOffices.length) return verdict('unknown', null, localOffices, 'COUNTRY_OFFICE_ACTIVITY_UNKNOWN');

  const targetMarkets = matches(markets);
  if (locations.length || importers.length) {
    return verdict('mismatched', null, [...locations, ...importers, ...targetMarkets],
      targetMarkets.length ? 'COUNTRY_MARKET_ONLY' : 'COUNTRY_LOCATION_MISMATCH');
  }
  return verdict('unknown', null, targetMarkets, targetMarkets.length ? 'COUNTRY_MARKET_ONLY' : 'COUNTRY_SCOPE_UNKNOWN');
}
