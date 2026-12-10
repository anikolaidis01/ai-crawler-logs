# ai-crawler-logs

[![CI](https://github.com/anikolaidis01/ai-crawler-logs/actions/workflows/ci.yml/badge.svg)](https://github.com/anikolaidis01/ai-crawler-logs/actions/workflows/ci.yml)

See which AI crawlers read your site, straight from your own access logs. It checks each one
against the IP ranges the company publishes, so you can tell the real GPTBot from a scraper
borrowing its name.

```console
$ npx -y github:anikolaidis01/ai-crawler-logs /var/log/nginx/access.log* --top 3
360 AI-bot hit(s) in 360 log line(s)
By purpose: training 329, user-triggered 31

ClaudeBot  (Anthropic, training)  214 hit(s)
  IP check: 214 in ranges, 0 not
  Status:   200×214
  Seen:     2026-12-01 00:10 to 2026-12-09 09:15 UTC
      43  /
      43  /blog/launch
      43  /blog/pricing-guide

GPTBot  (OpenAI, training)  103 hit(s)
  IP check: 96 in ranges, 7 not
  Status:   200×56 403×40  (40 blocked)
  Seen:     2026-12-02 10:00 to 2026-12-08 19:00 UTC
      32  /
      32  /blog/pricing-guide
      32  /docs/api
  Not in ranges (left out above):
       7  /wp-login.php
  ...
```

No account, no tracking script, no data leaves your machine. It runs on Node.js 20 or later.

## Why

AI companies now send three kinds of traffic, and they mean different things for a site:

| Purpose | Example | What it means |
|---|---|---|
| **training** | GPTBot, ClaudeBot, CCBot | Your pages may end up in a model's training data. |
| **AI search** | OAI-SearchBot, PerplexityBot, Claude-SearchBot | Your pages are being indexed, so an AI answer engine can cite them. |
| **user-triggered** | ChatGPT-User, Claude-User, Perplexity-User | Someone asked an assistant a question and it fetched your page to answer it. |

The first kind is something many sites block. The other two are how you show up in AI answers.
Analytics scripts miss nearly all of them, because crawlers and fetchers don't run JavaScript.
Your server log sees every request, and this tool reads it.

It is the other half of [ai-referrals](https://github.com/anikolaidis01/ai-referrals), which counts
the *people* who arrive from AI assistants.

## Usage

```sh
npx -y github:anikolaidis01/ai-crawler-logs access.log                # one file
npx -y github:anikolaidis01/ai-crawler-logs access.log access.log.*.gz  # rotated logs too
zcat access.log.*.gz | npx -y github:anikolaidis01/ai-crawler-logs     # or stdin
```

`npx` from GitHub installs on every cold run, which takes about 15 seconds. If you use it often,
install it once: `npm i -g github:anikolaidis01/ai-crawler-logs`, then run `ai-crawler-logs`.

| Option | |
|---|---|
| `--format` | `text` (default), `json`, `markdown` (paste into an issue or a report) or `csv` (spreadsheets). |
| `--top N` | How many paths to list per bot (default 5). |
| `--ip forwarded` | Use the last `X-Forwarded-For` address instead of the logged client address. See [Behind a CDN or proxy](#behind-a-cdn-or-proxy). |
| `--ranges FILE` | Use your own IP-range file. Bots whose list is not in it are reported as not checked. |
| `update-ranges` | Download the latest IP lists into a local cache. From then on, each list comes from whichever of the cache and the built-in copy is newer. |

Exit codes: `0` report printed, `1` a list failed to download or a file could not be read, `2` usage error.

### Log formats

- **nginx and Apache:** `combined` and `common` formats. Extra fields after the user agent are
  fine. A quoted address list among them is read as `X-Forwarded-For`.
- **JSON lines:**
  - Caddy's default access log;
  - Traefik's JSON access log;
  - nginx `log_format … escape=json`;
  - most formats that use common field names such as `remote_addr`, `http_user_agent`,
    `status` and `time_iso8601`.
- **Compressed logs:** `.gz` files are decompressed on the fly. Files are streamed, so size doesn't matter.

Lines it can't read are counted and reported, never silently dropped.

## The IP check

For each bot with a published IP list, every hit is either **in ranges** or **not in ranges**:

- **In ranges:** the address is on the company's official list, so it really is their crawler.
- **Not in ranges:** the address is not on the list. Usually that is a scraper or vulnerability
  scanner using a famous bot's name. It can also mean the list changed since your copy was made,
  so run `update-ranges` before drawing conclusions. These requests are counted, and their paths
  listed separately, but they are kept out of the bot's status codes, times and top paths: a
  scanner's `/wp-login.php` should not show up as GPTBot's reading list.
- **Not checked by this tool:** the bot's hits are counted but not judged. Some operators publish
  no list (Meta, Diffbot). Others publish one in a form this version doesn't read yet: Amazon's lists
  are HTML pages, Claude-Agent's is TOML, and You.com relies on reverse DNS.

The lists used:

| Source | Bots |
|---|---|
| [openai.com/gptbot.json](https://openai.com/gptbot.json), [searchbot.json](https://openai.com/searchbot.json), [chatgpt-user.json](https://openai.com/chatgpt-user.json) | GPTBot, OAI-SearchBot, ChatGPT-User |
| [claude.com/crawling/bots.json](https://claude.com/crawling/bots.json) | ClaudeBot, Claude-SearchBot, Claude-User[^anthropic] |
| [perplexity.ai/perplexitybot.json](https://www.perplexity.ai/perplexitybot.json), [perplexity-user.json](https://www.perplexity.ai/perplexity-user.json) | PerplexityBot, Perplexity-User |
| [Google crawler IP ranges](https://developers.google.com/search/docs/crawling-indexing/verifying-googlebot) | Google-CloudVertexBot, Google-Agent, Google-GeminiNotebook, Google-NotebookLM |
| [mistral.ai](https://docs.mistral.ai/robots) user and index lists | MistralAI-User, MistralAI-Index |
| [index.commoncrawl.org/ccbot.json](https://index.commoncrawl.org/ccbot.json) | CCBot |
| [duckduckgo.com/duckassistbot.json](https://duckduckgo.com/duckassistbot.json) | DuckAssistBot |

[^anthropic]: Anthropic's file does not name bots. Its help page says an address on the list
    means the request comes from Anthropic, so the tool checks all three Anthropic crawlers
    against it. Claude-Agent, the browser Anthropic hosts, uses a separate list and is not checked yet.

A copy of these lists ships with the tool, and the report prints its date. A
[weekly workflow](.github/workflows/ranges.yml) refreshes the copy in this repository whenever a
company changes its list. `update-ranges` gets the latest for you right away, and a later
upgrade of the tool never falls back to an older copy, because each list is compared by date. It fetches only the
URLs above, gives up after 20 seconds per file, and keeps your previous copy of any list that
fails to download or doesn't look like a range list.

### Behind a CDN or proxy

If your server sits behind Cloudflare, a load balancer or a reverse proxy, the address in the log
may be the proxy's, and then nothing verifies. The tool notices and says so in two cases:
- when most AI-bot hits come from private addresses;
- when almost none match the published ranges.

Two fixes:
- **Log the real client address.** This is the better fix. With nginx, use `real_ip_header` with
  `set_real_ip_from` listing your proxy's addresses, so only your proxy is trusted.
- **Log `X-Forwarded-For` and run with `--ip forwarded`.** The tool then uses the *last* address in the
  header, the one your proxy appended. Earlier entries are whatever the client sent, and a scraper
  can put a real GPTBot address there, so they are never used.

With one proxy in front of the server, the last entry is the real client. With two or more
(for example a CDN in front of a load balancer), the last entry is the first proxy, and nothing
verifies. Use the first fix then.

## Bots it recognises

| Operator | Training | AI search | User-triggered |
|---|---|---|---|
| OpenAI | GPTBot | OAI-SearchBot | ChatGPT-User |
| Anthropic | ClaudeBot | Claude-SearchBot | Claude-User, Claude-Agent |
| Perplexity | | PerplexityBot | Perplexity-User |
| Google | | Google-CloudVertexBot | Google-Agent, Google-GeminiNotebook, Google-NotebookLM |
| Meta | meta-externalagent | meta-webindexer | meta-externalfetcher |
| Amazon | Amazonbot | Amzn-SearchBot | Amzn-User |
| Mistral | MistralAI-Training | MistralAI-Index | MistralAI-User |
| Common Crawl | CCBot | | |
| ByteDance | Bytespider[^bytespider] | | |
| DuckDuckGo | | DuckAssistBot | |
| You.com | | YouBot | |
| Diffbot | Diffbot (purpose not stated) | | Diffbot-User |

Tokens and purposes come from each operator's crawler documentation, checked in December 2026,
with one exception.

[^bytespider]: ByteDance's own Bytespider page could not be reached when this list was checked.
    The token and its training purpose come from widely used third-party crawler lists instead.

**Left out on purpose:**
- **Googlebot, bingbot and Applebot.** They are general search crawlers, and counting them would
  bury the AI traffic. Where a search engine's AI features reuse its ordinary crawler (Google
  has no separate AI crawler for AI Overviews), a log can't tell the two uses apart.
- **Google-Extended and Applebot-Extended.** These are robots.txt switches only; both companies
  say they never appear as a user agent.

## Limits

- **It only sees bots that say who they are.** A crawler with a browser user agent looks like a
  visitor and isn't counted. Some AI agents browse that way.
- **It counts requests, not pages read.** A hit is one line in the log, and a 403 counts as a hit too.
  Blocked requests (401, 403, 429) are shown separately.
- **Privacy:** reports contain bot names, paths that bots requested, status codes and times.
  They never contain IP addresses, and nothing about ordinary visitors.
- **Text from logs is cleaned before printing.** User agents and paths come from the internet, so
  control characters (terminal escapes) are replaced. Markdown and CSV output is escaped, so a
  crafted path can't inject formatting or spreadsheet formulas.

## Library

```js
const { analyzeFiles, matchBot } = require('ai-crawler-logs');

const report = await analyzeFiles(['access.log'], { ipFrom: 'remote', top: 10 });
// same object as --format json
matchBot('Mozilla/5.0 (compatible; GPTBot/1.2)'); // { name: 'GPTBot', operator: 'OpenAI', category: 'training', ... }
```

## Related projects

- [GEOInflow](https://github.com/yaojingang/GEOInflow): a full self-hosted analytics platform
  covering visitors, AI referrals and crawl logs, with a dashboard.
- [StovBuilds/ai-crawler-analytics](https://github.com/StovBuilds/ai-crawler-analytics): the same
  question answered from Cloudflare analytics.
- WordPress plugins such as [an10-ai-crawler-analytics](https://github.com/akootahq/an10-ai-crawler-analytics).

ai-crawler-logs is the small option: one command, any log file, nothing to host.

## Development

```sh
npm ci
npm run typecheck
npm test
```

The tests build their log lines at run time:
- **Verified cases** use addresses taken from the bundled IP lists, so they keep passing when vendors change ranges.
- **Impostor cases** use the documentation ranges `192.0.2.0/24` and `2001:db8::/32`.

CI runs on Linux and Windows with Node 22 and 24, plus a Node 20 smoke test. macOS runs weekly.

## License

MIT
