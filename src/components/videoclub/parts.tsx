"use client";
/* eslint-disable @next/next/no-img-element -- media are served by /api/photos as-is, next/image adds nothing here */

import type { CSSProperties, ReactNode } from "react";
import type { MarketCase } from "../types";
import { bars, clean, edition, hash, SPINES } from "./shared";

/** A barcode, as printed on the back of a box and on the member card. */
export function Barcode({ seed, digits, className = "" }: { seed: number; digits?: string; className?: string }) {
  const b = bars(seed);
  const xs = b.reduce<number[]>((acc, w, i) => [...acc, (acc[i] ?? 0) + w + 1 + (i % 4 === 3 ? 1 : 0)], [0]);
  return (
    <figure className={`vc-barcode ${className}`} aria-hidden="true">
      <svg viewBox={`0 0 ${xs[b.length]} 30`} preserveAspectRatio="none">
        {b.map((w, i) => <rect key={i} x={xs[i]} y="0" width={w} height="30" />)}
      </svg>
      {digits && <figcaption>{digits}</figcaption>}
    </figure>
  );
}

export type BoxInfo = { slug: string; title: string; caseName: string; creator: string; coverUrl: string | null; photoCount: number };
export const boxOf = (c: MarketCase): BoxInfo => ({
  slug: c.slug, title: c.series.title, caseName: c.name, creator: c.creator.displayName, coverUrl: c.series.coverUrl, photoCount: c.series.photoCount,
});

/** The design a box gets from its slug, so the same case always looks the same on the shelf. */
export const designOf = (slug: string) => SPINES[hash(slug) % SPINES.length];
const vars = (slug: string) => { const d = designOf(slug); return { "--bg": d.bg, "--ink": d.ink, "--band": d.band } as CSSProperties; };

/** The front of a rental box: studio band, cover art, title block. */
export function BoxFront({ b, children, className = "" }: { b: BoxInfo; children?: ReactNode; className?: string }) {
  return (
    <div className={`vc-front ${className}`} style={vars(b.slug)}>
      <div className="vc-front-band"><span>OnlyCase Vidéo</span><span>Secam</span></div>
      <div className="vc-front-art">
        {b.coverUrl ? <img src={b.coverUrl} alt="" loading="lazy" draggable={false} /> : <span className="vc-front-noart">{b.title}</span>}
      </div>
      <div className="vc-front-title">
        <small>{clean(b.creator)} présente</small>
        <b>{b.title}</b>
        <span className="vc-front-ed">{edition(b.caseName)} · {b.photoCount} photos</span>
      </div>
      <span className="vc-sleeve" aria-hidden="true" />
      {children}
    </div>
  );
}

/** A box seen spine-out on the shelf: thicker for a longer series, the title reading bottom to top. */
export function Spine({ b, price, sticker }: { b: BoxInfo; price: string; sticker?: string }) {
  const width = 46 + Math.min(28, b.photoCount);
  // Two columns of condensed capitals fit about 30 characters at 18px; longer titles get a smaller size.
  const fs = b.title.length <= 16 ? 21 : b.title.length <= 30 ? 18 : 15;
  const initials = clean(b.creator).split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
  return (
    <span className="vc-spine" style={{ ...vars(b.slug), "--w": `${width}px`, "--fs": `${fs}px` } as CSSProperties}>
      <span className="vc-spine-logo" aria-hidden="true">{initials}</span>
      <span className="vc-spine-title">{b.title}</span>
      <span className="vc-spine-ed" aria-hidden="true">{edition(b.caseName)}</span>
      <span className="vc-spine-price">{price}</span>
      {sticker && <span className="vc-spine-sticker">{sticker}</span>}
      <span className="vc-sleeve" aria-hidden="true" />
    </span>
  );
}

/** A cassette shell: two reel windows and a paper label. */
export function Tape({ label, className = "", style }: { label: string; className?: string; style?: CSSProperties }) {
  return (
    <div className={`vc-tape ${className}`} style={style} aria-hidden="true">
      <div className="vc-tape-label"><span>{label}</span></div>
      <div className="vc-tape-window"><i className="vc-reel" /><i className="vc-reel" /></div>
    </div>
  );
}
