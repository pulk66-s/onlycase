"use client";

import type { MediaKind } from "@/lib/media";
import { useT } from "@/i18n/provider";
import { useEffect, type CSSProperties } from "react";

export type ZoomCard = { imageUrl: string; kind: MediaKind; title: string; number: number; tier: { label: string; color: string } };

/** A card full size: the whole media (not cropped), its details, and videos with their sound and controls. */
export function CardZoom({ card, onClose, badge, onReport }: { card: ZoomCard; onClose: () => void; badge?: string; onReport?: () => void }) {
  const t = useT();
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose]);
  return (
    <div className="czoom" style={{ "--rc": card.tier.color } as CSSProperties} onClick={onClose} role="dialog" aria-modal="true" aria-label={card.title}>
      <button className="btn btn-ghost btn-sm czoom-x" onClick={onClose} aria-label={t("Close")}>✕</button>
      <figure className="czoom-card" onClick={(e) => e.stopPropagation()}>
        {card.kind === "video"
          ? <video src={card.imageUrl} aria-label={card.title} controls autoPlay loop playsInline />
          // eslint-disable-next-line @next/next/no-img-element
          : <img src={card.imageUrl} alt={card.title} />}
        <figcaption>
          <span className="czoom-tier"><i className="dot" />{card.tier.label}</span>
          <b>#{card.number} · {card.title}</b>
          {(badge || onReport) && (
            <span className="czoom-extra">
              {badge && <span className="badge">{badge}</span>}
              {onReport && <button className="btn btn-ghost btn-sm" onClick={onReport}>{t("⚑ Report")}</button>}
            </span>
          )}
        </figcaption>
      </figure>
    </div>
  );
}
