"use client";

import Link from "next/link";
import { useState } from "react";
import { api } from "../types";

/* ---------- Withdrawal waiver (required before the first paid opening) ---------- */

export function Waiver({ onOk, onCancel }: { onOk: () => void; onCancel: () => void }) {
  const [ticked, setTicked] = useState(false);
  const [busy, setBusy] = useState(false);
  const ok = async () => {
    setBusy(true);
    try { await api("/api/me/withdrawal-waiver", { method: "POST" }); onOk(); } catch { setBusy(false); }
  };
  return (
    <div className="modal-wrap" role="dialog" aria-modal="true" aria-labelledby="waiver-title">
      <div className="box chan-modal">
        <h2 id="waiver-title" className="box-title">Avant votre premier post</h2>
        <div className="box-body">
          <p>La photo est livrée dès qu&apos;elle est tirée. Pour la recevoir tout de suite, la loi demande de renoncer au délai de rétractation de 14 jours.</p>
          <label className="wcheck">
            <input type="checkbox" checked={ticked} onChange={(e) => setTicked(e.target.checked)} />
            <span>Je demande la livraison immédiate du contenu numérique et je renonce à mon droit de rétractation (<Link href="/legal/cgv" target="_blank">CGV</Link>).</span>
          </label>
          <p className="modal-actions">
            <button onClick={onCancel}>Annuler</button>{" "}
            <button disabled={!ticked || busy} onClick={ok}>Continuer</button>
          </p>
        </div>
      </div>
    </div>
  );
}
