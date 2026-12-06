import { sourceScopedMarketRecipeVersion, usesSourceScopedMarketRules } from './recipe.js';

const vietnameseKitchenSink = '(?:chậu|bồn) rửa (?:chén|bát|bếp|nhà bếp)';
const stainlessMaterial = '(?:inox|thép không gỉ|thép không rỉ)';

// The local-language grammars recognize one literal product-and-market claim at a time.
const languages = {
  vi: {
    market: '(?:việt nam|viet nam|vietnam)',
    place: (market) => '(?:(?:tại|ở|trong|vào) ' + market + '|(?:cho|tại) thị trường ' + market + ')',
    actor: '(?:(?:các |những )?(?:nhà (?:phân phối|cung cấp|bán lẻ|bán buôn|nhập khẩu)|đại lý|cửa hàng(?: bán lẻ)?|doanh nghiệp|công ty(?: chúng tôi| địa phương)?)|chúng tôi)',
    action: '(?:cung cấp|phân phối|bán|bán lẻ|bán buôn|kinh doanh|nhập khẩu)',
    passive: 'được (?:cung cấp|phân phối|bán|bán lẻ|bán buôn|nhập khẩu)',
    display: 'trưng bày',
    showroom: '(?:tại|ở|trong) (?:các )?phòng trưng bày(?: chuyên doanh| địa phương)?',
    channel: '(?:qua|thông qua) (?:các )?(?:đại lý|nhà (?:phân phối|bán lẻ|bán buôn)|cửa hàng|siêu thị|kênh bán lẻ|phòng trưng bày)(?: địa phương| chuyên doanh| thiết bị (?:nhà bếp|văn phòng))?',
    products: {
      stainless_steel_kitchen_sink: vietnameseKitchenSink + ' (?:(?:bằng |từ )?' + stainlessMaterial + ')',
      office_furniture: '(?:đồ )?nội thất văn phòng'
    }
  },
  ar: {
    market: '(?:المملكة العربية السعودية|المملكة السعودية|السعودية)',
    place: (market) => '(?:(?:في|داخل|إلى) ' + market + '|(?:في|إلى) (?:السوق السعودية|السوق السعودي))',
    actor: '(?:تجار التجزئة|متاجر التجزئة|تجار الجملة|الموزعون|الموزعين|الموردون|الموردين|المستوردون|شركات (?:التوزيع|التوريد)|شركة(?: محلية| توزيع| توريد)?|نحن)',
    action: '(?:يبيع|تبيع|نبيع|باع|باعت|يوزع|توزع|نوزع|يورد|تورد|نورد|يوفر|توفر|نوفر|يستورد|تستورد|نستورد)',
    impliedActorAction: '(?:نبيع|نوزع|نورد|نوفر|نستورد)',
    passive: '(?:يوزع|توزع|يباع|تباع|يورد|تورد|يستورد|تستورد|يتم (?:توزيع|بيع|توريد|استيراد))',
    display: '(?:يعرض|تعرض|نعرض)',
    showroom: '(?:في|داخل) (?:صالات عرض|معارض)(?: متخصصة| محلية)?',
    channel: '(?:عبر|من خلال) (?:موزعين|الموزعين|وكلاء|الوكلاء|تجار التجزئة|قنوات البيع بالتجزئة|متاجر|المتاجر|صالات عرض|معارض)(?: محليين| محلية| متخصصة)?',
    products: {
      stainless_steel_kitchen_sink: '(?:(?:ال)?(?:حوض|أحواض) (?:مطبخ|المطبخ|مطابخ|المطابخ) (?:مصنوعة )?من (?:الفولاذ|الصلب) المقاوم للصدأ|(?:حوض|أحواض) (?:مطبخ|المطبخ) (?:ستانلس ستيل|استانلس ستيل))',
      office_furniture: '(?:الأثاث المكتبي|أثاث (?:المكاتب|مكتبي)|أثاثا مكتبيا)'
    }
  }
};

function localText(value) {
  // Normalize only the matcher. The caller retains the actual excerpt for its citation.
  return value.normalize('NFKC').toLowerCase()
    .replace(/[\u0610-\u061a\u0640\u064b-\u065f\u0670\u06d6-\u06ed]/gu, '')
    .replace(/\s+/gu, ' ').trim();
}

const vietnameseText = /[ăđơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/u;
const arabicText = /\p{Script=Arabic}/u;
const wordPattern = (pattern, flags = 'u') => new RegExp('(?:^|[^\\p{L}\\p{M}])(?:' + pattern + ')(?![\\p{L}\\p{M}])', flags);
const vietnameseWords = wordPattern('công ty|bán|bồn rửa');
const unsupported = {
  vi: wordPattern('không(?! (?:gỉ|rỉ)(?![\\p{L}\\p{M}]))|chưa|chẳng|chỉ|ngoại trừ|nếu|có thể|giả định|ví dụ|minh họa|dự báo|dự kiến|ước tính|sẽ|xuất khẩu|nước ngoài|danh mục|địa chỉ|trụ sở|văn phòng đại diện|lên kế hoạch|mong muốn|giả vờ|đề xuất|từng ngừng|ngừng cung cấp|ngừng phân phối|ngừng bán'),
  ar: wordPattern('لا|لم|لن|ليس|ليست|غير(?! قابل للصدأ)|يتوقع|متوقع|من المتوقع|توقعات|توقع|سوف|قد|إذا|افتراضي|مثال|على سبيل المثال|تصدير|التصدير|للتصدير|الخارج|يدعي|تزعم|توقفت|توقف|الكتالوج|كتالوج|عنوان|مقر')
};

export function localizedLanguage(quote) {
  const plain = localText(quote);
  if (arabicText.test(plain.replace(/المملكة العربية السعودية|المملكة السعودية|السعودية/gu, ' '))) return 'ar';
  const prose = plain.replace(/việt nam/gu, ' ');
  return vietnameseText.test(prose) || vietnameseWords.test(prose) ? 'vi' : null;
}

const continuesToUpdate = wordPattern('không ngừng cập nhật', 'gu');

export function hasUnsupportedLocalizedQualification(quote, recipeVersion) {
  const plain = localText(quote);
  const vietnamese = usesSourceScopedMarketRules(recipeVersion) ? plain.replace(continuesToUpdate, ' ') : plain;
  return (arabicText.test(plain) && unsupported.ar.test(plain))
    || (vietnameseText.test(plain) && unsupported.vi.test(vietnamese));
}

const localQualifiers = [
  [/^(?:ví dụ(?: minh họa)?|(?:tình huống|kịch bản) giả định|chỉ để minh họa|dữ liệu minh họa)[.!。:]?$/u, 'illustration'],
  [/^(?:chỉ là dự báo|dự báo(?: thị trường)?|số liệu dự báo|dự báo và dự kiến)[.!。:]?$/u, 'forecast'],
  [/^(?:مثال(?: افتراضي| توضيحي)?|أمثلة توضيحية|سيناريو افتراضي|بيانات توضيحية)[.!。:]?$/u, 'illustration'],
  [/^(?:توقعات(?: السوق)?|توقعات فقط|بيانات متوقعة|سيناريو توقعات)[.!。:]?$/u, 'forecast'],
  [/^(?:chỉ (?:dành cho |để )?xuất khẩu|dành riêng cho xuất khẩu)[.!。:]?$/u, 'denial', 'section'],
  [/^(?:للتصدير فقط|فقط للتصدير|مخصص للتصدير فقط)[.!。:]?$/u, 'denial', 'section']
];

export function localizedQualifier(quote) {
  const plain = localText(quote);
  const entry = localQualifiers.find(([pattern]) => pattern.test(plain));
  return entry ? { kind: entry[1], direction: entry[2] ?? 'following' } : null;
}

function productPattern(language, product) {
  return language.products[product?.id];
}

const mixedSinkMaterials = vietnameseKitchenSink + ' (?:bằng |từ )?(?:đá granite và ' + stainlessMaterial
  + '|' + stainlessMaterial + ' và đá granite)';
const combinedDistribution = 'nhập khẩu và phân phối';
const companyName = '[\\p{L}][\\p{L}\\p{M}&-]*(?: [\\p{L}][\\p{L}\\p{M}&-]*){0,7}';
const distributionDescription = new RegExp('^' + companyName
  + ' (?:được biết đến là|là) nhà ' + combinedDistribution + '(?: chính hãng)? ' + mixedSinkMaterials
  + '(?: chính hãng)?(?: từ thương hiệu ' + companyName + ')?[.。]$', 'u');

const nationwideDealerNetwork = /(?:^| )(?:đã xây dựng được|đã có|có) hệ thống (?:đại lý và showroom|đại lý và phòng trưng bày) (?:trải dài )?(?:khắp các tỉnh thành bắc ?[-–—] ?trung ?[-–—] ?nam|trên cả nước)[.。]$/u;
const pressReference = /^bài viết (?:này )?được đăng (?:chi tiết )?(?:trên|tại) (?:trang |báo )?[^.!?,]{2,100}, (?:quý khách hàng|bạn đọc|độc giả) có thể tham khảo tại đây[.。]$/u;

// Keep source descriptions and references visible as evidence without assigning a sales location or source identity.
export function hasVietnameseSinkArticleContext(quote) {
  const plain = localText(quote);
  return pressReference.test(plain)
    || (!hasUnsupportedLocalizedQualification(quote, sourceScopedMarketRecipeVersion)
      && (distributionDescription.test(plain) || nationwideDealerNetwork.test(plain)));
}

function hasVietnameseMixedSinkMarketClaim(plain, rules) {
  const place = rules.place(rules.market);
  const action = '(?:' + rules.action + '|' + combinedDistribution + '|là nhà ' + combinedDistribution + ')(?: chính hãng)?';
  const passive = '(?:' + rules.passive + '|được ' + combinedDistribution + ')(?: chính hãng)?';
  const claim = '(?:' + rules.actor + ' ' + action + ' ' + mixedSinkMaterials + '|' + mixedSinkMaterials + ' ' + passive + ')';
  return new RegExp('^(?:' + place + ',? ' + claim + '|' + claim + ' ' + place + ')[.。]$', 'u').test(plain);
}

const marketByLanguage = { vi: 'VN', ar: 'SA' };

export function isLocalizedMarketClaim(quote, input, language, product, recipeVersion) {
  if (input.country.code !== marketByLanguage[language]) return false;
  const plain = localText(quote);
  if (/\p{N}|[$€£%٪]/u.test(plain)) return false;
  const rules = languages[language];
  const target = productPattern(rules, product);
  if (!target) return false;

  const place = rules.place(rules.market);
  const channel = '(?: ' + rules.channel + ')?';
  const actor = rules.actor;
  const action = rules.action;
  const active = language === 'vi'
    ? actor + ' ' + action + ' ' + target
    : '(?:' + action + ' ' + actor + '|' + actor + ' ' + action + '|' + rules.impliedActorAction + ') ' + target;
  const passive = language === 'vi'
    ? target + ' ' + rules.passive
    : '(?:' + rules.passive + ' ' + target + '|' + target + ' ' + rules.passive + ')';
  const displayActor = language === 'vi'
    ? actor + ' ' + rules.display
    : '(?:' + rules.display + ' ' + actor + '|' + actor + ' ' + rules.display + ')';
  const showroomDisplay = place + '[,،]? ' + displayActor + ' ' + target + ' ' + rules.showroom;
  const claim = '(?:' + active + '|' + passive + ')';
  const sentence = '(?:' + place + '[,،]? ' + claim + channel + '|' + claim + ' ' + place + channel
    + '|' + claim + ' ' + rules.channel + ' ' + place + '|' + showroomDisplay + ')';
  return new RegExp('^' + sentence + '[.。]$', 'u').test(plain)
    || (usesSourceScopedMarketRules(recipeVersion) && language === 'vi' && product.id === 'stainless_steel_kitchen_sink'
      && hasVietnameseMixedSinkMarketClaim(plain, rules));
}

export function isLocalizedCatalogTitle(title, language, product) {
  const target = productPattern(languages[language], product);
  if (!target || hasUnsupportedLocalizedQualification(title)) return false;
  // Product model suffixes can identify a directory entry, but a prose claim has no such shape.
  const variation = language === 'vi' ? '(?: lắp âm| âm bàn| lắp nổi| gắn tường)?' : '';
  return new RegExp('^' + target + variation + '(?: [a-z]*\\d[\\da-z-]*)?[.。]?$', 'u').test(localText(title));
}
