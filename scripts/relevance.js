'use strict';

/**
 * Product search relevance filter (adapted & fixed from PriceLens relevance.js).
 *
 * Improvements over upstream:
 * - Separates true accessories (cases, films, earpads, cables, manuals) from
 *   standalone product categories (e.g. "耳机", "充电宝") so searching
 *   "索尼 WH-1000XM5" doesn't drop deals titled "索尼 WH-1000XM5 降噪耳机".
 * - Preserves segment-order matching, "适用 xxx" accessory exclusion,
 *   book/guide exclusion, and brand consistency checks.
 */

const ACCESSORY_WORDS = [
  '手机壳', '保护壳', '保护套', '手机套', '耳机壳', '耳机套', '耳罩套', '替换耳罩', '海绵套',
  '钢化膜', '镜头膜', '贴膜', '保护膜', '软膜', '手机膜', '保护贴',
  '数据线', '充电线', '音频线', '转接头', '转换头', '支架', '挂绳', '挂饰',
  '贴纸', '表带', '收纳包', '收纳盒', '防尘塞', '卡托', '替换带', '笔尖', '防摔壳',
  '滤网', '替换头', '刷头', '耗材', '配件',
];

const ACCESSORY_PREFIX = /^[\s【\[（(]*适用/;
const BOOK_WORDS = ['指南', '手册', '教程', '攻略', '宝典', '说明书'];
const BOOK_WORD_ASCII = /(?:^|[^a-z])(guide|guides|guidebook|manual|handbook|mastery|unboxed|essentials)(?:[^a-z]|$)/;

const BRANDS = [
  ['iphone', 'apple', '苹果', 'ipad', 'macbook', 'airpods'],
  ['小米', '红米', 'redmi', 'xiaomi'],
  ['华为', 'huawei'],
  ['荣耀', 'honor'],
  ['三星', 'samsung'],
  ['oppo'],
  ['vivo', 'iqoo'],
  ['一加', 'oneplus'],
  ['魅族', 'meizu'],
  ['索尼', 'sony'],
  ['森海塞尔', 'sennheiser'],
  ['bose', '博士'],
  ['任天堂', 'nintendo', 'switch'],
  ['大疆', 'dji'],
  ['戴森', 'dyson'],
  ['美的', 'midea'],
  ['格力', 'gree'],
  ['海尔', 'haier'],
  ['罗技', 'logitech'],
  ['漫步者', 'edifier'],
  ['安克', 'anker'],
  ['亚瑟士', 'asics'],
  ['耐克', 'nike'],
  ['阿迪达斯', 'adidas'],
  ['新百伦', 'newbalance', 'nb'],
  ['联想', 'lenovo', '拯救者'],
  ['华硕', 'asus'],
  ['微星', 'msi'],
  ['七彩虹', 'colorful'],
  ['影驰', 'galax'],
  ['惠普', 'hp'],
  ['戴尔', 'dell'],
];

const MAX_SEGMENT_GAP = 14;
const WORD_SPLIT = /[^0-9A-Za-z\u4e00-\u9fff]+/;

function normalize(raw) {
  let out = '';
  for (const ch of String(raw || '')) {
    const code = ch.codePointAt(0);
    let c = ch;
    if (code >= 0xFF01 && code <= 0xFF5E) c = String.fromCodePoint(code - 0xFEE0);
    if (/[a-zA-Z0-9]/.test(c) || /[\u4e00-\u9fff]/.test(c)) out += c.toLowerCase();
  }
  return out;
}

function hasWord(normalized, words) {
  return words.some((w) => normalized.includes(w));
}

function querySegments(keyword) {
  const segs = [];
  for (const part of String(keyword || '').split(WORD_SPLIT)) {
    const found = normalize(part).match(/[a-z0-9]+/g);
    if (found) segs.push(...found);
  }
  return segs;
}

function matchesSegmentsInOrder(segments, text, maxGap, index, prevEnd) {
  if (index === segments.length) return true;
  const segment = segments[index];
  let pos = text.indexOf(segment);
  while (pos >= 0) {
    const gapOk = prevEnd < 0 || (pos - prevEnd >= 0 && pos - prevEnd <= maxGap);
    if (gapOk && matchesSegmentsInOrder(segments, text, maxGap, index + 1, pos + segment.length)) {
      return true;
    }
    pos = text.indexOf(segment, pos + 1);
  }
  return false;
}

function brandOf(normalizedQuery) {
  return BRANDS.find((brand) => brand.some((alias) => normalizedQuery.includes(alias))) || null;
}

function hasAnyAlias(aliases, normalizedText) {
  return aliases.some((alias) => normalizedText.includes(alias));
}

function isRelevant(keyword, title) {
  const query = normalize(keyword);
  const text = normalize(title);
  if (!query || !text) return false;

  const queryHasAccessory = hasWord(query, ACCESSORY_WORDS);
  if (!queryHasAccessory) {
    if (hasWord(text, ACCESSORY_WORDS)) return false;
    if (ACCESSORY_PREFIX.test(String(title).trim())) return false;
  }

  const queryIsBookish = hasWord(query, BOOK_WORDS) || BOOK_WORD_ASCII.test(String(keyword).toLowerCase());
  if (!queryIsBookish && (hasWord(text, BOOK_WORDS) || BOOK_WORD_ASCII.test(String(title).toLowerCase()))) {
    return false;
  }

  const ownBrand = brandOf(query);
  if (ownBrand) {
    const titleHasOwnBrand = hasAnyAlias(ownBrand, text);
    if (!titleHasOwnBrand) {
      const titleHasOtherBrand = BRANDS.some((brand) => brand !== ownBrand && hasAnyAlias(brand, text));
      if (titleHasOtherBrand) return false;
    }
  }

  const segments = querySegments(keyword);
  if (segments.length) {
    return matchesSegmentsInOrder(segments, text, MAX_SEGMENT_GAP, 0, -1);
  }

  if (ownBrand) return true;
  const cjkRuns = query.match(/[\u4e00-\u9fff]{2,}/g) || [];
  return cjkRuns.some((run) => text.includes(run));
}

module.exports = {
  isRelevant,
  normalize,
  querySegments,
  brandOf,
};
