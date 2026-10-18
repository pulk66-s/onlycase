"use client";

import { useEffect, useState } from "react";
import { LOCALE_FORMAT_TAGS } from "@/i18n/config";
import { useLocale, useT } from "@/i18n/provider";
import { FEEDBACK_RATINGS } from "@/lib/beta-score";
import { questLabel, useQuestTitle } from "./quests";
import { api } from "./types";

type Source = "feedback" | "features" | "daily" | "weekly" | "tree";
type Member = {
  id: string; username: string; email: string; rank: number | null; excluded: "deleted" | "banned" | "admin" | null;
  points: number; entries: number; lastAt: string; by: Record<Source, { points: number; entries: number }>;
};
type Entry = {
  id: string; reason: "FEEDBACK" | "FEATURE_ACCEPTED" | "FEATURE_SHIPPED" | "QUEST"; source: Source; points: number; at: string;
  feedback?: { kind: "BUG" | "IDEA" | "OTHER"; message: string; page: string | null; sentAt: string; status: "OPEN" | "RESOLVED"; ratedBy: string | null; handledAt: string | null } | null;
  feature?: { title: string; status: string; response: string | null; sentAt: string; changedAt: string | null; changedBy: string | null } | null;
  quest?: { period: "daily" | "weekly" | "tree"; key: string; day: number | null } | null;
};
type Detail = { username: string; email: string; rank: number | null; entries: Entry[] };

const SOURCES: Source[] = ["feedback", "features", "daily", "weekly", "tree"];
const SOURCE_LABEL: Record<Source, string> = { feedback: "Rated reports", features: "Feature requests", daily: "Daily quests", weekly: "Weekly quests", tree: "Quest tree" };
const EXCLUDED_LABEL: Record<NonNullable<Member["excluded"]>, string> = { deleted: "deleted account", banned: "banned", admin: "admin, not competing" };
const FEEDBACK_KIND: Record<string, string> = { BUG: "🐞 Problem", IDEA: "💡 Idea", OTHER: "💬 Other" };
const FEATURE_STATUS: Record<string, string> = {
  SUBMITTED: "Waiting for review", ACCEPTED: "Accepted", IN_PROGRESS: "In development", TESTING: "Testing", SHIPPED: "Shipped", REJECTED: "Rejected",
};
const MEDAL = ["🥇", "🥈", "🥉"];
const DAY_MS = 86_400_000;

function useFormat() {
  const locale = useLocale();
  const tag = LOCALE_FORMAT_TAGS[locale];
  return {
    at: (iso: string) => new Intl.DateTimeFormat(tag, { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(iso)),
    /** A Paris calendar day number (as in the quest periods). */
    day: (day: number) => new Intl.DateTimeFormat(tag, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(day * DAY_MS)),
  };
}

/** Admin: the whole beta leaderboard, and for each member who earned what, how, and who validated it. */
export function BetaLeaderboard() {
  const t = useT();
  const fmt = useFormat();
  const [members, setMembers] = useState<Member[] | null>(null);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => { api<{ members: Member[] }>("/api/admin/beta-score").then((r) => setMembers(r.members)).catch(() => setMembers([])); }, []);
  if (!members) return <p className="section note">{t("Loading…")}</p>;

  const q = query.trim().toLowerCase();
  const shown = q ? members.filter((m) => m.username.toLowerCase().includes(q) || m.email.toLowerCase().includes(q)) : members;
  const total = (s: Source) => members.reduce((n, m) => n + m.by[s].points, 0);
  return (
    <>
      <section className="section">
        <h2>{t("Beta leaderboard")}</h2>
        <div className="kpis">
          <div className="kpi"><b>{members.filter((m) => m.rank).length}</b><span>{t("members competing")}</span></div>
          <div className="kpi"><b>{members.reduce((n, m) => n + m.points, 0)}</b><span>{t("points given in all")}</span></div>
          {SOURCES.map((s) => <div key={s} className="kpi"><b>{total(s)}</b><span>{t(SOURCE_LABEL[s])}</span></div>)}
        </div>
      </section>
      <section className="section">
        <input type="search" placeholder={t("Username or email")} aria-label={t("Search a member")} value={query} onChange={(e) => setQuery(e.target.value)} />
        {shown.length === 0 && <p className="note">{t("Nothing here.")}</p>}
        {shown.map((m) => (
          <div key={m.id} className="alb-member">
            <div className="admin-row">
              <div>
                <b>{m.rank ? (MEDAL[m.rank - 1] ?? `#${m.rank}`) : "—"} @{m.username}</b>{" "}
                <small>{m.email}{m.excluded && ` · ${t(EXCLUDED_LABEL[m.excluded])}`} · {t("last points {date}", { date: fmt.at(m.lastAt) })}</small>
                <small>
                  {SOURCES.filter((s) => m.by[s].entries > 0).map((s) => `${t(SOURCE_LABEL[s])} ${m.by[s].points} (${m.by[s].entries})`).join(" · ")}
                </small>
              </div>
              <div className="row-actions">
                <span className="status prog">{m.points} {t("pts")}</span>
                <button className="btn btn-outline btn-sm" aria-expanded={open === m.id} onClick={() => setOpen(open === m.id ? null : m.id)}>
                  {open === m.id ? t("Hide") : t("Details")}
                </button>
              </div>
            </div>
            {open === m.id && <MemberPoints id={m.id} />}
          </div>
        ))}
      </section>
    </>
  );
}

/** Every row of one member's score. */
function MemberPoints({ id }: { id: string }) {
  const t = useT();
  const fmt = useFormat();
  const questTitle = useQuestTitle();
  const [detail, setDetail] = useState<Detail | null>(null);
  const [source, setSource] = useState<Source | "all">("all");
  useEffect(() => { api<Detail>(`/api/admin/beta-score/${id}`).then(setDetail).catch(() => setDetail({ username: "", email: "", rank: null, entries: [] })); }, [id]);
  if (!detail) return <p className="note">{t("Loading…")}</p>;

  const present = SOURCES.filter((s) => detail.entries.some((e) => e.source === s));
  const entries = source === "all" ? detail.entries : detail.entries.filter((e) => e.source === source);
  const rating = (points: number) => FEEDBACK_RATINGS.find((r) => r.points === points)?.label;

  const what = (e: Entry) => {
    if (e.feedback) return <>
      <b>{t(FEEDBACK_KIND[e.feedback.kind])} · {t(rating(e.points) ?? "Rated")}</b>
      <p className="fb-msg">{e.feedback.message}</p>
      {e.feedback.page && <small>{t("Where: {page}", { page: e.feedback.page })}</small>}
      <small>
        {t("sent {date}", { date: fmt.at(e.feedback.sentAt) })} · {t("rated {date}", { date: fmt.at(e.at) })}
        {" · "}{e.feedback.ratedBy ? t("by @{who}", { who: e.feedback.ratedBy }) : t("by an admin")}
      </small>
    </>;
    if (e.feature) return <>
      <b>✨ {t(e.reason === "FEATURE_SHIPPED" ? "Feature shipped" : "Feature accepted")}</b>
      <p className="fb-msg">{e.feature.title}</p>
      {e.feature.response && <small>{t("Team's answer: {text}", { text: e.feature.response })}</small>}
      <small>
        {t("suggested {date}", { date: fmt.at(e.feature.sentAt) })} · {t("points given {date}", { date: fmt.at(e.at) })}
        {" · "}{t("status now: {status}", { status: t(FEATURE_STATUS[e.feature.status] ?? e.feature.status) })}
        {e.feature.changedAt && ` (${fmt.at(e.feature.changedAt)})`}
        {" · "}{e.feature.changedBy ? t("by @{who}", { who: e.feature.changedBy }) : t("by an admin")}
      </small>
    </>;
    if (e.quest) {
      const q = questLabel(`${e.quest.period}:${e.quest.key}`);
      const when = e.quest.day === null ? t("one-time quest") : e.quest.period === "weekly" ? t("week of {date}", { date: fmt.day(e.quest.day) }) : fmt.day(e.quest.day);
      return <>
        <b>{q ? `${q.icon} ${questTitle(q)}` : e.quest.key}</b>
        <small>{t(SOURCE_LABEL[e.source])} · {when}</small>
        <small>{t("claimed by the member {date} · progress checked by the server", { date: fmt.at(e.at) })}</small>
      </>;
    }
    return <><b>{t("Source removed")}</b><small>{fmt.at(e.at)}</small></>;
  };

  return (
    <div className="alb-detail">
      {present.length > 1 && (
        <div className="filters">
          {(["all", ...present] as const).map((s) => (
            <button key={s} className={`fchip${source === s ? " on" : ""}`} onClick={() => setSource(s)}>
              {s === "all" ? t("All") : t(SOURCE_LABEL[s])} · {(s === "all" ? detail.entries : detail.entries.filter((e) => e.source === s)).reduce((n, e) => n + e.points, 0)}
            </button>
          ))}
        </div>
      )}
      {entries.length === 0 && <p className="note">{t("Nothing here.")}</p>}
      {entries.map((e) => (
        <div key={e.id} className="admin-row">
          <div>{what(e)}</div>
          <div className="row-actions"><span className="status prog">+{e.points}</span></div>
        </div>
      ))}
    </div>
  );
}
