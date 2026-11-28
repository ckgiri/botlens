/** An AI assistant or answer engine that sends people to websites. */
export interface AiSource {
  product: string;
  /** Matches the operator names in BOTS, so crawling and referrals line up. */
  operator: string;
  /** Referrer hostnames (subdomains included). */
  hosts: string[];
  /** utm_source values some products add to outbound links. */
  utm?: string[];
}

export const AI_SOURCES: readonly AiSource[] = [
  { product: "ChatGPT", operator: "OpenAI", hosts: ["chatgpt.com", "chat.openai.com"], utm: ["chatgpt.com", "chatgpt"] },
  { product: "Perplexity", operator: "Perplexity", hosts: ["perplexity.ai"], utm: ["perplexity", "perplexity.ai"] },
  { product: "Claude", operator: "Anthropic", hosts: ["claude.ai"], utm: ["claude.ai", "claude"] },
  { product: "Gemini", operator: "Google", hosts: ["gemini.google.com", "bard.google.com"], utm: ["gemini"] },
  { product: "Copilot", operator: "Microsoft", hosts: ["copilot.microsoft.com", "copilot.com"], utm: ["copilot.com", "copilot"] },
  { product: "Meta AI", operator: "Meta", hosts: ["meta.ai"] },
  { product: "Le Chat", operator: "Mistral", hosts: ["chat.mistral.ai"] },
  { product: "DeepSeek", operator: "DeepSeek", hosts: ["chat.deepseek.com"] },
  { product: "Grok", operator: "xAI", hosts: ["grok.com"] },
  { product: "You.com", operator: "You.com", hosts: ["you.com"] },
];

function hostOf(referrer: string): string | undefined {
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(referrer) ? referrer : `https://${referrer}`).hostname.toLowerCase();
  } catch {
    return undefined;
  }
}

function utmSource(path: string): string | undefined {
  const q = path.indexOf("?");
  if (q === -1) return undefined;
  return new URLSearchParams(path.slice(q + 1).split("#")[0]).get("utm_source")?.toLowerCase() ?? undefined;
}

/** The AI product a visit came from, by referrer host or utm_source tag. */
export function aiSource(referrer: string | undefined, path: string): AiSource | undefined {
  const host = referrer ? hostOf(referrer) : undefined;
  if (host) {
    const byHost = AI_SOURCES.find((s) => s.hosts.some((h) => host === h || host.endsWith(`.${h}`)));
    if (byHost) return byHost;
  }
  const utm = utmSource(path);
  return utm ? AI_SOURCES.find((s) => s.utm?.includes(utm)) : undefined;
}
