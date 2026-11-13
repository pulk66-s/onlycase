"use client";

import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { FEATURE_ACCEPTED_POINTS, FEATURE_SHIPPED_POINTS } from "@/lib/beta-score";
import { LOCALE_FORMAT_TAGS } from "@/i18n/config";
import { useLocale, useT } from "@/i18n/provider";
import { api } from "./types";

type Status = "SUBMITTED" | "ACCEPTED" | "IN_PROGRESS" | "TESTING" | "SHIPPED" | "REJECTED";
type Attachment = { id: string; name: string; size: number; image: boolean; url: string | null };
type FeatureRequest = {
  id: string; title: string; description: string; status: Status; response: string | null; author: string | null; mine: boolean;
  createdAt: string; statusChangedAt: string | null; attachments: Attachment[];
  score: number; myVote: number; comments: number; following: boolean;
};
type Comment = { id: string; parentId: string | null; body: string; deleted: boolean; author: string | null; team: boolean; mine: boolean; createdAt: string };
type Filter = "all" | "pending" | "active" | "SHIPPED" | "REJECTED" | "mine";
type Sort = "hot" | "top" | "new";

/** "Hot": the score counts in orders of magnitude, and every 12.5 hours of age weigh as much as one of them. */
const hot = (r: FeatureRequest) => Math.sign(r.score) * Math.log10(Math.max(Math.abs(r.score), 1)) + Date.parse(r.createdAt) / 45_000_000;
const SORTS: Record<Sort, (a: FeatureRequest, b: FeatureRequest) => number> = {
  hot: (a, b) => hot(b) - hot(a),
  top: (a, b) => b.score - a.score || Date.parse(b.createdAt) - Date.parse(a.createdAt),
  new: (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt),
};
const MAX_COMMENT = 2000;

/** The development steps, in order; a turned-down request leaves the track. */
const STEPS: Status[] = ["SUBMITTED", "ACCEPTED", "IN_PROGRESS", "TESTING", "SHIPPED"];
const STATUS_LABEL: Record<Status, string> = {
  SUBMITTED: "Waiting for review", ACCEPTED: "Accepted", IN_PROGRESS: "In development", TESTING: "Testing", SHIPPED: "Shipped", REJECTED: "Rejected",
};
const STATUS_CLASS: Record<Status, string> = { SUBMITTED: "draft", ACCEPTED: "prog", IN_PROGRESS: "prog", TESTING: "prog", SHIPPED: "ok", REJECTED: "ko" };
const ACTIVE: Status[] = ["ACCEPTED", "IN_PROGRESS", "TESTING"];

const MAX_TITLE = 120, MAX_DESCRIPTION = 5000, MAX_RESPONSE = 1000, MAX_FILES = 8;
const MB = 1024 * 1024;
const MAX_TOTAL = 50 * MB, MAX_IMAGE = 12 * MB;
const ACCEPT = "image/jpeg,image/png,image/webp,image/gif,.zip,application/zip,application/x-zip-compressed";
const isZipName = (f: File) => /\.zip$/i.test(f.name) || f.type.includes("zip");
const size = (n: number) => (n >= MB ? `${(n / MB).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** Beta feature requests: members suggest features, everybody follows on the board what the admin decided and how far it went. */
export function FeatureBoard({ toast, admin, focus = null }: { toast: (m: string) => void; admin: boolean; focus?: string | null }) {
  const t = useT();
  const [rows, setRows] = useState<FeatureRequest[] | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [sort, setSort] = useState<Sort>("hot");
  const [composing, setComposing] = useState(false);
  const load = useCallback(() => {
    api<{ requests: FeatureRequest[] }>("/api/feature-requests").then((r) => setRows(r.requests)).catch((e) => { setRows([]); toast((e as Error).message); });
  }, [toast]);
  useEffect(() => { queueMicrotask(load); }, [load]);
  const patch = useCallback((id: string, p: Partial<FeatureRequest>) => setRows((rs) => rs && rs.map((r) => (r.id === id ? { ...r, ...p } : r))), []);

  const count = (f: Filter) => (rows ?? []).filter((r) => matches(r, f)).length;
  const filters: [Filter, string][] = [
    ["all", t("All")], ["pending", t("Waiting for review")], ["active", t("In progress")], ["SHIPPED", t("Shipped")], ["REJECTED", t("Rejected")], ["mine", t("Mine")],
  ];
  const sorts: [Sort, string][] = [["hot", t("🔥 Hot")], ["top", t("⬆️ Top")], ["new", t("🕒 New")]];
  const shown = (rows ?? []).filter((r) => matches(r, filter)).sort(SORTS[sort]);
  return (
    <>
      <section className="section">
        <div className="fr-head">
          <div>
            <h2>{t("Feature requests")}</h2>
            <p className="note">{t("Missing something in OnlyCase? Suggest it here. Every request is read, and this board shows everyone whether it is accepted or turned down (and why), then each step of its development.")}</p>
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
        </div>
        <div className="filters fr-sort" role="radiogroup" aria-label={t("Sort by")}>
          {sorts.map(([k, label]) => (
            <button key={k} type="button" role="radio" aria-checked={sort === k} className={`fchip${sort === k ? " on" : ""}`} onClick={() => setSort(k)}>{label}</button>
          ))}
        </div>
        {!rows && <p className="note">{t("Loading…")}</p>}
        {rows && shown.length === 0 && <p className="note">{filter === "all" ? t("No request yet: be the first to suggest a feature!") : t("Nothing here.")}</p>}
        {shown.length > 0 && (
          <div className="fr-table" role="list">
            <div className="fr-row fr-line fr-th-line" aria-hidden="true"><span className="fr-vote-gap" /><div className="fr-th"><span>{t("Feature")}</span><span>{t("Progress")}</span><span>{t("Status")}</span></div></div>
            {shown.map((r) => <RequestRow key={r.id} r={r} admin={admin} toast={toast} onChanged={load} patch={patch} focused={r.id === focus} />)}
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

function useDate() {
  const locale = useLocale();
  return (iso: string) => new Intl.DateTimeFormat(LOCALE_FORMAT_TAGS[locale], { day: "numeric", month: "short", year: "numeric" }).format(new Date(iso));
}

function RequestRow({ r, admin, toast, onChanged, patch, focused }: {
  r: FeatureRequest; admin: boolean; toast: (m: string) => void; onChanged: () => void; patch: (id: string, p: Partial<FeatureRequest>) => void; focused: boolean;
}) {
  const t = useT();
  const date = useDate();
  const [open, setOpen] = useState(focused);
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => { if (focused) row.current?.scrollIntoView({ block: "start", behavior: "smooth" }); }, [focused]);
  const images = r.attachments.filter((a) => a.image && a.url);
  const files = r.attachments.filter((a) => !a.image);
  const follow = async () => {
    try {
      const res = await api<{ following: boolean }>(`/api/feature-requests/${r.id}/follow`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ following: !r.following }),
      });
      patch(r.id, { following: res.following });
      toast(res.following ? t("You'll get an email for each new comment or status.") : t("You won't get emails about this request any more."));
    } catch (e) { toast((e as Error).message); }
  };
  return (
    <div ref={row} className={`fr-row${open ? " open" : ""}${r.mine ? " mine" : ""}`} role="listitem">
      <div className="fr-line">
        <Votes r={r} toast={toast} patch={patch} />
        <button type="button" className="fr-summary" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          <span className="fr-title">
            <b>{r.title}</b>
            <small>
              {r.author ? `@${r.author}` : t("deleted account")} · {date(r.createdAt)}
              {r.attachments.length > 0 && ` · 📎 ${r.attachments.length}`}
              {` · 💬 ${r.comments}`}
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
          {admin && <AdminControls r={r} toast={toast} onChanged={onChanged} />}
          <div className="fr-follow">
            <button type="button" className={`btn btn-sm ${r.following ? "btn-outline" : "btn-primary"}`} aria-pressed={r.following} onClick={() => void follow()}>
              {r.following ? t("🔕 Unfollow") : t("🔔 Follow")}
            </button>
            <small className="note">{r.following ? t("You get an email for each new comment or status.") : t("Follow it to get an email for each new comment or status.")}</small>
          </div>
          <Discussion r={r} admin={admin} toast={toast} patch={patch} />
        </div>
      )}
    </div>
  );
}

/** Up and down arrows around the score. A member's own request shows its score but can't be voted on. */
function Votes({ r, toast, patch }: { r: FeatureRequest; toast: (m: string) => void; patch: (id: string, p: Partial<FeatureRequest>) => void }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const cast = async (v: 1 | -1) => {
    const value = r.myVote === v ? 0 : v;
    setBusy(true);
    try {
      const res = await api<{ score: number; myVote: number }>(`/api/feature-requests/${r.id}/vote`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ value }),
      });
      patch(r.id, { ...res, ...(value === 1 && !r.following && r.myVote === 0 ? { following: true } : {}) });
    } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  };
  const off = busy || r.mine;
  const why = r.mine ? t("You can't vote on your own request.") : undefined;
  return (
    <div className="fr-vote" data-v={r.myVote}>
      <button type="button" disabled={off} title={why ?? t("Vote up")} aria-label={t("Vote up")} aria-pressed={r.myVote === 1} onClick={() => void cast(1)}>▲</button>
      <b aria-label={t("Score: {n}", { n: r.score })}>{r.score}</b>
      <button type="button" disabled={off} title={why ?? t("Vote down")} aria-label={t("Vote down")} aria-pressed={r.myVote === -1} onClick={() => void cast(-1)}>▼</button>
    </div>
  );
}

/** The request's comment thread: replies nest under their parent, a removed comment leaves a placeholder. */
function Discussion({ r, admin, toast, patch }: { r: FeatureRequest; admin: boolean; toast: (m: string) => void; patch: (id: string, p: Partial<FeatureRequest>) => void }) {
  const t = useT();
  const [comments, setComments] = useState<Comment[] | null>(null);
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const load = useCallback(() => {
    api<{ comments: Comment[] }>(`/api/feature-requests/${r.id}/comments`).then((res) => setComments(res.comments)).catch((e) => { setComments([]); toast((e as Error).message); });
  }, [r.id, toast]);
  useEffect(() => { queueMicrotask(load); }, [load]);
  const live = (list: Comment[]) => list.filter((c) => !c.deleted).length;

  const send = async (body: string, parentId: string | null) => {
    const c = await api<Comment>(`/api/feature-requests/${r.id}/comments`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ body, parentId }),
    });
    const next = [...(comments ?? []), c];
    setComments(next);
    setReplyTo(null);
    patch(r.id, { comments: live(next), following: true });
  };
  const remove = async (c: Comment) => {
    if (!window.confirm(t("Delete this comment?"))) return;
    try {
      await api(`/api/feature-requests/comments/${c.id}`, { method: "DELETE" });
      const next = (comments ?? []).map((x) => (x.id === c.id ? { ...x, body: "", deleted: true, author: null, mine: false, team: false } : x));
      setComments(next);
      patch(r.id, { comments: live(next) });
    } catch (e) { toast((e as Error).message); }
  };

  const children = new Map<string | null, Comment[]>();
  for (const c of comments ?? []) children.set(c.parentId, [...(children.get(c.parentId) ?? []), c]);
  // Replies indent under their parent; past a few levels they stop indenting, so a long exchange stays readable on a phone.
  const renderThread = (parentId: string | null, depth: number): ReactNode =>
    (children.get(parentId) ?? []).map((c) => (
      <li key={c.id} className={`fr-comment${c.deleted ? " deleted" : ""}`}>
        <CommentView c={c} canDelete={!c.deleted && (c.mine || admin)} onReply={() => setReplyTo(replyTo === c.id ? null : c.id)} onDelete={() => void remove(c)} />
        {replyTo === c.id && <CommentForm toast={toast} autoFocus onCancel={() => setReplyTo(null)} onSend={(body) => send(body, c.id)} label={t("Reply")} />}
        {children.has(c.id) && <ul className={`fr-thread${depth >= 3 ? " flat" : ""}`}>{renderThread(c.id, depth + 1)}</ul>}
      </li>
    ));

  return (
    <div className="fr-discussion">
      <b>{t("Discussion")}{comments && comments.length > 0 ? ` · ${live(comments)}` : ""}</b>
      <CommentForm toast={toast} onSend={(body) => send(body, null)} label={t("Comment")} placeholder={t("Your opinion, a use case, an idea to make it better…")} />
      {!comments && <p className="note">{t("Loading…")}</p>}
      {comments?.length === 0 && <p className="note">{t("No comment yet: start the discussion!")}</p>}
      {comments && comments.length > 0 && <ul className="fr-thread root">{renderThread(null, 0)}</ul>}
    </div>
  );
}

function CommentView({ c, canDelete, onReply, onDelete }: { c: Comment; canDelete: boolean; onReply: () => void; onDelete: () => void }) {
  const t = useT();
  const date = useDate();
  return (
    <div className="fr-comment-body">
      <small className="fr-comment-head">
        {c.deleted ? <span className="note">{t("[deleted]")}</span> : <b>{c.author ? `@${c.author}` : t("deleted account")}</b>}
        {c.team && <span className="fr-team">{t("team")}</span>}
        {c.mine && <span className="fr-mine">{t("you")}</span>}
        <span className="note">· {date(c.createdAt)}</span>
      </small>
      {!c.deleted && <p className="fb-msg">{c.body}</p>}
      {!c.deleted && (
        <div className="fr-comment-actions">
          <button type="button" className="auth-link" onClick={onReply}>{t("Reply")}</button>
          {canDelete && <button type="button" className="auth-link danger" onClick={onDelete}>{t("Delete")}</button>}
        </div>
      )}
    </div>
  );
}

function CommentForm({ onSend, onCancel, toast, label, placeholder, autoFocus = false }: {
  onSend: (body: string) => Promise<void>; onCancel?: () => void; toast: (m: string) => void; label: string; placeholder?: string; autoFocus?: boolean;
}) {
  const t = useT();
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try { await onSend(body); setBody(""); } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <form className="fr-comment-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <textarea rows={3} maxLength={MAX_COMMENT} value={body} autoFocus={autoFocus} onChange={(e) => setBody(e.target.value)} aria-label={label} placeholder={placeholder ?? t("Your reply")} />
      <div className="actions">
        {body.length > MAX_COMMENT * 0.8 && <small className="note">{body.length}/{MAX_COMMENT}</small>}
        {onCancel && <button className="btn btn-sm" type="button" onClick={onCancel}>{t("Cancel")}</button>}
        <button className="btn btn-primary btn-sm" type="submit" disabled={busy || !body.trim()}>{busy ? t("Sending…") : label}</button>
      </div>
    </form>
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
