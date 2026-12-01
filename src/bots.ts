// The crawler list comes from the aicrawlers package (https://github.com/ckgiri/aicrawlers), which
// is checked every week. It is bundled in at build time, so botlens still has no dependencies.
import { aiCrawlers, getAiCrawler, type AiCrawler, type Purpose } from "aicrawlers";

export type { Purpose };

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

/** Explanations used in robots.txt advice. */
const NOTES: Record<string, string> = {
  "OAI-SearchBot": "powers ChatGPT search",
  "Claude-SearchBot": "powers Claude's web search",
  PerplexityBot: "powers Perplexity answers",
  Applebot: "powers Siri and Spotlight",
  Amazonbot: "powers Alexa answers",
  CCBot: "its dataset trains many models",
  "Google-Extended": "opts out of Gemini training without affecting Google Search",
  "Applebot-Extended": "opts out of Apple Intelligence training without affecting Siri and Spotlight",
  "Webzio-Extended": "opts out of Webz.io's AI training datasets without affecting its news search",
};

function toBot(c: Readonly<AiCrawler>): Bot {
  const verify: Verification | undefined =
    c.ipRanges || c.rdns?.length ? { ranges: c.ipRanges ? [c.ipRanges] : undefined, rdns: c.rdns ? [...c.rdns] : undefined } : undefined;
  return { name: c.name, operator: c.operator, purpose: c.purpose, verify, note: NOTES[c.name] };
}

/**
 * AI crawlers and fetchers. Purposes follow each operator's documentation:
 * "training" collects model training data, "search" powers an AI search product,
 * "user" fetches a page because a person asked an assistant about it.
 */
export const BOTS: readonly Bot[] = aiCrawlers.filter((c) => !c.robotsOnly).map(toBot);

/** robots.txt-only tokens: they never appear in logs but control AI training for big search engines. */
export const ROBOTS_ONLY: readonly Bot[] = aiCrawlers.filter((c) => c.robotsOnly).map(toBot);

const BY_NAME = new Map(BOTS.map((b) => [b.name, b]));

/** The AI bot a User-Agent claims to be, if any. */
export function classify(userAgent: string): Bot | undefined {
  const crawler = getAiCrawler(userAgent);
  return crawler ? BY_NAME.get(crawler.name) : undefined;
}

const GENERIC_BOT = /bot|crawl|spider|slurp|fetch|scrap|preview|monitor|http-client|curl|wget|python|go-http|java\/|headless/i;

/** Non-AI automated traffic (search engines, monitors, scripts). */
export function isOtherBot(userAgent: string): boolean {
  return !userAgent || GENERIC_BOT.test(userAgent);
}
