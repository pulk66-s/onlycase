"use client";

import { useCallback, useEffect, useState } from "react";
import { LOCALE_FORMAT_TAGS } from "@/i18n/config";
import { useLocale, useT } from "@/i18n/provider";
import { api } from "./types";

type Status = "SENT" | "FAILED";
type EmailRow = { id: string; to: string; username: string | null; kind: string; subject: string; status: Status; error: string | null; createdAt: string };
type Page = { emails: EmailRow[]; more: boolean; last7Days: { sent: number; failed: number } };
const KIND_LABEL: Record<string, string> = {
  VERIFY: "Address confirmation", RESET: "Password reset", BROADCAST: "Email to members", BROADCAST_TEST: "Test email",
  ACCESS_GRANTED: "Beta access granted", ACCESS_APPROVED: "Beta access granted", ACCESS_REJECTED: "Beta access turned down",
  ACCESS_REQUESTED: "New access request", FEATURE_REQUESTED: "New feature request",
  FEATURE_COMMENTED: "Comment on a followed request", FEATURE_STATUS_CHANGED: "Followed request updated", BETA_WELCOME: "Beta welcome",
  FEEDBACK_RECEIVED: "New beta feedback", PHOTO_REPORTED: "Photo reported", SERIES_REPORTED: "Collection reported", MESSAGE_REPORTED: "Message reported",
  SERIES_SUBMITTED: "Collection to review", PHOTOS_SUBMITTED: "Photos to review", BUDGET_REQUESTED: "Test budget request",
  STORAGE_QUOTA_NEAR: "Storage nearly full", STORAGE_QUOTA_REACHED: "Storage limit reached",
  SELF_EXCLUSION: "Self-exclusion", RECEIPT: "Invoice", SPEND_ALERT: "Spending alert", SUBSCRIPTION_ENDED: "Subscription ended", SUBSCRIPTION_CANCELLED: "Subscription cancelled",
};

/** Super admin only: every email sent by the app (who, which one, when, and whether it left). */
export function EmailLog({ toast }: { toast: (m: string) => void }) {
  const t = useT();
  const locale = useLocale();
  const [q, setQ] = useState("");
  const [failedOnly, setFailedOnly] = useState(false);
  const [page, setPage] = useState<Page | null>(null);
  const fmt = new Intl.DateTimeFormat(LOCALE_FORMAT_TAGS[locale], { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

  const load = useCallback(async (query: string, failed: boolean, before?: string) => {
    const p = new URLSearchParams();
    if (query.trim()) p.set("q", query.trim());
    if (failed) p.set("status", "FAILED");
    if (before) p.set("before", before);
    try {
      const r = await api<Page>(`/api/admin/emails?${p}`);
      setPage((prev) => (before && prev ? { ...r, emails: [...prev.emails, ...r.emails] } : r));
    } catch (e) { toast((e as Error).message); }
  }, [toast]);
  useEffect(() => { queueMicrotask(() => load("", false)); }, [load]);

  return (
    <section className="section">
      <h2>{t("Email log")}</h2>
      {page && <p className="note">{t("Last 7 days: {sent} sent, {failed} failed. Emails are kept 180 days.", page.last7Days)}</p>}
      <form className="row" onSubmit={(e) => { e.preventDefault(); void load(q, failedOnly); }}>
        <input type="text" value={q} placeholder={t("Username or email")} aria-label={t("Search a recipient")} onChange={(e) => setQ(e.target.value)} />
        <button className="btn btn-primary btn-sm">{t("Search")}</button>
      </form>
      <div className="filters">
        <button className={`fchip${!failedOnly ? " on" : ""}`} onClick={() => { setFailedOnly(false); void load(q, false); }}>{t("All")}</button>
        <button className={`fchip${failedOnly ? " on" : ""}`} onClick={() => { setFailedOnly(true); void load(q, true); }}>{t("Failed")}</button>
      </div>
      {!page && <p className="note">{t("Loading…")}</p>}
      {page?.emails.length === 0 && <p className="note">{t("No email found.")}</p>}
      {page?.emails.map((m) => (
        <div key={m.id} className="admin-row">
          <div>
            <b>{m.username ? `@${m.username}` : m.to}</b> {m.status === "FAILED" && <span className="status ko">{t("Failed")}</span>}
            <small>{t(KIND_LABEL[m.kind] ?? m.kind)} · {m.subject}</small>
            <small>{m.username ? `${m.to} · ` : ""}{fmt.format(new Date(m.createdAt))}{m.error ? ` · ${m.error}` : ""}</small>
          </div>
        </div>
      ))}
      {page?.more && (
        <button className="btn btn-outline btn-sm" onClick={() => void load(q, failedOnly, page.emails.at(-1)?.createdAt)}>{t("Show more")}</button>
      )}
    </section>
  );
}
