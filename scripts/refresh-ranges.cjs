#!/usr/bin/env node
// @ts-check
'use strict';

// Refresh data/ranges.json from the vendors. Writes the file only when a list
// really changed, so the weekly workflow commits nothing on quiet weeks.
// Exit code: 0 always for fetch failures (the old copy is kept and reported);
// 1 only on an unexpected error.

const fs = require('node:fs');
const { BUNDLED, fetchRanges, loadRanges } = require('../lib/ranges.cjs');

/** @param {import('../lib/ranges.cjs').RangeData['sources']} s */
const essence = (s) => JSON.stringify(Object.entries(s).map(([k, v]) => [k, v.creationTime, v.v4, v.v6]));

(async () => {
  const prev = loadRanges({ file: BUNDLED });
  const { data, failed } = await fetchRanges(prev);
  for (const f of failed) console.log(`::warning::${f.id}: ${f.error} (kept the previous copy)`);
  if (essence(data.sources) === essence(prev.sources)) {
    console.log('No range list changed.');
    return;
  }
  fs.writeFileSync(BUNDLED, JSON.stringify(data, null, 1) + '\n');
  const changed = Object.keys(data.sources).filter((k) => essence({ [k]: data.sources[k] }) !== essence(prev.sources[k] ? { [k]: prev.sources[k] } : {}));
  console.log(`Updated: ${changed.join(', ')}`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
