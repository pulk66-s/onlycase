"use client";

import { useCallback, useEffect, useState } from "react";
import { useLocale, useT } from "@/i18n/provider";
import { reasonLabel } from "./report";
import { api } from "./types";

type QueueItem = {
  photo: { id: string; number: number; title: string; hidden: boolean; imageUrl: string };
  series: { id: string; slug: string; title: string; status: string };
  creator: { handle: string; displayName: string; userId: string; banned: boolean };
  urgent: boolean;
  reports: { id: string; reason: string; details: string | null; status: string; reporter: string; createdAt: string }[];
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
  cases: { name: string; priceCents: number }[]; photos: { id: string; number: number; title: string; rarity: string; isBonus: boolean; imageUrl: string }[];
};
type Overview = {
  counts: { openPhotos: number; hiddenPhotos: number; suspendedSeries: number; bannedUsers: number; openMessages: number; pendingSeries: number };
  pendingSeries: PendingSeries[];
  takedowns: { series: { id: string; title: string; creator: string }[]; photos: { id: string; label: string; series: string }[] };
};
type AdminUser = {
  id: string; username: string; email: string; role: string; banned: boolean; banReason: string | null; reportsMade: number;
  creator: { handle: string; series: { id: string; title: string; status: string }[] } | null;
};
type LogRow = { id: string; action: string; targetType: string; target: string; note: string | null; by: string; createdAt: string };

type Section = "review" | "reports" | "messages" | "done" | "takedowns" | "users" | "log";
const MAX_NOTE_LEN = 300;
const fmtDate = (locale: string, iso: string) =>
  new Intl.DateTimeFormat(locale === "fr" ? "fr-FR" : "en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
const ACTION_LABEL: Record<string, string> = {
  DISMISS_REPORTS: "Reports dismissed", HIDE_PHOTO: "Photo hidden", RESTORE_PHOTO: "Photo restored", SUSPEND_SERIES: "Collection suspended",
  RESTORE_SERIES: "Collection restored", APPROVE_SERIES: "Collection approved", REJECT_SERIES: "Collection sent back", BAN_USER: "Account banned", UNBAN_USER: "Ban lifted",
  ACTION_MESSAGE_REPORT: "Message report handled", VIEW_CONVERSATION: "Conversation viewed",
};
const post = (url: string, body: unknown) => api(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** Moderation panel (moderators only; every endpoint is also checked on the server). */
export function AdminView({ toast }: { toast: (m: string) => void }) {
  const t = useT();
  const [section, setSection] = useState<Section>("review");
  const [overview, setOverview] = useState<Overview | null>(null);
  const [version, setVersion] = useState(0);
  const loadOverview = useCallback(() => {
    api<Overview>("/api/admin/overview").then(setOverview).catch((e) => toast((e as Error).message));
  }, [toast]);
  useEffect(() => { queueMicrotask(loadOverview); }, [loadOverview, version]);
  /** Runs an action, then refreshes the counters and the lists. */
  const run = useCallback(async (fn: () => Promise<unknown>, ok: string) => {
    try { await fn(); toast(ok); setVersion((v) => v + 1); } catch (e) { toast((e as Error).message); }
  }, [toast]);

  const c = overview?.counts;
  const tabs: [Section, string, number | undefined][] = [
    ["review", t("To review"), c?.pendingSeries], ["reports", t("Photo reports"), c?.openPhotos], ["messages", t("Messages"), c?.openMessages], ["done", t("Handled photos"), undefined], ["takedowns", t("Taken down"), c ? c.hiddenPhotos + c.suspendedSeries : undefined],
    ["users", t("Accounts"), c?.bannedUsers], ["log", t("Journal"), undefined],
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
      {section === "review" && <ReviewQueue items={overview?.pendingSeries ?? null} run={run} />}
      {(section === "reports" || section === "done") && <ReportQueue key={`${section}-${version}`} view={section === "reports" ? "open" : "done"} run={run} />}
      {section === "messages" && <MessageReports key={version} run={run} />}
      {section === "takedowns" && <Takedowns overview={overview} run={run} />}
      {section === "users" && <Users key={version} run={run} />}
      {section === "log" && <Journal key={version} />}
    </div>
  );
}

type Run = (fn: () => Promise<unknown>, ok: string) => Promise<void>;

function ReviewQueue({ items, run }: { items: PendingSeries[] | null; run: Run }) {
  const t = useT();
  if (!items) return <p className="section note">{t("Loading…")}</p>;
  if (items.length === 0) return <p className="section note">{t("No collection waiting for review 🎉")}</p>;
  return <>{items.map((s) => <ReviewCard key={s.id} s={s} run={run} />)}</>;
}

function ReviewCard({ s, run }: { s: PendingSeries; run: Run }) {
  const t = useT();
  const locale = useLocale();
  const [note, setNote] = useState("");
  return (
    <section className="section report">
      <h3>{s.title}</h3>
      <p className="note">
        {t("by @{handle} ({name})", { handle: s.creator, name: s.creatorName })} · {s.kycVerified ? t("identity verified") : t("identity NOT verified")} · {t(s.photos.length === 1 ? "{n} photo" : "{n} photos", { n: s.photos.length })} · {s.cases.map((k) => `${k.name} ${(k.priceCents / 100).toFixed(2)} €`).join(", ") || t("no draw")}
        {s.submittedAt && ` · ${t("submitted {date}", { date: fmtDate(locale, s.submittedAt) })}`}
      </p>
      {s.description && <p>{s.description}</p>}
      <div className="review-grid">
        {s.photos.map((p) => (
          // eslint-disable-next-line @next/next/no-img-element
          <a key={p.id} href={p.imageUrl.replace("?size=thumb", "")} target="_blank" rel="noreferrer" title={`#${p.number} ${p.title}${p.isBonus ? ` (${t("bonus")})` : ""}`}><img src={p.imageUrl} alt={p.title} loading="lazy" /></a>
        ))}
      </div>
      <input type="text" value={note} maxLength={MAX_NOTE_LEN} onChange={(e) => setNote(e.target.value)} placeholder={t("Note (required to send back, shown to the creator)")} aria-label={t("Review note")} />
      <div className="row">
        <button className="btn btn-primary btn-sm" onClick={() => void run(() => post(`/api/admin/series/${s.id}`, { action: "approve", note: note.trim() || null }), t("Collection approved ✓"))}>{t("Approve")}</button>
        <button className="btn btn-outline btn-sm danger" disabled={!note.trim()} onClick={() => void run(() => post(`/api/admin/series/${s.id}`, { action: "reject", note: note.trim() }), t("Sent back to the creator"))}>{t("Send back")}</button>
      </div>
    </section>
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
  const decide = (decision: "dismiss" | "remove" | "suspend_series" | "ban_creator", ok: string, confirmText?: string) => {
    if (confirmText && !window.confirm(confirmText)) return;
    void run(() => post(`/api/admin/reports/${it.photo.id}`, { decision, note: note.trim() || null }), ok);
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
          <label className="inline-label">{t("Note for the journal (optional)")}
            <input type="text" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} style={{ width: "100%" }} />
          </label>
          <div className="actions">
            <button className="btn btn-outline btn-sm" onClick={() => decide("dismiss", t("Reports dismissed"))}>{t("Dismiss (photo is fine)")}</button>
            <button className="btn btn-primary btn-sm" onClick={() => decide("remove", t("Photo removed"))}>{t("Remove photo")}</button>
            <button className="btn btn-outline btn-sm danger" onClick={() => decide("suspend_series", t("Collection suspended"), t("Suspend “{title}”? It goes off sale for everyone.", { title: it.series.title }))}>{t("Suspend collection")}</button>
            <button className="btn btn-outline btn-sm danger" onClick={() => decide("ban_creator", t("Creator banned"), t("Ban @{handle}? Their sessions are revoked and all their collections are suspended.", { handle: it.creator.handle }))}>{t("Ban creator")}</button>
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
  const [ctx, setCtx] = useState<ReportContext | null>(null);
  const decide = (decision: "dismiss" | "resolve" | "ban_user", ok: string, confirmText?: string) => {
    if (confirmText && !window.confirm(confirmText)) return;
    void run(() => post(`/api/admin/message-reports/${it.id}`, { decision, note: note.trim() || null }), ok);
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
          <label className="inline-label">{t("Note for the journal (optional)")}
            <input type="text" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} style={{ width: "100%" }} />
          </label>
          <div className="actions">
            <button className="btn btn-outline btn-sm" onClick={() => decide("dismiss", t("Report dismissed"))}>{t("Dismiss (nothing wrong)")}</button>
            <button className="btn btn-primary btn-sm" onClick={() => decide("resolve", t("Report handled"))}>{t("Mark as handled")}</button>
            {!it.reported.banned && <button className="btn btn-outline btn-sm danger" onClick={() => decide("ban_user", t("Account banned"), t("Ban @{username}? Their sessions are revoked, and every open report about them is settled.", { username: it.reported.username }))}>{t("Ban @{username}", { username: it.reported.username })}</button>}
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
          <a className="btn btn-outline btn-sm" href={`/api/photos/${p.id}/image`} target="_blank" rel="noreferrer">{t("View")}</a>
          <button className="btn btn-outline btn-sm" onClick={() => run(() => api(`/api/admin/photos/${p.id}`, { method: "DELETE" }), t("Photo restored"))}>{t("Restore")}</button>
        </div>
      ))}
    </section>
  );
}

function Users({ run }: { run: Run }) {
  const t = useT();
  const [q, setQ] = useState("");
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const search = useCallback((term: string) => {
    api<{ users: AdminUser[] }>(`/api/admin/users?q=${encodeURIComponent(term)}`).then((r) => setUsers(r.users)).catch(() => setUsers([]));
  }, []);
  useEffect(() => { queueMicrotask(() => search("")); }, [search]);
  const ban = (u: AdminUser) => {
    const reason = window.prompt(`${t("Ban @{username}? Their sessions are revoked and their collections suspended.", { username: u.username })}\n${t("Reason (kept in the journal):")}`);
    if (reason === null) return;
    void run(async () => { await post(`/api/admin/users/${u.id}`, { action: "ban", note: reason }); search(q); }, t("Account banned"));
  };
  const unban = (u: AdminUser) => run(async () => { await post(`/api/admin/users/${u.id}`, { action: "unban" }); search(q); }, t("Ban lifted"));
  return (
    <section className="section">
      <form className="row" onSubmit={(e) => { e.preventDefault(); search(q); }}>
        <input type="text" value={q} placeholder={t("Username or email")} aria-label={t("Search accounts")} onChange={(e) => setQ(e.target.value)} />
        <button className="btn btn-primary btn-sm">{t("Search")}</button>
      </form>
      <p className="note">{q.trim() ? t("Search results") : t("Banned accounts")}</p>
      {users?.length === 0 && <p className="note">{t("No account found.")}</p>}
      {users?.map((u) => (
        <div key={u.id} className="admin-row">
          <div>
            <b>@{u.username}</b> {u.role !== "USER" && <span className="status draft">{t(u.role.toLowerCase())}</span>} {u.banned && <span className="status ko">{t("Banned")}</span>}
            <small>{u.email}{u.creator ? ` · ${t("creator @{handle}", { handle: u.creator.handle })}` : ""}{u.banReason ? ` · ${u.banReason}` : ""}</small>
          </div>
          {u.role !== "ADMIN" && (u.banned
            ? <button className="btn btn-outline btn-sm" onClick={() => unban(u)}>{t("Lift ban")}</button>
            : <button className="btn btn-outline btn-sm danger" onClick={() => ban(u)}>{t("Ban")}</button>)}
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
