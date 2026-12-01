import { matchBotFromUa, type LoadedBotRanges } from "./ranges.js";

/**
 * IP verification for log-derived crawler evidence.
 *
 * A UA match is a *claim*; an IP inside a published range is *evidence*.
 * `bot_verified` is true only on the latter, and a missing range file can
 * never default to true.
 */

export type BotHitVerification = {
  /** Matched UA token, or null when the UA is not a known AI bot. */
  token: string | null;
  family: string | null;
  matched_ua: boolean;
  bot_verified: boolean;
  verification: "ip_in_published_range" | "ua_match_only" | "not_a_known_bot";
  /** Range source URL (declared in the range file or the registry). */
  range_source: string | null;
  range_verified_on: string | null;
  caveat: string;
};

function parseIp(ip: string): bigint | null {
  const trimmed = ip.trim().toLowerCase();
  if (!trimmed) return null;

  if (trimmed.includes(":")) {
    // Expand IPv6, including the :: abbreviation and IPv4-mapped suffix.
    let [head, tail] = trimmed.split("::") as [string, string | undefined];
    const headParts = head ? head.split(":").filter(Boolean) : [];
    const tailParts = tail !== undefined ? tail.split(":").filter(Boolean) : [];
    const missing =
      tail !== undefined ? 8 - headParts.length - tailParts.length : 8 - headParts.length;

    const groups: bigint[] = [];
    for (const part of headParts) groups.push(BigInt(`0x${expandIPv6Group(part)}`));
    if (tail !== undefined) {
      for (let i = 0; i < missing; i++) groups.push(0n);
      for (const part of tailParts) groups.push(BigInt(`0x${expandIPv6Group(part)}`));
    } else {
      for (let i = headParts.length; i < 8; i++) groups.push(0n);
    }
    if (groups.length !== 8) return null;
    return groups.reduce((acc, g) => (acc << 16n) | g, 0n);
  }

  // IPv4
  const parts = trimmed.split(".");
  if (parts.length !== 4) return null;
  let value = 0n;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n > 255) return null;
    value = (value << 8n) | BigInt(n);
  }
  return value;
}

function expandIPv6Group(part: string): string {
  // Handle embedded IPv4 in groups like '1.2.3.4' (IPv4-mapped addresses).
  if (part.includes(".")) {
    const octets = part.split(".");
    if (octets.length !== 4) return "0";
    const hi = (Number(octets[0]) << 8) | Number(octets[1]);
    const lo = (Number(octets[2]) << 8) | Number(octets[3]);
    return hi.toString(16).padStart(4, "0").slice(-4) + lo.toString(16).padStart(4, "0").slice(-4);
  }
  return part.padStart(4, "0");
}

/** IPv6-mapped IPv4 (`::ffff:1.2.3.4`) as a plain IPv4 value, for v4 CIDR checks. */
function ipv6MappedToV4(ip: string): bigint | null {
  const trimmed = ip.trim().toLowerCase();
  const m = trimmed.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  return m ? parseIp(m[1]!) : null;
}

function parseCidr(cidr: string): { network: bigint; bits: number; isV6: boolean } | null {
  const [base, prefixRaw] = cidr.split("/");
  if (!base) return null;
  const isV6 = base.includes(":");
  const maxBits = isV6 ? 128 : 32;
  const prefix = prefixRaw === undefined ? maxBits : Number(prefixRaw);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > maxBits) return null;
  const network = parseIp(base);
  if (network === null) return null;
  return { network, bits: prefix, isV6 };
}

/** True when `ip` falls inside `cidr`. Supports IPv4 and IPv6 (incl. mapped). */
export function ipInCidr(ip: string, cidr: string): boolean {
  const parsed = parseCidr(cidr);
  if (!parsed) return false;

  const ipV6 = parseIp(ip);
  const ipV4 = ip.includes(":") ? ipv6MappedToV4(ip) : ipV6;

  if (parsed.isV6) {
    if (ipV6 === null) return false;
    const shift = BigInt(128 - parsed.bits);
    return ipV6 >> shift === parsed.network >> shift;
  }
  if (ipV4 === null) return false;
  const shift = BigInt(32 - parsed.bits);
  return ipV4 >> shift === parsed.network >> shift;
}

/**
 * Verify one log-derived hit.
 *
 * `ranges` maps family id → loaded ranges. Missing family, empty file, or
 * IP outside every range → `bot_verified: false` with an explicit caveat.
 */
export function verifyBotHit(params: {
  ua: string;
  ip: string;
  ranges: Map<string, LoadedBotRanges>;
}): BotHitVerification {
  const match = matchBotFromUa(params.ua);

  if (!match) {
    return {
      token: null,
      family: null,
      matched_ua: false,
      bot_verified: false,
      verification: "not_a_known_bot",
      range_source: null,
      range_verified_on: null,
      caveat: "user agent does not match a known AI bot",
    };
  }

  const loaded = params.ranges.get(match.family);
  if (!loaded || loaded.cidrs.length === 0) {
    return {
      token: match.token,
      family: match.family,
      matched_ua: true,
      bot_verified: false,
      verification: "ua_match_only",
      range_source: match.rangeSourceUrl,
      range_verified_on: null,
      caveat:
        match.note ??
        `no published range list loaded for ${match.family} — user-agent match only, IP not verified`,
    };
  }

  const inRange = loaded.cidrs.some((cidr) => ipInCidr(params.ip, cidr));
  if (!inRange) {
    return {
      token: match.token,
      family: match.family,
      matched_ua: true,
      bot_verified: false,
      verification: "ua_match_only",
      range_source: loaded.declared_source_url ?? match.rangeSourceUrl,
      range_verified_on: loaded.verified_on,
      caveat: `IP ${params.ip} is outside every published ${match.family} range — user-agent match only, possible spoofing`,
    };
  }

  return {
    token: match.token,
    family: match.family,
    matched_ua: true,
    bot_verified: true,
    verification: "ip_in_published_range",
    range_source: loaded.declared_source_url ?? match.rangeSourceUrl,
    range_verified_on: loaded.verified_on,
    caveat: `IP verified against ${loaded.declared_source_url ?? match.rangeSourceUrl ?? "loaded range file"}`,
  };
}

export { matchBotFromUa };
