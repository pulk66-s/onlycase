"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { LEVELS, QUEST_CATALOG, QUEST_ERAS, QUEST_TREE, type Level, type QuestPeriod, type TreeQuest } from "@/lib/quests";
import { useT } from "@/i18n/provider";
import { sfx, vibrate } from "./fx";
import { api } from "./types";

export type Quest = {
  key: string; period: QuestPeriod; metric: string; title: string; icon: string; target: number; points: number;
  progress: number; done: boolean; claimed: boolean;
};
export type QuestBoard = {
  points: number;
  fromQuests: number;
  level: Level;
  rank: number | null;
  participants: number;
  streak: { days: number; today: boolean };
  claimable: number;
  daily: { endsAt: string; quests: Quest[] };
  weekly: { endsAt: string; quests: Quest[] };
  tree: { total: number; quests: TreeQuestState[] };
};
export type TreeQuestState = TreeQuest & { progress: number; unlocked: boolean; done: boolean; claimed: boolean };

type ClaimBody = { period: QuestPeriod; key: string } | { tree: string } | { all: true };
/** Tree quests waiting to be claimed (the rest of `claimable` is the day's and the week's). */
export const treeClaimable = (b: QuestBoard) => b.tree.quests.filter((q) => q.done && !q.claimed).length;

/* One shared store for the points menu, the nav badge and the quests page: a claim on the page updates the top bar at once. */
const POLL_MS = 60_000;
let board: QuestBoard | null = null;
let active = false;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

/** Re-reads the quests (after an opening, a trade… or a claim). Does nothing while no component shows them. */
export function refreshQuests() {
  if (!active) return Promise.resolve();
  return api<QuestBoard>("/api/beta/quests").then((b) => { board = b; emit(); }).catch(() => {});
}
const onVisible = () => { if (document.visibilityState === "visible") void refreshQuests(); };
let stop: (() => void) | undefined;
function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    active = true;
    void refreshQuests();
    const timer = setInterval(() => void refreshQuests(), POLL_MS);
    document.addEventListener("visibilitychange", onVisible);
    stop = () => { active = false; clearInterval(timer); document.removeEventListener("visibilitychange", onVisible); };
  }
  return () => { listeners.delete(listener); if (listeners.size === 0) stop?.(); };
}
/** The member's quests, level and rank; null until loaded (or while the feature is off). */
export function useQuestBoard(enabled: boolean): QuestBoard | null {
  const b = useSyncExternalStore(enabled ? subscribe : noop, () => board, () => null);
  return enabled ? b : null;
}
const noop = () => () => {};

/** Claims a quest (or every finished one) and says how it went: the points added and whether a level was reached. */
async function claim(body: ClaimBody) {
  const before = board?.level.level ?? 1;
  const r = await api<{ points: number }>("/api/beta/quests/claim", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  await refreshQuests();
  const after = board?.level;
  return { points: r.points, levelUp: after && after.level > before ? after : null };
}

/** A quest's title, from its English template and target. */
export function useQuestTitle() {
  const t = useT();
  return (q: { title: string; target: number }) => t(q.title, { n: q.target });
}

/** "daily:visit" or "tree:first_case" (a quest claim in the points history) → the quest's title. */
export function questLabel(text: string): { title: string; icon: string; target: number } | undefined {
  const [period, key] = text.split(":");
  if (period === "tree") return QUEST_TREE.find((q) => q.key === key);
  return QUEST_CATALOG.find((q) => q.period === period && q.key === key);
}

/* Countdown ------------------------------------------------------------------------------------------------------------- */

function useNow(everyMs: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const iv = setInterval(() => setNow(Date.now()), everyMs); return () => clearInterval(iv); }, [everyMs]);
  return now;
}
function useLeft() {
  const t = useT();
  const now = useNow(30_000);
  return (iso: string) => {
    const mins = Math.max(0, Math.round((Date.parse(iso) - now) / 60_000));
    const d = Math.floor(mins / 1440), h = Math.floor((mins % 1440) / 60), m = mins % 60;
    return d > 0 ? t("{d} d {h} h", { d, h }) : h > 0 ? t("{h} h {m} min", { h, m }) : t("{m} min", { m });
  };
}

/* Shared pieces ----------------------------------------------------------------------------------------------------------- */

function LevelBadge({ level, size = "md" }: { level: number; size?: "sm" | "md" | "lg" }) {
  // The badge warms up with the level: blue, purple, then gold.
  const hue = level >= 9 ? "gold" : level >= 5 ? "epic" : "base";
  return <span className={`lvl-badge lvl-${size} ${hue}`} aria-hidden>{level}</span>;
}

function LevelBar({ level }: { level: Level }) {
  const t = useT();
  return (
    <div className="lvl-bar">
      <div className="bar"><i style={{ width: `${Math.round(level.progress * 100)}%` }} /></div>
      <small>{t("{n} pts to level {level}", { n: level.to - level.points, level: level.level + 1 })}</small>
    </div>
  );
}

/** "1 beta point", "12 beta points". */
function useBetaPoints() {
  const t = useT();
  return (n: number) => t.plural(n, { one: "1 beta point", other: "{n} beta points" });
}

const periodDone = (qs: Quest[]) => qs.filter((q) => q.claimed).length;

/* Points menu (top bar) ------------------------------------------------------------------------------------------------------ */

export type PointsTarget = "quests" | "tree" | "score" | "report";

/** The beta score in the top bar: points and level, with a dot while a quest waits to be claimed. Opens a summary menu. */
export function PointsMenu({ board, onGo, active: on }: { board: QuestBoard | null; onGo: (to: PointsTarget) => void; active: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    void refreshQuests();
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", close); };
  }, [open]);
  const go = (to: PointsTarget) => { setOpen(false); onGo(to); };
  const betaPoints = useBetaPoints();
  const title = useQuestTitle();

  return (
    <div className="pts-wrap" ref={ref}>
      <button type="button" className={`chip pts-chip${on ? " on" : ""}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}
        title={t("My beta points, level and quests")} aria-label={t("My beta points: {n}", { n: board?.points ?? 0 })}>
        <LevelBadge level={board?.level.level ?? 1} size="sm" />
        <b>{board ? board.points : "…"}</b><span className="pts-unit">{t("pts")}</span>
        {!!board?.claimable && <span className="pts-dot" aria-label={t.plural(board.claimable, { one: "1 quest to claim", other: "{n} quests to claim" })}>{board.claimable}</span>}
      </button>
      {open && (
        <div className="pts-menu" role="menu">
          {!board ? <p className="note">{t("Loading…")}</p> : (
            <>
              <div className="pts-head">
                <LevelBadge level={board.level.level} size="lg" />
                <div>
                  <small>{t("Level {n}", { n: board.level.level })}</small>
                  <b>{t(board.level.title)}</b>
                  <span>{betaPoints(board.points)}</span>
                </div>
              </div>
              <LevelBar level={board.level} />
              <div className="pts-stats">
                <div><b>{board.rank ? `#${board.rank}` : "—"}</b><small>{board.participants > 0 ? t("of {n} testers", { n: board.participants }) : t("Rank")}</small></div>
                <div><b>🔥 {board.streak.days}</b><small>{t.plural(board.streak.days, { one: "day in a row", other: "days in a row" })}</small></div>
                <div><b>{periodDone(board.daily.quests)}/{board.daily.quests.length}</b><small>{t("today")}</small></div>
              </div>
              {board.claimable > 0 ? (
                <button type="button" className="btn btn-gold pts-claim" role="menuitem" onClick={() => go(treeClaimable(board) === board.claimable ? "tree" : "quests")}>🎁 {t.plural(board.claimable, { one: "1 reward to claim", other: "{n} rewards to claim" })}</button>
              ) : (() => {
                const next = [...board.daily.quests, ...board.weekly.quests].find((q) => !q.done);
                return next ? (
                  <button type="button" className="pts-next" role="menuitem" onClick={() => go("quests")}>
                    <span>{next.icon}</span><span>{title(next)}</span><small>{next.progress}/{next.target}</small>
                  </button>
                ) : <p className="note">{t("All quests done: see you tomorrow!")}</p>;
              })()}
              <nav className="pts-links">
                <button type="button" role="menuitem" onClick={() => go("quests")}>🎯 {t("Quests")}</button>
                <button type="button" role="menuitem" onClick={() => go("tree")}>🗺️ {t("Quest tree")}</button>
                <button type="button" role="menuitem" onClick={() => go("score")}>🏆 {t("Leaderboard")}</button>
                <button type="button" role="menuitem" onClick={() => go("report")}>🐞 {t("Report a bug")}</button>
              </nav>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/* Quests page ------------------------------------------------------------------------------------------------------------ */

/** Daily and weekly quests with their progress, the level and the road to the next ones. */
/** Claiming from a quest page: which claim is running, the "+n" that pops on it, and the level-up window. */
function useClaimer(toast: (m: string) => void) {
  const t = useT();
  const [busy, setBusy] = useState<string | null>(null);
  const [burst, setBurst] = useState<{ id: string; points: number } | null>(null);
  const [levelUp, setLevelUp] = useState<Level | null>(null);

  async function run(id: string, body: ClaimBody) {
    setBusy(id);
    try {
      const r = await claim(body);
      if (r.points > 0) {
        setBurst({ id, points: r.points });
        setTimeout(() => setBurst((b) => (b?.id === id ? null : b)), 1200);
        vibrate(30);
        if (r.levelUp) { setLevelUp(r.levelUp); sfx.legend(); } else sfx.tier(2);
      }
    } catch (e) { toast((e as Error).message); }
    setBusy(null);
  }

  const modal = levelUp && (
    <div className="modal-back" onClick={() => setLevelUp(null)}>
      <div className="modal lvl-up" role="alertdialog" aria-modal="true" aria-labelledby="lvl-up-title" onClick={(e) => e.stopPropagation()}>
        <LevelBadge level={levelUp.level} size="lg" />
        <h3 id="lvl-up-title">{t("Level {n}!", { n: levelUp.level })}</h3>
        <p>{t("You are now {title}.", { title: t(levelUp.title) })}</p>
        <div className="actions"><button className="btn btn-primary" autoFocus onClick={() => setLevelUp(null)}>{t("Continue")}</button></div>
      </div>
    </div>
  );
  return { busy, burst, run, modal };
}

export function QuestsPanel({ board, toast, onRules }: { board: QuestBoard | null; toast: (m: string) => void; onRules: () => void }) {
  const t = useT();
  const left = useLeft();
  const betaPoints = useBetaPoints();
  const { busy, burst, run, modal } = useClaimer(toast);

  if (!board) return <p className="section note">{t("Loading…")}</p>;
  const next = LEVELS.find((l) => l.level === board.level.level + 1);
  return (
    <>
      <section className="section quest-hero">
        <div className="qh-top">
          <LevelBadge level={board.level.level} size="lg" />
          <div className="qh-id">
            <small>{t("Level {n}", { n: board.level.level })}</small>
            <h2>{t(board.level.title)}</h2>
            <span>{betaPoints(board.points)}{board.rank ? ` · #${board.rank}` : ""}</span>
          </div>
          <div className={`qh-streak${board.streak.today ? " lit" : ""}`} title={t("Days in a row with a daily quest claimed")}>
            <b>🔥 {board.streak.days}</b>
            <small>{t.plural(board.streak.days, { one: "day in a row", other: "days in a row" })}</small>
          </div>
        </div>
        <LevelBar level={board.level} />
        {next && <p className="note">{t("Next: {title} at {n} pts.", { title: t(next.title), n: next.from })} {!board.streak.today && t("Claim a daily quest today to keep your streak.")}</p>}
        {board.claimable > 1 && (
          <button type="button" className="btn btn-gold qh-all" disabled={busy !== null} onClick={() => void run("all", { all: true })}>
            🎁 {t("Claim all ({n})", { n: board.claimable })}{burst?.id === "all" && <span className="q-burst">+{burst.points}</span>}
          </button>
        )}
      </section>

      <QuestList title={t("Daily quests")} sub={t("New quests in {left}", { left: left(board.daily.endsAt) })} quests={board.daily.quests} busy={busy} burst={burst} onClaim={(q) => void run(`${q.period}:${q.key}`, { period: q.period, key: q.key })} />
      <QuestList title={t("Weekly quests")} sub={t("New quests in {left}", { left: left(board.weekly.endsAt) })} quests={board.weekly.quests} busy={busy} burst={burst} onClaim={(q) => void run(`${q.period}:${q.key}`, { period: q.period, key: q.key })} />

      <section className="section">
        <h2>{t("Levels")}</h2>
        <p className="note">{t("Every beta point counts: quests, rated reports and accepted features.")} <button type="button" className="auth-link inline" onClick={onRules}>{t("How to earn points")}</button></p>
        <ol className="lvl-road">
          {LEVELS.map((l) => {
            const state = l.level < board.level.level ? "past" : l.level === board.level.level ? "now" : "next";
            return (
              <li key={l.level} className={state}>
                <LevelBadge level={l.level} size="sm" />
                <b>{t(l.title)}</b>
                <small>{state === "past" ? "✓" : `${l.from} ${t("pts")}`}</small>
              </li>
            );
          })}
        </ol>
      </section>

      {modal}
    </>
  );
}

function QuestList({ title, sub, quests, busy, burst, onClaim }: {
  title: string; sub: string; quests: Quest[]; busy: string | null; burst: { id: string; points: number } | null; onClaim: (q: Quest) => void;
}) {
  const t = useT();
  const name = useQuestTitle();
  const done = periodDone(quests);
  return (
    <section className="section">
      <div className="q-head">
        <h2>{title}</h2>
        <span className="q-count">{done}/{quests.length}</span>
      </div>
      <p className="note">{sub}</p>
      <ul className="q-list">
        {quests.map((q) => {
          const id = `${q.period}:${q.key}`;
          const sweep = q.metric === "sweep";
          return (
            <li key={id} className={`q-card${q.claimed ? " claimed" : q.done ? " ready" : ""}${sweep ? " sweep" : ""}`} style={{ "--p": `${q.target ? (q.progress / q.target) * 100 : 0}%` } as CSSProperties}>
              <span className="q-icon" aria-hidden>{q.icon}</span>
              <div className="q-body">
                <b>{name(q)}</b>
                <div className="q-prog"><div className="bar"><i /></div><small>{q.progress}/{q.target}</small></div>
              </div>
              <div className="q-reward">
                {q.claimed ? <span className="status ok">✓ +{q.points}</span>
                  : q.done ? <button type="button" className="btn btn-gold btn-sm" disabled={busy !== null} onClick={() => onClaim(q)}>{t("Claim +{n}", { n: q.points })}</button>
                  : <span className="q-pts">+{q.points} {t("pts")}</span>}
                {burst?.id === id && <span className="q-burst">+{burst.points}</span>}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/* Quest tree ----------------------------------------------------------------------------------------------------------------- */

const COL_W = 196, NODE_W = 164, NODE_H = 78, ROW_H = 96, HEAD_H = 44;
const TREE_ROWS = Math.max(...QUEST_TREE.map((q) => q.row)) + 1;
const TREE_W = QUEST_ERAS.length * COL_W, TREE_H = HEAD_H + TREE_ROWS * ROW_H;
const nodeAt = (q: { era: number; row: number }) => ({ x: q.era * COL_W + (COL_W - NODE_W) / 2, y: HEAD_H + q.row * ROW_H + (ROW_H - NODE_H) / 2 });
const stateOf = (q: TreeQuestState) => (q.claimed ? "claimed" : q.done ? "ready" : q.unlocked ? "open" : "locked");

/** Where to look first: a quest to claim, else the first one in progress. */
const focusOf = (qs: TreeQuestState[]) => (qs.find((q) => q.done && !q.claimed) ?? qs.find((q) => q.unlocked && !q.claimed) ?? qs[qs.length - 1]).key;

/**
 * The quest tree, drawn like a technology tree: eras in columns, a line from each quest to the ones it unlocks. Scrolls sideways
 * on a small screen. Picking a quest shows what it asks, what it requires and its reward below.
 */
export function QuestTree({ board, toast }: { board: QuestBoard | null; toast: (m: string) => void }) {
  const t = useT();
  const { busy, burst, run, modal } = useClaimer(toast);
  const [picked, setPicked] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const detail = useRef<HTMLElement>(null);
  // On a phone the details sit below the tree: bring them into view.
  const pick = (key: string) => { setPicked(key); requestAnimationFrame(() => detail.current?.scrollIntoView({ block: "nearest", behavior: "smooth" })); };
  const quests = board?.tree.quests;
  const selected = quests?.find((q) => q.key === (picked ?? (quests && focusOf(quests))));
  // Open on the frontier: the era of the quest to look at first.
  const scrolled = useRef(false);
  useEffect(() => {
    if (!quests || scrolled.current || !scroller.current) return;
    scrolled.current = true;
    const q = quests.find((x) => x.key === focusOf(quests))!;
    scroller.current.scrollLeft = Math.max(0, nodeAt(q).x - COL_W / 2);
  }, [quests]);

  if (!board || !quests || !selected) return <p className="section note">{t("Loading…")}</p>;
  const byKey = new Map(quests.map((q) => [q.key, q]));
  const claimedCount = quests.filter((q) => q.claimed).length;
  const earned = quests.reduce((s, q) => s + (q.claimed ? q.points : 0), 0);
  const ready = treeClaimable(board);
  const claimSelected = () => void run(`tree:${selected.key}`, { tree: selected.key });

  return (
    <>
      <section className="section qt-intro">
        <div className="q-head">
          <h2>{t("Quest tree")}</h2>
          <span className="q-count">{claimedCount}/{quests.length}</span>
        </div>
        <p className="note">{t("One-time quests that take you through every part of OnlyCase. Claim a quest to unlock the next ones, era after era, up to the master quest.")}</p>
        <div className="lvl-bar">
          <div className="bar"><i style={{ width: `${Math.round((earned / board.tree.total) * 100)}%` }} /></div>
          <small>{t("{n} / {total} pts earned in the tree", { n: earned, total: board.tree.total })}</small>
        </div>
        {ready > 1 && (
          <button type="button" className="btn btn-gold qh-all" disabled={busy !== null} onClick={() => void run("all", { all: true })}>
            🎁 {t("Claim all ({n})", { n: board.claimable })}{burst?.id === "all" && <span className="q-burst">+{burst.points}</span>}
          </button>
        )}
      </section>

      <section className="section qt-section">
        <div className="qt-scroll" ref={scroller} role="tree" aria-label={t("Quest tree")}>
          <div className="qt-canvas" style={{ width: TREE_W, height: TREE_H }}>
            {QUEST_ERAS.map((era, i) => (
              <div key={era} className={`qt-era${i % 2 ? " alt" : ""}`} style={{ left: i * COL_W, width: COL_W }}>
                <small>{t("Era {n}", { n: i + 1 })}</small><b>{t(era)}</b>
              </div>
            ))}
            <svg className="qt-links" width={TREE_W} height={TREE_H} aria-hidden>
              {quests.flatMap((q) => q.requires.map((r) => {
                const from = byKey.get(r)!, a = nodeAt(from), b = nodeAt(q);
                const x1 = a.x + NODE_W, y1 = a.y + NODE_H / 2, x2 = b.x, y2 = b.y + NODE_H / 2, mx = (x1 + x2) / 2;
                const lit = from.claimed ? (q.claimed ? " done" : " lit") : "";
                const on = selected.key === q.key || selected.key === r ? " sel" : "";
                return <path key={`${r}-${q.key}`} className={`qt-link${lit}${on}`} d={`M${x1} ${y1} C${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`} />;
              }))}
            </svg>
            {quests.map((q) => {
              const { x, y } = nodeAt(q);
              const state = stateOf(q);
              return (
                <button key={q.key} type="button" role="treeitem" aria-selected={selected.key === q.key}
                  className={`qt-node ${state}${selected.key === q.key ? " sel" : ""}`} style={{ left: x, top: y, width: NODE_W, height: NODE_H, "--p": `${(q.progress / q.target) * 100}%` } as CSSProperties}
                  onClick={() => pick(q.key)} aria-label={`${t(q.title)} · ${t(STATE_LABEL[state])}`}>
                  <span className="qt-icon" aria-hidden>{state === "locked" ? "🔒" : q.icon}</span>
                  <span className="qt-body">
                    <b>{t(q.title)}</b>
                    {state === "claimed" ? <small className="qt-ok">✓ +{q.points}</small>
                      : state === "ready" ? <small className="qt-go">🎁 {t("Claim +{n}", { n: q.points })}</small>
                      : <span className="qt-prog"><i /></span>}
                  </span>
                  {burst?.id === `tree:${q.key}` && <span className="q-burst">+{burst.points}</span>}
                </button>
              );
            })}
          </div>
        </div>
        <small className="qt-hint">{t("Swipe to explore the tree →")}</small>
      </section>

      <section className="section qt-detail" aria-live="polite" ref={detail}>
        <div className="qt-d-head">
          <span className={`qt-icon big ${stateOf(selected)}`} aria-hidden>{selected.icon}</span>
          <div>
            <small>{t("Era {n}", { n: selected.era + 1 })} · {t(QUEST_ERAS[selected.era])}</small>
            <h2>{t(selected.title)}</h2>
          </div>
          <span className="q-pts">+{selected.points} {t("pts")}</span>
        </div>
        <p>{t(selected.description, { n: selected.target })}</p>
        {selected.metric !== "unlocked" && selected.metric !== "bestRarity" && (
          <div className="q-prog"><div className="bar"><i style={{ width: `${(selected.progress / selected.target) * 100}%` }} /></div><small>{selected.progress}/{selected.target}</small></div>
        )}
        {selected.requires.length > 0 && (
          <>
            <h3 className="qt-req-title">{t("Requires")}</h3>
            <ul className="qt-req">
              {selected.requires.map((r) => {
                const q = byKey.get(r)!;
                return (
                  <li key={r} className={q.claimed ? "ok" : ""}>
                    <button type="button" className="auth-link inline" onClick={() => setPicked(r)}>{q.icon} {t(q.title)}</button>
                    <span>{q.claimed ? "✓" : q.done ? t("to claim") : t("not yet")}</span>
                  </li>
                );
              })}
            </ul>
          </>
        )}
        <div className="qt-d-act">
          {selected.claimed ? <span className="status ok">✓ {t("Claimed: +{n} pts", { n: selected.points })}</span>
            : selected.done ? <button type="button" className="btn btn-gold" disabled={busy !== null} onClick={claimSelected}>🎁 {t("Claim +{n}", { n: selected.points })}</button>
            : !selected.unlocked ? <span className="status draft">🔒 {t("Claim the quests it requires to unlock it.")}</span>
            : <span className="status prog">{t("In progress")}</span>}
        </div>
      </section>
      {modal}
    </>
  );
}

const STATE_LABEL = { claimed: "Claimed", ready: "Ready to claim", open: "In progress", locked: "Locked" } as const;
