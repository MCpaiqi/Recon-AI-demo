export function extractContacts(html) {
  const source = String(html || '');
  const emails = matches(source, /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi)
    .map((value) => value.toLowerCase());
  const phoneHrefs = matches(source, /href=["']tel:([^"']+)["']/gi, 1).map(decodeURIComponentSafe);
  const visiblePhones = matches(stripTags(source), /(?:\+?\d[\d\s().-]{6,}\d)/g)
    .filter((value) => digits(value).length >= 7 && digits(value).length <= 16);
  const whatsapp = [
    ...matches(source, /(?:wa\.me\/|api\.whatsapp\.com\/send\?phone=)(\+?\d{7,16})/gi, 1),
    ...matches(source, /href=["'](?:whatsapp:|https?:\/\/[^"']*whatsapp[^"']*phone=)(\+?\d{7,16})/gi, 1)
  ].map((value) => `+${digits(value)}`).filter((value) => value.length >= 8);
  return {
    email: unique(emails),
    phone: unique([...phoneHrefs, ...visiblePhones].map(cleanPhone).filter(Boolean)),
    whatsapp: unique(whatsapp),
    linkedin: firstUrl(source, /https?:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/company\/[A-Z0-9_.%/-]+/gi),
    facebook: firstUrl(source, /https?:\/\/(?:www\.)?facebook\.com\/[A-Z0-9_.%/-]+/gi)
  };
}

const contactBlocks = new Set(['a', 'p', 'li', 'dd', 'address', 'td', 'div']);
const inlineContactTags = new Set(['span', 'small']);
const sectionTags = new Set(['body', 'main', 'section', 'article', 'aside', 'footer', 'nav']);
const scopeTags = new Set([...sectionTags, ...contactBlocks, 'header', 'ul', 'ol', 'dl', 'dt', 'tr',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
const ownershipNote = /[:：]$|\b(?:belongs? to|contacts? for)\b|\b(?:distributor|reseller|partner|supplier|agent)\s+contacts?\s*[:：-]/i;

const creditAction = '(?:design(?:ed)?|develop(?:ed|ment)?|maintain(?:ed)?|host(?:ed)?)';
const websiteCredit = new RegExp('\\b(?:(?:website|site|web)\\s+' + creditAction
  + '(?:\\s*(?:,|&|and)\\s*' + creditAction + ')*\\s+by|powered\\s+by)\\b[^.!?;@\\d]{0,80}$', 'i');

export function describesWebsiteCredit(text) {
  return websiteCredit.test(text);
}

// Keep local labels with a contact without changing the existing flat extraction.
export function contactEvidenceBlocks(html, { includeContactCredits = false } = {}) {
  const source = String(html).replace(/<!--[\s\S]*?-->|<(script|style|template|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ');
  const root = { tag: '', headings: [], note: '', parts: [], textFrom: 0, sectionStart: 0 };
  const stack = [root];
  const blocks = [];
  const setHeading = (scope, heading) => {
    scope.headings = scope.headings.filter(({ level }) => level < heading.level);
    scope.headings.push(heading);
    scope.note = '';
  };
  const labelsFrom = (scopes) => scopes.slice().reverse().flatMap(({ note, label, headings }) =>
    [note, label, ...headings.slice().reverse().map(({ text }) => text)].filter(Boolean));
  const close = (end, through = end) => {
    const node = stack.pop();
    const parent = stack.at(-1);
    const trailingText = source.slice(node.textFrom, end);
    node.parts.push(trailingText);
    const content = node.tag === 'address' ? source.slice(node.start, end) : node.parts.join(' ');
    node.text = stripTags(content).trim().replace(/\s+/g, ' ');
    parent.textFrom = through;
    if (includeContactCredits && inlineContactTags.has(node.tag)) {
      if (node.hasContent) {
        parent.hasContent = true;
      } else {
        // Text-only wrappers do not interrupt a label immediately before a contact.
        const text = node.inlineTail ? (node.inlineTail + ' ' + stripTags(trailingText)).trim() : node.text;
        parent.inlinePrefix = node.beforeInline.prefix;
        parent.inlineTail = (node.beforeInline.local + ' ' + text).trim();
      }
      if (!node.websiteCredit && !describesWebsiteCredit(node.text)) parent.parts.push(node.text);
      return;
    }
    if (node.level) {
      setHeading(parent, { level: node.level, text: node.text });
      return;
    }
    const isLabel = ['p', 'dt', 'div', 'header'].includes(node.tag) && ownershipNote.test(node.text)
      && !Object.values(extractContacts(node.text)).some((value) => value?.length);
    const hasContent = node.hasContent || Boolean(node.text && !isLabel);
    // A layout div can pass its labels to later siblings in the same scope.
    const wrapsLabels = node.tag === 'header' || (node.tag === 'div' && !hasContent);
    if (wrapsLabels) node.headings.forEach((heading) => setHeading(parent, heading));
    if (isLabel && !hasContent) parent.note = node.text;
    else if (wrapsLabels && node.note) parent.note = node.note;
    else if (node.tag === 'p' || node.tag === 'dt') parent.note = '';
    if (hasContent || (!wrapsLabels && !isLabel)) parent.hasContent = true;
  };
  for (const match of source.matchAll(/<(\/?)([a-z][\w:-]*)(?=[\s/>])((?:"[^"]*"|'[^']*'|[^'">])*)>/gi)) {
    const [, closing, name, attributes] = match;
    const tag = name.toLowerCase();
    const inlineContact = includeContactCredits && inlineContactTags.has(tag);
    if (!scopeTags.has(tag) && !inlineContact) continue;
    if (closing) {
      const open = stack.map((node) => node.tag).lastIndexOf(tag);
      if (open > 0) {
        while (stack.length - 1 > open) close(match.index);
        close(match.index, match.index + match[0].length);
      }
      continue;
    }
    const level = /^h[1-6]$/.test(tag) ? Number(tag[1]) : 0;
    const parent = stack.at(-1);
    const start = match.index + match[0].length;
    const precedingText = source.slice(parent.textFrom, match.index);
    parent.parts.push(precedingText);
    const prefix = parent.inlinePrefix || '';
    const local = includeContactCredits ? ((parent.inlineTail || '') + ' ' + stripTags(precedingText)).trim() : '';
    const adjacent = (prefix + ' ' + local).trim();
    parent.inlinePrefix = '';
    parent.inlineTail = '';
    const creditBeforeLink = includeContactCredits && tag === 'a' && describesWebsiteCredit(adjacent);
    // Mark the region that owns the leading label before opening a link or its display wrapper.
    // An inherited label still applies only to the adjacent link.
    if ((tag === 'a' || inlineContact) && inlineContactTags.has(parent.tag) && !parent.hasContent
      && describesWebsiteCredit(local)) parent.websiteCredit = true;
    const fields = Object.fromEntries([...attributes.matchAll(/([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+)))?/g)]
      .map(([, key, double, single, bare]) => [key.toLowerCase(), double ?? single ?? bare ?? '']));
    const node = {
      tag, level, parent, start, textFrom: start, parts: [], headings: [], note: '', label: fields['aria-label'],
      sectionStart: sectionTags.has(tag) ? stack.length : parent.sectionStart,
      href: tag === 'a' ? fields.href : null,
      ...(inlineContact ? { beforeInline: { prefix, local }, inlinePrefix: adjacent } : {}),
      websiteCredit: parent.websiteCredit || creditBeforeLink
        || (includeContactCredits && describesWebsiteCredit(fields['aria-label'] || ''))
    };
    if (contactBlocks.has(tag) || inlineContact) {
      node.context = labelsFrom(stack.slice(node.sectionStart));
      node.enclosingLabels = labelsFrom(stack.slice(0, node.sectionStart));
      blocks.push(node);
    }
    stack.push(node);
  }
  while (stack.length > 1) close(source.length);
  return blocks.map(({ href, tag, text, context, enclosingLabels, parent, label, websiteCredit }) => ({
    href, tag, text, enclosingLabels, websiteCredit,
    context: [label, ...containingContactText(parent, includeContactCredits), ...context].filter(Boolean)
  }));
}

function containingContactText(parent, includeContactCredits) {
  const labels = [];
  let container = parent;
  // Inline wrappers can add a local label. The first enclosing block remains their ownership boundary.
  while (includeContactCredits && inlineContactTags.has(container.tag)) {
    if (!container.websiteCredit) labels.push(container.text);
    container = container.parent;
  }
  if (contactBlocks.has(container.tag) && !container.websiteCredit) labels.push(container.text);
  return labels;
}

function firstUrl(value, pattern) {
  return matches(value, pattern)[0] || null;
}

function matches(value, pattern, group = 0) {
  return [...String(value).matchAll(pattern)].map((match) => match[group]).filter(Boolean);
}

function stripTags(value) {
  return String(value).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ').replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ');
}

function cleanPhone(value) {
  const cleaned = String(value || '').trim().replace(/\s+/g, ' ');
  const count = digits(cleaned).length;
  return count >= 7 && count <= 16 ? cleaned : '';
}

function digits(value) {
  return String(value || '').replace(/\D/g, '');
}

function decodeURIComponentSafe(value) {
  try { return decodeURIComponent(value); } catch { return value; }
}

function unique(values) {
  return [...new Set(values)];
}

