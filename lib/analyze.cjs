// @ts-check
'use strict';

const { matchBot } = require('./bots.cjs');
const { buildMatchers, inRanges, isPrivate } = require('./ranges.cjs');

/** @typedef {import('./parse.cjs').Hit} Hit */
/** @typedef {import('./bots.cjs').Bot} Bot */

/**
 * @typedef {{
 *   bot: string,
 *   operator: string,
 *   category: Bot['category'],
 *   checked: boolean,
 *   hits: number,
 *   verified: number,
 *   unverified: number,
 *   unverifiedPaths: Map<string, number>,
 *   status: Record<string, number>,
 *   paths: Map<string, number>,
 *   first: Date | null,
 *   last: Date | null,
 * }} BotStats
 *
 * `hits` counts every request naming the bot. Status, paths and times describe
 * only the requests that are in the bot's published ranges, or all of them
 * when no list is checked: an impostor's requests must not be reported as the
 * real bot's behaviour.
 */

/**
 * Collects bot hits one at a time, so logs of any size stream through.
 * Ordinary visitors are only counted, never stored.
 * @param {import('./ranges.cjs').RangeData} ranges
 * @param {{ ipFrom?: 'remote' | 'forwarded' }} [opts]
 */
function createAnalyzer(ranges, opts = {}) {
  const matchers = buildMatchers(ranges);
  /** @type {Map<string, BotStats>} */
  const bots = new Map();
  const totals = { lines: 0, parsed: 0, unparsed: 0, botHits: 0, privateIps: 0, missingForwarded: 0 };

  return {
    totals,
    bots,
    /** @param {Hit | null} hit */
    add(hit) {
      totals.lines++;
      if (!hit) {
        totals.unparsed++;
        return;
      }
      totals.parsed++;
      const bot = matchBot(hit.ua);
      if (!bot) return;
      totals.botHits++;
      let ip = hit.ip;
      if (opts.ipFrom === 'forwarded') {
        if (hit.forwardedFor) ip = hit.forwardedFor;
        else totals.missingForwarded++;
      }
      if (isPrivate(ip)) totals.privateIps++;
      // Only lists that are actually loaded count; a missing list means "not checked", never "failed".
      const sources = bot.sources.filter((id) => matchers.has(id));
      let s = bots.get(bot.name);
      if (!s) {
        s = {
          bot: bot.name, operator: bot.operator, category: bot.category, checked: sources.length > 0,
          hits: 0, verified: 0, unverified: 0, unverifiedPaths: new Map(), status: {}, paths: new Map(), first: null, last: null,
        };
        bots.set(bot.name, s);
      }
      s.hits++;
      const p = hit.path.split('?')[0] || '/';
      if (sources.length) {
        if (inRanges(matchers, sources, ip)) s.verified++;
        else {
          s.unverified++;
          s.unverifiedPaths.set(p, (s.unverifiedPaths.get(p) ?? 0) + 1);
          return;
        }
      }
      const code = hit.status ? String(hit.status) : '-';
      s.status[code] = (s.status[code] ?? 0) + 1;
      s.paths.set(p, (s.paths.get(p) ?? 0) + 1);
      if (hit.time && !Number.isNaN(hit.time.getTime())) {
        if (!s.first || hit.time < s.first) s.first = hit.time;
        if (!s.last || hit.time > s.last) s.last = hit.time;
      }
    },
  };
}

/** @param {Map<string, number>} m @param {number} n */
const topOf = (m, n) => [...m].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0])).slice(0, n).map(([path, hits]) => ({ path, hits }));

/**
 * @param {ReturnType<typeof createAnalyzer>} a
 * @param {{ top?: number }} [opts]
 */
function summarize(a, opts = {}) {
  const top = opts.top ?? 5;
  const bots = [...a.bots.values()].sort((x, y) => y.hits - x.hits || x.bot.localeCompare(y.bot)).map((s) => ({
    bot: s.bot,
    operator: s.operator,
    category: s.category,
    hits: s.hits,
    verification: s.checked ? { inRanges: s.verified, notInRanges: s.unverified, notInRangesTopPaths: topOf(s.unverifiedPaths, top) } : null,
    status: s.status,
    blocked: Object.entries(s.status).filter(([c]) => c === '401' || c === '403' || c === '429').reduce((n, [, v]) => n + v, 0),
    topPaths: topOf(s.paths, top),
    first: s.first ? s.first.toISOString() : null,
    last: s.last ? s.last.toISOString() : null,
  }));
  /** @type {Record<string, number>} */
  const byCategory = {};
  for (const b of bots) byCategory[b.category] = (byCategory[b.category] ?? 0) + b.hits;
  const checked = bots.reduce((n, b) => n + (b.verification ? b.verification.inRanges + b.verification.notInRanges : 0), 0);
  const failedChecks = bots.reduce((n, b) => n + (b.verification ? b.verification.notInRanges : 0), 0);
  /** @type {string[]} */
  const warnings = [];
  if (a.totals.botHits && a.totals.privateIps / a.totals.botHits > 0.5) {
    warnings.push('Most AI-bot hits come from private addresses: the log probably records a proxy or load balancer. See "Behind a CDN or proxy" in the README.');
  } else if (checked >= 10 && failedChecks / checked > 0.9) {
    warnings.push('Almost no hits match the published ranges. If your server is behind a CDN or proxy, the logged IP is the proxy\'s. See "Behind a CDN or proxy" in the README.');
  }
  if (a.totals.missingForwarded) warnings.push(`${a.totals.missingForwarded} AI-bot hit(s) had no X-Forwarded-For field; their logged address was used.`);
  if (a.totals.lines && a.totals.unparsed / a.totals.lines > 0.5) warnings.push('More than half the lines could not be read. Supported: combined/common log format and JSON lines.');
  return { totals: a.totals, byCategory, bots, warnings };
}

module.exports = { createAnalyzer, summarize };
