"use client";

import { createContext, useContext, useState, useSyncExternalStore, type ReactNode } from "react";
import { useT } from "@/i18n/provider";
import { feedSlots, stillHidden } from "@/lib/sponsored";
import { useFlags } from "./flags";
import { Pack } from "./pack";
import { eur, type MarketCase } from "./types";

/*
 * Sponsored slots (flag `sponsored`, rules in src/lib/sponsored.ts): a column on the right of Explore on wide screens and a
 * strip in the Explore list. Never a pop-up: each slot sits in the page, says « Sponsored », names the advertiser, explains
 * why it is shown and can be hidden for a day. While the flag is off nobody sees them, admins included; once it is on, admins
 * also get a design picker.
 *
 * For members, only what exists fills a slot: OnlyCase's own house ads until a campaign or a creator boost is sold; the
 * network slot stays empty until a cookie consent is wired. The other designs are shown to admins only, to be judged.
 */

/** What an admin previews: every design at once (« mix »), what members get today, one design, or nothing. */
export const PREVIEWS = ["mix", "member", "creator", "partner", "house", "network", "off"] as const;
export type Preview = (typeof PREVIEWS)[number];
type Design = Exclude<Preview, "mix" | "member" | "off">;
/** The order the designs take in the feed strips while previewing the mix. */
const MIX: Design[] = ["creator", "partner", "house", "network"];

type Ctx = { admin: boolean; onOpenCase: (slug: string) => void; onStudio: (() => void) | null };
const AdsContext = createContext<Ctx>({ admin: false, onOpenCase: () => {}, onStudio: null });
export const AdsProvider = ({ value, children }: { value: Ctx; children: ReactNode }) => <AdsContext.Provider value={value}>{children}</AdsContext.Provider>;

/* ---------- Small browser stores: the admin's preview choice, the hidden slots, the drops a creator slot can show ---------- */

const PREVIEW_KEY = "oc_ads_preview";
const HIDDEN_KEY = "oc_ads_hidden";
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
const read = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const write = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* private mode: the choice lasts the page */ } emit(); };

let pool: MarketCase[] = [];
/** Explore hands over the drops it lists: the creator design (admin preview) shows one of them. */
export function publishAdPool(cases: MarketCase[]) {
  const next = cases.filter((c) => c.series.coverUrl).slice(0, 24);
  if (next.length === pool.length && next.every((c, i) => c.slug === pool[i]?.slug)) return;
  pool = next;
  emit();
}

function usePreview(): [Preview, (p: Preview) => void] {
  const raw = useSyncExternalStore(subscribe, () => read(PREVIEW_KEY), () => null);
  const p = (PREVIEWS as readonly string[]).includes(raw ?? "") ? (raw as Preview) : "mix";
  return [p, (v) => write(PREVIEW_KEY, v)];
}

function useHidden(id: string): [boolean, () => void, () => void] {
  const raw = useSyncExternalStore(subscribe, () => read(HIDDEN_KEY), () => null);
  let map: Record<string, number> = {};
  try { map = raw ? JSON.parse(raw) : {}; } catch { map = {}; }
  // eslint-disable-next-line react-hooks/purity -- a day-long window: the render-time clock is precise enough
  const hidden = stillHidden(map[id] ?? null, Date.now());
  return [hidden, () => write(HIDDEN_KEY, JSON.stringify({ ...map, [id]: Date.now() })), () => write(HIDDEN_KEY, "{}")];
}

/** Whether slots show at all, and for an admin which design is previewed. */
function useAds() {
  const flags = useFlags();
  const { admin } = useContext(AdsContext);
  const [preview, setPreview] = usePreview();
  // Nothing at all while the flag is off (Hugo, 16/12: « Enlève les pubs pour l'instant »). Once it is on, an admin keeps
  // the layout (and the picker) even with « off », so the slots can be shown again.
  const active = flags.sponsored;
  return { active, admin, preview, setPreview, flagOn: flags.sponsored, shown: active && (!admin || preview !== "off") };
}

/** The design a slot shows: the admin's choice, else (members, and « member » preview) OnlyCase's own house ad. */
function designFor(preview: Preview, admin: boolean, mixIndex: number, place: "rail" | "feed"): Design {
  if (!admin || preview === "member" || preview === "off") return "house";
  if (preview === "mix") return place === "rail" ? "creator" : MIX[mixIndex % MIX.length];
  return preview;
}

/* ---------- Layout: the column on the right (wide screens only) ---------- */

/** Wraps a page that may carry the right-hand column. Without slots, the page is rendered as it was. */
export function AdLayout({ children }: { children: ReactNode }) {
  const { active } = useAds();
  if (!active) return <>{children}</>;
  return (
    <div className="ad-layout">
      <div className="ad-main">{children}</div>
      <AdRail />
    </div>
  );
}

function AdRail() {
  const t = useT();
  const { admin, preview, setPreview, shown } = useAds();
  return (
    <aside className="ad-rail" aria-label={t("Sponsored")}>
      {admin && <PreviewBar preview={preview} onChange={setPreview} />}
      {shown && <Slot id="rail" design={designFor(preview, admin, 0, "rail")} place="rail" />}
    </aside>
  );
}

/* ---------- The strip in the feed ---------- */

/** The indexes of a list after which a strip goes (empty while slots are off). */
export function useFeedSlots(count: number): Set<number> {
  const { active } = useAds();
  return new Set(active ? feedSlots(count) : []);
}

/** A strip between two rows of cases; `n` is its rank in the list (0, 1, 2…). */
export function AdStrip({ n }: { n: number }) {
  const { admin, preview, setPreview, shown } = useAds();
  if (!shown && !(admin && n === 0)) return null;
  return (
    <div className="ad-strip-wrap">
      {/* Phones and narrow windows have no column: the design picker sits on the first strip. */}
      {admin && n === 0 && <div className="ad-strip-bar"><PreviewBar preview={preview} onChange={setPreview} /></div>}
      {shown && <Slot id={`feed-${n}`} design={designFor(preview, admin, n, "feed")} place="feed" pick={n} />}
    </div>
  );
}

/* ---------- One slot: the frame shared by every design ---------- */

function Slot({ id, design, place, pick = 0 }: { id: string; design: Design; place: "rail" | "feed"; pick?: number }) {
  const t = useT();
  const { admin } = useContext(AdsContext);
  const [hidden, hide, unhide] = useHidden(id);
  const [why, setWhy] = useState(false);
  const cases = useSyncExternalStore(subscribe, () => pool, () => pool);
  const kase = cases.length ? cases[(pick * 5 + (place === "rail" ? 3 : 0)) % cases.length] : null;
  // The creator design needs a drop with a cover; without one (an empty catalogue) the house ad stands in.
  const d: Design = design === "creator" && !kase ? "house" : design;

  if (hidden) {
    return admin ? <button type="button" className="ad-restore" onClick={unhide}>{t("Hidden for a day · show again")}</button> : null;
  }

  const advertiser = d === "creator" && kase ? kase.creator.displayName : d === "partner" ? t("Partner brand") : d === "network" ? t("Ad network") : "OnlyCase";
  const reason = d === "network"
    ? t("Banner from an ad network, loaded only if you accepted advertising cookies. Banners only: never a pop-up or a new window.")
    : d === "creator"
      ? t("This creator paid to show this drop here. Chosen from the page you are on, never from your history.")
      : d === "partner"
        ? t("A campaign sold directly by OnlyCase and served by OnlyCase: no tracker, the advertiser only learns how many people saw or clicked it.")
        : t("An OnlyCase message, shown in place of an ad. Never chosen from your history.");

  return (
    <section className={`ad ad-${place} ad-${d}`} aria-label={t("Sponsored")}>
      <header className="ad-head">
        <span className="ad-label">{t("Sponsored")} · <b>{advertiser}</b></span>
        <span className="ad-tools">
          <button type="button" className="ad-why" aria-expanded={why} onClick={() => setWhy((w) => !w)}>{t("Why?")}</button>
          <button type="button" className="ad-x" onClick={hide} title={t("Hide for a day")} aria-label={t("Hide for a day")}>✕</button>
        </span>
      </header>
      {why && <p className="ad-reason">{reason}</p>}
      {d === "creator" && kase && <CreatorDesign c={kase} place={place} />}
      {d === "partner" && <PartnerDesign place={place} />}
      {d === "house" && <HouseDesign place={place} />}
      {d === "network" && <NetworkDesign place={place} />}
    </section>
  );
}

/* ---------- The designs ---------- */

/** A creator's sponsored drop: looks like a case card, with the « Sponsored » frame. */
function CreatorDesign({ c, place }: { c: MarketCase; place: "rail" | "feed" }) {
  const t = useT();
  const { onOpenCase } = useContext(AdsContext);
  return (
    <button type="button" className={`ad-body ad-creator-body ${place}`} onClick={() => onOpenCase(c.slug)}>
      <span className="ad-cover">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {c.series.coverUrl ? <img src={c.series.coverUrl} alt="" /> : <Pack title={c.series.title} still />}
      </span>
      <span className="ad-text">
        <b className="ad-title">{c.name}</b>
        <span className="ad-sub">{c.series.title} · {t("by")} {c.creator.displayName}</span>
        <span className="ad-sub">{t("{price} per case", { price: eur(c.priceCents) })}</span>
        <span className="btn btn-primary btn-sm ad-cta">{t("See the case")}</span>
      </span>
    </button>
  );
}

/** A brand's banner sold directly: the brand's own image in production; here the frame with its sizes, to judge the place. */
function PartnerDesign({ place }: { place: "rail" | "feed" }) {
  const t = useT();
  return (
    <div className={`ad-body ad-partner-body ${place}`}>
      <span className="ad-partner-mark" aria-hidden>◆</span>
      <span className="ad-text">
        <b className="ad-title">{t("Your brand here")}</b>
        <span className="ad-sub">{place === "rail" ? "300 × 600" : t("728 × 90 on a computer · 320 × 100 on a phone")}</span>
        <span className="ad-sub">{t("Lingerie, wellness, accessories… sold directly, served by OnlyCase, no tracker.")}</span>
        <span className="btn btn-outline btn-sm ad-cta">{t("Discover")}</span>
      </span>
    </div>
  );
}

/** OnlyCase's own message, what members see until a slot is sold. */
function HouseDesign({ place }: { place: "rail" | "feed" }) {
  const t = useT();
  const { onStudio } = useContext(AdsContext);
  return (
    <div className={`ad-body ad-house-body ${place}`}>
      <span className="ad-house-art" aria-hidden><Pack title="OnlyCase" still /></span>
      <span className="ad-text">
        <b className="ad-title">{t("Create your own drops")}</b>
        <span className="ad-sub">{t("Open your creator studio: your photos, your rarities, your prices.")}</span>
        {onStudio && <button type="button" className="btn btn-primary btn-sm ad-cta" onClick={onStudio}>{t("Become a creator")}</button>}
      </span>
    </div>
  );
}

/** The ad network's slot (admin preview only): its size and its rules, nothing loaded. */
function NetworkDesign({ place }: { place: "rail" | "feed" }) {
  const t = useT();
  return (
    <div className={`ad-body ad-network-body ${place}`}>
      <b className="ad-title">{t("Ad network slot")}</b>
      <span className="ad-sub">{place === "rail" ? "300 × 600" : t("728 × 90 on a computer · 320 × 100 on a phone")}</span>
      <span className="ad-sub">{t("Fills only what direct campaigns and creators leave empty, once cookies are accepted. Banner zones only, adult-safe categories (no gambling, crypto, dating, explicit images).")}</span>
    </div>
  );
}

/* ---------- The admin's design picker ---------- */

function PreviewBar({ preview, onChange }: { preview: Preview; onChange: (p: Preview) => void }) {
  const t = useT();
  const { flagOn } = useAds();
  const labels: Record<Preview, string> = {
    mix: t("Every design"), member: t("What members will see"), creator: t("Creator drop"), partner: t("Partner banner"),
    house: t("House ad"), network: t("Ad network"), off: t("Hide the slots"),
  };
  return (
    <label className="ad-preview">
      <span>{flagOn ? t("Admin preview") : t("Admin preview · flag off")}</span>
      <select value={preview} onChange={(e) => onChange(e.target.value as Preview)}>
        {PREVIEWS.map((p) => <option key={p} value={p}>{labels[p]}</option>)}
      </select>
    </label>
  );
}
