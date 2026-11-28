import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Bot } from "./bots.js";
import { inRanges, parseCidr, type Cidr } from "./cidr.js";

export type IpStatus = "verified" | "spoofed" | "unverified";

export interface Resolver {
  reverse(ip: string): Promise<string[]>;
  lookup(hostname: string): Promise<string[]>;
}

export interface VerifyOptions {
  fetch?: typeof fetch;
  resolver?: Resolver;
  /** Where downloaded IP ranges are cached for a day. Default: OS temp dir. Null disables caching. */
  cacheDir?: string | null;
  /** Reverse-DNS lookups per bot at most (the busiest IPs first). Default 200. */
  maxDnsLookups?: number;
}

const DAY = 86_400_000;

async function defaultResolver(): Promise<Resolver> {
  const dns = await import("node:dns/promises");
  return {
    reverse: (ip) => dns.reverse(ip),
    lookup: async (host) => (await dns.lookup(host, { all: true })).map((r) => r.address),
  };
}

/** Extract every CIDR string from an operator's JSON file, whatever its exact shape. */
export function cidrsFromJson(data: unknown): Cidr[] {
  const out: Cidr[] = [];
  const walk = (v: unknown) => {
    if (typeof v === "string") {
      if (v.includes("/")) {
        const c = parseCidr(v);
        if (c) out.push(c);
      }
    } else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(data);
  return out;
}

async function loadRanges(url: string, options: VerifyOptions): Promise<Cidr[] | undefined> {
  const cacheDir = options.cacheDir === undefined ? join(tmpdir(), "botlens-cache") : options.cacheDir;
  const cacheFile = cacheDir ? join(cacheDir, `${createHash("sha1").update(url).digest("hex")}.json`) : undefined;
  if (cacheFile) {
    try {
      if (Date.now() - statSync(cacheFile).mtimeMs < DAY) return cidrsFromJson(JSON.parse(readFileSync(cacheFile, "utf8")));
    } catch {
      // no usable cache
    }
  }
  try {
    const res = await (options.fetch ?? fetch)(url, { headers: { "user-agent": "botlens" }, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return undefined;
    const text = await res.text(); // some operators serve these as application/octet-stream
    const ranges = cidrsFromJson(JSON.parse(text));
    if (!ranges.length) return undefined;
    if (cacheFile && cacheDir) {
      try {
        mkdirSync(cacheDir, { recursive: true });
        writeFileSync(cacheFile, text);
      } catch {
        // caching is best effort
      }
    }
    return ranges;
  } catch {
    return undefined;
  }
}

async function verifyDns(ip: string, suffixes: string[], resolver: Resolver): Promise<IpStatus> {
  let hosts: string[];
  try {
    hosts = await resolver.reverse(ip);
  } catch (error) {
    // No PTR record at all means it isn't the operator's crawler; other failures are inconclusive.
    return (error as { code?: string }).code === "ENOTFOUND" ? "spoofed" : "unverified";
  }
  const host = hosts.map((h) => h.toLowerCase().replace(/\.$/, "")).find((h) => suffixes.some((s) => h === s || h.endsWith(`.${s}`)));
  if (!host) return "spoofed";
  try {
    return (await resolver.lookup(host)).includes(ip) ? "verified" : "spoofed";
  } catch {
    return "unverified";
  }
}

/**
 * Check whether requests claiming to be a bot came from its operator.
 * `ips` maps each IP to its request count, so DNS lookups go to the busiest IPs first.
 */
export async function verifyBot(bot: Bot, ips: Map<string, number>, options: VerifyOptions = {}): Promise<Map<string, IpStatus>> {
  const result = new Map<string, IpStatus>();
  const method = bot.verify;
  if (!method) return result;

  if (method.ranges?.length) {
    const lists = await Promise.all(method.ranges.map((url) => loadRanges(url, options)));
    if (lists.every((l) => l === undefined)) return result;
    const ranges = lists.flatMap((l) => l ?? []);
    for (const ip of ips.keys()) result.set(ip, inRanges(ip, ranges) ? "verified" : "spoofed");
    return result;
  }

  if (method.rdns?.length) {
    const resolver = options.resolver ?? (await defaultResolver());
    const busiest = [...ips.entries()].sort((a, b) => b[1] - a[1]).slice(0, options.maxDnsLookups ?? 200).map(([ip]) => ip);
    const queue = [...busiest];
    const workers = Array.from({ length: Math.min(10, queue.length) }, async () => {
      while (queue.length) {
        const ip = queue.shift()!;
        result.set(ip, await verifyDns(ip, method.rdns!, resolver));
      }
    });
    await Promise.all(workers);
  }
  return result;
}
