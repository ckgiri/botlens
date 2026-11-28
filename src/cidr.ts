export interface Cidr {
  v6: boolean;
  base: bigint;
  bits: number;
}

function parseV4(ip: string): bigint | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let value = 0n;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part) || Number(part) > 255) return null;
    value = (value << 8n) | BigInt(Number(part));
  }
  return value;
}

function parseV6(raw: string): bigint | null {
  let ip = raw.toLowerCase().replace(/%.*$/, "");
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(ip);
  if (v4) {
    const n = parseV4(v4[1]!);
    if (n === null) return null;
    ip = `${ip.slice(0, v4.index)}${(n >> 16n).toString(16)}:${(n & 0xffffn).toString(16)}`;
  }
  const halves = ip.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const fill = 8 - head.length - tail.length;
  if (halves.length === 1 ? fill !== 0 : fill < 1) return null;
  const groups = [...head, ...Array<string>(halves.length === 2 ? fill : 0).fill("0"), ...tail];
  let value = 0n;
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    value = (value << 16n) | BigInt(parseInt(g, 16));
  }
  return value;
}

/** Parse an address; IPv4-mapped IPv6 (::ffff:1.2.3.4) is treated as IPv4. */
export function parseIp(ip: string): { v6: boolean; value: bigint } | null {
  const trimmed = ip.trim().replace(/^\[|\]$/g, "");
  const v4 = parseV4(trimmed);
  if (v4 !== null) return { v6: false, value: v4 };
  const v6 = trimmed.includes(":") ? parseV6(trimmed) : null;
  if (v6 === null) return null;
  if (v6 >> 32n === 0xffffn) return { v6: false, value: v6 & 0xffffffffn };
  return { v6: true, value: v6 };
}

export function parseCidr(cidr: string): Cidr | null {
  const [addr = "", bitsText] = cidr.trim().split("/");
  const ip = parseIp(addr);
  if (!ip) return null;
  const max = ip.v6 ? 128 : 32;
  const bits = bitsText === undefined ? max : Number(bitsText);
  if (!Number.isInteger(bits) || bits < 0 || bits > max) return null;
  const shift = BigInt(max - bits);
  return { v6: ip.v6, base: (ip.value >> shift) << shift, bits };
}

export function inRanges(ip: string, ranges: readonly Cidr[]): boolean {
  const parsed = parseIp(ip);
  if (!parsed) return false;
  return ranges.some((r) => {
    if (r.v6 !== parsed.v6) return false;
    const shift = BigInt((r.v6 ? 128 : 32) - r.bits);
    return (parsed.value >> shift) << shift === r.base;
  });
}
