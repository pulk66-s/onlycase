"use client";

import { useState } from "react";
import { useT } from "@/i18n/provider";
import type { TFunction } from "@/i18n/translate";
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
          </>
        )}
      </div>
    </div>
  );
}
