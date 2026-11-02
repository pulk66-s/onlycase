/** Screens of the Board demo, kept in the URL hash: catalogue of a board, one thread (a case), the archive (collection), your posts (history). */
export type Route = { v: "catalog"; board: string } | { v: "thread"; slug: string } | { v: "archive" } | { v: "you" };

export function parseRoute(hash: string): Route {
  const [a, b] = hash.replace(/^#\/?/, "").split("/");
  if (a === "res" && b) return { v: "thread", slug: decodeURIComponent(b) };
  if (a === "archive") return { v: "archive" };
  if (a === "you") return { v: "you" };
  return { v: "catalog", board: a && a !== "catalog" ? a : "oc" };
}

export function hrefOf(r: Route) {
  if (r.v === "thread") return `#/res/${encodeURIComponent(r.slug)}`;
  if (r.v === "archive") return "#/archive";
  if (r.v === "you") return "#/you";
  return `#/${r.board}/catalog`;
}

/** Each creator is a board, named after the first letters of their handle (/fro/, /mus/…). */
export function boardsOf(creators: { handle: string; displayName: string }[]) {
  const taken = new Set(["oc", "my"]);
  const out: { code: string; handle: string; name: string }[] = [];
  for (const c of creators) {
    if (out.some((b) => b.handle === c.handle)) continue;
    const letters = c.handle.replace(/[^a-z]/g, "");
    let code = letters.slice(0, 3);
    for (let i = 3; taken.has(code) && i < letters.length; i++) code = letters.slice(0, 2) + letters[i];
    taken.add(code);
    out.push({ code, handle: c.handle, name: bare(c.displayName) });
  }
  return out;
}

/** Demo accounts are tagged "[Bot]": the board shows the name only. */
export const bare = (name: string) => name.replace(/^\[Bot\]\s*/, "");

/** FNV-1a, to give every thread and photo a stable post number. */
export function hash(s: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

/** Name of the GET a post number lands, from the rarity's effects level (0 = most common ... 4 = rarest). */
export const GETS = ["", "dubs", "trips", "quads", "quints"] as const;

/**
 * The first post number from `start` whose trailing digits repeat (level + 1) times, and no more:
 * a level 2 pull lands trips (…777), a level 0 one never lands dubs.
 */
export function getNo(start: number, level: number, seed: number) {
  if (level <= 0) {
    let n = start;
    while (n % 10 === Math.floor(n / 10) % 10) n++;
    return n;
  }
  const m = 10 ** (level + 1);
  const d = seed % 10;
  const rep = (d * (m - 1)) / 9;
  let prefix = Math.floor(start / m);
  if (prefix * m + rep < start) prefix++;
  while (prefix % 10 === d) prefix++;
  return prefix * m + rep;
}

/** How many trailing digits repeat (1 when none does). */
export function repeats(n: number) {
  const s = String(n);
  let k = 1;
  while (k < s.length && s[s.length - 1 - k] === s[s.length - 1]) k++;
  return k;
}

const DAYS = ["dim", "lun", "mar", "mer", "jeu", "ven", "sam"];
const p2 = (n: number) => String(n).padStart(2, "0");
/** Imageboard timestamp, day first: 22/10/26(jeu)14:03:11. */
export function stamp(d: Date) {
  return `${p2(d.getDate())}/${p2(d.getMonth() + 1)}/${p2(d.getFullYear() % 100)}(${DAYS[d.getDay()]})${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
}

/** File name shown on an image post: 07_morbier.jpg. */
export function fileName(n: number, title: string, kind: "image" | "video") {
  const slug = title.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 24);
  return `${p2(n)}_${slug || "photo"}.${kind === "video" ? "webm" : "jpg"}`;
}

export const STYLES = [
  { id: "yotsuba", name: "Yotsuba" },
  { id: "yotsuba-b", name: "Yotsuba B" },
  { id: "futaba", name: "Futaba" },
  { id: "tomorrow", name: "Tomorrow" },
] as const;
export type Style = (typeof STYLES)[number]["id"];
const STYLE_KEY = "oc-chan-style";
export function readStyle(): Style {
  try {
    const s = localStorage.getItem(STYLE_KEY);
    return STYLES.some((x) => x.id === s) ? (s as Style) : "yotsuba";
  } catch { return "yotsuba"; }
}
export function saveStyle(s: Style) {
  try { localStorage.setItem(STYLE_KEY, s); } catch { /* private window: the style just isn't remembered */ }
}
