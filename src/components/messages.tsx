"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useLocale, useT } from "@/i18n/provider";
import { NoticeLink } from "./report";
import { api, type ConversationSummary, type ConversationView, type ReportReason } from "./types";

const REASONS: { key: ReportReason; label: string }[] = [
  { key: "HARASSMENT", label: "Harassment or insults" },
  { key: "SEXUAL_SOLICITATION", label: "Unwanted sexual content or requests" },
  { key: "THREAT", label: "Threats" },
  { key: "SPAM", label: "Spam or scam" },
  { key: "MINOR", label: "Involves a minor" },
  { key: "OTHER", label: "Something else" },
];
const json = (method: string, body?: unknown): RequestInit => ({ method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

/** Report form for one message, or for the whole conversation when `messageId` is null. Offers to block afterwards. */
function ReportPanel({ convId, messageId, name, canBlock, onClose, onBlocked, toast }: {
  convId: string; messageId: string | null; name: string; canBlock: boolean; onClose: (reported: boolean) => void; onBlocked: () => void; toast: (m: string) => void;
}) {
  const t = useT();
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [details, setDetails] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const needsDetails = reason === "OTHER" && !details.trim();

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!reason || needsDetails || busy) return;
    setBusy(true);
    try { await api(`/api/messages/${convId}/report`, json("POST", { reason, messageId, details: details.trim() || null })); setSent(true); }
    catch (err) { toast((err as Error).message); }
    setBusy(false);
  }
  async function block() {
    try { await api(`/api/messages/${convId}/block`, json("PUT")); toast(t("{name} blocked", { name })); onBlocked(); onClose(true); }
    catch (err) { toast((err as Error).message); }
  }

  if (sent) {
    return (
      <div className="report-panel" role="status">
        <b>{t("Thank you, your report was sent.")}</b>
        <p className="note">{t("Our team will review it.")} {canBlock ? t("You can also stop {name} from contacting you.", { name }) : ""}</p>
        <div className="row">
          {canBlock && <button className="btn btn-outline btn-sm danger" onClick={block}>{t("Block {name}", { name })}</button>}
          <button className="btn btn-primary btn-sm" onClick={() => onClose(true)}>{t("Done")}</button>
        </div>
      </div>
    );
  }
  return (
    <form className="report-panel" onSubmit={submit}>
      <b>{messageId ? t("Report this message") : t("Report {name}", { name })}</b>
      <fieldset className="report-reasons">
        <legend className="note">{t("What is wrong?")}</legend>
        {REASONS.map((r) => (
          <label key={r.key} className="check small"><input type="radio" name="report-reason" checked={reason === r.key} onChange={() => setReason(r.key)} /><span>{t(r.label)}</span></label>
        ))}
      </fieldset>
      <textarea rows={2} maxLength={500} value={details} placeholder={reason === "OTHER" ? t("Tell us what happened (required)") : t("More details (optional)")} aria-label={t("Details")} onChange={(e) => setDetails(e.target.value)} />
      <p className="note">{t("If someone is in immediate danger, contact the emergency services.")}</p>
      <div className="row">
        <button className="btn btn-primary btn-sm" disabled={!reason || needsDetails || busy}>{busy ? t("Sending…") : t("Send report")}</button>
        <button type="button" className="auth-link" onClick={() => onClose(false)}>{t("Cancel")}</button>
      </div>
      {messageId && <NoticeLink type="message" id={messageId} className="auth-link" />}
    </form>
  );
}

const POLL_MS = 5000;
const time = (iso: string, locale: string) => new Date(iso).toLocaleString(locale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const initials = (name: string) => name.slice(0, 2).toUpperCase();

/** Floating bubble (bottom right, on every page) shown while there are unread messages. */
export function MessageBubble({ count, lifted, onOpen }: { count: number; lifted: boolean; onOpen: () => void }) {
  const t = useT();
  return (
    <button key={count} className={`msg-bubble${lifted ? " lifted" : ""}`} onClick={onOpen} aria-label={count === 1 ? t("{n} unread message. Open messages", { n: count }) : t("{n} unread messages. Open messages", { n: count })}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v11H9l-5 4zM8 9h8M8 12h5" /></svg>
      <span className="msg-bubble-count">{count > 99 ? "99+" : count}</span>
    </button>
  );
}

/** Messages tab: inbox, then the thread with one creator / user. */
export function MessagesView({ openId, toast, onRead }: { openId: string | null; toast: (m: string) => void; onRead: () => void }) {
  const t = useT();
  const locale = useLocale();
  const [list, setList] = useState<ConversationSummary[] | null>(null);
  const [current, setCurrent] = useState<string | null>(openId);
  useEffect(() => { queueMicrotask(() => setCurrent(openId)); }, [openId]);

  const loadList = useCallback(async () => {
    try { setList((await api<{ conversations: ConversationSummary[] }>("/api/messages")).conversations); } catch { /* retried on the next poll */ }
  }, []);
  useEffect(() => {
    if (current) return;
    queueMicrotask(() => void loadList());
    const t = setInterval(() => void loadList(), POLL_MS);
    return () => clearInterval(t);
  }, [current, loadList]);

  if (current) return <Thread id={current} toast={toast} onRead={onRead} onBack={() => { setCurrent(null); onRead(); }} />;
  return (
    <section className="section">
      <div className="eyebrow">{t("Messages")}</div>
      <h1>{t("Inbox")}</h1>
      {list === null && <p className="note">{t("Loading…")}</p>}
      {list?.length === 0 && <p className="note">{t("No conversations yet. Open a creator’s page from Explore and press “Message” to write to them.")}</p>}
      <div className="convs">
        {list?.map((c) => (
          <button key={c.id} className={`conv${c.unread ? " unread" : ""}`} onClick={() => setCurrent(c.id)}>
            <div className="avatar sm">{initials(c.with.name)}</div>
            <div className="conv-body">
              <b>{c.with.name}</b>
              <span className="conv-last">{c.last.mine ? t("You: ") : ""}{c.last.body}</span>
            </div>
            <small className="note">{time(c.last.createdAt, locale)}</small>
            {c.unread > 0 && <span className="badge" aria-label={t("{n} unread", { n: c.unread })}>{c.unread}</span>}
          </button>
        ))}
      </div>
    </section>
  );
}

function Thread({ id, toast, onRead, onBack }: { id: string; toast: (m: string) => void; onRead: () => void; onBack: () => void }) {
  const t = useT();
  const locale = useLocale();
  const [conv, setConv] = useState<ConversationView | null>(null);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [reporting, setReporting] = useState<{ messageId: string | null } | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const count = conv?.messages.length ?? 0;

  const load = useCallback(async () => {
    try { setConv(await api<ConversationView>(`/api/messages/${id}`)); onRead(); } catch (e) { toast((e as Error).message); }
  }, [id, toast, onRead]);
  useEffect(() => {
    queueMicrotask(() => void load());
    const t = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(t);
  }, [load]);
  useEffect(() => { endRef.current?.scrollIntoView({ block: "end" }); }, [count]);

  async function toggleBlock(block: boolean) {
    try { await api(`/api/messages/${id}/block`, json(block ? "PUT" : "DELETE")); await load(); } catch (e) { toast((e as Error).message); }
  }

  async function send(e: FormEvent) {
    e.preventDefault();
    if (!text.trim() || sending) return;
    setSending(true);
    try {
      await api(`/api/messages/${id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ body: text }) });
      setText("");
      await load();
    } catch (err) { toast((err as Error).message); }
    setSending(false);
  }

  return (
    <section className="section thread">
      <button className="auth-link" onClick={onBack}>{t("← Inbox")}</button>
      {conv && (
        <div className="row between">
          <h2>{conv.with.name}{conv.with.handle && <small className="note"> @{conv.with.handle}</small>}</h2>
          <span className="thread-actions">
            <button className="auth-link" onClick={() => setReporting({ messageId: null })}>{t("Report")}</button>
            {conv.blocked === "me"
              ? <button className="auth-link" onClick={() => void toggleBlock(false)}>{t("Unblock")}</button>
              : conv.blocked === null && <button className="auth-link danger" onClick={() => { if (window.confirm(t("Block {name}? Neither of you will be able to send messages in this conversation.", { name: conv.with.name }))) void toggleBlock(true); }}>{t("Block")}</button>}
          </span>
        </div>
      )}
      {conv && reporting && (
        <ReportPanel key={reporting.messageId ?? "conv"} convId={id} messageId={reporting.messageId} name={conv.with.name} canBlock={conv.blocked === null}
          toast={toast} onBlocked={() => void load()} onClose={(reported) => { setReporting(null); if (reported) void load(); }} />
      )}
      <div className="bubbles" aria-live="polite">
        {conv?.messages.length === 0 && <p className="note">{t("Say hello 👋")}</p>}
        {conv?.messages.map((m) => (
          <div key={m.id} className={`bubble${m.mine ? " mine" : ""}`}>
            <p>{m.body}</p>
            <small>{time(m.createdAt, locale)}</small>
            {!m.mine && (m.reported
              ? <small className="bubble-flag done"> · {t("Reported")}</small>
              : <button className="bubble-flag" onClick={() => setReporting({ messageId: m.id })} aria-label={t("Report this message")}>⚑ {t("Report")}</button>)}
          </div>
        ))}
        <div ref={endRef} />
      </div>
      {conv?.blocked ? (
        <p className="note blocked-note" role="status">
          {conv.blocked === "me" ? `${t("You blocked {name}.", { name: conv.with.name })} ` : t("Messaging is unavailable in this conversation.")}
          {conv.blocked === "me" && <button className="auth-link inline" onClick={() => void toggleBlock(false)}>{t("Unblock")}</button>}
        </p>
      ) : (
        <form className="compose" onSubmit={send}>
          <textarea rows={2} value={text} maxLength={2000} placeholder={t("Write a message…")} aria-label={t("Message")}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); } }} />
          <button className="btn btn-primary" disabled={sending || !text.trim()}>{t("Send")}</button>
        </form>
      )}
    </section>
  );
}
