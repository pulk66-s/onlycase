"use client";

import { useCallback, useEffect, useState } from "react";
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
const dateFmt = new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
const ACTION_LABEL: Record<string, string> = {
  DISMISS_REPORTS: "Reports dismissed", HIDE_PHOTO: "Photo hidden", RESTORE_PHOTO: "Photo restored", SUSPEND_SERIES: "Collection suspended",
  RESTORE_SERIES: "Collection restored", APPROVE_SERIES: "Collection approved", REJECT_SERIES: "Collection sent back", BAN_USER: "Account banned", UNBAN_USER: "Ban lifted",
  ACTION_MESSAGE_REPORT: "Message report handled", VIEW_CONVERSATION: "Conversation viewed",
};
const post = (url: string, body: unknown) => api(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** Moderation panel (moderators only; every endpoint is also checked on the server). */
export function AdminView({ toast }: { toast: (m: string) => void }) {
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
    ["review", "To review", c?.pendingSeries], ["reports", "Photo reports", c?.openPhotos], ["messages", "Messages", c?.openMessages], ["done", "Handled photos", undefined], ["takedowns", "Taken down", c ? c.hiddenPhotos + c.suspendedSeries : undefined],
    ["users", "Accounts", c?.bannedUsers], ["log", "Journal", undefined],
  ];
  return (
    <div className="admin">
      <section className="section">
        <h2>Moderation</h2>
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
  if (!items) return <p className="section note">Loading…</p>;
  if (items.length === 0) return <p className="section note">No collection waiting for review 🎉</p>;
  return <>{items.map((s) => <ReviewCard key={s.id} s={s} run={run} />)}</>;
}

function ReviewCard({ s, run }: { s: PendingSeries; run: Run }) {
  const [note, setNote] = useState("");
  return (
    <section className="section report">
      <h3>{s.title}</h3>
      <p className="note">
        by @{s.creator} ({s.creatorName}) · {s.kycVerified ? "identity verified" : "identity NOT verified"} · {s.photos.length} photos · {s.cases.map((k) => `${k.name} ${(k.priceCents / 100).toFixed(2)} €`).join(", ") || "no draw"}
        {s.submittedAt && ` · submitted ${dateFmt.format(new Date(s.submittedAt))}`}
      </p>
      {s.description && <p>{s.description}</p>}
      <div className="review-grid">
        {s.photos.map((p) => (
          // eslint-disable-next-line @next/next/no-img-element
          <a key={p.id} href={p.imageUrl.replace("?size=thumb", "")} target="_blank" rel="noreferrer" title={`#${p.number} ${p.title}${p.isBonus ? " (bonus)" : ""}`}><img src={p.imageUrl} alt={p.title} loading="lazy" /></a>
        ))}
      </div>
      <input type="text" value={note} maxLength={MAX_NOTE_LEN} onChange={(e) => setNote(e.target.value)} placeholder="Note (required to send back, shown to the creator)" aria-label="Review note" />
      <div className="row">
        <button className="btn btn-primary btn-sm" onClick={() => void run(() => post(`/api/admin/series/${s.id}`, { action: "approve", note: note.trim() || null }), "Collection approved ✓")}>Approve</button>
        <button className="btn btn-outline btn-sm danger" disabled={!note.trim()} onClick={() => void run(() => post(`/api/admin/series/${s.id}`, { action: "reject", note: note.trim() }), "Sent back to the creator")}>Send back</button>
      </div>
    </section>
  );
}

function ReportQueue({ view, run }: { view: "open" | "done"; run: Run }) {
  const [items, setItems] = useState<QueueItem[] | null>(null);
  useEffect(() => { api<{ items: QueueItem[] }>(`/api/admin/reports?view=${view}`).then((r) => setItems(r.items)).catch(() => setItems([])); }, [view]);
  if (!items) return <p className="section note">Loading…</p>;
  if (items.length === 0) return <p className="section note">{view === "open" ? "Nothing to review 🎉" : "No handled report yet."}</p>;
  return <>{items.map((it) => <ReportCard key={it.photo.id} it={it} view={view} run={run} />)}</>;
}

function ReportCard({ it, view, run }: { it: QueueItem; view: "open" | "done"; run: Run }) {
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
          <p className="note">{it.series.title} · by {it.creator.displayName} (@{it.creator.handle})</p>
          <div>
            {it.urgent && <span className="status ko">Serious</span>} {it.photo.hidden && <span className="status draft">Hidden</span>}{" "}
            {it.series.status === "SUSPENDED" && <span className="status ko">Collection suspended</span>} {it.creator.banned && <span className="status ko">Creator banned</span>}
          </div>
        </div>
      </div>
      <ul className="report-list">
        {it.reports.map((r) => (
          <li key={r.id}>
            <b>{reasonLabel(r.reason)}</b> <small>· {r.reporter} · {dateFmt.format(new Date(r.createdAt))}{view === "done" ? ` · ${r.status.toLowerCase()}` : ""}</small>
            {r.details && <p className="note">“{r.details}”</p>}
          </li>
        ))}
      </ul>
      {view === "open" && (
        <>
          <label className="inline-label">Note for the journal (optional)
            <input type="text" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} style={{ width: "100%" }} />
          </label>
          <div className="actions">
            <button className="btn btn-outline btn-sm" onClick={() => decide("dismiss", "Reports dismissed")}>Dismiss (photo is fine)</button>
            <button className="btn btn-primary btn-sm" onClick={() => decide("remove", "Photo removed")}>Remove photo</button>
            <button className="btn btn-outline btn-sm danger" onClick={() => decide("suspend_series", "Collection suspended", `Suspend “${it.series.title}”? It goes off sale for everyone.`)}>Suspend collection</button>
            <button className="btn btn-outline btn-sm danger" onClick={() => decide("ban_creator", "Creator banned", `Ban @${it.creator.handle}? Their sessions are revoked and all their collections are suspended.`)}>Ban creator</button>
          </div>
        </>
      )}
    </section>
  );
}

/** Reports about private messages: open queue and handled ones, with the surrounding conversation on demand. */
function MessageReports({ run }: { run: Run }) {
  const [view, setView] = useState<"open" | "done">("open");
  const [items, setItems] = useState<MessageReportItem[] | null>(null);
  useEffect(() => {
    api<{ items: MessageReportItem[] }>(`/api/admin/message-reports?view=${view}`).then((r) => setItems(r.items)).catch(() => setItems([]));
  }, [view]);
  return (
    <>
      <section className="section">
        <div className="filters">
          <button className={`fchip${view === "open" ? " on" : ""}`} onClick={() => { setItems(null); setView("open"); }}>To review</button>
          <button className={`fchip${view === "done" ? " on" : ""}`} onClick={() => { setItems(null); setView("done"); }}>Handled</button>
        </div>
        <p className="note">Messages are private: open the conversation only when needed. Every access is written to the journal.</p>
      </section>
      {!items && <p className="section note">Loading…</p>}
      {items?.length === 0 && <p className="section note">{view === "open" ? "No message report to review 🎉" : "No handled message report yet."}</p>}
      {items?.map((it) => <MessageReportCard key={it.id} it={it} view={view} run={run} />)}
    </>
  );
}

function MessageReportCard({ it, view, run }: { it: MessageReportItem; view: "open" | "done"; run: Run }) {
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
        <b>{MESSAGE_REASON[it.reason] ?? it.reason}</b> <small>· {dateFmt.format(new Date(it.createdAt))}{view === "done" ? ` · ${it.status.toLowerCase()}` : ""}</small>
        <p className="note">
          {it.reporter} reported @{it.reported.username}
          {it.serious && <> <span className="status ko">Serious</span></>} {it.reported.banned && <span className="status ko">Banned</span>}
          {it.openAgainstUser > 1 && <> <span className="status draft">{it.openAgainstUser} open reports about them</span></>}
        </p>
      </div>
      {it.message ? <blockquote className="report-quote">{it.message}</blockquote> : <p className="note">Whole conversation reported (no specific message).</p>}
      {it.details && <p className="note">“{it.details}”</p>}
      {ctx ? (
        <div className="ctx" aria-label="Conversation">
          {ctx.messages.length === 0 && <p className="note">Nothing to show.</p>}
          {ctx.messages.map((m) => (
            <div key={m.id} className={`ctx-msg ${m.from}${m.flagged ? " flagged" : ""}`}>
              <small>{m.from === "reported" ? `@${ctx.reported}` : ctx.reporter} · {dateFmt.format(new Date(m.createdAt))}</small>
              <p>{m.body}</p>
            </div>
          ))}
          <button className="auth-link" onClick={() => setCtx(null)}>Hide conversation</button>
        </div>
      ) : <button className="auth-link" onClick={() => void openContext()}>View the conversation</button>}
      {view === "open" && (
        <>
          <label className="inline-label">Note for the journal (optional)
            <input type="text" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} style={{ width: "100%" }} />
          </label>
          <div className="actions">
            <button className="btn btn-outline btn-sm" onClick={() => decide("dismiss", "Report dismissed")}>Dismiss (nothing wrong)</button>
            <button className="btn btn-primary btn-sm" onClick={() => decide("resolve", "Report handled")}>Mark as handled</button>
            {!it.reported.banned && <button className="btn btn-outline btn-sm danger" onClick={() => decide("ban_user", "Account banned", `Ban @${it.reported.username}? Their sessions are revoked, and every open report about them is settled.`)}>Ban @{it.reported.username}</button>}
          </div>
        </>
      )}
    </section>
  );
}

function Takedowns({ overview, run }: { overview: Overview | null; run: Run }) {
  if (!overview) return <p className="section note">Loading…</p>;
  const { series, photos } = overview.takedowns;
  if (series.length === 0 && photos.length === 0) return <p className="section note">Nothing is taken down right now.</p>;
  return (
    <section className="section">
      {series.length > 0 && <h2>Suspended collections</h2>}
      {series.map((s) => (
        <div key={s.id} className="admin-row">
          <div><b>{s.title}</b><small>@{s.creator}</small></div>
          <button className="btn btn-outline btn-sm" onClick={() => run(() => post(`/api/admin/series/${s.id}`, { action: "restore" }), "Collection restored")}>Restore</button>
        </div>
      ))}
      {photos.length > 0 && <h2>Hidden photos</h2>}
      {photos.map((p) => (
        <div key={p.id} className="admin-row">
          <div><b>{p.label}</b><small>{p.series}</small></div>
          <a className="btn btn-outline btn-sm" href={`/api/photos/${p.id}/image`} target="_blank" rel="noreferrer">View</a>
          <button className="btn btn-outline btn-sm" onClick={() => run(() => api(`/api/admin/photos/${p.id}`, { method: "DELETE" }), "Photo restored")}>Restore</button>
        </div>
      ))}
    </section>
  );
}

function Users({ run }: { run: Run }) {
  const [q, setQ] = useState("");
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const search = useCallback((term: string) => {
    api<{ users: AdminUser[] }>(`/api/admin/users?q=${encodeURIComponent(term)}`).then((r) => setUsers(r.users)).catch(() => setUsers([]));
  }, []);
  useEffect(() => { queueMicrotask(() => search("")); }, [search]);
  const ban = (u: AdminUser) => {
    const reason = window.prompt(`Ban @${u.username}? Their sessions are revoked and their collections suspended.\nReason (kept in the journal):`);
    if (reason === null) return;
    void run(async () => { await post(`/api/admin/users/${u.id}`, { action: "ban", note: reason }); search(q); }, "Account banned");
  };
  const unban = (u: AdminUser) => run(async () => { await post(`/api/admin/users/${u.id}`, { action: "unban" }); search(q); }, "Ban lifted");
  return (
    <section className="section">
      <form className="row" onSubmit={(e) => { e.preventDefault(); search(q); }}>
        <input type="text" value={q} placeholder="Username or email" aria-label="Search accounts" onChange={(e) => setQ(e.target.value)} />
        <button className="btn btn-primary btn-sm">Search</button>
      </form>
      <p className="note">{q.trim() ? "Search results" : "Banned accounts"}</p>
      {users?.length === 0 && <p className="note">No account found.</p>}
      {users?.map((u) => (
        <div key={u.id} className="admin-row">
          <div>
            <b>@{u.username}</b> {u.role !== "USER" && <span className="status draft">{u.role.toLowerCase()}</span>} {u.banned && <span className="status ko">Banned</span>}
            <small>{u.email}{u.creator ? ` · creator @${u.creator.handle}` : ""}{u.banReason ? ` · ${u.banReason}` : ""}</small>
          </div>
          {u.role !== "ADMIN" && (u.banned
            ? <button className="btn btn-outline btn-sm" onClick={() => unban(u)}>Lift ban</button>
            : <button className="btn btn-outline btn-sm danger" onClick={() => ban(u)}>Ban</button>)}
        </div>
      ))}
    </section>
  );
}

function Journal() {
  const [rows, setRows] = useState<LogRow[] | null>(null);
  useEffect(() => { api<{ log: LogRow[] }>("/api/admin/log").then((r) => setRows(r.log)).catch(() => setRows([])); }, []);
  if (!rows) return <p className="section note">Loading…</p>;
  if (rows.length === 0) return <p className="section note">No moderation action yet.</p>;
  return (
    <section className="section">
      {rows.map((r) => (
        <div key={r.id} className="admin-row">
          <div>
            <b>{ACTION_LABEL[r.action] ?? r.action}</b> <small>· {r.target}</small>
            <small>{dateFmt.format(new Date(r.createdAt))} · {r.by}{r.note ? ` · ${r.note}` : ""}</small>
          </div>
        </div>
      ))}
    </section>
  );
}
