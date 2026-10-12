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
type Overview = {
  counts: { openPhotos: number; hiddenPhotos: number; suspendedSeries: number; bannedUsers: number };
  takedowns: { series: { id: string; title: string; creator: string }[]; photos: { id: string; label: string; series: string }[] };
};
type AdminUser = {
  id: string; username: string; email: string; role: string; banned: boolean; banReason: string | null; reportsMade: number;
  creator: { handle: string; series: { id: string; title: string; status: string }[] } | null;
};
type LogRow = { id: string; action: string; targetType: string; target: string; note: string | null; by: string; createdAt: string };

type Section = "reports" | "done" | "takedowns" | "users" | "log";
const dateFmt = new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
const ACTION_LABEL: Record<string, string> = {
  DISMISS_REPORTS: "Reports dismissed", HIDE_PHOTO: "Photo hidden", RESTORE_PHOTO: "Photo restored", SUSPEND_SERIES: "Collection suspended",
  RESTORE_SERIES: "Collection restored", BAN_USER: "Account banned", UNBAN_USER: "Ban lifted",
};
const post = (url: string, body: unknown) => api(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** Moderation panel (moderators only; every endpoint is also checked on the server). */
export function AdminView({ toast }: { toast: (m: string) => void }) {
  const [section, setSection] = useState<Section>("reports");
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
    ["reports", "Reports", c?.openPhotos], ["done", "Handled", undefined], ["takedowns", "Taken down", c ? c.hiddenPhotos + c.suspendedSeries : undefined],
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
      {(section === "reports" || section === "done") && <ReportQueue key={`${section}-${version}`} view={section === "reports" ? "open" : "done"} run={run} />}
      {section === "takedowns" && <Takedowns overview={overview} run={run} />}
      {section === "users" && <Users key={version} run={run} />}
      {section === "log" && <Journal key={version} />}
    </div>
  );
}

type Run = (fn: () => Promise<unknown>, ok: string) => Promise<void>;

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
