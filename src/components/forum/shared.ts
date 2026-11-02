"use client";

import { useCallback, useMemo, useSyncExternalStore } from "react";
import type { RecoReason } from "../types";

/** Listing orders: every one of them sorts on real data (recommendations, collection progress, size, price). */
export type Tab = "hot" | "finish" | "top" | "cheap";
export const TABS: { id: Tab; label: string }[] = [
  { id: "hot", label: "populaire" },
  { id: "finish", label: "à finir" },
  { id: "top", label: "top" },
  { id: "cheap", label: "petits prix" },
];
export type UTab = "apercu" | "collections" | "sauvegardes";
export const UTABS: { id: UTab; label: string }[] = [
  { id: "apercu", label: "aperçu" },
  { id: "collections", label: "collections" },
  { id: "sauvegardes", label: "sauvegardés" },
];

/** Screens of the Forum demo, kept in the URL hash so the browser's back button works. */
export type FRoute =
  | { v: "front"; tab: Tab }
  | { v: "sub"; handle: string; tab: Tab }
  | { v: "post"; slug: string }
  | { v: "coll"; slug: string }
  | { v: "user"; tab: UTab };

const isTab = (s?: string): s is Tab => TABS.some((t) => t.id === s);

export function parseRoute(hash: string): FRoute {
  const [a, b, c] = hash.replace(/^#\/?/, "").split("/").map((s) => decodeURIComponent(s));
  if (a === "o" && b) return { v: "sub", handle: b, tab: isTab(c) ? c : "hot" };
  if (a === "p" && b) return { v: "post", slug: b };
  if (a === "c" && b) return { v: "coll", slug: b };
  if (a === "u") return { v: "user", tab: UTABS.find((t) => t.id === b)?.id ?? "apercu" };
  return { v: "front", tab: isTab(a) ? a : "hot" };
}

export function hrefOf(r: FRoute): string {
  const e = encodeURIComponent;
  switch (r.v) {
    case "sub": return `#/o/${e(r.handle)}${r.tab === "hot" ? "" : `/${r.tab}`}`;
    case "post": return `#/p/${e(r.slug)}`;
    case "coll": return `#/c/${e(r.slug)}`;
    case "user": return r.tab === "apercu" ? "#/u" : `#/u/${r.tab}`;
    default: return r.tab === "hot" ? "#/" : `#/${r.tab}`;
  }
}

/** "[Bot] Fromager fou" → "Fromager fou": the seed tag is noise in a byline. */
export const clean = (name: string) => name.replace(/^\[Bot\]\s*/, "");
/** "Tour de France des fromages — Standard" → "Standard", the variant of the drop. */
export const variant = (caseName: string) => caseName.split(" — ")[1] ?? caseName;

const rtf = new Intl.RelativeTimeFormat("fr-FR", { numeric: "auto" });
/** "il y a 3 heures", the way every tagline dates things. */
export function ago(at: string | number) {
  const s = (Date.now() - new Date(at).getTime()) / 1000;
  if (s < 45) return "à l'instant";
  const steps: [number, Intl.RelativeTimeFormatUnit][] = [[60, "minute"], [3600, "hour"], [86400, "day"], [2592000, "month"], [31536000, "year"]];
  let unit: Intl.RelativeTimeFormatUnit = "second", n = s;
  for (const [sec, u] of steps) if (s >= sec) { unit = u; n = s / sec; }
  return rtf.format(-Math.floor(n), unit);
}

export const REASON: Record<RecoReason["kind"], (r: RecoReason) => string> = {
  continue: (r) => (r.kind === "continue" ? `${r.owned}/${r.total}, à finir` : ""),
  creator: () => "tu suis ce créateur",
  trending: () => "en tendance",
  new: () => "nouveau",
};

/* ---------- Per-viewer preferences (votes, saved, hidden, subscriptions), kept in this browser only ---------- */

const listeners = new Set<() => void>();
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
const read = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };

export function useStored<T>(key: string, fallback: T): [T, (v: T) => void] {
  const raw = useSyncExternalStore(subscribe, () => read(key), () => null);
  const value = useMemo(() => {
    try { return raw ? (JSON.parse(raw) as T) : fallback; } catch { return fallback; }
  }, [raw, fallback]);
  const set = useCallback((v: T) => {
    try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* private mode: the toggle just won't stick */ }
    listeners.forEach((l) => l());
  }, [key]);
  return [value, set];
}

export const NO_VOTES: Record<string, 1 | -1> = {};
export const NO_LIST: string[] = [];
export const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
