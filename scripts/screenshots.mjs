// Regenerate the README screenshots from real botlens output.
// Usage: npm run build && node scripts/screenshots.mjs   (needs network for --verify)
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const docs = join(root, "docs");
const work = mkdtempSync(join(tmpdir(), "botlens-shots-"));

// ---------- demo data (IPs for OpenAI and Perplexity come from their published ranges) ----------
const UA = {
  gpt: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; GPTBot/1.2; +https://openai.com/gptbot",
  oai: "Mozilla/5.0 (compatible; OAI-SearchBot/1.0; +https://openai.com/searchbot)",
  claude: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)",
  perplexity: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot)",
  bytespider: "Mozilla/5.0 (Linux; Android 5.0) AppleWebKit/537.36 (KHTML, like Gecko) Mobile Safari/537.36 (compatible; Bytespider; spider-feedback@bytedance.com)",
  meta: "meta-externalagent/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)",
  chrome: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
  google: "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
};
let seed = 7;
const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const pick = (arr) => arr[Math.floor(rand() * arr.length)];
const lines = [];
const add = (n, ip, ua, paths, size, status = 200, referrer = "-") => {
  for (let i = 0; i < n; i++) {
    const day = String(1 + Math.floor(rand() * 28)).padStart(2, "0");
    const t = `${day}/Nov/2026:${String(Math.floor(rand() * 24)).padStart(2, "0")}:${String(Math.floor(rand() * 60)).padStart(2, "0")}:00 +0000`;
    const st = typeof status === "function" ? status() : status;
    lines.push(`${typeof ip === "function" ? ip() : ip} - - [${t}] "GET ${pick(paths)} HTTP/1.1" ${st} ${Math.round(size * (0.6 + rand() * 0.8))} "${referrer}" "${ua}"`);
  }
};
const visitor = () => `81.${Math.floor(rand() * 200)}.${Math.floor(rand() * 250)}.${Math.floor(rand() * 250)}`;
const blog = Array.from({ length: 40 }, (_, i) => `/blog/post-${i + 1}`);
const docsPaths = Array.from({ length: 25 }, (_, i) => `/docs/guide-${i + 1}`);
const tags = Array.from({ length: 60 }, (_, i) => `/tag/topic-${i + 1}`);
add(1840, "132.196.86.5", UA.gpt, [...blog, ...tags, ...tags], 24_000);
add(212, () => pick(["45.33.32.156", "185.220.101.4"]), UA.gpt, [...blog, "/private/export"], 30_000);
add(380, "104.210.140.130", UA.oai, [...docsPaths, "/pricing"], 9_000);
add(1210, "160.79.104.10", UA.claude, [...blog, ...tags], 21_000, () => (rand() < 0.08 ? 404 : 200));
add(260, "107.20.236.150", UA.perplexity, [...docsPaths, ...blog], 11_000);
add(940, () => `47.128.${Math.floor(rand() * 40)}.${Math.floor(rand() * 250)}`, UA.bytespider, [...tags, ...blog], 18_000);
add(310, "57.141.0.9", UA.meta, blog, 16_000);
add(5200, visitor, UA.chrome, [...blog, ...docsPaths, "/", "/pricing"], 60_000);
// People arriving from AI answers (by referrer, plus ChatGPT's utm_source tag).
add(300, visitor, UA.chrome, [...docsPaths, "/pricing"], 60_000, 200, "https://chatgpt.com/");
add(40, visitor, UA.chrome, ["/pricing?utm_source=chatgpt.com", "/docs/guide-3?utm_source=chatgpt.com"], 60_000);
add(95, visitor, UA.chrome, docsPaths, 60_000, 200, "https://www.perplexity.ai/");
add(31, visitor, UA.chrome, blog, 60_000, 200, "https://gemini.google.com/");
add(22, visitor, UA.chrome, blog, 60_000, 200, "https://claude.ai/");
add(700, "66.249.66.1", UA.google, [...blog, ...docsPaths], 22_000);
writeFileSync(join(work, "access.log"), `${lines.join("\n")}\n`);
writeFileSync(
  join(work, "robots.txt"),
  // Only the fake GPTBot traffic touches /private, so no real operator is shown breaking a rule.
  ["User-agent: GPTBot", "Disallow: /private", "", "User-agent: CCBot", "Disallow: /", ""].join("\n"),
);

// ---------- run botlens with colors ----------
const cli = join(root, "dist", "cli.js");
const env = { ...process.env, FORCE_COLOR: "1" };
delete env.NO_COLOR; // some shells set it; screenshots need color
const run = (args) => execFileSync(process.execPath, [cli, ...args], { cwd: work, encoding: "utf8", env }).trimEnd();
const capture = (args) => {
  try {
    return run(args);
  } catch (error) {
    if (error.stdout) return String(error.stdout).trimEnd(); // robots check exits 1 when it has warnings
    throw error;
  }
};

// ---------- ANSI → SVG ----------
const COLORS = { fg: "#e6edf3", dim: "#8b949e", yellow: "#e3b341", prompt: "#7ee787", bg: "#0d1117", bar: "#161b22" };
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function toSvg(command, output, title) {
  const rows = [`\u0000$ ${command}`, "", ...output.split("\n")];
  const visible = (s) => s.replace(/\x1b\[[0-9;]*m/g, "").replace(/^\u0000/, "");
  const charW = 8.43;
  const lineH = 20;
  const padX = 20;
  const top = 52;
  const width = Math.ceil(Math.max(...rows.map((r) => [...visible(r)].length)) * charW + padX * 2);
  const height = top + rows.length * lineH + 18;
  const body = rows
    .map((row, i) => {
      const y = top + i * lineH;
      if (row.startsWith("\u0000")) {
        return `<text x="${padX}" y="${y}"><tspan fill="${COLORS.prompt}">$</tspan><tspan fill="${COLORS.fg}">${esc(row.slice(2))}</tspan></text>`;
      }
      let style = { bold: false, dim: false, yellow: false };
      const spans = [];
      for (const part of row.split(/(\x1b\[[0-9;]*m)/)) {
        const m = /^\x1b\[([0-9;]*)m$/.exec(part);
        if (m) {
          for (const code of m[1].split(";")) {
            if (code === "0" || code === "") style = { bold: false, dim: false, yellow: false };
            if (code === "1") style.bold = true;
            if (code === "2") style.dim = true;
            if (code === "33") style.yellow = true;
          }
          continue;
        }
        if (!part) continue;
        const fill = style.yellow ? COLORS.yellow : style.dim ? COLORS.dim : COLORS.fg;
        spans.push(`<tspan fill="${fill}"${style.bold ? ' font-weight="700"' : ""}>${esc(part)}</tspan>`);
      }
      return `<text x="${padX}" y="${y}">${spans.join("")}</text>`;
    })
    .join("\n    ");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(title)}">
  <rect width="${width}" height="${height}" rx="10" fill="${COLORS.bg}"/>
  <rect width="${width}" height="34" rx="10" fill="${COLORS.bar}"/>
  <rect y="24" width="${width}" height="10" fill="${COLORS.bar}"/>
  <circle cx="20" cy="17" r="6" fill="#ff5f57"/><circle cx="40" cy="17" r="6" fill="#febc2e"/><circle cx="60" cy="17" r="6" fill="#28c840"/>
  <text x="${width / 2}" y="22" text-anchor="middle" fill="${COLORS.dim}" font-family="ui-sans-serif, -apple-system, 'Segoe UI', sans-serif" font-size="12">${esc(title)}</text>
  <g font-family="ui-monospace, 'SF Mono', Menlo, Consolas, 'DejaVu Sans Mono', monospace" font-size="14" xml:space="preserve">
    ${body}
  </g>
</svg>
`;
}

mkdirSync(docs, { recursive: true });
const shots = [
  { file: "report.svg", title: "botlens: AI crawler report", command: "npx botlens access.log --verify --robots robots.txt", args: ["access.log", "--verify", "--robots", "robots.txt"] },
  { file: "robots-check.svg", title: "botlens: robots.txt check", command: "npx botlens robots check https://www.nytimes.com", args: ["robots", "check", "https://www.nytimes.com"] },
  { file: "robots-generate.svg", title: "botlens: generate a policy", command: "npx botlens robots --block training", args: ["robots", "--block", "training"] },
];
for (const shot of shots) {
  const svg = toSvg(shot.command, capture(shot.args), shot.title);
  writeFileSync(join(docs, shot.file), svg);
  console.log(`wrote docs/${shot.file}`);
}
rmSync(work, { recursive: true, force: true });
