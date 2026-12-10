// @ts-check
'use strict';

const fs = require('node:fs');
const zlib = require('node:zlib');
const readline = require('node:readline');

/**
 * @typedef {{
 *   ip: string,
 *   time: Date | null,
 *   method: string,
 *   path: string,
 *   status: number,
 *   ua: string,
 *   forwardedFor?: string,
 * }} Hit
 */

// Combined / common log format. Anything after the user agent (response time,
// upstream, X-Forwarded-For) is kept as `rest`.
const COMBINED = /^(\S+) \S+ \S+ \[([^\]]+)\] "((?:[^"\\]|\\.)*)" (\d{3}|-) (\S+)(?: "((?:[^"\\]|\\.)*)" "((?:[^"\\]|\\.)*)")?(.*)$/;

const MONTHS = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };

/**
 * `10/Dec/2026:13:55:36 +0100` -> Date
 * @param {string} s
 */
function parseClfTime(s) {
  const m = /^(\d{2})\/([A-Za-z]{3})\/(\d{4}):(\d{2}):(\d{2}):(\d{2})\s*([+-])(\d{2})(\d{2})$/.exec(s);
  if (!m) return null;
  const mon = /** @type {Record<string, number>} */ (MONTHS)[m[2]];
  if (mon === undefined) return null;
  const utc = Date.UTC(+m[3], mon, +m[1], +m[4], +m[5], +m[6]);
  const off = (m[7] === '-' ? -1 : 1) * (+m[8] * 60 + +m[9]) * 60000;
  return new Date(utc - off);
}

/** @param {string} s */
function unescapeNginx(s) {
  return s.replace(/\\x([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/\\(["\\])/g, '$1');
}

/**
 * `1.2.3.4:5678` -> `1.2.3.4`, `[2001:db8::1]:443` -> `2001:db8::1`. Bare IPv6 is left alone.
 * @param {string} s
 */
function stripPort(s) {
  const v4 = /^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/.exec(s);
  if (v4) return v4[1];
  const v6 = /^\[([^\]]+)\](?::\d+)?$/.exec(s);
  return v6 ? v6[1] : s;
}

/**
 * The LAST address in an X-Forwarded-For value. Proxies append the address they
 * received the request from, so the last entry was added by your own proxy; the
 * entries before it are whatever the client chose to send and prove nothing.
 * @param {string | undefined} v
 */
function lastForwarded(v) {
  if (!v || v === '-') return undefined;
  const parts = v.split(',');
  const last = stripPort(parts[parts.length - 1].trim());
  return last || undefined;
}

/**
 * @param {string} line
 * @returns {Hit | null}
 */
function parseCombined(line) {
  const m = COMBINED.exec(line);
  if (!m) return null;
  const req = unescapeNginx(m[3]);
  const sp = req.split(' ');
  const hit = {
    ip: m[1],
    time: parseClfTime(m[2]),
    method: sp.length >= 2 ? sp[0] : '',
    path: sp.length >= 2 ? sp[1] : req,
    status: m[4] === '-' ? 0 : +m[4],
    ua: m[7] !== undefined ? unescapeNginx(m[7]) : '',
  };
  // A quoted field after the user agent that looks like an address list is usually X-Forwarded-For.
  const rest = m[8] ?? '';
  const quoted = [...rest.matchAll(/"([^"]*)"/g)].map((q) => q[1]);
  const xff = quoted.find((q) => /^[0-9a-fA-F.:]+(?:\s*,\s*[0-9a-fA-F.:]+)*$/.test(q) && /[.:]/.test(q));
  const ff = lastForwarded(xff);
  return ff ? { ...hit, forwardedFor: ff } : hit;
}

/**
 * Read a value at a dotted path, trying several names.
 * @param {any} obj
 * @param {string[]} names
 */
function pick(obj, names) {
  for (const n of names) {
    let v = obj;
    for (const part of n.split('.')) v = v == null ? undefined : v[part];
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return undefined;
}

/**
 * JSON lines from Caddy, Traefik, nginx `escape=json` formats, and similar.
 * @param {string} line
 * @returns {Hit | null}
 */
function parseJson(line) {
  let o;
  try {
    o = JSON.parse(line);
  } catch {
    return null;
  }
  if (!o || typeof o !== 'object') return null;
  // Caddy: { request: { remote_ip, method, uri, headers: { "User-Agent": [..] } }, status, ts }
  const headers = pick(o, ['request.headers']) ?? {};
  let ua = pick(o, ['user_agent', 'userAgent', 'http_user_agent', 'request_User-Agent', 'ClientRequestUserAgent', 'http.user_agent', 'ua']);
  if (ua === undefined) ua = headers['User-Agent'] ?? headers['user-agent'];
  if (Array.isArray(ua)) ua = ua[0];
  const ip = pick(o, ['remote_addr', 'remote_ip', 'request.remote_ip', 'request.client_ip', 'client_ip', 'ClientIP', 'ClientHost', 'ip', 'remoteAddr', 'c-ip']);
  if (ua === undefined || ip === undefined) return null;
  let xff = pick(o, ['http_x_forwarded_for', 'x_forwarded_for', 'xff', 'request_X-Forwarded-For']);
  if (xff === undefined) xff = headers['X-Forwarded-For'] ?? headers['x-forwarded-for'];
  if (Array.isArray(xff)) xff = xff[0];
  const rawTime = pick(o, ['time', 'time_iso8601', 'time_local', 'timestamp', 'ts', 'StartTime', '@timestamp', 'EdgeStartTimestamp']);
  let time = null;
  if (typeof rawTime === 'number') time = new Date(rawTime > 1e12 ? rawTime : rawTime * 1000);
  else if (typeof rawTime === 'string') time = parseClfTime(rawTime) ?? (Number.isNaN(Date.parse(rawTime)) ? null : new Date(rawTime));
  let pathV = pick(o, ['request.uri', 'uri', 'request_uri', 'path', 'RequestPath', 'ClientRequestURI', 'url']);
  let method = pick(o, ['request.method', 'method', 'request_method', 'RequestMethod', 'ClientRequestMethod']);
  const request = pick(o, ['request']);
  if (pathV === undefined && typeof request === 'string') {
    const sp = request.split(' ');
    method = method ?? sp[0];
    pathV = sp[1] ?? request;
  }
  const status = Number(pick(o, ['status', 'DownstreamStatus', 'EdgeResponseStatus', 'response_status', 'sc-status']) ?? 0);
  const hit = {
    ip: stripPort(String(ip)),
    time,
    method: String(method ?? ''),
    path: String(pathV ?? ''),
    status: Number.isFinite(status) ? status : 0,
    ua: String(ua),
  };
  const ff = lastForwarded(typeof xff === 'string' ? xff : undefined);
  return ff ? { ...hit, forwardedFor: ff } : hit;
}

/** @param {string} line */
function parseLine(line) {
  const t = line.trim();
  if (!t) return null;
  return t.startsWith('{') ? parseJson(t) : parseCombined(t);
}

/**
 * Lines of a file (plain or .gz), or of stdin when file is "-".
 * @param {string} file
 */
function readLines(file) {
  /** @type {NodeJS.ReadableStream} */
  let stream = file === '-' ? process.stdin : fs.createReadStream(file);
  if (file.endsWith('.gz')) stream = stream.pipe(zlib.createGunzip());
  return readline.createInterface({ input: stream, crlfDelay: Infinity });
}

module.exports = { parseLine, parseCombined, parseJson, parseClfTime, readLines };
