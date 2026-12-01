"use client";

import { useCallback, useEffect, useState } from "react";
import { LOCALE_FORMAT_TAGS } from "@/i18n/config";
import { useLocale, useT } from "@/i18n/provider";
import { api } from "./types";

type Audience = "ALL" | "CREATORS" | "SELECTED";
type Member = { id: string; username: string; email: string; role: string };
type BroadcastRow = {
  id: string; subject: string; body: string; html: boolean; audience: Audience; status: "SENDING" | "SENT"; recipientCount: number;
  sentCount: number; failedCount: number; createdAt: string; finishedAt: string | null; by: string | null;
};
const MAX_SUBJECT = 200;
const MAX_BODY = 20_000;
const AUDIENCE_LABEL: Record<Audience, string> = { ALL: "Everyone", CREATORS: "Creators", SELECTED: "Selected members" };
const post = (url: string, body: unknown) => api<{ id?: string; recipients?: number; to?: string }>(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** Super admin only: write an email and send it to every member, the creators, or the members picked by hand. */
export function Broadcasts({ toast }: { toast: (m: string) => void }) {
  const t = useT();
  const locale = useLocale();
  const [audience, setAudience] = useState<Audience>("ALL");
  const [selected, setSelected] = useState<Member[]>([]);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [html, setHtml] = useState(false);
  const [busy, setBusy] = useState(false);
  const [data, setData] = useState<{ broadcasts: BroadcastRow[]; counts: { all: number; creators: number } } | null>(null);

  const load = useCallback(() => {
    api<{ broadcasts: BroadcastRow[]; counts: { all: number; creators: number } }>("/api/admin/broadcasts").then(setData).catch((e) => toast((e as Error).message));
  }, [toast]);
  useEffect(() => { queueMicrotask(load); }, [load]);
  // While a broadcast is leaving, refresh its counters.
  const sending = data?.broadcasts.some((b) => b.status === "SENDING") ?? false;
  useEffect(() => {
    if (!sending) return;
    const id = setInterval(load, 3000);
    return () => clearInterval(id);
  }, [sending, load]);

  const count = audience === "ALL" ? data?.counts.all : audience === "CREATORS" ? data?.counts.creators : selected.length;
  const ready = subject.trim() !== "" && body.trim() !== "" && (count ?? 0) > 0 && !busy;
  const payload = () => ({ subject, body, html, audience, userIds: audience === "SELECTED" ? selected.map((m) => m.id) : undefined });

  const test = async () => {
    setBusy(true);
    try { const r = await post("/api/admin/broadcasts/test", payload()); toast(t("Test sent to {email}", { email: r.to ?? "" })); }
    catch (e) { toast((e as Error).message); }
    finally { setBusy(false); }
  };
  const send = async () => {
    if (!window.confirm(t("Send “{subject}” to {n} members? This can't be undone.", { subject: subject.trim(), n: count ?? 0 }))) return;
    setBusy(true);
    try {
      const r = await post("/api/admin/broadcasts", payload());
      toast(t("Sending to {n} members…", { n: r.recipients ?? 0 }));
      setSubject(""); setBody(""); setHtml(false); setSelected([]);
      load();
    } catch (e) { toast((e as Error).message); }
    finally { setBusy(false); }
  };

  const fmt = (iso: string) => new Intl.DateTimeFormat(LOCALE_FORMAT_TAGS[locale], { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
  const audiences: [Audience, string][] = [
    ["ALL", `${t("Everyone")}${data ? ` · ${data.counts.all}` : ""}`],
    ["CREATORS", `${t("Creators")}${data ? ` · ${data.counts.creators}` : ""}`],
    ["SELECTED", `${t("Pick members")}${selected.length ? ` · ${selected.length}` : ""}`],
  ];
  return (
    <>
      <section className="section">
        <h2>{t("Email the members")}</h2>
        <p className="sub">{t("Only verified, active accounts receive it (never banned or demo accounts). Write {username} to greet each member by name.")}</p>
        <div className="filters">
          {audiences.map(([k, label]) => <button key={k} className={`fchip${audience === k ? " on" : ""}`} onClick={() => setAudience(k)}>{label}</button>)}
        </div>
        {audience === "SELECTED" && <MemberPicker selected={selected} setSelected={setSelected} />}
        <label className="inline-label bc-field">{t("Subject")}
          <input type="text" value={subject} maxLength={MAX_SUBJECT} onChange={(e) => setSubject(e.target.value)} placeholder={t("News from OnlyCase")} />
        </label>
        <div className="filters" role="radiogroup" aria-label={t("Format")}>
          {([[false, t("Text")], [true, "HTML"]] as const).map(([k, label]) => (
            <button key={label} type="button" role="radio" aria-checked={html === k} className={`fchip${html === k ? " on" : ""}`} onClick={() => setHtml(k)}>{label}</button>
          ))}
        </div>
        {html && <p className="note">{t("Paste a complete HTML email: it is sent as written, with its own design and footer. The plain-text version is made from it.")}</p>}
        <label className="inline-label bc-field">{t("Message")}
          <textarea rows={html ? 16 : 10} className={html ? "bc-code" : undefined} spellCheck={!html} value={body} maxLength={MAX_BODY} onChange={(e) => setBody(e.target.value)}
            placeholder={html ? "<!doctype html>…" : t("Hello {username},\n\n…")} />
        </label>
        {html && body.trim() && (
          <div className="bc-preview">
            <small>{t("Preview")}</small>
            <iframe title={t("Preview")} sandbox="" srcDoc={body} />
          </div>
        )}
        <div className="row">
          <button className="btn btn-outline btn-sm" disabled={!subject.trim() || !body.trim() || busy} onClick={() => void test()}>{t("Send me a test")}</button>
          <button className="btn btn-primary btn-sm" disabled={!ready || sending} onClick={() => void send()}>
            {t.plural(count ?? 0, { one: "Send to {n} member", other: "Send to {n} members" })}
          </button>
        </div>
        {sending && <p className="note">{t("An email is being sent: wait until it's done before sending another one.")}</p>}
      </section>
      <section className="section">
        <h2>{t("Sent emails")}</h2>
        {!data && <p className="note">{t("Loading…")}</p>}
        {data?.broadcasts.length === 0 && <p className="note">{t("No email sent yet.")}</p>}
        {data?.broadcasts.map((b) => (
          <div key={b.id} className="admin-row">
            <div>
              <b>{b.subject}</b>{" "}
              {b.status === "SENDING" ? <span className="status draft">{t("Sending {sent}/{total}", { sent: b.sentCount + b.failedCount, total: b.recipientCount })}</span>
                : <span className={`status ${b.failedCount ? "ko" : "ok"}`}>{b.failedCount ? t("{sent} sent · {failed} failed", { sent: b.sentCount, failed: b.failedCount }) : t("{n} sent", { n: b.sentCount })}</span>}
              <small>{t(AUDIENCE_LABEL[b.audience])} · {fmt(b.createdAt)}{b.by ? ` · ${b.by}` : ""}</small>
              <details>
                <summary><small>{t("Message")}{b.html ? " · HTML" : ""}</small></summary>
                {b.html ? <div className="bc-preview"><iframe title={b.subject} sandbox="" srcDoc={b.body} /></div> : <p className="fb-msg">{b.body}</p>}
              </details>
              <Recipients id={b.id} total={b.recipientCount} refresh={b.sentCount + b.failedCount} />
            </div>
          </div>
        ))}
      </section>
    </>
  );
}

type RecipientRow = { id: string; to: string; username: string | null; status: "SENT" | "FAILED"; error: string | null; createdAt: string };

/** Who one broadcast went to (from the email log), loaded the first time it is opened and again as it progresses. */
function Recipients({ id, total, refresh }: { id: string; total: number; refresh: number }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<RecipientRow[] | null>(null);
  useEffect(() => {
    if (!open) return;
    api<{ recipients: RecipientRow[] }>(`/api/admin/broadcasts/${id}/recipients`).then((r) => setRows(r.recipients)).catch(() => setRows([]));
  }, [open, id, refresh]);
  return (
    <details onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary><small>{t("Recipients · {n}", { n: total })}</small></summary>
      {!rows && <p className="note">{t("Loading…")}</p>}
      {rows?.length === 0 && <p className="note">{t("No trace of this email in the log (it keeps 180 days).")}</p>}
      {rows && rows.length > 0 && (
        <div className="bc-results">
          {rows.map((r) => (
            <div key={r.id} className="admin-row">
              <div>
                <b>{r.username ? `@${r.username}` : r.to}</b> {r.status === "FAILED" && <span className="status ko">{t("Failed")}</span>}
                <small>{r.to}{r.error ? ` · ${r.error}` : ""}</small>
              </div>
            </div>
          ))}
        </div>
      )}
    </details>
  );
}

function MemberPicker({ selected, setSelected }: { selected: Member[]; setSelected: (fn: (s: Member[]) => Member[]) => void }) {
  const t = useT();
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Member[] | null>(null);
  const search = useCallback((term: string) => {
    api<{ users: Member[] }>(`/api/admin/broadcasts/recipients?q=${encodeURIComponent(term)}`).then((r) => setResults(r.users)).catch(() => setResults([]));
  }, []);
  useEffect(() => { queueMicrotask(() => search("")); }, [search]);
  const picked = new Set(selected.map((m) => m.id));
  const toggle = (m: Member) => setSelected((s) => (s.some((x) => x.id === m.id) ? s.filter((x) => x.id !== m.id) : [...s, m]));
  return (
    <div className="bc-picker">
      {selected.length > 0 && (
        <div className="bc-selected">
          {selected.map((m) => <button key={m.id} className="fchip on" onClick={() => toggle(m)} aria-label={t("Remove @{username}", { username: m.username })}>@{m.username} ✕</button>)}
        </div>
      )}
      <form className="row" onSubmit={(e) => { e.preventDefault(); search(q); }}>
        <input type="text" value={q} placeholder={t("Username or email")} aria-label={t("Search members")} onChange={(e) => setQ(e.target.value)} />
        <button className="btn btn-primary btn-sm">{t("Search")}</button>
        {results && results.length > 0 && (
          <button type="button" className="btn btn-outline btn-sm" onClick={() => setSelected((s) => [...s, ...results.filter((m) => !s.some((x) => x.id === m.id))])}>{t("Add all {n}", { n: results.length })}</button>
        )}
      </form>
      {results?.length === 0 && <p className="note">{t("No account found.")}</p>}
      <div className="bc-results">
        {results?.map((m) => (
          <label key={m.id} className="admin-row bc-member">
            <div><b>@{m.username}</b> {m.role !== "USER" && <span className="status draft">{t(m.role.toLowerCase())}</span>}<small>{m.email}</small></div>
            <input type="checkbox" checked={picked.has(m.id)} onChange={() => toggle(m)} />
          </label>
        ))}
      </div>
    </div>
  );
}
