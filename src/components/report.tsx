"use client";

import { useState } from "react";
import { api } from "./types";

export const REPORT_REASONS = [
  { key: "MINOR", label: "A person who looks under 18" },
  { key: "NON_CONSENSUAL", label: "Shared without the person's consent" },
  { key: "ILLEGAL", label: "Illegal content" },
  { key: "COPYRIGHT", label: "Stolen or copyrighted image" },
  { key: "OTHER", label: "Something else" },
] as const;
export const reasonLabel = (key: string) => REPORT_REASONS.find((r) => r.key === key)?.label ?? key;

/** Report dialog for a photo the member owns. Serious reasons hide the photo for everyone straight away, pending review. */
export function ReportDialog({ photoId, onClose }: { photoId: string; onClose: () => void }) {
  const [reason, setReason] = useState<string>("COPYRIGHT");
  const [details, setDetails] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  async function send() {
    setBusy(true);
    try {
      await api(`/api/photos/${photoId}/report`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason, details: details.trim() || null }),
      });
      setMsg({ kind: "ok", text: "Thank you. Our moderators will review this photo." });
    } catch (e) { setMsg({ kind: "error", text: (e as Error).message }); }
    setBusy(false);
  }

  return (
    <div className="modal-back" role="dialog" aria-modal="true" aria-label="Report this photo" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2>Report this photo</h2>
        {msg?.kind === "ok" ? (
          <>
            <p className="auth-msg ok" role="status">{msg.text}</p>
            <button className="btn btn-primary" onClick={onClose}>Close</button>
          </>
        ) : (
          <>
            <p className="note">What is wrong with it? Reports are confidential: the creator never sees who sent them.</p>
            <div className="reasons">
              {REPORT_REASONS.map((r) => (
                <label key={r.key} className="check"><input type="radio" name="reason" checked={reason === r.key} onChange={() => setReason(r.key)} />{r.label}</label>
              ))}
            </div>
            <label className="inline-label">Details{reason === "OTHER" ? "" : " (optional)"}
              <textarea rows={3} maxLength={500} value={details} onChange={(e) => setDetails(e.target.value)} />
            </label>
            {msg && <p className="auth-msg error" role="alert">{msg.text}</p>}
            <div className="actions">
              <button className="btn btn-outline" onClick={onClose}>Cancel</button>
              <button className="btn btn-primary" disabled={busy || (reason === "OTHER" && !details.trim())} onClick={send}>Send report</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
