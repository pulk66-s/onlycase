"use client";

import Link from "next/link";
import { useState } from "react";
import { useT } from "@/i18n/provider";
import { MARK, MARK2 } from "./marks";
import { eur } from "./types";

/** Saving of a ×10 over ten ×1, in whole percent rounded down (never overstated; 0 when there is none). */
export const bundleSaving = (priceCents: number, bundlePriceCents: number) =>
  priceCents > 0 ? Math.max(0, Math.floor((1 - bundlePriceCents / (priceCents * 10)) * 100)) : 0;

/**
 * ×1 and ×10 purchase buttons of a case, independent of the page they sit on (the collection today).
 * `onBuy` runs the app's purchase flow (waiver, ×10 confirmation, opening) or opens a confirmation step first; the
 * buttons stay disabled while it starts. `disabled`: every button, or per quantity (e.g. only ×10 above the weekly limit).
 * `variant`: "big" (two lines, quantity then price) or "bar" (compact two lines, for the phone's buy bar).
 */
export function CaseBuyButtons({ name, priceCents, bundlePriceCents, onBuy, disabled = false, variant }: {
  name: string; priceCents: number; bundlePriceCents: number;
  onBuy: (q: 1 | 10) => void | Promise<void>; disabled?: boolean | ((q: 1 | 10) => boolean);
  variant?: "big" | "bar";
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const off = (q: 1 | 10) => busy || (typeof disabled === "function" ? disabled(q) : disabled);
  const run = async (q: 1 | 10) => {
    setBusy(true);
    try { await onBuy(q); } finally { setBusy(false); }
  };
  if (variant) {
    const saving = bundleSaving(priceCents, bundlePriceCents);
    const bar = variant === "bar";
    return (
      <div className={`casebuy casebuy-${variant}`} role="group" aria-label={name}>
        <button className="cbtn one" disabled={off(1)} onClick={() => void run(1)}>
          <span>{bar ? "×1" : t("Open ×1")}</span><b>{eur(priceCents)}</b>
        </button>
        <button className="cbtn ten" disabled={off(10)} onClick={() => void run(10)}>
          <span>{bar ? "×10" : t("Open ×10")}{saving > 0 && <i className="cbtn-off">{t("−{n}%", { n: saving })}</i>}</span><b>{eur(bundlePriceCents)}</b>
        </button>
      </div>
    );
  }
  return (
    <div className="casebuy" role="group" aria-label={name}>
      <button className="btn btn-primary btn-sm" disabled={off(1)} onClick={() => void run(1)}>{t("Open · {price}", { price: eur(priceCents) })}</button>
      <button className="btn btn-gold btn-sm" disabled={off(10)} onClick={() => void run(10)}>×10 · {eur(bundlePriceCents)}</button>
    </div>
  );
}

/** The consent note shown wherever a case can be bought: immediate delivery, waiver of withdrawal, odds. */
export function PurchaseConsent() {
  const t = useT();
  return (
    <p className="note consent">{t("By opening a case, you request immediate delivery of the digital content and waive your right of withdrawal ({terms}). Random result, no monetary value ({odds}). Payment simulated locally.", { terms: MARK, odds: MARK2 })
      .split(new RegExp(`([${MARK}${MARK2}])`))
      .map((part, i) => part === MARK ? <Link key={i} href="/legal/cgv">{t("Terms of Sale")}</Link> : part === MARK2 ? <Link key={i} href="/legal/jeu-responsable">{t("odds")}</Link> : part)}</p>
  );
}

/** What the viewer may still buy this week, from their profile (the server checks it all again). */
export type BuyLimits = { selfExcludedUntil: string | null; remainingCents: number };
