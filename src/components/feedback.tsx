"use client";

import { useState } from "react";
import { useT } from "@/i18n/provider";
import { api } from "./types";

type Kind = "BUG" | "IDEA" | "OTHER";
const KINDS: [Kind, string][] = [["BUG", "🐞 A problem"], ["IDEA", "💡 An idea"], ["OTHER", "💬 Something else"]];
const MAX = 2000;

/** Beta feedback: the member describes a problem or an idea; where they were in the app is sent along. */
export function FeedbackDialog({ page, onClose, toast }: { page: string; onClose: () => void; toast: (m: string) => void }) {
  const t = useT();
  return (
    <div className="modal-back" role="dialog" aria-modal="true" aria-labelledby="fb-title" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal feedback">
        <h3 id="fb-title">{t("Beta feedback")}</h3>
        <p className="note">{t("Something broken, confusing or missing? Tell us: every message is read.")}</p>
        <FeedbackForm page={page} toast={toast} onSent={onClose} onCancel={onClose} autoFocus />
      </div>
    </div>
  );
}

/** The feedback fields, shared by the dialog and the beta page. */
export function FeedbackForm({ page, toast, onSent, onCancel, autoFocus = false }: {
  page: string; toast: (m: string) => void; onSent: () => void; onCancel?: () => void; autoFocus?: boolean;
}) {
  const t = useT();
  const [kind, setKind] = useState<Kind>("BUG");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  async function send() {
    setBusy(true);
    try {
      await api("/api/feedback", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind, message, page }) });
      toast(t("Thank you! Your feedback was sent."));
      setMessage("");
      onSent();
    } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  }
  return (
    <>
      <div className="filters" role="radiogroup" aria-label={t("Type")}>
        {KINDS.map(([k, label]) => (
          <button key={k} type="button" role="radio" aria-checked={kind === k} className={`fchip${kind === k ? " on" : ""}`} onClick={() => setKind(k)}>{t(label)}</button>
        ))}
      </div>
      <textarea rows={6} maxLength={MAX} value={message} autoFocus={autoFocus} onChange={(e) => setMessage(e.target.value)} aria-label={t("Your message")}
        placeholder={kind === "BUG" ? t("What did you do, what happened, what did you expect?") : t("Your message")} />
      <small className="note">{message.length}/{MAX}</small>
      <div className="actions">
        {onCancel && <button className="btn" type="button" onClick={onCancel}>{t("Cancel")}</button>}
        <button className="btn btn-primary" type="button" disabled={busy || !message.trim()} onClick={send}>{t("Send")}</button>
      </div>
    </>
  );
}
