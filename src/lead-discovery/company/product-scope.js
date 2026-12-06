const productFamilyTerms = [
  ['sink', 'wash basin', 'fregadero', 'chau rua', 'bon rua', '水槽', '水盆', '洗碗槽', 'حوض مطبخ'],
  ['sock', 'calcetin', 'calcetine', 'bit tat', 'tat cotton', 'vo cotton', '袜', 'جوارب']
];

const generalTerms = new Set([
  'acero', 'accessory', 'accessorie', 'application', 'bep', 'cocina', 'component', 'equipment', 'goods',
  'inox', 'inoxidable', 'item', 'kitchen', 'material', 'part', 'product', 'sanitary', 'stainless', 'steel',
  'supplie', 'supply', 'ware', '厨房', '不锈钢', 'مطبخ'
]);

const kitchenTerms = ['kitchen', 'cocina', 'bep', '厨房', 'chau rua bat', 'chau rua chen', 'bon rua chen', 'مطبخ'];
const stainlessTerms = ['stainless steel', 'inox', 'acero inoxidable', '不锈钢', 'الفولاذ المقاوم للصدا', 'ستانلس'];
const otherSinkMaterials = '(?:plastic|ceramic|acrylic|porcelain|granite|cast iron|copper)';
const sinkModifiers = '(?:(?:kitchen|farmhouse|apron front|undermount|drop in|top mount|(?:single|double|triple) bowl) ){0,3}';
const otherSinkMaterial = new RegExp('\\b' + otherSinkMaterials + ' ' + sinkModifiers + '(?:sink|wash basin)\\b'
  + '|\\b(?:sink|wash basin) (?:made )?of ' + otherSinkMaterials + '\\b');
const bodyNoun = '(?:main )?bod(?:y|ie)';
const bodyMaterials = '(?:' + [...stainlessTerms, otherSinkMaterials].join('|') + ')';
const bodyAttachment = new RegExp('^with (?:(?:a|an|the) )?(?:(' + bodyMaterials + ') ' + bodyNoun
  + '|' + bodyNoun + ' (?:made )?of (' + bodyMaterials + '))$');
const partNouns = '(?:accessor(?:y|ie)|adapter|basket|board|bracket|cap|cartridge|clip|component|cover|drain|filter|fitting'
  + '|gasket|grate|grid|guard|handle|hinge|hose|liner|nozzle|part|plate|plug|screen|seal|sleeve|stopper|strainer|trap|trim|valve)';
const partModifiers = '(?:(?:replacement|repair|spare|mounting|drain|strainer|water|waste|overflow|basket|installation|fixing'
  + '|metal|plastic|rubber|matching|steel|stainless|\\d+) ){0,3}';
const partBeforeProduct = new RegExp('\\b(?:' + partNouns + '|kit) (?:only )?(?:for|to fit|compatible with|used with|fits)'
  + '(?: [\\p{L}\\p{N}]+){0,5}$', 'u');
const partAfterProduct = new RegExp('^' + partModifiers + '(?:' + partNouns + '|(?:repair|mounting) kit)(?: |$)');
const includedPart = new RegExp('^' + partModifiers + '(?:' + partNouns + '|mounting kit)(?: included)?$');
const partsOnlyLabel = /,\s*((?:replacement|repair|spare)\b[^,;/&]{0,75}\bonly)(?=\s*(?:$|[;,./]))/giu;
const accompaniment = /\b(?:with|without|including|complete with|equipped with|fitted with|comes with|packed with|supplied with)\b/;
const missingOptionalFeature = new RegExp('\\b(?:with no|without|no) ' + partModifiers + '(?:' + partNouns + '|hole|opening)(?: included)?$');
const sentenceBoundary = /[\r\n\u0085\u2028\u2029.!?。！？]/u;
const negation = /\b(?:no(?! \d)|not(?! only\b)|none|never|neither|without|excluding|except|other than|don t|doesn t|didn t|isn t|aren t)\b/;
const commerceVerb = '(?:buy|carry|distribute|export|import|make|manufacture|offer|produce|purchase|sell|ship|stock|supply)';
const negativeObject = '(?:no(?! \\d)|neither)';
const productListNegation = new RegExp('^' + negativeObject + '\\b|\\b(?:not|never|don t|doesn t|didn t) ' + commerceVerb
  + '\\b|\\b' + commerceVerb + ' ' + negativeObject + '\\b');
const coordinatedObjects = /^(?:and|or|nor|[,/&，])$/iu;
const statementSubject = /^(?:we|they|i|it|(?:our|the) (?:company|business))\b/;
const productListSeparator = new RegExp('(' + [
  '(?<![\\p{L}\\p{N}])(?:and|or|nor|alongside|as well as|plus|và|hoặc|y|o)(?![\\p{L}\\p{N}])',
  '[;|&、，；／]|以及|(?<=\\p{Script=Han})[和与及或](?=\\p{Script=Han})',
  '(?<!\\d)[,/]|[,/](?!\\d)',
  '\\.(?=\\s|$)|[\\r\\n\\u0085\\u2028\\u2029!?。！？]|\\bbut\\b'
].join('|') + ')', 'iu');

export function assessProductScope(facts, {
  productConcept = {}, productVocabulary = {}, hsMappings = [], evidenceRecords = [], evidenceOrigin
} = {}) {
  const comparison = comparisonTerms(productConcept, productVocabulary);
  const evidence = new Map(evidenceRecords.filter((record) => record?.id
    && (evidenceOrigin !== 'live' || record.origin === 'live')).map((record) => [record.id, record]));
  const text = [];
  const mappedHs = [];
  for (const fact of facts || []) {
    if (!['supported', 'conflicting'].includes(fact.status)) continue;
    const sourceIds = (fact.evidenceIds || []).filter((id) => {
      const record = evidence.get(id);
      return record && (record.sourceType !== 'trade_data' || record.provider && (record.sourceRecordId || record.sourceUrl));
    });
    if (!sourceIds.length) continue;
    if (fact.field === 'productMention') {
      const relation = compareProductText(fact.value, comparison);
      for (const id of sourceIds) {
        const source = evidence.get(id);
        const excerpt = source.sourceType !== 'trade_data' && hasPhrase(phrase(source.excerpt), phrase(fact.value))
          ? compareProductText(source.excerpt, comparison) : relation;
        text.push({ ...excerpt, evidenceIds: [id] });
      }
    }
    if (fact.field === 'tradeHsCode') {
      for (const mapping of hsMappings) {
        const code = hsCode(fact.value);
        if (!code || hsCode(mapping.code) !== code) continue;
        const mappingIds = (mapping.evidenceIds || []).filter((id) => {
          const record = evidence.get(id);
          return record && record.origin !== 'user' && record.provider && (record.sourceRecordId || record.sourceUrl)
            && phrase(mapping.productDescription) && hasPhrase(phrase(record.excerpt), phrase(mapping.productDescription))
            && !['hs_llm', 'hs_manual', 'hs_product_description'].includes(record.sourceType);
        });
        if (!mappingIds.length) continue;
        const relation = compareProductText(mapping.productDescription, comparison, { strict: true });
        mappedHs.push({ code, ...relation, evidenceIds: [...sourceIds, ...mappingIds] });
      }
    }
  }
  const matchingText = text.filter(({ status }) => status === 'matched');
  const mismatchingText = text.filter(({ status }) => status === 'mismatched');
  const matchingHs = mappedHs.filter(({ status }) => status === 'matched');
  const mismatchingHs = mappedHs.filter(({ status }) => status === 'mismatched');
  const mixedText = matchingText.length && (mismatchingText.length || matchingText.some(({ mixed }) => mixed));
  const contradictoryMapping = matchingHs.some(({ code }) => mismatchingHs.some((item) => item.code === code));
  const mixedHs = matchingHs.length && mismatchingHs.length && !contradictoryMapping;

  if (contradictoryMapping || (!mixedHs && matchingHs.length && !matchingText.length && mismatchingText.length)
    || (!mixedText && !mixedHs && mismatchingHs.length && matchingText.length)) {
    return assessment('conflicting', 'PRODUCT_HS_CONFLICT', [...matchingText, ...mismatchingText, ...matchingHs, ...mismatchingHs]);
  }
  if (matchingText.length || matchingHs.length) {
    const result = assessment('matched', matchingText.length ? 'PRODUCT_TEXT_MATCH' : 'TRADE_HS_SCOPE_MATCH', [...matchingText, ...matchingHs]);
    if (matchingText.length && matchingHs.length) result.reasonCodes.push('TRADE_HS_SCOPE_MATCH');
    if (mixedText) result.reasonCodes.push('PRODUCT_TEXT_MIXED');
    if (mixedHs) result.reasonCodes.push('TRADE_HS_SCOPE_MIXED');
    return result;
  }
  if (mismatchingText.length || mismatchingHs.length) {
    const result = assessment('mismatched', mismatchingText.length ? 'PRODUCT_TEXT_MISMATCH' : 'TRADE_HS_SCOPE_MISMATCH',
      [...mismatchingText, ...mismatchingHs]);
    if (mismatchingText.length && mismatchingHs.length) result.reasonCodes.push('TRADE_HS_SCOPE_MISMATCH');
    return result;
  }
  return assessment('unknown', 'PRODUCT_SCOPE_UNKNOWN', []);
}

function comparisonTerms(concept, vocabulary) {
  const category = phrase(concept.category);
  const subject = phrase(concept.originalName) || category;
  const subjectWords = subject.split(' ').filter(Boolean);
  const families = productFamilies(subject);
  const kitchenLabels = kitchenTerms.filter((term) => hasPhrase(subject, term));
  const materialLabels = stainlessTerms.filter((term) => hasPhrase(subject, term));
  const kitchen = kitchenLabels.length > 0;
  const stainless = materialLabels.length > 0;
  const recognizedScopeWords = new Set([...kitchenLabels, ...materialLabels].flatMap((term) => term.split(' ')));
  const missingScopeWords = new Map();
  const attributes = [concept.material, concept.application, concept.specifications].flatMap((values) =>
    Array.isArray(values) ? values.map(phrase).filter(Boolean) : []);
  // Categories can anchor an equivalent description when the rest of the requested scope is present.
  const categoryAnchor = category && category !== subject && (category.split(' ').every((word) => subjectWords.includes(word))
    || ((kitchen || stainless) && [...productFamilies(category)].some((family) => families.has(family))));
  const terms = [...new Set([
    subject, ...(categoryAnchor ? [category] : []), ...(concept.synonyms || []).map(phrase),
    ...Object.values(vocabulary).flat().map(phrase)
  ])].filter((term) => {
    if (!term) return false;
    if (term === category && term !== subject && !categoryAnchor) return false;
    const remaining = attributes.reduce((value, attribute) => value.replaceAll(attribute, ''), term);
    if (term !== subject && (!remaining.trim().split(' ').some((word) => word && !generalTerms.has(word))
      || /\b(?:sanitary ware|kitchen equipment|kitchenware)\b/.test(term))) return false;
    const words = term.split(' ');
    if (words.length < subjectWords.length && words.every((word) => subjectWords.includes(word))) {
      // An omitted modifier needs a use or material rule that can bind it to the reported good.
      const omitted = subjectWords.filter((word) => !words.includes(word));
      if (omitted.some((word) => !recognizedScopeWords.has(word))) return false;
      missingScopeWords.set(term, omitted);
    }
    const termFamilies = productFamilies(term);
    return !families.size || !termFamilies.size || [...termFamilies].some((family) => families.has(family));
  });
  return {
    pattern: terms.length ? new RegExp([...terms].sort((a, b) => b.length - a.length).map((term) =>
      /[\p{Script=Han}]/u.test(term) ? term : '(?<![\\p{L}\\p{N}])' + term + '(?![\\p{L}\\p{N}])').join('|'), 'gu') : null,
    missingScopeWords,
    categoryAnchor: categoryAnchor ? category : null,
    families: families.size ? families : productFamilies(terms.join(' ')),
    kitchen,
    stainless
  };
}

function compareProductText(value, comparison, { strict = false } = {}) {
  const text = phrase(value);
  if (!text || !comparison.pattern) return { status: 'unknown' };
  const families = productFamilies(text);
  const disjoint = families.size && comparison.families.size
    && ![...families].some((family) => comparison.families.has(family));
  const statement = productStatement(value, comparison, strict);
  const mixed = statement.mixed || families.size > 1
    || (hasPhrase(text, 'sink') && hasPhrase(text, 'wash basin'));
  if (statement.present && !(strict && mixed)) return { status: 'matched', mixed };
  if (!statement.present && (disjoint || statement.excluded)) return { status: 'mismatched' };
  return { status: 'unknown' };
}

function productStatement(value, comparison, strict) {
  let present = false;
  let excluded = false;
  let mixed = /\b(?:miscellaneous|etc|and other)\b/i.test(value);
  let includesParts = false;
  let negatesProductList = false;
  for (const { clause, separator } of productClauses(value)) {
    if (sentenceBoundary.test(separator)) includesParts = false;
    // A coordinated object can share the previous predicate. A new statement starts its own scope.
    negatesProductList = negatesProductList && coordinatedObjects.test(separator);
    if (!clause) continue;
    const inheritsNegation = negatesProductList && !statementSubject.test(clause);
    const matches = [...clause.matchAll(comparison.pattern)];
    const first = matches[0];
    const firstEnd = first ? first.index + first[0].length : clause.length;
    const omittedFeature = clause.slice(firstEnd).search(missingOptionalFeature);
    const description = omittedFeature >= 0 ? clause.slice(0, firstEnd + omittedFeature).trimEnd() : clause;
    const attachment = description.slice(firstEnd).search(accompaniment);
    const principal = attachment >= 0 ? description.slice(0, firstEnd + attachment).trimEnd() : description;
    const attached = attachment >= 0 ? description.slice(firstEnd + attachment) : '';
    negatesProductList = inheritsNegation || productListNegation.test(principal);
    // An explicit body material describes the main good. Other attachments have their own attributes.
    const body = attached.match(bodyAttachment);
    const bodyMaterial = body?.[1] || body?.[2] || '';
    const materialDescription = bodyMaterial ? `${principal} ${bodyMaterial}` : principal;
    const kitchen = kitchenTerms.some((term) => hasPhrase(principal, term));
    const stainless = stainlessTerms.some((term) => hasPhrase(materialDescription, term));
    const deniesMaterial = comparison.stainless && stainlessTerms.some((term) =>
      hasPhrase(principal, 'non ' + term) || attached === 'without ' + term);
    const incompatibleBody = Boolean(bodyMaterial) && !stainlessTerms.includes(bodyMaterial);
    const incompatible = (comparison.stainless && (otherSinkMaterial.test(principal) || deniesMaterial || incompatibleBody))
      || (comparison.kitchen && hasPhrase(principal, 'bathroom') && !kitchen);
    const negated = inheritsNegation || negation.test(principal);
    excluded ||= incompatible;
    let complete = false;
    for (const match of matches) {
      if (match.index >= principal.length) continue;
      const before = clause.slice(0, match.index).trim();
      const after = clause.slice(match.index + match[0].length).trim();
      if (negated || partBeforeProduct.test(before) || partAfterProduct.test(after)) {
        excluded = true;
      } else if (!incompatible && (!comparison.stainless || stainless)
        && (!(strict || match[0] === comparison.categoryAnchor) || !comparison.kitchen || kitchen)
        && (comparison.missingScopeWords.get(match[0]) || []).every((word) => hasPhrase(materialDescription, word))) {
        complete = true;
        includesParts = attachment >= 0 || omittedFeature >= 0;
      }
    }
    if (complete) present = true;
    else if (!descriptionQualifier(clause) && !(includesParts && includedPart.test(clause))) mixed = true;
  }
  return { present, excluded, mixed };
}

function productClauses(value) {
  const [first, ...parts] = value.replace(partsOnlyLabel, ' $1').split(productListSeparator);
  const clauses = [{ clause: phrase(first), separator: '' }];
  for (let index = 0; index < parts.length; index += 2) {
    const separator = parts[index];
    const clause = phrase(parts[index + 1]);
    const previous = clauses.at(-1);
    // A stated material after a comma can complete the preceding product label.
    if (/^[,，]$/.test(separator) && previous.clause && stainlessTerms.some((term) =>
      [term, 'of ' + term, 'made of ' + term].includes(clause))) {
      previous.clause += ' ' + clause;
    } else {
      clauses.push({ clause, separator });
    }
  }
  return clauses;
}

function descriptionQualifier(text) {
  return /^(?:(?:single|double|triple|one|two|three) bowl|undermount|top mount|drop in)$/.test(text)
    || /^\d+(?: *x *\d+){1,2}(?: *(?:cm|mm|in))?$/.test(text);
}

function productFamilies(text) {
  const result = new Set();
  for (const [index, terms] of productFamilyTerms.entries()) {
    if (terms.some((term) => hasPhrase(text, term))) result.add(index);
  }
  return result;
}

function hasPhrase(text, term) {
  if (/[\p{Script=Han}]/u.test(term)) return text.includes(term);
  return (' ' + text + ' ').includes(' ' + term + ' ');
}

function phrase(value) {
  return typeof value === 'string' ? value.toLowerCase().normalize('NFKD')
    .replace(/\p{M}/gu, '').replaceAll('đ', 'd')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
    .replace(/\b([a-z]{3,}[a-rt-z])s\b/g, '$1') : '';
}

function hsCode(value) {
  const code = String(value || '').replace(/[.\s-]/g, '');
  return /^\d{6,12}$/.test(code) ? code : '';
}

function assessment(status, reason, claims) {
  return { status, evidenceIds: [...new Set(claims.flatMap(({ evidenceIds }) => evidenceIds))], reasonCodes: [reason] };
}
