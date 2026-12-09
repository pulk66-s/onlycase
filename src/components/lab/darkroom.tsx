"use client";

import { useEffect, useState } from "react";
import { api, randomClientSeed, type Opening, type OpenResult } from "../types";
import { frameNo, Mark, Media } from "./shared";
import { creditedOr } from "@/lib/draw/duplicates";

/** One trip to the darkroom: a paid opening (1 or 10) or a free one crafted with shards. */
export type Job = { id: string; kind: "open" | "craft"; slug: string; quantity: 1 | 10; seriesSlug: string; seriesTitle: string; caseName: string };

/** dim: the lights go off · expose: the enlarger burns the paper · develop: the image comes up under the safelight · lights: back to daylight. */
type Phase = "dim" | "expose" | "develop" | "lights" | "error";
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const STATUS: Record<Phase, string> = { dim: "Extinction", expose: "Exposition", develop: "Révélateur", lights: "Fixé", error: "Incident" };

export function Darkroom({ job, onClose, onAgain, onSheets }: { job: Job; onClose: () => void; onAgain: () => void; onSheets: () => void }) {
  const [phase, setPhase] = useState<Phase>("dim");
  const [res, setRes] = useState<OpenResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [zoom, setZoom] = useState<Opening | null>(null);

  useEffect(() => {
    let alive = true;
    const idem = crypto.randomUUID();
    const url = job.kind === "craft" ? `/api/cases/${job.slug}/craft` : `/api/cases/${job.slug}/open`;
    const call = () => api<OpenResult & { redirectUrl?: string }>(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": idem },
      body: job.kind === "open" ? JSON.stringify({ quantity: job.quantity }) : undefined,
    });
    // After a seed rotation, the browser picks the client seed once the new hash is published.
    const drawn = call().catch(async (e: Error & { code?: string }) => {
      if (e.code !== "CLIENT_SEED_REQUIRED") throw e;
      await api("/api/fairness/client-seed", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ clientSeed: randomClientSeed() }) });
      return call();
    });
    const slow = matchMedia("(prefers-reduced-motion: reduce)").matches ? 0.25 : 1;
    (async () => {
      await wait(900 * slow); if (!alive) return;
      setPhase("expose");
      const [r] = await Promise.all([drawn, wait(1500 * slow)]);
      if (!alive) return;
      if (r.redirectUrl) { location.href = r.redirectUrl; return; }
      setRes(r); setPhase("develop");
      // Ten prints come up one after the other (260 ms apart), each in 3.4 s.
      await wait((r.openings.length > 1 ? 5900 : 3800) * slow); if (!alive) return;
      setPhase("lights");
    })().catch((e: Error) => { if (alive) { setErr(e.message); setPhase("error"); } });
    return () => { alive = false; };
  }, [job]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && (phase === "lights" || phase === "error")) { if (zoom) setZoom(null); else onClose(); } };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [phase, zoom, onClose]);

  const best = res ? res.openings.reduce((a, o) => (o.tier.level > a.tier.level ? o : a), res.openings[0]) : null;
  const top = best?.tier.level ?? 0;

  return (
    <div className={`darkroom is-${phase} top-${top}`} role="dialog" aria-modal="true" aria-label="Chambre noire" style={{ "--tc": best?.tier.color ?? "#fff" } as React.CSSProperties}>
      <div className="safelight" aria-hidden="true" />
      <header className="dr-top">
        <span>Chambre noire</span>
        <span>{job.caseName}</span>
        <span className="dr-status" aria-live="polite">{STATUS[phase]}</span>
      </header>

      {phase === "expose" && (
        <div className="enlarger" aria-hidden="true">
          <div className="enlarger-head" />
          <div className="enlarger-beam" />
          <div className="enlarger-easel" />
        </div>
      )}

      {res && res.openings.length === 1 && <Print o={res.openings[0]} big />}
      {res && res.openings.length > 1 && (
        <div className="dr-sheet">
          {res.openings.map((o, i) => (
            <button key={o.index} className="dr-cell" style={{ "--d": `${i * 260}ms` } as React.CSSProperties} disabled={phase !== "lights"} onClick={() => setZoom(o)}>
              <Print o={o} />
            </button>
          ))}
        </div>
      )}

      {phase === "lights" && res && (
        <div className="dr-out">
          {res.seriesCompleted && <p className="dr-complete">Série complète<Mark /></p>}
          <div className="dr-actions">
            <button className="btn-develop" onClick={onAgain}><span>{job.kind === "craft" ? "Retirer" : job.quantity === 10 ? "Encore 10" : "Encore une"}</span></button>
            <button className="btn-line light" onClick={onSheets}><span>Voir la planche</span></button>
            <button className="btn-line light" onClick={onClose}><span>Sortir</span></button>
          </div>
        </div>
      )}

      {phase === "error" && (
        <div className="dr-out">
          <p className="dr-error">{err}</p>
          <div className="dr-actions"><button className="btn-line light" onClick={onClose}><span>Rallumer</span></button></div>
        </div>
      )}

      {zoom && (
        <button className="dr-zoom" onClick={() => setZoom(null)} aria-label="Fermer">
          <Print o={zoom} big />
        </button>
      )}
    </div>
  );
}

/** A print on fibre paper: monochrome red while it develops, its true colours and a rarity stamp once the lights are on. */
function Print({ o, big = false }: { o: Opening; big?: boolean }) {
  return (
    <figure className={`dr-print lvl-${o.tier.level}${big ? " big" : ""}`} style={{ "--tc": o.tier.color } as React.CSSProperties}>
      <div className="dr-paper">
        <Media className="dr-img" src={o.photo.imageUrl} kind={o.photo.kind} alt={o.photo.title} />
        <span className="dr-sheen" aria-hidden="true" />
      </div>
      <figcaption>
        <span className="dr-no">N° {frameNo(o.photo.number)}</span>
        <span className="dr-title">{o.photo.title}</span>
      </figcaption>
      <div className="stamp">
        <b>{o.tier.label}</b>
        <span>{o.isNew ? "Nouvelle" : creditedOr(o, (n) => `Double +${n} éclats`, "Double")}</span>
      </div>
    </figure>
  );
}
