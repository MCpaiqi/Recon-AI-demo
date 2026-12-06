import { EVIDENCE_EXCERPT_LIMIT } from '../evidence/evidence-record.js';
import { hasUnsupportedQualification, marketQualifier, matchesCatalogTitle, normalizeMarketText } from './observations.js';
import { isAttribution, isBareSourceLabel, safeOriginalLink } from './page-context.js';
import { foldMarketSearchText, marketProductAliases } from './product-lexicon.js';
import { usesSourceScopedMarketRules } from './recipe.js';

export const CATALOG_ENTRY_LIMIT = 4;
const htmlLimit = 400_000;
const depthLimit = 64;
const textLimit = EVIDENCE_EXCERPT_LIMIT + 3;
const headings = /^h[1-6]$/;
const hiddenTags = new Set(['head', 'template', 'svg', 'nav', 'header', 'footer', 'iframe', 'select', 'button', 'address', 'datalist', 'canvas']);
const rawTags = new Set(['script', 'style', 'noscript', 'title', 'textarea', 'xmp']);
const voidTags = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const blocks = new Set(['body', 'main', 'article', 'section', 'aside', 'div', 'p', 'ul', 'ol', 'li', 'dl', 'dt', 'dd',
  'figure', 'figcaption', 'blockquote', 'table', 'tbody', 'thead', 'tfoot', 'tr', 'td', 'th']);
const watchedAttributes = new Set(['href', 'class', 'id', 'role', 'hidden', 'aria-hidden', 'style']);
const excludedRole = /(?:^|\s)(?:navigation|menu|menubar|banner|contentinfo|search|doc-noteref|doc-biblioref)(?=\s|$)/i;
const excludedClassOrId = /(?:^|[\s_-])(?:nav(?:bar|igation|menu)?|(?:top|side)nav|(?:sub|main|mobile)?menu|(?:site)?footer|(?:site|page|global|main)[_-]header|breadcrumb|pagination|attribution|sources?|references?|citations?|hidden|sr-only|visually-hidden)(?=[\s_-]|$)/i;
const entities = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ', ndash: '–', mdash: '—',
  times: '×', middot: '·', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“' };

function decodeEntities(text) {
  return text.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (encoded, entity) => {
    if (!entity.startsWith('#')) {
      const name = entity.toLowerCase();
      return Object.hasOwn(entities, name) ? entities[name] : encoded;
    }
    const hex = entity[1].toLowerCase() === 'x';
    const code = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : encoded;
  });
}

function readAttributes(text) {
  const attributes = {};
  for (const match of text.matchAll(/([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
    const name = match[1].toLowerCase();
    if (watchedAttributes.has(name) && !Object.hasOwn(attributes, name)) {
      attributes[name] = decodeEntities(match[2] ?? match[3] ?? match[4] ?? '');
    }
  }
  return attributes;
}

function isHidden(name, attributes) {
  const { role = '', class: classes = '', id = '', style = '' } = attributes;
  const markers = (classes + ' ' + id).replace(/([a-z])([A-Z])/g, '$1-$2');
  return hiddenTags.has(name) || Object.hasOwn(attributes, 'hidden') || /^\s*true\s*$/i.test(attributes['aria-hidden'] || '')
    || excludedRole.test(role) || excludedClassOrId.test(markers)
    || /(?:^|;)\s*(?:display\s*:\s*none|(?:content-)?visibility\s*:\s*hidden)(?:\s*!important)?\s*(?=;|$)/i.test(style);
}

function appendText(left, right) {
  if (left.length >= textLimit) return left;
  return (left + right).replace(/\s+/gu, ' ').slice(0, textLimit);
}

function addEntry(entries, entry) {
  const index = entries.findIndex(({ key }) => key === entry.key);
  if (index !== -1) {
    if (entries[index].position <= entry.position) return;
    entries.splice(index, 1);
  }
  entries.push(entry);
  entries.sort((left, right) => left.position - right.position);
  if (entries.length > CATALOG_ENTRY_LIMIT) entries.pop();
}

const reportLabels = [
  /\b(?:market|industry) (?:size|share|growth|revenue|research|reports?|analysis|forecasts?|outlook|snapshot|overview|trends?|segmentation)\b/u,
  /\bresearch reports?\b/u,
  /(?:市场|行业)(?:规模|份额|增长|营收|研究|报告|分析|预测|展望|概况|趋势|细分)/u
];

export function matchesCatalogEntryTitle(title, input, recipeVersion) {
  if (!matchesCatalogTitle(title, input, recipeVersion)) return false;
  if (!usesSourceScopedMarketRules(recipeVersion)) return true;
  const label = foldMarketSearchText(title);
  if (reportLabels.some((pattern) => pattern.test(label))) return false;
  // A trailing category identifies a market topic when it directly follows the product name.
  const subject = label.match(/^(.*?)(?: (?:markets?|industry)|市场|行业)$/u)?.[1];
  if (!subject) return true;
  return !marketProductAliases(input.product).map(foldMarketSearchText).some((product) =>
    /\p{Script=Han}/u.test(product) ? subject.endsWith(product) : (' ' + subject).endsWith(' ' + product));
}

// Keep only the earliest unique titles. No product link is followed by this parser.
export function readCatalogEntries(html, finalUrl, input, recipeVersion) {
  if (typeof html !== 'string' || !html || typeof input?.product !== 'string') return [];
  const source = html.slice(0, htmlLimit);
  const truncated = html.length > source.length;
  const root = { name: '', inlineText: '', inlineLinks: [] };
  const stack = [root];
  root.block = root;
  const entries = [];
  let cursor = 0;
  let excessDepth = 0;

  function collectText(raw) {
    const frame = stack.at(-1);
    if (frame.hidden || excessDepth || !raw) return;
    const text = decodeEntities(raw);
    if (frame !== root) frame.text = appendText(frame.text, text);
    if (!frame.anchor) frame.block.inlineText = appendText(frame.block.inlineText, text);
  }

  function flushLinks(block) {
    // A link in prose or attribution text is a reference, even when its label names the product.
    if (!block.inlineText.trim() && block.name !== 'p' && block.name !== 'blockquote') {
      for (const entry of block.inlineLinks) addEntry(entries, entry);
    }
    block.inlineText = '';
    block.inlineLinks = [];
  }

  function qualifyingEntry(frame, title, context, href) {
    if (!title || frame.text.trim().length > EVIDENCE_EXCERPT_LIMIT || !matchesCatalogEntryTitle(title, input, recipeVersion)) return null;
    return { title, context, productUrl: safeOriginalLink(href, finalUrl), position: frame.position,
      key: title.normalize('NFKC').toLowerCase() };
  }

  function finishFrame() {
    const frame = stack.pop();
    if (frame.hidden) return;
    const parent = stack.at(-1);
    const title = frame.text.length < textLimit ? normalizeMarketText(frame.text) : '';
    const innerLink = frame.link?.title === title ? frame.link.href : null;

    if (frame.kind && !frame.structuredChild && !frame.reference) {
      const entry = qualifyingEntry(frame, title, frame.kind, frame.anchor?.href ?? innerLink);
      if (entry) addEntry(entries, entry);
    }
    if (frame.name === 'a' && frame.href && title) {
      frame.link = { title, href: frame.href };
      if (!frame.structuredChild && !frame.kind && !frame.block.kind && !frame.reference && !frame.href.trim().startsWith('#')) {
        const entry = qualifyingEntry(frame, title, 'product_link', frame.href);
        if (entry) addEntry(frame.block.inlineLinks, entry);
      }
    }
    if (frame.block === frame) {
      flushLinks(frame);
      if (!frame.structuredChild && !frame.kind) {
        const qualifier = marketQualifier(title, recipeVersion);
        parent.block.followingReference = isBareSourceLabel(title, recipeVersion)
          || qualifier?.kind === 'illustration' || qualifier?.kind === 'denial';
      }
    }
    if (parent === root) return;

    parent.text = appendText(parent.text, frame.block === frame ? ' ' + frame.text + ' ' : frame.text);
    parent.structuredChild ||= Boolean(frame.kind || frame.structuredChild);
    if (frame.link && !parent.link) parent.link = frame.link;
  }

  const tags = /<!--[\s\S]*?(?:-->|$)|<![^>]*>|<(?<closing>\/)?(?<name>[a-z][\w:-]*)(?<attributes>(?:"[^"]*"|'[^']*'|[^'"<>])*?)>/gi;
  for (const match of source.matchAll(tags)) {
    if (match.index < cursor) continue;
    collectText(source.slice(cursor, match.index));
    cursor = match.index + match[0].length;
    const { name: rawName, closing, attributes: attributeText } = match.groups;
    if (!rawName) continue;
    const name = rawName.toLowerCase();
    if (voidTags.has(name)) {
      if (!closing && (name === 'br' || name === 'hr')) collectText(' ');
      continue;
    }
    if (rawTags.has(name)) {
      if (closing) continue;
      const end = new RegExp('</' + name + '\\s*>', 'gi');
      end.lastIndex = cursor;
      const close = end.exec(source);
      cursor = close ? end.lastIndex : source.length;
      continue;
    }
    if (excessDepth) {
      excessDepth += closing ? -1 : 1;
      continue;
    }
    if (closing) {
      for (let index = stack.length - 1; index > 0; index--) {
        if (stack[index].name === name) {
          while (stack.length > index) finishFrame();
          break;
        }
        if (stack[index].hidden && !stack[index - 1].hidden) break;
      }
      continue;
    }
    if (name === 'li') {
      // The previous list item may omit its closing tag.
      for (let index = stack.length - 1; index > 0; index--) {
        if (['ol', 'ul'].includes(stack[index].name)) break;
        if (stack[index].name === 'li') {
          while (stack.length > index) finishFrame();
          break;
        }
        if (stack[index].hidden && !stack[index - 1].hidden) break;
      }
    }

    const parent = stack.at(-1);
    if (stack.length >= depthLimit) {
      excessDepth = 1;
      for (const frame of stack.slice(1)) frame.text = ' '.repeat(textLimit);
      continue;
    }
    const attributes = readAttributes(attributeText);
    if (parent.hidden || isHidden(name, attributes)) {
      stack.push({ name, hidden: true });
      continue;
    }
    const role = attributes.role?.trim().toLowerCase();
    const kind = headings.test(name) || role === 'heading' ? 'heading' : name === 'li' || role === 'listitem' ? 'list_item' : null;
    const isBlock = kind || blocks.has(name);
    const href = name === 'a' ? attributes.href : null;
    const prefix = parent.block.inlineText.trim();
    const startsCandidate = name === 'a' || isBlock;
    const reference = parent.reference || startsCandidate
      && (parent.block.followingReference || isAttribution(prefix, true, recipeVersion) || hasUnsupportedQualification(prefix, recipeVersion));
    if (startsCandidate) parent.block.followingReference = false;
    if (isBlock && !parent.anchor) flushLinks(parent.block);
    const frame = { name, kind, position: match.index, text: '', block: parent.block, anchor: parent.anchor, reference, href };
    if (isBlock) Object.assign(frame, { block: frame, inlineText: '', inlineLinks: [] });
    if (name === 'a') frame.anchor = frame;
    stack.push(frame);
  }
  if (!truncated && !excessDepth) {
    collectText(source.slice(cursor));
    while (stack.length > 1) finishFrame();
    flushLinks(root);
  }
  return entries.map(({ title, context, productUrl }) => ({ title, productUrl, context }));
}
