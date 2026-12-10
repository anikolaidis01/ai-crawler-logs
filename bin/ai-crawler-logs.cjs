#!/usr/bin/env node
// @ts-check
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { parseLine, readLines } = require('../lib/parse.cjs');
const { createAnalyzer, summarize } = require('../lib/analyze.cjs');
const { loadRanges, fetchRanges, CACHE } = require('../lib/ranges.cjs');
const { CATEGORY_LABEL } = require('../lib/bots.cjs');

const HELP = `ai-crawler-logs: see which AI crawlers read your site, from your access logs.

Usage:
  ai-crawler-logs [files...] [--ip remote|forwarded] [--format text|json|markdown|csv] [--top N]
  ai-crawler-logs update-ranges

Reads nginx/Apache combined or common logs and JSON-lines logs (Caddy,
Traefik, nginx escape=json). Files ending in .gz are decompressed. With no
files, or "-", it reads standard input.

  --ip forwarded  use the last X-Forwarded-For address (the one your proxy added)
  --format        text (default), json, markdown or csv
  --top N         paths to show per bot (default 5)
  --ranges FILE   use this IP-range file instead of the built-in one

update-ranges downloads the current IP ranges from each company's official
list into a local cache. Each list is then taken from whichever of the cache
and the built-in copy is newer.

Exit codes: 0 report printed, 1 a list failed to download or a file could not
be read, 2 usage error.

https://github.com/anikolaidis01/ai-crawler-logs`;

/** @param {string} msg */
function usage(msg) {
  process.stderr.write(`ai-crawler-logs: ${msg}\nRun ai-crawler-logs --help for usage.\n`);
  process.exit(2);
}

const UNSAFE = new RegExp('[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]', 'g');

/**
 * Log content comes from the internet: drop control characters (terminal
 * escapes, newlines) and cap the length before printing anything from it.
 * @param {string} s
 * @param {number} [max]
 */
function clean(s, max = 120) {
  // eslint-disable-next-line no-control-regex
  const t = s.replace(UNSAFE, '?');
  return t.length > max ? t.slice(0, max - 1) + '...' : t;
}
/** @param {string} s */
const md = (s) => clean(s).replace(/[\\`*_{}[\]()#+!|<>~-]/g, (c) => '\\' + c);
/** @param {string} s */
const csv = (s) => {
  let t = clean(s, 2000);
  if (/^[=+\-@\t\r]/.test(t)) t = "'" + t;
  return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};

async function updateRanges() {
  const prev = loadRanges();
  const { data, failed } = await fetchRanges(prev);
  fs.mkdirSync(path.dirname(CACHE), { recursive: true });
  fs.writeFileSync(CACHE, JSON.stringify(data, null, 1) + '\n');
  const ok = Object.keys(data.sources).length - failed.length;
  process.stdout.write(`Saved ${ok} up-to-date range list(s) to ${CACHE}\n`);
  for (const f of failed) process.stdout.write(`  ${f.id}: ${f.error} (kept the previous copy)\n`);
  process.exit(failed.length ? 1 : 0);
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv[0] === 'update-ranges') {
    if (argv.length > 1) usage('update-ranges takes no arguments');
    return updateRanges();
  }
  /** @type {string[]} */
  const files = [];
  let format = 'text';
  /** @type {'remote' | 'forwarded'} */
  let ipFrom = 'remote';
  let top = 5;
  /** @type {string | undefined} */
  let rangesFile;
  /** @param {number} i @param {string} a */
  const val = (i, a) => (a.includes('=') ? a.slice(a.indexOf('=') + 1) : argv[i + 1]);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const name = a.split('=')[0];
    const skip = a.includes('=') ? 0 : 1;
    if (a === '-h' || a === '--help') {
      process.stdout.write(HELP + '\n');
      process.exit(0);
    } else if (name === '--format') {
      format = val(i, a) ?? '';
      if (!['text', 'json', 'markdown', 'csv'].includes(format)) usage(`unknown format "${format}"`);
      i += skip;
    } else if (name === '--ip') {
      const v = val(i, a);
      if (v !== 'remote' && v !== 'forwarded') return usage('--ip must be remote or forwarded');
      ipFrom = v;
      i += skip;
    } else if (name === '--top') {
      top = Number(val(i, a));
      if (!Number.isInteger(top) || top < 0) usage('--top needs a whole number');
      i += skip;
    } else if (name === '--ranges') {
      rangesFile = val(i, a);
      if (!rangesFile) usage('--ranges needs a file');
      i += skip;
    } else if (a.startsWith('-') && a !== '-') usage(`unknown option ${a}`);
    else files.push(a);
  }
  if (files.length === 0) {
    if (process.stdin.isTTY) usage('give a log file, or pipe one in');
    files.push('-');
  }
  for (const f of files) if (f !== '-' && !fs.existsSync(f)) usage(`${f}: not found`);

  let ranges;
  try {
    ranges = loadRanges({ file: rangesFile });
  } catch (e) {
    usage(/** @type {Error} */ (e).message);
    return;
  }
  const an = createAnalyzer(ranges, { ipFrom });
  for (const f of files) for await (const line of readLines(f)) an.add(parseLine(line));
  const report = summarize(an, { top });
  const rangeDate = ranges.generated ? ranges.generated.slice(0, 10) : 'unknown';
  const FROM = { file: 'your file', 'built-in': 'built-in copy', 'built-in+cache': 'updated copy', none: 'none loaded' };
  const rangeNote = `IP ranges: ${FROM[ranges.from]} from ${rangeDate}`;

  if (format === 'json') {
    process.stdout.write(JSON.stringify({ ...report, ranges: { from: ranges.from, date: ranges.generated } }, null, 2) + '\n');
    return;
  }
  if (format === 'csv') {
    process.stdout.write('bot,operator,category,hits,in_ranges,not_in_ranges,blocked,first,last\n');
    for (const b of report.bots) {
      process.stdout.write([b.bot, b.operator, b.category, b.hits, b.verification?.inRanges ?? '', b.verification?.notInRanges ?? '', b.blocked, b.first ?? '', b.last ?? ''].map((v) => csv(String(v))).join(',') + '\n');
    }
    return;
  }
  /** @param {{ verification: { inRanges: number, notInRanges: number } | null }} b */
  const verif = (b) => (b.verification ? `${b.verification.inRanges} in ranges, ${b.verification.notInRanges} not` : 'not checked by this tool');
  /** @param {Record<string, number>} s */
  const statuses = (s) => Object.entries(s).sort((x, y) => y[1] - x[1]).map(([c, n]) => `${c}×${n}`).join(' ');

  if (format === 'markdown') {
    const out = ['# AI crawler report', '', `${report.totals.botHits} AI-bot hits in ${report.totals.parsed} log lines. ${rangeNote}.`, ''];
    out.push('| Bot | Operator | Purpose | Hits | Published IP ranges | Blocked (401/403/429) | Last seen (UTC) |', '|---|---|---|--:|---|--:|---|');
    for (const b of report.bots) out.push(`| ${md(b.bot)} | ${md(b.operator)} | ${CATEGORY_LABEL[b.category]} | ${b.hits} | ${verif(b)} | ${b.blocked} | ${b.last ? b.last.replace('T', ' ').slice(0, 16) : ''} |`);
    for (const b of report.bots) {
      if (!b.topPaths.length) continue;
      out.push('', `## ${md(b.bot)}`, '', ...b.topPaths.map((p) => `- \`${clean(p.path).replace(/`/g, "'")}\` ${p.hits}`));
    }
    if (report.warnings.length) out.push('', ...report.warnings.map((w) => `> ${w}`));
    process.stdout.write(out.join('\n') + '\n');
    return;
  }

  const w = process.stdout;
  w.write(`${report.totals.botHits} AI-bot hit(s) in ${report.totals.parsed} log line(s)`);
  w.write(report.totals.unparsed ? ` (${report.totals.unparsed} line(s) not understood)\n` : '\n');
  if (report.bots.length) {
    const cats = Object.entries(report.byCategory).map(([c, n]) => `${CATEGORY_LABEL[/** @type {keyof typeof CATEGORY_LABEL} */ (c)]} ${n}`).join(', ');
    w.write(`By purpose: ${cats}\n`);
  }
  for (const b of report.bots) {
    w.write(`\n${clean(b.bot)}  (${clean(b.operator)}, ${CATEGORY_LABEL[b.category]})  ${b.hits} hit(s)\n`);
    w.write(`  IP check: ${verif(b)}\n`);
    if (Object.keys(b.status).length) w.write(`  Status:   ${statuses(b.status)}${b.blocked ? `  (${b.blocked} blocked)` : ''}\n`);
    if (b.first) w.write(`  Seen:     ${b.first.replace('T', ' ').slice(0, 16)} to ${(b.last ?? '').replace('T', ' ').slice(0, 16)} UTC\n`);
    for (const p of b.topPaths) w.write(`  ${String(p.hits).padStart(6)}  ${clean(p.path)}\n`);
    if (b.verification?.notInRanges) {
      w.write(`  Not in ranges (left out above):\n`);
      for (const p of b.verification.notInRangesTopPaths) w.write(`  ${String(p.hits).padStart(6)}  ${clean(p.path)}\n`);
    }
  }
  if (report.bots.some((b) => b.verification && b.verification.notInRanges)) {
    w.write('\n"Not in ranges" means the address is not in the company\'s published list. It can be an\nimpostor using the bot\'s name, or a list that is out of date (run update-ranges). Those\nrequests are left out of the status, times and paths shown for the bot.\n');
  }
  for (const msg of report.warnings) w.write(`\nNote: ${msg}\n`);
  w.write(`\n${rangeNote}.\n`);
}

main().catch((e) => {
  process.stderr.write(`ai-crawler-logs: ${/** @type {Error} */ (e).message}\n`);
  process.exit(1);
});
