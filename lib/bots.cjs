// @ts-check
'use strict';

/**
 * AI crawlers and agents, from each operator's own documentation (checked
 * December 2026; links in the README). General search crawlers such as
 * Googlebot, bingbot and Applebot are left out on purpose: they would swamp
 * the report, and their main job is not AI.
 *
 * Robots.txt-only tokens (Google-Extended, Applebot-Extended) never appear in
 * a log, so they are not listed.
 *
 * category:
 *   training  collects pages to train models
 *   search    indexes pages for an AI search or answer engine
 *   user      fetches a page because a person asked an assistant to
 *   other     purpose not stated clearly by the operator
 *
 * sources: ids from ranges.cjs whose IP lists cover this bot. Empty means the
 * operator publishes no machine-readable list this tool reads.
 *
 * @typedef {{ name: string, operator: string, category: 'training' | 'search' | 'user' | 'other', sources: string[] }} Bot
 */

/** @type {Bot[]} */
const BOTS = [
  { name: 'GPTBot', operator: 'OpenAI', category: 'training', sources: ['openai-gptbot'] },
  { name: 'OAI-SearchBot', operator: 'OpenAI', category: 'search', sources: ['openai-searchbot'] },
  { name: 'ChatGPT-User', operator: 'OpenAI', category: 'user', sources: ['openai-chatgpt-user'] },

  // claude.com/crawling/bots.json names no bot; Anthropic says an address on it means the request is Anthropic's.
  { name: 'ClaudeBot', operator: 'Anthropic', category: 'training', sources: ['anthropic'] },
  { name: 'Claude-SearchBot', operator: 'Anthropic', category: 'search', sources: ['anthropic'] },
  { name: 'Claude-User', operator: 'Anthropic', category: 'user', sources: ['anthropic'] },
  { name: 'Claude-Agent', operator: 'Anthropic', category: 'user', sources: [] },

  { name: 'PerplexityBot', operator: 'Perplexity', category: 'search', sources: ['perplexity-bot'] },
  { name: 'Perplexity-User', operator: 'Perplexity', category: 'user', sources: ['perplexity-user'] },

  { name: 'Google-CloudVertexBot', operator: 'Google', category: 'search', sources: ['google-common'] },
  { name: 'Google-Agent', operator: 'Google', category: 'user', sources: ['google-agents'] },
  { name: 'Google-GeminiNotebook', operator: 'Google', category: 'user', sources: ['google-user', 'google-user-google'] },
  { name: 'Google-NotebookLM', operator: 'Google', category: 'user', sources: ['google-user', 'google-user-google'] },

  { name: 'meta-externalagent', operator: 'Meta', category: 'training', sources: [] },
  { name: 'meta-webindexer', operator: 'Meta', category: 'search', sources: [] },
  { name: 'meta-externalfetcher', operator: 'Meta', category: 'user', sources: [] },

  { name: 'Amazonbot', operator: 'Amazon', category: 'training', sources: [] },
  { name: 'Amzn-SearchBot', operator: 'Amazon', category: 'search', sources: [] },
  { name: 'Amzn-User', operator: 'Amazon', category: 'user', sources: [] },

  { name: 'MistralAI-Training', operator: 'Mistral', category: 'training', sources: [] },
  { name: 'MistralAI-Index', operator: 'Mistral', category: 'search', sources: ['mistral-index'] },
  { name: 'MistralAI-User', operator: 'Mistral', category: 'user', sources: ['mistral-user'] },

  { name: 'CCBot', operator: 'Common Crawl', category: 'training', sources: ['commoncrawl'] },
  { name: 'Bytespider', operator: 'ByteDance', category: 'training', sources: [] },
  { name: 'DuckAssistBot', operator: 'DuckDuckGo', category: 'search', sources: ['duckduckgo'] },
  { name: 'YouBot', operator: 'You.com', category: 'search', sources: [] },
  { name: 'Diffbot-User', operator: 'Diffbot', category: 'user', sources: [] },
  { name: 'Diffbot', operator: 'Diffbot', category: 'other', sources: [] },
];

const CATEGORY_LABEL = { training: 'training', search: 'AI search', user: 'user-triggered', other: 'other' };

/** @param {string} s */
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// A token counts only as a whole word: "Diffbot" must not match inside "Diffbot-User",
// nor "ClaudeBot" inside "NotClaudeBot".
const MATCHERS = BOTS.map((bot) => ({ bot, re: new RegExp(`(?:^|[^A-Za-z0-9_-])${esc(bot.name)}(?![A-Za-z0-9_-])`, 'i') }));

/**
 * The AI bot a User-Agent string names, if any.
 * @param {string} ua
 * @returns {Bot | null}
 */
function matchBot(ua) {
  if (!ua || ua === '-') return null;
  for (const m of MATCHERS) if (m.re.test(ua)) return m.bot;
  return null;
}

module.exports = { BOTS, CATEGORY_LABEL, matchBot };
