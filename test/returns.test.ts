import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { aiSource, analyze, formatReport, parseLine } from "../src/index.js";
import { runCli } from "../src/run.js";

const UA = {
  gpt: "Mozilla/5.0 (compatible; GPTBot/1.2; +https://openai.com/gptbot)",
  perplexity: "Mozilla/5.0 (compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot)",
  bytespider: "Mozilla/5.0 (compatible; Bytespider; spider-feedback@bytedance.com)",
  chrome: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
};

const line = (ip: string, path: string, ua: string, referrer = "-", date = "28/Nov/2026:10:00:00 +0000") =>
  `${ip} - - [${date}] "GET ${path} HTTP/1.1" 200 1000 "${referrer}" "${ua}"`;
const repeat = (n: number, make: (i: number) => string) => Array.from({ length: n }, (_, i) => make(i));

describe("referrers", () => {
  test("parsed from combined logs and JSON", () => {
    expect(parseLine(line("1.1.1.1", "/a", UA.chrome, "https://chatgpt.com/"))?.referrer).toBe("https://chatgpt.com/");
    expect(parseLine(line("1.1.1.1", "/a", UA.chrome))?.referrer).toBe("");
    expect(parseLine(`1.1.1.1 - - [28/Nov/2026:10:00:00 +0000] "GET /a HTTP/1.1" 200 10`)?.referrer).toBeUndefined();
    expect(parseLine(JSON.stringify({ ClientRequestURI: "/a", ClientRequestReferer: "https://www.perplexity.ai/search" }))?.referrer).toBe("https://www.perplexity.ai/search");
  });

  test("AI products recognized by host or utm_source", () => {
    expect(aiSource("https://chatgpt.com/", "/a")?.product).toBe("ChatGPT");
    expect(aiSource("https://www.perplexity.ai/search?q=x", "/a")).toMatchObject({ product: "Perplexity", operator: "Perplexity" });
    expect(aiSource("https://gemini.google.com/app", "/a")?.operator).toBe("Google");
    expect(aiSource("", "/pricing?utm_source=chatgpt.com")?.product).toBe("ChatGPT");
    expect(aiSource("https://www.google.com/", "/a")).toBeUndefined();
    expect(aiSource("not a url at all", "/a")).toBeUndefined();
  });
});

describe("traffic sent back and comparisons", () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "botlens-returns-"));
    const lines = [
      ...repeat(300, (i) => line("20.15.240.10", `/blog/${i % 20}`, UA.gpt)),
      ...repeat(30, (i) => line("107.20.236.150", `/docs/${i % 5}`, UA.perplexity)),
      ...repeat(150, (i) => line("47.128.1.1", `/tag/${i}`, UA.bytespider)),
      ...repeat(25, (i) => line(`81.0.0.${i}`, "/blog/1", UA.chrome, "https://chatgpt.com/")),
      ...repeat(5, (i) => line(`82.0.0.${i}`, "/pricing?utm_source=chatgpt.com", UA.chrome)),
      ...repeat(10, (i) => line(`83.0.0.${i}`, "/docs/2", UA.chrome, "https://www.perplexity.ai/search?q=botlens")),
      ...repeat(40, (i) => line(`84.0.0.${i}`, "/", UA.chrome, "https://www.google.com/")),
    ];
    writeFileSync(join(dir, "access.log"), `${lines.join("\n")}\n`);

    // 20 GPTBot requests in the previous 7 days, 60 in the latest 7 days.
    const trend = [
      ...repeat(20, (i) => line("20.15.240.10", `/a/${i}`, UA.gpt, "-", `${String(15 + (i % 7)).padStart(2, "0")}/Nov/2026:10:00:00 +0000`)),
      ...repeat(60, (i) => line("20.15.240.10", `/b/${i}`, UA.gpt, "-", `${String(22 + (i % 7)).padStart(2, "0")}/Nov/2026:10:00:00 +0000`)),
      ...repeat(4, (i) => line(`85.0.0.${i}`, "/x", UA.chrome, "https://claude.ai/", "27/Nov/2026:10:00:00 +0000")),
    ];
    writeFileSync(join(dir, "trend.log"), `${trend.join("\n")}\n`);
    writeFileSync(join(dir, "common.log"), `${repeat(5, (i) => `1.1.1.1 - - [28/Nov/2026:10:00:00 +0000] "GET /p${i} HTTP/1.0" 200 10`).join("\n")}\n${line("20.15.240.10", "/x", UA.gpt).replace(/ "-" "/, ' "')}\n`);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  test("visits from AI answers, per company", async () => {
    const report = await analyze({ files: [join(dir, "access.log")] });
    expect(report.hasReferrers).toBe(true);
    expect(report.referrals.map((r) => [r.product, r.visits])).toEqual([
      ["ChatGPT", 30],
      ["Perplexity", 10],
    ]);
    expect(report.referrals[0]!.topPages[0]).toEqual({ path: "/blog/1", visits: 25 });
    expect(report.operators).toEqual([
      { operator: "OpenAI", crawled: 300, visits: 30, crawlsPerVisit: 10, products: ["ChatGPT"] },
      { operator: "ByteDance", crawled: 150, visits: 0, crawlsPerVisit: null, products: [] },
      { operator: "Perplexity", crawled: 30, visits: 10, crawlsPerVisit: 3, products: ["Perplexity"] },
    ]);
    const messages = report.findings.map((f) => f.message);
    expect(messages).toContain("Perplexity sends the most traffic back: 10 visitor(s) from 30 crawls (1 visit per 3 crawls).");
    expect(messages).toContain("ByteDance crawled 150 times and sent no visitors: a candidate to block if you don't benefit from it.");

    const text = formatReport(report, "terminal");
    expect(text).toMatch(/Traffic sent back\n\s+Operator\s+AI crawls\s+Visitors sent\s+Crawls per visit/);
    expect(text).toMatch(/OpenAI\s+300\s+30\s+10/);
    expect(text).toMatch(/ByteDance\s+150\s+0\s+no visits/);
    expect(text).toContain("Visits from: ChatGPT 30 · Perplexity 10");
    expect(formatReport(report, "markdown")).toContain("### Traffic sent back");
  });

  test("logs without a referrer field say so", async () => {
    const report = await analyze({ files: [join(dir, "common.log")] });
    expect(report.hasReferrers).toBe(false);
    expect(report.findings.map((f) => f.message).some((m) => m.startsWith("These logs have no referrer field"))).toBe(true);
    expect(formatReport(report, "terminal")).not.toContain("Traffic sent back");
  });

  test("--compare", async () => {
    const report = await analyze({ files: [join(dir, "trend.log")], compareDays: 7 });
    expect(report.compare).toMatchObject({ days: 7, bots: [{ name: "GPTBot", current: 60, previous: 20, change: 2 }], referrals: [{ product: "Claude", current: 4, previous: 0, change: null }] });
    expect(new Date(report.compare!.current.from).toISOString().slice(0, 10)).toBe("2026-11-22");
    expect(report.findings.map((f) => f.message)).toContain("GPTBot crawled 200% more in the last 7 days than in the 7 before.");
    expect(formatReport(report, "terminal")).toMatch(/vs prev 7d[\s\S]*GPTBot.*\+200%/);
  });

  test("CSV and CLI options", async () => {
    let stdout = "";
    let stderr = "";
    const io = { stdout: (t: string) => (stdout += `${t}\n`), stderr: (t: string) => (stderr += `${t}\n`), color: false };
    expect(await runCli([join(dir, "trend.log"), "--format", "csv", "--compare", "7d"], io)).toBe(0);
    const [head, first] = stdout.trim().split("\n");
    expect(head).toBe("bot,operator,purpose,requests,bytes,client_errors,server_errors,unique_paths,unique_ips,verified,fake,unverified,unchecked,robots_policy,disallowed_requests,first_seen,last_seen,previous_7d,last_7d");
    expect(first).toMatch(/^GPTBot,OpenAI,training,80,80000,0,0,80,1,0,0,0,80,,,2026-11-15T10:00:00\.000Z,2026-11-28T10:00:00\.000Z,20,60$/);
    expect(await runCli([join(dir, "trend.log"), "--compare", "soon"], io)).toBe(2);
    expect(stderr).toMatch(/--compare must be a number of days/);
  });
});
