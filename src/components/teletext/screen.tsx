"use client";

import { createContext, useContext, useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import type { MediaKind } from "@/lib/media";
import type { MarketCase, MyCollection, Profile } from "../types";
import { eur as eurNbsp } from "../lab/shared";

/* ---------- The 8 colours and the 40×25 grid ---------- */

export type C = "k" | "r" | "g" | "y" | "b" | "m" | "c" | "w";
const RGB: Record<C, [number, number, number]> = {
  k: [0, 0, 0], r: [255, 0, 0], g: [0, 255, 0], y: [255, 255, 0], b: [0, 0, 255], m: [255, 0, 255], c: [0, 255, 255], w: [255, 255, 255],
};
export const COLS = 40;

/** A run of characters sharing the same attributes, the way a teletext row is coded. */
export type Seg = { t: string; fg?: C; bg?: C; flash?: boolean; conceal?: boolean; go?: number; href?: string; act?: () => void };
export type Line = { s: Seg[]; bg?: C; dh?: boolean } | null;
/** One Fastext key: a page to jump to, or an action. */
export type Fast = { t: string; go?: number; href?: string; act?: () => void; off?: boolean } | null;
/** A mosaic block (or the revealed photo) laid over a rectangle of cells. */
export type Gfx = { x: number; y: number; w: number; h: number; el: ReactNode; key: string };

export const s = (t: string, fg: C = "w", o: Partial<Seg> = {}): Seg => ({ t, fg, ...o });
export const L = (...segs: Seg[]): Line => ({ s: segs });
/** A double-height heading on a coloured band. */
export const band = (t: string, bg: C, fg: C = "w"): Line => ({ s: [s(` ${t.toUpperCase()}`, fg)], bg, dh: true });
export const fit = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1)}.` : t.padEnd(n));
export const rfit = (t: string, n: number) => (t.length > n ? t.slice(0, n) : t.padStart(n));
/** Page number, dot leader, label: the classic index line. */
export function leader(label: string, page: number, fg: C = "w"): Line {
  const t = label.length > 30 ? fit(label, 30) : label;
  return L(s(` ${t}`, fg, { go: page }), s(` ${".".repeat(Math.max(0, 33 - t.length))}`, "b"), s(` ${page}`, "y", { go: page }));
}
export function wrap(text: string, n = 38): string[] {
  const out: string[] = [];
  let cur = "";
  for (const w of text.split(/\s+/)) {
    if (!w) continue;
    if ((cur ? cur.length + 1 : 0) + w.length > n) { out.push(cur); cur = w; } else cur = cur ? `${cur} ${w}` : w;
  }
  if (cur) out.push(cur);
  return out;
}
/** Teletext has no em dash, no "[Bot]" and no narrow spaces. */
export const clean = (t: string) => t.replace(/^\[Bot\]\s*/, "").replace(/[—–]/g, "-").replace(/[’]/g, "'").replace(/\s/g, " ");
export const eur = (cents: number) => eurNbsp(cents).replace(/\s/g, " ");

/** The closest of the 7 teletext colours to a creator's rarity colour. */
export function tone(hex: string): C {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return "w";
  const n = parseInt(m[1], 16), r = (n >> 16) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  if (max - min < 0.18) return "w";
  const d = max - min;
  let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h = (h * 60 + 360) % 360;
  return (["r", "y", "g", "c", "b", "m"] as C[])[Math.round(h / 60) % 6];
}
/** Blue text on black is unreadable on a CRT: Ceefax editors used cyan. */
export const ink = (c: C): C => (c === "b" ? "c" : c);
export const onBand = (c: C): C => (c === "y" || c === "g" || c === "c" || c === "w" ? "k" : "w");

/* ---------- Shared state of the set ---------- */

export type Job = { id: string; kind: "open" | "craft"; slug: string; quantity: 1 | 10; seriesSlug: string; caseName: string; from: number };
export type Ctl = {
  me: Profile | null; cases: MarketCase[]; cols: MyCollection[]; version: number;
  sub: number; reveal: boolean; toggleReveal: () => void;
  go: (p: number) => void;
  setSubs: (n: number, rotateMs?: number) => void;
  setFast: (f: Fast[]) => void;
  develop: (j: Omit<Job, "id">) => void;
};
export const TT = createContext<Ctl | null>(null);
export const useTT = () => useContext(TT)!;
export const casePage = (cases: MarketCase[], slug: string) => { const i = cases.findIndex((c) => c.slug === slug); return i < 0 ? 200 : 201 + i; };
export const colPage = (cols: MyCollection[], slug: string) => { const i = cols.findIndex((c) => c.slug === slug); return i < 0 ? 300 : 301 + i; };

/* ---------- Rendering ---------- */

const COLOR: Record<C, string> = { k: "#000", r: "#f00", g: "#0f0", y: "#ff0", b: "#00f", m: "#f0f", c: "#0ff", w: "#fff" };

function SegEl({ g, reveal }: { g: Seg; reveal: boolean }) {
  const chars = [...g.t];
  const cls = `tt-seg${g.flash ? " fl" : ""}${g.go != null || g.href || g.act ? " tt-hot" : ""}`;
  const style = { gridColumn: `span ${chars.length}`, gridTemplateColumns: `repeat(${chars.length}, 1fr)`, color: COLOR[g.fg ?? "w"], background: g.bg ? COLOR[g.bg] : undefined } as CSSProperties;
  const inner = chars.map((c, i) => <span key={i}>{g.conceal && !reveal ? " " : c}</span>);
  const label = g.t.trim();
  if (g.go != null) return <a className={cls} style={style} href={`#/${g.go}`} aria-label={label}>{inner}</a>;
  if (g.href) return <a className={cls} style={style} href={g.href} aria-label={label}>{inner}</a>;
  if (g.act) return <button type="button" className={cls} style={style} onClick={g.act} aria-label={label}>{inner}</button>;
  return <span className={cls} style={style} aria-hidden={label ? undefined : true}>{inner}</span>;
}

/** One row of 40 cells. Segments past column 40 are cut, like on the set. */
export function Row({ r, line, anim = true }: { r: number; line: Line; anim?: boolean }) {
  const reveal = useContext(TT)?.reveal ?? false;
  if (!line) return null;
  let left = COLS;
  const segs: Seg[] = [];
  for (const g of line.s) {
    if (left <= 0) break;
    const chars = [...g.t];
    if (!chars.length) continue;
    segs.push(chars.length > left ? { ...g, t: chars.slice(0, left).join("") } : g);
    left -= Math.min(left, chars.length);
  }
  return (
    <div
      className={`tt-row${line.dh ? " dh" : ""}${anim ? " in" : ""}`}
      style={{ gridRow: `${r + 1} / span ${line.dh ? 2 : 1}`, background: line.bg ? COLOR[line.bg] : undefined, "--r": r } as CSSProperties}
    >
      {segs.map((g, i) => <SegEl key={i} g={g} reveal={reveal} />)}
    </div>
  );
}

/**
 * Rows 1 to 24 of a page: up to 22 content rows, the status row (subpage counter on the right) and the Fastext row.
 * `subs` and `rotate` tell the set how many subpages the page has and whether it cycles through them.
 */
export function Body({ lines, gfx = [], fast = [], status, subs = 1, rotate = 0 }: {
  lines: Line[]; gfx?: Gfx[]; fast?: Fast[]; status?: Seg[]; subs?: number; rotate?: number;
}) {
  const ctl = useTT();
  const { setSubs, setFast, sub } = ctl;
  useEffect(() => { setFast(fast); });
  useEffect(() => { setSubs(subs, rotate); }, [setSubs, subs, rotate]);

  const rows: ReactNode[] = [];
  let skip = false;
  lines.slice(0, 22).forEach((l, i) => {
    if (skip) { skip = false; return; }
    if (l?.dh) skip = true;
    rows.push(<Row key={`${sub}.${i}`} r={i + 1} line={l} />);
  });
  const left = status ?? [];
  const used = left.reduce((n, g) => n + [...g.t].length, 0);
  const counter = subs > 1 ? `${sub}/${subs}` : "";
  const statusLine: Line = { s: [...left, s(" ".repeat(Math.max(0, COLS - used - counter.length - 1))), s(counter, "w")] };
  const fastLine: Line = {
    s: [0, 1, 2, 3].map((k) => {
      const f = fast[k];
      const col = (["r", "g", "y", "c"] as C[])[k];
      return f ? s(fit(` ${f.t}`, 10), f.off ? "b" : col, f.off ? {} : f.go != null ? { go: f.go } : f.href ? { href: f.href } : { act: f.act }) : s(" ".repeat(10));
    }),
  };
  return (
    <>
      {rows}
      <Row key={`${sub}.st`} r={23} line={statusLine} />
      <Row key={`${sub}.ft`} r={24} line={fastLine} />
      {gfx.map((g) => (
        <div key={`${sub}.${g.key}`} className="tt-gfx" style={{ gridRow: `${g.y + 1} / span ${g.h}`, gridColumn: `${g.x + 1} / span ${g.w}`, "--r": g.y } as CSSProperties}>
          {g.el}
        </div>
      ))}
    </>
  );
}

/* ---------- Mosaic graphics ---------- */

const PAL = Object.values(RGB);
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const dist = (p: number[], q: number[]) => (p[0] - q[0]) ** 2 * 0.3 + (p[1] - q[1]) ** 2 * 0.59 + (p[2] - q[2]) ** 2 * 0.11;
function nearest(p: number[], among: number[] = [0, 1, 2, 3, 4, 5, 6, 7]) {
  let best = among[0], d = Infinity;
  for (const i of among) { const e = dist(p, PAL[i]); if (e < d) { d = e; best = i; } }
  return best;
}

/**
 * Turns pixels into teletext graphics: ordered dither onto the 8 colours, then each 2×3 cell
 * keeps only two of them (foreground and background), as a real mosaic character would.
 */
function quantize(img: ImageData) {
  const { width: w, height: h, data } = img;
  const v: number[][] = [], idx: number[] = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = (y * w + x) * 4, t = (BAYER[(y % 4) * 4 + (x % 4)] / 16 - 0.47) * 72;
    // Photos are mostly greys: push the saturation so the 6 colours get used, not just black and white.
    const luma = data[o] * 0.3 + data[o + 1] * 0.59 + data[o + 2] * 0.11;
    const p = [0, 1, 2].map((k) => ((luma + (data[o + k] - luma) * 1.8) - 128) * 1.1 + 128 + t);
    v.push(p); idx.push(nearest(p));
  }
  for (let cy = 0; cy < h; cy += 3) for (let cx = 0; cx < w; cx += 2) {
    const cell: number[] = [];
    for (let y = cy; y < Math.min(h, cy + 3); y++) for (let x = cx; x < Math.min(w, cx + 2); x++) cell.push(y * w + x);
    const count = new Map<number, number>();
    for (const i of cell) count.set(idx[i], (count.get(idx[i]) ?? 0) + 1);
    const two = [...count].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([c]) => c);
    for (const i of cell) if (!two.includes(idx[i])) idx[i] = nearest(v[i], two);
  }
  idx.forEach((c, i) => { data.set([...PAL[c], 255], i * 4); });
}

function load(src: string, kind: MediaKind): Promise<{ el: CanvasImageSource; w: number; h: number }> {
  return new Promise((ok, ko) => {
    if (kind === "video") {
      const v = document.createElement("video");
      v.muted = true; v.preload = "auto"; v.src = src;
      v.onloadeddata = () => { v.currentTime = Math.min(0.5, v.duration / 2 || 0); };
      v.onseeked = () => ok({ el: v, w: v.videoWidth, h: v.videoHeight });
      v.onerror = ko;
    } else {
      const i = new Image();
      i.onload = () => ok({ el: i, w: i.naturalWidth, h: i.naturalHeight });
      i.onerror = ko;
      i.src = src;
    }
  });
}

/** A photo as the set would draw it: w×h cells, 2×3 blocks each. `paint` draws it row by row, as the page comes in. */
export function Mosaic({ src, kind = "image", w, h, paint = true }: { src: string | null; kind?: MediaKind; w: number; h: number; paint?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!src) return;
    let alive = true;
    const pw = w * 2, ph = h * 3, aspect = (w * 10) / (h * 12);
    load(src, kind).then(({ el, w: sw, h: sh }) => {
      const c = ref.current;
      if (!alive || !c || !sw || !sh) return;
      let cw = sw, ch = sh;
      if (sw / sh > aspect) cw = sh * aspect; else ch = sw / aspect;
      const off = document.createElement("canvas");
      off.width = pw; off.height = ph;
      const o = off.getContext("2d", { willReadFrequently: true })!;
      o.imageSmoothingQuality = "high";
      o.drawImage(el, (sw - cw) / 2, (sh - ch) / 2, cw, ch, 0, 0, pw, ph);
      const img = o.getImageData(0, 0, pw, ph);
      quantize(img);
      c.width = pw; c.height = ph;
      c.getContext("2d")!.putImageData(img, 0, 0);
      c.classList.add("on");
    }).catch(() => {});
    return () => { alive = false; };
  }, [src, kind, w, h]);
  if (!src) return <div className="tt-nosig" aria-hidden="true" />;
  return <canvas ref={ref} className={`tt-mosaic${paint ? " paint" : ""}`} style={{ "--rows": h } as CSSProperties} aria-hidden="true" />;
}

/** Chunky block letters for the masthead, drawn in separated graphics (a gap around each block). */
const GLYPHS: Record<string, string[]> = {
  O: [".##.", "#..#", "#..#", "#..#", ".##."], N: ["#..#", "##.#", "#.##", "#..#", "#..#"], L: ["#...", "#...", "#...", "#...", "####"],
  Y: ["#..#", "#..#", ".##.", ".##.", ".##."], C: [".###", "#...", "#...", "#...", ".###"], A: [".##.", "#..#", "####", "#..#", "#..#"],
  S: [".###", "#...", ".##.", "...#", "###."], E: ["####", "#...", "###.", "#...", "####"],
};
export function Masthead({ word, w, h, fg = "y" }: { word: string; w: number; h: number; fg?: C }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const pw = w * 2, ph = h * 3, U = 6, S = 2;
    c.width = pw * U; c.height = ph * U;
    const g = c.getContext("2d")!;
    const letters = [...word].map((ch) => GLYPHS[ch] ?? GLYPHS.O);
    const bw = letters.length * 5 - 1;
    const ox = Math.floor((pw - bw * S) / 2), oy = Math.floor((ph - 5 * S) / 2);
    g.fillStyle = COLOR[fg];
    letters.forEach((gl, li) => gl.forEach((row, y) => [...row].forEach((on, x) => {
      if (on !== "#") return;
      for (let a = 0; a < S; a++) for (let b = 0; b < S; b++) g.fillRect((ox + (li * 5 + x) * S + a) * U + 1, (oy + y * S + b) * U + 1, U - 1, U - 1);
    })));
  }, [word, w, h, fg]);
  return <canvas ref={ref} className="tt-mast" aria-label={word} />;
}
