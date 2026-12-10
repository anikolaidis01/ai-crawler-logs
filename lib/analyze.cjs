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
 *   verifiable: boolean,
 *   hits: number,
 *   verified: number,
 *   unverified: number,
 *   status: Record<string, number>,
 *   paths: Map<string, number>,
 *   first: Date | null,
 *   last: Date | null,
 * }} BotStats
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
      let s = bots.get(bot.name);
      if (!s) {
        s = { bot: bot.name, operator: bot.operator, category: bot.category, verifiable: bot.sources.length > 0, hits: 0, verified: 0, unverified: 0, status: {}, paths: new Map(), first: null, last: null };
        bots.set(bot.name, s);
      }
      s.hits++;
      if (bot.sources.length) {
        if (inRanges(matchers, bot.sources, ip)) s.verified++;
        else s.unverified++;
      }
      const code = hit.status ? String(hit.status) : '-';
      s.status[code] = (s.status[code] ?? 0) + 1;
      const p = hit.path.split('?')[0] || '/';
      s.paths.set(p, (s.paths.get(p) ?? 0) + 1);
      if (hit.time && !Number.isNaN(hit.time.getTime())) {
        if (!s.first || hit.time < s.first) s.first = hit.time;
        if (!s.last || hit.time > s.last) s.last = hit.time;
      }
    },
  };
}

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
    verification: s.verifiable ? { inRanges: s.verified, notInRanges: s.unverified } : null,
    status: s.status,
    blocked: Object.entries(s.status).filter(([c]) => c === '401' || c === '403' || c === '429').reduce((n, [, v]) => n + v, 0),
    topPaths: [...s.paths].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0])).slice(0, top).map(([path, hits]) => ({ path, hits })),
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
    warnings.push('Most AI-bot hits come from private addresses: the log probably records a proxy or load balancer. Try --ip forwarded.');
  } else if (checked >= 10 && failedChecks / checked > 0.9) {
    warnings.push('Almost no hits match the published ranges. If your server is behind a CDN or proxy, the logged IP is the proxy: try --ip forwarded.');
  }
  if (a.totals.missingForwarded) warnings.push(`${a.totals.missingForwarded} AI-bot hit(s) had no X-Forwarded-For field; their logged address was used.`);
  if (a.totals.lines && a.totals.unparsed / a.totals.lines > 0.5) warnings.push('More than half the lines could not be read. Supported: combined/common log format and JSON lines.');
  return { totals: a.totals, byCategory, bots, warnings };
}

module.exports = { createAnalyzer, summarize };
