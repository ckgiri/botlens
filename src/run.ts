import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { analyze } from "./analyze.js";
import type { Purpose } from "./bots.js";
import { formatReport, type OutputFormat } from "./format.js";
import { analyzeRobots, generateRobots } from "./robots.js";

declare const __VERSION__: string;
const VERSION = typeof __VERSION__ !== "undefined" ? __VERSION__ : "dev";

const HELP = `botlens - see which AI crawlers visit your site

Usage
  botlens <log files...> [options]       Analyze access logs (.gz works; - reads stdin)
  botlens robots --block <purposes>      Print a robots.txt policy for AI crawlers
  botlens robots check <file|URL|->      Check an existing robots.txt (- reads stdin)

Options
  --verify            Check claimed bots against official IP ranges and reverse DNS (needs network)
  --robots <path|url> Compare traffic with robots.txt and report rule-breaking bots
  --since <when>      Only count recent requests: 7d, 24h or a date (2026-11-01)
  --compare <days>    Compare the latest N days with the N days before: 7d, 30d
  --top <n>           Paths and sections to list (default: 5)
  --format <type>     terminal | markdown | json | csv (default: terminal)
                      robots check: terminal | json
  --output <file>     Write the report to a file
  -h, --help          Show help
  -v, --version       Show version

Purposes for --block: training, search, user, other (comma-separated)
  botlens robots --block training        keep AI search and assistants, stop training crawlers

Logs: Nginx/Apache combined or common format, and JSON lines (Cloudflare, Vercel and most JSON loggers).`;

export interface CliIO {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  color: boolean;
  fetch?: typeof fetch;
  stdin?: NodeJS.ReadableStream;
  now?: number;
}

const defaultIO: CliIO = {
  stdout: (t) => console.log(t),
  stderr: (t) => console.error(t),
  color: (process.stdout.isTTY === true || Boolean(process.env.FORCE_COLOR)) && !process.env.NO_COLOR,
};

const PURPOSES: Purpose[] = ["training", "search", "user", "other"];

export function parseSince(value: string, now: number): number {
  const rel = /^(\d+)([dhm])$/.exec(value.trim());
  if (rel) return now - Number(rel[1]) * { d: 86_400_000, h: 3_600_000, m: 60_000 }[rel[2] as "d" | "h" | "m"];
  const date = Date.parse(value);
  if (Number.isNaN(date)) throw new Error(`--since must look like 7d, 24h or a date, got "${value}"`);
  return date;
}

async function readRobotsSource(source: string, fetchImpl: typeof fetch, stdin?: NodeJS.ReadableStream): Promise<string | undefined> {
  if (source === "-") {
    let text = "";
    for await (const chunk of stdin ?? process.stdin) text += typeof chunk === "string" ? chunk : (chunk as Buffer).toString("utf8");
    return text;
  }
  if (/^https?:\/\//i.test(source)) {
    const url = new URL(source);
    if (url.pathname === "/" || url.pathname === "") url.pathname = "/robots.txt";
    const res = await fetchImpl(url, { headers: { "user-agent": "botlens" }, signal: AbortSignal.timeout(15_000) });
    if (res.status === 404) return undefined;
    if (!res.ok) throw new Error(`Could not fetch ${url}: HTTP ${res.status}`);
    return res.text();
  }
  const { readFile } = await import("node:fs/promises");
  try {
    return await readFile(source, "utf8");
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") throw new Error(`robots.txt not found: ${source}`);
    throw error;
  }
}

export async function runCli(argv: string[], io: CliIO = defaultIO): Promise<number> {
  try {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        verify: { type: "boolean" },
        robots: { type: "string" },
        since: { type: "string" },
        compare: { type: "string" },
        top: { type: "string" },
        format: { type: "string" },
        output: { type: "string" },
        block: { type: "string" },
        help: { type: "boolean", short: "h" },
        version: { type: "boolean", short: "v" },
      },
    });
    if (values.help || (!positionals.length && !values.version)) {
      io.stdout(HELP);
      return 0;
    }
    if (values.version) {
      io.stdout(VERSION);
      return 0;
    }

    if (positionals[0] === "robots") {
      if (positionals[1] === "check") {
        const source = positionals[2];
        if (!source) throw new Error("Give a robots.txt path or site URL: botlens robots check https://example.com");
        const format = values.format ?? "terminal";
        if (format !== "terminal" && format !== "json") throw new Error("--format for robots check must be terminal or json");
        const text = await readRobotsSource(source, io.fetch ?? fetch, io.stdin);
        const analysis = analyzeRobots(text);
        const { findings } = analysis;
        if (format === "json") io.stdout(JSON.stringify({ source, ...analysis }, null, 2));
        else io.stdout(findings.length ? findings.map((f) => `${f.level === "warning" ? "⚠" : "•"} ${f.message}`).join("\n") : "✓ No problems found in the AI crawler policy.");
        return findings.some((f) => f.level === "warning") ? 1 : 0;
      }
      const block = (values.block ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
      if (!block.length) throw new Error("Choose what to block: botlens robots --block training");
      const bad = block.find((p) => !PURPOSES.includes(p as Purpose));
      if (bad) throw new Error(`Unknown purpose "${bad}". Use training, search, user or other`);
      io.stdout(generateRobots({ block: block as Purpose[] }).trimEnd());
      return 0;
    }

    const format = (values.format ?? "terminal") as OutputFormat;
    if (!["terminal", "markdown", "json", "csv"].includes(format)) throw new Error("--format must be terminal, markdown, json or csv");
    const top = values.top === undefined ? undefined : Number(values.top);
    if (top !== undefined && !(Number.isInteger(top) && top > 0)) throw new Error("--top must be a positive whole number");
    let compareDays: number | undefined;
    if (values.compare !== undefined) {
      const m = /^(\d+)d?$/.exec(values.compare.trim());
      compareDays = m ? Number(m[1]) : NaN;
      if (!(Number.isInteger(compareDays) && compareDays > 0)) throw new Error(`--compare must be a number of days like 7d or 30d, got "${values.compare}"`);
    }

    const report = await analyze({
      files: positionals,
      robots: values.robots,
      verify: values.verify,
      since: values.since ? parseSince(values.since, io.now ?? Date.now()) : undefined,
      compareDays,
      top,
      fetch: io.fetch,
      stdin: io.stdin,
    });
    const text = formatReport(report, format, format === "terminal" && io.color && !values.output);
    if (values.output) writeFileSync(values.output, `${text}\n`);
    else io.stdout(text);
    return 0;
  } catch (error) {
    io.stderr(`botlens: ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }
}
