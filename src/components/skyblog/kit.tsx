"use client";

import { useCallback, useEffect, useState, type CSSProperties, type ReactNode } from "react";

/* ---------- Routes (kept in the hash so the back button works) ---------- */

export type Route =
  | { v: "home" }
  | { v: "blog"; handle: string }
  | { v: "article"; slug: string }
  | { v: "album"; slug: string | null }
  | { v: "profil" };

export function parseRoute(hash: string): Route {
  const [a, b] = hash.replace(/^#\/?/, "").split("/");
  const arg = b ? decodeURIComponent(b) : null;
  if (a === "blog" && arg) return { v: "blog", handle: arg };
  if (a === "article" && arg) return { v: "article", slug: arg };
  if (a === "album") return { v: "album", slug: arg };
  if (a === "profil") return { v: "profil" };
  return { v: "home" };
}

export function hrefOf(r: Route) {
  if (r.v === "blog") return `#/blog/${encodeURIComponent(r.handle)}`;
  if (r.v === "article") return `#/article/${encodeURIComponent(r.slug)}`;
  if (r.v === "album") return r.slug ? `#/album/${encodeURIComponent(r.slug)}` : "#/album";
  if (r.v === "profil") return "#/profil";
  return "#/";
}

/* ---------- Words ---------- */

/** "[Bot] Fromager fou" → "Fromager fou": the seed marks its demo creators, a blog title doesn't need it. */
export const nameOf = (displayName: string) => displayName.replace(/^\[Bot\]\s*/, "");
/** The address of a creator's blog, in the platform's own subdomain style. */
export const blogUrl = (handle: string) => `${handle.replace(/_/g, "-")}.onlyblog`;
/** "Tour de France des fromages — Standard" → "Standard". */
export const variantOf = (caseName: string) => caseName.split(/\s+[—–-]\s+/)[1] ?? caseName;

const longDate = new Intl.DateTimeFormat("fr-FR", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
const hourMin = new Intl.DateTimeFormat("fr-FR", { hour: "2-digit", minute: "2-digit" });
/** "mercredi 22 octobre 2026 à 14:03", the way every article was stamped. */
export const postedAt = (d: Date) => `${longDate.format(d)} à ${hourMin.format(d)}`;

/** What the WordArt shouts, from the most common (0) to the rarest (4). */
export const SHOUT = ["c tro bi1 ^^", "Pas mal du tout !!", "TrOp BiEn !!!", "TrOp RaRe !!!!", "OMG JE KIFFE TROP !!!!!"];

/* ---------- Skins ---------- */

export type SkinId = "rose" | "nuit" | "emo" | "ciel" | "flash" | "papillon";
export const SKINS: { id: SkinId; name: string }[] = [
  { id: "rose", name: "Rose bonbon" },
  { id: "nuit", name: "Nuit étoilée" },
  { id: "emo", name: "Damier émo" },
  { id: "ciel", name: "Petits nuages" },
  { id: "flash", name: "Flashy" },
  { id: "papillon", name: "Papillons" },
];

/** A creator always gets the same skin, picked from their handle. */
export function skinOf(handle: string): SkinId {
  let h = 0;
  for (const ch of handle) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return SKINS[h % SKINS.length].id;
}

/* ---------- Browser memory (favourites, kiffes, guest books, the reader's own skin) ---------- */

function readLocal<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch { return fallback; }
}
function writeLocal(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode: it just won't be remembered */ }
}

/** A value remembered in this browser only. */
export function useLocal<T>(key: string, fallback: T) {
  const [value, setValue] = useState<T>(fallback);
  useEffect(() => { queueMicrotask(() => setValue(readLocal(key, fallback))); }, [key]); // eslint-disable-line react-hooks/exhaustive-deps -- the fallback is a literal
  const set = useCallback((next: T) => { setValue(next); writeLocal(key, next); }, [key]);
  return [value, set] as const;
}

/* ---------- Ornaments ---------- */

/** A four-pointed sparkle. */
export function Star({ className = "", style }: { className?: string; style?: CSSProperties }) {
  return <i className={`skb-star ${className}`} style={style} aria-hidden="true" />;
}

/** Sparkles twinkling around their parent (which must be position: relative). */
export function Sparkles({ n = 6, seed = 1 }: { n?: number; seed?: number }) {
  return (
    <span className="skb-sparkles" aria-hidden="true">
      {Array.from({ length: n }, (_, i) => {
        const r = (k: number) => ((Math.sin((i + 1) * 12.9898 * seed + k * 78.233) * 43758.5453) % 1 + 1) % 1;
        return <Star key={i} style={{ left: `${r(1) * 100}%`, top: `${r(2) * 100}%`, "--d": `${r(3) * 1.6}s`, "--s": `${0.6 + r(4) * 0.9}` } as CSSProperties} />;
      })}
    </span>
  );
}

/** The WordArt title of a draw: plain for the commonest, glitter, rainbow, then the full show. */
export function WordArt({ level, text, color }: { level: number; text: string; color: string }) {
  return (
    <span className={`skb-wordart wa-${level}`} style={{ "--tc": color } as CSSProperties} data-text={text}>
      {level >= 3 ? <Letters text={text} /> : text}
    </span>
  );
}

/** One span per letter (they wave one after the other), grouped by word so lines only break between words. */
function Letters({ text }: { text: string }) {
  let i = 0;
  return text.split(" ").map((word, w) => (
    <span key={w}>
      {w > 0 && " "}
      <span className="skb-wa-word">{[...word].map((ch) => <span key={i} style={{ "--i": i++ } as CSSProperties}>{ch}</span>)}</span>
    </span>
  ));
}

/** The odometer every blog had in its sidebar, here counting something real. */
export function Odometer({ value, label }: { value: number; label: string }) {
  const digits = String(Math.max(0, value)).padStart(6, "0").split("");
  return (
    <div className="skb-odo">
      <span className="skb-odo-digits" aria-hidden="true">{digits.map((d, i) => <b key={i}>{d}</b>)}</span>
      <span className="skb-odo-label">{value.toLocaleString("fr-FR")} {label}</span>
    </div>
  );
}

/** A sidebar or content box with its title bar. */
export function Box({ title, children, className = "", id }: { title: ReactNode; children: ReactNode; className?: string; id?: string }) {
  return (
    <section className={`skb-box ${className}`} id={id}>
      <h2 className="skb-box-title"><Star />{title}</h2>
      <div className="skb-box-body">{children}</div>
    </section>
  );
}

/** The blinking welcome banner. */
export function Marquee({ children }: { children: ReactNode }) {
  return (
    <div className="skb-marquee" aria-hidden="true">
      <span>{children}</span>
      <span>{children}</span>
    </div>
  );
}

/** A square avatar made from a name, framed with glitter. */
export function Avatar({ name, skin, size = "m" }: { name: string; skin: SkinId; size?: "s" | "m" | "l" }) {
  const letters = name.replace(/[^\p{L}\p{N} ]/gu, "").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase() || "?";
  return <span className={`skb-avatar skb-avatar-${size} skb-sk-${skin}`} aria-hidden="true"><b>{letters}</b></span>;
}
