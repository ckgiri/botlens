import { BOTS, PURPOSE_LABEL, ROBOTS_ONLY, type Bot, type Purpose } from "./bots.js";

export interface RobotsRule {
  allow: boolean;
  pattern: string;
}

export interface RobotsGroup {
  agents: string[];
  rules: RobotsRule[];
}

export type Policy = "allowed" | "partial" | "blocked";

export interface Finding {
  level: "warning" | "info";
  message: string;
}

/** Parse robots.txt into groups (RFC 9309). Consecutive User-agent lines share a group. */
export function parseRobots(text: string): RobotsGroup[] {
  const groups: RobotsGroup[] = [];
  let current: RobotsGroup | undefined;
  let lastWasAgent = false;
  for (const rawLine of text.replace(/^﻿/, "").split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1]!.toLowerCase();
    const value = m[2]!.trim();
    if (key === "user-agent") {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.split("/")[0]!.trim().toLowerCase());
      lastWasAgent = true;
    } else if ((key === "allow" || key === "disallow") && current) {
      if (value) current.rules.push({ allow: key === "allow", pattern: value });
      lastWasAgent = false;
    } else {
      lastWasAgent = false;
    }
  }
  return groups;
}

/** Rules for a product token: every group naming it, or the "*" groups when none does. */
export function rulesFor(groups: RobotsGroup[], token: string): RobotsRule[] {
  const t = token.toLowerCase();
  const named = groups.filter((g) => g.agents.includes(t));
  return (named.length ? named : groups.filter((g) => g.agents.includes("*"))).flatMap((g) => g.rules);
}

function toRegex(pattern: string): RegExp {
  const anchored = pattern.endsWith("$");
  const body = (anchored ? pattern.slice(0, -1) : pattern).replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${body}${anchored ? "$" : ""}`);
}

/** Longest matching rule wins; Allow wins a tie; no match means allowed. */
export function isAllowed(groups: RobotsGroup[], token: string, path: string): boolean {
  let best: RobotsRule | undefined;
  for (const rule of rulesFor(groups, token)) {
    if (!toRegex(rule.pattern).test(path)) continue;
    if (!best || rule.pattern.length > best.pattern.length || (rule.pattern.length === best.pattern.length && rule.allow)) best = rule;
  }
  return best ? best.allow : true;
}

export function policyFor(groups: RobotsGroup[], token: string): Policy {
  if (!isAllowed(groups, token, "/")) return "blocked";
  return rulesFor(groups, token).some((r) => !r.allow) ? "partial" : "allowed";
}

const list = (names: string[]) => (names.length <= 3 ? names.join(", ") : `${names.slice(0, 3).join(", ")} and ${names.length - 3} more`);

/** Advice about an AI crawler policy. */
export function checkRobots(groups: RobotsGroup[] | undefined): Finding[] {
  if (!groups) return [{ level: "info", message: "No robots.txt found: every crawler, including AI training bots, may crawl everything." }];
  const findings: Finding[] = [];
  const all = [...BOTS, ...ROBOTS_ONLY];
  const policy = (b: Bot) => policyFor(groups, b.name);

  const wildcardBlocked = groups.some((g) => g.agents.includes("*")) && !isAllowed(groups, "*", "/");
  if (wildcardBlocked) findings.push({ level: "warning", message: 'User-agent: * is disallowed from "/": this blocks every crawler without its own group, including Google and Bing.' });

  for (const bot of BOTS.filter((b) => b.purpose === "search" && policy(b) === "blocked")) {
    const trainer = all.find((b) => b.operator === bot.operator && b.purpose === "training");
    const alternative = trainer ? ` If you only want to stop AI training, block ${trainer.name} and allow ${bot.name}.` : "";
    findings.push({ level: "warning", message: `${bot.name} is blocked${bot.note ? ` (it ${bot.note})` : ""}, so ${bot.operator}'s AI answers can't cite your pages.${alternative}` });
  }

  const training = all.filter((b) => b.purpose === "training");
  const blocked = training.filter((b) => policy(b) === "blocked").map((b) => b.name);
  // Robots-only tokens get their own tip below, so they're left out of this list.
  const open = BOTS.filter((b) => b.purpose === "training" && policy(b) !== "blocked").map((b) => b.name);
  if (blocked.length && open.length) {
    findings.push({ level: "warning", message: `Inconsistent training policy: ${list(blocked)} ${blocked.length === 1 ? "is" : "are"} blocked, but ${list(open)} can still collect training data.` });
  }
  for (const bot of ROBOTS_ONLY) {
    if (blocked.length && policy(bot) !== "blocked") {
      findings.push({ level: "info", message: `Add "User-agent: ${bot.name}" / "Disallow: /" — it ${bot.note}.` });
    }
  }
  return findings;
}

/** A purpose's policy across its bots: "mixed" when some are blocked and others aren't. */
export type PurposePolicy = Policy | "mixed";

export interface RobotsAnalysis {
  /** False when there was no robots.txt (every bot is then allowed). */
  found: boolean;
  /** Every AI crawler and robots.txt-only token, with its policy. */
  bots: Array<{ name: string; operator: string; purpose: Purpose; policy: Policy; robotsOnly: boolean }>;
  purposes: Record<Purpose, PurposePolicy>;
  findings: Finding[];
}

/** Check robots.txt text (or undefined for a missing file): each AI bot's policy, per purpose, and advice. */
export function analyzeRobots(text: string | undefined): RobotsAnalysis {
  const groups = text === undefined ? undefined : parseRobots(text);
  const bots = [...BOTS.map((b) => ({ b, robotsOnly: false })), ...ROBOTS_ONLY.map((b) => ({ b, robotsOnly: true }))].map(({ b, robotsOnly }) => ({
    name: b.name,
    operator: b.operator,
    purpose: b.purpose,
    policy: groups ? policyFor(groups, b.name) : ("allowed" as Policy),
    robotsOnly,
  }));
  const purposes = {} as Record<Purpose, PurposePolicy>;
  for (const purpose of ["training", "search", "user", "other"] as Purpose[]) {
    const seen = new Set(bots.filter((b) => b.purpose === purpose).map((b) => b.policy));
    purposes[purpose] = seen.size === 1 ? [...seen][0]! : seen.has("blocked") || seen.has("partial") ? "mixed" : "allowed";
  }
  return { found: groups !== undefined, bots, purposes, findings: checkRobots(groups) };
}

export interface GenerateOptions {
  block: Purpose[];
}

/** A robots.txt section blocking the chosen purposes. Everything else stays allowed by default. */
export function generateRobots({ block }: GenerateOptions): string {
  const purposes: Purpose[] = ["training", "search", "user", "other"];
  const blockedBots = [...BOTS, ...ROBOTS_ONLY].filter((b) => block.includes(b.purpose));
  const allowed = purposes.filter((p) => !block.includes(p)).map((p) => PURPOSE_LABEL[p]);
  const lines = [
    "# AI crawler policy, generated by botlens",
    `# Blocked: ${block.map((p) => PURPOSE_LABEL[p]).join(", ") || "nothing"}${allowed.length ? ` · Allowed: ${allowed.join(", ")}` : ""}`,
  ];
  if (blockedBots.length) {
    lines.push(...blockedBots.map((b) => `User-agent: ${b.name}`), "Disallow: /");
  }
  return `${lines.join("\n")}\n`;
}
