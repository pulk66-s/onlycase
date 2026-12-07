"use client";

import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useT } from "@/i18n/provider";
import { accountReadApplies, applyTipsAction, type TipId, type TipsAction, type TipsState } from "@/lib/tips";
import { duplicateTipLine } from "@/lib/draw/duplicates";
import { useFlags } from "./flags";
import { pct, PITY_DISABLED, type CaseData } from "./types";

/**
 * Onboarding tips (« Astuces au bon moment », src/lib/tips.ts): the app decides which tip is due (`current`), each screen
 * draws its own. Changes are applied at once on screen and stored on the account in the background.
 */
type TipsContext = {
  /** The `onboardingTips` flag. */
  enabled: boolean;
  /** Read from /api/me; null until then. */
  state: TipsState | null;
  /** The tip due on screen right now, if any. */
  current: TipId | null;
  act: (action: TipsAction) => void;
  /** « Learn more → »: the tip is seen, its help page opens. */
  learnMore: (id: TipId) => void;
};
const Ctx = createContext<TipsContext>({ enabled: false, state: null, current: null, act: () => {}, learnMore: () => {} });
export const TipsProvider = Ctx.Provider;
export const useTips = () => useContext(Ctx);

/** The tips state of the account, with optimistic changes (`PUT /api/me/tips` answers with the stored state). */
export function useTipsState() {
  const [state, setState] = useState<TipsState | null>(null);
  /** Number of the latest request: an older answer arriving late must not bring back a tip dismissed since. */
  const seq = useRef(0);
  /** Requests still on their way. */
  const pending = useRef(0);
  /**
   * Call when GET /api/me starts; gives what to do with its answer. A read that may predate a change made on screen
   * (see `accountReadApplies`) leaves the tips as they are, unless none were read yet.
   */
  const beginLoad = useCallback(() => {
    const atStart = { seq: seq.current, pending: pending.current };
    return (m: { tipsSeen?: string[] | null; tipsOff?: boolean }) => {
      const applies = accountReadApplies(atStart, { seq: seq.current, pending: pending.current });
      setState((s) => (s === null || applies ? { seen: m.tipsSeen ?? [], off: !!m.tipsOff } : s));
    };
  }, []);
  const act = useCallback((action: TipsAction) => {
    setState((s) => (s ? applyTipsAction(s, action) : s));
    const n = ++seq.current;
    pending.current++;
    // keepalive: a reload or a link followed right after « Got it » must not cancel the change.
    fetch("/api/me/tips", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(action), keepalive: true })
      .then((r) => (r.ok ? r.json() : null))
      .then((r: { tipsSeen: string[]; tipsOff: boolean } | null) => { if (r && n === seq.current) setState({ seen: r.tipsSeen, off: r.tipsOff }); })
      // Offline or refused: the change stays on screen for this visit, the account keeps its state.
      .catch(() => {})
      .finally(() => { pending.current--; });
  }, []);
  return { state, beginLoad, act };
}

/** Never covered by a tip: whatever buys or opens a case, and the odds of a case page. */
const AVOID = ".buybar, .cbuy, .buy-row, .case-hero, .peek-cta, .casebuy, .get-craft, .cconfirm-pay, .sub-credits .btn, .topbar .btn-primary, .odds-sec, .pity-sec";
const GAP = 12;

type Box = { x: number; y: number; w: number; h: number };
const overlaps = (a: Box, r: DOMRect) => a.x < r.right && a.x + a.w > r.left && a.y < r.bottom && a.y + a.h > r.top;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(v, Math.max(lo, hi)));
const visibleRects = (sel: string) => [...document.querySelectorAll<HTMLElement>(sel)].map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0);

/**
 * Where a floating tip goes. Computer: next to its anchor when it is on screen (below, above, left, right), else in a
 * corner of the content. Phone: docked at the bottom, above the tab bar and any buy bar (or at the top, first, for
 * `prefer: "top"`). A spot that would cover a buy button is skipped; with no spot left the tip waits (hidden) for a
 * scroll or another screen.
 */
function place(card: HTMLElement, anchor: string | undefined, prefer: "top" | "bottom", requires?: string): { left: number; top: number } | null {
  // Another dialog is open, or the screen the tip talks about is not drawn yet: wait.
  if (document.querySelector("[aria-modal='true']") || (requires && !document.querySelector(requires))) return null;
  const vw = window.innerWidth, vh = window.innerHeight;
  const desktop = vw >= 1024;
  const w = card.offsetWidth, h = card.offsetHeight;
  const floor = Math.min(vh, ...visibleRects(".tabbar, .buybar, .cbuy").map((r) => r.top)) - GAP;
  const ceil = (document.querySelector(".topbar")?.getBoundingClientRect().bottom ?? 0) + GAP;
  const minX = desktop ? (document.querySelector(".rail")?.getBoundingClientRect().right ?? 0) + 16 : 8;
  const avoid = visibleRects(AVOID);
  const fits = (x: number, y: number) => x >= minX && y >= ceil && x + w <= vw - 8 && y + h <= floor && !avoid.some((r) => overlaps({ x, y, w, h }, r));
  const spots: [number, number][] = [];
  if (desktop) {
    const a = anchor ? document.querySelector(anchor)?.getBoundingClientRect() : undefined;
    if (a && a.width > 0 && a.bottom > 0 && a.top < floor) {
      const x = clamp(a.left, minX, vw - w - 16), y = clamp(a.top, ceil, floor - h);
      // An anchor of the top bar (the shards chip): right under it, aligned on its right edge.
      if (a.bottom <= ceil) spots.push([clamp(a.right - w, minX, vw - w - 16), ceil]);
      spots.push([x, a.bottom + GAP], [x, a.top - h - GAP], [a.left - w - 16, y], [a.right + 16, y]);
    }
    const corners: [number, number][] = [[vw - w - 24, floor - h - GAP], [vw - w - 24, ceil]];
    spots.push(...(prefer === "top" ? corners.reverse() : corners));
  } else {
    const x = Math.round((vw - w) / 2);
    const docks: [number, number][] = [[x, floor - h], [x, ceil]];
    spots.push(...(prefer === "top" ? docks.reverse() : docks));
  }
  const spot = spots.find(([x, y]) => fits(x, y));
  return spot ? { left: Math.round(spot[0]), top: Math.round(spot[1]) } : null;
}

/** A tip floating over the page (see `place`); `highlight` rings the parts of the screen it talks about. */
export function FloatingTip({ anchor, highlight, requires, prefer = "bottom", onEscape, children }: {
  anchor?: string; highlight?: string; requires?: string; prefer?: "top" | "bottom"; onEscape: () => void; children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const [mounted, setMounted] = useState(false);
  useEffect(() => { queueMicrotask(() => setMounted(true)); }, []);
  useLayoutEffect(() => {
    if (!mounted) return;
    let raf = 0;
    const marked = new Set<Element>();
    const update = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        if (!ref.current) return;
        const next = place(ref.current, anchor, prefer, requires);
        setPos((p) => (p?.left === next?.left && p?.top === next?.top ? p : next));
        // Screens load in steps: ring the targets as they appear.
        if (highlight) document.querySelectorAll(highlight).forEach((e) => { if (!marked.has(e)) { e.classList.add("tip-target"); marked.add(e); } });
      });
    };
    update();
    window.addEventListener("resize", update);
    document.addEventListener("scroll", update, true);
    const iv = setInterval(update, 400);
    return () => {
      cancelAnimationFrame(raf); clearInterval(iv);
      window.removeEventListener("resize", update);
      document.removeEventListener("scroll", update, true);
      marked.forEach((e) => e.classList.remove("tip-target"));
    };
  }, [mounted, anchor, highlight, requires, prefer]);
  // A tip waiting for a free spot is not on screen: Escape is not for it.
  useEscape(pos ? onEscape : () => {});
  if (!mounted) return null;
  const style: CSSProperties = pos ? { left: pos.left, top: pos.top } : { left: 0, top: 0, visibility: "hidden" };
  return createPortal(<div ref={ref} className="tip-float" style={style}>{children}</div>, document.body);
}

/** Escape dismisses the tip, unless the member is typing in a field elsewhere (the field keeps its Escape). */
function useEscape(onEscape: () => void, active: () => boolean = () => true) {
  const isActive = useRef(active);
  useEffect(() => { isActive.current = active; });
  const cb = useRef(onEscape);
  useEffect(() => { cb.current = onEscape; });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const el = document.activeElement as HTMLElement | null;
      const typing = !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) && !el.closest(".tip");
      if (typing || document.querySelector("[aria-modal='true']") || !isActive.current()) return;
      cb.current();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
}

/** The card of a tip: « Tip · screen », title, body, then « Got it » and « Learn more → »; « Skip tips » turns them all off. */
export function TipCard({ id, where, title, children, inline }: { id: TipId; where: string; title: string; children: ReactNode; inline?: boolean }) {
  const t = useT();
  const { act, learnMore } = useTips();
  const titleId = useId();
  const seen = () => act({ seen: id });
  const card = (
    <div className="tip" role="dialog" aria-modal="false" aria-labelledby={titleId}>
      <div className="tip-head">
        <span className="tip-eyebrow"><i aria-hidden="true" />{t("Tip")} · {where}</span>
        <button type="button" className="tip-skip" onClick={() => act({ seen: id, off: true })}>{t("Skip tips")}</button>
      </div>
      <h3 id={titleId}>{title}</h3>
      <div className="tip-body">{children}</div>
      <div className="tip-actions">
        <button type="button" className="btn tip-ok" onClick={seen}>{t("Got it")}</button>
        <button type="button" className="tip-more" onClick={() => learnMore(id)}>{t("Learn more →")}</button>
      </div>
    </div>
  );
  return inline ? <InlineTip onEscape={seen}>{card}</InlineTip> : card;
}
/** A tip drawn inside the page: Escape is for it only while it is on screen or holds the focus. */
function InlineTip({ onEscape, children }: { onEscape: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEscape(onEscape, () => {
    const el = ref.current;
    if (!el) return false;
    if (el.contains(document.activeElement)) return true;
    const r = el.getBoundingClientRect();
    return r.bottom > 0 && r.top < window.innerHeight;
  });
  return <div ref={ref} className="tip-inline">{children}</div>;
}

/** A small chain of steps: Creator → Series → Case. */
export function TipFlow({ steps }: { steps: { label: string; dot?: string; shard?: boolean }[] }) {
  return (
    <div className="tip-flow">
      {steps.map((s, i) => (
        <span key={s.label} className="tip-flow-i">
          {i > 0 && <span className="tip-arrow" aria-hidden="true">→</span>}
          <span className={`tip-chip${s.shard ? " shard" : ""}`}>{s.dot && <i style={{ background: s.dot }} aria-hidden="true" />}{s.label}</span>
        </span>
      ))}
    </div>
  );
}

/** The welcome card, on the first visit to Explore: no tutorial, just what to expect. */
export function WelcomeTip({ name }: { name: string }) {
  const t = useT();
  const { act } = useTips();
  const titleId = useId();
  return (
    <FloatingTip prefer="top" onEscape={() => act({ seen: "welcome" })}>
      <div className="tip tip-welcome" role="status" aria-labelledby={titleId}>
        <h3 id={titleId}>{t("Welcome {name}!", { name })}</h3>
        <p>{t("No tutorial: a short tip will show the first time you open each screen.")}</p>
        <div className="tip-actions">
          <button type="button" className="btn tip-ok" onClick={() => act({ seen: "welcome" })}>{t("OK")}</button>
          <button type="button" className="tip-more" onClick={() => act({ seen: "welcome", off: true })}>{t("Don't show tips")}</button>
        </div>
      </div>
    </FloatingTip>
  );
}

/** Tip of the first visit to Explore. */
export function ExploreTip() {
  const t = useT();
  const { act } = useTips();
  return (
    <FloatingTip anchor=".explore-hero" highlight=".explore-hero" onEscape={() => act({ seen: "explore" })}>
      <TipCard id="explore" where={t("Explore")} title={t("Creators, series and cases")}>
        <TipFlow steps={[{ label: t("Creator"), dot: "#f0786a" }, { label: t("Series"), dot: "#f5a35c" }, { label: t("Case") }]} />
        <p>{t("Creators publish series of photos. A case gives you one photo of the series, drawn at random.")}</p>
      </TipCard>
    </FloatingTip>
  );
}

/**
 * Tip of a case page, drawn inside the page next to the odds (never over a buy button): the case's real rates and pity
 * settings, as the page loaded them.
 */
export function CaseTip({ data }: { data: CaseData }) {
  const t = useT();
  const legOn = data.pity.hard < PITY_DISABLED, rareOn = data.pity.rareEvery < PITY_DISABLED;
  return (
    <TipCard id="case" where={t("Case")} title={t("Every opening is a random draw")} inline>
      <p>{t("You don't choose the photo. The odds of each rarity are shown here, before any purchase:")}</p>
      <div className="tip-rates" role="img" aria-label={data.rarities.map((r) => `${r.label} ${pct(r.consolidatedRate)}`).join(", ")}>
        <div className="tip-rbar">{data.rarities.map((r) => <i key={r.key} style={{ width: `${r.consolidatedRate * 100}%`, background: r.color }} />)}</div>
        <div className="tip-rlegend">
          {data.rarities.map((r) => <span key={r.key}><i style={{ background: r.color }} />{r.label} <b>{pct(r.consolidatedRate)}</b></span>)}
        </div>
      </div>
      <p className="tip-pity">
        <b>{t("Pity:")}</b>{" "}
        {!legOn && !rareOn ? t("no guarantee on this case, every opening is independent.") : [
          rareOn && t("at least one “{label}” or better every {n} openings.", { label: data.guaranteeTier.label, n: data.pity.rareEvery }),
          legOn && t("“{label}” guaranteed by opening {n} at the latest.", { label: data.topTier.label, n: data.pity.hard }),
        ].filter(Boolean).join(" ")}
      </p>
      <p className="tip-note">{t("Details in « Your odds » and « Pity » below.")}</p>
    </TipCard>
  );
}

/** Tip of the first visit to Collection. */
export function CollectionTip() {
  const t = useT();
  const { act } = useTips();
  return (
    <FloatingTip anchor=".cfilters" highlight=".cseg" requires=".cfilters" onEscape={() => act({ seen: "collection" })}>
      <TipCard id="collection" where={t("Collection")} title={t("Your photos, and the missing ones")}>
        <div className="tip-legend"><span><i className="owned" aria-hidden="true" />{t("Owned photo")}</span><span><i className="missing" aria-hidden="true" />{t("Missing photo")}</span></div>
        <p>{t("Your photos come first, then the missing ones, hatched with their number. « Complete the collection » also gives the odds of each case.")}</p>
      </TipCard>
    </FloatingTip>
  );
}

/**
 * Tip of the first duplicate, once the opening screen is closed. `shards`: what that opening's duplicates gave, or
 * (`onDecraft`, flag `shardsOnDecraftOnly`) what they give once decrafted.
 */
export function DuplicateTip({ shards, onDecraft = false }: { shards: number; onDecraft?: boolean }) {
  const t = useT();
  const { act } = useTips();
  // Crafting can be switched off: then shards are not said to open anything.
  const { craft } = useFlags();
  return (
    <FloatingTip anchor=".chip.shards" onEscape={() => act({ seen: "duplicate" })}>
      <TipCard id="duplicate" where={t("First duplicate")} title={t("A duplicate is never lost")}>
        <TipFlow steps={[{ label: t("Duplicate photo") }, { label: t("✦ Shards"), shard: true }, ...(craft ? [{ label: t("Crafted case") }] : [])]} />
        <p>{duplicateTipLine(shards, onDecraft, t)}
          {craft && <>{" "}{t("With enough shards, you craft a case without paying, from Collection.")}</>}</p>
      </TipCard>
    </FloatingTip>
  );
}

/** Tip of the first visit to Profile: spending limit, self-exclusion and, in the beta, the feedback button. */
export function ProfileTip({ limitLabel, feedback }: { limitLabel: string; feedback: boolean }) {
  const t = useT();
  const { act } = useTips();
  // The tip talks about the spending limit and self-exclusion: bring them on screen (once the sections above have loaded),
  // unless the member already scrolled somewhere.
  useEffect(() => {
    const startY = window.scrollY + (document.querySelector(".scroll")?.scrollTop ?? 0);
    const id = setTimeout(() => {
      if (window.scrollY + (document.querySelector(".scroll")?.scrollTop ?? 0) !== startY) return;
      document.querySelector("#limite")?.scrollIntoView({ block: "start", behavior: "smooth" });
    }, 500);
    return () => clearTimeout(id);
  }, []);
  return (
    <FloatingTip anchor="#limite" highlight="#limite, #exclusion" requires="#limite" onEscape={() => act({ seen: "profile" })}>
      <TipCard id="profile" where={t("Profile")} title={t("You stay in control of your spending")}>
        <p>{t("Set a spending limit over 7 days, or exclude yourself for 7 to 180 days. OnlyCase applies them without exception.")}</p>
        <p className="tip-note">{limitLabel}</p>
        {feedback && <p className="tip-line"><span aria-hidden="true">🐞</span>{t("A bug, an idea? Report it with the « Beta · Feedback » button at the top: every report earns beta points.")}</p>}
      </TipCard>
    </FloatingTip>
  );
}

/** Rows of « Help and tips », in the order the member meets them. */
export const TIP_ROWS: { id: TipId; label: string }[] = [
  { id: "welcome", label: "Welcome" },
  { id: "explore", label: "Explore" },
  { id: "case", label: "Case page" },
  { id: "collection", label: "Collection" },
  { id: "duplicate", label: "First duplicate" },
  { id: "profile", label: "Profile" },
];

/** Profile → « Help and tips »: the switch, what was seen, « Replay all tips », the help guide and the feedback form. */
export function HelpAndTipsSection({ onHelp, onFeedback, toast }: { onHelp: () => void; onFeedback: (() => void) | null; toast: (m: string) => void }) {
  const t = useT();
  const { enabled, state, act } = useTips();
  const seen = useMemo(() => new Set(state?.seen ?? []), [state]);
  return (
    <section className="section help-tips" id="astuces" aria-labelledby="help-tips-h">
      <h2 id="help-tips-h">{enabled ? t("Help and tips") : t("Help")}</h2>
      {enabled && state && (
        <>
          <div className="ht-row ht-switch">
            <div><b id="tips-switch-l">{t("Show tips")}</b><small>{t("A short explanation the first time you open a screen.")}</small></div>
            <label className="switch">
              <input type="checkbox" role="switch" checked={!state.off} onChange={(e) => act({ off: !e.target.checked })} aria-labelledby="tips-switch-l" />
              <i aria-hidden />
            </label>
          </div>
          <ul className="ht-list">
            {TIP_ROWS.map((r) => <li key={r.id}><span>{t(r.label)}</span><b className={seen.has(r.id) ? "ok" : undefined}>{seen.has(r.id) ? t("Seen") : t("Not yet")}</b></li>)}
          </ul>
          <button type="button" className="btn btn-outline wide" onClick={() => { act({ reset: true }); toast(t("Tips will show again on each screen.")); }}>{t("Replay all tips")}</button>
        </>
      )}
      <div className="ht-links">
        <button type="button" className="ht-link" onClick={onHelp}>{t("Open the help guide")}<span aria-hidden="true">›</span></button>
        {onFeedback && <button type="button" className="ht-link" onClick={onFeedback}>{t("Report a bug or an idea")}<span aria-hidden="true">›</span></button>}
      </div>
    </section>
  );
}
