"use client";

import { useEffect, useState } from "react";
import { api, randomClientSeed, type Opening, type OpenResult } from "../types";
import { Media } from "../lab/shared";
import { chance, double, roman } from "./shared";

/** One sale in the room: a paid opening (one piece or a lot of ten) or a free one paid in tokens (craft). */
export type Sale = {
  id: string; kind: "open" | "craft"; slug: string; quantity: 1 | 10; lot: number;
  seriesSlug: string; seriesTitle: string; caseName: string; artist: string;
  /** Rows of the board, rarest last; `rate` is null for a token sale (the API gives no odds there). */
  tiers: { label: string; color: string; rate: number | null }[];
  /** Pieces in the series: the board's figures run within it. */
  pieces: number;
};

/** ouverture: the auctioneer opens the lot · encheres: the board runs · fois: going once, twice, three times · adjuge: the hammer falls · reveal: the piece is shown. */
type Phase = "ouverture" | "encheres" | "fois" | "adjuge" | "reveal" | "error";
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const CALLS = ["Une fois…", "Deux fois…", "Trois fois…"];

export function Saleroom({ sale, onClose, onAgain, onInventory }: { sale: Sale; onClose: () => void; onAgain: () => void; onInventory: () => void }) {
  const [phase, setPhase] = useState<Phase>("ouverture");
  const [call, setCall] = useState(0);
  const [res, setRes] = useState<OpenResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [board, setBoard] = useState({ n: 0, lamp: -1 });
  const [view, setView] = useState<Opening | null>(null);

  useEffect(() => {
    let alive = true;
    const idem = crypto.randomUUID();
    const url = sale.kind === "craft" ? `/api/cases/${sale.slug}/craft` : `/api/cases/${sale.slug}/open`;
    const post = () => api<OpenResult & { redirectUrl?: string }>(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": idem },
      body: sale.kind === "open" ? JSON.stringify({ quantity: sale.quantity }) : undefined,
    });
    // After a seed rotation, the browser picks the client seed once the new hash is published.
    const drawn = post().catch(async (e: Error & { code?: string }) => {
      if (e.code !== "CLIENT_SEED_REQUIRED") throw e;
      await api("/api/fairness/client-seed", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ clientSeed: randomClientSeed() }) });
      return post();
    });
    const slow = matchMedia("(prefers-reduced-motion: reduce)").matches ? 0.25 : 1;
    (async () => {
      await wait(1300 * slow); if (!alive) return;
      setPhase("encheres");
      const [r] = await Promise.all([drawn, wait(2400 * slow)]);
      if (!alive) return;
      if (r.redirectUrl) { location.href = r.redirectUrl; return; }
      setRes(r); setPhase("fois");
      for (let i = 0; i < CALLS.length; i++) { setCall(i); await wait(620 * slow); if (!alive) return; }
      setPhase("adjuge");
      await wait(1900 * slow); if (!alive) return;
      setPhase("reveal");
    })().catch((e: Error) => { if (alive) { setErr(e.message); setPhase("error"); } });
    return () => { alive = false; };
  }, [sale]);

  const best = res ? res.openings.reduce((a, o) => (o.tier.level > a.tier.level ? o : a), res.openings[0]) : null;

  // The board runs while bids come in, then settles on the best piece and its rarity.
  useEffect(() => {
    if (phase === "ouverture") return;
    if (phase !== "encheres") {
      if (best) queueMicrotask(() => setBoard({ n: best.photo.number, lamp: Math.max(0, sale.tiers.findIndex((t) => t.label === best.tier.label)) }));
      return;
    }
    const t = setInterval(() => setBoard({ n: 1 + Math.floor(Math.random() * sale.pieces), lamp: Math.floor(Math.random() * sale.tiers.length) }), 140);
    return () => clearInterval(t);
  }, [phase, best, sale.tiers, sale.pieces]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || (phase !== "reveal" && phase !== "error")) return;
      if (view) setView(null); else onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [phase, view, onClose]);

  const top = best?.tier.level ?? 0;
  const lotLabel = sale.kind === "craft" ? "Vacation aux jetons" : `Lot ${sale.lot}`;

  return (
    <div className={`v-room is-${phase} top-${top}${sale.quantity === 10 ? " is-lot" : ""}`} role="dialog" aria-modal="true" aria-label="Salle des ventes">
      <header className="v-room-head">
        <span>{lotLabel}</span>
        <span><i>{sale.seriesTitle}</i></span>
        <span>{sale.quantity === 10 ? "Vente en lot, dix pièces" : "Une pièce"}</span>
      </header>

      {phase !== "reveal" && phase !== "error" && (
        <div className="v-stage">
          <div className="v-rostrum" aria-hidden="true">
            <svg className="v-gavel" viewBox="0 0 200 120">
              <g className="v-gavel-arm">
                <rect x="96" y="22" width="9" height="92" rx="2" />
                <rect x="58" y="4" width="86" height="34" rx="6" />
                <rect x="64" y="4" width="6" height="34" className="ring" />
                <rect x="132" y="4" width="6" height="34" className="ring" />
              </g>
              <rect x="40" y="108" width="120" height="10" rx="2" className="v-block" />
            </svg>
            <p className="v-auctioneer" aria-live="polite">
              {phase === "ouverture" && <>{lotLabel}. <i>Nous ouvrons la vente.</i></>}
              {phase === "encheres" && <i>Les enchères sont portées…</i>}
              {phase === "fois" && <i key={call}>{CALLS[call]}</i>}
            </p>
          </div>

          {phase === "adjuge" && <p className="v-strike" role="status"><span>Adjugé</span></p>}

          <div className="v-board" aria-hidden="true">
            <div className="v-board-top">
              <span>Lot</span><Flaps text={sale.kind === "craft" ? "J" : String(sale.lot).padStart(2, "0")} />
              <span>Pièce n°</span><Flaps text={board.n ? String(board.n).padStart(2, "0") : "--"} />
            </div>
            <ol className="v-board-rows">
              {sale.tiers.map((t, i) => (
                <li key={t.label} className={board.lamp === i ? "lit" : ""} style={{ "--c": t.color } as React.CSSProperties}>
                  <i className="v-lamp" /><span>{t.label}</span><span className="v-board-odds">{t.rate != null ? chance(t.rate) : ""}</span>
                </li>
              ))}
            </ol>
          </div>
        </div>
      )}

      {phase === "reveal" && res && best && (
        <div className="v-reveal">
          {top >= 4 && <p className="v-banner">Record mondial pour l&apos;artiste</p>}
          {top === 3 && <p className="v-banner v-banner-soft">Sous les applaudissements de la salle</p>}
          {res.openings.length === 1 ? (
            <Plate o={best} big />
          ) : (
            <div className="v-lot-reveal">
              <ol className="v-plates">
                {res.openings.map((o, i) => (
                  <li key={o.index} style={{ "--d": `${i * 140}ms` } as React.CSSProperties}>
                    <button onClick={() => setView(o)} aria-label={`Voir ${o.photo.title}`}><Plate o={o} n={i + 1} /></button>
                  </li>
                ))}
              </ol>
              <table className="v-pv">
                <caption>Procès-verbal de la vente en lot</caption>
                <tbody>
                  {res.openings.map((o, i) => (
                    <tr key={o.index} style={{ "--d": `${i * 140}ms` } as React.CSSProperties} className={o === best ? "best" : ""}>
                      <td>{roman(i + 1)}</td>
                      <td>{o.photo.number}. <i>{o.photo.title}</i></td>
                      <td><i className="v-swatch" style={{ background: o.tier.color }} />{o.tier.label}</td>
                      <td>{o.isNew ? "Entrée en collection" : double(o.shardsGained)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {res.seriesCompleted && <p className="v-complete"><i>La suite est désormais complète.</i></p>}
          <div className="v-room-actions">
            <button className="v-btn light" onClick={onAgain}>{sale.kind === "craft" ? "Nouvelle vacation" : sale.quantity === 10 ? "Un autre lot" : "Lot suivant"}</button>
            <button className="v-btn ghost light" onClick={onInventory}>Voir la collection</button>
            <button className="v-btn ghost light" onClick={onClose}>Quitter la salle</button>
          </div>
        </div>
      )}

      {phase === "error" && (
        <div className="v-reveal">
          <p className="v-auctioneer"><i>La vente est suspendue.</i></p>
          <p className="v-room-error">{err}</p>
          <div className="v-room-actions"><button className="v-btn ghost light" onClick={onClose}>Quitter la salle</button></div>
        </div>
      )}

      {view && (
        <button className="v-room-zoom" onClick={() => setView(null)} aria-label="Fermer"><Plate o={view} big /></button>
      )}
    </div>
  );
}

/** Split-flap characters, as on the old saleroom boards: each one flips when it changes. */
function Flaps({ text }: { text: string }) {
  return (
    <span className="v-flaps">
      {[...text].map((ch, i) => <span className="v-flap" key={`${i}-${ch}`}>{ch}</span>)}
    </span>
  );
}

/** The piece, framed and matted, with its wall label. */
function Plate({ o, big = false, n }: { o: Opening; big?: boolean; n?: number }) {
  return (
    <figure className={`v-plate lvl-${o.tier.level}${big ? " big" : ""}`} style={{ "--c": o.tier.color } as React.CSSProperties}>
      <div className="v-frame"><Media src={o.photo.imageUrl} kind={o.photo.kind} alt={o.photo.title} /></div>
      <figcaption className="v-cartel">
        <b>{n ? `${roman(n)}. ` : ""}{o.photo.number}. <i>{o.photo.title}</i></b>
        <span><i className="v-swatch" style={{ background: o.tier.color }} />{o.tier.label}{big ? `, ${o.isNew ? "entrée en collection" : double(o.shardsGained).toLowerCase()}` : ""}</span>
      </figcaption>
    </figure>
  );
}
