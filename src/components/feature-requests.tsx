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
};
type Filter = "all" | "pending" | "active" | "SHIPPED" | "REJECTED" | "mine";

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
export function FeatureBoard({ toast, admin }: { toast: (m: string) => void; admin: boolean }) {
  const t = useT();
  const [rows, setRows] = useState<FeatureRequest[] | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [composing, setComposing] = useState(false);
  const load = useCallback(() => {
    api<{ requests: FeatureRequest[] }>("/api/feature-requests").then((r) => setRows(r.requests)).catch((e) => { setRows([]); toast((e as Error).message); });
  }, [toast]);
  useEffect(() => { queueMicrotask(load); }, [load]);

  const count = (f: Filter) => (rows ?? []).filter((r) => matches(r, f)).length;
  const filters: [Filter, string][] = [
    ["all", t("All")], ["pending", t("Waiting for review")], ["active", t("In progress")], ["SHIPPED", t("Shipped")], ["REJECTED", t("Rejected")], ["mine", t("Mine")],
  ];
  const shown = (rows ?? []).filter((r) => matches(r, filter));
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
        {!rows && <p className="note">{t("Loading…")}</p>}
        {rows && shown.length === 0 && <p className="note">{filter === "all" ? t("No request yet: be the first to suggest a feature!") : t("Nothing here.")}</p>}
        {shown.length > 0 && (
          <div className="fr-table" role="list">
            <div className="fr-row fr-th" aria-hidden="true"><span>{t("Feature")}</span><span>{t("Progress")}</span><span>{t("Status")}</span></div>
            {shown.map((r) => <RequestRow key={r.id} r={r} admin={admin} toast={toast} onChanged={load} />)}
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

function RequestRow({ r, admin, toast, onChanged }: { r: FeatureRequest; admin: boolean; toast: (m: string) => void; onChanged: () => void }) {
  const t = useT();
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const date = (iso: string) => new Intl.DateTimeFormat(LOCALE_FORMAT_TAGS[locale], { day: "numeric", month: "short", year: "numeric" }).format(new Date(iso));
  const images = r.attachments.filter((a) => a.image && a.url);
  const files = r.attachments.filter((a) => !a.image);
  return (
    <div className={`fr-row${open ? " open" : ""}${r.mine ? " mine" : ""}`} role="listitem">
      <button type="button" className="fr-summary" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span className="fr-title">
          <b>{r.title}</b>
          <small>
            {r.author ? `@${r.author}` : t("deleted account")} · {date(r.createdAt)}
            {r.attachments.length > 0 && ` · 📎 ${r.attachments.length}`}
            {r.mine && <> · <span className="fr-mine">{t("you")}</span></>}
          </small>
        </span>
        <Stepper status={r.status} />
        <span><span className={`status ${STATUS_CLASS[r.status]}`}>{t(STATUS_LABEL[r.status])}</span></span>
      </button>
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
        </div>
      )}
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
