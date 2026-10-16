"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { FEATURE_ACCEPTED_POINTS, FEATURE_SHIPPED_POINTS } from "@/lib/beta-score";
import { LOCALE_FORMAT_TAGS } from "@/i18n/config";
import { useLocale, useT } from "@/i18n/provider";
import { api } from "./types";

type Status = "SUBMITTED" | "ACCEPTED" | "IN_PROGRESS" | "TESTING" | "SHIPPED" | "REJECTED";
type Attachment = { id: string; name: string; size: number; image: boolean; url: string | null };
type FeatureRequest = {
  id: string; title: string; description: string; status: Status; response: string | null; author: string | null; mine: boolean;
  createdAt: string; statusChangedAt: string | null; attachments: Attachment[];
  votes: number; voted: boolean; votable: boolean; comments: number;
};
type Comment = { id: string; body: string; createdAt: string; author: string | null; mine: boolean; byAuthor: boolean; byTeam: boolean; deletable: boolean };
type Filter = "all" | "pending" | "active" | "SHIPPED" | "REJECTED" | "mine";
type Sort = "top" | "new";

/** The development steps, in order; a turned-down request leaves the track. */
const STEPS: Status[] = ["SUBMITTED", "ACCEPTED", "IN_PROGRESS", "TESTING", "SHIPPED"];
const STATUS_LABEL: Record<Status, string> = {
  SUBMITTED: "Waiting for review", ACCEPTED: "Accepted", IN_PROGRESS: "In development", TESTING: "Testing", SHIPPED: "Shipped", REJECTED: "Rejected",
};
const STATUS_CLASS: Record<Status, string> = { SUBMITTED: "draft", ACCEPTED: "prog", IN_PROGRESS: "prog", TESTING: "prog", SHIPPED: "ok", REJECTED: "ko" };
const ACTIVE: Status[] = ["ACCEPTED", "IN_PROGRESS", "TESTING"];

const MAX_TITLE = 120, MAX_DESCRIPTION = 5000, MAX_RESPONSE = 1000, MAX_COMMENT = 1000, MAX_FILES = 8;
const MB = 1024 * 1024;
const MAX_TOTAL = 50 * MB, MAX_IMAGE = 12 * MB;
const ACCEPT = "image/jpeg,image/png,image/webp,image/gif,.zip,application/zip,application/x-zip-compressed";
const isZipName = (f: File) => /\.zip$/i.test(f.name) || f.type.includes("zip");
const size = (n: number) => (n >= MB ? `${(n / MB).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** Beta feature requests: members suggest features, everybody follows on the board what the admin decided and how far it went. */
export function FeatureBoard({ toast, admin }: { toast: (m: string) => void; admin: boolean }) {
  const t = useT();
  const [rows, setRows] = useState<FeatureRequest[] | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [sort, setSort] = useState<Sort>("top");
  const [composing, setComposing] = useState(false);
  const load = useCallback(() => {
    api<{ requests: FeatureRequest[] }>("/api/feature-requests").then((r) => setRows(r.requests)).catch((e) => { setRows([]); toast((e as Error).message); });
  }, [toast]);
  useEffect(() => { queueMicrotask(load); }, [load]);

  const count = (f: Filter) => (rows ?? []).filter((r) => matches(r, f)).length;
  const filters: [Filter, string][] = [
    ["all", t("All")], ["pending", t("Waiting for review")], ["active", t("In progress")], ["SHIPPED", t("Shipped")], ["REJECTED", t("Rejected")], ["mine", t("Mine")],
  ];
  // Most voted first (ties: newest first); the API already returns newest first.
  const shown = (rows ?? []).filter((r) => matches(r, filter)).sort((a, b) => (sort === "top" ? b.votes - a.votes : 0));
  /** Applies a vote locally, without reloading the board (the row would otherwise jump while the member reads it). */
  const voted = (id: string, v: { votes: number; voted: boolean }) => setRows((rs) => rs && rs.map((r) => (r.id === id ? { ...r, ...v } : r)));
  const commented = (id: string, n: number) => setRows((rs) => rs && rs.map((r) => (r.id === id ? { ...r, comments: n } : r)));
  return (
    <>
      <section className="section">
        <div className="fr-head">
          <div>
            <h2>{t("Feature requests")}</h2>
            <p className="note">{t("Missing something in OnlyCase? Suggest it here. Every request is read, and this board shows everyone whether it is accepted or turned down (and why), then each step of its development.")} {t("Vote for the ideas you want most and give your opinion in the comments: it helps us choose what comes first.")}</p>
          </div>
          {!composing && <button className="btn btn-primary" onClick={() => setComposing(true)}>{t("Suggest a feature")}</button>}
        </div>
        {composing && <NewRequest toast={toast} onCancel={() => setComposing(false)} onSent={() => { setComposing(false); setFilter("mine"); load(); }} />}
      </section>
      <section className="section">
        <div className="filters">
          {filters.map(([k, label]) => {
            const n = count(k);
            return <button key={k} className={`fchip${filter === k ? " on" : ""}`} onClick={() => setFilter(k)}>{label}{rows && n ? ` · ${n}` : ""}</button>;
          })}
          <span className="fr-sort" role="radiogroup" aria-label={t("Sort")}>
            {([["top", t("Most voted")], ["new", t("Newest")]] as [Sort, string][]).map(([k, label]) => (
              <button key={k} type="button" role="radio" aria-checked={sort === k} className={`fchip${sort === k ? " on" : ""}`} onClick={() => setSort(k)}>{label}</button>
            ))}
          </span>
        </div>
        {!rows && <p className="note">{t("Loading…")}</p>}
        {rows && shown.length === 0 && <p className="note">{filter === "all" ? t("No request yet: be the first to suggest a feature!") : t("Nothing here.")}</p>}
        {shown.length > 0 && (
          <div className="fr-table" role="list">
            <div className="fr-line fr-th-line" aria-hidden="true">
              <span className="fr-th fr-th-votes">{t("Votes")}</span>
              <div className="fr-th"><span>{t("Feature")}</span><span>{t("Progress")}</span><span>{t("Status")}</span></div>
            </div>
            {shown.map((r) => <RequestRow key={r.id} r={r} admin={admin} toast={toast} onChanged={load} onVoted={voted} onCommented={commented} />)}
          </div>
        )}
      </section>
    </>
  );
}

function matches(r: FeatureRequest, f: Filter) {
  if (f === "all") return true;
  if (f === "mine") return r.mine;
  if (f === "pending") return r.status === "SUBMITTED";
  if (f === "active") return ACTIVE.includes(r.status);
  return r.status === f;
}

function Stepper({ status }: { status: Status }) {
  const t = useT();
  if (status === "REJECTED") return <div className="fr-steps rejected" aria-label={t(STATUS_LABEL.REJECTED)}>{STEPS.map((s) => <i key={s} />)}</div>;
  const at = STEPS.indexOf(status);
  return (
    <div className="fr-steps" role="img" aria-label={t("Step {n} of {total}: {status}", { n: at + 1, total: STEPS.length, status: t(STATUS_LABEL[status]) })}>
      {STEPS.map((s, i) => <i key={s} className={i < at ? "done" : i === at ? "now" : ""} title={t(STATUS_LABEL[s])} />)}
    </div>
  );
}

const useDate = () => {
  const locale = useLocale();
  return (iso: string) => new Intl.DateTimeFormat(LOCALE_FORMAT_TAGS[locale], { day: "numeric", month: "short", year: "numeric" }).format(new Date(iso));
};

function RequestRow({ r, admin, toast, onChanged, onVoted, onCommented }: {
  r: FeatureRequest; admin: boolean; toast: (m: string) => void; onChanged: () => void;
  onVoted: (id: string, v: { votes: number; voted: boolean }) => void; onCommented: (id: string, n: number) => void;
}) {
  const t = useT();
  const date = useDate();
  const [open, setOpen] = useState(false);
  const images = r.attachments.filter((a) => a.image && a.url);
  const files = r.attachments.filter((a) => !a.image);
  return (
    <div className={`fr-row${open ? " open" : ""}${r.mine ? " mine" : ""}`} role="listitem">
      <div className="fr-line">
        <VoteButton r={r} toast={toast} onVoted={onVoted} />
        <button type="button" className="fr-summary" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          <span className="fr-title">
            <b>{r.title}</b>
            <small>
              {r.author ? `@${r.author}` : t("deleted account")} · {date(r.createdAt)}
              {r.attachments.length > 0 && ` · 📎 ${r.attachments.length}`}
              {r.comments > 0 && <> · <span aria-label={t("{n} comments", { n: r.comments })}>💬 {r.comments}</span></>}
              {r.mine && <> · <span className="fr-mine">{t("you")}</span></>}
            </small>
          </span>
          <Stepper status={r.status} />
          <span><span className={`status ${STATUS_CLASS[r.status]}`}>{t(STATUS_LABEL[r.status])}</span></span>
        </button>
      </div>
      {r.response && !open && <p className="fr-response short"><b>{t("Answer:")}</b> {r.response}</p>}
      {open && (
        <div className="fr-detail">
          <p className="fb-msg">{r.description}</p>
          {images.length > 0 && (
            <div className="fr-images">
              {images.map((a) => (
                // eslint-disable-next-line @next/next/no-img-element
                <a key={a.id} href={a.url!} target="_blank" rel="noreferrer" title={a.name}><img src={a.url!} alt={a.name} loading="lazy" /></a>
              ))}
            </div>
          )}
          {files.length > 0 && (
            <ul className="fr-files">
              {files.map((a) => (
                <li key={a.id}>
                  🗜️ {a.url ? <a href={a.url} download={a.name}>{a.name}</a> : <span>{a.name}</span>} <small>· {size(a.size)}{!a.url && ` · ${t("visible to its author only")}`}</small>
                </li>
              ))}
            </ul>
          )}
          {r.response && <p className="fr-response"><b>{t("Answer:")}</b> {r.response}</p>}
          {r.statusChangedAt && <small className="note">{t("Status updated {date}", { date: date(r.statusChangedAt) })}</small>}
          <Comments requestId={r.id} toast={toast} onCount={(n) => onCommented(r.id, n)} />
          {admin && <AdminControls r={r} toast={toast} onChanged={onChanged} />}
        </div>
      )}
    </div>
  );
}

/** Upvote toggle. Once a request is shipped or turned down the count stays shown, but it can't be voted any more. */
function VoteButton({ r, toast, onVoted }: { r: FeatureRequest; toast: (m: string) => void; onVoted: (id: string, v: { votes: number; voted: boolean }) => void }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const closed = !r.votable && !r.voted;
  async function toggle() {
    setBusy(true);
    try {
      onVoted(r.id, await api<{ votes: number; voted: boolean }>(`/api/feature-requests/${r.id}/vote`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ vote: !r.voted }),
      }));
    } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  }
  return (
    <button type="button" className={`fr-vote${r.voted ? " on" : ""}`} disabled={busy || closed} aria-pressed={r.voted} onClick={() => void toggle()}
      title={closed ? t("This request is closed to votes.") : r.voted ? t("Withdraw my vote") : t("I want this too")}
      aria-label={t("{n} votes", { n: r.votes })}>
      <span aria-hidden="true">▲</span>
      <b>{r.votes}</b>
    </button>
  );
}

/** The discussion under a request: every member reads it and can give their opinion. */
function Comments({ requestId, toast, onCount }: { requestId: string; toast: (m: string) => void; onCount: (n: number) => void }) {
  const t = useT();
  const date = useDate();
  const [comments, setComments] = useState<Comment[] | null>(null);
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    api<{ comments: Comment[] }>(`/api/feature-requests/${requestId}/comments`)
      .then((r) => { setComments(r.comments); onCount(r.comments.length); })
      .catch((e) => { setComments([]); toast((e as Error).message); });
    // onCount is a fresh closure on every render of the row: reloading on it would loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestId, toast]);
  useEffect(() => { queueMicrotask(load); }, [load]);

  async function send() {
    setBusy(true);
    try {
      await api(`/api/feature-requests/${requestId}/comments`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ body }) });
      setBody("");
      load();
    } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  }
  async function remove(c: Comment) {
    if (!window.confirm(t("Delete this comment?"))) return;
    try { await api(`/api/feature-requests/comments/${c.id}`, { method: "DELETE" }); toast(t("Comment deleted")); load(); } catch (e) { toast((e as Error).message); }
  }
  return (
    <div className="fr-comments">
      <b>{t("Comments")}{comments && comments.length > 0 ? ` · ${comments.length}` : ""}</b>
      {!comments && <small className="note">{t("Loading…")}</small>}
      {comments && comments.length === 0 && <small className="note">{t("No comment yet. What do you think of this idea?")}</small>}
      {comments && comments.length > 0 && (
        <ul>
          {comments.map((c) => (
            <li key={c.id} className={c.byTeam ? "team" : ""}>
              <small>
                <b>{c.author ? `@${c.author}` : t("deleted account")}</b>
                {c.byTeam && <> · <span className="fr-badge">{t("Team")}</span></>}
                {c.byAuthor && !c.byTeam && <> · <span className="fr-badge">{t("Author")}</span></>}
                {" · "}{date(c.createdAt)}
                {c.deletable && <button type="button" className="auth-link" onClick={() => void remove(c)}>{t("Delete")}</button>}
              </small>
              <p>{c.body}</p>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <textarea rows={2} maxLength={MAX_COMMENT} value={body} onChange={(e) => setBody(e.target.value)} aria-label={t("Your comment")}
          placeholder={t("Your opinion: would you use it, how, what is missing…")} />
        <div className="actions">
          <button className="btn btn-primary btn-sm" type="submit" disabled={busy || !body.trim()}>{busy ? t("Sending…") : t("Comment")}</button>
        </div>
      </form>
    </div>
  );
}

function AdminControls({ r, toast, onChanged }: { r: FeatureRequest; toast: (m: string) => void; onChanged: () => void }) {
  const t = useT();
  const [status, setStatus] = useState<Status>(r.status);
  const [response, setResponse] = useState(r.response ?? "");
  const [busy, setBusy] = useState(false);
  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try { await fn(); toast(ok); onChanged(); } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  };
  const save = () => act(() => api(`/api/admin/feature-requests/${r.id}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status, response: response.trim() || null }),
  }), t("Request updated"));
  const remove = () => { if (window.confirm(t("Delete “{title}” and its files for good?", { title: r.title }))) void act(() => api(`/api/admin/feature-requests/${r.id}`, { method: "DELETE" }), t("Request deleted")); };
  const needsReason = status === "REJECTED" && !response.trim();
  return (
    <div className="fr-admin">
      <b>{t("Your decision")}</b>
      <small className="note">{t("The author earns {accepted} beta points once the request is accepted, {shipped} more once shipped; turning it down takes them back.", { accepted: FEATURE_ACCEPTED_POINTS, shipped: FEATURE_SHIPPED_POINTS })}</small>
      <div className="filters" role="radiogroup" aria-label={t("Status")}>
        {[...STEPS, "REJECTED" as const].map((s) => (
          <button key={s} type="button" role="radio" aria-checked={status === s} className={`fchip${status === s ? " on" : ""}`} onClick={() => setStatus(s)}>{t(STATUS_LABEL[s])}</button>
        ))}
      </div>
      <textarea rows={3} maxLength={MAX_RESPONSE} value={response} onChange={(e) => setResponse(e.target.value)} aria-label={t("Answer shown on the board")}
        placeholder={status === "REJECTED" ? t("Why is it turned down? (required, shown to everyone)") : t("Answer shown on the board (optional): what is planned, where it stands…")} />
      <div className="actions">
        <button className="btn btn-outline btn-sm danger" disabled={busy} onClick={remove}>{t("Delete")}</button>
        <button className="btn btn-primary btn-sm" disabled={busy || needsReason} onClick={() => void save()}>{t("Save")}</button>
      </div>
    </div>
  );
}

function NewRequest({ toast, onCancel, onSent }: { toast: (m: string) => void; onCancel: () => void; onSent: () => void }) {
  const t = useT();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const total = files.reduce((n, f) => n + f.size, 0);

  function add(list: FileList | null) {
    if (!list) return;
    const next = [...files];
    for (const f of Array.from(list)) {
      if (!isZipName(f) && !f.type.startsWith("image/")) { toast(t("“{name}”: attach images or zip archives only.", { name: f.name })); continue; }
      if (!isZipName(f) && f.size > MAX_IMAGE) { toast(t("“{name}” is too large (12 MB per image).", { name: f.name })); continue; }
      if (next.length >= MAX_FILES) { toast(t("At most {max} files.", { max: MAX_FILES })); break; }
      next.push(f);
    }
    setFiles(next);
    if (input.current) input.current.value = "";
  }
  async function send() {
    if (total > MAX_TOTAL) { toast(t("Attachments are too large (50 MB in total).")); return; }
    setBusy(true);
    try {
      const form = new FormData();
      form.set("title", title);
      form.set("description", description);
      for (const f of files) form.append("files", f, f.name);
      await api("/api/feature-requests", { method: "POST", body: form });
      toast(t("Thank you! Your request is on the board."));
      onSent();
    } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  }
  return (
    <form className="fr-form" onSubmit={(e) => { e.preventDefault(); void send(); }}>
      <label>{t("Title")}
        <input type="text" required maxLength={MAX_TITLE} value={title} autoFocus onChange={(e) => setTitle(e.target.value)} placeholder={t("e.g. Sort my collection by rarity")} />
      </label>
      <label>{t("Description")}
        <textarea rows={6} required maxLength={MAX_DESCRIPTION} value={description} onChange={(e) => setDescription(e.target.value)}
          placeholder={t("What would you like to do, and why? The more concrete, the better.")} />
        <small className="note">{description.length}/{MAX_DESCRIPTION}</small>
      </label>
      <div className="fr-attach">
        <label className="btn btn-outline btn-sm">
          📎 {t("Add images or a zip")}
          <input ref={input} type="file" multiple accept={ACCEPT} hidden onChange={(e) => add(e.target.files)} />
        </label>
        <small className="note">{t("Up to {n} files, 50 MB in total (12 MB per image). Images are visible to every member; a zip only to you and the team.", { n: MAX_FILES })}</small>
        {files.length > 0 && (
          <ul className="fr-files">
            {files.map((f, i) => (
              <li key={`${f.name}-${i}`}>
                {isZipName(f) ? "🗜️" : "🖼️"} {f.name} <small>· {size(f.size)}</small>
                <button type="button" className="auth-link" aria-label={t("Remove {name}", { name: f.name })} onClick={() => setFiles(files.filter((_, j) => j !== i))}>✕</button>
              </li>
            ))}
          </ul>
        )}
        {total > MAX_TOTAL && <small className="fr-error">{t("Attachments are too large (50 MB in total).")}</small>}
      </div>
      <div className="actions">
        <button className="btn" type="button" onClick={onCancel}>{t("Cancel")}</button>
        <button className="btn btn-primary" type="submit" disabled={busy || !title.trim() || !description.trim() || total > MAX_TOTAL}>{busy ? t("Sending…") : t("Send my request")}</button>
      </div>
    </form>
  );
}
