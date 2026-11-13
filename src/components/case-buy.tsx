"use client";

import { useState } from "react";
import { useT } from "@/i18n/provider";
import { eur } from "./types";

/**
 * ×1 and ×10 purchase buttons of a case, independent of the page they sit on (the collection today).
 * `onBuy` runs the app's purchase flow (waiver, ×10 confirmation, opening); the buttons stay disabled while it starts.
 */
export function CaseBuyButtons({ name, priceCents, bundlePriceCents, onBuy, disabled = false }: {
  name: string; priceCents: number; bundlePriceCents: number;
  onBuy: (q: 1 | 10) => void | Promise<void>; disabled?: boolean;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const run = async (q: 1 | 10) => {
    setBusy(true);
    try { await onBuy(q); } finally { setBusy(false); }
  };
  return (
    <div className="casebuy" role="group" aria-label={name}>
      <button className="btn btn-primary btn-sm" disabled={disabled || busy} onClick={() => void run(1)}>{t("Open · {price}", { price: eur(priceCents) })}</button>
      <button className="btn btn-gold btn-sm" disabled={disabled || busy} onClick={() => void run(10)}>×10 · {eur(bundlePriceCents)}</button>
    </div>
  );
}
