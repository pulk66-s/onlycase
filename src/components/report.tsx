"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useLocale, useT } from "@/i18n/provider";
import type { TFunction } from "@/i18n/translate";
import { useFlags } from "./flags";
import { api } from "./types";

export const REPORT_REASONS = [
  { key: "MINOR", label: "A person who looks under 18" },
  { key: "NON_CONSENSUAL", label: "Shared without the person's consent" },
  { key: "ILLEGAL", label: "Illegal content" },
  { key: "COPYRIGHT", label: "Stolen or copyrighted image" },
  { key: "OTHER", label: "Something else" },
] as const;
export const reasonLabel = (key: string, t?: TFunction) => {
  const label = REPORT_REASONS.find((r) => r.key === key)?.label ?? key;
  return t ? t(label) : label;
};

/**
 * Report dialog for a photo the member owns, or for a whole collection (owned or not).
 * For a photo, serious reasons hide it for everyone straight away, pending review; a collection stays up until a moderator decides.
 */
export function ReportDialog({ target, onClose }: { target: { photoId: string } | { seriesSlug: string }; onClose: () => void }) {
  const t = useT();
  const series = "seriesSlug" in target;
  const [reason, setReason] = useState<string>("COPYRIGHT");
  const [details, setDetails] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  async function send() {
    setBusy(true);
    try {
      await api(series ? `/api/series/${target.seriesSlug}/report` : `/api/photos/${target.photoId}/report`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason, details: details.trim() || null }),
      });
      setMsg({ kind: "ok", text: series ? t("Thank you. Our moderators will review this collection.") : t("Thank you. Our moderators will review this photo.") });
    } catch (e) { setMsg({ kind: "error", text: (e as Error).message }); }
    setBusy(false);
  }

  const title = series ? t("Report this collection") : t("Report this photo");
  return (
    <div className="modal-back" role="dialog" aria-modal="true" aria-label={title} onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2>{title}</h2>
        {msg?.kind === "ok" ? (
          <>
            <p className="auth-msg ok" role="status">{msg.text}</p>
            <button className="btn btn-primary" onClick={onClose}>{t("Close")}</button>
          </>
        ) : (
          <>
            <p className="note">{t("What is wrong with it? Reports are confidential: the creator never sees who sent them.")}</p>
            <div className="reasons">
              {REPORT_REASONS.map((r) => (
                <label key={r.key} className="check"><input type="radio" name="reason" checked={reason === r.key} onChange={() => setReason(r.key)} />{t(r.label)}</label>
              ))}
            </div>
            <label className="inline-label">{reason === "OTHER" ? t("Details") : t("Details (optional)")}
              <textarea rows={3} maxLength={500} value={details} onChange={(e) => setDetails(e.target.value)} />
            </label>
            {msg && <p className="auth-msg error" role="alert">{msg.text}</p>}
            <div className="actions">
              <button className="btn btn-outline" onClick={onClose}>{t("Cancel")}</button>
              <button className="btn btn-primary" disabled={busy || (reason === "OTHER" && !details.trim())} onClick={send}>{t("Send report")}</button>
            </div>
            <NoticeLink type={series ? "series" : "photo"} id={series ? target.seriesSlug : target.photoId} />
          </>
        )}
      </div>
    </div>
  );
}

/* ---------- DSA notices (art. 16): anyone, with or without an account ---------- */

export type NoticeTargetKind = "photo" | "series" | "creator" | "message";

export const NOTICE_REASONS = [
  { key: "CHILD_SEXUAL_ABUSE", label: "Child sexual abuse material" },
  { key: "NON_CONSENSUAL_INTIMATE", label: "Intimate images shared without consent" },
  { key: "HATE_OR_VIOLENCE", label: "Hate speech, threats or incitement to violence" },
  { key: "TERRORISM", label: "Terrorist content" },
  { key: "INTELLECTUAL_PROPERTY", label: "Copyright or trademark infringement" },
  { key: "PRIVACY", label: "Privacy or image rights violation" },
  { key: "SCAM_OR_FRAUD", label: "Scam, fraud or illegal sale" },
  { key: "OTHER_ILLEGAL", label: "Other illegal content" },
] as const;
export const noticeReasonLabel = (key: string, t: TFunction) => t(NOTICE_REASONS.find((r) => r.key === key)?.label ?? key);

const NOTICE_TARGETS: { key: NoticeTargetKind; label: string }[] = [
  { key: "photo", label: "A photo" }, { key: "series", label: "A collection" }, { key: "creator", label: "A creator page" }, { key: "message", label: "A private message" },
];

/** Address of the public notice form, prefilled for this content. */
export const noticeHref = (type: NoticeTargetKind, id: string) => `/dsa?type=${type}&id=${encodeURIComponent(id)}#notice`;

/** "Illegal content? Notify us" link to the public notice form (opens in a new tab, the app keeps its state). Only with the dsa flag on. */
export function NoticeLink({ type, id, className = "auth-link report-link" }: { type: NoticeTargetKind; id: string; className?: string }) {
  const t = useT();
  if (!useFlags().dsa) return null;
  return <a className={className} href={noticeHref(type, id)} target="_blank" rel="noopener">{t("⚖ Report illegal content (DSA)")}</a>;
}

/** The same link as a note paragraph of the public pages (creator page, its collections), same tab. Only with the dsa flag on. */
export function NoticeNote({ type, id, className = "note" }: { type: NoticeTargetKind; id: string; className?: string }) {
  const t = useT();
  if (!useFlags().dsa) return null;
  return <p className={className}><a href={noticeHref(type, id)}>{t("⚖ Report illegal content (DSA)")}</a></p>;
}

/**
 * Notice of illegal content (DSA art. 16), usable without an account. Name and e-mail are optional only for child sexual
 * abuse material. The server answers with a reference and the time of receipt; an acknowledgement is e-mailed.
 */
export function NoticeForm({ initial }: { initial: { type: NoticeTargetKind | null; id: string; location: string } }) {
  const t = useT();
  const locale = useLocale();
  const [type, setType] = useState<NoticeTargetKind>(initial.type ?? "photo");
  const [targetId, setTargetId] = useState(initial.id);
  const [location, setLocation] = useState(initial.location);
  const [reason, setReason] = useState<string>("");
  const [explanation, setExplanation] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [goodFaith, setGoodFaith] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ id: string; receivedAt: string } | null>(null);
  const anonymous = reason === "CHILD_SEXUAL_ABUSE";
  const ready = !!reason && !!targetId.trim() && !!explanation.trim() && goodFaith && (anonymous || (!!name.trim() && !!email.trim()));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setDone(await api<{ id: string; receivedAt: string }>("/api/dsa/notices", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetType: type, targetId: targetId.trim(), location: location.trim() || null, reason, explanation, name: name.trim() || null, email: email.trim() || null, goodFaith }),
      }));
    } catch (err) { setError((err as Error).message); }
    setBusy(false);
  }

  if (done) {
    return (
      <div className="notice-form" role="status">
        <p className="auth-msg ok">{t("Thank you. Your report was received on {date}.", { date: new Date(done.receivedAt).toLocaleString(locale) })}</p>
        <p>{t("Reference: {ref}", { ref: done.id })}</p>
        <p className="note">{email.trim() ? t("We sent an acknowledgement to {email} and will e-mail you the decision.", { email: email.trim() }) : t("You stayed anonymous: we cannot tell you the decision.")}</p>
      </div>
    );
  }
  return (
    <form className="notice-form" onSubmit={submit}>
      <fieldset className="reasons">
        <legend>{t("What are you reporting?")}</legend>
        {NOTICE_TARGETS.map((x) => <label key={x.key} className="check"><input type="radio" name="notice-type" checked={type === x.key} onChange={() => setType(x.key)} />{t(x.label)}</label>)}
      </fieldset>
      <label className="inline-label">{t("Identifier or exact address of the content")}
        <input value={targetId} maxLength={200} required onChange={(e) => setTargetId(e.target.value)} />
      </label>
      <label className="inline-label">{t("Page address (optional)")}
        <input value={location} maxLength={500} placeholder="https://" onChange={(e) => setLocation(e.target.value)} />
      </label>
      <fieldset className="reasons">
        <legend>{t("Why is it illegal?")}</legend>
        {NOTICE_REASONS.map((r) => <label key={r.key} className="check"><input type="radio" name="notice-reason" checked={reason === r.key} onChange={() => setReason(r.key)} />{t(r.label)}</label>)}
      </fieldset>
      <label className="inline-label">{t("Explanation: why you believe this content is illegal")}
        <textarea rows={4} maxLength={2000} required value={explanation} onChange={(e) => setExplanation(e.target.value)} />
      </label>
      <label className="inline-label">{anonymous ? t("Your name (optional)") : t("Your name")}
        <input value={name} maxLength={120} autoComplete="name" required={!anonymous} onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="inline-label">{anonymous ? t("Your e-mail address (optional)") : t("Your e-mail address")}
        <input type="email" value={email} maxLength={254} autoComplete="email" required={!anonymous} onChange={(e) => setEmail(e.target.value)} />
      </label>
      {anonymous && <p className="note">{t("For child sexual abuse material you may stay anonymous. Without an e-mail address we cannot tell you the decision.")}</p>}
      <label className="check"><input type="checkbox" checked={goodFaith} onChange={(e) => setGoodFaith(e.target.checked)} />{t("I declare in good faith that the information and allegations in this report are accurate and complete.")}</label>
      {error && <p className="auth-msg error" role="alert">{error}</p>}
      <button className="btn btn-primary" disabled={!ready || busy}>{busy ? t("Sending…") : t("Send the report")}</button>
    </form>
  );
}

/** Internal complaint (DSA art. 20) against a decision, from the link of the decision e-mail (no account needed). */
export function ComplaintForm({ kind, id, token }: { kind: "s" | "n"; id: string; token: string }) {
  const t = useT();
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  // The token is a credential: once the page has it, it leaves the address bar (history, screenshots, shared links).
  useEffect(() => {
    try { window.history.replaceState(null, "", window.location.pathname); } catch { /* not critical */ }
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("/api/dsa/complaints", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind, id, token, body }) });
      setSent(true);
    } catch (err) { setError((err as Error).message); }
    setBusy(false);
  }

  if (sent) return <p className="auth-msg ok" role="status">{t("Your complaint was received. A moderator will review it and e-mail you the outcome.")}</p>;
  return (
    <form className="notice-form" onSubmit={submit}>
      <p>{t("Decision reference: {ref}", { ref: id })}</p>
      <label className="inline-label">{t("Why do you contest this decision?")}
        <textarea rows={6} maxLength={2000} required value={body} onChange={(e) => setBody(e.target.value)} />
      </label>
      {error && <p className="auth-msg error" role="alert">{error}</p>}
      <button className="btn btn-primary" disabled={!body.trim() || busy}>{busy ? t("Sending…") : t("Send my complaint")}</button>
    </form>
  );
}
