'use strict';

/**
 * Core live-verified shopping data sources (zero npm dependencies):
 *  1. SMZDM Nuxt 3 SSR deals (`channel_id=haojia`, time & score sorts)
 *     - Full deal breakdown (bl_reason / article_content), price, mall,
 *       active/expired status, tags (国补/88VIP/百亿补贴/新低), worthy ratio.
 *  2. SMZDM deal detail & buyer comments (`www.smzdm.com/p/<id>/`)
 *  3. JD link / short-link resolver (`item.m.jd.com` _itemInfo.product.skuName)
 *  4. Bilibili review video search (WBI signed + sponsor/hype risk flags)
 */

const crypto = require('node:crypto');
const { SMZDM_BOT_UA, MOBILE_UA, BlockedError, fetchWithRetry, getText, getJSON, stripTags } = require('./http');
const { isRelevant } = require('./relevance');
const { assess } = require('./content_risk');

/* ---------------- Nuxt 3 Payload Dereferencer ---------------- */

function derefNuxt(arr, val, depth = 0) {
  if (depth > 6) return val;
  if (typeof val === 'number' && Number.isInteger(val) && val >= 0 && val < arr.length) {
    return derefNuxt(arr, arr[val], depth + 1);
  }
  if (Array.isArray(val)) {
    if (val.length === 2 && (val[0] === 'ShallowReactive' || val[0] === 'Reactive' || val[0] === 'Ref')) {
      return derefNuxt(arr, val[1], depth + 1);
    }
    return val.map((x) => derefNuxt(arr, x, depth + 1));
  }
  if (val && typeof val === 'object') {
    const o = {};
    for (const [k, v] of Object.entries(val)) {
      o[k] = derefNuxt(arr, v, depth + 1);
    }
    return o;
  }
  return val;
}

/* ---------------- Requirement & Official Channel Extractors ---------------- */

const REQUIREMENT_PATTERNS = [
  { key: '国家补贴', re: /国家补贴|国补|政府补贴|以旧换新补贴|补贴\s*1[05]%|补贴\s*20%|立减\s*15%|立减\s*20%/ },
  { key: '88VIP', re: /88\s*vip|88会员|消费券/i },
  { key: '京东PLUS', re: /plus\s*会员|plus\s*立减|plus\s*专享|plus\s*95折|plus\s*券/i },
  { key: '百亿补贴', re: /百亿补贴|三人团|拼团/ },
  { key: '淘金币', re: /淘金币/ },
  { key: '优惠券', re: /满\s*\d+(?:\.\d+)?\s*元?\s*减\s*\d+|优惠券|品类券|神券|惊喜券|礼金券|需用券/ },
  { key: '凑单', re: /凑单|拍\s*[2-9]\s*件|下单\s*[2-9]\s*件|满\s*[2-9]\s*件/ },
  { key: '首购礼金/新人', re: /首购礼金|新人礼金|新客/ },
  { key: '晒单返现/返E卡', re: /晒单返|返现|返\s*\d+\s*元|返\s*E卡|猫超卡/i },
  { key: '直播间/领红包', re: /直播间|砸金蛋|红包|拍拍乐|惊喜红包/ },
];

const OFFICIAL_MALL_RE = /京东|天猫|淘宝|唯品会|苏宁|小米有品|华为商城|苹果官网|亚马逊|考拉|网易严选|山姆|盒马|官方|自营|旗舰店|超市|百亿补贴|超值购/;
const OFFICIAL_STORE_HINT_RE = /自营|官方旗舰店|官旗|旗舰店|天猫超市|天猫国际|百亿补贴|品牌直营|京东国际/;

function extractRequirements(text) {
  const s = String(text || '');
  const reqs = [];
  for (const { key, re } of REQUIREMENT_PATTERNS) {
    if (re.test(s)) reqs.push(key);
  }
  return reqs;
}

function parsePriceNumber(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;
  let m = text.match(/([0-9][0-9,]*(?:\.[0-9]{1,2})?)\s*元/);
  if (!m) m = text.match(/^[¥￥]?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/);
  if (!m) return null;
  const n = Number(m[1].replace(/,/g, ''));
  return Number.isFinite(n) && n > 0 ? n : null;
}

/* ---------------- 1. SMZDM Search (Nuxt 3 SSR) ---------------- */

function parseSmzdmNuxtHtml(html) {
  const m = html.match(/<script[^>]*id="__NUXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) {
    if (html.length < 3000 || /probev3\.js/.test(html) && !/<title>/.test(html)) {
      throw new BlockedError('SMZDM returned anti-bot challenge page');
    }
    throw new Error('SMZDM page missing __NUXT_DATA__ payload');
  }
  const arr = JSON.parse(m[1]);
  const rawDeals = arr.filter(
    (x) => x && typeof x === 'object' && !Array.isArray(x)
      && x.article_id !== undefined && x.article_price !== undefined,
  );

  const deals = [];
  const seen = new Set();
  for (const raw of rawDeals) {
    const o = derefNuxt(arr, raw);
    const id = String(o.article_id || '').trim();
    if (!id || seen.has(id)) continue;

    // Skip non-deal articles/posts without prices
    const chType = String(o.article_channel_type || '');
    const price = parsePriceNumber(o.article_price) || parsePriceNumber(o.article_subtitle);
    if (!price && chType !== 'youhui' && chType !== 'faxian') continue;

    seen.add(id);

    const title = stripTags(o.article_title || '');
    if (!title) continue;

    let mall = '';
    if (Array.isArray(o.article_mall) && o.article_mall[0]) {
      mall = stripTags(o.article_mall[0].article_title || o.article_mall[0].name || '');
    } else if (typeof o.article_mall === 'string') {
      mall = stripTags(o.article_mall);
    }

    const tags = [];
    const tagSrc = [].concat(o.article_tag_list || [], o.article_tag || [], o.show_list_tags || []);
    for (const t of tagSrc) {
      const label = typeof t === 'string' ? t : (t && (t.article_title || t.name || t.title));
      if (label && !tags.includes(label)) tags.push(String(label).trim());
    }

    const detailText = stripTags(o.bl_reason || o.article_content || '');
    const subtitle = stripTags(o.article_subtitle || '');
    const combinedText = `${title} ${subtitle} ${tags.join(' ')} ${detailText}`;

    const isTimeout = Boolean(o.article_is_timeout) || String(o.article_status_name || '').includes('过期');
    const isSoldOut = Boolean(o.article_is_sold_out) || String(o.article_status_name || '').includes('售罄');
    const status = isSoldOut ? '售罄' : (isTimeout ? '过期' : '有效');

    const worthy = Number(o.article_worthy) || 0;
    const unworthy = Number(o.article_unworthy) || 0;
    const worthyRate = (worthy + unworthy) > 0 ? Math.round((worthy / (worthy + unworthy)) * 100) : null;

    const url = String(o.article_url || `https://www.smzdm.com/p/${id}/`).replace(/^http:/, 'https:');
    const tsSec = Number(o.publish_date_lt) || 0;
    const timestamp = tsSec > 0 ? tsSec * 1000 : 0;
    const ageDays = timestamp > 0 ? Math.max(0, Math.round((Date.now() - timestamp) / 86400000)) : null;
    const isRecent = ageDays !== null ? ageDays <= 14 : true;

    deals.push({
      id,
      title,
      price,
      priceText: subtitle || (price ? `${price}元` : ''),
      mall: mall || '未知平台',
      date: String(o.article_format_date || ''),
      timestamp,
      ageDays,
      status,
      isActive: status === '有效',
      isRecentActive: status === '有效' && isRecent,
      worthy,
      unworthy,
      worthyRate,
      commentCount: Number(o.article_comment) || 0,
      tags,
      requirements: extractRequirements(combinedText),
      officialHint: OFFICIAL_STORE_HINT_RE.test(combinedText) || OFFICIAL_MALL_RE.test(mall),
      detailText,
      url,
    });
  }

  return deals;
}

async function searchSmzdmSingle(keyword, sort = 'time') {
  const filterParam = sort === 'score' ? 'order%3Ascore' : 'order%3Atime';
  const url = `https://search.smzdm.com/?s=${encodeURIComponent(keyword)}&channel_id=haojia&filters=${filterParam}&v=b`;
  const html = await getText(url, {
    headers: {
      'User-Agent': SMZDM_BOT_UA,
      Referer: 'https://www.smzdm.com/',
    },
  });
  return parseSmzdmNuxtHtml(html);
}

async function searchSmzdm(keyword, { sort = 'both', raw = false } = {}) {
  const modes = sort === 'both' ? ['time', 'score'] : [sort];
  const merged = new Map();
  const errors = [];

  for (const mode of modes) {
    try {
      const list = await searchSmzdmSingle(keyword, mode);
      for (const item of list) {
        if (!merged.has(item.id)) {
          merged.set(item.id, { ...item, matchedBy: [mode] });
        } else {
          merged.get(item.id).matchedBy.push(mode);
        }
      }
    } catch (err) {
      errors.push({ mode, message: err.message, blocked: err instanceof BlockedError });
    }
  }

  if (merged.size === 0 && errors.length === modes.length) {
    const anyBlocked = errors.some((e) => e.blocked);
    const err = new Error(errors.map((e) => `${e.mode}: ${e.message}`).join('; '));
    err.code = anyBlocked ? 'EBLOCKED' : 'ENETWORK';
    throw err;
  }

  const all = [...merged.values()];
  const filtered = raw ? all : all.filter((d) => isRelevant(keyword, d.title));

  return {
    totalFetched: all.length,
    filteredOut: all.length - filtered.length,
    deals: filtered,
    warnings: errors,
  };
}

/* ---------------- 2. SMZDM Deal Detail & Buyer Comments ---------------- */

async function fetchSmzdmDetail(dealUrl) {
  const url = String(dealUrl || '').replace(/^http:/, 'https:');
  if (!/^https:\/\/(?:www\.)?smzdm\.com\/p\/\d+/.test(url)) {
    throw new Error(`Invalid SMZDM deal URL: ${dealUrl}`);
  }
  const html = await getText(url, {
    headers: {
      'User-Agent': SMZDM_BOT_UA,
      Referer: 'https://search.smzdm.com/',
    },
  });
  if (html.length < 3000) {
    throw new BlockedError('SMZDM detail page blocked');
  }

  // Extract preferential description / article body
  const bodyChunks = [];
  const prefMatch = html.match(/<div[^>]*class="[^"]*item-preferential[^"]*"[^>]*>([\s\S]*?)<\/div>\s*<\/div>/i)
    || html.match(/<div[^>]*class="[^"]*describe[^"]*"[^>]*>([\s\S]*?)<\/div>/i)
    || html.match(/<article[^>]*>([\s\S]*?)<\/article>/i);
  if (prefMatch) {
    bodyChunks.push(stripTags(prefMatch[1]).slice(0, 1500));
  }

  // Extract buyer comments (Nuxt3 uses <article> per comment item after main article)
  const comments = [];
  const articleBlocks = html.match(/<article[\s\S]*?<\/article>/gi) || [];
  for (const blk of articleBlocks.slice(1, 16)) {
    const text = stripTags(blk).replace(/\s+\d*\s*回复\s*/g, ' | ').trim().slice(0, 260);
    if (text.length >= 6 && !comments.includes(text)) {
      comments.push(text);
      if (comments.length >= 10) break;
    }
  }

  // Legacy SMZDM HTML fallback
  if (comments.length === 0) {
    const commentBlocks = html.match(/<li[^>]*class="[^"]*comment_list[^"]*"[\s\S]*?<\/li>/gi) || [];
    for (const blk of commentBlocks.slice(0, 12)) {
      const txtM = blk.match(/<p[^>]*class="[^"]*p_content[^"]*"[^>]*>([\s\S]*?)<\/p>/i)
        || blk.match(/<span[^>]*itemprop="description"[^>]*>([\s\S]*?)<\/span>/i);
      const text = stripTags(txtM ? txtM[1] : blk).slice(0, 200);
      if (text && !comments.includes(text)) comments.push(text);
    }
  }

  return {
    url,
    bodyText: bodyChunks.join('\n').trim(),
    comments,
  };
}

/* ---------------- 3. JD Link / Short-Link Resolver ---------------- */

const JD_TITLE_SUFFIX = /【[^】]{0,25}】-京东\s*$|-京东\s*$/;
const JD_SKU_NAME = /"skuName"\s*:\s*"((?:[^"\\]|\\.){1,400})"/;

function extractJdSku(text) {
  const s = String(text || '');
  const m = s.match(/item(?:\.m)?\.jd\.com\/(?:product\/)?(\d{6,})/i)
    || s.match(/[?&]sku(?:Id)?=(\d{6,})/i);
  return m ? m[1] : null;
}

async function resolveJdInput(rawText) {
  let sku = extractJdSku(rawText);

  // Follow short links like https://u.jd.com/... or https://3.cn/...
  if (!sku) {
    const shortM = String(rawText || '').match(/https?:\/\/(?:u\.jd\.com|3\.cn|item\.jd\.com|item\.m\.jd\.com)\/[^\s"'<>]+/i);
    if (shortM) {
      try {
        const res = await fetchWithRetry(shortM[0], {
          headers: { 'User-Agent': MOBILE_UA },
          redirect: 'follow',
        }, 0);
        sku = extractJdSku(res.url);
        if (!sku) {
          const body = await res.text();
          sku = extractJdSku(body);
        }
      } catch (_e) {
        // Ignore redirect resolution failure; fall back to text parsing
      }
    }
  }

  if (!sku) return null;

  const url = `https://item.m.jd.com/product/${sku}.html`;
  const html = await getText(url, {
    headers: { 'User-Agent': MOBILE_UA, Referer: 'https://item.m.jd.com/' },
  });

  let title = '';
  const anchor = html.indexOf('window._itemInfo');
  if (anchor >= 0) {
    const region = html.slice(anchor, anchor + 200000);
    const pIdx = region.indexOf('"product"');
    const scope = pIdx >= 0 ? region.slice(pIdx, pIdx + 3000) : region;
    const nameM = scope.match(JD_SKU_NAME);
    if (nameM) {
      try {
        title = JSON.parse(`"${nameM[1]}"`).trim();
      } catch (_e) {
        title = nameM[1].trim();
      }
    }
  }

  if (!title) {
    const tm = html.match(/<title>([\s\S]*?)<\/title>/i);
    if (tm) {
      const cleaned = stripTags(tm[1]).replace(JD_TITLE_SUFFIX, '').trim();
      if (cleaned && !cleaned.includes('京东验证')) title = cleaned;
    }
  }

  return {
    sku,
    url,
    title: title || null,
    note: '京东未登录接口已屏蔽实时价格，已解析规范标题用于全网好价检索',
  };
}

/* ---------------- 4. Bilibili Review Search (WBI Signed) ---------------- */

const MIXIN_KEY_ENC_TAB = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35,
  27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13,
  37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4,
  22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52,
];

function md5(s) {
  return crypto.createHash('md5').update(s, 'utf-8').digest('hex');
}

function wbiSign(params, imgKey, subKey) {
  const mixinKey = MIXIN_KEY_ENC_TAB.map((n) => (imgKey + subKey)[n]).join('').slice(0, 32);
  const wts = Math.floor(Date.now() / 1000);
  const query = { ...params, wts };
  const sorted = Object.keys(query)
    .sort()
    .map((k) => {
      const v = String(query[k]).replace(/[!'()*]/g, '');
      return `${encodeURIComponent(k)}=${encodeURIComponent(v)}`;
    })
    .join('&');
  const wRid = md5(sorted + mixinKey);
  return `${sorted}&w_rid=${wRid}`;
}

function randomBuvid() {
  const hex = crypto.randomBytes(16).toString('hex').toUpperCase();
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}infoc`;
}

async function searchBilibili(keyword, limit = 8) {
  const nav = await getJSON('https://api.bilibili.com/x/web-interface/nav', {
    headers: { Referer: 'https://www.bilibili.com/' },
  });
  const wbiImg = nav && nav.data && nav.data.wbi_img;
  if (!wbiImg || !wbiImg.img_url || !wbiImg.sub_url) {
    throw new Error('Failed to fetch Bilibili WBI keys');
  }
  const imgKey = wbiImg.img_url.split('/').pop().split('.')[0];
  const subKey = wbiImg.sub_url.split('/').pop().split('.')[0];

  const qs = wbiSign({
    search_type: 'video',
    keyword: `${keyword} 评测`,
    page: 1,
    page_size: 15,
  }, imgKey, subKey);

  const res = await getJSON(`https://api.bilibili.com/x/web-interface/wbi/search/type?${qs}`, {
    headers: {
      Accept: 'application/json, text/plain, */*',
      Referer: 'https://www.bilibili.com/',
      Cookie: `buvid3=${randomBuvid()}; b_nut=${Math.floor(Date.now() / 1000)}`,
    },
  });

  if (res.code === -412) {
    throw new BlockedError('Bilibili returned -412 anti-bot block', 412);
  }
  if (res.code !== 0) {
    throw new Error(`Bilibili API error code=${res.code}: ${res.message || ''}`);
  }

  const list = (res.data && Array.isArray(res.data.result) ? res.data.result : [])
    .map((v) => {
      const title = stripTags(v.title || '');
      const tag = String(v.tag || '');
      const risk = assess(`${title} ${tag}`, Boolean(v.is_union_video));
      const isNegative = /翻车|避坑|别买|劝退|踩雷|差评|失望|缺点/.test(title);
      return {
        bvid: v.bvid || '',
        title,
        author: v.author || '',
        play: Number(v.play) || 0,
        duration: v.duration || '',
        pubdate: v.pubdate ? new Date(v.pubdate * 1000).toISOString().slice(0, 10) : '',
        url: v.bvid ? `https://www.bilibili.com/video/${v.bvid}` : '',
        isNegativeReview: isNegative,
        risk,
      };
    })
    // Put non-sponsored videos first, sink sponsored videos to bottom
    .sort((a, b) => Number(a.risk.sponsored) - Number(b.risk.sponsored) || b.play - a.play)
    .slice(0, limit);

  return { videos: list };
}

module.exports = {
  searchSmzdm,
  fetchSmzdmDetail,
  resolveJdInput,
  searchBilibili,
  extractRequirements,
};
