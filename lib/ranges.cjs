// @ts-check
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');

/**
 * Official IP-range files, one per source id. Only these URLs are ever fetched.
 * Which bots each source verifies is set in bots.cjs.
 */
const SOURCES = {
  'openai-gptbot': 'https://openai.com/gptbot.json',
  'openai-searchbot': 'https://openai.com/searchbot.json',
  'openai-chatgpt-user': 'https://openai.com/chatgpt-user.json',
  anthropic: 'https://claude.com/crawling/bots.json',
  'perplexity-bot': 'https://www.perplexity.ai/perplexitybot.json',
  'perplexity-user': 'https://www.perplexity.ai/perplexity-user.json',
  'google-common': 'https://developers.google.com/static/crawling/ipranges/common-crawlers.json',
  'google-user': 'https://developers.google.com/static/crawling/ipranges/user-triggered-fetchers.json',
  'google-user-google': 'https://developers.google.com/static/crawling/ipranges/user-triggered-fetchers-google.json',
  'google-agents': 'https://developers.google.com/static/crawling/ipranges/user-triggered-agents.json',
  commoncrawl: 'https://index.commoncrawl.org/ccbot.json',
  duckduckgo: 'https://duckduckgo.com/duckassistbot.json',
  'mistral-user': 'https://mistral.ai/mistralai-user-ips.json',
  'mistral-index': 'https://mistral.ai/mistralai-index-ips.json',
};

/** @typedef {{ url: string, creationTime: string | null, fetched: string, v4: string[], v6: string[] }} Source */
/** @typedef {{ generated: string, sources: Record<string, Source> }} RangeData */

const BUNDLED = path.join(__dirname, '..', 'data', 'ranges.json');
const CACHE = path.join(
  process.env.XDG_CACHE_HOME ?? (process.platform === 'win32' ? process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local') : path.join(os.homedir(), '.cache')),
  'ai-crawler-logs',
  'ranges.json',
);

/**
 * Turn a vendor file into lists of CIDRs. Rejects anything that is not the
 * `{ prefixes: [{ ipv4Prefix | ipv6Prefix }] }` shape or holds an invalid prefix.
 * @param {unknown} json
 */
function parseRangeFile(json) {
  const o = /** @type {any} */ (json);
  if (!o || !Array.isArray(o.prefixes) || o.prefixes.length === 0) throw new Error('no "prefixes" list');
  /** @type {string[]} */ const v4 = [];
  /** @type {string[]} */ const v6 = [];
  for (const p of o.prefixes) {
    const cidr = p && (p.ipv4Prefix ?? p.ipv6Prefix);
    if (typeof cidr !== 'string') throw new Error('prefix without ipv4Prefix or ipv6Prefix');
    const [addr, bits] = cidr.split('/');
    const fam = net.isIP(addr);
    const n = Number(bits);
    if (!fam || !Number.isInteger(n) || n < 0 || n > (fam === 4 ? 32 : 128)) throw new Error(`invalid prefix ${JSON.stringify(cidr).slice(0, 60)}`);
    (fam === 4 ? v4 : v6).push(`${addr}/${n}`);
  }
  return { v4, v6, creationTime: typeof o.creationTime === 'string' ? o.creationTime.slice(0, 40) : null };
}

/** @param {string} f @returns {RangeData | null} */
function readRangeFile(f) {
  try {
    const data = JSON.parse(fs.readFileSync(f, 'utf8'));
    if (data && data.sources && typeof data.sources === 'object') return data;
  } catch {
    // missing or unreadable
  }
  return null;
}

/**
 * Load range data. With `file`, exactly that file. Otherwise the bundled snapshot,
 * with each list replaced by the copy from `update-ranges` when that copy is newer,
 * so an old cache never hides a list added or refreshed in a later release.
 * @param {{ file?: string, cache?: string, bundled?: string }} [opts]
 * @returns {RangeData & { from: 'file' | 'built-in' | 'built-in+cache' | 'none' }}
 */
function loadRanges(opts = {}) {
  if (opts.file) {
    const data = readRangeFile(opts.file);
    if (!data) throw new Error(`cannot read ranges file ${opts.file}`);
    return { ...data, from: 'file' };
  }
  const bundled = readRangeFile(opts.bundled ?? BUNDLED);
  const cache = readRangeFile(opts.cache ?? CACHE);
  if (!bundled && !cache) return { generated: '', sources: {}, from: 'none' };
  /** @type {RangeData['sources']} */
  const sources = { ...(bundled?.sources ?? {}) };
  let usedCache = false;
  for (const [id, s] of Object.entries(cache?.sources ?? {})) {
    if (!(id in SOURCES)) continue;
    if (!sources[id] || String(s.fetched) > String(sources[id].fetched)) {
      sources[id] = s;
      usedCache = true;
    }
  }
  const generated = [bundled?.generated ?? '', usedCache ? cache?.generated ?? '' : ''].sort().pop() ?? '';
  return { generated, sources, from: usedCache ? 'built-in+cache' : 'built-in' };
}

/**
 * A matcher per source id.
 * @param {RangeData} data
 */
function buildMatchers(data) {
  /** @type {Map<string, net.BlockList>} */
  const map = new Map();
  for (const [id, s] of Object.entries(data.sources)) {
    const bl = new net.BlockList();
    for (const c of s.v4) {
      const [a, b] = c.split('/');
      bl.addSubnet(a, Number(b), 'ipv4');
    }
    for (const c of s.v6) {
      const [a, b] = c.split('/');
      bl.addSubnet(a, Number(b), 'ipv6');
    }
    map.set(id, bl);
  }
  return map;
}

/**
 * Whether `ip` is in any of the listed sources. IPv4-mapped IPv6 (`::ffff:1.2.3.4`) counts as IPv4.
 * @param {Map<string, net.BlockList>} matchers
 * @param {string[]} sourceIds
 * @param {string} ip
 */
function inRanges(matchers, sourceIds, ip) {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  const addr = mapped ? mapped[1] : ip;
  const fam = net.isIP(addr);
  if (!fam) return false;
  return sourceIds.some((id) => matchers.get(id)?.check(addr, fam === 4 ? 'ipv4' : 'ipv6'));
}

/** True for loopback, private, link-local and unique-local addresses: a proxy, not the client. @param {string} ip */
function isPrivate(ip) {
  const a = ip.replace(/^::ffff:/i, '');
  if (net.isIPv4(a)) return /^(10\.|127\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a);
  if (net.isIPv6(a)) return /^(::1$|f[cd]|fe[89ab])/i.test(a);
  return false;
}

/**
 * Download every source with a timeout and size cap. A source that fails keeps
 * its previous data; the result says which ones failed.
 * @param {RangeData} previous
 * @param {{ fetch?: typeof fetch, timeoutMs?: number, maxBytes?: number }} [opts]
 */
async function fetchRanges(previous, opts = {}) {
  const doFetch = opts.fetch ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 20000;
  const maxBytes = opts.maxBytes ?? 2_000_000;
  /** @type {RangeData} */
  const out = { generated: new Date().toISOString(), sources: { ...previous.sources } };
  /** @type {{ id: string, error: string }[]} */
  const failed = [];
  await Promise.all(Object.entries(SOURCES).map(async ([id, url]) => {
    try {
      const res = await doFetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: { 'user-agent': 'ai-crawler-logs' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      if (text.length > maxBytes) throw new Error('response too large');
      const parsed = parseRangeFile(JSON.parse(text));
      out.sources[id] = { url, creationTime: parsed.creationTime, fetched: out.generated, v4: parsed.v4, v6: parsed.v6 };
    } catch (e) {
      failed.push({ id, error: /** @type {Error} */ (e).message });
    }
  }));
  // Keep a stable order so the bundled file diffs cleanly.
  out.sources = Object.fromEntries(Object.keys(SOURCES).filter((k) => out.sources[k]).map((k) => [k, out.sources[k]]));
  return { data: out, failed };
}

module.exports = { SOURCES, BUNDLED, CACHE, parseRangeFile, loadRanges, buildMatchers, inRanges, isPrivate, fetchRanges };
