import type { Report } from "./analyze.js";
import { PURPOSE_LABEL } from "./bots.js";

export type OutputFormat = "terminal" | "markdown" | "json" | "csv";

const num = (n: number) => n.toLocaleString("en-US");
const pct = (part: number, whole: number) => (whole ? `${((part / whole) * 100).toFixed(1)}%` : "0%");

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`;
}

const day = (ms?: number) => (ms === undefined ? "" : new Date(ms).toISOString().slice(0, 10));
type BotRow = Report["bots"][number];

function verifiedCell(b: BotRow, verified: boolean): string {
  const v = b.verification;
  if (!verified) return "–";
  const checked = v.verified + v.spoofed;
  if (!checked) return "can't verify";
  const parts = [`✓ ${pct(v.verified, checked)}`];
  if (v.spoofed) parts.push(`✗ ${num(v.spoofed)} fake`);
  return parts.join(" ");
}

function changeCell(report: Report, name: string): string {
  const c = report.compare?.bots.find((b) => b.name === name);
  if (!c) return "–";
  if (c.change === null) return c.current > 0 ? "new" : "–";
  const p = Math.round(c.change * 100);
  return `${p > 0 ? "+" : ""}${p}%`;
}

interface Table {
  head: string[];
  rows: string[][];
  /** Right-aligned column indexes. */
  right: Set<number>;
}

function botTable(report: Report): Table {
  const head = ["Bot", "Operator", "Purpose", "Requests", "Bandwidth", "Errors", "Verified"];
  const right = new Set([3, 4, 5]);
  if (report.compare) {
    right.add(head.length);
    head.push(`vs prev ${report.compare.days}d`);
  }
  if (report.robots) head.push("robots.txt");
  const rows = report.bots.map((b) => [
    b.name,
    b.operator,
    PURPOSE_LABEL[b.purpose],
    num(b.requests),
    formatBytes(b.bytes),
    pct(b.clientErrors + b.serverErrors, b.requests),
    verifiedCell(b, report.verified),
    ...(report.compare ? [changeCell(report, b.name)] : []),
    ...(report.robots ? [b.policy ?? ""] : []),
  ]);
  return { head, rows, right };
}

function returnTable(report: Report): Table {
  return {
    head: ["Operator", "AI crawls", "Visitors sent", "Crawls per visit"],
    right: new Set([1, 2, 3]),
    rows: report.operators.map((o) => [
      o.operator,
      num(o.crawled),
      num(o.visits),
      o.crawlsPerVisit === null ? (o.crawled ? "no visits" : "–") : o.crawled ? num(Math.max(1, Math.round(o.crawlsPerVisit))) : "–",
    ]),
  };
}

const showReturn = (report: Report) => report.operators.length > 0 && (report.hasReferrers || report.referrals.length > 0);

function align(t: Table): string[] {
  const all = [t.head, ...t.rows];
  const widths = t.head.map((_, c) => Math.max(...all.map((r) => [...(r[c] ?? "")].length)));
  return all.map((r) => r.map((cell, c) => (t.right.has(c) ? cell.padStart(widths[c]!) : cell.padEnd(widths[c]!))).join("  ").trimEnd());
}

function summary(report: Report): string {
  const range = report.from !== undefined ? ` · ${day(report.from)} → ${day(report.to)}` : "";
  return `${num(report.lines)} lines${range}`;
}

const sources = (report: Report) => report.referrals.map((r) => `${r.product} ${num(r.visits)}`).join(" · ");

function terminal(report: Report, color: boolean): string {
  const paint = (code: number) => (t: string) => (color ? `\x1b[${code}m${t}\x1b[0m` : t);
  const bold = paint(1);
  const dim = paint(2);
  const yellow = paint(33);
  const out: string[] = [];
  const section = (title: string, t: Table) => {
    const [head, ...body] = align(t);
    out.push("", bold(title), `  ${dim(head!)}`, ...body.map((l) => `  ${l}`));
  };

  out.push(`${bold("botlens")} ${dim("·")} ${summary(report)}`, "");
  out.push(`AI crawlers: ${bold(num(report.ai.requests))} requests (${pct(report.ai.requests, report.requests)}) · ${bold(formatBytes(report.ai.bytes))} (${pct(report.ai.bytes, report.bytes)} of bandwidth)`);
  if (report.bots.length) section("Crawlers", botTable(report));
  if (showReturn(report)) {
    section("Traffic sent back", returnTable(report));
    if (report.referrals.length) out.push(dim(`  Visits from: ${sources(report)}`));
  }
  if (report.sections.length && report.ai.requests) {
    section("Most-crawled sections", {
      head: ["Section", "Requests", "Bandwidth", "Share"],
      right: new Set([1, 2, 3]),
      rows: report.sections.map((s) => [s.section, num(s.requests), formatBytes(s.bytes), pct(s.bytes, report.ai.bytes || 1)]),
    });
  }
  if (report.findings.length) {
    out.push("", bold("Findings"));
    for (const f of report.findings) out.push(`  ${f.level === "warning" ? yellow("⚠") : dim("•")} ${f.message}`);
  }
  if (report.unparsed) out.push("", dim(`${num(report.unparsed)} line(s) weren't access-log entries and were skipped.`));
  return out.join("\n");
}

const mdCell = (t: string) => t.replace(/\|/g, "\\|");

function mdTable(t: Table): string[] {
  return [`| ${t.head.map(mdCell).join(" | ")} |`, `|${t.head.map((_, i) => (t.right.has(i) ? "---:" : "---")).join("|")}|`, ...t.rows.map((r) => `| ${r.map(mdCell).join(" | ")} |`)];
}

function markdown(report: Report): string {
  const out: string[] = ["## botlens: AI crawler report", "", summary(report), ""];
  out.push(`**AI crawlers:** ${num(report.ai.requests)} requests (${pct(report.ai.requests, report.requests)}) · ${formatBytes(report.ai.bytes)} (${pct(report.ai.bytes, report.bytes)} of bandwidth)`);
  if (report.bots.length) out.push("", "### Crawlers", "", ...mdTable(botTable(report)));
  if (showReturn(report)) {
    out.push("", "### Traffic sent back", "", ...mdTable(returnTable(report)));
    if (report.referrals.length) out.push("", `Visits from: ${sources(report)}`);
  }
  if (report.sections.length && report.ai.requests) {
    out.push("", "### Most-crawled sections", "", "| Section | Requests | Bandwidth | Share |", "|---|---:|---:|---:|");
    for (const s of report.sections) out.push(`| \`${mdCell(s.section)}\` | ${num(s.requests)} | ${formatBytes(s.bytes)} | ${pct(s.bytes, report.ai.bytes || 1)} |`);
  }
  if (report.findings.length) out.push("", "### Findings", "", ...report.findings.map((f) => `- ${f.level === "warning" ? "⚠️ " : ""}${f.message}`));
  return out.join("\n");
}

const csvCell = (v: string | number | undefined) => {
  const s = v === undefined ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** One row per crawler, raw numbers, for spreadsheets. */
function csv(report: Report): string {
  const head = ["bot", "operator", "purpose", "requests", "bytes", "client_errors", "server_errors", "unique_paths", "unique_ips", "verified", "fake", "unverified", "unchecked", "robots_policy", "disallowed_requests", "first_seen", "last_seen"];
  if (report.compare) head.push(`previous_${report.compare.days}d`, `last_${report.compare.days}d`);
  const lines = [head.join(",")];
  for (const b of report.bots) {
    const c = report.compare?.bots.find((x) => x.name === b.name);
    const row = [b.name, b.operator, b.purpose, b.requests, b.bytes, b.clientErrors, b.serverErrors, b.uniquePaths, b.uniqueIps, b.verification.verified, b.verification.spoofed, b.verification.unverified, b.verification.unchecked, b.policy, b.disallowedRequests, b.first === undefined ? undefined : new Date(b.first).toISOString(), b.last === undefined ? undefined : new Date(b.last).toISOString()];
    if (report.compare) row.push(c?.previous ?? 0, c?.current ?? 0);
    lines.push(row.map(csvCell).join(","));
  }
  return lines.join("\n");
}

export function formatReport(report: Report, format: OutputFormat = "terminal", color = false): string {
  if (format === "json") return JSON.stringify(report, null, 2);
  if (format === "csv") return csv(report);
  return format === "markdown" ? markdown(report) : terminal(report, color);
}
