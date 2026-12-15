import { readFileSync, statSync } from "node:fs";
import { Reader, type CountryResponse } from "mmdb-lib";
import { normalizeCountry } from "@/lib/jurisdiction";
import { clientIpOf } from "./ratelimit";

/**
 * Country of a request, for the rules that depend on where a member is (src/lib/jurisdiction.ts). Two sources, either is enough:
 * - GEOIP_COUNTRY_HEADER: a header the reverse proxy sets itself (nginx geoip2 module, Cloudflare's CF-IPCountry…). Only read
 *   when configured, since a client could otherwise send it;
 * - GEOIP_DB: a country database in MaxMind format (.mmdb: DB-IP "IP to Country Lite", free under CC BY 4.0, or MaxMind
 *   GeoLite2 Country), looked up with the client address. deploy/geoip-update.sh downloads it; the file is re-read when it changes.
 * Neither configured, a private address or an address the database doesn't know: null (the strict, French rules then apply).
 */
const RELOAD_CHECK_MS = 60 * 60 * 1000;
let db: { path: string; mtimeMs: number; checkedAt: number; reader: Reader<CountryResponse> } | null = null;

function reader(): Reader<CountryResponse> | null {
  const path = process.env.GEOIP_DB?.trim();
  if (!path) return null;
  const now = Date.now();
  if (db && db.path === path && now - db.checkedAt < RELOAD_CHECK_MS) return db.reader;
  try {
    const { mtimeMs } = statSync(path);
    if (db && db.path === path && db.mtimeMs === mtimeMs) {
      db.checkedAt = now;
      return db.reader;
    }
    db = { path, mtimeMs, checkedAt: now, reader: new Reader<CountryResponse>(readFileSync(path)) };
    return db.reader;
  } catch (e) {
    // A missing or broken file must never stop a sign-in: keep the previous database if there is one.
    console.error("[geoip]", (e as Error).message);
    if (db) db.checkedAt = now;
    return db?.reader ?? null;
  }
}

/** Country of an address from the database (null when unknown or when there is no database). */
export function countryOfIp(ip: string): string | null {
  const r = reader();
  if (!r || !ip || ip === "local") return null;
  try {
    const rec = r.get(ip.split("%")[0]);
    return normalizeCountry(rec?.country?.iso_code ?? rec?.registered_country?.iso_code);
  } catch {
    return null; // not an IP address
  }
}

/** Country of a request: the proxy's header when one is configured, otherwise the database lookup of `ip`. */
export function countryOf(req: Request, ip: string): string | null {
  return countryOfHeaders(req.headers, ip);
}

/** Same, from the request headers (server components and route handlers, through next/headers). */
export function countryOfHeaders(h: Pick<Headers, "get">, ip = clientIpOf(h)): string | null {
  const header = process.env.GEOIP_COUNTRY_HEADER?.trim();
  if (header) {
    const fromProxy = normalizeCountry(h.get(header));
    if (fromProxy) return fromProxy;
  }
  return countryOfIp(ip);
}

/** Tests: forget the loaded database. */
export const resetGeoCache = () => { db = null; };
