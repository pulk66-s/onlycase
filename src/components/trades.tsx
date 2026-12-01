"use client";

import { useCallback, useEffect, useState, type CSSProperties, type ReactNode } from "react";
import type { MediaKind } from "@/lib/media";
import { LOCALE_FORMAT_TAGS } from "@/i18n/config";
import { useLocale, useT } from "@/i18n/provider";
import { CardZoom, type ZoomCard } from "./card-zoom";
import { Media } from "./media";
import { api, type MyCollection } from "./types";

/** `imageUrl`/`thumbUrl`: only for photos the viewer owns. */
type TradePhoto = {
  /** `key` identifies the copy in an offer: a foil copy and a regular one of the same photo are two entries. */
  id: string; key: string; foil: boolean; number: number; title: string; kind: MediaKind; rarity: { label: string; color: string }; series: { slug: string; title: string };
  thumbUrl: string | null; imageUrl: string | null;
};
type Offer = {
  id: string; sent: boolean; with: string; status: "PENDING" | "ACCEPTED" | "DECLINED" | "CANCELLED" | "UNAVAILABLE" | "EXPIRED";
  createdAt: string; expiresAt: string; give: TradePhoto[]; get: (TradePhoto & { isNew: boolean })[]; available: boolean;
};
type Trades = { optedIn: boolean; canTrade: boolean; received: Offer[]; sent: Offer[]; history: Offer[] };
type Partner = { username: string; theirSpares: (TradePhoto & { missingForMe: boolean })[]; mySpares: (TradePhoto & { missingForThem: boolean })[] };

/** Same limit as the server (src/server/trades.ts). */
const MAX_PER_SIDE = 5;
const STATUS_LABEL: Record<Offer["status"], string> = {
  PENDING: "Waiting", ACCEPTED: "Accepted", DECLINED: "Declined", CANCELLED: "Withdrawn", UNAVAILABLE: "No longer possible", EXPIRED: "Expired",
};
const post = (url: string, body: unknown, method = "POST") => api(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** Trading tab: swap spare copies with other members, photos for photos. */
export function TradesView({ toast, onChanged }: { toast: (m: string) => void; onChanged: () => void }) {
  const t = useT();
  const [data, setData] = useState<Trades | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    api<Trades>("/api/trades").then(setData).catch((e) => toast((e as Error).message));
  }, [toast]);
  useEffect(() => { queueMicrotask(load); }, [load]);

  /** Runs an action, then reloads the page data and the badge. */
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try { await fn(); toast(ok); } catch (e) { toast((e as Error).message); } finally { setBusy(false); load(); onChanged(); }
  };

  if (!data) return <p className="section note">{t("Loading…")}</p>;
  if (!data.optedIn) return <OptIn canTrade={data.canTrade} busy={busy} onStart={() => run(() => post("/api/trades/settings", { optIn: true }, "PUT"), t("Trading is on"))} />;

  return (
    <div className="trades">
      {data.received.length > 0 && (
        <section className="section">
          <h2>{t("Offers for you")}</h2>
          {data.received.map((o) => (
            <OfferCard key={o.id} offer={o}>
              <button className="btn btn-primary btn-sm" disabled={busy || !o.available} onClick={() => run(() => post(`/api/trades/${o.id}`, { action: "accept" }), t("Trade done ✓"))}>{t("Accept")}</button>
              <button className="btn btn-outline btn-sm" disabled={busy} onClick={() => run(() => post(`/api/trades/${o.id}`, { action: "decline" }), t("Offer declined"))}>{t("Decline")}</button>
            </OfferCard>
          ))}
        </section>
      )}
      {data.sent.length > 0 && (
        <section className="section">
          <h2>{t("Your offers")}</h2>
          {data.sent.map((o) => (
            <OfferCard key={o.id} offer={o}>
              <button className="btn btn-outline btn-sm" disabled={busy} onClick={() => run(() => post(`/api/trades/${o.id}`, { action: "cancel" }), t("Offer withdrawn"))}>{t("Withdraw")}</button>
            </OfferCard>
          ))}
        </section>
      )}
      <FindTrade toast={toast} onSent={() => { load(); onChanged(); }} />
      {data.history.length > 0 && (
        <section className="section">
          <details>
            <summary><h2 className="inline">{t("History")}</h2></summary>
            {data.history.map((o) => <OfferCard key={o.id} offer={o} />)}
          </details>
        </section>
      )}
      <section className="section">
        <p className="note">{t("Only your spare copies can be traded: you always keep at least one copy of every photo. Photos for photos only, never money.")}</p>
        <button className="btn btn-outline btn-sm danger" disabled={busy} onClick={() => {
          if (confirm(t("Stop trading? Your open offers, sent and received, will be withdrawn."))) run(() => post("/api/trades/settings", { optIn: false }, "PUT"), t("Trading is off"));
        }}>{t("Stop trading")}</button>
      </section>
    </div>
  );
}

function OptIn({ canTrade, busy, onStart }: { canTrade: boolean; busy: boolean; onStart: () => void }) {
  const t = useT();
  return (
    <section className="section trade-intro">
      <h2>{t("Trade your duplicates")}</h2>
      <ul className="trade-rules">
        <li>{t("Swap your spare copies with other collectors to fill the gaps in your collections.")}</li>
        <li>{t("Only spare copies change hands: you always keep at least one copy of every photo.")}</li>
        <li>{t("Photos for photos only: no money, no shards. Both sides give at least one photo.")}</li>
        <li>{t("Other traders see your username and your spare copies. You can stop at any time.")}</li>
      </ul>
      {!canTrade && <p className="warn">{t("Your age must be verified before you can trade.")}</p>}
      <button className="btn btn-primary" disabled={busy || !canTrade} onClick={onStart}>{t("Start trading")}</button>
    </section>
  );
}

function OfferCard({ offer: o, children }: { offer: Offer; children?: ReactNode }) {
  const t = useT();
  const locale = useLocale();
  const date = (iso: string) => new Date(iso).toLocaleDateString(LOCALE_FORMAT_TAGS[locale], { day: "numeric", month: "short" });
  return (
    <div className="offer">
      <div className="offer-head">
        <b>{o.sent ? t("To @{name}", { name: o.with }) : t("From @{name}", { name: o.with })}</b>
        <small>
          {o.status === "PENDING" ? t("until {date}", { date: date(o.expiresAt) }) : `${t(STATUS_LABEL[o.status])} · ${date(o.createdAt)}`}
        </small>
      </div>
      <div className="offer-sides">
        <div><small>{t("You give")}</small><Tiles photos={o.give} /></div>
        <span className="offer-arrow" aria-hidden>⇄</span>
        <div><small>{t("You get")}</small><Tiles photos={o.get} /></div>
      </div>
      {o.status === "PENDING" && !o.available && <p className="warn">{t("A spare copy in this offer is no longer available.")}</p>}
      {children && <div className="offer-actions">{children}</div>}
    </div>
  );
}

function Tiles({ photos, picked, onPick, flag }: { photos: (TradePhoto & { isNew?: boolean })[]; picked?: Set<string>; onPick?: (id: string) => void; flag?: (p: TradePhoto) => boolean }) {
  const t = useT();
  /** Full-size view: browses the photos of this group the viewer owns, from `zoom`. */
  const [zoom, setZoom] = useState<number | null>(null);
  const viewable: ZoomCard[] = photos.flatMap((p) => p.imageUrl
    ? [{ key: p.key, imageUrl: p.imageUrl, kind: p.kind, title: p.title, number: p.number, tier: p.rarity, badge: p.series.title, foil: p.foil }]
    : []);
  const view = (id: string) => { const i = viewable.findIndex((v) => v.key === id); if (i >= 0) setZoom(i); };
  return (
    <div className="ptiles">
      {photos.map((p) => {
        const on = picked?.has(p.key);
        const body = (
          <>
            <span className="ptile-img">
              {p.thumbUrl
                // eslint-disable-next-line @next/next/no-img-element
                ? <img src={p.thumbUrl} alt="" loading="lazy" draggable={false} />
                : p.imageUrl && p.kind === "video" ? <Media src={p.imageUrl} kind="video" alt="" thumb /> : <span aria-hidden>#{p.number}</span>}
              {p.foil && <i className="foil-sheen" aria-hidden="true" />}
              {(p.isNew || flag?.(p)) && <span className="ptile-new">{t("New")}</span>}
            </span>
            <span className="ptile-name">#{p.number} {p.title}</span>
            <span className="ptile-rarity">{p.rarity.label}{p.foil && <> · <b className="foil-text">{t("Foil")}</b></>}</span>
          </>
        );
        const style = { "--c": p.rarity.color } as CSSProperties;
        const zoomable = p.imageUrl !== null;
        const foil = p.foil ? " foil" : "";
        if (!onPick) {
          return zoomable
            ? <button key={p.key} type="button" className={`ptile zoomable${foil}`} style={style} aria-label={t("View full size")} onClick={() => view(p.key)}>{body}</button>
            : <span key={p.key} className={`ptile${foil}`} style={style}>{body}</span>;
        }
        return (
          <span key={p.key} className="ptile-wrap">
            <button type="button" className={`ptile pick${on ? " on" : ""}${foil}`} style={style} aria-pressed={on} onClick={() => onPick(p.key)}>{body}</button>
            {zoomable && <button type="button" className="ptile-zoom" aria-label={t("View full size")} title={t("View full size")} onClick={() => view(p.key)}>⤢</button>}
          </span>
        );
      })}
      {zoom !== null && viewable.length > 0 && <CardZoom cards={viewable} start={zoom} onClose={() => setZoom(null)} />}
    </div>
  );
}

/** Pick a collection, see who can trade with me in it, and compose an offer. */
function FindTrade({ toast, onSent }: { toast: (m: string) => void; onSent: () => void }) {
  const t = useT();
  const [collections, setCollections] = useState<MyCollection[] | null>(null);
  const [slug, setSlug] = useState<string | null>(null);
  const [result, setResult] = useState<{ slug: string; mySpareCount: number; partners: Partner[] } | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    api<{ collections: MyCollection[] }>("/api/me/collections").then((r) => {
      setCollections(r.collections);
      setSlug((s) => s ?? r.collections[0]?.slug ?? null);
    }).catch(() => setCollections([]));
  }, []);
  useEffect(() => {
    if (!slug) return;
    api<{ mySpareCount: number; partners: Partner[] }>(`/api/trades/partners?series=${encodeURIComponent(slug)}`)
      .then((r) => setResult({ slug, ...r }))
      .catch((e) => { setResult({ slug, mySpareCount: 0, partners: [] }); toast((e as Error).message); });
  }, [slug, toast]);

  if (!collections) return <p className="section note">{t("Loading…")}</p>;
  if (collections.length === 0) return <section className="section"><h2>{t("Find a trade")}</h2><p className="note">{t("Open a few cases first: your duplicates become trade material.")}</p></section>;
  const res = result?.slug === slug ? result : null;
  return (
    <section className="section">
      <h2>{t("Find a trade")}</h2>
      <div className="filters">
        {collections.map((c) => (
          <button key={c.slug} className={`fchip${slug === c.slug ? " on" : ""}`} onClick={() => { setSlug(c.slug); setOpen(null); }}>{c.title}</button>
        ))}
      </div>
      {!res && <p className="note">{t("Loading…")}</p>}
      {res && res.mySpareCount === 0 && <p className="note">{t("You have no spare copy in this collection yet: you can't make an offer here.")}</p>}
      {res && res.mySpareCount > 0 && res.partners.length === 0 && <p className="note">{t("No other trader has a spare copy in this collection right now.")}</p>}
      {res && res.mySpareCount > 0 && res.partners.map((p) => {
        const missing = p.theirSpares.filter((s) => s.missingForMe).length;
        return (
          <div key={p.username} className="partner">
            <div className="admin-row">
              <div>
                <b>@{p.username}</b>
                <small>{missing > 0 ? t("{n} spare copies you're missing", { n: missing }) : t("{n} spare copies", { n: p.theirSpares.length })}</small>
              </div>
              <button className="btn btn-outline btn-sm" onClick={() => setOpen(open === p.username ? null : p.username)}>{open === p.username ? t("Close") : t("Propose")}</button>
            </div>
            {open === p.username && <Composer partner={p} toast={toast} onSent={() => { setOpen(null); onSent(); }} />}
          </div>
        );
      })}
    </section>
  );
}

function Composer({ partner, toast, onSent }: { partner: Partner; toast: (m: string) => void; onSent: () => void }) {
  const t = useT();
  const [give, setGive] = useState<Set<string>>(new Set());
  const [take, setTake] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const toggle = (set: Set<string>, update: (s: Set<string>) => void) => (id: string) => {
    const next = new Set(set);
    if (next.has(id)) next.delete(id);
    else if (next.size < MAX_PER_SIDE) next.add(id);
    else { toast(t("At most {max} photos on each side.", { max: MAX_PER_SIDE })); return; }
    update(next);
  };
  const send = async () => {
    setBusy(true);
    try {
      await post("/api/trades", { to: partner.username, give: [...give], take: [...take] });
      toast(t("Offer sent to @{name}", { name: partner.username }));
      onSent();
    } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="composer">
      <small>{t("You get (their spare copies)")}</small>
      <Tiles photos={partner.theirSpares} picked={take} onPick={toggle(take, setTake)} flag={(p) => partner.theirSpares.some((s) => s.id === p.id && s.missingForMe)} />
      <small>{t("You give (your spare copies)")}</small>
      <Tiles photos={partner.mySpares} picked={give} onPick={toggle(give, setGive)} />
      <button className="btn btn-primary btn-sm" disabled={busy || give.size === 0 || take.size === 0} onClick={send}>
        {t("Send the offer · {give} ⇄ {take}", { give: give.size, take: take.size })}
      </button>
    </div>
  );
}
