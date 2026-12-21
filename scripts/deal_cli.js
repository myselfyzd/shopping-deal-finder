#!/usr/bin/env node
'use strict';

/**
 * shopping-deal-finder CLI
 *
 * Distilled core engine from PriceLens + upgraded for SMZDM Nuxt 3 SSR.
 * Zero npm dependencies (Node.js >= 18).
 *
 * Usage:
 *   node deal_cli.js --query "索尼 WH-1000XM5"
 *   node deal_cli.js --input "https://item.jd.com/100038004353.html"
 *   node deal_cli.js --query "亚瑟士 Kayano 31" --reviews --comments 1
 *   node deal_cli.js --detail "https://www.smzdm.com/p/184386241/"
 */

const {
  searchSmzdm,
  fetchSmzdmDetail,
  resolveJdInput,
  searchBilibili,
} = require('./sources');

function parseArgs(argv) {
  const args = {
    query: '',
    input: '',
    detail: '',
    sort: 'both', // both | time | score
    activeOnly: false,
    officialOnly: false,
    reviews: false,
    comments: 0,
    raw: false,
    limit: 15,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--query' || a === '-q') args.query = argv[++i] || '';
    else if (a === '--input' || a === '-i') args.input = argv[++i] || '';
    else if (a === '--detail' || a === '-d') args.detail = argv[++i] || '';
    else if (a === '--sort' || a === '-s') args.sort = argv[++i] || 'both';
    else if (a === '--active-only') args.activeOnly = true;
    else if (a === '--official-only') args.officialOnly = true;
    else if (a === '--reviews') args.reviews = true;
    else if (a === '--comments') args.comments = Number(argv[++i] || 1);
    else if (a === '--raw') args.raw = true;
    else if (a === '--limit' || a === '-n') args.limit = Math.max(1, Number(argv[++i] || 15));
    else if (!a.startsWith('-') && !args.query) args.query = a;
  }
  return args;
}

function summarizeByPlatform(deals) {
  const byPlatform = new Map();
  for (const d of deals) {
    if (!d.price) continue;
    const key = d.mall || '未知平台';
    if (!byPlatform.has(key)) {
      byPlatform.set(key, {
        platform: key,
        bestActive: null,
        bestHistorical: null,
        dealCount: 0,
      });
    }
    const entry = byPlatform.get(key);
    entry.dealCount += 1;
    const brief = {
      price: d.price,
      date: d.date,
      ageDays: d.ageDays,
      status: d.status,
      requirements: d.requirements,
      title: d.title,
      url: d.url,
    };
    if (d.isRecentActive && (!entry.bestActive || d.price < entry.bestActive.price)) {
      entry.bestActive = brief;
    }
    if (!entry.bestHistorical || d.price < entry.bestHistorical.price) {
      entry.bestHistorical = brief;
    }
  }
  return [...byPlatform.values()].sort((a, b) => {
    const pa = a.bestActive ? a.bestActive.price : (a.bestHistorical ? a.bestHistorical.price : Infinity);
    const pb = b.bestActive ? b.bestActive.price : (b.bestHistorical ? b.bestHistorical.price : Infinity);
    return pa - pb;
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  // Mode 1: Inspect single SMZDM deal detail + buyer comments
  if (args.detail) {
    const detail = await fetchSmzdmDetail(args.detail);
    console.log(JSON.stringify({ mode: 'detail', detail }, null, 2));
    return;
  }

  const output = {
    fetchedAt: new Date().toISOString(),
    resolvedInput: null,
    query: args.query.trim(),
    sourceStatus: {},
    summary: {
      activeCount: 0,
      expiredCount: 0,
      lowestActivePrice: null,
      lowestHistoricalPrice: null,
      byPlatform: [],
    },
    deals: [],
    dealComments: [],
    reviews: [],
  };

  // Mode 2: Resolve JD link/share text if provided
  if (args.input) {
    try {
      const resolved = await resolveJdInput(args.input);
      if (resolved) {
        output.resolvedInput = resolved;
        output.sourceStatus.jd = resolved.title ? 'ok' : 'empty';
        if (!output.query && resolved.title) {
          output.query = resolved.title;
        }
      }
    } catch (err) {
      output.sourceStatus.jd = `error: ${err.message}`;
    }
  }

  if (!output.query) {
    console.error('Error: Please provide --query "<keyword>" or --input "<url>" or --detail "<smzdm_url>"');
    process.exit(1);
  }

  // Primary source: SMZDM Haojia deals (latest + score/historical)
  try {
    const sm = await searchSmzdm(output.query, { sort: args.sort, raw: args.raw });
    let deals = sm.deals;
    if (args.activeOnly) deals = deals.filter((d) => d.isActive);
    if (args.officialOnly) deals = deals.filter((d) => d.officialHint);

    // Sort: recent active (<=14d) first by price asc, then older active, then expired
    deals.sort((a, b) => {
      const rank = (d) => (d.isRecentActive ? 0 : (d.isActive ? 1 : 2));
      if (rank(a) !== rank(b)) return rank(a) - rank(b);
      const pa = a.price ?? Infinity;
      const pb = b.price ?? Infinity;
      return pa - pb;
    });

    const recentActive = deals.filter((d) => d.isRecentActive && d.price);
    const activeDeals = deals.filter((d) => d.isActive && d.price);
    const allPriced = deals.filter((d) => d.price);

    output.sourceStatus.smzdm = deals.length > 0 ? 'ok' : 'empty';
    output.summary = {
      totalFetched: sm.totalFetched,
      filteredOut: sm.filteredOut,
      recentActiveCount: recentActive.length,
      activeCount: activeDeals.length,
      expiredCount: deals.length - activeDeals.length,
      lowestRecentActivePrice: recentActive.length ? recentActive[0].price : null,
      lowestHistoricalPrice: allPriced.length
        ? Math.min(...allPriced.map((d) => d.price))
        : null,
      byPlatform: summarizeByPlatform(deals),
    };
    output.deals = deals.slice(0, args.limit);
  } catch (err) {
    output.sourceStatus.smzdm = err.code === 'EBLOCKED'
      ? `blocked: ${err.message}`
      : `error: ${err.message}`;
  }

  // Optional: fetch buyer comments for top N deals
  if (args.comments > 0 && output.deals.length > 0) {
    const targets = output.deals.slice(0, Math.min(args.comments, 3));
    for (const d of targets) {
      try {
        const det = await fetchSmzdmDetail(d.url);
        output.dealComments.push({
          dealId: d.id,
          title: d.title,
          price: d.price,
          url: d.url,
          comments: det.comments.slice(0, 8),
        });
      } catch (err) {
        output.dealComments.push({
          dealId: d.id,
          url: d.url,
          error: err.message,
        });
      }
    }
  }

  // Optional: Bilibili reviews with sponsor/hype risk flags
  if (args.reviews) {
    try {
      const bili = await searchBilibili(output.query, 8);
      output.sourceStatus.bilibili = bili.videos.length > 0 ? 'ok' : 'empty';
      output.reviews = bili.videos;
    } catch (err) {
      output.sourceStatus.bilibili = err.code === 'EBLOCKED'
        ? `blocked: ${err.message}`
        : `error: ${err.message}`;
    }
  }

  console.log(JSON.stringify(output, null, 2));
}

main().catch((err) => {
  console.error(JSON.stringify({ error: err.message }));
  process.exit(1);
});
