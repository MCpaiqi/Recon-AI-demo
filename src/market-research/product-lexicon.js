const products = [
  {
    id: 'stainless_steel_kitchen_sink',
    terms: { en: 'stainless steel kitchen sink', vi: 'chậu rửa chén inox', ar: 'حوض مطبخ من الفولاذ المقاوم للصدأ' },
    aliases: ['不锈钢厨房水槽', '不鏽鋼廚房水槽', '不锈钢厨用水槽', 'stainless steel kitchen sinks',
      'chậu rửa bát inox', 'bồn rửa chén inox', 'bồn rửa bát inox', 'chậu rửa bếp inox', 'chậu rửa chén bằng thép không gỉ',
      'حوض المطبخ من الفولاذ المقاوم للصدأ', 'أحواض مطبخ من الفولاذ المقاوم للصدأ', 'أحواض المطابخ المصنوعة من الفولاذ المقاوم للصدأ']
  },
  {
    id: 'office_furniture',
    terms: { en: 'office furniture', vi: 'nội thất văn phòng', ar: 'أثاث مكتبي' },
    aliases: ['办公家具', '辦公家具', 'đồ nội thất văn phòng', 'أثاث المكاتب', 'الأثاث المكتبي']
  }
].map(({ id, terms, aliases }) => Object.freeze({ id, terms: Object.freeze(terms), aliases: Object.freeze([...Object.values(terms), ...aliases]) }));

export function foldMarketSearchText(value) {
  return value.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '').replaceAll('đ', 'd').replaceAll('ـ', '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

const productsByAlias = new Map(products.flatMap((product) => product.aliases.map((alias) => [foldMarketSearchText(alias), product])));

export function findMarketProduct(product) {
  return productsByAlias.get(foldMarketSearchText(product)) ?? null;
}

export function marketProductAliases(product) {
  return [...new Set([product, ...(findMarketProduct(product)?.aliases ?? [])])];
}
