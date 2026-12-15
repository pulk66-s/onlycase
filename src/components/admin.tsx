"use client";

import { useCallback, useEffect, useState } from "react";
import { LOCALE_FORMAT_TAGS, type Locale } from "@/i18n/config";
import { useLocale, useT } from "@/i18n/provider";
import { reasonLabel } from "./report";
import { DayBars, Trend, type DayPoint } from "./charts";
import { FEEDBACK_RATINGS } from "@/lib/beta-score";
import type { FlagState } from "@/lib/flags";
import { setFlagsLocally, useFlags } from "./flags";
import { Broadcasts } from "./broadcasts";
import { NewsletterAdmin } from "./newsletter-admin";
import { EmailLog } from "./email-log";
import { BetaLeaderboard } from "./admin-leaderboard";
import { ComplaintQueue, FactsField, NoticeQueue } from "./dsa-admin";
import { TransparencyReport } from "./dsa-transparency";
import { LegalSection } from "./legal-admin";
import { api, eur } from "./types";

type QueueItem = {
  photo: { id: string; number: number; title: string; hidden: boolean; imageUrl: string };
  series: { id: string; slug: string; title: string; status: string };
  creator: { handle: string; displayName: string; userId: string; banned: boolean };
  urgent: boolean;
  reports: { id: string; reason: string; details: string | null; status: string; reporter: string; createdAt: string }[];
};
type SeriesQueueItem = {
  series: { id: string; slug: string; title: string; status: string; photoCount: number; coverUrl: string };
  creator: { handle: string; displayName: string; userId: string; banned: boolean };
  urgent: boolean;
  reports: QueueItem["reports"];
};
type MessageReportItem = {
  id: string; reason: string; details: string | null; status: string; createdAt: string; reporter: string;
  reported: { id: string; username: string; banned: boolean }; message: string | null; serious: boolean; openAgainstUser: number;
};
type ReportContext = { reporter: string; reported: string; messages: { id: string; from: "reporter" | "reported"; body: string; createdAt: string; flagged: boolean }[] };
const MESSAGE_REASON: Record<string, string> = {
  HARASSMENT: "Harassment or insults", SEXUAL_SOLICITATION: "Unwanted sexual content or requests", THREAT: "Threats",
  SPAM: "Spam or scam", MINOR: "Involves a minor", OTHER: "Something else",
};
type PendingSeries = {
  id: string; title: string; description: string | null; submittedAt: string | null; creator: string; creatorName: string; kycVerified: boolean;
  cases: { name: string; priceCents: number; coverUrl: string | null }[]; photos: { id: string; number: number; title: string; rarity: string; isBonus: boolean; imageUrl: string; fullUrl: string }[];
};
/** Photos added to a live collection, waiting for a moderator before entering the draw. */
type PendingPhotos = {
  id: string; title: string; creator: string; creatorName: string;
  photos: { id: string; number: number; title: string; rarity: string; addedAt: string; imageUrl: string; fullUrl: string }[];
};
type Overview = {
  counts: { openPhotos: number; openSeries: number; hiddenPhotos: number; suspendedSeries: number; bannedUsers: number; openMessages: number; pendingSeries: number; pendingPhotos: number; openNotices: number; openComplaints: number; pendingAccess: number; pendingBudget: number | null; accessRequests: number; feedback: number };
  pendingSeries: PendingSeries[];
  pendingPhotos: PendingPhotos[];
  /** The viewer is the super admin and TEST_BUDGET is on: they decide the budget requests. */
  budgets: boolean;
  /** The viewer is the super admin: they can email the members. */
  superAdmin: boolean;
  takedowns: { series: { id: string; title: string; creator: string }[]; photos: { id: string; label: string; series: string; imageUrl: string }[] };
};
type AdminUser = {
  id: string; username: string; email: string; role: string; banned: boolean; banReason: string | null; reportsMade: number;
  verified: boolean; deleted: boolean; demo: boolean; createdAt: string;
  creator: { handle: string; series: { id: string; title: string; status: string }[] } | null;
};
type AccessStatus = "PENDING" | "APPROVED" | "REJECTED";
type AccessRequestRow = { id: string; email: string; firstName: string; lastName: string; username: string | null; creator: boolean; message: string | null; status: AccessStatus; createdAt: string; reviewedAt: string | null; registered: boolean; decidedBy: string | null; inviteExpired: boolean; referredBy: string | null };
type BudgetRequestRow = {
  id: string; amountCents: number; justification: string; status: AccessStatus; reviewNote: string | null; createdAt: string; reviewedAt: string | null;
  user: { username: string; email: string; balanceCents: number };
};
type LogRow = { id: string; action: string; targetType: string; target: string; note: string | null; by: string; createdAt: string };

const SECTIONS = ["overview", "review", "reports", "collections", "messages", "notices", "complaints", "transparency", "legal", "done", "takedowns", "users", "access", "feedback", "leaderboard", "budgets", "mail", "sent", "log"] as const;
type Section = (typeof SECTIONS)[number];
const MAX_NOTE_LEN = 300;
const fmtDate = (locale: Locale, iso: string) =>
  new Intl.DateTimeFormat(LOCALE_FORMAT_TAGS[locale], { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
const ACTION_LABEL: Record<string, string> = {
  DISMISS_REPORTS: "Reports dismissed", HIDE_PHOTO: "Photo hidden", RESTORE_PHOTO: "Photo restored", SUSPEND_SERIES: "Collection suspended",
  RESTORE_SERIES: "Collection restored", APPROVE_SERIES: "Collection approved", REJECT_SERIES: "Collection sent back", APPROVE_PHOTO: "Added photo approved", REJECT_PHOTO: "Added photo refused", BAN_USER: "Account banned", UNBAN_USER: "Ban lifted",
  ACTION_MESSAGE_REPORT: "Message report handled", VIEW_CONVERSATION: "Conversation viewed", TOGGLE_FLAG: "Feature switched", APPROVE_ACCESS: "Beta access approved", REJECT_ACCESS: "Beta access turned down",
  SEND_BROADCAST: "Email sent to members", RETENTION_PURGE: "Retention purge", VIEW_MODEL_RELEASE: "Model release opened",
  RESET_TWO_FACTOR: "Two-factor authentication reset",
  RECEIVE_NOTICE: "Notice received (DSA)", DECIDE_NOTICE: "Notice decided (DSA)", SEND_STATEMENT: "Statement of reasons sent", RECEIVE_COMPLAINT: "Complaint received (DSA)", DECIDE_COMPLAINT: "Complaint decided (DSA)",
  EMERGENCY_TAKEDOWN: "Emergency takedown", LIFT_TAKEDOWN: "Takedown lifted", PLACE_HOLD: "Legal hold placed", LIFT_HOLD: "Legal hold lifted",
  RECORD_REQUISITION: "Requisition recorded", UPDATE_REQUISITION: "Requisition updated", VIEW_REQUISITION: "Requisition viewed", EXPORT_REQUISITION: "Data exported for an authority",
  VIEW_REQUISITION_FILE: "Requisition file downloaded", DEFER_ERASURE: "Erasure deferred (legal hold)", COMPLETE_ERASURE: "Deferred erasure completed",
};
const post = (url: string, body: unknown) => api(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** Moderation panel (moderators only; every endpoint is also checked on the server). */
export function AdminView({ toast, initialSection }: { toast: (m: string) => void; initialSection?: string | null }) {
  const t = useT();
  const [section, setSection] = useState<Section>(SECTIONS.includes(initialSection as Section) ? initialSection as Section : "overview");
  const [overview, setOverview] = useState<Overview | null>(null);
  const [version, setVersion] = useState(0);
  /** Flag twoFactor: this moderator has not turned on two-factor authentication yet (every moderation route refuses). */
  const [needsTwoFactor, setNeedsTwoFactor] = useState<string | null>(null);
  const loadOverview = useCallback(() => {
    api<Overview>("/api/admin/overview").then((o) => { setOverview(o); setNeedsTwoFactor(null); }).catch((e) => {
      if ((e as { code?: string }).code === "TWO_FACTOR_REQUIRED") setNeedsTwoFactor((e as Error).message);
      else toast((e as Error).message);
    });
  }, [toast]);
  useEffect(() => { queueMicrotask(loadOverview); }, [loadOverview, version]);
  /** Runs an action, then refreshes the counters and the lists. */
  const run = useCallback(async (fn: () => Promise<unknown>, ok: string | (() => string)) => {
    try { await fn(); toast(typeof ok === "function" ? ok() : ok); setVersion((v) => v + 1); } catch (e) { toast((e as Error).message); }
  }, [toast]);

  if (needsTwoFactor) {
    return (
      <div className="admin">
        <section className="section">
          <h2>{t("Moderation")}</h2>
          <p className="note" role="alert">{needsTwoFactor}</p>
        </section>
      </div>
    );
  }
  const c = overview?.counts;
  const tabs: [Section, string, number | undefined][] = [
    ["overview", t("Overview"), undefined], ["review", t("To review"), c ? c.pendingSeries + c.pendingPhotos : undefined], ["reports", t("Photo reports"), c?.openPhotos], ["collections", t("Collection reports"), c?.openSeries], ["messages", t("Messages"), c?.openMessages], ["notices", t("Notices (DSA)"), c?.openNotices], ["complaints", t("Complaints (DSA)"), c?.openComplaints], ["transparency", t("Transparency (DSA)"), undefined], ["legal", t("Authorities"), undefined], ["done", t("Handled photos"), undefined], ["takedowns", t("Taken down"), c ? c.hiddenPhotos + c.suspendedSeries : undefined],
    ["users", t("Accounts"), c?.bannedUsers], ["access", t("Beta access"), c?.pendingAccess], ["feedback", t("Beta feedback"), c?.feedback], ["leaderboard", t("Leaderboard"), undefined],
    ...(overview?.budgets ? [["budgets", t("Test budgets"), c?.pendingBudget ?? undefined] as [Section, string, number | undefined]] : []),
    ...(overview?.superAdmin ? [["mail", t("Emails"), undefined], ["sent", t("Email log"), undefined]] as [Section, string, number | undefined][] : []),
    ["log", t("Journal"), undefined],
  ];
  return (
    <div className="admin">
      <section className="section">
        <h2>{t("Moderation")}</h2>
        <div className="filters">
          {tabs.map(([k, label, n]) => (
            <button key={k} className={`fchip${section === k ? " on" : ""}`} onClick={() => setSection(k)}>{label}{n ? ` · ${n}` : ""}</button>
          ))}
        </div>
      </section>
      {section === "overview" && <Overview key={version} go={setSection} run={run} beta={c ? { access: c.accessRequests, feedback: c.feedback } : null} />}
      {section === "access" && <AccessRequests key={version} run={run} />}
      {section === "feedback" && <FeedbackList key={version} run={run} />}
      {section === "leaderboard" && <BetaLeaderboard key={version} />}
      {section === "review" && <ReviewQueue items={overview?.pendingSeries ?? null} photos={overview?.pendingPhotos ?? []} run={run} />}
      {(section === "reports" || section === "done") && <ReportQueue key={`${section}-${version}`} view={section === "reports" ? "open" : "done"} run={run} />}
      {section === "collections" && <SeriesReports key={version} run={run} />}
      {section === "messages" && <MessageReports key={version} run={run} />}
      {section === "notices" && <NoticeQueue key={version} run={run} />}
      {section === "complaints" && <ComplaintQueue key={version} run={run} />}
      {section === "transparency" && <TransparencyReport />}
      {section === "legal" && <LegalSection run={run} toast={toast} />}
      {section === "takedowns" && <Takedowns overview={overview} run={run} />}
      {section === "users" && <Users key={version} run={run} superAdmin={!!overview?.superAdmin} />}
      {section === "budgets" && <BudgetRequests key={version} run={run} />}
      {section === "mail" && <><NewsletterAdmin toast={toast} /><Broadcasts toast={toast} /></>}
      {section === "sent" && <EmailLog key={version} toast={toast} />}
      {section === "log" && <Journal key={version} />}
    </div>
  );
}

/** `ok` is the success toast; a function is read after the action ran. */
type Run = (fn: () => Promise<unknown>, ok: string | (() => string)) => Promise<void>;

type AdminDashboard = {
  queues: { pendingSeries: number; pendingSeriesOldestDays: number | null; photoReports: number; urgentPhotoReports: number; photoReportsOldestDays: number | null; seriesReports: number; urgentSeriesReports: number; seriesReportsOldestDays: number | null; messageReports: number; messageReportsOldestDays: number | null; accessRequests: number; accessRequestsOldestDays: number | null };
  moderation: { avgPhotoResolutionHours: number | null; avgSeriesResolutionHours: number | null; avgMessageResolutionHours: number | null; handledLast30Days: number; actionsLast7Days: Record<string, number>; banned: number; hiddenPhotos: number; suspendedSeries: number };
  platform: { users: number; creators: number; liveSeries: number; newUsers7: number; newUsersTrend: number | null; revenue7Cents: number; revenueTrend: number | null; purchases7: number; openings7: number; openingsTrend: number | null };
  daily: { newUsers: DayPoint[]; revenueCents: DayPoint[]; openings: DayPoint[] };
};

function Overview({ go, run, beta }: { go: (s: Section) => void; run: Run; beta: { access: number; feedback: number } | null }) {
  const t = useT();
  const [d, setD] = useState<AdminDashboard | null>(null);
  useEffect(() => { api<AdminDashboard>("/api/admin/dashboard").then(setD).catch(() => {}); }, []);
  if (!d) return <p className="section note">{t("Loading…")}</p>;
  const q = d.queues, m = d.moderation, p = d.platform;
  const age = (days: number | null) => (days === null ? "" : days === 0 ? t("oldest: today") : t("oldest: {n} d", { n: days }));
  const hours = (h: number | null) => (h === null ? "—" : h < 48 ? t("{n} h", { n: Math.round(h) }) : t("{n} d", { n: Math.round(h / 24) }));
  const queue = (section: Section, n: number, label: string, oldest: number | null, urgent = 0) => (
    <button className={`kpi${n > 0 ? " alert" : ""}`} onClick={() => go(section)}>
      <b>{n}</b><span>{label}{urgent > 0 && ` · ${t.plural(urgent, "{n} urgent")}`}{n > 0 && oldest !== null && ` · ${age(oldest)}`}</span>
    </button>
  );
  const actions = Object.entries(m.actionsLast7Days).sort((x, y) => y[1] - x[1]);
  return (
    <>
      <Features run={run} />
      <section className="section">
        <h2>{t("Needs attention")}</h2>
        <div className="kpis">
          {queue("review", q.pendingSeries, t("collections to review"), q.pendingSeriesOldestDays)}
          {queue("reports", q.photoReports, t("photos reported"), q.photoReportsOldestDays, q.urgentPhotoReports)}
          {queue("collections", q.seriesReports, t("collections reported"), q.seriesReportsOldestDays, q.urgentSeriesReports)}
          {queue("messages", q.messageReports, t("messages reported"), q.messageReportsOldestDays)}
          {queue("access", q.accessRequests, t("beta access requests"), q.accessRequestsOldestDays)}
          {beta && queue("feedback", beta.feedback, t("beta feedback to read"), null)}
        </div>
      </section>
      <section className="section">
        <h2>{t("Moderation")}</h2>
        <div className="kpis">
          <div className="kpi"><b>{m.handledLast30Days}</b><span>{t("reports handled in 30 days")}</span></div>
          <div className="kpi"><b>{hours(m.avgPhotoResolutionHours)}</b><span>{t("average time, photo reports")}</span></div>
          <div className="kpi"><b>{hours(m.avgSeriesResolutionHours)}</b><span>{t("average time, collection reports")}</span></div>
          <div className="kpi"><b>{hours(m.avgMessageResolutionHours)}</b><span>{t("average time, message reports")}</span></div>
          <div className="kpi"><b>{m.banned + m.hiddenPhotos + m.suspendedSeries}</b><span>{t("{banned} banned · {photos} photos hidden · {series} collections suspended", { banned: m.banned, photos: m.hiddenPhotos, series: m.suspendedSeries })}</span></div>
        </div>
        {actions.length > 0 && (
          <ul className="dash-list" aria-label={t("Actions over the last 7 days")}>
            {actions.map(([action, n]) => <li key={action}><span>{t(ACTION_LABEL[action] ?? action)}</span><b>{n}</b></li>)}
          </ul>
        )}
      </section>
      <section className="section">
        <h2>{t("Platform, last 7 days")}</h2>
        <div className="kpis">
          <div className="kpi"><b>{eur(p.revenue7Cents)}</b><span>{t("revenue ({n} purchases)", { n: p.purchases7 })}</span><Trend value={p.revenueTrend} /></div>
          <div className="kpi"><b>{p.openings7}</b><span>{t("openings")}</span><Trend value={p.openingsTrend} /></div>
          <div className="kpi"><b>{p.newUsers7}</b><span>{t("new accounts ({n} in total)", { n: p.users })}</span><Trend value={p.newUsersTrend} /></div>
          <div className="kpi"><b>{p.creators}</b><span>{t("creators · {n} live collections", { n: p.liveSeries })}</span></div>
        </div>
        <div className="dash-grid">
          <DayBars title={t("Revenue per day")} data={d.daily.revenueCents} format={eur} />
          <DayBars title={t("Openings per day")} data={d.daily.openings} format={(v) => String(v)} />
          <DayBars title={t("New accounts per day")} data={d.daily.newUsers} format={(v) => String(v)} />
        </div>
      </section>
    </>
  );
}

function ReviewQueue({ items, photos, run }: { items: PendingSeries[] | null; photos: PendingPhotos[]; run: Run }) {
  const t = useT();
  if (!items) return <p className="section note">{t("Loading…")}</p>;
  if (items.length === 0 && photos.length === 0) return <p className="section note">{t("No collection waiting for review 🎉")}</p>;
  return <>{items.map((s) => <ReviewCard key={s.id} s={s} run={run} />)}{photos.map((s) => <AddedPhotosCard key={s.id} s={s} run={run} />)}</>;
}

/** Photos a creator added to a live collection: each one is approved (it enters the draw) or refused with a reason. */
function AddedPhotosCard({ s, run }: { s: PendingPhotos; run: Run }) {
  const t = useT();
  const locale = useLocale();
  const [notes, setNotes] = useState<Record<string, string>>({});
  return (
    <section className="section report">
      <h3>{t("New photos in “{title}”", { title: s.title })}</h3>
      <p className="note">{t("by @{handle} ({name})", { handle: s.creator, name: s.creatorName })} · {t("live collection: an approved photo enters the draw within its rarity, the drop odds don't change.")}</p>
      {s.photos.map((p) => {
        const note = notes[p.id] ?? "";
        return (
          <div key={p.id} className="row added-photo">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <a href={p.fullUrl} target="_blank" rel="noreferrer"><img src={p.imageUrl} alt={p.title} loading="lazy" /></a>
            <div className="added-photo-body">
              <p className="note"><b>#{p.number} {p.title}</b> · {p.rarity} · {t("added {date}", { date: fmtDate(locale, p.addedAt) })}</p>
              <input type="text" value={note} maxLength={MAX_NOTE_LEN} onChange={(e) => setNotes((n) => ({ ...n, [p.id]: e.target.value }))} placeholder={t("Note (required to refuse, shown to the creator)")} aria-label={t("Review note")} />
              <div className="row">
                <button className="btn btn-primary btn-sm" onClick={() => void run(() => post(`/api/admin/photos/${p.id}`, { action: "approve", note: note.trim() || null }), t("Photo approved ✓"))}>{t("Approve")}</button>
                <button className="btn btn-outline btn-sm danger" disabled={!note.trim()} onClick={() => void run(() => post(`/api/admin/photos/${p.id}`, { action: "reject", note: note.trim() }), t("Photo refused"))}>{t("Refuse")}</button>
              </div>
            </div>
          </div>
        );
      })}
    </section>
  );
}

function ReviewCard({ s, run }: { s: PendingSeries; run: Run }) {
  const t = useT();
  const flags = useFlags();
  const locale = useLocale();
  const [note, setNote] = useState("");
  return (
    <section className="section report">
      <h3>{s.title}</h3>
      <p className="note">
        {t("by @{handle} ({name})", { handle: s.creator, name: s.creatorName })} · {s.kycVerified ? t("identity verified") : t("identity NOT verified")} · {t.plural(s.photos.length, { one: "{n} photo", other: "{n} photos" })} · {s.cases.map((k) => `${k.name} ${(k.priceCents / 100).toFixed(2)} €`).join(", ") || t("no draw")}
        {s.submittedAt && ` · ${t("submitted {date}", { date: fmtDate(locale, s.submittedAt) })}`}
      </p>
      {s.description && <p>{s.description}</p>}
      {s.cases.some((k) => k.coverUrl) && (
        <>
          <p className="note"><b>{t("Public")}</b> {t("drop images:")}</p>
          <div className="review-grid">
            {s.cases.filter((k) => k.coverUrl).map((k) => (
              // eslint-disable-next-line @next/next/no-img-element
              <a key={k.coverUrl} href={k.coverUrl!} target="_blank" rel="noreferrer" title={k.name}><img src={k.coverUrl!} alt={k.name} loading="lazy" /></a>
            ))}
          </div>
        </>
      )}
      <div className="review-grid">
        {s.photos.map((p) => (
          // eslint-disable-next-line @next/next/no-img-element
          <a key={p.id} href={p.fullUrl} target="_blank" rel="noreferrer" title={`#${p.number} ${p.title}${p.isBonus ? ` (${t("bonus")})` : ""}`}><img src={p.imageUrl} alt={p.title} loading="lazy" /></a>
        ))}
      </div>
      {flags.modelReleases && <DepictedReview seriesId={s.id} />}
      <input type="text" value={note} maxLength={MAX_NOTE_LEN} onChange={(e) => setNote(e.target.value)} placeholder={t("Note (required to send back, shown to the creator)")} aria-label={t("Review note")} />
      <div className="row">
        <button className="btn btn-primary btn-sm" onClick={() => void run(() => post(`/api/admin/series/${s.id}`, { action: "approve", note: note.trim() || null }), t("Collection approved ✓"))}>{t("Approve")}</button>
        <button className="btn btn-outline btn-sm danger" disabled={!note.trim()} onClick={() => void run(() => post(`/api/admin/series/${s.id}`, { action: "reject", note: note.trim() }), t("Sent back to the creator"))}>{t("Send back")}</button>
      </div>
    </section>
  );
}

type DepictedPerson = {
  id: string; alias: string; isCreator: boolean; adult: boolean; consent: boolean; attestedAt: string; attestationVersion: string;
  releases: { id: string; mimeType: string; sizeBytes: number; createdAt: string; views: number }[];
};

/**
 * The people the creator listed (flag modelReleases). Opening a release asks for a reason; the server journals the access
 * before decrypting, and the file comes back as a download (never cached).
 */
function DepictedReview({ seriesId }: { seriesId: string }) {
  const t = useT();
  const locale = useLocale();
  const [people, setPeople] = useState<DepictedPerson[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    api<{ people: DepictedPerson[] }>(`/api/admin/series/${seriesId}/depicted`).then((r) => setPeople(r.people)).catch((e) => setError((e as Error).message));
  }, [seriesId]);
  useEffect(() => { queueMicrotask(load); }, [load]);
  async function open(releaseId: string) {
    const reason = window.prompt(t("Why do you open this release? (recorded in the journal)"));
    if (!reason?.trim()) return;
    const res = await fetch(`/api/admin/releases/${releaseId}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reason }) });
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      setError(body?.error?.message ?? t("This release can't be read."));
      return;
    }
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement("a");
    a.href = url;
    a.download = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "")?.[1] ?? "release";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    load();
  }
  if (error) return <p className="auth-msg error">{error}</p>;
  if (!people) return null;
  if (people.length === 0) return <p className="note">{t("No one listed as depicted (submitted before the list existed).")}</p>;
  return (
    <div className="depicted">
      <p className="note"><b>{t("Who is depicted?")}</b></p>
      <ul className="depicted-releases">
        {people.map((p) => (
          <li key={p.id}>
            {p.alias}{p.isCreator && ` (${t("the creator")})`} · {p.adult && p.consent ? t("adult, consent certified") : t("NOT certified")} · {t("certified {date}", { date: fmtDate(locale, p.attestedAt) })}
            {p.releases.map((r) => (
              <button key={r.id} className="btn btn-outline btn-sm" style={{ marginLeft: 8 }} onClick={() => void open(r.id)}>
                {t("Open release")} ({r.mimeType.split("/")[1]}{r.views > 0 && `, ${t.plural(r.views, { one: "opened {n} time", other: "opened {n} times" })}`})
              </button>
            ))}
          </li>
        ))}
      </ul>
    </div>
  );
}

function ReportQueue({ view, run }: { view: "open" | "done"; run: Run }) {
  const t = useT();
  const [items, setItems] = useState<QueueItem[] | null>(null);
  useEffect(() => { api<{ items: QueueItem[] }>(`/api/admin/reports?view=${view}`).then((r) => setItems(r.items)).catch(() => setItems([])); }, [view]);
  if (!items) return <p className="section note">{t("Loading…")}</p>;
  if (items.length === 0) return <p className="section note">{view === "open" ? t("Nothing to review 🎉") : t("No handled report yet.")}</p>;
  return <>{items.map((it) => <ReportCard key={it.photo.id} it={it} view={view} run={run} />)}</>;
}

function ReportCard({ it, view, run }: { it: QueueItem; view: "open" | "done"; run: Run }) {
  const t = useT();
  const locale = useLocale();
  const [note, setNote] = useState("");
  const [facts, setFacts] = useState("");
  // Facts for the person concerned and the statement of reasons (art. 17 DSA): only with the dsa flag on.
  const dsa = useFlags().dsa;
  const needFacts = dsa && !facts.trim();
  const decide = (decision: "dismiss" | "remove" | "suspend_series" | "ban_creator", ok: string, confirmText?: string) => {
    if (confirmText && !window.confirm(confirmText)) return;
    void run(() => post(`/api/admin/reports/${it.photo.id}`, { decision, note: note.trim() || null, ...(dsa ? { facts: facts.trim() || null } : {}) }), ok);
  };
  return (
    <section className={`section report${it.urgent ? " urgent" : ""}`}>
      <div className="report-head">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <a href={it.photo.imageUrl} target="_blank" rel="noreferrer" className="report-img"><img src={it.photo.imageUrl} alt={it.photo.title} loading="lazy" /></a>
        <div>
          <b>#{it.photo.number} {it.photo.title}</b>
          <p className="note">{it.series.title} · {t("by {name} (@{handle})", { name: it.creator.displayName, handle: it.creator.handle })}</p>
          <div>
            {it.urgent && <span className="status ko">{t("Serious")}</span>} {it.photo.hidden && <span className="status draft">{t("Hidden")}</span>}{" "}
            {it.series.status === "SUSPENDED" && <span className="status ko">{t("Collection suspended")}</span>} {it.creator.banned && <span className="status ko">{t("Creator banned")}</span>}
          </div>
        </div>
      </div>
      <ul className="report-list">
        {it.reports.map((r) => (
          <li key={r.id}>
            <b>{t(reasonLabel(r.reason))}</b> <small>· {r.reporter} · {fmtDate(locale, r.createdAt)}{view === "done" ? ` · ${t(r.status.toLowerCase())}` : ""}</small>
            {r.details && <p className="note">“{r.details}”</p>}
          </li>
        ))}
      </ul>
      {view === "open" && (
        <>
          <label className="inline-label">{dsa ? t("Internal note for the journal (optional, never sent)") : t("Note for the journal (optional)")}
            <input type="text" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} style={{ width: "100%" }} />
          </label>
          {dsa && <FactsField value={facts} onChange={setFacts} />}
          <div className="actions">
            <button className="btn btn-outline btn-sm" onClick={() => decide("dismiss", t("Reports dismissed"))}>{t("Dismiss (photo is fine)")}</button>
            <button className="btn btn-primary btn-sm" disabled={needFacts} onClick={() => decide("remove", t("Photo removed"))}>{t("Remove photo")}</button>
            <button className="btn btn-outline btn-sm danger" disabled={needFacts} onClick={() => decide("suspend_series", t("Collection suspended"), t("Suspend “{title}”? It goes off sale for everyone.", { title: it.series.title }))}>{t("Suspend collection")}</button>
            <button className="btn btn-outline btn-sm danger" disabled={needFacts} onClick={() => decide("ban_creator", t("Creator banned"), t("Ban @{handle}? Their sessions are revoked and all their collections are suspended.", { handle: it.creator.handle }))}>{t("Ban creator")}</button>
          </div>
        </>
      )}
    </section>
  );
}

/** Reports about whole collections: open queue and handled ones. */
function SeriesReports({ run }: { run: Run }) {
  const t = useT();
  const [view, setView] = useState<"open" | "done">("open");
  const [items, setItems] = useState<SeriesQueueItem[] | null>(null);
  useEffect(() => {
    api<{ items: SeriesQueueItem[] }>(`/api/admin/series-reports?view=${view}`).then((r) => setItems(r.items)).catch(() => setItems([]));
  }, [view]);
  return (
    <>
      <section className="section">
        <div className="filters">
          <button className={`fchip${view === "open" ? " on" : ""}`} onClick={() => { setItems(null); setView("open"); }}>{t("To review")}</button>
          <button className={`fchip${view === "done" ? " on" : ""}`} onClick={() => { setItems(null); setView("done"); }}>{t("Handled")}</button>
        </div>
      </section>
      {!items ? <p className="section note">{t("Loading…")}</p>
        : items.length === 0 ? <p className="section note">{view === "open" ? t("No collection report to review 🎉") : t("No handled report yet.")}</p>
        : items.map((it) => <SeriesReportCard key={it.series.id} it={it} view={view} run={run} />)}
    </>
  );
}

function SeriesReportCard({ it, view, run }: { it: SeriesQueueItem; view: "open" | "done"; run: Run }) {
  const t = useT();
  const locale = useLocale();
  const [note, setNote] = useState("");
  const [facts, setFacts] = useState("");
  // Facts for the person concerned and the statement of reasons (art. 17 DSA): only with the dsa flag on.
  const dsa = useFlags().dsa;
  const needFacts = dsa && !facts.trim();
  const decide = (decision: "dismiss" | "suspend_series" | "ban_creator", ok: string, confirmText?: string) => {
    if (confirmText && !window.confirm(confirmText)) return;
    void run(() => post(`/api/admin/series-reports/${it.series.id}`, { decision, note: note.trim() || null, ...(dsa ? { facts: facts.trim() || null } : {}) }), ok);
  };
  return (
    <section className={`section report${it.urgent ? " urgent" : ""}`}>
      <div className="report-head">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <a href={it.series.coverUrl} target="_blank" rel="noreferrer" className="report-img"><img src={it.series.coverUrl} alt={it.series.title} loading="lazy" /></a>
        <div>
          <b>{it.series.title}</b>
          <p className="note">{t("by {name} (@{handle})", { name: it.creator.displayName, handle: it.creator.handle })} · {t.plural(it.series.photoCount, { one: "{n} photo", other: "{n} photos" })}</p>
          <div>
            {it.urgent && <span className="status ko">{t("Serious")}</span>}{" "}
            {it.series.status === "SUSPENDED" && <span className="status ko">{t("Collection suspended")}</span>} {it.creator.banned && <span className="status ko">{t("Creator banned")}</span>}
          </div>
        </div>
      </div>
      <ul className="report-list">
        {it.reports.map((r) => (
          <li key={r.id}>
            <b>{t(reasonLabel(r.reason))}</b> <small>· {r.reporter} · {fmtDate(locale, r.createdAt)}{view === "done" ? ` · ${t(r.status.toLowerCase())}` : ""}</small>
            {r.details && <p className="note">“{r.details}”</p>}
          </li>
        ))}
      </ul>
      {view === "open" && (
        <>
          <label className="inline-label">{dsa ? t("Internal note for the journal (optional, never sent)") : t("Note for the journal (optional)")}
            <input type="text" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} style={{ width: "100%" }} />
          </label>
          {dsa && <FactsField value={facts} onChange={setFacts} />}
          <div className="actions">
            <button className="btn btn-outline btn-sm" onClick={() => decide("dismiss", t("Reports dismissed"))}>{t("Dismiss (collection is fine)")}</button>
            <button className="btn btn-primary btn-sm" disabled={needFacts} onClick={() => decide("suspend_series", t("Collection suspended"), t("Suspend “{title}”? It goes off sale for everyone.", { title: it.series.title }))}>{t("Suspend collection")}</button>
            <button className="btn btn-outline btn-sm danger" disabled={needFacts} onClick={() => decide("ban_creator", t("Creator banned"), t("Ban @{handle}? Their sessions are revoked and all their collections are suspended.", { handle: it.creator.handle }))}>{t("Ban creator")}</button>
          </div>
        </>
      )}
    </section>
  );
}

/** Reports about private messages: open queue and handled ones, with the surrounding conversation on demand. */
function MessageReports({ run }: { run: Run }) {
  const t = useT();
  const [view, setView] = useState<"open" | "done">("open");
  const [items, setItems] = useState<MessageReportItem[] | null>(null);
  useEffect(() => {
    api<{ items: MessageReportItem[] }>(`/api/admin/message-reports?view=${view}`).then((r) => setItems(r.items)).catch(() => setItems([]));
  }, [view]);
  return (
    <>
      <section className="section">
        <div className="filters">
          <button className={`fchip${view === "open" ? " on" : ""}`} onClick={() => { setItems(null); setView("open"); }}>{t("To review")}</button>
          <button className={`fchip${view === "done" ? " on" : ""}`} onClick={() => { setItems(null); setView("done"); }}>{t("Handled")}</button>
        </div>
        <p className="note">{t("Messages are private: open the conversation only when needed. Every access is written to the journal.")}</p>
      </section>
      {!items && <p className="section note">{t("Loading…")}</p>}
      {items?.length === 0 && <p className="section note">{view === "open" ? t("No message report to review 🎉") : t("No handled message report yet.")}</p>}
      {items?.map((it) => <MessageReportCard key={it.id} it={it} view={view} run={run} />)}
    </>
  );
}

function MessageReportCard({ it, view, run }: { it: MessageReportItem; view: "open" | "done"; run: Run }) {
  const t = useT();
  const locale = useLocale();
  const [note, setNote] = useState("");
  const [facts, setFacts] = useState("");
  // Facts for the person concerned and the statement of reasons (art. 17 DSA): only with the dsa flag on.
  const dsa = useFlags().dsa;
  const needFacts = dsa && !facts.trim();
  const [ctx, setCtx] = useState<ReportContext | null>(null);
  const decide = (decision: "dismiss" | "resolve" | "ban_user", ok: string, confirmText?: string) => {
    if (confirmText && !window.confirm(confirmText)) return;
    void run(() => post(`/api/admin/message-reports/${it.id}`, { decision, note: note.trim() || null, ...(dsa ? { facts: facts.trim() || null } : {}) }), ok);
  };
  const openContext = () => api<ReportContext>(`/api/admin/message-reports/${it.id}/context`, { method: "POST" }).then(setCtx).catch(() => setCtx({ reporter: it.reporter, reported: it.reported.username, messages: [] }));
  return (
    <section className={`section report${it.serious ? " urgent" : ""}`}>
      <div>
        <b>{t(MESSAGE_REASON[it.reason] ?? it.reason)}</b> <small>· {fmtDate(locale, it.createdAt)}{view === "done" ? ` · ${t(it.status.toLowerCase())}` : ""}</small>
        <p className="note">
          {t("{reporter} reported @{username}", { reporter: it.reporter, username: it.reported.username })}
          {it.serious && <> <span className="status ko">{t("Serious")}</span></>} {it.reported.banned && <span className="status ko">{t("Banned")}</span>}
          {it.openAgainstUser > 1 && <> <span className="status draft">{t("{n} open reports about them", { n: it.openAgainstUser })}</span></>}
        </p>
      </div>
      {it.message ? <blockquote className="report-quote">{it.message}</blockquote> : <p className="note">{t("Whole conversation reported (no specific message).")}</p>}
      {it.details && <p className="note">“{it.details}”</p>}
      {ctx ? (
        <div className="ctx" aria-label={t("Conversation")}>
          {ctx.messages.length === 0 && <p className="note">{t("Nothing to show.")}</p>}
          {ctx.messages.map((m) => (
            <div key={m.id} className={`ctx-msg ${m.from}${m.flagged ? " flagged" : ""}`}>
              <small>{m.from === "reported" ? `@${ctx.reported}` : ctx.reporter} · {fmtDate(locale, m.createdAt)}</small>
              <p>{m.body}</p>
            </div>
          ))}
          <button className="auth-link" onClick={() => setCtx(null)}>{t("Hide conversation")}</button>
        </div>
      ) : <button className="auth-link" onClick={() => void openContext()}>{t("View the conversation")}</button>}
      {view === "open" && (
        <>
          <label className="inline-label">{dsa ? t("Internal note for the journal (optional, never sent)") : t("Note for the journal (optional)")}
            <input type="text" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} style={{ width: "100%" }} />
          </label>
          {dsa && <FactsField value={facts} onChange={setFacts} />}
          <div className="actions">
            <button className="btn btn-outline btn-sm" onClick={() => decide("dismiss", t("Report dismissed"))}>{t("Dismiss (nothing wrong)")}</button>
            <button className="btn btn-primary btn-sm" onClick={() => decide("resolve", t("Report handled"))}>{t("Mark as handled")}</button>
            {!it.reported.banned && <button className="btn btn-outline btn-sm danger" disabled={needFacts} onClick={() => decide("ban_user", t("Account banned"), t("Ban @{username}? Their sessions are revoked, and every open report about them is settled.", { username: it.reported.username }))}>{t("Ban @{username}", { username: it.reported.username })}</button>}
          </div>
        </>
      )}
    </section>
  );
}

function Takedowns({ overview, run }: { overview: Overview | null; run: Run }) {
  const t = useT();
  if (!overview) return <p className="section note">{t("Loading…")}</p>;
  const { series, photos } = overview.takedowns;
  if (series.length === 0 && photos.length === 0) return <p className="section note">{t("Nothing is taken down right now.")}</p>;
  return (
    <section className="section">
      {series.length > 0 && <h2>{t("Suspended collections")}</h2>}
      {series.map((s) => (
        <div key={s.id} className="admin-row">
          <div><b>{s.title}</b><small>@{s.creator}</small></div>
          <button className="btn btn-outline btn-sm" onClick={() => run(() => post(`/api/admin/series/${s.id}`, { action: "restore" }), t("Collection restored"))}>{t("Restore")}</button>
        </div>
      ))}
      {photos.length > 0 && <h2>{t("Hidden photos")}</h2>}
      {photos.map((p) => (
        <div key={p.id} className="admin-row">
          <div><b>{p.label}</b><small>{p.series}</small></div>
          <a className="btn btn-outline btn-sm" href={p.imageUrl} target="_blank" rel="noreferrer">{t("View")}</a>
          <button className="btn btn-outline btn-sm" onClick={() => run(() => api(`/api/admin/photos/${p.id}`, { method: "DELETE" }), t("Photo restored"))}>{t("Restore")}</button>
        </div>
      ))}
    </section>
  );
}

function Users({ run, superAdmin }: { run: Run; superAdmin: boolean }) {
  const t = useT();
  const locale = useLocale();
  const flags = useFlags();
  const [q, setQ] = useState("");
  const [banned, setBanned] = useState(false);
  const [data, setData] = useState<{ users: AdminUser[]; total: number } | null>(null);
  /** Loads the first page (or, with `more`, appends the next one) for the search term and filter. */
  const search = useCallback((term: string, onlyBanned: boolean, skip = 0) => {
    api<{ users: AdminUser[]; total: number }>(`/api/admin/users?q=${encodeURIComponent(term)}${onlyBanned ? "&banned=1" : ""}&skip=${skip}`)
      .then((r) => setData((d) => (skip && d ? { users: [...d.users, ...r.users], total: r.total } : r)))
      .catch(() => setData({ users: [], total: 0 }));
  }, []);
  useEffect(() => { queueMicrotask(() => search("", false)); }, [search]);
  const refresh = () => search(q, banned);
  const ban = (u: AdminUser) => {
    const reason = window.prompt(`${t("Ban @{username}? Their sessions are revoked and their collections suspended.", { username: u.username })}\n${t("Reason (kept in the journal):")}`);
    if (reason === null) return;
    void run(async () => { await post(`/api/admin/users/${u.id}`, { action: "ban", note: reason }); refresh(); }, t("Account banned"));
  };
  const unban = (u: AdminUser) => run(async () => { await post(`/api/admin/users/${u.id}`, { action: "unban" }); refresh(); }, t("Ban lifted"));
  /** Flag twoFactor, super admin only: a member who lost their phone and their recovery codes signs in with their password again. */
  const resetTwoFactor = (u: AdminUser) => {
    if (!window.confirm(t("Reset the two-factor authentication of @{username}? They will sign in with their password alone until they set it up again.", { username: u.username }))) return;
    void run(async () => {
      const r = await api<{ reset: boolean }>(`/api/admin/users/${u.id}/two-factor`, { method: "DELETE" });
      if (!r.reset) throw new Error(t("This account has no two-factor authentication."));
    }, t("Two-factor authentication reset"));
  };
  const pick = (onlyBanned: boolean) => { setBanned(onlyBanned); search(q, onlyBanned); };
  return (
    <section className="section">
      <form className="row" onSubmit={(e) => { e.preventDefault(); refresh(); }}>
        <input type="text" value={q} placeholder={t("Username or email")} aria-label={t("Search accounts")} onChange={(e) => setQ(e.target.value)} />
        <button className="btn btn-primary btn-sm">{t("Search")}</button>
      </form>
      <div className="filters">
        <button className={`fchip${!banned ? " on" : ""}`} onClick={() => pick(false)}>{t("All members")}</button>
        <button className={`fchip${banned ? " on" : ""}`} onClick={() => pick(true)}>{t("Banned accounts")}</button>
      </div>
      {data && <p className="note">{t.plural(data.total, { one: "{n} account", other: "{n} accounts" })}</p>}
      {data?.users.length === 0 && <p className="note">{t("No account found.")}</p>}
      {data?.users.map((u) => (
        <div key={u.id} className="admin-row">
          <div>
            <b>@{u.username}</b> {u.role !== "USER" && <span className="status draft">{t(u.role.toLowerCase())}</span>} {u.banned && <span className="status ko">{t("Banned")}</span>}
            {u.deleted && <span className="status ko">{t("Deleted")}</span>} {!u.verified && !u.deleted && <span className="status draft">{t("Unverified")}</span>} {u.demo && <span className="status draft">{t("Demo")}</span>}
            <small>{u.email}{u.creator ? ` · ${t("creator @{handle}", { handle: u.creator.handle })}` : ""}{u.banReason ? ` · ${u.banReason}` : ""}</small>
            <small>{t("Joined {date}", { date: fmtDate(locale, u.createdAt) })}</small>
          </div>
          {u.role !== "ADMIN" && !u.deleted && (u.banned
            ? <button className="btn btn-outline btn-sm" onClick={() => unban(u)}>{t("Lift ban")}</button>
            : <button className="btn btn-outline btn-sm danger" onClick={() => ban(u)}>{t("Ban")}</button>)}
          {flags.twoFactor && superAdmin && !u.deleted && <button className="btn btn-outline btn-sm" onClick={() => resetTwoFactor(u)}>{t("Reset 2FA")}</button>}
        </div>
      ))}
      {data && data.users.length < data.total && (
        <button className="btn btn-outline btn-sm" onClick={() => search(q, banned, data.users.length)}>{t("Show more")}</button>
      )}
    </section>
  );
}

type FlagRow = { key: string; label: string; description: string; enabled: boolean; default: boolean };

/** Feature flags: each switch applies immediately, for everyone (the open apps pick it up within 30 s). */
function Features({ run }: { run: Run }) {
  const t = useT();
  const [flags, setFlags] = useState<FlagRow[] | null>(null);
  useEffect(() => { api<{ flags: FlagRow[] }>("/api/admin/flags").then((r) => setFlags(r.flags)).catch(() => setFlags([])); }, []);
  if (!flags) return <p className="section note">{t("Loading…")}</p>;
  const toggle = (f: FlagRow) => run(async () => {
    const r = await api<{ flags: FlagRow[] }>("/api/admin/flags", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: f.key, enabled: !f.enabled }) });
    setFlags(r.flags);
    setFlagsLocally(Object.fromEntries(r.flags.map((x) => [x.key, x.enabled])) as FlagState);
  }, f.enabled ? t("{name} switched off", { name: t(f.label) }) : t("{name} switched on", { name: t(f.label) }));
  return (
    <section className="section">
      <h2>{t("Features")}</h2>
      <p className="note">{t("Switch a feature off to stop it for everyone, instantly. Nothing is deleted; switch it back on whenever you want.")}</p>
      {flags.map((f) => (
        <div key={f.key} className="admin-row">
          <div>
            <b>{t(f.label)}</b> <small>· {f.enabled ? t("on") : t("off")}</small>
            <small>{t(f.description)}</small>
          </div>
          <button role="switch" aria-checked={f.enabled} aria-label={t(f.label)} className={`switch${f.enabled ? " on" : ""}`} onClick={() => toggle(f)}><span /></button>
        </div>
      ))}
    </section>
  );
}

function AccessRequests({ run }: { run: Run }) {
  const t = useT();
  const locale = useLocale();
  const [status, setStatus] = useState<AccessStatus>("PENDING");
  const [rows, setRows] = useState<AccessRequestRow[] | null>(null);
  useEffect(() => {
    api<{ requests: AccessRequestRow[] }>(`/api/admin/access-requests?status=${status}`).then((r) => setRows(r.requests)).catch(() => setRows([]));
  }, [status]);
  const approve = (r: AccessRequestRow) => {
    let mailed = false;
    return run(async () => { ({ mailed } = await post(`/api/admin/access-requests/${r.id}`, { action: "approve" }) as { mailed: boolean }); },
      () => (mailed ? t("Access granted, an email was sent to {email}", { email: r.email }) : t("Access granted, but the email couldn't be sent: tell {email} they can sign up.", { email: r.email })));
  };
  const reject = (r: AccessRequestRow) => run(() => post(`/api/admin/access-requests/${r.id}`, { action: "reject" }), t("Request declined"));
  const filters: [AccessStatus, string][] = [["PENDING", t("Pending")], ["APPROVED", t("Approved")], ["REJECTED", t("Declined")]];
  return (
    <section className="section">
      <div className="filters">
        {filters.map(([k, label]) => <button key={k} className={`fchip${status === k ? " on" : ""}`} onClick={() => { setRows(null); setStatus(k); }}>{label}</button>)}
      </div>
      {!rows && <p className="note">{t("Loading…")}</p>}
      {rows?.length === 0 && <p className="note">{t("No request here.")}</p>}
      {rows?.map((r) => (
        <div key={r.id} className="admin-row">
          <div>
            <b>{`${r.firstName} ${r.lastName}`.trim()}</b>{r.username && <> · @{r.username}</>} {r.creator && <span className="status draft">{t("creator")}</span>} {r.registered && <span className="status ok">{t("Signed up")}</span>}
            <small>{r.email} · {fmtDate(locale, r.createdAt)}{r.reviewedAt && ` · ${t("decided {date} by {who}", { date: fmtDate(locale, r.reviewedAt), who: r.decidedBy ?? "—" })}`}</small>
            {r.status === "APPROVED" && !r.registered && <small>{r.inviteExpired ? t("invitation expired") : t("invitation sent, no account yet")}</small>}
            {r.referredBy && <small>🎁 {t("referred by @{username}", { username: r.referredBy })}</small>}
            {r.message && <small>« {r.message} »</small>}
          </div>
          {r.status !== "APPROVED" && <button className="btn btn-primary btn-sm" onClick={() => approve(r)}>{t("Approve")}</button>}
          {r.status === "APPROVED" && !r.registered && <button className="btn btn-outline btn-sm" onClick={() => approve(r)}>{t("Resend invitation")}</button>}
          {r.status !== "REJECTED" && !r.registered && <button className="btn btn-outline btn-sm danger" onClick={() => reject(r)}>{t("Decline")}</button>}
        </div>
      ))}
    </section>
  );
}

/** TEST_BUDGET=1: play-money requests, decided by the super admin only (also enforced by the server). */
function BudgetRequests({ run }: { run: Run }) {
  const t = useT();
  const locale = useLocale();
  const [status, setStatus] = useState<AccessStatus>("PENDING");
  const [rows, setRows] = useState<BudgetRequestRow[] | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  useEffect(() => {
    api<{ requests: BudgetRequestRow[] }>(`/api/admin/budget-requests?status=${status}`).then((r) => setRows(r.requests)).catch(() => setRows([]));
  }, [status]);
  const decide = (r: BudgetRequestRow, action: "approve" | "reject") =>
    run(() => post(`/api/admin/budget-requests/${r.id}`, { action, note: notes[r.id] || null }),
      action === "approve" ? t("{amount} credited to @{user}", { amount: eur(r.amountCents), user: r.user.username }) : t("Request declined"));
  const filters: [AccessStatus, string][] = [["PENDING", t("Pending")], ["APPROVED", t("Approved")], ["REJECTED", t("Declined")]];
  return (
    <section className="section">
      <p className="sub">{t("Test payments are no longer unlimited: each account spends a budget you grant. Approving credits the amount right away.")}</p>
      <div className="filters">
        {filters.map(([k, label]) => <button key={k} className={`fchip${status === k ? " on" : ""}`} onClick={() => { setRows(null); setStatus(k); }}>{label}</button>)}
      </div>
      {!rows && <p className="note">{t("Loading…")}</p>}
      {rows?.length === 0 && <p className="note">{t("No request here.")}</p>}
      {rows?.map((r) => (
        <div key={r.id} className="admin-row">
          <div>
            <b>{eur(r.amountCents)}</b> · @{r.user.username}
            <small>{r.user.email} · {fmtDate(locale, r.createdAt)} · {t("balance {amount}", { amount: eur(r.user.balanceCents) })}</small>
            <small>« {r.justification} »</small>
            {r.reviewNote && <small>{t("Note: {note}", { note: r.reviewNote })}</small>}
            {r.status === "PENDING" && (
              <input type="text" value={notes[r.id] ?? ""} maxLength={MAX_NOTE_LEN} placeholder={t("Note for the requester (optional)")} aria-label={t("Note for the requester (optional)")}
                onChange={(e) => setNotes((n) => ({ ...n, [r.id]: e.target.value }))} />
            )}
          </div>
          {r.status === "PENDING" && <button className="btn btn-primary btn-sm" onClick={() => decide(r, "approve")}>{t("Approve")}</button>}
          {r.status === "PENDING" && <button className="btn btn-outline btn-sm danger" onClick={() => decide(r, "reject")}>{t("Decline")}</button>}
        </div>
      ))}
    </section>
  );
}

type FeedbackRow = {
  id: string; kind: "BUG" | "IDEA" | "OTHER"; message: string; page: string | null; userAgent: string | null; status: "OPEN" | "RESOLVED";
  from: string; email: string; createdAt: string; resolvedAt: string | null; resolvedBy: string | null; points: number;
};
const FEEDBACK_KIND: Record<FeedbackRow["kind"], string> = { BUG: "🐞 Problem", IDEA: "💡 Idea", OTHER: "💬 Other" };

/** What beta testers report from the app. */
function FeedbackList({ run }: { run: Run }) {
  const t = useT();
  const locale = useLocale();
  const [status, setStatus] = useState<FeedbackRow["status"]>("OPEN");
  const [rows, setRows] = useState<FeedbackRow[] | null>(null);
  useEffect(() => {
    api<{ feedback: FeedbackRow[] }>(`/api/admin/feedback?status=${status}`).then((r) => setRows(r.feedback)).catch(() => setRows([]));
  }, [status]);
  return (
    <section className="section">
      <div className="filters">
        {([["OPEN", t("To read")], ["RESOLVED", t("Handled")]] as const).map(([k, label]) => (
          <button key={k} className={`fchip${status === k ? " on" : ""}`} onClick={() => { setRows(null); setStatus(k); }}>{label}</button>
        ))}
      </div>
      {!rows && <p className="note">{t("Loading…")}</p>}
      {rows?.length === 0 && <p className="note">{t("Nothing here.")}</p>}
      {rows?.map((f) => (
        <div key={f.id} className="admin-row">
          <div>
            <b>{t(FEEDBACK_KIND[f.kind])}</b> <small>@{f.from} · {f.email} · {fmtDate(locale, f.createdAt)}</small>
            <p className="fb-msg">{f.message}</p>
            {f.page && <small>{t("Where: {page}", { page: f.page })}</small>}
            {f.userAgent && <small>{f.userAgent}</small>}
            {f.resolvedAt && <small>{t("handled {date} by {who}", { date: fmtDate(locale, f.resolvedAt), who: f.resolvedBy ?? "—" })}</small>}
            <div className="filters fb-rate" role="radiogroup" aria-label={t("Beta points")}>
              <small>{t("Beta points:")}</small>
              {[{ points: 0, label: "None" }, ...FEEDBACK_RATINGS].map((r) => (
                <button key={r.points} type="button" role="radio" aria-checked={f.points === r.points} className={`fchip${f.points === r.points ? " on" : ""}`}
                  onClick={() => run(() => post(`/api/admin/feedback/${f.id}/points`, { points: r.points }), r.points ? t("+{n} beta points given", { n: r.points }) : t("Beta points taken back"))}>
                  {t(r.label)}{r.points ? ` +${r.points}` : ""}
                </button>
              ))}
            </div>
          </div>
          <div className="row-actions">
            {f.status === "OPEN"
              ? <button className="btn btn-primary btn-sm" onClick={() => run(() => post(`/api/admin/feedback/${f.id}`, { status: "RESOLVED" }), t("Marked as handled"))}>{t("Mark handled")}</button>
              : <button className="btn btn-outline btn-sm" onClick={() => run(() => post(`/api/admin/feedback/${f.id}`, { status: "OPEN" }), t("Reopened"))}>{t("Reopen")}</button>}
          </div>
        </div>
      ))}
    </section>
  );
}

function Journal() {
  const t = useT();
  const locale = useLocale();
  const [rows, setRows] = useState<LogRow[] | null>(null);
  useEffect(() => { api<{ log: LogRow[] }>("/api/admin/log").then((r) => setRows(r.log)).catch(() => setRows([])); }, []);
  if (!rows) return <p className="section note">{t("Loading…")}</p>;
  if (rows.length === 0) return <p className="section note">{t("No moderation action yet.")}</p>;
  return (
    <section className="section">
      {rows.map((r) => (
        <div key={r.id} className="admin-row">
          <div>
            <b>{t(ACTION_LABEL[r.action] ?? r.action)}</b> <small>· {r.target}</small>
            <small>{fmtDate(locale, r.createdAt)} · {r.by}{r.note ? ` · ${r.note}` : ""}</small>
          </div>
        </div>
      ))}
    </section>
  );
}
