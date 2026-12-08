import type { MarketCase } from "../types";

/** Screens of the saleroom demo, kept in the URL hash so the browser's back button works. */
export type Route = { v: "catalogue" } | { v: "lot"; slug: string } | { v: "collection"; slug: string | null } | { v: "pv" };

export function parseRoute(hash: string): Route {
  const [a, b] = hash.replace(/^#\/?/, "").split("/");
  if (a === "lot" && b) return { v: "lot", slug: decodeURIComponent(b) };
  if (a === "collection") return { v: "collection", slug: b ? decodeURIComponent(b) : null };
  if (a === "pv") return { v: "pv" };
  return { v: "catalogue" };
}

export function hrefOf(r: Route) {
  if (r.v === "lot") return `#/lot/${encodeURIComponent(r.slug)}`;
  if (r.v === "collection") return r.slug ? `#/collection/${encodeURIComponent(r.slug)}` : "#/collection";
  if (r.v === "pv") return "#/pv";
  return "#/catalogue";
}

/** Plates are numbered in Roman numerals, as in a printed catalogue. */
export function roman(n: number) {
  const map: [number, string][] = [[1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"], [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]];
  let out = "";
  for (const [v, s] of map) while (n >= v) { out += s; n -= v; }
  return out;
}

/** Demo creators are prefixed "[Bot]" in the seed: a catalogue names the artist only. */
export const artist = (name: string) => name.replace(/^\[Bot\]\s*/, "");

const ORDINALS = ["Première", "Deuxième", "Troisième", "Quatrième", "Cinquième", "Sixième", "Septième", "Huitième", "Neuvième", "Dixième"];
export const ordinal = (i: number) => ORDINALS[i] ?? `${i + 1}ᵉ`;

/** The bidder's paddle number, stable for a username. */
export function paddle(username: string) {
  let h = 7;
  for (const c of username) h = (h * 31 + c.charCodeAt(0)) % 9000;
  return String(h + 1000);
}

/** Odds read as a catalogue estimate: 0.04 → "1 sur 25". */
export function chance(rate: number) {
  if (rate <= 0) return "—";
  const n = 1 / rate;
  return n < 1.05 ? "certaine" : `1 sur ${n < 10 ? n.toLocaleString("fr-FR", { maximumFractionDigits: 1 }) : Math.round(n).toLocaleString("fr-FR")}`;
}

/** The catalogue order: lots grouped by artist (one session each), then by name. Lot numbers follow that order. */
export function catalogueOrder(cases: MarketCase[]) {
  const sorted = [...cases].sort((a, b) => artist(a.creator.displayName).localeCompare(artist(b.creator.displayName), "fr") || a.name.localeCompare(b.name, "fr"));
  const sessions: { handle: string; name: string; lots: { lot: number; c: MarketCase }[] }[] = [];
  sorted.forEach((c, i) => {
    let s = sessions.find((x) => x.handle === c.creator.handle);
    if (!s) sessions.push(s = { handle: c.creator.handle, name: artist(c.creator.displayName), lots: [] });
    s.lots.push({ lot: i + 1, c });
  });
  return { sorted, sessions, lotOf: new Map(sorted.map((c, i) => [c.slug, i + 1])) };
}

const day = new Intl.DateTimeFormat("fr-FR", { weekday: "long", day: "numeric", month: "long" });
/** "MERCREDI 22 OCTOBRE", the date of today's session. */
export const today = () => day.format(new Date()).toUpperCase();
/** Sale number, from the date: 22 October → 2210. */
export const saleNo = () => { const d = new Date(); return `${String(d.getDate()).padStart(2, "0")}${String(d.getMonth() + 1).padStart(2, "0")}`; };

/** Seed case names read "Series — Edition": a catalogue line uses a comma, not a dash. */
export const lotName = (name: string) => name.replace(/\s+[—–-]\s+/g, ", ");
/** What a duplicate brings: "Double, 3 jetons de vacation". */
/** A duplicate: with the shards its draw credited, or just « Double » when it credited none (flag shardsOnDecraftOnly: never « 0 jeton »). */
export const double = (n: number) => (n > 0 ? `Double, ${n} ${n > 1 ? "jetons" : "jeton"} de vacation` : "Double");
