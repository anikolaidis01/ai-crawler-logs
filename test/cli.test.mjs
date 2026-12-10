import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'bin', 'ai-crawler-logs.cjs');
const ranges = JSON.parse(fs.readFileSync(path.join(root, 'data', 'ranges.json'), 'utf8'));

/** First address of a source in the bundled snapshot: verified by construction, even after ranges change. */
const inside = (id) => ranges.sources[id].v4[0].split('/')[0];
const IP = { claude: inside('anthropic'), gpt: inside('openai-gptbot'), fake: '192.0.2.66', visitor: '198.51.100.23', proxy: '10.0.0.5' };
const UA = {
  claude: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)',
  gpt: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; GPTBot/1.2; +https://openai.com/gptbot',
  perplexityUser: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Perplexity-User/1.0; +https://perplexity.ai/perplexity-user)',
  meta: 'meta-externalagent/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)',
  browser: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36',
};

/** @param {string} ip @param {string} when @param {string} req @param {number} status @param {string} ua @param {string} [extra] */
const line = (ip, when, req, status, ua, extra = '') => `${ip} - - [${when} +0000] "${req}" ${status} 100 "-" "${ua}"${extra}`;

function sample() {
  return [
    line(IP.claude, '10/Dec/2026:08:00:00', 'GET /pricing HTTP/1.1', 200, UA.claude),
    line(IP.claude, '10/Dec/2026:09:30:00', 'GET /pricing?ref=x HTTP/1.1', 200, UA.claude),
    line(IP.claude, '09/Dec/2026:23:59:59', 'GET /docs HTTP/1.1', 200, UA.claude),
    line(IP.gpt, '10/Dec/2026:08:00:00', 'GET /blog HTTP/1.1', 200, UA.gpt),
    line(IP.fake, '10/Dec/2026:08:01:00', 'GET /wp-login.php HTTP/1.1', 403, UA.gpt),
    line('203.0.113.4', '10/Dec/2026:08:02:00', 'GET /a HTTP/1.1', 200, UA.perplexityUser),
    line('203.0.113.5', '10/Dec/2026:08:03:00', 'GET /b HTTP/1.1', 429, UA.meta),
    line(IP.visitor, '10/Dec/2026:08:04:00', 'GET /secret-visitor-page HTTP/1.1', 200, UA.browser),
    'this is not a log line',
  ].join('\n') + '\n';
}

/** @param {string[]} args @param {{ input?: string, cwd?: string }} [opts] */
function run(args, opts = {}) {
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'acl-cache-'));
  const env = { ...process.env, XDG_CACHE_HOME: cache, LOCALAPPDATA: cache };
  const r = spawnSync(process.execPath, [cli, ...args], { input: opts.input ?? '', cwd: opts.cwd, env, encoding: 'utf8' });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, out: r.stdout + r.stderr };
}

/** @param {string} name @param {string | Buffer} content */
function tmpFile(name, content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acl-'));
  const f = path.join(dir, name);
  fs.writeFileSync(f, content);
  return f;
}

test('text report: per-bot hits, IP check, blocks, paths, UTC times', () => {
  const r = run([tmpFile('access.log', sample())]);
  assert.equal(r.code, 0, r.out);
  assert.match(r.stdout, /^7 AI-bot hit\(s\) in 8 log line\(s\) \(1 line\(s\) not understood\)$/m);
  assert.match(r.stdout, /By purpose: training 6, user-triggered 1/);
  assert.match(r.stdout, /ClaudeBot {2}\(Anthropic, training\) {2}3 hit\(s\)\n {2}IP check: 3 in ranges, 0 not/);
  assert.match(r.stdout, /Seen: {5}2026-12-09 23:59 to 2026-12-10 09:30 UTC/);
  assert.match(r.stdout, / {5}2 {2}\/pricing\n/, 'query strings are folded into the path');
  // The impostor's 403 on /wp-login.php is not reported as GPTBot's behaviour, only listed apart.
  assert.match(r.stdout, /GPTBot {2}\(OpenAI, training\) {2}2 hit\(s\)\n {2}IP check: 1 in ranges, 1 not\n {2}Status: {3}200×1\n {2}Seen: [^\n]+\n {7}1 {2}\/blog\n {2}Not in ranges \(left out above\):\n {7}1 {2}\/wp-login\.php\n/);
  assert.match(r.stdout, /meta-externalagent .*\n {2}IP check: not checked by this tool\n {2}Status: {3}429×1 {2}\(1 blocked\)/);
  assert.match(r.stdout, /impostor using the bot's name, or a list that is out of date/);
  assert.match(r.stdout, /IP ranges: built-in copy from \d{4}-\d{2}-\d{2}\./);
});

test('ordinary visitors never appear in any output', () => {
  const f = tmpFile('access.log', sample());
  for (const fmt of ['text', 'json', 'markdown', 'csv']) {
    const r = run([f, '--format', fmt]);
    assert.ok(!r.out.includes(IP.visitor) && !r.out.includes('secret-visitor-page'), fmt);
    assert.ok(!r.out.includes(IP.fake) && !r.out.includes(IP.claude), `${fmt}: no IP addresses at all`);
  }
});

test('json, markdown and csv formats', () => {
  const f = tmpFile('access.log', sample());
  const j = JSON.parse(run([f, '--format=json']).stdout);
  assert.equal(j.totals.botHits, 7);
  assert.equal(j.totals.unparsed, 1);
  assert.deepEqual(j.bots.map((b) => b.bot), ['ClaudeBot', 'GPTBot', 'meta-externalagent', 'Perplexity-User'], 'by hits, then name');
  assert.deepEqual(j.bots[1].verification, { inRanges: 1, notInRanges: 1, notInRangesTopPaths: [{ path: '/wp-login.php', hits: 1 }] });
  assert.equal(j.bots[1].blocked, 0);
  assert.deepEqual(j.bots[1].status, { 200: 1 });
  assert.equal(j.bots[2].verification, null);
  assert.equal(j.bots[0].first, '2026-12-09T23:59:59.000Z');
  assert.equal(j.ranges.from, 'built-in');

  const m = run([f, '--format', 'markdown']).stdout;
  assert.match(m, /^# AI crawler report/);
  assert.match(m, /\| ClaudeBot \| Anthropic \| training \| 3 \| 3 in ranges, 0 not \| 0 \| 2026-12-10 09:30 \|/);
  assert.match(m, /\| meta\\-externalagent \|/);

  const c = run([f, '--format', 'csv']).stdout.trim().split('\n');
  assert.equal(c[0], 'bot,operator,category,hits,in_ranges,not_in_ranges,blocked,first,last');
  assert.equal(c[1], 'ClaudeBot,Anthropic,training,3,3,0,0,2026-12-09T23:59:59.000Z,2026-12-10T09:30:00.000Z');
});

test('stdin, several files and .gz', () => {
  const r1 = run([], { input: sample() });
  assert.match(r1.stdout, /^7 AI-bot hit/);
  const gz = tmpFile('access.log.1.gz', zlib.gzipSync(sample()));
  const plain = tmpFile('access.log', sample());
  const r2 = run([plain, gz, '--format', 'json']);
  assert.equal(JSON.parse(r2.stdout).totals.botHits, 14);
});

test('--top limits paths', () => {
  const j = JSON.parse(run([tmpFile('a.log', sample()), '--format', 'json', '--top', '1']).stdout);
  assert.deepEqual(j.bots[0].topPaths, [{ path: '/pricing', hits: 2 }]);
});

test('behind a proxy: a warning, and --ip forwarded uses X-Forwarded-For', () => {
  const lines = [];
  // The client sent a junk X-Forwarded-For; our proxy appended the real address.
  for (let i = 0; i < 12; i++) lines.push(line(IP.proxy, '10/Dec/2026:08:00:00', 'GET / HTTP/1.1', 200, UA.claude, ` "203.0.113.99, ${IP.claude}"`));
  const f = tmpFile('a.log', lines.join('\n'));
  const r = run([f]);
  assert.match(r.stdout, /IP check: 0 in ranges, 12 not/);
  assert.match(r.stdout, /private addresses: the log probably records a proxy/);
  const r2 = run([f, '--ip', 'forwarded']);
  assert.match(r2.stdout, /IP check: 12 in ranges, 0 not/);
  assert.doesNotMatch(r2.stdout, /Note:/);
});

test('--ip forwarded: a real crawler address sent by the client is not trusted', () => {
  // A scraper puts a genuine GPTBot address in X-Forwarded-For; the proxy appends the scraper's own.
  const l = line(IP.proxy, '10/Dec/2026:08:00:00', 'GET / HTTP/1.1', 200, UA.gpt, ` "${IP.gpt}, ${IP.fake}"`);
  const r = run([tmpFile('a.log', l + '\n'), '--ip', 'forwarded']);
  assert.match(r.stdout, /GPTBot .*\n {2}IP check: 0 in ranges, 1 not/);
});

test('a CDN with public addresses gets the "almost no hits match" warning', () => {
  const lines = Array.from({ length: 12 }, () => line('203.0.113.200', '10/Dec/2026:08:00:00', 'GET / HTTP/1.1', 200, UA.gpt));
  assert.match(run([tmpFile('a.log', lines.join('\n'))]).stdout, /Almost no hits match the published ranges/);
});

test('terminal escapes and markdown in log content are neutralised', () => {
  const evil = 'GPTBot/1.0 \u001b[2J\u001b]0;pwned\u0007 | **bold**';
  const f = tmpFile('a.log', line(IP.gpt, '10/Dec/2026:08:00:00', 'GET /x\u001b[31mred|`tick` HTTP/1.1', 200, evil) + '\n');
  for (const fmt of ['text', 'markdown', 'csv']) {
    const r = run([f, '--format', fmt]);
    assert.ok(!/[\u0000-\u0008\u000b-\u001f\u007f]/.test(r.out), `${fmt} printed a control character`);
  }
  const m = run([f, '--format', 'markdown']).stdout;
  assert.ok(!m.includes('`tick`'), 'backticks in paths cannot break out of code spans');
});

test('csv cells cannot start a formula', () => {
  const f = tmpFile('a.log', line(IP.gpt, '10/Dec/2026:08:00:00', 'GET / HTTP/1.1', 200, UA.gpt) + '\n');
  const out = run([f, '--format', 'csv']).stdout;
  assert.ok(!/(^|,)[=+@]/m.test(out));
});

test('an empty or bot-free log', () => {
  const r = run([tmpFile('a.log', line(IP.visitor, '10/Dec/2026:08:00:00', 'GET / HTTP/1.1', 200, UA.browser) + '\n')]);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /^0 AI-bot hit\(s\) in 1 log line\(s\)$/m);
  assert.doesNotMatch(r.stdout, /By purpose/);
});

test('--ranges with a custom file', () => {
  const custom = tmpFile('r.json', JSON.stringify({ generated: '2020-01-01T00:00:00Z', sources: { 'openai-gptbot': { url: '', creationTime: null, fetched: '', v4: ['192.0.2.0/24'], v6: [] } } }));
  const r = run([tmpFile('a.log', sample()), '--ranges', custom]);
  assert.match(r.stdout, /GPTBot .*\n {2}IP check: 1 in ranges, 1 not/);
  assert.match(r.stdout, /ClaudeBot .*\n {2}IP check: not checked by this tool/, 'a list missing from the file means not checked, not failed');
  assert.match(r.stdout, /from 2020-01-01/);
});

test('usage errors exit 2', () => {
  const f = tmpFile('a.log', sample());
  for (const args of [['--nope', f], [f, '--format', 'xml'], [f, '--ip', 'x'], [f, '--top', '-1'], ['missing.log'], ['update-ranges', 'x'], [f, '--ranges', path.join(os.tmpdir(), 'nope.json')]]) {
    assert.equal(run(args).code, 2, args.join(' '));
  }
  const h = run(['--help']);
  assert.equal(h.code, 0);
  assert.match(h.stdout, /Usage:/);
});
