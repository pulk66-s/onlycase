"use client";

import type { MediaKind } from "@/lib/media";
import { useT } from "@/i18n/provider";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode, type WheelEvent } from "react";

export type ZoomCard = {
  key: string; imageUrl: string; kind: MediaKind; title: string; number: number; tier: { label: string; color: string }; badge?: string;
  /** Shown with the foil sheen (the member owns a foil copy). */
  foil?: boolean;
};

/** Tilts a card towards the pointer (mouse, or a finger dragged up and down: sideways swipes still browse). */
function tiltTo(el: HTMLElement, e: PointerEvent) {
  const b = el.getBoundingClientRect();
  const px = Math.max(0, Math.min(1, (e.clientX - b.left) / b.width)), py = Math.max(0, Math.min(1, (e.clientY - b.top) / b.height));
  el.classList.add("tilting");
  el.style.setProperty("--ry", `${(px - 0.5) * 22}deg`);
  el.style.setProperty("--rx", `${(0.5 - py) * 22}deg`);
  el.style.setProperty("--hx", `${px * 100}%`);
  el.style.setProperty("--hy", `${py * 100}%`);
}
function untilt(el: HTMLElement) {
  el.classList.remove("tilting");
  for (const v of ["--rx", "--ry", "--hx", "--hy"]) el.style.removeProperty(v);
}

/** A key typed into a field (a report reason, a price…) is text, not a shortcut. */
const typing = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));

const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Cards full size: the whole media (not cropped), its details, and videos with their sound and controls.
 * Browse with a horizontal swipe/scroll, the arrows on screen or the keyboard; the media can go fullscreen (button or F).
 */
export function CardZoom({ cards, start = 0, onClose, onReport, actions }: {
  cards: ZoomCard[]; start?: number; onClose: () => void; onReport?: (card: ZoomCard) => void;
  /** Extra buttons under a card (e.g. decrafting a spare copy). */
  actions?: (card: ZoomCard) => ReactNode;
}) {
  const t = useT();
  const rootRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const videos = useRef(new Map<number, HTMLVideoElement>());
  const wheelLock = useRef(0);
  const [idx, setIdx] = useState(() => Math.min(Math.max(0, start), cards.length - 1));
  /** Real fullscreen, or the stand-in for browsers that can't put an element fullscreen (iPhone). */
  const [fs, setFs] = useState(false);
  const [immersive, setImmersive] = useState(false);
  const many = cards.length > 1;

  useLayoutEffect(() => {
    const tr = trackRef.current;
    if (tr) tr.scrollLeft = idx * tr.clientWidth;
    // only on open: afterwards the scroll position drives `idx`
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const go = useCallback((i: number) => {
    const tr = trackRef.current;
    if (!tr || i < 0 || i >= cards.length) return;
    tr.scrollTo({ left: i * tr.clientWidth, behavior: reducedMotion() ? "auto" : "smooth" });
  }, [cards.length]);
  const onScroll = () => {
    const tr = trackRef.current;
    if (!tr || !tr.clientWidth) return;
    const i = Math.round(tr.scrollLeft / tr.clientWidth);
    if (i !== idx && i >= 0 && i < cards.length) setIdx(i);
  };
  // a mouse wheel (vertical) moves one card at a time; trackpads scroll the track natively
  const onWheel = (e: WheelEvent) => {
    if (!many || Math.abs(e.deltaY) <= Math.abs(e.deltaX) || Math.abs(e.deltaY) < 20) return;
    const now = Date.now();
    if (now < wheelLock.current) return;
    wheelLock.current = now + 400;
    go(idx + Math.sign(e.deltaY));
  };

  // only the card on screen plays
  useEffect(() => {
    videos.current.forEach((v, i) => { if (i === idx) v.play().catch(() => {}); else v.pause(); });
  }, [idx]);

  useEffect(() => {
    const root = rootRef.current;
    const h = () => setFs(root !== null && document.fullscreenElement === root);
    document.addEventListener("fullscreenchange", h);
    return () => {
      document.removeEventListener("fullscreenchange", h);
      if (root && document.fullscreenElement === root) document.exitFullscreen().catch(() => {});
    };
  }, []);
  const toggleFullscreen = useCallback(() => {
    const root = rootRef.current;
    if (document.fullscreenElement) { document.exitFullscreen().catch(() => {}); return; }
    if (immersive) { setImmersive(false); return; }
    if (root?.requestFullscreen) { root.requestFullscreen().catch(() => setImmersive(true)); return; }
    // iPhone: only a video can go fullscreen (native player); a photo gets the in-page fullscreen instead
    const v = videos.current.get(idx) as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | undefined;
    if (v?.webkitEnterFullscreen) v.webkitEnterFullscreen();
    else setImmersive(true);
  }, [immersive, idx]);

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key === "Escape") { if (immersive) setImmersive(false); else if (!document.fullscreenElement) onClose(); }
      else if (e.key === "ArrowRight") { e.preventDefault(); go(idx + 1); }
      else if (e.key === "ArrowLeft") { e.preventDefault(); go(idx - 1); }
      else if ((e.key === "f" || e.key === "F") && !e.ctrlKey && !e.metaKey && !e.altKey && !e.repeat && !typing(e.target)) {
        e.preventDefault(); toggleFullscreen();
      }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose, go, idx, immersive, toggleFullscreen]);

  const full = fs || immersive;
  const card = cards[idx];

  return (
    <div ref={rootRef} className={`czoom${full ? " full" : ""}`} style={{ "--rc": card.tier.color } as CSSProperties} role="dialog" aria-modal="true" aria-label={card.title}>
      <div className="czoom-bar">
        {many && <span className="czoom-count">{idx + 1} / {cards.length}</span>}
        <button className="btn btn-ghost btn-sm" onClick={toggleFullscreen} aria-label={full ? t("Exit full screen") : t("Full screen")} title={`${full ? t("Exit full screen") : t("Full screen")} (F)`}>{full ? "⤡" : "⤢"}</button>
        {!full && <button className="btn btn-ghost btn-sm" onClick={onClose} aria-label={t("Close")}>✕</button>}
      </div>
      <div ref={trackRef} className="czoom-track" onScroll={onScroll} onWheel={onWheel}>
        {cards.map((c, i) => (
          <div key={c.key} className="czoom-slide" onClick={full ? undefined : onClose} style={{ "--rc": c.tier.color } as CSSProperties} aria-hidden={i !== idx}>
            {Math.abs(i - idx) <= 1 && (
              <figure className="czoom-card" onClick={(e) => e.stopPropagation()}>
                <div className={`czoom-media${c.foil ? " foil" : ""}`}
                  onPointerMove={full || reducedMotion() ? undefined : (e) => tiltTo(e.currentTarget, e)}
                  onPointerLeave={(e) => untilt(e.currentTarget)} onPointerCancel={(e) => untilt(e.currentTarget)}>
                  {c.kind === "video"
                    ? <video ref={(el) => { if (el) videos.current.set(i, el); else videos.current.delete(i); }} src={c.imageUrl} aria-label={c.title} controls autoPlay={i === idx} loop playsInline />
                    // eslint-disable-next-line @next/next/no-img-element
                    : <img src={c.imageUrl} alt={c.title} draggable={false} />}
                  {c.foil && <i className="foil-sheen" aria-hidden="true" />}
                </div>
                <figcaption>
                  <span className="czoom-tier"><i className="dot" />{c.tier.label}{c.foil && <span className="foil-tag">{t("Foil")}</span>}</span>
                  <b>#{c.number} · {c.title}</b>
                  {(c.badge || onReport || actions) && (
                    <span className="czoom-extra">
                      {c.badge && <span className="badge">{c.badge}</span>}
                      {actions?.(c)}
                      {onReport && <button className="btn btn-ghost btn-sm" onClick={() => onReport(c)}>{t("⚑ Report")}</button>}
                    </span>
                  )}
                </figcaption>
              </figure>
            )}
          </div>
        ))}
      </div>
      {many && idx > 0 && <button className="czoom-nav prev" onClick={() => go(idx - 1)} aria-label={t("Previous")}>‹</button>}
      {many && idx < cards.length - 1 && <button className="czoom-nav next" onClick={() => go(idx + 1)} aria-label={t("Next")}>›</button>}
    </div>
  );
}
