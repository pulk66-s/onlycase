import type { MediaKind } from "@/lib/media";

/** Windows of the client, kept in the URL hash so the back button walks through them. */
export type WinId = "status" | `#${string}` | "=croupier";

export function parseWin(hash: string): WinId {
  const [a, b] = hash.replace(/^#\/?/, "").split("/");
  if (a === "c" && b) return `#${decodeURIComponent(b)}`;
  if (a === "q") return "=croupier";
  return "status";
}

export function hashOf(w: WinId) {
  if (w === "=croupier") return "#/q/croupier";
  if (w.startsWith("#")) return `#/c/${encodeURIComponent(w.slice(1))}`;
  return "#/";
}

export const SERVER = "irc.onlycase.fr";
export const BOT = "Croupier";
export const COMMANDS = ["/help", "/list", "/join", "/part", "/open", "/craft", "/collection", "/whois", "/log", "/jeu", "/theme", "/clear", "/quit"];

const hm = new Intl.DateTimeFormat("fr-FR", { hour: "2-digit", minute: "2-digit" });
export const clock = (t: number) => hm.format(t);
const dm = new Intl.DateTimeFormat("fr-FR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
export const stamp = (iso: string) => dm.format(new Date(iso));

/** Same nick, same colour, every time (the classic client trick). */
export function nickColor(nick: string) {
  let h = 0;
  for (const c of nick) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return `nc${h % 8}`;
}

/** "[Bot] Fromagerie Dupont" → "fromagerie_dupont": what a display name looks like as a nick. */
export const nickOf = (name: string) =>
  name.replace(/^\[Bot\]\s*/, "").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_|_$/g, "").slice(0, 16).replace(/_+$/, "") || "anonyme";

/** The file the bot sends over DCC: "07_chevre_cendree.jpg". */
export function fileName(p: { number: number; title: string; kind?: MediaKind }) {
  const base = p.title.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 22).replace(/_+$/, "");
  return `${String(p.number).padStart(2, "0")}_${base || "pose"}.${p.kind === "video" ? "mp4" : "jpg"}`;
}

/** A progress bar the way bots print them: [#######---] */
export const bar = (done: number, total: number, width = 20) => {
  const n = total > 0 ? Math.round((Math.min(done, total) / total) * width) : 0;
  return `[${"#".repeat(n)}${"-".repeat(width - n)}]`;
};

/* ---------- ANSI art: the photo squeezed into the 256 xterm colours ---------- */

const CUBE = [0, 95, 135, 175, 215, 255];
const cubeIdx = (v: number) => (v < 48 ? 0 : v < 115 ? 1 : Math.min(5, Math.floor((v - 35) / 40)));

/** Nearest xterm-256 colour of an RGB pixel (the 6×6×6 cube or the grey ramp, whichever is closer). */
export function xterm(r: number, g: number, b: number): [number, number, number] {
  const c: [number, number, number] = [CUBE[cubeIdx(r)], CUBE[cubeIdx(g)], CUBE[cubeIdx(b)]];
  const avg = (r + g + b) / 3;
  const gi = Math.max(0, Math.min(23, Math.round((avg - 8) / 10)));
  const gv = 8 + gi * 10;
  const d = (x: [number, number, number]) => (x[0] - r) ** 2 + (x[1] - g) ** 2 + (x[2] - b) ** 2;
  return d([gv, gv, gv]) < d(c) ? [gv, gv, gv] : c;
}

/* ---------- Block letters for the bot's banners ---------- */

const FONT: Record<string, string[]> = {
  A: [".##.", "#..#", "####", "#..#", "#..#"], B: ["###.", "#..#", "###.", "#..#", "###."], C: [".###", "#...", "#...", "#...", ".###"],
  D: ["###.", "#..#", "#..#", "#..#", "###."], E: ["####", "#...", "###.", "#...", "####"], F: ["####", "#...", "###.", "#...", "#..."],
  G: [".###", "#...", "#.##", "#..#", ".###"], H: ["#..#", "#..#", "####", "#..#", "#..#"], I: ["###", ".#.", ".#.", ".#.", "###"],
  J: ["..##", "...#", "...#", "#..#", ".##."], K: ["#..#", "#.#.", "##..", "#.#.", "#..#"], L: ["#...", "#...", "#...", "#...", "####"],
  M: ["#...#", "##.##", "#.#.#", "#...#", "#...#"], N: ["#..#", "##.#", "#.##", "#..#", "#..#"], O: [".##.", "#..#", "#..#", "#..#", ".##."],
  P: ["###.", "#..#", "###.", "#...", "#..."], Q: [".##.", "#..#", "#..#", "#.##", ".###"], R: ["###.", "#..#", "###.", "#.#.", "#..#"],
  S: [".###", "#...", ".##.", "...#", "###."], T: ["#####", "..#..", "..#..", "..#..", "..#.."], U: ["#..#", "#..#", "#..#", "#..#", ".##."],
  V: ["#...#", "#...#", "#...#", ".#.#.", "..#.."], W: ["#...#", "#...#", "#.#.#", "##.##", "#...#"], X: ["#..#", "#..#", ".##.", "#..#", "#..#"],
  Y: ["#...#", ".#.#.", "..#..", "..#..", "..#.."], Z: ["####", "...#", ".##.", "#...", "####"],
  "0": [".##.", "#.##", "##.#", "#..#", ".##."], "1": [".#", "##", ".#", ".#", ".#"], "2": ["###.", "...#", ".##.", "#...", "####"],
  "3": ["###.", "...#", ".##.", "...#", "###."], "4": ["#..#", "#..#", "####", "...#", "...#"], "5": ["####", "#...", "###.", "...#", "###."],
  "6": [".##.", "#...", "###.", "#..#", ".##."], "7": ["####", "...#", "..#.", ".#..", ".#.."], "8": [".##.", "#..#", ".##.", "#..#", ".##."],
  "9": [".##.", "#..#", ".###", "...#", ".##."], " ": ["..", "..", "..", "..", ".."], "!": ["#", "#", "#", ".", "#"],
  "-": ["...", "...", "###", "...", "..."], "+": ["...", ".#.", "###", ".#.", "..."], ".": [".", ".", ".", ".", "#"], "'": ["#", "#", ".", ".", "."],
};

/** "Légendaire" in 5-row block letters, ready for a <pre>. */
export function blockText(text: string): string[] {
  const chars = [...text.normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase()].map((c) => FONT[c] ?? FONT[" "]);
  return [0, 1, 2, 3, 4].map((row) => chars.map((g) => g[row].replace(/#/g, "█").replace(/\./g, " ")).join(" "));
}

export const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
