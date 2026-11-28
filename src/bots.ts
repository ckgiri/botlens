export type Purpose = "training" | "search" | "user" | "other";

export const PURPOSE_LABEL: Record<Purpose, string> = {
  training: "training",
  search: "AI search",
  user: "user fetch",
  other: "other AI",
};

export interface Verification {
  /** Official JSON list of IP prefixes ({ prefixes: [{ ipv4Prefix | ipv6Prefix }] }). */
  ranges?: string[];
  /** Reverse-DNS hostname suffixes, confirmed with a forward lookup. */
  rdns?: string[];
}

export interface Bot {
  /** Product token used in the User-Agent and in robots.txt. */
  name: string;
  operator: string;
  purpose: Purpose;
  /** Lowercase strings matched against the User-Agent. Defaults to the lowercased name. */
  match?: string[];
  verify?: Verification;
  /** Why it matters, shown in robots.txt advice. */
  note?: string;
}

const GOOGLE_RDNS = ["googlebot.com", "google.com", "googleusercontent.com"];

/**
 * AI crawlers and fetchers. Purposes follow each operator's documentation:
 * "training" collects model training data, "search" powers an AI search product,
 * "user" fetches a page because a person asked an assistant about it.
 */
export const BOTS: readonly Bot[] = [
  { name: "GPTBot", operator: "OpenAI", purpose: "training", verify: { ranges: ["https://openai.com/gptbot.json"] } },
  { name: "OAI-SearchBot", operator: "OpenAI", purpose: "search", verify: { ranges: ["https://openai.com/searchbot.json"] }, note: "powers ChatGPT search" },
  { name: "ChatGPT-User", operator: "OpenAI", purpose: "user", verify: { ranges: ["https://openai.com/chatgpt-user.json"] } },
  { name: "ClaudeBot", operator: "Anthropic", purpose: "training" },
  { name: "Claude-SearchBot", operator: "Anthropic", purpose: "search", note: "powers Claude's web search" },
  { name: "Claude-User", operator: "Anthropic", purpose: "user" },
  { name: "anthropic-ai", operator: "Anthropic", purpose: "training" },
  { name: "PerplexityBot", operator: "Perplexity", purpose: "search", verify: { ranges: ["https://www.perplexity.com/perplexitybot.json"] }, note: "powers Perplexity answers" },
  { name: "Perplexity-User", operator: "Perplexity", purpose: "user", verify: { ranges: ["https://www.perplexity.com/perplexity-user.json"] } },
  { name: "Google-CloudVertexBot", operator: "Google", purpose: "other", verify: { rdns: GOOGLE_RDNS } },
  { name: "GoogleOther", operator: "Google", purpose: "other", verify: { rdns: GOOGLE_RDNS } },
  { name: "Applebot", operator: "Apple", purpose: "search", verify: { rdns: ["applebot.apple.com"] }, note: "powers Siri and Spotlight" },
  { name: "Amazonbot", operator: "Amazon", purpose: "search", note: "powers Alexa answers" },
  { name: "Bytespider", operator: "ByteDance", purpose: "training" },
  { name: "CCBot", operator: "Common Crawl", purpose: "training", note: "its dataset trains many models" },
  { name: "Meta-ExternalAgent", operator: "Meta", purpose: "training" },
  { name: "Meta-ExternalFetcher", operator: "Meta", purpose: "user" },
  { name: "FacebookBot", operator: "Meta", purpose: "training" },
  { name: "DuckAssistBot", operator: "DuckDuckGo", purpose: "search" },
  { name: "MistralAI-User", operator: "Mistral", purpose: "user" },
  { name: "cohere-training-data-crawler", operator: "Cohere", purpose: "training" },
  { name: "cohere-ai", operator: "Cohere", purpose: "other" },
  { name: "AI2Bot", operator: "Allen Institute", purpose: "training" },
  { name: "Diffbot", operator: "Diffbot", purpose: "training" },
  { name: "YouBot", operator: "You.com", purpose: "search" },
  { name: "Timpibot", operator: "Timpi", purpose: "training" },
  { name: "ImagesiftBot", operator: "Hive", purpose: "training" },
  { name: "omgili", operator: "Webz.io", purpose: "training", match: ["omgili", "webzio-extended"] },
];

/** robots.txt-only tokens: they never appear in logs but control AI training for big search engines. */
export const ROBOTS_ONLY: readonly Bot[] = [
  { name: "Google-Extended", operator: "Google", purpose: "training", note: "opts out of Gemini training without affecting Google Search" },
  { name: "Applebot-Extended", operator: "Apple", purpose: "training", note: "opts out of Apple Intelligence training without affecting Siri and Spotlight" },
];

// Longer tokens first so "claude-searchbot" is not swallowed by a shorter match.
const MATCHERS = BOTS.flatMap((bot) => (bot.match ?? [bot.name.toLowerCase()]).map((m) => ({ m, bot }))).sort((a, b) => b.m.length - a.m.length);

/** The AI bot a User-Agent claims to be, if any. */
export function classify(userAgent: string): Bot | undefined {
  const ua = userAgent.toLowerCase();
  return MATCHERS.find(({ m }) => ua.includes(m))?.bot;
}

const GENERIC_BOT = /bot|crawl|spider|slurp|fetch|scrap|preview|monitor|http-client|curl|wget|python|go-http|java\/|headless/i;

/** Non-AI automated traffic (search engines, monitors, scripts). */
export function isOtherBot(userAgent: string): boolean {
  return !userAgent || GENERIC_BOT.test(userAgent);
}
