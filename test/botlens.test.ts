import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { PassThrough } from "node:stream";
import {
  analyze,
  analyzeRobots,
  checkRobots,
  classify,
  formatBytes,
  formatReport,
  generateRobots,
  inRanges,
  isAllowed,
  isOtherBot,
  parseCidr,
  parseLine,
  parseRobots,
  policyFor,
  verifyBot,
  BOTS,
} from "../src/index.js";
import { parseSince, runCli } from "../src/run.js";

const UA = {
  gpt: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; GPTBot/1.2; +https://openai.com/gptbot",
  oaiSearch: "Mozilla/5.0 (compatible; OAI-SearchBot/1.0; +https://openai.com/searchbot)",
  claude: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)",
  claudeSearch: "Mozilla/5.0 (compatible; Claude-SearchBot/1.0)",
  applebot: "Mozilla/5.0 (Macintosh) Version/17.0 Safari/605.1.15 (Applebot/0.1; +http://www.apple.com/go/applebot)",
  chrome: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
  googlebot: "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
};

const combined = (ip: string, path: string, status: number, bytes: number, ua: string, time = "28/Nov/2026:10:00:00 +0000") =>
  `${ip} - - [${time}] "GET ${path} HTTP/1.1" ${status} ${bytes} "-" "${ua}"`;

/** Fake fetch serving OpenAI's range files (as octet-stream, like the real ones) and robots.txt. */
function fakeFetch(robots?: string) {
  const calls: string[] = [];
  const impl = (async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    const ranges = (prefix: string) =>
      new Response(JSON.stringify({ creationTime: "2026-11-25", prefixes: [{ ipv4Prefix: prefix }, { ipv6Prefix: "2603:1030::/32" }] }), {
        headers: { "content-type": "application/octet-stream" },
      });
    if (url.endsWith("/gptbot.json")) return ranges("20.15.240.0/24");
    if (url.endsWith("/searchbot.json")) return ranges("52.230.152.0/24");
    if (url.endsWith("/robots.txt")) return robots === undefined ? new Response("", { status: 404 }) : new Response(robots);
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  return { impl, calls };
}

describe("cidr", () => {
  test("IPv4, IPv6 and IPv4-mapped addresses", () => {
    const ranges = [parseCidr("20.15.240.0/24")!, parseCidr("2603:1030::/32")!];
    expect(inRanges("20.15.240.77", ranges)).toBe(true);
    expect(inRanges("20.15.241.1", ranges)).toBe(false);
    expect(inRanges("2603:1030:abcd::1", ranges)).toBe(true);
    expect(inRanges("2603:1031::1", ranges)).toBe(false);
    expect(inRanges("::ffff:20.15.240.9", ranges)).toBe(true);
    expect(inRanges("not-an-ip", ranges)).toBe(false);
    expect(parseCidr("1.2.3.4/33")).toBeNull();
  });
});

describe("log parsing", () => {
  test("combined format, including escaped quotes", () => {
    expect(parseLine(combined("20.15.240.10", "/blog/a?x=1", 200, 5120, UA.gpt))).toMatchObject({
      ip: "20.15.240.10",
      path: "/blog/a?x=1",
      status: 200,
      bytes: 5120,
      userAgent: UA.gpt,
      time: Date.UTC(2026, 10, 28, 10, 0, 0),
    });
    const escaped = parseLine(`1.2.3.4 - - [28/Nov/2026:10:00:00 +0530] "GET / HTTP/1.1" 304 - "-" "Weird \\"agent\\""`);
    expect(escaped).toMatchObject({ bytes: 0, status: 304, userAgent: 'Weird "agent"', time: Date.UTC(2026, 10, 28, 4, 30, 0) });
  });

  test("common format without a user agent", () => {
    expect(parseLine(`1.2.3.4 - - [28/Nov/2026:10:00:00 +0000] "GET /x HTTP/1.0" 200 10`)).toMatchObject({ path: "/x", userAgent: "" });
  });

  test("Cloudflare and Vercel JSON lines", () => {
    const cf = JSON.stringify({ ClientIP: "52.230.152.4", ClientRequestURI: "/docs/api", ClientRequestUserAgent: UA.oaiSearch, EdgeResponseStatus: 200, EdgeResponseBytes: 900, EdgeStartTimestamp: 1795867200000000000 });
    expect(parseLine(cf)).toMatchObject({ ip: "52.230.152.4", path: "/docs/api", status: 200, bytes: 900, userAgent: UA.oaiSearch, time: 1795867200000 });
    const vercel = JSON.stringify({ timestamp: 1795867200000, proxy: { clientIp: "1.1.1.1", path: "https://example.com/pricing?a=b", userAgent: [UA.claude], statusCode: 404 } });
    expect(parseLine(vercel)).toMatchObject({ ip: "1.1.1.1", path: "/pricing?a=b", status: 404, userAgent: UA.claude });
  });

  test("anything else is skipped", () => {
    expect(parseLine("hello world")).toBeUndefined();
    expect(parseLine("{not json")).toBeUndefined();
    expect(parseLine("")).toBeUndefined();
  });
});

describe("classification", () => {
  test("AI crawlers by purpose, longer tokens first", () => {
    expect(classify(UA.gpt)).toMatchObject({ name: "GPTBot", purpose: "training" });
    expect(classify(UA.oaiSearch)).toMatchObject({ name: "OAI-SearchBot", purpose: "search" });
    expect(classify(UA.claudeSearch)).toMatchObject({ name: "Claude-SearchBot", purpose: "search" });
    expect(classify(UA.claude)?.name).toBe("ClaudeBot");
    expect(classify(UA.chrome)).toBeUndefined();
    expect(classify(UA.googlebot)).toBeUndefined();
  });
  test("other bots", () => {
    expect(isOtherBot(UA.googlebot)).toBe(true);
    expect(isOtherBot("curl/8.4.0")).toBe(true);
    expect(isOtherBot(UA.chrome)).toBe(false);
  });
  test("every bot name is unique", () => {
    expect(new Set(BOTS.map((b) => b.name.toLowerCase())).size).toBe(BOTS.length);
  });
});

describe("robots.txt", () => {
  const text = [
    "User-agent: *",
    "Disallow: /admin",
    "Allow: /admin/public",
    "",
    "User-agent: GPTBot",
    "User-agent: CCBot",
    "Disallow: /",
    "",
    "User-agent: OAI-SearchBot",
    "Disallow: /",
    "",
    "User-agent: ClaudeBot",
    "Disallow: /*.pdf$",
  ].join("\n");
  const groups = parseRobots(text);

  test("groups, wildcard fallback, longest match and anchors", () => {
    expect(groups).toHaveLength(4);
    expect(groups[1]!.agents).toEqual(["gptbot", "ccbot"]);
    expect(isAllowed(groups, "GPTBot", "/blog")).toBe(false);
    expect(isAllowed(groups, "SomeBot", "/admin/x")).toBe(false);
    expect(isAllowed(groups, "SomeBot", "/admin/public/y")).toBe(true);
    expect(isAllowed(groups, "ClaudeBot", "/file.pdf")).toBe(false);
    expect(isAllowed(groups, "ClaudeBot", "/file.pdf?x")).toBe(true);
    expect(isAllowed(groups, "ClaudeBot", "/admin")).toBe(true); // has its own group, so * doesn't apply
    expect(isAllowed(parseRobots("User-agent: *\nDisallow: /p\nAllow: /p"), "x", "/p")).toBe(true); // allow wins ties
  });

  test("policies and advice", () => {
    expect(policyFor(groups, "GPTBot")).toBe("blocked");
    expect(policyFor(groups, "ClaudeBot")).toBe("partial");
    expect(policyFor(groups, "Bytespider")).toBe("partial"); // falls back to *
    const messages = checkRobots(groups).map((f) => f.message);
    expect(messages.some((m) => m.startsWith("OAI-SearchBot is blocked"))).toBe(true);
    const inconsistent = messages.find((m) => m.startsWith("Inconsistent training policy:"));
    expect(inconsistent).toMatch(/GPTBot/);
    expect(inconsistent).toMatch(/CCBot/);
    expect(inconsistent).toMatch(/are blocked, but .* can still collect training data/);
    expect(messages.some((m) => m.includes('"User-agent: Google-Extended"'))).toBe(true);
    expect(checkRobots(parseRobots("User-agent: *\nDisallow: /"))[0]!.message).toMatch(/blocks every crawler/);
    expect(checkRobots(undefined)[0]!.message).toMatch(/No robots.txt/);
  });

  test("structured analysis from text", () => {
    const a = analyzeRobots(text);
    expect(a.found).toBe(true);
    expect(a.bots.find((b) => b.name === "GPTBot")).toMatchObject({ operator: "OpenAI", purpose: "training", policy: "blocked", robotsOnly: false });
    expect(a.bots.find((b) => b.name === "Google-Extended")).toMatchObject({ policy: "partial", robotsOnly: true }); // falls back to *
    expect(a.purposes.training).toBe("mixed");
    expect(a.findings).toEqual(checkRobots(groups));

    const blockAll = analyzeRobots(generateRobots({ block: ["training", "search", "user", "other"] }));
    expect(Object.values(blockAll.purposes)).toEqual(["blocked", "blocked", "blocked", "blocked"]);
    const missing = analyzeRobots(undefined);
    expect(missing.found).toBe(false);
    expect(missing.purposes.search).toBe("allowed");
    expect(missing.findings[0]!.message).toMatch(/No robots.txt/);
  });

  test("generated policy", () => {
    const out = generateRobots({ block: ["training"] });
    expect(out).toContain("User-agent: GPTBot");
    expect(out).toContain("User-agent: Google-Extended");
    expect(out).not.toContain("OAI-SearchBot");
    expect(out.trimEnd().endsWith("Disallow: /")).toBe(true);
    expect(checkRobots(parseRobots(out)).filter((f) => f.level === "warning")).toEqual([]);
  });
});

describe("verification", () => {
  const gptbot = BOTS.find((b) => b.name === "GPTBot")!;
  const petalbot = BOTS.find((b) => b.name === "PetalBot")!;

  test("official IP ranges", async () => {
    const result = await verifyBot(gptbot, new Map([["20.15.240.10", 5], ["203.0.113.9", 2]]), { fetch: fakeFetch().impl, cacheDir: null });
    expect(Object.fromEntries(result)).toEqual({ "20.15.240.10": "verified", "203.0.113.9": "spoofed" });
  });

  test("unreachable range lists leave traffic unchecked", async () => {
    const down = (async () => new Response("", { status: 500 })) as typeof fetch;
    expect((await verifyBot(gptbot, new Map([["1.2.3.4", 1]]), { fetch: down, cacheDir: null })).size).toBe(0);
  });

  test("reverse DNS with forward confirmation", async () => {
    const resolver = {
      reverse: async (ip: string) => {
        if (ip === "17.0.0.1") return ["petalbot-17-0-0-1.petalsearch.com"];
        if (ip === "6.6.6.6") return ["evil.example.com"];
        if (ip === "7.7.7.7") return ["fake.petalsearch.com"];
        if (ip === "8.8.8.8") throw Object.assign(new Error("timeout"), { code: "ETIMEOUT" });
        throw Object.assign(new Error("no PTR"), { code: "ENOTFOUND" });
      },
      lookup: async (host: string) => (host === "petalbot-17-0-0-1.petalsearch.com" ? ["17.0.0.1"] : ["9.9.9.9"]),
    };
    const ips = new Map([["17.0.0.1", 9], ["6.6.6.6", 1], ["7.7.7.7", 1], ["8.8.8.8", 1], ["5.5.5.5", 1]]);
    expect(Object.fromEntries(await verifyBot(petalbot, ips, { resolver }))).toEqual({
      "17.0.0.1": "verified",
      "6.6.6.6": "spoofed",
      "7.7.7.7": "spoofed", // reverse name looks right but doesn't resolve back
      "8.8.8.8": "unverified",
      "5.5.5.5": "spoofed",
    });
  });
});

describe("end to end", () => {
  let dir: string;
  const robots = "User-agent: GPTBot\nDisallow: /private\n\nUser-agent: OAI-SearchBot\nDisallow: /\n";

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "botlens-"));
    const lines = [
      ...Array.from({ length: 6 }, (_, i) => combined("20.15.240.10", `/blog/post-${i}`, 200, 10_000, UA.gpt)),
      combined("20.15.240.10", "/private/report", 200, 2_000, UA.gpt),
      combined("203.0.113.9", "/private/secret", 200, 3_000, UA.gpt), // fake GPTBot: excluded from robots compliance
      combined("52.230.152.4", "/docs/api", 200, 1_000, UA.oaiSearch),
      combined("1.2.3.4", "/blog/old", 404, 100, UA.claude, "01/Oct/2026:10:00:00 +0000"),
      combined("9.9.9.9", "/", 200, 50_000, UA.chrome),
      combined("66.249.66.1", "/", 200, 1_000, UA.googlebot),
      "garbage line",
    ];
    writeFileSync(join(dir, "access.log"), `${lines.slice(0, 6).join("\n")}\n`);
    writeFileSync(join(dir, "access.log.1.gz"), gzipSync(`${lines.slice(6).join("\n")}\n`));
    writeFileSync(join(dir, "robots.txt"), robots);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  test("report with verification and robots.txt compliance", async () => {
    const report = await analyze({
      files: [join(dir, "access.log"), join(dir, "access.log.1.gz")],
      robots: join(dir, "robots.txt"),
      verify: true,
      fetch: fakeFetch().impl,
      cacheDir: null,
    });
    expect(report).toMatchObject({ lines: 13, unparsed: 1, requests: 12 });
    expect(report.ai).toEqual({ requests: 10, bytes: 66_100 });
    expect(report.otherBots.requests).toBe(1);

    const gpt = report.bots.find((b) => b.name === "GPTBot")!;
    expect(gpt).toMatchObject({ requests: 8, bytes: 65_000, uniqueIps: 2, policy: "partial", disallowedRequests: 1 });
    expect(gpt.verification).toEqual({ verified: 7, spoofed: 1, unverified: 0, unchecked: 0 });
    expect(report.bots.find((b) => b.name === "OAI-SearchBot")).toMatchObject({ policy: "blocked", disallowedRequests: 1, verification: { verified: 1 } });
    expect(report.bots.find((b) => b.name === "ClaudeBot")).toMatchObject({ clientErrors: 1, verification: { unchecked: 1 } });
    expect(report.sections[0]).toMatchObject({ section: "/blog/", requests: 7 });

    const messages = report.findings.map((f) => f.message);
    expect(messages).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^1 request\(s\) claimed to be GPTBot/),
        expect.stringMatching(/^GPTBot made 1 request\(s\) to paths your robots.txt disallows/),
        expect.stringMatching(/^OAI-SearchBot is blocked/),
        expect.stringMatching(/^AI crawlers spend \d+% of their bandwidth on \/blog\//),
      ]),
    );
  });

  test("--since and stdin", async () => {
    const stdin = new PassThrough();
    stdin.end(`${combined("1.2.3.4", "/a", 200, 1, UA.claude, "01/Oct/2026:10:00:00 +0000")}\n${combined("1.2.3.4", "/b", 200, 1, UA.claude)}\n`);
    const report = await analyze({ files: ["-"], stdin, since: Date.UTC(2026, 10, 1) });
    expect(report.bots[0]).toMatchObject({ name: "ClaudeBot", requests: 1 });
    expect(report.findings.some((f) => /--verify/.test(f.message))).toBe(false); // ClaudeBot has no official verification
  });

  test("formats", async () => {
    const report = await analyze({ files: [join(dir, "access.log")], cacheDir: null });
    const text = formatReport(report, "terminal");
    expect(text).toMatch(/AI crawlers: 6 requests \(100\.0%\) · 58\.6 KB/);
    expect(text).toMatch(/GPTBot\s+OpenAI\s+training\s+6\s+58\.6 KB\s+0\.0%\s+–/);
    expect(text).toMatch(/Run with --verify/);
    expect(formatReport(report, "markdown")).toMatch(/^## botlens/);
    expect(JSON.parse(formatReport(report, "json")).bots[0].name).toBe("GPTBot");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(5 * 1024 ** 3)).toBe("5.0 GB");
  });

  test("CLI", async () => {
    let stdout = "";
    let stderr = "";
    const io = { stdout: (t: string) => (stdout += `${t}\n`), stderr: (t: string) => (stderr += `${t}\n`), color: false, fetch: fakeFetch(robots).impl };
    expect(await runCli([join(dir, "access.log"), "--format", "json", "--top", "2"], io)).toBe(0);
    expect(JSON.parse(stdout).bots[0].topPaths).toHaveLength(2);

    stdout = "";
    expect(await runCli(["robots", "--block", "training,user"], io)).toBe(0);
    expect(stdout).toContain("User-agent: ChatGPT-User");

    stdout = "";
    expect(await runCli(["robots", "check", "https://example.com"], io)).toBe(1);
    expect(stdout).toMatch(/OAI-SearchBot is blocked/);

    stdout = "";
    expect(await runCli(["robots", "check", join(dir, "robots.txt"), "--format", "json"], io)).toBe(1);
    const json = JSON.parse(stdout);
    expect(json.source).toBe(join(dir, "robots.txt"));
    expect(json.bots.find((b: { name: string }) => b.name === "OAI-SearchBot").policy).toBe("blocked");
    expect(json.purposes.search).toBe("mixed");
    expect(json.findings.some((f: { message: string }) => /OAI-SearchBot is blocked/.test(f.message))).toBe(true);

    stdout = "";
    const stdin = new PassThrough();
    stdin.end("User-agent: GPTBot\nDisallow: /\n");
    expect(await runCli(["robots", "check", "-", "--format", "json"], { ...io, stdin })).toBe(1);
    expect(JSON.parse(stdout).purposes.training).toBe("mixed");

    expect(await runCli(["robots", "check", join(dir, "nope.txt")], io)).toBe(2);
    expect(stderr).toMatch(/robots.txt not found/);
    expect(await runCli(["robots", "check", "x", "--format", "csv"], io)).toBe(2);
    expect(await runCli(["robots", "--block", "nope"], io)).toBe(2);
    expect(await runCli(["missing.log"], io)).toBe(2);
    expect(stderr).toMatch(/Unknown purpose "nope"/);
    expect(parseSince("7d", Date.UTC(2026, 10, 28))).toBe(Date.UTC(2026, 10, 21));
    expect(() => parseSince("soon", 0)).toThrow(/--since/);
  });
});

describe("crawler list from aicrawlers", () => {
  test("detects crawlers botlens didn't know before", async () => {
    const { classify } = await import("../src/index.js");
    expect(classify("Mozilla/5.0 (compatible; DeepSeekBot/1.0)")?.operator).toBe("DeepSeek");
    expect(classify("Mozilla/5.0 (compatible; GPTBot/1.2)")?.verify?.ranges).toEqual(["https://openai.com/gptbot.json"]);
    expect(classify("Mozilla/5.0 (compatible; Googlebot/2.1)")).toBeUndefined();
  });

  test("README lists every crawler", async () => {
    const { readFileSync } = await import("node:fs");
    const { BOTS, ROBOTS_ONLY } = await import("../src/index.js");
    const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
    for (const b of [...BOTS, ...ROBOTS_ONLY]) expect(readme, b.name).toContain(b.name);
    expect(readme).toContain(`**${BOTS.length} AI crawlers`);
  });
});
