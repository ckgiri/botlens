import type { Report } from "./analyze.js";
import { PURPOSE_LABEL } from "./bots.js";

export type OutputFormat = "terminal" | "markdown" | "json";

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

function verifiedCell(b: Report["bots"][number], verified: boolean): string {
  const v = b.verification;
  if (!verified) return "–";
  const checked = v.verified + v.spoofed;
  if (!checked) return "can't verify";
  const parts = [`✓ ${pct(v.verified, checked)}`];
  if (v.spoofed) parts.push(`✗ ${num(v.spoofed)} fake`);
  return parts.join(" ");
}

function rows(report: Report): string[][] {
  const robots = Boolean(report.robots);
  return report.bots.map((b) => [
    b.name,
    b.operator,
    PURPOSE_LABEL[b.purpose],
    num(b.requests),
    formatBytes(b.bytes),
    pct(b.clientErrors + b.serverErrors, b.requests),
    verifiedCell(b, report.verified),
    ...(robots ? [b.policy ?? ""] : []),
  ]);
}

function headers(report: Report): string[] {
  return ["Bot", "Operator", "Purpose", "Requests", "Bandwidth", "Errors", "Verified", ...(report.robots ? ["robots.txt"] : [])];
}

function summary(report: Report): string {
  const range = report.from !== undefined ? ` · ${day(report.from)} → ${day(report.to)}` : "";
  return `${num(report.lines)} lines${range}`;
}

function table(lines: string[][], right: Set<number>): string[] {
  const widths = lines[0]!.map((_, c) => Math.max(...lines.map((r) => [...(r[c] ?? "")].length)));
  return lines.map((r) => r.map((cell, c) => (right.has(c) ? cell.padStart(widths[c]!) : cell.padEnd(widths[c]!))).join("  ").trimEnd());
}

function terminal(report: Report, color: boolean): string {
  const paint = (code: number) => (t: string) => (color ? `\x1b[${code}m${t}\x1b[0m` : t);
  const bold = paint(1);
  const dim = paint(2);
  const yellow = paint(33);
  const out: string[] = [];
  out.push(`${bold("botlens")} ${dim("·")} ${summary(report)}`, "");
  out.push(
    `AI crawlers: ${bold(num(report.ai.requests))} requests (${pct(report.ai.requests, report.requests)}) · ${bold(formatBytes(report.ai.bytes))} (${pct(report.ai.bytes, report.bytes)} of bandwidth)`,
  );
  if (report.bots.length) {
    const [head, ...body] = table([headers(report), ...rows(report)], new Set([3, 4, 5]));
    out.push("", `  ${bold(head!)}`, ...body.map((l) => `  ${l}`));
  }
  if (report.sections.length && report.ai.requests) {
    out.push("", bold("Most-crawled sections"));
    const lines = table(
      report.sections.map((s) => [s.section, `${num(s.requests)} req`, formatBytes(s.bytes), pct(s.bytes, report.ai.bytes || 1)]),
      new Set([1, 2, 3]),
    );
    out.push(...lines.map((l) => `  ${l}`));
  }
  if (report.findings.length) {
    out.push("", bold("Findings"));
    for (const f of report.findings) out.push(`  ${f.level === "warning" ? yellow("⚠") : dim("•")} ${f.message}`);
  }
  if (report.unparsed) out.push("", dim(`${num(report.unparsed)} line(s) weren't access-log entries and were skipped.`));
  return out.join("\n");
}

const cell = (t: string) => t.replace(/\|/g, "\\|");

function markdown(report: Report): string {
  const out: string[] = ["## botlens: AI crawler report", "", summary(report), ""];
  out.push(`**AI crawlers:** ${num(report.ai.requests)} requests (${pct(report.ai.requests, report.requests)}) · ${formatBytes(report.ai.bytes)} (${pct(report.ai.bytes, report.bytes)} of bandwidth)`);
  if (report.bots.length) {
    const h = headers(report);
    out.push("", `| ${h.join(" | ")} |`, `|${h.map((_, i) => ([3, 4, 5].includes(i) ? "---:" : "---")).join("|")}|`);
    for (const r of rows(report)) out.push(`| ${r.map(cell).join(" | ")} |`);
  }
  if (report.sections.length && report.ai.requests) {
    out.push("", "### Most-crawled sections", "", "| Section | Requests | Bandwidth | Share |", "|---|---:|---:|---:|");
    for (const s of report.sections) out.push(`| \`${cell(s.section)}\` | ${num(s.requests)} | ${formatBytes(s.bytes)} | ${pct(s.bytes, report.ai.bytes || 1)} |`);
  }
  if (report.findings.length) out.push("", "### Findings", "", ...report.findings.map((f) => `- ${f.level === "warning" ? "⚠️ " : ""}${f.message}`));
  return out.join("\n");
}

export function formatReport(report: Report, format: OutputFormat = "terminal", color = false): string {
  if (format === "json") return JSON.stringify(report, null, 2);
  return format === "markdown" ? markdown(report) : terminal(report, color);
}
