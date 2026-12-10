// @ts-check
'use strict';

const { parseLine, readLines } = require('./parse.cjs');
const { createAnalyzer, summarize } = require('./analyze.cjs');
const { BOTS, matchBot } = require('./bots.cjs');
const { loadRanges, fetchRanges } = require('./ranges.cjs');

/**
 * Analyze log files and return the report object (the same one --format json prints).
 * @param {string[]} files
 * @param {{ ipFrom?: 'remote' | 'forwarded', top?: number, ranges?: import('./ranges.cjs').RangeData }} [opts]
 */
async function analyzeFiles(files, opts = {}) {
  const an = createAnalyzer(opts.ranges ?? loadRanges(), { ipFrom: opts.ipFrom });
  for (const f of files) for await (const line of readLines(f)) an.add(parseLine(line));
  return summarize(an, { top: opts.top });
}

module.exports = { analyzeFiles, parseLine, matchBot, BOTS, loadRanges, fetchRanges, createAnalyzer, summarize };
