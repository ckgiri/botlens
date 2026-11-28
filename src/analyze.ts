import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { createGunzip } from "node:zlib";
import { BOTS, classify, isOtherBot, PURPOSE_LABEL, type Bot, type Purpose } from "./bots.js";
import { parseLine } from "./parse.js";
import { aiSource, type AiSource } from "./referrals.js";
import { checkRobots, isAllowed, parseRobots, policyFor, type Finding, type Policy, type RobotsGroup } from "./robots.js";
import { verifyBot, type IpStatus, type VerifyOptions } from "./verify.js";

export interface BotStats {
  name: string;
  operator: string;
  purpose: Purpose;
  requests: number;
  bytes: number;
  clientErrors: number;
  serverErrors: number;
  uniquePaths: number;
  uniqueIps: number;
  topPaths: Array<{ path: string; requests: number }>;
  first?: number;
  last?: number;
  /** Requests by verification result. "unchecked" when --verify wasn't used or the bot has no official way to verify. */
  verification: Record<IpStatus | "unchecked", number>;
  /** robots.txt policy for this bot, when a robots.txt was given. */
  policy?: Policy;
  /** Requests to paths robots.txt disallows for this bot (excluding spoofed traffic). */
  disallowedRequests?: number;
}

export interface Report {
  files: string[];
  lines: number;
  unparsed: number;
  requests: number;
  bytes: number;
  from?: number;
  to?: number;
  ai: { requests: number; bytes: number };
  otherBots: { requests: number; bytes: number };
  bots: BotStats[];
  /** Top-level sections (first path segment) by AI crawler bandwidth. */
  sections: Array<{ section: string; requests: number; bytes: number; share: number }>;
  verified: boolean;
  robots?: { source: string; found: boolean; policies: Array<{ name: string; purpose: Purpose; policy: Policy }> };
  /** Human visits that arrived from AI products (by referrer or utm_source). */
  referrals: Array<{ product: string; operator: string; visits: number; topPages: Array<{ path: string; visits: number }> }>;
  /** Per company: requests its crawlers made (fake bots excluded) vs visitors its AI products sent. */
  operators: Array<{ operator: string; crawled: number; visits: number; crawlsPerVisit: number | null; products: string[] }>;
  /** False when the logs have no referrer field, so AI visits can only be found through utm_source tags. */
  hasReferrers: boolean;
  /** Present with --compare: the latest N days vs the N days before. */
  compare?: {
    days: number;
    current: { from: number; to: number };
    previous: { from: number; to: number };
    bots: Array<{ name: string; current: number; previous: number; change: number | null }>;
    referrals: Array<{ product: string; current: number; previous: number; change: number | null }>;
  };
  findings: Finding[];
}

export interface AnalyzeOptions extends VerifyOptions {
  /** Log files; "-" reads standard input. .gz files are decompressed. */
  files: string[];
  /** robots.txt path or URL. */
  robots?: string;
  /** Check claimed bots against official IP ranges and reverse DNS. Needs network access. */
  verify?: boolean;
  /** Only count requests at or after this time (epoch ms). */
  since?: number;
  /** Paths listed per bot. Default 5. */
  top?: number;
  /** Compare the latest N days with the N days before (anchored at the newest log line). */
  compareDays?: number;
  stdin?: NodeJS.ReadableStream;
}

const DAY = 86_400_000;

const MAX_TRACKED = 50_000;

interface Acc {
  bot: Bot;
  requests: number;
  bytes: number;
  clientErrors: number;
  serverErrors: number;
  paths: Map<string, number>;
  ips: Map<string, number>;
  first?: number;
  last?: number;
  /** path → requests, kept for robots.txt compliance (bounded). */
  disallowCandidates: Map<string, Map<string, number>>;
  /** day index → requests, for --compare. */
  daily: Map<number, number>;
}

interface ReferralAcc {
  source: AiSource;
  visits: number;
  pages: Map<string, number>;
  daily: Map<number, number>;
}

/** Percentage change, or null when there's no previous value to compare with. */
const change = (current: number, previous: number) => (previous > 0 ? (current - previous) / previous : null);

function windowSum(daily: Map<number, number>, fromDay: number, toDay: number): number {
  let sum = 0;
  for (const [d, n] of daily) if (d > fromDay && d <= toDay) sum += n;
  return sum;
}

function section(path: string): string {
  const clean = path.split(/[?#]/)[0]!;
  const seg = clean.split("/")[1];
  return seg ? `/${seg}/` : "/";
}

function bump<K>(map: Map<K, number>, key: K, by = 1, limit = MAX_TRACKED): void {
  const cur = map.get(key);
  if (cur !== undefined) map.set(key, cur + by);
  else if (map.size < limit) map.set(key, by);
}

/** Read lines from a file (gzip-aware) or stdin without holding the whole log in memory. */
async function* readLines(file: string, stdin?: NodeJS.ReadableStream): AsyncGenerator<string> {
  let stream: NodeJS.ReadableStream = file === "-" ? (stdin ?? process.stdin) : createReadStream(file);
  if (file.endsWith(".gz")) stream = stream.pipe(createGunzip());
  let buffer = "";
  for await (const chunk of stream) {
    buffer += typeof chunk === "string" ? chunk : (chunk as Buffer).toString("utf8");
    let start = 0;
    let nl: number;
    while ((nl = buffer.indexOf("\n", start)) !== -1) {
      yield buffer.slice(start, nl);
      start = nl + 1;
    }
    buffer = buffer.slice(start);
  }
  if (buffer) yield buffer;
}

async function loadRobots(source: string, fetchImpl: typeof fetch): Promise<RobotsGroup[] | undefined> {
  if (/^https?:\/\//i.test(source)) {
    const url = new URL(source);
    if (url.pathname === "/" || url.pathname === "") url.pathname = "/robots.txt";
    const res = await fetchImpl(url, { headers: { "user-agent": "botlens" }, signal: AbortSignal.timeout(15_000) });
    if (res.status === 404) return undefined;
    if (!res.ok) throw new Error(`Could not fetch ${url}: HTTP ${res.status}`);
    return parseRobots(await res.text());
  }
  try {
    return parseRobots(await readFile(source, "utf8"));
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") throw new Error(`robots.txt not found: ${source}`);
    throw error;
  }
}

const fmtCount = (n: number) => n.toLocaleString("en-US");

export async function analyze(options: AnalyzeOptions): Promise<Report> {
  if (!options.files.length) throw new Error("Give at least one log file, or - for standard input");
  const fetchImpl = options.fetch ?? fetch;
  const groups = options.robots ? await loadRobots(options.robots, fetchImpl) : undefined;

  const accs = new Map<string, Acc>();
  const referralAccs = new Map<string, ReferralAcc>();
  const sections = new Map<string, { requests: number; bytes: number }>();
  const report: Report = {
    files: options.files,
    lines: 0,
    unparsed: 0,
    requests: 0,
    bytes: 0,
    ai: { requests: 0, bytes: 0 },
    otherBots: { requests: 0, bytes: 0 },
    bots: [],
    sections: [],
    verified: Boolean(options.verify),
    referrals: [],
    operators: [],
    hasReferrers: false,
    findings: [],
  };

  for (const file of options.files) {
    for await (const line of readLines(file, options.stdin)) {
      if (!line.trim()) continue;
      report.lines++;
      const entry = parseLine(line);
      if (!entry) {
        report.unparsed++;
        continue;
      }
      if (options.since !== undefined && entry.time !== undefined && entry.time < options.since) continue;
      report.requests++;
      report.bytes += entry.bytes;
      if (entry.time !== undefined) {
        report.from = report.from === undefined ? entry.time : Math.min(report.from, entry.time);
        report.to = report.to === undefined ? entry.time : Math.max(report.to, entry.time);
      }

      if (entry.referrer !== undefined) report.hasReferrers = true;
      const bot = classify(entry.userAgent);
      if (!bot) {
        if (isOtherBot(entry.userAgent)) {
          report.otherBots.requests++;
          report.otherBots.bytes += entry.bytes;
          continue;
        }
        // A person. Did they arrive from an AI answer?
        const source = aiSource(entry.referrer, entry.path);
        if (source) {
          let r = referralAccs.get(source.product);
          if (!r) {
            r = { source, visits: 0, pages: new Map(), daily: new Map() };
            referralAccs.set(source.product, r);
          }
          r.visits++;
          bump(r.pages, entry.path.split("?")[0]!);
          if (entry.time !== undefined) bump(r.daily, Math.floor(entry.time / DAY));
        }
        continue;
      }
      report.ai.requests++;
      report.ai.bytes += entry.bytes;
      let acc = accs.get(bot.name);
      if (!acc) {
        acc = { bot, requests: 0, bytes: 0, clientErrors: 0, serverErrors: 0, paths: new Map(), ips: new Map(), disallowCandidates: new Map(), daily: new Map() };
        accs.set(bot.name, acc);
      }
      acc.requests++;
      acc.bytes += entry.bytes;
      if (entry.status !== undefined && entry.status >= 400 && entry.status < 500) acc.clientErrors++;
      if (entry.status !== undefined && entry.status >= 500) acc.serverErrors++;
      bump(acc.paths, entry.path);
      if (entry.ip) bump(acc.ips, entry.ip);
      if (entry.time !== undefined) {
        acc.first = acc.first === undefined ? entry.time : Math.min(acc.first, entry.time);
        acc.last = acc.last === undefined ? entry.time : Math.max(acc.last, entry.time);
        bump(acc.daily, Math.floor(entry.time / DAY));
      }
      if (groups && entry.ip && !isAllowed(groups, bot.name, entry.path)) {
        let byPath = acc.disallowCandidates.get(entry.ip);
        if (!byPath) {
          byPath = new Map();
          acc.disallowCandidates.set(entry.ip, byPath);
        }
        bump(byPath, entry.path, 1, 1000);
      }
      const s = sections.get(section(entry.path)) ?? { requests: 0, bytes: 0 };
      s.requests++;
      s.bytes += entry.bytes;
      sections.set(section(entry.path), s);
    }
  }

  // Verification runs once per bot after reading, so each IP is checked a single time.
  for (const acc of accs.values()) {
    const statuses = options.verify ? await verifyBot(acc.bot, acc.ips, options) : new Map<string, IpStatus>();
    const verification = { verified: 0, spoofed: 0, unverified: 0, unchecked: 0 };
    let attributed = 0;
    for (const [ip, count] of acc.ips) {
      const status = statuses.get(ip);
      if (status) verification[status] += count;
      else verification.unchecked += count;
      attributed += count;
    }
    verification.unchecked += acc.requests - attributed; // lines without an IP, or beyond the tracking limit

    let disallowed: number | undefined;
    if (groups) {
      disallowed = 0;
      for (const [ip, byPath] of acc.disallowCandidates) {
        if (statuses.get(ip) === "spoofed") continue;
        for (const n of byPath.values()) disallowed += n;
      }
    }

    report.bots.push({
      name: acc.bot.name,
      operator: acc.bot.operator,
      purpose: acc.bot.purpose,
      requests: acc.requests,
      bytes: acc.bytes,
      clientErrors: acc.clientErrors,
      serverErrors: acc.serverErrors,
      uniquePaths: acc.paths.size,
      uniqueIps: acc.ips.size,
      topPaths: [...acc.paths].sort((a, b) => b[1] - a[1]).slice(0, options.top ?? 5).map(([path, requests]) => ({ path, requests })),
      first: acc.first,
      last: acc.last,
      verification,
      policy: groups ? policyFor(groups, acc.bot.name) : undefined,
      disallowedRequests: disallowed,
    });
  }
  report.bots.sort((a, b) => b.requests - a.requests || a.name.localeCompare(b.name));

  const aiBytes = report.ai.bytes || 1;
  report.sections = [...sections]
    .map(([name, s]) => ({ section: name, requests: s.requests, bytes: s.bytes, share: report.ai.bytes ? s.bytes / aiBytes : 0 }))
    .sort((a, b) => b.bytes - a.bytes || b.requests - a.requests)
    .slice(0, options.top ?? 5);

  // Visits from AI products, and how they compare with each company's crawling.
  report.referrals = [...referralAccs.values()]
    .map((r) => ({
      product: r.source.product,
      operator: r.source.operator,
      visits: r.visits,
      topPages: [...r.pages].sort((a, b) => b[1] - a[1]).slice(0, options.top ?? 5).map(([path, visits]) => ({ path, visits })),
    }))
    .sort((a, b) => b.visits - a.visits || a.product.localeCompare(b.product));

  const ops = new Map<string, { crawled: number; visits: number; products: Set<string> }>();
  const op = (name: string) => {
    let o = ops.get(name);
    if (!o) {
      o = { crawled: 0, visits: 0, products: new Set() };
      ops.set(name, o);
    }
    return o;
  };
  for (const b of report.bots) op(b.operator).crawled += b.requests - b.verification.spoofed;
  for (const r of report.referrals) {
    const o = op(r.operator);
    o.visits += r.visits;
    o.products.add(r.product);
  }
  report.operators = [...ops]
    .map(([operator, o]) => ({ operator, crawled: o.crawled, visits: o.visits, crawlsPerVisit: o.visits ? o.crawled / o.visits : null, products: [...o.products] }))
    .sort((a, b) => b.crawled - a.crawled || b.visits - a.visits || a.operator.localeCompare(b.operator));

  if (options.compareDays && report.to !== undefined) {
    const days = options.compareDays;
    const anchorDay = Math.floor(report.to / DAY);
    const curFrom = anchorDay - days;
    const prevFrom = anchorDay - 2 * days;
    report.compare = {
      days,
      current: { from: (curFrom + 1) * DAY, to: (anchorDay + 1) * DAY - 1 },
      previous: { from: (prevFrom + 1) * DAY, to: (curFrom + 1) * DAY - 1 },
      bots: [...accs.values()]
        .map((a) => {
          const current = windowSum(a.daily, curFrom, anchorDay);
          const previous = windowSum(a.daily, prevFrom, curFrom);
          return { name: a.bot.name, current, previous, change: change(current, previous) };
        })
        .sort((x, y) => y.current - x.current),
      referrals: [...referralAccs.values()]
        .map((r) => {
          const current = windowSum(r.daily, curFrom, anchorDay);
          const previous = windowSum(r.daily, prevFrom, curFrom);
          return { product: r.source.product, current, previous, change: change(current, previous) };
        })
        .sort((x, y) => y.current - x.current),
    };
  }

  if (options.robots) {
    report.robots = {
      source: options.robots,
      found: Boolean(groups),
      policies: BOTS.map((b) => ({ name: b.name, purpose: b.purpose, policy: groups ? policyFor(groups, b.name) : "allowed" })),
    };
  }
  report.findings = findings(report, options.robots ? groups ?? undefined : null);
  return report;
}

function findings(report: Report, groups: RobotsGroup[] | undefined | null): Finding[] {
  const out: Finding[] = [];
  if (report.requests === 0) {
    out.push({ level: "warning", message: report.lines ? "No lines could be read as access-log entries. Supported: Nginx/Apache combined or common format, and JSON lines." : "The log is empty." });
    return out;
  }
  if (report.ai.requests === 0) out.push({ level: "info", message: "No AI crawlers found in these logs." });

  for (const bot of report.bots) {
    if (bot.verification.spoofed > 0) {
      out.push({ level: "warning", message: `${fmtCount(bot.verification.spoofed)} request(s) claimed to be ${bot.name} but came from IPs ${bot.operator} doesn't use: fake ${bot.name} traffic (likely scrapers).` });
    }
    const errorRate = bot.requests ? bot.clientErrors / bot.requests : 0;
    if (bot.requests >= 50 && errorRate >= 0.2) {
      out.push({ level: "info", message: `${bot.name} gets 4xx responses on ${Math.round(errorRate * 100)}% of its requests: broken links or blocked pages it keeps retrying.` });
    }
    if (bot.disallowedRequests) {
      out.push({ level: "warning", message: `${bot.name} made ${fmtCount(bot.disallowedRequests)} request(s) to paths your robots.txt disallows for it (if robots.txt changed during this period, some may predate the rule).` });
    }
  }

  // What each AI company gives back for its crawling.
  const withVisits = report.operators.filter((o) => o.visits > 0 && o.crawled > 0);
  const best = [...withVisits].sort((a, b) => a.crawlsPerVisit! - b.crawlsPerVisit!)[0];
  if (best && withVisits.length > 1) {
    out.push({ level: "info", message: `${best.operator} sends the most traffic back: ${fmtCount(best.visits)} visitor(s) from ${fmtCount(best.crawled)} crawls (1 visit per ${Math.max(1, Math.round(best.crawlsPerVisit!))} crawls).` });
  }
  for (const o of report.operators) {
    if (o.crawled >= 100 && o.visits === 0) {
      out.push({ level: "info", message: `${o.operator} crawled ${fmtCount(o.crawled)} times and sent no visitors: a candidate to block if you don't benefit from it.` });
    }
  }
  if (!report.hasReferrers) {
    out.push({ level: "info", message: "These logs have no referrer field, so visits from AI answers can only be counted through utm_source tags. Use the combined log format to see them all." });
  }
  for (const b of report.compare?.bots ?? []) {
    if (b.change !== null && b.current >= 50 && Math.abs(b.change) >= 0.5) {
      out.push({ level: "info", message: `${b.name} crawled ${Math.round(Math.abs(b.change) * 100)}% ${b.change > 0 ? "more" : "less"} in the last ${report.compare!.days} days than in the ${report.compare!.days} before.` });
    }
  }

  const top = report.sections[0];
  if (top && report.ai.bytes > 0 && top.share >= 0.3 && top.section !== "/") {
    out.push({ level: "info", message: `AI crawlers spend ${Math.round(top.share * 100)}% of their bandwidth on ${top.section}: block or rate-limit it if those pages don't need to be in AI answers.` });
  }

  if (groups !== null) out.push(...checkRobots(groups));
  if (!report.verified && report.bots.some((b) => BOTS.find((x) => x.name === b.name)?.verify)) {
    out.push({ level: "info", message: "Run with --verify to check these requests against each operator's official IP ranges and catch fake bots." });
  }
  return out;
}

export { PURPOSE_LABEL };
