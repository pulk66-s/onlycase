"use client";
/* eslint-disable @next/next/no-img-element -- media are served by /api/photos as-is, next/image adds nothing here */

import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import type { MarketCase } from "../types";
import type { MediaKind } from "@/lib/media";

/** Pages of the zine, kept in the URL hash so the browser's back button turns them back. */
export type Route = { v: "cover" } | { v: "sommaire" } | { v: "article"; slug: string } | { v: "collage"; slug: string | null } | { v: "courrier" };

export function parseRoute(hash: string): Route {
  const [a, b] = hash.replace(/^#\/?/, "").split("/");
  if (a === "sommaire") return { v: "sommaire" };
  if (a === "article" && b) return { v: "article", slug: decodeURIComponent(b) };
  if (a === "collages") return { v: "collage", slug: b ? decodeURIComponent(b) : null };
  if (a === "courrier") return { v: "courrier" };
  return { v: "cover" };
}

export function hrefOf(r: Route) {
  if (r.v === "sommaire") return "#/sommaire";
  if (r.v === "article") return `#/article/${encodeURIComponent(r.slug)}`;
  if (r.v === "collage") return r.slug ? `#/collages/${encodeURIComponent(r.slug)}` : "#/collages";
  if (r.v === "courrier") return "#/courrier";
  return "#/";
}

/** Order of the issue: the cover spread, the contents, one spread per case (grouped by creator), the collages, the letters. */
export function issueOrder(cases: MarketCase[]) {
  return [...cases].sort((a, b) => artist(a.creator.displayName).localeCompare(artist(b.creator.displayName), "fr") || a.name.localeCompare(b.name, "fr"));
}

/** Folio of the left page of a spread (the right one is +1). */
export function folioOf(r: Route, order: MarketCase[]) {
  if (r.v === "cover") return 0;
  if (r.v === "sommaire") return 2;
  if (r.v === "article") return 4 + 2 * Math.max(0, order.findIndex((c) => c.slug === r.slug));
  if (r.v === "collage") return 4 + 2 * order.length;
  return 6 + 2 * order.length;
}

/** Seed creators are prefixed "[Bot]": a zine credits the person. */
export const artist = (name: string) => name.replace(/^\[Bot\]\s*/, "");
/** Seed case names read "Series — Edition": typed with a slash, like a setlist. */
export const caseLine = (name: string) => name.replace(/\s+[—–]\s+/g, " / ");

/** Small deterministic hash, so every cut-out letter and taped photo keeps its angle from one visit to the next. */
export function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}
/** A number in [0, 1) drawn from a seed and a position. */
export const rnd = (seed: number, i: number) => (hash(`${seed}:${i}`) % 10000) / 10000;

/** The spot colour of a creator's pages: each one gets their own riso drum. */
const SPOTS = ["#ff3d9a", "#ffe000", "#2fe07a", "#ff7a1a"];
export const spotOf = (handle: string) => SPOTS[hash(handle) % SPOTS.length];

const LETTER_STYLES = 9;
/** A ransom-note headline: every letter cut from a different magazine. Read as one word by screen readers. */
export function Ransom({ text, as: Tag = "h1", className = "", seed }: { text: string; as?: "h1" | "h2" | "h3" | "p" | "span"; className?: string; seed?: number }) {
  const s = seed ?? hash(text);
  let i = 0;
  return (
    <Tag className={`z-ransom ${className}`} aria-label={text}>
      {text.split(/(\s+)/).map((word, w) =>
        /^\s+$/.test(word) ? <span key={w} className="z-rs-space" aria-hidden="true"> </span> : (
          <span key={w} className="z-rs-word" aria-hidden="true">
            {[...word].map((ch) => {
              const k = i++;
              const style = { "--rot": `${(rnd(s, k) - 0.5) * 12}deg`, "--dy": `${(rnd(s, k + 99) - 0.5) * 0.12}em`, "--sc": 0.86 + rnd(s, k + 7) * 0.3 } as CSSProperties;
              return <span key={k} className={`z-rs z-rs-${hash(`${s}/${k}`) % LETTER_STYLES}`} style={style}>{ch}</span>;
            })}
          </span>
        ),
      )}
    </Tag>
  );
}

/** A marker loop drawn around its parent (which must be position: relative). */
export function Circle({ className = "" }: { className?: string }) {
  return (
    <svg className={`z-circle ${className}`} viewBox="0 0 200 90" preserveAspectRatio="none" aria-hidden="true">
      <path pathLength={1} d="M30 52 C 20 14, 170 2, 190 38 C 204 70, 120 88, 60 82 C 12 76, 0 50, 28 26 C 46 12, 92 6, 122 12" />
    </svg>
  );
}

/** A marker underline. */
export function Underline({ className = "" }: { className?: string }) {
  return (
    <svg className={`z-underline ${className}`} viewBox="0 0 200 16" preserveAspectRatio="none" aria-hidden="true">
      <path pathLength={1} d="M3 10 C 50 4, 110 14, 197 6 M20 13 C 80 9, 130 12, 180 10" />
    </svg>
  );
}

/** A strip of masking tape. */
export const Tape = ({ className = "", style }: { className?: string; style?: CSSProperties }) => <span className={`z-tape ${className}`} style={style} aria-hidden="true" />;

/** A pair of scissors, drawn for the coupons. */
export function Scissors() {
  return (
    <svg className="z-scissors" viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="6" cy="6" r="3" /><circle cx="6" cy="18" r="3" /><path d="M8.5 7.5 21 18M8.5 16.5 21 6" />
    </svg>
  );
}

/**
 * A photo as it comes out of a copier: a real halftone, one dot per cell sized by the darkness under it, in a single ink.
 * Drawn on a canvas (the media are same-origin, so the pixels can be read); clips fall back to a filtered video.
 */
export function Halftone({ src, kind = "image", ink = "#151412", cell = 7, angle = 15, className = "", onReady }: { src: string; kind?: MediaKind; ink?: string; cell?: number; angle?: number; className?: string; onReady?: () => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const ready = useRef(onReady);
  useEffect(() => { ready.current = onReady; });

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || kind === "video") return;
    let alive = true;
    const img = new Image();
    img.decoding = "async";
    const draw = () => {
      if (!alive || !img.naturalWidth) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.max(1, Math.round(canvas.clientWidth * dpr)), h = Math.max(1, Math.round(canvas.clientHeight * dpr));
      canvas.width = w; canvas.height = h;
      // Object-fit: cover, sampled once on a small canvas.
      const step = cell * dpr;
      const sw = Math.ceil(w / step) + 4, sh = Math.ceil(h / step) + 4;
      const probe = document.createElement("canvas");
      probe.width = sw; probe.height = sh;
      const p = probe.getContext("2d", { willReadFrequently: true })!;
      const scale = Math.max(sw / img.naturalWidth, sh / img.naturalHeight);
      p.drawImage(img, (sw - img.naturalWidth * scale) / 2, (sh - img.naturalHeight * scale) / 2, img.naturalWidth * scale, img.naturalHeight * scale);
      const px = p.getImageData(0, 0, sw, sh).data;
      const lum = (x: number, y: number) => {
        const cx = Math.min(sw - 1, Math.max(0, Math.round((x / w) * (sw - 4)) + 2)), cy = Math.min(sh - 1, Math.max(0, Math.round((y / h) * (sh - 4)) + 2));
        const o = (cy * sw + cx) * 4;
        return (0.299 * px[o] + 0.587 * px[o + 1] + 0.114 * px[o + 2]) / 255;
      };
      const c = canvas.getContext("2d")!;
      c.clearRect(0, 0, w, h);
      c.fillStyle = ink;
      const a = (angle * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a);
      const reach = Math.hypot(w, h);
      for (let v = -reach; v < reach; v += step) {
        for (let u = -reach; u < reach; u += step) {
          const x = w / 2 + u * cos - v * sin, y = h / 2 + u * sin + v * cos;
          if (x < -step || y < -step || x > w + step || y > h + step) continue;
          // A copier crushes the tones: push the contrast before sizing the dot.
          const dark = Math.min(1, Math.max(0, (1 - lum(x, y) - 0.12) * 1.45));
          const r = Math.sqrt(dark) * step * 0.62;
          if (r < 0.35) continue;
          c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); c.fill();
        }
      }
      ready.current?.();
    };
    img.onload = draw;
    img.src = src;
    const ro = new ResizeObserver(() => draw());
    ro.observe(canvas);
    return () => { alive = false; ro.disconnect(); };
  }, [src, kind, ink, cell, angle]);

  if (kind === "video") return <video className={`z-ht z-ht-video ${className}`} src={src} muted autoPlay loop playsInline aria-hidden="true" />;
  return <canvas ref={ref} className={`z-ht ${className}`} aria-hidden="true" />;
}

/** A photo or a clip, cropped to its frame. */
export function Media({ src, kind, alt, className }: { src: string; kind: MediaKind; alt: string; className?: string }) {
  return kind === "video"
    ? <video className={className} src={src} muted autoPlay loop playsInline aria-label={alt} />
    : <img className={className} src={src} alt={alt} loading="lazy" draggable={false} />;
}

/** One page of a spread, with its circled folio. */
export function Page({ side, folio, children, className = "", style }: { side: "left" | "right" | "single"; folio?: number; children: ReactNode; className?: string; style?: CSSProperties }) {
  return (
    <section className={`z-page z-${side} ${className}`} style={style}>
      {children}
      {folio != null && folio > 0 && <span className="z-folio">{folio}<Circle /></span>}
    </section>
  );
}

const money = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" });
export const eur = (cents: number) => money.format(cents / 100);
export const pct = (x: number) => `${(x * 100).toLocaleString("fr-FR", { maximumFractionDigits: x < 0.01 ? 2 : 1 })} %`;
export const no = (n: number) => String(n).padStart(2, "0");
