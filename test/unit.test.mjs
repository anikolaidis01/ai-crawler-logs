import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { parseLine, parseClfTime } = require('../lib/parse.cjs');
const { matchBot, BOTS } = require('../lib/bots.cjs');
const { parseRangeFile, buildMatchers, inRanges, isPrivate, fetchRanges, loadRanges, SOURCES } = require('../lib/ranges.cjs');

const UA = {
  claude: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)',
  gpt: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; GPTBot/1.2; +https://openai.com/gptbot',
  chatgptUser: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot',
};

test('combined log format, with extra trailing fields', () => {
  const h = parseLine(`203.0.113.5 - - [10/Dec/2026:13:55:36 +0100] "GET /a?b=1 HTTP/1.1" 200 2326 "-" "${UA.gpt}" 0.004 "198.51.100.1, 10.0.0.1"`);
  assert.equal(h.ip, '203.0.113.5');
  assert.equal(h.time.toISOString(), '2026-12-10T12:55:36.000Z');
  assert.equal(h.method, 'GET');
  assert.equal(h.path, '/a?b=1');
  assert.equal(h.status, 200);
  assert.equal(h.ua, UA.gpt);
  assert.equal(h.forwardedFor, '10.0.0.1', 'the last entry: the one the nearest proxy added');
});

test('common log format (no user agent) and malformed requests', () => {
  const h = parseLine('192.0.2.1 - - [10/Dec/2026:00:00:00 +0000] "GET / HTTP/1.0" 304 -');
  assert.equal(h.ua, '');
  assert.equal(h.status, 304);
  const bad = parseLine('192.0.2.1 - - [10/Dec/2026:00:00:00 +0000] "\\x16\\x03\\x01" 400 157 "-" "-"');
  assert.equal(bad.status, 400);
  assert.equal(parseLine('not a log line'), null);
  assert.equal(parseLine(''), null);
});

test('IPv6 client and escaped quotes in the user agent', () => {
  const h = parseLine('2001:db8::7 - - [01/Jan/2026:00:00:00 -0500] "GET /x HTTP/2.0" 200 1 "-" "say \\"hi\\" ClaudeBot/1.0"');
  assert.equal(h.ip, '2001:db8::7');
  assert.equal(h.ua, 'say "hi" ClaudeBot/1.0');
  assert.equal(h.time.toISOString(), '2026-01-01T05:00:00.000Z');
});

test('JSON lines: Caddy, nginx escape=json, Traefik', () => {
  const caddy = parseLine(JSON.stringify({ ts: 1765371336.5, request: { remote_ip: '192.0.2.9', method: 'GET', uri: '/c', headers: { 'User-Agent': [UA.claude], 'X-Forwarded-For': ['198.51.100.2'] } }, status: 404 }));
  assert.deepEqual({ ip: caddy.ip, path: caddy.path, status: caddy.status, ff: caddy.forwardedFor }, { ip: '192.0.2.9', path: '/c', status: 404, ff: '198.51.100.2' });
  assert.equal(caddy.time.toISOString(), new Date(1765371336500).toISOString());
  const nginx = parseLine(JSON.stringify({ remote_addr: '192.0.2.10', time_iso8601: '2026-12-10T10:00:00+02:00', request: 'POST /api HTTP/1.1', status: '201', http_user_agent: UA.gpt, http_x_forwarded_for: '-' }));
  assert.deepEqual({ ip: nginx.ip, m: nginx.method, path: nginx.path, status: nginx.status, ff: nginx.forwardedFor }, { ip: '192.0.2.10', m: 'POST', path: '/api', status: 201, ff: undefined });
  assert.equal(nginx.time.toISOString(), '2026-12-10T08:00:00.000Z');
  const traefik = parseLine(JSON.stringify({ ClientHost: '[2001:db8::2]:5555', RequestMethod: 'GET', RequestPath: '/t', DownstreamStatus: 200, 'request_User-Agent': UA.chatgptUser, StartTime: '2026-12-10T00:00:00Z' }));
  assert.equal(traefik.ip, '2001:db8::2');
  assert.equal(traefik.ua, UA.chatgptUser);
  assert.equal(parseLine('{"no":"fields"}'), null);
  assert.equal(parseLine('{broken'), null);
});

test('time parsing rejects nonsense', () => {
  assert.equal(parseClfTime('99/Foo/2026:00:00:00 +0000'), null);
  assert.equal(parseClfTime('yesterday'), null);
});

test('bot matching: whole tokens, specific before general, case-insensitive', () => {
  assert.equal(matchBot(UA.claude).name, 'ClaudeBot');
  assert.equal(matchBot(UA.chatgptUser).name, 'ChatGPT-User');
  assert.equal(matchBot('Mozilla/5.0 (compatible; Diffbot-User/1.0)').name, 'Diffbot-User');
  assert.equal(matchBot('Mozilla/5.0 (compatible; Diffbot/0.1)').name, 'Diffbot');
  assert.equal(matchBot('Claude-User/1.0').name, 'Claude-User');
  assert.equal(matchBot('mozilla/5.0 (compatible; gptbot/1.0)').name, 'GPTBot');
  assert.equal(matchBot('NotClaudeBot/1.0'), null);
  assert.equal(matchBot('ClaudeBotX'), null);
  assert.equal(matchBot('Mozilla/5.0 (compatible; Googlebot/2.1)'), null, 'general search crawlers are left out');
  assert.equal(matchBot('-'), null);
  assert.equal(matchBot(''), null);
});

test('every bot points only at range sources that exist', () => {
  for (const b of BOTS) for (const s of b.sources) assert.ok(s in SOURCES, `${b.name}: ${s}`);
  assert.equal(new Set(BOTS.map((b) => b.name.toLowerCase())).size, BOTS.length);
});

test('range files: shape checks', () => {
  assert.deepEqual(parseRangeFile({ creationTime: 'x', prefixes: [{ ipv4Prefix: '192.0.2.0/24' }, { ipv6Prefix: '2001:db8::/32' }] }), { v4: ['192.0.2.0/24'], v6: ['2001:db8::/32'], creationTime: 'x' });
  assert.throws(() => parseRangeFile({}), /prefixes/);
  assert.throws(() => parseRangeFile({ prefixes: [] }), /prefixes/);
  assert.throws(() => parseRangeFile({ prefixes: [{ ipv4Prefix: '192.0.2.0/33' }] }), /invalid/);
  assert.throws(() => parseRangeFile({ prefixes: [{ ipv4Prefix: 'evil' }] }), /invalid/);
  assert.throws(() => parseRangeFile({ prefixes: [{ foo: 1 }] }), /prefix/);
});

test('range checks: IPv4, IPv6 and IPv4-mapped IPv6', () => {
  const m = buildMatchers({ generated: '', sources: { a: { url: '', creationTime: null, fetched: '', v4: ['192.0.2.0/25'], v6: ['2001:db8:1::/48'] } } });
  assert.equal(inRanges(m, ['a'], '192.0.2.100'), true);
  assert.equal(inRanges(m, ['a'], '192.0.2.200'), false);
  assert.equal(inRanges(m, ['a'], '::ffff:192.0.2.5'), true);
  assert.equal(inRanges(m, ['a'], '2001:db8:1:ff::9'), true);
  assert.equal(inRanges(m, ['a'], '2001:db8:2::9'), false);
  assert.equal(inRanges(m, ['a'], 'not-an-ip'), false);
  assert.equal(inRanges(m, ['missing'], '192.0.2.1'), false);
});

test('private addresses', () => {
  for (const ip of ['10.1.2.3', '172.16.0.1', '172.31.255.1', '192.168.1.1', '127.0.0.1', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1']) assert.equal(isPrivate(ip), true, ip);
  for (const ip of ['172.32.0.1', '8.8.8.8', '2001:db8::1', '192.0.2.1']) assert.equal(isPrivate(ip), false, ip);
});

test('the bundled snapshot covers every source and verifies a real address', () => {
  const data = loadRanges({ file: require.resolve('../data/ranges.json') });
  assert.deepEqual(Object.keys(data.sources).sort(), Object.keys(SOURCES).sort());
  const m = buildMatchers(data);
  for (const [id, s] of Object.entries(data.sources)) {
    const first = (s.v4[0] ?? s.v6[0]).split('/')[0];
    assert.equal(inRanges(m, [id], first), true, id);
  }
  assert.equal(inRanges(m, Object.keys(SOURCES), '192.0.2.1'), false, 'documentation range is in nobody\'s list');
});

test('cache and built-in copy merge per list, newer wins', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acl-merge-'));
  const src = (fetched, cidr) => ({ url: '', creationTime: null, fetched, v4: [cidr], v6: [] });
  const bundled = path.join(dir, 'b.json');
  const cache = path.join(dir, 'c.json');
  fs.writeFileSync(bundled, JSON.stringify({ generated: '2026-12-10', sources: { anthropic: src('2026-12-10', '192.0.2.0/24'), 'openai-gptbot': src('2026-12-10', '198.51.100.0/24') } }));
  fs.writeFileSync(cache, JSON.stringify({ generated: '2026-11-01', sources: { anthropic: src('2026-11-01', '203.0.113.0/24'), 'openai-gptbot': src('2026-12-20', '203.0.113.0/24'), bogus: src('2030', '0.0.0.0/0') } }));
  const r = loadRanges({ bundled, cache });
  assert.deepEqual(r.sources.anthropic.v4, ['192.0.2.0/24'], 'an older cache never hides newer built-in data');
  assert.deepEqual(r.sources['openai-gptbot'].v4, ['203.0.113.0/24'], 'a newer cache wins');
  assert.equal(r.sources.bogus, undefined, 'unknown ids in the cache are ignored');
  assert.equal(r.from, 'built-in+cache');
  assert.equal(loadRanges({ bundled, cache: path.join(dir, 'none.json') }).from, 'built-in');
});

test('update keeps the previous copy of a source that fails', async () => {
  const prev = { generated: 'old', sources: { anthropic: { url: 'u', creationTime: 'old', fetched: 'old', v4: ['192.0.2.0/24'], v6: [] } } };
  /** @param {string} url */
  const fake = async (url) => {
    if (url.includes('claude.com')) return new Response('<html>oops</html>', { status: 200 });
    if (url.includes('openai.com/gptbot')) return new Response(JSON.stringify({ prefixes: [{ ipv4Prefix: '198.51.100.0/24' }] }));
    if (url.includes('perplexity')) return new Response('x'.repeat(500), { status: 200 });
    return new Response('nope', { status: 503 });
  };
  const { data, failed } = await fetchRanges(prev, { fetch: /** @type {any} */ (fake), maxBytes: 200 });
  assert.deepEqual(data.sources.anthropic.v4, ['192.0.2.0/24'], 'bad JSON keeps the old data');
  assert.deepEqual(data.sources['openai-gptbot'].v4, ['198.51.100.0/24']);
  assert.equal(failed.length, Object.keys(SOURCES).length - 1);
  assert.ok(failed.find((f) => f.id === 'perplexity-bot').error.includes('too large'));
  assert.ok(failed.find((f) => f.id === 'duckduckgo').error.includes('503'));
});
