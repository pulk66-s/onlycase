"use client";

import { useCallback, useEffect, useState } from "react";
import { FEATURE_ACCEPTED_POINTS, FEATURE_SHIPPED_POINTS, FEEDBACK_RATINGS } from "@/lib/beta-score";
import { LOCALE_FORMAT_TAGS } from "@/i18n/config";
import { useLocale, useT } from "@/i18n/provider";
import { FeatureBoard } from "./feature-requests";
import { FeedbackForm } from "./feedback";
import { useFlags } from "./flags";
import { api } from "./types";

export type BetaSection = "report" | "features" | "score";

type Kind = "BUG" | "IDEA" | "OTHER";
type MyFeedback = { id: string; kind: Kind; message: string; status: "OPEN" | "RESOLVED"; createdAt: string; points: number };
type Scoreboard = {
  me: { points: number; rank: number | null };
  participants: number;
  leaderboard: { rank: number; username: string; points: number; me: boolean }[];
  history: { id: string; reason: "FEEDBACK" | "FEATURE_ACCEPTED" | "FEATURE_SHIPPED"; points: number; at: string; kind: string; text: string }[];
};

const KIND_LABEL: Record<string, string> = { BUG: "🐞 Problem", IDEA: "💡 Idea", OTHER: "💬 Other", FEATURE: "✨ Feature" };
const REASON_LABEL: Record<Scoreboard["history"][number]["reason"], string> = {
  FEEDBACK: "Report rated", FEATURE_ACCEPTED: "Feature accepted", FEATURE_SHIPPED: "Feature shipped",
};
const MEDAL = ["🥇", "🥈", "🥉"];

/** The beta space: report bugs, suggest features, and follow one's beta score for the contest at the end of the beta. */
export function BetaHub({ toast, admin, section: initial }: { toast: (m: string) => void; admin: boolean; section: BetaSection }) {
  const t = useT();
  const flags = useFlags();
  const enabled: Record<BetaSection, boolean> = { report: flags.feedback, features: flags.featureRequests || admin, score: flags.betaScore || admin };
  const [section, setSection] = useState<BetaSection>(initial);
  const [board, setBoard] = useState<Scoreboard | null>(null);
  const loadScore = useCallback(() => {
    if (!enabled.score) return;
    api<Scoreboard>("/api/beta/score").then(setBoard).catch(() => setBoard(null));
  }, [enabled.score]);
  useEffect(() => { queueMicrotask(loadScore); }, [loadScore]);

  const tabs = ([["report", t("🐞 Report a bug")], ["features", t("💡 Feature ideas")], ["score", t("🏆 Leaderboard")]] as const).filter(([k]) => enabled[k]);
  const shown = enabled[section] ? section : tabs[0]?.[0];
  if (!shown) return <p className="section note">{t("This feature is temporarily unavailable.")}</p>;
  return (
    <>
      <section className="section beta-hero">
        <div className="fr-head">
          <div>
            <h2>{t("Beta space")}</h2>
            <p className="note">{t("Thank you for testing OnlyCase! Report bugs and suggest features here.")}
              {enabled.score && <> {t("Every useful contribution earns you beta points: the best testers will be rewarded in a contest at the end of the beta.")}</>}
            </p>
          </div>
        </div>
        {enabled.score && (
          <div className="kpis beta-kpis">
            <button type="button" className="kpi" onClick={() => setSection("score")}><b>{board ? board.me.points : "…"}</b><span>{t("My beta points")}</span></button>
            <button type="button" className="kpi" onClick={() => setSection("score")}>
              <b>{board ? (board.me.rank ? `#${board.me.rank}` : "—") : "…"}</b>
              <span>{board && board.participants > 0 ? t("My rank among {n} testers", { n: board.participants }) : t("My rank")}</span>
            </button>
            <button type="button" className="kpi" onClick={() => setSection("score")}><b>{board ? board.history.length : "…"}</b><span>{t("Rewarded contributions")}</span></button>
          </div>
        )}
        {tabs.length > 1 && (
          <div className="filters beta-tabs" role="tablist">
            {tabs.map(([k, label]) => (
              <button key={k} type="button" role="tab" aria-selected={shown === k} className={`fchip${shown === k ? " on" : ""}`} onClick={() => { setSection(k); if (k === "score") loadScore(); }}>{label}</button>
            ))}
          </div>
        )}
      </section>
      {shown === "report" && <ReportPanel toast={toast} scored={enabled.score} />}
      {shown === "features" && <FeatureBoard toast={toast} admin={admin} />}
      {shown === "score" && <ScorePanel board={board} />}
    </>
  );
}

function useDate() {
  const locale = useLocale();
  return (iso: string) => new Intl.DateTimeFormat(LOCALE_FORMAT_TAGS[locale], { day: "numeric", month: "short", year: "numeric" }).format(new Date(iso));
}

function ReportPanel({ toast, scored }: { toast: (m: string) => void; scored: boolean }) {
  const t = useT();
  const date = useDate();
  const [rows, setRows] = useState<MyFeedback[] | null>(null);
  const load = useCallback(() => {
    api<{ feedback: MyFeedback[] }>("/api/feedback").then((r) => setRows(r.feedback)).catch(() => setRows([]));
  }, []);
  useEffect(() => { queueMicrotask(load); }, [load]);
  return (
    <>
      <section className="section">
        <h2>{t("Report a bug")}</h2>
        <p className="note">{t("Something broken, confusing or missing? Tell us: every message is read.")} {t("For a bug, say on which page, what you did and what you expected; the more precise, the more points.")}</p>
        <div className="beta-report"><FeedbackForm page="beta" toast={toast} onSent={load} /></div>
      </section>
      <section className="section">
        <h2>{t("My reports")}</h2>
        {!rows && <p className="note">{t("Loading…")}</p>}
        {rows?.length === 0 && <p className="note">{t("You haven't reported anything yet.")}</p>}
        {rows?.map((f) => (
          <div key={f.id} className="admin-row">
            <div>
              <b>{t(KIND_LABEL[f.kind])}</b> <small>{date(f.createdAt)}</small>
              <p className="fb-msg">{f.message}</p>
            </div>
            <div className="row-actions">
              {scored && f.points > 0 && <span className="status prog">+{f.points} {t("pts")}</span>}
              <span className={`status ${f.status === "RESOLVED" ? "ok" : "draft"}`}>{f.status === "RESOLVED" ? t("Handled by the team") : t("Waiting for review")}</span>
            </div>
          </div>
        ))}
      </section>
    </>
  );
}

function ScorePanel({ board }: { board: Scoreboard | null }) {
  const t = useT();
  const date = useDate();
  return (
    <>
      <section className="section">
        <h2>{t("How to earn points")}</h2>
        <ul className="beta-rules">
          <li><b>{t("Bug report or idea")}</b><span>{FEEDBACK_RATINGS.map((r) => `${t(r.label)} +${r.points}`).join(" · ")}</span></li>
          <li><b>{t("Feature request accepted")}</b><span>+{FEATURE_ACCEPTED_POINTS}</span></li>
          <li><b>{t("Feature request shipped")}</b><span>+{FEATURE_SHIPPED_POINTS} {t("more")}</span></li>
        </ul>
        <p className="note">{t("The team rates each report by hand: duplicates and messages without details earn nothing. Points are only counted once per contribution.")}</p>
      </section>
      <section className="section">
        <h2>{t("Leaderboard")}</h2>
        {!board && <p className="note">{t("Loading…")}</p>}
        {board?.leaderboard.length === 0 && <p className="note">{t("Nobody has scored yet: the first rated report takes the lead!")}</p>}
        {board && board.leaderboard.length > 0 && (
          <ol className="beta-lb">
            {board.leaderboard.map((r) => (
              <li key={r.username} className={r.me ? "me" : ""}>
                <span className="beta-rank">{MEDAL[r.rank - 1] ?? `#${r.rank}`}</span>
                <b>@{r.username}</b>{r.me && <span className="fr-mine">{t("you")}</span>}
                <span className="beta-pts">{r.points} {t("pts")}</span>
              </li>
            ))}
          </ol>
        )}
        {board && board.me.rank && !board.leaderboard.some((r) => r.me) && <p className="note">{t("You are #{rank} with {points} points.", { rank: board.me.rank, points: board.me.points })}</p>}
      </section>
      {board && board.history.length > 0 && (
        <section className="section">
          <h2>{t("My points")}</h2>
          {board.history.map((h) => (
            <div key={h.id} className="admin-row">
              <div>
                <b>{t(REASON_LABEL[h.reason])}</b> <small>{t(KIND_LABEL[h.kind] ?? h.kind)} · {date(h.at)}</small>
                {h.text && <p className="fb-msg">{h.text}</p>}
              </div>
              <div className="row-actions"><span className="status prog">+{h.points} {t("pts")}</span></div>
            </div>
          ))}
        </section>
      )}
    </>
  );
}
