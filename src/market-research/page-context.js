import { createHash } from 'node:crypto';
import { EVIDENCE_EXCERPT_LIMIT, safeEvidenceUrl } from '../evidence/evidence-record.js';
import { publicTarget } from '../lead-discovery/acquisition/page-fetcher.js';
import { describeObservation, hasUnsupportedQualification, marketQualifier, normalizeMarketText, publisherKey } from './observations.js';
import { marketAttributionRecipeVersion, usesLocalizedMarketRules, usesSourceScopedMarketRules } from './recipe.js';

const htmlTag = /<!--[\s\S]*?(?:-->|$)|<\/?([a-z][\w:-]*)\b(?:"[^"]*"|'[^']*'|[^'"<>])*>/gi;
const textLimit = 20000;
const maxSectionDepth = 16;
const entities = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ', ndash: '–', mdash: '—' };
const hiddenTags = new Set(['head', 'script', 'style', 'template', 'noscript', 'svg', 'nav', 'footer']);
const voidTags = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const containers = new Set(['section', 'article']);
const blockTags = new Set(['p', 'div', 'section', 'article', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'tr', 'li', 'br', 'hr', 'main']);
const reproductionMarker = /\b(?:reprinted|reposted|republished|syndicated|reproduced|republication)\b|(?:经授权转载|转载|转引)/iu;
const tableReproduction = /^(?:those|these|the) (?:product |data )?tables? (?:is|are|was|were) (?:reproduced|reprinted|republished)\b/iu;
const namedSelfDescription = /^([\p{Lu}][\p{L}\p{M}\d&.'’-]*(?: [\p{Lu}][\p{L}\p{M}\d&.'’-]*){0,7}) (?:positions|describes|presents|identifies) itself as\b/u;
const sameBlockSelfDescription = /^its (?:site|website) (?:states|says|reports) that\b/iu;
const otherSourceNotice = /^(?:according to|as reported by|as stated by)\b/iu;
const namedBusinessStatement = /^([\p{Lu}][\p{L}\p{M}\d&.'’-]*(?: [\p{Lu}][\p{L}\p{M}\d&.'’-]*){0,7}) (?:supplies|sells|distributes|manufactures|exports|imports|offers|provides)\b/u;
const genericSubject = /^(?:it|this|that|we|our company)$/iu;
const surveyDeclaration = /^We (?:collected|recorded) the following (?:observations|figures|statistics) (?:in|through) our (?:own|original) (?:survey|research)\.$/iu;
const ownRecordsDeclaration = /^We compiled the following (?:figures|statistics) from our own records\.$/iu;
const openingQuote = /^["'“‘«]/u;
const ownLocalBusiness = /^(?:(?:tại |ở |trong )việt nam,? )?(?:công ty )?chúng tôi (?:cung cấp|phân phối|bán|kinh doanh|nhập khẩu)\b|^(?:(?:في|داخل) (?:المملكة العربية السعودية|السعودية)[،,]? )?(?:نحن )?(?:نبيع|نوزع|نورد|نوفر|نستورد)(?![\p{L}\p{M}])/iu;

export function isOriginalResearchDeclaration(quote) {
  return surveyDeclaration.test(quote) || ownRecordsDeclaration.test(quote);
}
const firstPartyPredicate = /^(?:(?:co|company|ltd|limited|llc|inc|corp) )*(?:(?:suppl(?:y|ies)|manufactures?|imports?|distributes?|offers?|sells?)\b|(?:is|are) (?:an?|the) (?:[\p{L}\d]+ ){0,4}(?:manufacturer|supplier|distributor|importer)\b|duoc biet den la nha (?:nhap khau|phan phoi)\b)/u;

const bareSourceLabel = /^(?:original source|originally published by|source|reprinted from|republished from|adapted from|转载自|来源)\s*[:：]?$/iu;

const nativePublishers = 'nhà xuất bản|đơn vị xuất bản|đăng bởi|الناشر|نشر بواسطة';
const nativeSources = 'nguồn gốc|nguồn ban đầu|nguồn|đăng lại từ|tái bản từ|المصدر الأصلي|المصدر|إعادة نشر عن|أعيد نشره عن|نقل عن';
const nativeAttribution = new RegExp('^(' + nativePublishers + '|' + nativeSources + ')\\s*[:：]\\s*(.+?)\\.?$', 'iu');
const nativePublisher = new RegExp('^(?:' + nativePublishers + ')$', 'iu');
const nativeBareSource = new RegExp('^(?:' + nativeSources + ')\\s*[:：]?$', 'iu');
const nativeReproduction = /^(?:đăng lại|tái bản|إعادة نشر|أعيد نشر|نقل عن)(?![\p{L}\p{M}])/iu;
const isReproductionMarker = (quote, recipeVersion) => reproductionMarker.test(quote)
  || usesLocalizedMarketRules(recipeVersion) && nativeReproduction.test(quote);

function attributionClaim(quote, nameLimit = Infinity, allowBare = true, recipeVersion) {
  if (allowBare && isBareSourceLabel(quote, recipeVersion)) return { kind: 'source', name: null };
  if (usesLocalizedMarketRules(recipeVersion)) {
    const match = nativeAttribution.exec(quote);
    if (match) return match[2].length <= nameLimit ? { kind: nativePublisher.test(match[1]) ? 'publisher' : 'source', name: match[2] } : null;
  }
  const match = /^(publisher|published by|original source|originally published by|source|reprinted from|republished from|adapted from|转载自|来源|发布者)[:： ]+(.+?)\.?$/iu.exec(quote);
  if (!match || match[2].length > nameLimit) return null;
  const [, label, name] = match;
  return { kind: /^(?:publisher|published by|发布者)$/i.test(label) ? 'publisher' : 'source', name };
}

export function isAttribution(quote, allowBare = true, recipeVersion) {
  return Boolean(attributionClaim(quote, Infinity, allowBare, recipeVersion) || isReproductionMarker(quote, recipeVersion));
}

export function isBareSourceLabel(quote, recipeVersion) {
  return bareSourceLabel.test(quote) || usesLocalizedMarketRules(recipeVersion) && nativeBareSource.test(quote);
}

export function isSourceDeclaration(quote, recipeVersion) {
  return attributionClaim(quote, Infinity, true, recipeVersion)?.kind === 'source';
}

export function safeOriginalLink(value, finalUrl) {
  if (typeof value !== 'string' || !value.trim() || value.trim().startsWith('#') || value.length > 2048) return null;
  try {
    const url = new URL(value, finalUrl);
    const host = publicTarget(url);
    if (!host.includes('.') && !host.includes(':')) return null;
    return safeEvidenceUrl(url.href);
  } catch {
    return null;
  }
}

// A declared document may indicate an origin. Generic site and service pages do not identify one.
export function qualifiesOriginalDeclaration(link) {
  const segments = new URL(link).pathname.toLowerCase().split('/').filter(Boolean)
    .map((segment) => { try { return decodeURIComponent(segment); } catch { return segment; } });
  return segments.some((segment) => !/^[a-z]{2}(?:-[a-z]{2})?$/iu.test(segment))
    && !segments.some((segment) => /^(?:about|contact|privacy|terms|login|support|cookie|imprint)(?:[-_.].*)?$/iu.test(segment));
}

export function deriveAttribution(records, context, finalUrl, allowBare = true, recipeVersion, publisherContext = null) {
  const scoped = usesSourceScopedMarketRules(recipeVersion);
  const declarations = scoped ? records.filter(({ excerpt }) => !tableReproduction.test(excerpt)) : records;
  const claims = records.flatMap(({ id, excerpt }) => {
    const claim = attributionClaim(excerpt, context === undefined ? 120 : Infinity, allowBare, recipeVersion);
    return claim ? [{ ...claim, id }] : [];
  });
  const names = (kind) => [...new Set(claims.filter((claim) => claim.kind === kind && claim.name).map(({ name }) => name))];
  const publishers = names('publisher');
  const originals = names('source');
  const sitePublisher = scoped && publisherContext && validPublisherContext(publisherContext, finalUrl, recipeVersion)
    ? brandName(publisherContext.siteName) : null;
  const explicitPublisher = publishers.length === 1 && publisherKey(publishers[0]) ? publishers[0] : null;
  const publisher = publishers.length
    ? (sitePublisher && publisherKey(sitePublisher) !== publisherKey(explicitPublisher) ? null : explicitPublisher)
    : sitePublisher;
  const isReproduction = claims.some(({ kind }) => kind === 'source') || declarations.some(({ excerpt }) => isReproductionMarker(excerpt, recipeVersion));
  const originalSource = isReproduction ? (originals.length === 1 && publisherKey(originals[0]) ? originals[0] : null) : publisher;
  const attributionEvidenceIds = records.filter(({ excerpt }) => attributionClaim(excerpt, context === undefined ? 120 : Infinity, allowBare, recipeVersion)
    || isReproductionMarker(excerpt, recipeVersion)).map(({ id }) => id);
  const result = { publisher, originalSource, isReproduction, attributionEvidenceIds };
  // V1 reports did not keep anchor targets. Replay their original attribution policy.
  if (context === undefined) return result;
  const links = new Map(context.map(({ evidenceId, links }) => [evidenceId, links]));
  const originalsWithUrl = claims.filter(({ kind }) => kind === 'source').map(({ id, name }) => {
    const anchored = links.get(id) || [];
    const visible = /^https?:\/\/\S+$/i.test(name) ? safeOriginalLink(name, finalUrl) : null;
    const targets = [...new Set([...anchored, ...(visible ? [visible] : [])])];
    return targets.length === 1 ? targets[0] : null;
  });
  const resolved = new Set(originalsWithUrl);
  const originalSourceUrl = resolved.size === 1 && !resolved.has(null) ? originalsWithUrl[0] : null;
  if (!scoped) return { ...result, originalSourceUrl };
  const attribution = { ...result, originalSourceUrl };
  const evidenceAttribution = scopedEvidenceAttribution(records, context, attribution, Boolean(explicitPublisher), recipeVersion);
  const firstPartyDocument = evidenceAttribution.some(({ kind }) => kind === 'first_party')
    && evidenceAttribution.every(({ kind }) => kind !== 'third_party');
  return { ...attribution, originalSource: isReproduction || firstPartyDocument ? originalSource : null, evidenceAttribution };
}

function scopedEvidenceAttribution(records, context, attribution, hasExplicitPublisher, recipeVersion) {
  const strictOwnership = recipeVersion === marketAttributionRecipeVersion;
  const locations = new Map(context.map((location) => [location.evidenceId, location]));
  const excerpts = new Map(records.map(({ id, excerpt }) => [id, excerpt]));
  const positions = new Map(context.map(({ block, sentence, evidenceId }) => [block + ':' + sentence, evidenceId]));
  const hasTableReprint = records.some(({ excerpt }) => tableReproduction.test(excerpt));
  const ownResearchLocations = strictOwnership ? records.filter(({ excerpt }) => isOriginalResearchDeclaration(excerpt))
    .map(({ id }) => locations.get(id)).filter((location) => location && !location.quoted) : [];
  const { publisher, originalSource, originalSourceUrl, isReproduction } = attribution;
  const ownKey = publisherKey(publisher);
  return records.flatMap(({ id: evidenceId, excerpt }) => {
    const location = locations.get(evidenceId);
    const row = (kind, subject = null, origin = null, url = null) =>
      [{ evidenceId, subject, originalSource: origin, originalSourceUrl: url, kind }];
    if (tableReproduction.test(excerpt) || location?.table && hasTableReprint) return row('reprint');
    if (isAttribution(excerpt, true, recipeVersion)) return [];
    const previousId = location && positions.get(location.block + ':' + (location.sentence - 1));
    const mentionedSubject = namedSelfDescription.exec(excerpt)?.[1] ?? (sameBlockSelfDescription.test(excerpt)
      ? namedSelfDescription.exec(excerpts.get(previousId) || '')?.[1] : null);
    if (mentionedSubject && !/^(?:it|this|that)$/iu.test(mentionedSubject) && publisherKey(mentionedSubject) !== ownKey) {
      return row('third_party', mentionedSubject);
    }
    if (sameBlockSelfDescription.test(excerpt) && !mentionedSubject || otherSourceNotice.test(excerpt)) return [];
    if (isReproduction) return row('reprint', null, originalSource, originalSourceUrl);
    const subject = strictOwnership ? namedBusinessStatement.exec(excerpt)?.[1] : null;
    if (subject && !genericSubject.test(subject) && publisherKey(subject) !== ownKey) return row('third_party', subject);
    if (!ownKey) return [];
    const words = publisherKey(excerpt) || '';
    const predicate = words.startsWith(ownKey + ' ') ? words.slice(ownKey.length + 1) : words.replace(/^(?:we|our company) /u, '');
    const ownBusiness = words !== predicate && firstPartyPredicate.test(predicate.replaceAll('đ', 'd'));
    if (strictOwnership) {
      if (location?.quoted || openingQuote.test(excerpt) || isOriginalResearchDeclaration(excerpt)
        || hasUnsupportedQualification(excerpt, recipeVersion)) return [];
      const ownResearch = location && ownResearchLocations.some((marker) =>
        marker.scope.length === location.scope.length && marker.scope.every((part, index) => part === location.scope[index])
        && (marker.block === location.block && marker.sentence === location.sentence - 1
          || marker.block === location.block - 1 && marker.atEndOfBlock && location.sentence === 0));
      return ownBusiness || ownLocalBusiness.test(excerpt) || ownResearch ? row('first_party', publisher, publisher) : [];
    }
    return hasExplicitPublisher || ownBusiness ? row('first_party', publisher, publisher) : [];
  });
}

function decodeEntities(value) {
  return value.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (match, entity) => {
    if (!entity.startsWith('#')) return entities[entity.toLowerCase()] ?? match;
    const hex = entity[1].toLowerCase() === 'x';
    const code = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : match;
  });
}

function* attributes(tag) {
  for (const match of tag.matchAll(/\s+([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
    yield [match[1].toLowerCase(), decodeEntities(match[2] ?? match[3] ?? match[4] ?? '')];
  }
}

function anchorHref(tag) {
  for (const [name, value] of attributes(tag)) {
    if (name === 'href') return value;
  }
  return null;
}

function ignoresPageContent(tag) {
  for (const [name, value] of attributes(tag)) {
    if (name === 'hidden' || (name === 'aria-hidden' && /^true$/iu.test(value.trim()))
      || (name === 'role' && /(?:^|\s)(?:navigation|menu|menubar|banner|contentinfo)(?=\s|$)/iu.test(value))
      || (['class', 'id'].includes(name) && /(?:^|[\s_-])(?:nav(?:bar|igation)?|menu|breadcrumb)(?=[\s_-]|$)/iu.test(value))
      || (name === 'style' && /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\b/iu.test(value))) return true;
  }
  return false;
}

const brandName = (value) => value.split(/\s+[|—–-]\s+/u).at(-1);
const siteLabel = (value) => typeof value === 'string' && value.length <= 180 && Boolean(publisherKey(value))
  && value === normalizeMarketText(value);
const homePath = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/?)?$/iu;
const copyrightName = (text) => /^(?:all rights reserved to (.+?)(?: \| \d{4})?|© \d{4} (.+?)\. All rights reserved\.)$/iu.exec(text)?.slice(1).find(Boolean);

export function validPublisherContext(value, finalUrl, recipeVersion) {
  if (value === null) return true;
  if (!value || Object.keys(value).length !== 3 || !siteLabel(value.siteName)
    || !value.canonicalUrl || safeOriginalLink(value.canonicalUrl, finalUrl) !== value.canonicalUrl
    || value.canonicalUrl !== safeOriginalLink(finalUrl, finalUrl)) return false;
  const cue = value.corroboration;
  if (!cue || Object.keys(cue).length !== 3 || !siteLabel(cue.text)) return false;
  const expected = publisherKey(brandName(value.siteName));
  if (cue.kind === 'copyright') return recipeVersion !== marketAttributionRecipeVersion
    && Boolean(expected && cue.url === null && publisherKey(copyrightName(cue.text)) === expected);
  if (cue.kind !== 'home_logo' || !cue.url || safeOriginalLink(cue.url, finalUrl) !== cue.url) return false;
  const home = new URL(cue.url);
  return Boolean(expected && home.origin === new URL(finalUrl).origin && !home.search && homePath.test(home.pathname)
    && publisherKey(brandName(cue.text).replace(/^logo\s+|\s+logo$/giu, '')) === expected);
}

function readPublisherContext(html, finalUrl, blocks, recipeVersion) {
  const canonicals = new Set();
  const siteNames = new Set();
  const cues = [];
  const hidden = [];
  let head = false;
  let headerDepth = 0;
  let homeUrl = null;
  for (const [tag, rawName] of html.matchAll(htmlTag)) {
    const name = rawName?.toLowerCase();
    if (!name) continue;
    const close = tag.startsWith('</');
    if (hidden.length) {
      const current = hidden.at(-1);
      if (close && name === current) hidden.pop();
      else if (!close && !rawTextTags.has(current) && (name === current || rawTextTags.has(name))) hidden.push(name);
      continue;
    }
    if (!close && !voidTags.has(name) && (rawTextTags.has(name) || name !== 'head' && hiddenTags.has(name) || ignoresPageContent(tag))) {
      hidden.push(name);
      continue;
    }
    if (name === 'head') head = !close;
    if (head && (name === 'meta' || name === 'link')) {
      const attrs = new Map(attributes(tag));
      if (name === 'meta' && /^og:site_name$/iu.test(attrs.get('property'))) {
        siteNames.add(normalizeMarketText(attrs.get('content') ?? ''));
      } else if (name === 'link' && /^canonical$/iu.test(attrs.get('rel'))) {
        canonicals.add(safeOriginalLink(attrs.get('href'), finalUrl));
      }
    }
    if (name === 'header') headerDepth = Math.max(0, headerDepth + (close ? -1 : 1));
    if (!headerDepth) continue;
    if (name === 'a') homeUrl = close ? null : safeOriginalLink(anchorHref(tag), finalUrl);
    if (name === 'img' && homeUrl && !ignoresPageContent(tag)) {
      const text = normalizeMarketText(new Map(attributes(tag)).get('alt') ?? '');
      cues.push({ kind: 'home_logo', text, url: homeUrl });
    }
  }
  if (siteNames.size !== 1 || canonicals.size !== 1) return null;
  const [siteName] = siteNames;
  const [canonicalUrl] = canonicals;
  for (const { text } of blocks) {
    if (copyrightName(text)) cues.push({ kind: 'copyright', text, url: null });
  }
  return cues.map((corroboration) => ({ canonicalUrl, siteName, corroboration }))
    .find((cue) => validPublisherContext(cue, finalUrl, recipeVersion)) ?? null;
}

function htmlBlocks(html, recipeVersion) {
  const blocks = [];
  const hidden = [];
  const sections = [{ tag: null, prefix: [], headings: [] }];
  let headingLevel = 0;
  let activeHeading = null;
  let catalogRole = null;
  let listDepth = 0;
  const sourceScoped = usesSourceScopedMarketRules(recipeVersion);
  let tableDepth = 0;
  const trackQuotes = recipeVersion === marketAttributionRecipeVersion;
  let quoteDepth = 0;
  let lineQuoted = false;
  let anchorDepth = 0;
  let scopeId = 0;
  let overflow = 0;
  let truncated = false;
  let line = '';
  let outsideLink = '';
  let linkText = false;
  let candidateHref = null;
  let sourceAnchor = null;
  let cursor = 0;
  const currentScope = () => {
    const { prefix, headings } = sections.at(-1);
    return [...prefix, ...headings.map(({ id }) => id)];
  };
  const appendLine = (value) => {
    line += value;
    if (anchorDepth) linkText ||= Boolean(value.trim());
    else outsideLink += value;
  };
  const flush = () => {
    const text = normalizeMarketText(decodeEntities(line));
    if (text) {
      if (headingLevel) {
        const { headings } = sections.at(-1);
        while (headings.at(-1)?.level >= headingLevel) headings.pop();
        headings.push({ level: headingLevel, id: ++scopeId });
      }
      const catalogLabel = Boolean(activeHeading || catalogRole || listDepth || linkText && !normalizeMarketText(decodeEntities(outsideLink)));
      blocks.push({ text, scope: currentScope(), sourceAnchor, catalogLabel,
        ...(sourceScoped ? { table: tableDepth > 0 } : {}), ...(trackQuotes ? { quoted: lineQuoted || quoteDepth > 0 } : {}) });
    }
    line = '';
    lineQuoted = false;
    outsideLink = '';
    linkText = false;
    candidateHref = null;
    sourceAnchor = null;
  };
  for (const match of html.matchAll(htmlTag)) {
    const name = match[1]?.toLowerCase();
    if (!hidden.length && !overflow) appendLine(html.slice(cursor, match.index));
    cursor = match.index + match[0].length;
    if (!name) continue;
    const close = match[0].startsWith('</');
    if (hidden.length) {
      const current = hidden.at(-1);
      if (close && name === current) hidden.pop();
      else if (!close && !['script', 'style'].includes(current)
        && (name === current || ['script', 'style'].includes(name))) hidden.push(name);
      continue;
    }
    if (hiddenTags.has(name) || (!close && !voidTags.has(name) && ignoresPageContent(match[0]))) {
      if (!close) hidden.push(name);
      continue;
    }
    if (overflow) {
      if (containers.has(name)) overflow += close ? -1 : 1;
      continue;
    }
    if (name === 'br' && line.length <= 256 && isBareSourceLabel(normalizeMarketText(decodeEntities(line)), recipeVersion)) {
      line += ' ';
      continue;
    }
    // A role-marked label can wrap other blocks, including nested elements with the same tag.
    if (catalogRole?.name === name) {
      catalogRole.depth += close ? -1 : 1;
      if (!catalogRole.depth) {
        flush();
        catalogRole = null;
      }
    } else if (!catalogRole && !close && !voidTags.has(name)
      && [...attributes(match[0])].some(([key, value]) => key === 'role' && /^(?:heading|listitem)$/iu.test(value.trim()))) {
      flush();
      catalogRole = { name, depth: 1 };
    }
    if (close && ['ol', 'ul'].includes(name) && listDepth) {
      flush();
      listDepth = 0;
    }
    if (blockTags.has(name)) {
      flush();
      if (/^h[1-6]$/u.test(name)) activeHeading = close ? null : name;
      if (name === 'li') listDepth = close ? 0 : 1;
      if (name === 'hr') blocks.push({ text: '', scope: currentScope(), sourceAnchor: null });
      if (containers.has(name)) {
        if (close && sections.at(-1).tag === name) sections.pop();
        else if (!close && sections.length > maxSectionDepth) {
          overflow = 1;
          truncated = true;
        } else if (!close) sections.push({ tag: name, prefix: [...currentScope(), ++scopeId], headings: [] });
      }
      headingLevel = !close && /^h[1-6]$/.test(name) ? Number(name[1]) : 0;
    } else if (trackQuotes && (name === 'blockquote' || name === 'q')) {
      if (name === 'blockquote') flush();
      else lineQuoted ||= !close || quoteDepth > 0;
      quoteDepth = Math.max(0, quoteDepth + (close ? -1 : 1));
    } else if (sourceScoped && name === 'table') {
      flush();
      tableDepth = Math.max(0, tableDepth + (close ? -1 : 1));
    } else if (name === 'a') {
      anchorDepth = close ? Math.max(0, anchorDepth - 1) : anchorDepth + 1;
      if (!close && sourceAnchor && !sourceAnchor.nextAnchor) {
        sourceAnchor.nextAnchor = { start: normalizeMarketText(decodeEntities(line)).length };
      } else if (!close && line.length <= 256 && isBareSourceLabel(normalizeMarketText(decodeEntities(line)), recipeVersion)) {
        candidateHref = anchorHref(match[0]);
      } else if (close && candidateHref) {
        const excerpt = normalizeMarketText(decodeEntities(line));
        if (attributionClaim(excerpt, Infinity, true, recipeVersion)?.name) sourceAnchor = { excerpt, href: candidateHref };
        candidateHref = null;
      } else if (close && sourceAnchor?.nextAnchor && sourceAnchor.nextAnchor.end === undefined) {
        sourceAnchor.nextAnchor.end = normalizeMarketText(decodeEntities(line)).length;
      }
    } else if (['td', 'th'].includes(name)) line += ' ';
  }
  if (!hidden.length && !overflow) {
    appendLine(html.slice(cursor));
    flush();
  }
  return { blocks, truncated };
}

const rawTextTags = new Set(['script', 'style', 'title', 'textarea', 'iframe', 'xmp', 'noembed', 'noframes']);
const articleSchema = /^https?:\/\/schema\.org\/(?:article|newsarticle|blogposting)$/iu;

function scopeMarketArticle(html) {
  const hidden = [];
  let articleDepth = 0;
  let candidate = null;
  for (const match of html.matchAll(htmlTag)) {
    const name = match[1]?.toLowerCase();
    if (!name) continue;
    const close = match[0].startsWith('</');
    if (hidden.length) {
      const current = hidden.at(-1);
      if (close && name === current) hidden.pop();
      else if (!close && !rawTextTags.has(current) && (name === current || rawTextTags.has(name))) hidden.push(name);
      continue;
    }
    if (!close && !voidTags.has(name) && (hiddenTags.has(name) || rawTextTags.has(name)
      || name === 'aside' || name === 'header' || ignoresPageContent(match[0]))) {
      hidden.push(name);
      continue;
    }
    if (name !== 'article') continue;
    if (!close) {
      articleDepth++;
      const type = [...attributes(match[0])].find(([key]) => key === 'itemtype')?.[1];
      if (!type?.split(/\s+/u).some((part) => articleSchema.test(part))) continue;
      // Multiple typed articles could be independent stories on a listing page.
      if (candidate) return null;
      candidate = { start: match.index, depth: articleDepth };
    } else if (articleDepth > 0) {
      if (candidate?.depth === articleDepth && candidate.end === undefined) candidate.end = match.index + match[0].length;
      articleDepth--;
    }
  }
  return candidate?.end ? candidate : null;
}

export function readMarketPage(page, finalUrl, input, recipeVersion) {
  const rawHtml = typeof page.html === 'string' ? page.html : '';
  const plain = /^text\/plain\b/i.test(page.contentType || '');
  const sourceScoped = usesSourceScopedMarketRules(recipeVersion);
  const article = !plain && sourceScoped ? scopeMarketArticle(rawHtml) : null;
  let html = article ? rawHtml.slice(article.start, article.end) : rawHtml;
  let parsed = plain
    ? { blocks: html.split(/\r?\n/).map((line) => ({ text: normalizeMarketText(line), scope: [], sourceAnchor: null })).filter(({ text }) => text), truncated: false }
    : htmlBlocks(html, recipeVersion);
  // An external declaration or qualification can govern the article even when it sits outside the article element.
  const outerNotes = article && htmlBlocks(rawHtml.slice(0, article.start) + '<hr>' + rawHtml.slice(article.end), recipeVersion)
    .blocks.some(({ text }) => marketQualifier(text, recipeVersion) || isAttribution(text, true, recipeVersion));
  if (article && (outerNotes || !parsed.blocks.some(({ text, catalogLabel }) => text && !catalogLabel))) {
    html = rawHtml;
    parsed = htmlBlocks(html, recipeVersion);
  }
  const { blocks } = parsed;
  const content = blocks.filter(({ text }) => !isAttribution(text, true, recipeVersion));
  const bodyHash = blocks.length ? createHash('sha256').update((content.length ? content : blocks).map(({ text }) => text).join(' ')).digest('hex') : null;
  const fragments = [];
  let consumed = 0;
  let truncated = parsed.truncated;
  for (const [block, { text, scope, sourceAnchor, catalogLabel, table, quoted }] of blocks.entries()) {
    if (!text) continue;
    const available = textLimit - consumed;
    if (available <= 0) { truncated = true; break; }
    const exceedsLimit = text.length > available;
    const bounded = exceedsLimit ? text.slice(0, available) : text;
    const sentences = pageSentences(bounded, sourceAnchor, finalUrl, input, recipeVersion);
    const sourceContext = {
      ...(sourceScoped ? { table: Boolean(table) } : {}),
      ...(recipeVersion === marketAttributionRecipeVersion ? { quoted: Boolean(quoted) } : {})
    };
    if (exceedsLimit) sentences.pop();
    consumed += text.length + 1;
    for (const [sentence, { excerpt, links }] of sentences.entries()) {
      if (!excerpt) continue;
      const atEndOfBlock = !exceedsLimit && sentence === sentences.length - 1;
      if (excerpt.length > EVIDENCE_EXCERPT_LIMIT) {
        // An explicit scope marker at the start of a long paragraph can still constrain later readings.
        const prefix = excerpt.slice(0, EVIDENCE_EXCERPT_LIMIT).trimEnd();
        if (marketQualifier(prefix, recipeVersion) || isAttribution(prefix, true, recipeVersion)) {
          fragments.push({ excerpt: prefix, block, sentence, scope, links, atEndOfBlock: false, ...sourceContext });
        }
        truncated = true;
        continue;
      }
      fragments.push({ excerpt, block, sentence, scope, links, atEndOfBlock, catalogLabel, ...sourceContext });
    }
    if (exceedsLimit) {
      truncated = true;
      break;
    }
  }
  const publisherContext = !plain && sourceScoped ? readPublisherContext(rawHtml, finalUrl, blocks, recipeVersion) : null;
  return { fragments, bodyHash, truncated, ...(html !== rawHtml ? { catalogHtml: html } : {}),
    ...(sourceScoped ? { publisherContext } : {}) };
}

const sentenceBoundary = /(?<=[.!?。！？])\s+(?=[\p{Lu}\p{Script=Han}])/u;
const localizedSentenceBoundary = /(?<=[.!?。！？؟])\s+(?=[\p{Lu}\p{Script=Han}\p{Script=Arabic}])/u;
const sourceScopedSentenceBoundary = /(?<=[.!?。！？؟])(?!(?<=\bCo\.)\s+Ltd\.(?=\s|$))\s+(?=[\p{Lu}\p{Script=Han}\p{Script=Arabic}])/u;
const referenceSentenceLead = /^(?:please\s+)?(?:see|read|browse|consult|visit|refer\s+to)(?:\s+(?:our|the))?$/iu;
const sourceCoordinator = /^(?:and|or)(?:\s+also)?$/iu;

function hasStandaloneMarketSentence(sentence, start, nextAnchor, input, recipeVersion) {
  if (!input || sentence.length > EVIDENCE_EXCERPT_LIMIT || nextAnchor.start <= start || nextAnchor.end === undefined) return false;
  // A link inside the sentence must be followed by prose, so a trailing candidate label stays ambiguous.
  if (nextAnchor.start < start + sentence.length && !/\p{L}/u.test(sentence.slice(nextAnchor.end - start))) return false;
  const observation = describeObservation({ excerpt: sentence, sourceType: 'public_page' }, input, recipeVersion);
  return observation?.country === 'target' && observation.product === 'target';
}

function pageSentences(text, sourceAnchor, finalUrl, input, recipeVersion) {
  const boundary = usesSourceScopedMarketRules(recipeVersion) ? sourceScopedSentenceBoundary
    : usesLocalizedMarketRules(recipeVersion) ? localizedSentenceBoundary : sentenceBoundary;
  let segments;
  if (sourceAnchor && text.startsWith(sourceAnchor.excerpt)) {
    const afterAnchor = text.slice(sourceAnchor.excerpt.length);
    const tail = afterAnchor.trimStart();
    const [continuation, ...later] = tail.split(boundary);
    const terminator = /^[.!?。！？](?=\s|$)/u.exec(tail)?.[0];
    const boundaryAtAnchorEnd = boundary.exec(sourceAnchor.excerpt.slice(-1) + afterAnchor)?.index === 1;
    const { nextAnchor } = sourceAnchor;
    const nextAnchorLead = nextAnchor ? text.slice(sourceAnchor.excerpt.length, nextAnchor.start).trim() : '';
    // A coordination-only lead connects the sources. A longer lead can be part of a market sentence.
    const separateSentence = boundaryAtAnchorEnd && !sourceCoordinator.test(nextAnchorLead) && (!nextAnchor
      || referenceSentenceLead.test(nextAnchorLead)
      || hasStandaloneMarketSentence(continuation, text.length - tail.length, nextAnchor, input, recipeVersion));
    if (!tail || terminator || separateSentence) {
      const target = safeOriginalLink(sourceAnchor.href, finalUrl);
      const rest = tail.slice(terminator?.length ?? 0).trim();
      return [{ excerpt: sourceAnchor.excerpt, links: target ? [target] : [] }, ...(rest ? pageSentences(rest, null, finalUrl, input, recipeVersion) : [])];
    }
    // A continuing declaration is unresolved. Keep its text together across punctuation in the first label.
    const declaration = text.slice(0, text.length - tail.length + continuation.length);
    segments = [declaration, ...later];
  } else {
    segments = attributionClaim(text, Infinity, true, recipeVersion)?.kind === 'publisher' ? [text] : text.split(boundary);
  }
  // An unrecognized qualifier in a mixed block must not make an isolated reading look unconditional.
  const preserveBlock = segments.length > 1 && segments.some((segment) => hasUnsupportedQualification(segment, recipeVersion) && !marketQualifier(segment, recipeVersion));
  return (preserveBlock ? [text] : segments).map((excerpt) => ({ excerpt, links: [] }));
}

function adjacentReference(marker, locations) {
  if (marker.sentence > 0) {
    return locations.find(({ block, sentence }) => block === marker.block && sentence === marker.sentence - 1);
  }
  // A closing section can be followed by a reference to its last sentence. Never enter a new section.
  return locations.find(({ block, atEndOfBlock, scope }) => block === marker.block - 1 && atEndOfBlock
    && marker.scope.every((part, index) => scope[index] === part));
}

export function qualifiersByEvidence(documents, records, previousRecipe = false, recipeVersion) {
  const byId = new Map(records.map((record) => [record.id, record]));
  const related = new Map();
  for (const { evidenceContext = [] } of documents) {
    const qualifiers = evidenceContext.flatMap((location) => {
      const record = byId.get(location.evidenceId);
      const marker = record && marketQualifier(record.excerpt, recipeVersion);
      if (!marker) return [];
      let target = null;
      if (!previousRecipe && marker.direction === 'previous') {
        let previous = adjacentReference(location, evidenceContext);
        // Consecutive direct references can share a figure, without looking past an unrelated sentence.
        while (previous && marketQualifier(byId.get(previous.evidenceId).excerpt, recipeVersion)?.direction === 'previous') {
          previous = adjacentReference(previous, evidenceContext);
        }
        target = previous?.evidenceId;
      }
      return [{ ...marker, location, record, target }];
    });
    for (const location of evidenceContext) {
      const matching = qualifiers.filter(({ direction, location: qualifier, target }) => {
        if (qualifier.evidenceId === location.evidenceId) return false;
        if (direction === 'document') return true;
        if (direction === 'previous' && !previousRecipe) return location.evidenceId === target;
        if (!qualifier.scope.every((id, index) => location.scope[index] === id)) return false;
        const before = qualifier.block < location.block || (qualifier.block === location.block && qualifier.sentence < location.sentence);
        if (direction === 'previous') {
          return qualifier.scope.length === location.scope.length && !before && qualifier.block - location.block <= 1;
        }
        return direction === 'section' || (direction === 'preceding' ? !before : before);
      });
      if (matching.length) related.set(location.evidenceId, matching);
    }
  }
  return related;
}
