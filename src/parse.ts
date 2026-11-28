export interface LogEntry {
  ip?: string;
  /** Epoch milliseconds. */
  time?: number;
  path: string;
  status?: number;
  bytes: number;
  userAgent: string;
  /** Referer header; undefined when the log format has no referrer field. "" when present but empty or "-". */
  referrer?: string;
}

// Combined and common log formats (Nginx, Apache, most CDNs' "combined" output).
const COMBINED = /^(\S+) \S+ \S+ \[([^\]]+)\] "(?:[A-Z]+ )?(\S+)(?: [^"]*)?" (\d{3}|-) (\d+|-)(?: "((?:[^"\\]|\\.)*)" "((?:[^"\\]|\\.)*)")?/;

const MONTHS: Record<string, number> = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

/** "10/Oct/2026:13:55:36 +0000" */
export function parseClfTime(text: string): number | undefined {
  const m = /^(\d{2})\/(\w{3})\/(\d{4}):(\d{2}):(\d{2}):(\d{2})(?: ([+-])(\d{2})(\d{2}))?/.exec(text);
  if (!m) return undefined;
  const month = MONTHS[m[2]!.toLowerCase()];
  if (month === undefined) return undefined;
  const utc = Date.UTC(Number(m[3]), month, Number(m[1]), Number(m[4]), Number(m[5]), Number(m[6]));
  const offset = m[7] ? (m[7] === "-" ? -1 : 1) * (Number(m[8]) * 60 + Number(m[9])) * 60_000 : 0;
  return utc - offset;
}

/** Seconds, milliseconds, microseconds or nanoseconds since the epoch, or a date string. */
export function parseAnyTime(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    if (value < 1e11) return value * 1000;
    if (value < 1e14) return value;
    if (value < 1e17) return value / 1000;
    return value / 1e6;
  }
  if (typeof value === "string" && value) {
    if (/^\d+(\.\d+)?$/.test(value)) return parseAnyTime(Number(value));
    const clf = parseClfTime(value);
    if (clf !== undefined) return clf;
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? undefined : parsed;
  }
  return undefined;
}

const KEYS = {
  ip: ["clientip", "client_ip", "remote_addr", "remoteaddr", "remote_ip", "ip", "client.ip", "c-ip", "clientaddress"],
  userAgent: ["useragent", "user_agent", "http_user_agent", "clientrequestuseragent", "ua", "request.headers.user-agent", "cs(user-agent)"],
  path: ["clientrequesturi", "request_uri", "requesturi", "path", "clientrequestpath", "uri", "url", "request.path", "request.url", "cs-uri-stem"],
  status: ["edgeresponsestatus", "status", "statuscode", "status_code", "response.status", "originresponsestatus", "sc-status"],
  bytes: ["edgeresponsebytes", "body_bytes_sent", "bytes_sent", "bytes", "responsesize", "response_size", "size", "response.bytes", "sc-bytes"],
  time: ["edgestarttimestamp", "timestamp", "@timestamp", "time", "time_local", "datetime", "date"],
  referrer: ["clientrequestreferer", "referer", "referrer", "http_referer", "request.headers.referer", "cs(referer)"],
};

/** Flatten nested JSON into lowercase dotted paths plus bare leaf names (first occurrence wins). */
function flatten(value: unknown, prefix: string, out: Map<string, unknown>): void {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const [k, v] of Object.entries(value)) flatten(v, prefix ? `${prefix}.${k.toLowerCase()}` : k.toLowerCase(), out);
    return;
  }
  if (!out.has(prefix)) out.set(prefix, value);
  const leaf = prefix.slice(prefix.lastIndexOf(".") + 1);
  if (!out.has(leaf)) out.set(leaf, value);
}

function pick(map: Map<string, unknown>, keys: string[]): unknown {
  for (const k of keys) {
    const v = map.get(k);
    if (v !== undefined && v !== null && v !== "") return v;
  }
  return undefined;
}

function toPath(raw: string): string {
  if (/^https?:\/\//i.test(raw)) {
    try {
      const url = new URL(raw);
      return url.pathname + url.search;
    } catch {
      return raw;
    }
  }
  return raw.startsWith("/") ? raw : `/${raw}`;
}

function parseJsonLine(line: string): LogEntry | undefined {
  let data: unknown;
  try {
    data = JSON.parse(line);
  } catch {
    return undefined;
  }
  const map = new Map<string, unknown>();
  flatten(data, "", map);
  const rawPath = pick(map, KEYS.path);
  if (typeof rawPath !== "string") return undefined;
  const ua = pick(map, KEYS.userAgent);
  const ip = pick(map, KEYS.ip);
  const status = Number(pick(map, KEYS.status));
  const bytes = Number(pick(map, KEYS.bytes));
  const hasReferrerField = KEYS.referrer.some((k) => map.has(k));
  const referrer = pick(map, KEYS.referrer);
  return {
    referrer: hasReferrerField ? (typeof referrer === "string" && referrer !== "-" ? referrer : "") : undefined,
    ip: typeof ip === "string" ? ip.split(",")[0]!.trim() : undefined,
    time: parseAnyTime(pick(map, KEYS.time)),
    path: toPath(rawPath),
    status: Number.isFinite(status) && status > 0 ? status : undefined,
    bytes: Number.isFinite(bytes) && bytes > 0 ? bytes : 0,
    userAgent: Array.isArray(ua) ? ua.join(" ") : typeof ua === "string" ? ua : "",
  };
}

/** Parse one access-log line in combined/common format or JSON. Returns undefined for anything else. */
export function parseLine(line: string): LogEntry | undefined {
  const trimmed = line.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith("{")) return parseJsonLine(trimmed);
  const m = COMBINED.exec(trimmed);
  if (!m) return undefined;
  return {
    ip: m[1],
    time: parseClfTime(m[2]!),
    path: toPath(m[3]!),
    status: m[4] === "-" ? undefined : Number(m[4]),
    bytes: m[5] === "-" ? 0 : Number(m[5]),
    userAgent: (m[7] ?? "").replace(/\\(.)/g, "$1"),
    referrer: m[6] === undefined ? undefined : m[6] === "-" ? "" : m[6].replace(/\\(.)/g, "$1"),
  };
}
