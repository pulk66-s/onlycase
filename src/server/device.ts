import { ipBucket } from "./ratelimit";

/**
 * The approximate device of a sign-in (flag loginAlerts, src/server/login-alerts.ts), read from what the connection log
 * already keeps: the browser family and the operating system (from the User-Agent, without versions, so an update is not
 * a new device) and the network the address belongs to.
 *
 * Network: an IPv6 address counts as its /64 (what an ISP hands each subscriber, as for the rate-limit keys, `ipBucket`),
 * an IPv4 address as its /24. A whole IPv4 address would be too fine: home boxes and mobile networks renumber often
 * (a DHCP lease, a carrier-grade NAT pool), and each renumbering would email the member for nothing; the /24 still tells
 * one provider's neighbourhood from another, and an attacker elsewhere still lands in a new one.
 */
export type Device = { browser: string | null; os: string | null; network: string };

/** Browser family, most specific first (Edge, Opera and Samsung Internet also say "Chrome"; Chrome also says "Safari"). */
const BROWSERS: [string[], string][] = [
  [["Edg/", "Edge/", "EdgA/", "EdgiOS/"], "Edge"],
  [["OPR/", "Opera"], "Opera"],
  [["SamsungBrowser/"], "Samsung Internet"],
  [["Firefox/", "FxiOS/"], "Firefox"],
  [["Chrome/", "CriOS/", "Chromium/"], "Chrome"],
];

/** Operating system, iOS before macOS (an iPhone says "like Mac OS X") and Android before Linux. */
const SYSTEMS: [string[], string][] = [
  [["Windows"], "Windows"],
  [["iPhone", "iPad", "iPod"], "iOS"],
  [["Android"], "Android"],
  [["CrOS"], "ChromeOS"],
  [["Macintosh", "Mac OS X"], "macOS"],
  [["Linux"], "Linux"],
];

const first = (ua: string, table: [string[], string][]) => table.find(([marks]) => marks.some((m) => ua.includes(m)))?.[1] ?? null;

export function browserFamily(ua: string | null | undefined): string | null {
  if (!ua) return null;
  return first(ua, BROWSERS) ?? (ua.includes("Safari/") && ua.includes("Version/") ? "Safari" : null);
}

export const osFamily = (ua: string | null | undefined): string | null => (ua ? first(ua, SYSTEMS) : null);

/** The network of an address: IPv6 /64, IPv4 /24 (`a.b.c.0/24`); anything else ("local", malformed) as it is. */
export function deviceNetwork(ip: string): string {
  const bucket = ipBucket(ip);
  const v4 = bucket.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  return v4 && v4.slice(1).every((b) => Number(b) <= 255) ? `${v4[1]}.${v4[2]}.${v4[3]}.0/24` : bucket;
}

export const deviceOf = (userAgent: string | null | undefined, ip: string): Device => ({ browser: browserFamily(userAgent), os: osFamily(userAgent), network: deviceNetwork(ip) });

/** Two sign-ins come from the same device when these keys are equal. */
export const deviceKey = (d: Device) => `${d.browser ?? "?"}|${d.os ?? "?"}|${d.network}`;
