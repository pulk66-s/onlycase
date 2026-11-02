"use client";
/* eslint-disable @next/next/no-img-element -- media are served by /api/photos as-is, next/image adds nothing here */

import type { ReactNode } from "react";
import type { MediaKind } from "@/lib/media";

/** Screens of the Labo demo, kept in the URL hash so the browser's back button works. */
export type Route = { v: "rolls" } | { v: "roll"; slug: string } | { v: "sheets"; slug: string | null } | { v: "log" };

export function parseRoute(hash: string): Route {
  const [a, b] = hash.replace(/^#\/?/, "").split("/");
  if (a === "bobine" && b) return { v: "roll", slug: decodeURIComponent(b) };
  if (a === "planches") return { v: "sheets", slug: b ? decodeURIComponent(b) : null };
  if (a === "carnet") return { v: "log" };
  return { v: "rolls" };
}

export function hrefOf(r: Route) {
  if (r.v === "roll") return `#/bobine/${encodeURIComponent(r.slug)}`;
  if (r.v === "sheets") return r.slug ? `#/planches/${encodeURIComponent(r.slug)}` : "#/planches";
  if (r.v === "log") return "#/carnet";
  return "#/bobines";
}

const money = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" });
export const eur = (cents: number) => money.format(cents / 100);
export const pct = (x: number) => `${(x * 100).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} %`;
/** Frame number as printed on a film edge: 1 → "01". */
export const frameNo = (n: number) => String(n).padStart(2, "0");

/** A grease-pencil loop drawn around whatever it sits in (the parent must be position: relative). */
export function Mark({ tone = "red", className = "" }: { tone?: "red" | "wax"; className?: string }) {
  return (
    <svg className={`mark mark-${tone} ${className}`} viewBox="0 0 200 80" preserveAspectRatio="none" aria-hidden="true">
      <path pathLength={1} d="M22 46 C 18 16, 168 4, 188 34 C 202 60, 118 78, 58 72 C 14 68, 2 48, 24 28 C 40 14, 78 8, 104 12" />
    </svg>
  );
}

/** A photo or a clip, cropped to its frame. */
export function Media({ src, kind, alt, className }: { src: string; kind: MediaKind; alt: string; className?: string }) {
  return kind === "video"
    ? <video className={className} src={src} muted autoPlay loop playsInline aria-label={alt} />
    : <img className={className} src={src} alt={alt} loading="lazy" draggable={false} />;
}

/** A strip of film: sprocket holes above and below, the edge printing in between. */
export function Film({ children, edge, className = "" }: { children: ReactNode; edge?: string; className?: string }) {
  return (
    <div className={`film ${className}`}>
      <div className="film-frames">{children}</div>
      {edge && <div className="film-edge" aria-hidden="true">{edge}</div>}
    </div>
  );
}
