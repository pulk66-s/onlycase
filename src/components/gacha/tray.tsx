"use client";

import { useEffect, useRef, useState } from "react";
import { api, randomClientSeed, type Opening, type OpenResult } from "../types";
import { frameNo, Media } from "../lab/shared";
import { click } from "./machine";
import { creditedOr } from "@/lib/draw/duplicates";

/** One pull: a paid one (1 coin or the 10連) or a free one exchanged for medals. */
export type Pull = { id: string; kind: "open" | "craft"; slug: string; quantity: 1 | 10; seriesSlug: string; caseName: string };

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * The take-out port: the capsules rattle down (ガラガラ), land in the tray, and each one is twisted open
 * to pop out its card. Ten capsules can be popped one by one or all at once.
 */
export function Tray({ pull, onClose, onAgain, onShelf }: { pull: Pull; onClose: () => void; onAgain: () => void; onShelf: () => void }) {
  const [res, setRes] = useState<OpenResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState<Set<number>>(new Set());
  const [zoom, setZoom] = useState<Opening | null>(null);

  useEffect(() => {
    let alive = true;
    const idem = crypto.randomUUID();
    const url = pull.kind === "craft" ? `/api/cases/${pull.slug}/craft` : `/api/cases/${pull.slug}/open`;
    const call = () => api<OpenResult & { redirectUrl?: string }>(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": idem },
      body: pull.kind === "open" ? JSON.stringify({ quantity: pull.quantity }) : undefined,
    });
    // After a seed rotation, the browser picks the client seed once the new hash is published.
    const drawn = call().catch(async (e: Error & { code?: string }) => {
      if (e.code !== "CLIENT_SEED_REQUIRED") throw e;
      await api("/api/fairness/client-seed", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ clientSeed: randomClientSeed() }) });
      return call();
    });
    const slow = matchMedia("(prefers-reduced-motion: reduce)").matches ? 0.2 : 1;
    Promise.all([drawn, wait(1100 * slow)]).then(([r]) => {
      if (!alive) return;
      if (r.redirectUrl) { location.href = r.redirectUrl; return; }
      setRes(r);
    }).catch((e: Error) => { if (alive) setErr(e.message); });
    return () => { alive = false; };
  }, [pull]);

  const pop = (i: number) => {
    click(520, 0.08, 0.25);
    setOpen((s) => new Set(s).add(i));
  };
  const all = async () => {
    if (!res) return;
    for (const o of res.openings) {
      if (open.has(o.index)) continue;
      pop(o.index);
      await wait(140);
    }
  };

  const done = !!res && open.size === res.openings.length;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (zoom) setZoom(null); else if (done || err) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [zoom, done, err, onClose]);

  const best = res && done ? res.openings.reduce((a, o) => (o.tier.level > a.tier.level ? o : a), res.openings[0]) : null;
  const ten = pull.quantity === 10 && pull.kind === "open";

  return (
    <div className={`tray${best ? ` top-${best.tier.level}` : ""}`} role="dialog" aria-modal="true" aria-label="Bac de sortie" style={{ "--tc": best?.tier.color ?? "transparent" } as React.CSSProperties}>
      <header className="tray-top">
        <span className="tray-tag">取出口</span>
        <span>{pull.caseName}</span>
        <span aria-live="polite">{err ? "En panne" : !res ? "ガラガラ…" : done ? "Fini" : ten ? `${open.size}/10 ouvertes` : "Tourne la capsule"}</span>
      </header>

      {!res && !err && <p className="rattle" aria-hidden="true"><span>ガ</span><span>ラ</span><span>ガ</span><span>ラ</span></p>}

      {res && res.openings.length === 1 && (
        <div className="tray-one">
          {open.has(res.openings[0].index)
            ? <Card o={res.openings[0]} big />
            : <Twist o={res.openings[0]} onOpen={() => pop(res.openings[0].index)} />}
        </div>
      )}

      {res && res.openings.length > 1 && (
        <div className="tray-ten">
          {res.openings.map((o, i) => (
            <div key={o.index} className="tray-cell" style={{ "--d": `${i * 120}ms` } as React.CSSProperties}>
              {open.has(o.index)
                ? <button className="tray-card" onClick={() => setZoom(o)} aria-label={`Agrandir ${o.photo.title}`}><Card o={o} /></button>
                : <button className="capsule small" style={{ "--c": o.tier.color } as React.CSSProperties} onClick={() => pop(o.index)} aria-label={`Ouvrir la capsule ${i + 1}`}><i className="cap-top" /><i className="cap-bot" /></button>}
            </div>
          ))}
        </div>
      )}

      {res && !done && res.openings.length > 1 && (
        <div className="tray-actions"><button className="g-btn" onClick={all}>Tout ouvrir</button></div>
      )}

      {done && res && (
        <div className="tray-out">
          {res.seriesCompleted && <p className="comp">コンプリート<small>série complète</small></p>}
          <div className="tray-actions">
            <button className="g-btn red" onClick={onAgain}>{pull.kind === "craft" ? "Échanger encore" : ten ? "Encore un 10連" : "Encore une"}</button>
            <button className="g-btn" onClick={onShelf}>Voir la vitrine</button>
            <button className="g-btn ghost" onClick={onClose}>Fermer</button>
          </div>
        </div>
      )}

      {err && (
        <div className="tray-out">
          <p className="tray-err">{err}</p>
          <div className="tray-actions"><button className="g-btn" onClick={onClose}>Fermer</button></div>
        </div>
      )}

      {zoom && (
        <button className="tray-zoom" onClick={() => setZoom(null)} aria-label="Fermer">
          <Card o={zoom} big />
        </button>
      )}
    </div>
  );
}

/** The big capsule: drag sideways to twist the two halves apart (or press Enter / the button). */
function Twist({ o, onOpen }: { o: Opening; onOpen: () => void }) {
  const [a, setA] = useState(0);
  const from = useRef<number | null>(null);
  const went = useRef(0);
  const turn = (deg: number) => {
    const next = Math.max(0, Math.min(100, deg));
    if (Math.floor(next / 25) > Math.floor(went.current / 25)) click(2400, 0.02, 0.12);
    went.current = next;
    setA(next);
    if (next >= 100) onOpen();
  };
  return (
    <div className="twist">
      <button
        type="button"
        className="capsule big"
        style={{ "--c": o.tier.color, "--t": `${a}deg` } as React.CSSProperties}
        aria-label="Capsule fermée. Glisser ou Entrée pour l'ouvrir."
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); from.current = e.clientX - went.current * 2; }}
        onPointerMove={(e) => { if (from.current !== null) turn((e.clientX - from.current) / 2); }}
        onPointerUp={() => { from.current = null; if (went.current < 100) turn(0); }}
        onPointerCancel={() => { from.current = null; turn(0); }}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); turn(100); } }}
      >
        <i className="cap-top" /><i className="cap-bot" /><i className="cap-seam" />
      </button>
      <p className="twist-hint" aria-hidden="true"><span>ひねる</span> glisse pour tourner</p>
      <button type="button" className="g-btn ghost small" onClick={() => turn(100)}>Ouvrir</button>
    </div>
  );
}

/** The insert card found in the capsule: the photo, its number, the rarity band; foil on the rarest. */
export function Card({ o, big = false }: { o: Opening; big?: boolean }) {
  const [p, setP] = useState({ x: 50, y: 50 });
  const lvl = o.tier.level;
  return (
    <figure
      className={`card lvl-${lvl}${big ? " big" : ""}`}
      style={{ "--tc": o.tier.color, "--mx": `${p.x}%`, "--my": `${p.y}%` } as React.CSSProperties}
      onPointerMove={lvl >= 4 ? (e) => { const b = e.currentTarget.getBoundingClientRect(); setP({ x: ((e.clientX - b.left) / b.width) * 100, y: ((e.clientY - b.top) / b.height) * 100 }); } : undefined}
    >
      <div className="card-img">
        <Media src={o.photo.imageUrl} kind={o.photo.kind} alt={o.photo.title} />
        {lvl >= 4 && <span className="foil" aria-hidden="true" />}
      </div>
      <figcaption>
        <span className="card-no">No.{frameNo(o.photo.number)}</span>
        <span className="card-title">{o.photo.title}</span>
      </figcaption>
      <span className="card-band">{o.tier.label}</span>
      {o.isNew ? <span className="card-new" title="Nouvelle">新</span> : <span className="card-dup">{creditedOr(o, (n) => `ダブり +${n}`, "ダブり")}</span>}
      {lvl >= 3 && <span className="card-atari">当たり</span>}
    </figure>
  );
}
