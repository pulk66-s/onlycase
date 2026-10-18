"use client";

import { useEffect, useState } from "react";
import { goalIssue, MAX_ACTIVE_STREAK_GOALS, STREAK_DAYS_MAX, STREAK_DAYS_MIN, STREAK_REWARD_MAX, STREAK_REWARD_MIN, type GoalTerms } from "@/lib/streak";
import { useT } from "@/i18n/provider";
import type { TFunction } from "@/i18n/translate";
import { casesLabel } from "./subscriptions";
import { api, type CheckInResult, type CreatorStreak, type MyStreaks, type StudioSeries, type StudioStreakGoal } from "./types";

const json = (method: string, body?: unknown): RequestInit => ({ method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

export const daysLabel = (t: TFunction, n: number) => t(n === 1 ? "{n} day" : "{n} days", { n });

/** "7 days in a row → 2 cases of “Main drop”", "every 7 days in a row → …" */
export function goalTerms(t: TFunction, g: GoalTerms, caseName: string) {
  return t(g.repeat ? "Every {days} in a row: {cases} of “{case}”" : "{days} in a row: {cases} of “{case}”", {
    days: daysLabel(t, g.days), cases: casesLabel(t, g.rewardCases), case: caseName,
  });
}

/** Creator page: the member's streak with this creator, today's check-in and the goals to reach. Hidden without goals or streak. */
export function StreakPanel({ handle, streak, toast, onChanged }: { handle: string; streak: CreatorStreak; toast: (m: string) => void; onChanged: () => void }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const me = streak.me;
  if (streak.goals.length === 0 && !me?.current) return null;

  async function checkIn() {
    setBusy(true);
    try {
      const r = await api<CheckInResult>(`/api/creators/${handle}/streak`, json("POST"));
      if (r.rewards.length > 0) {
        toast(r.rewards.map((w) => t("🎁 {days} in a row: {cases} of “{case}” to open!", { days: daysLabel(t, w.days), cases: casesLabel(t, w.cases), case: w.case.name })).join(" · "));
      } else {
        toast(t("🔥 Streak: {days}", { days: daysLabel(t, r.current) }));
      }
      onChanged();
    } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  }

  const current = me?.current ?? 0;
  return (
    <section className="section streak">
      <div className="streak-head">
        <div>
          <h2>{t("Streak")} <span className="streak-flame" aria-hidden>🔥</span> {daysLabel(t, current)}</h2>
          <p className="sub">{t("Come back every day and check in: the creator rewards your streak with free cases. Miss a day and it starts over.")}</p>
          {me && me.best > 0 && <p className="note">{t("Best: {days}", { days: daysLabel(t, me.best) })}</p>}
        </div>
        {me && (
          <button className="btn btn-primary" disabled={busy || me.checkedInToday} onClick={() => void checkIn()}>
            {me.checkedInToday ? t("Checked in today ✓") : t("Check in today")}
          </button>
        )}
      </div>
      {streak.goals.length > 0 && (
        <ul className="streak-goals">
          {streak.goals.map((g) => {
            const target = g.daysLeft === null ? g.days : current + g.daysLeft;
            const done = g.daysLeft === null;
            return (
              <li key={g.id} className={done ? "done" : ""}>
                <div className="streak-goal-head">
                  <b>{goalTerms(t, g, g.case.name)}</b>
                  <span className="note">{done ? t("Earned ✓") : t("{n} to go", { n: daysLabel(t, g.daysLeft!) })}</span>
                </div>
                <div className="streak-bar" role="progressbar" aria-valuemin={0} aria-valuemax={target} aria-valuenow={done ? target : current}>
                  <span style={{ width: `${Math.min(100, ((done ? target : current) / target) * 100)}%` }} />
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** Profile section: the member's streaks and the streak rewards they still have to open. */
export function MyStreaksSection({ onOpenCase, onOpenCreator }: { onOpenCase: (slug: string) => void; onOpenCreator: (handle: string) => void }) {
  const t = useT();
  const [data, setData] = useState<MyStreaks | null>(null);
  useEffect(() => { api<MyStreaks>("/api/me/streaks").then(setData, () => setData(null)); }, []);
  if (!data || (data.streaks.length === 0 && data.rewards.length === 0)) return null;
  return (
    <section className="section" id="streaks">
      <h2>{t("My streaks")}</h2>
      <div className="mysubs">
        {data.streaks.map((s) => (
          <div key={s.creator.handle} className="mysub">
            <div className="mysub-main">
              <b>🔥 {daysLabel(t, s.current)}</b> <span className="note">· {s.creator.displayName}</span>
              <p className="note">{t("Best: {days}", { days: daysLabel(t, s.best) })}{!s.checkedInToday && s.current > 0 && <> · <span className="warn">{t("Check in today to keep it")}</span></>}</p>
            </div>
            <div className="mysub-side">
              <button className="btn btn-outline btn-sm" onClick={() => onOpenCreator(s.creator.handle)}>{s.checkedInToday ? t("Their page") : t("Check in")}</button>
            </div>
          </div>
        ))}
        {data.rewards.map((r) => (
          <div key={r.id} className="mysub">
            <div className="mysub-main">
              <b>🎁 {t("Streak reward · {days}", { days: daysLabel(t, r.days) })}</b> <span className="note">· {r.creator.displayName}</span>
              <p className="note">{t("{cases} of “{case}” to open", { cases: casesLabel(t, r.credits), case: r.case.name })}</p>
            </div>
            <div className="mysub-side">
              {r.case.available && <button className="btn btn-primary btn-sm" onClick={() => onOpenCase(r.case.slug)}>{t("Open")}</button>}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

/* ---------- Creator studio ---------- */

type Run = (fn: () => Promise<unknown>, ok?: string) => Promise<boolean>;
type Draft = { caseId: string; days: number; rewardCases: number; repeat: boolean };

function GoalForm({ initial, drops, editing, onSubmit, onCancel }: {
  initial: Draft; drops: { id: string; label: string }[]; editing: boolean; onSubmit: (d: Draft) => void; onCancel: () => void;
}) {
  const t = useT();
  const [d, setD] = useState(initial);
  const set = (patch: Partial<Draft>) => setD((x) => ({ ...x, ...patch }));
  const issue = goalIssue(d);
  return (
    <form className="auth-form plan-form" onSubmit={(e) => { e.preventDefault(); if (!issue) onSubmit(d); }}>
      {!editing && (
        <label>{t("Reward: cases of")}
          <select required value={d.caseId} onChange={(e) => set({ caseId: e.target.value })}>
            <option value="" disabled>{t("Choose a drop")}</option>
            {drops.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
        </label>
      )}
      <div className="row plan-fields">
        <label>{t("Days in a row")}<input type="number" min={STREAK_DAYS_MIN} max={STREAK_DAYS_MAX} required value={d.days} onChange={(e) => set({ days: parseInt(e.target.value, 10) || 0 })} /></label>
        <label>{t("Free cases")}<input type="number" min={STREAK_REWARD_MIN} max={STREAK_REWARD_MAX} required value={d.rewardCases} onChange={(e) => set({ rewardCases: parseInt(e.target.value, 10) || 0 })} /></label>
      </div>
      <label className="check">
        <input type="checkbox" checked={d.repeat} onChange={(e) => set({ repeat: e.target.checked })} />
        <span>{t("Repeat: reward again every {days} as long as the streak goes on", { days: daysLabel(t, d.days || STREAK_DAYS_MIN) })}</span>
      </label>
      {issue ? <p className="auth-msg error">{t(...issue)}</p> : <p className="note">{goalTerms(t, d, drops.find((c) => c.id === d.caseId)?.label ?? "…")}</p>}
      <div className="row">
        <button className="btn btn-primary btn-sm" type="submit" disabled={!!issue || !d.caseId}>{editing ? t("Save") : t("Create the goal")}</button>
        <button className="btn btn-ghost btn-sm" type="button" onClick={onCancel}>{t("Cancel")}</button>
      </div>
    </form>
  );
}

/** Studio section: the creator's streak goals. */
export function StudioStreaks({ streaks, series, run }: { streaks: { onStreak: number; goals: StudioStreakGoal[] }; series: StudioSeries[]; run: Run }) {
  const t = useT();
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const drops = series.flatMap((s) => s.cases.map((c) => ({ id: c.id, label: `${s.title} · ${c.name}${s.status === "LIVE" && c.active ? "" : ` (${t("not on sale")})`}` })));
  const open = streaks.goals.filter((g) => g.active).length;
  const terms = (d: Draft) => ({ days: d.days, rewardCases: d.rewardCases, repeat: d.repeat });

  return (
    <section className="section">
      <h2>{t("Streaks")}</h2>
      <p className="sub">{t("Reward your most loyal members: they check in on your page every day, and reaching a goal gives them free cases of one of your drops.")}</p>
      {streaks.onStreak > 0 && <p className="note">{t(streaks.onStreak === 1 ? "{n} member on a streak right now" : "{n} members on a streak right now", { n: streaks.onStreak })}</p>}
      {drops.length === 0 && <p className="note">{t("Create a drop in one of your collections first.")}</p>}
      <div className="studio-plans">
        {streaks.goals.map((g) => editing === g.id ? (
          <GoalForm key={g.id} initial={{ caseId: g.case.id, days: g.days, rewardCases: g.rewardCases, repeat: g.repeat }} drops={drops} editing onCancel={() => setEditing(null)}
            onSubmit={(d) => void run(() => api(`/api/creator/streak-goals/${g.id}`, json("PATCH", terms(d))), t("Goal saved ✓")).then((ok) => ok && setEditing(null))} />
        ) : (
          <div key={g.id} className={`studio-plan${g.active ? "" : " off"}`}>
            <div>
              <b>🔥 {goalTerms(t, g, `${g.case.seriesTitle} · ${g.case.name}`)}</b> <span className={`status ${g.active ? "ok" : "draft"}`}>{g.active ? t("Offered") : t("Withdrawn")}</span>
              <p className="note">{t(g.rewarded === 1 ? "Reached {n} time" : "Reached {n} times", { n: g.rewarded })}</p>
            </div>
            <div className="row">
              <button className="btn btn-outline btn-sm" onClick={() => setEditing(g.id)}>{t("Edit")}</button>
              {g.active
                ? <button className="btn btn-outline btn-sm" onClick={() => void run(() => api(`/api/creator/streak-goals/${g.id}`, json("PATCH", { active: false })), t("Goal withdrawn"))}>{t("Withdraw")}</button>
                : <button className="btn btn-outline btn-sm" onClick={() => void run(() => api(`/api/creator/streak-goals/${g.id}`, json("PATCH", { active: true })), t("Goal offered again ✓"))}>{t("Offer again")}</button>}
              {g.rewarded === 0 && (
                <button className="btn btn-outline btn-sm danger" onClick={() => void run(() => api(`/api/creator/streak-goals/${g.id}`, json("DELETE")), t("Goal deleted"))}>{t("Delete")}</button>
              )}
            </div>
          </div>
        ))}
      </div>
      {creating ? (
        <GoalForm initial={{ caseId: drops[0]?.id ?? "", days: 7, rewardCases: 1, repeat: false }} drops={drops} editing={false} onCancel={() => setCreating(false)}
          onSubmit={(d) => void run(() => api("/api/creator/streak-goals", json("POST", { caseId: d.caseId, ...terms(d) })), t("Goal created ✓")).then((ok) => ok && setCreating(false))} />
      ) : (
        drops.length > 0 && <button className="btn btn-primary btn-sm" disabled={open >= MAX_ACTIVE_STREAK_GOALS} onClick={() => setCreating(true)}>{t("+ New streak goal")}</button>
      )}
      {open >= MAX_ACTIVE_STREAK_GOALS && <p className="note">{t("You can offer at most {max} streak goals at the same time.", { max: MAX_ACTIVE_STREAK_GOALS })}</p>}
    </section>
  );
}
