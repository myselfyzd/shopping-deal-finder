'use strict';

/**
 * Lightweight zero-dependency HTTP client with per-domain rate limiting,
 * timeout, single retry, and 403/412/429 circuit-breaker awareness.
 */

const USER_AGENTS = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
];

const SMZDM_BOT_UA = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
const MOBILE_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

const lastRequestByHost = new Map();
const MIN_INTERVAL_MS = 1200;

function pickUA() {
  return USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)];
}

async function waitForDomain(url) {
  const host = new URL(url).hostname;
  const prev = lastRequestByHost.get(host) || 0;
  const wait = MIN_INTERVAL_MS - (Date.now() - prev);
  if (wait > 0) {
    await new Promise((r) => setTimeout(r, wait));
  }
  lastRequestByHost.set(host, Date.now());
}

class BlockedError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.name = 'BlockedError';
    this.code = 'EBLOCKED';
    this.status = status;
  }
}

async function fetchWithRetry(url, options = {}, retries = 1) {
  const timeoutMs = options.timeoutMs || 12000;
  const headers = {
    'User-Agent': pickUA(),
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    ...options.headers,
  };

  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      await waitForDomain(url);
      const res = await fetch(url, {
        method: options.method || 'GET',
        headers,
        redirect: options.redirect || 'follow',
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status === 403 || res.status === 412 || res.status === 429) {
        throw new BlockedError(`HTTP ${res.status} (anti-bot/rate-limited)`, res.status);
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} ${res.statusText}`);
      }
      return res;
    } catch (err) {
      lastErr = err;
      if (err instanceof BlockedError || attempt === retries) break;
      await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
    }
  }
  throw lastErr;
}

async function getText(url, options = {}) {
  const res = await fetchWithRetry(url, options);
  return res.text();
}

async function getJSON(url, options = {}) {
  const res = await fetchWithRetry(url, options);
  return res.json();
}

function stripTags(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&yen;/gi, '¥')
    .replace(/\s+/g, ' ')
    .trim();
}

module.exports = {
  SMZDM_BOT_UA,
  MOBILE_UA,
  BlockedError,
  fetchWithRetry,
  getText,
  getJSON,
  stripTags,
};
