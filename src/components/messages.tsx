"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { api, type ConversationSummary, type ConversationView } from "./types";

const POLL_MS = 5000;
const time = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const initials = (name: string) => name.slice(0, 2).toUpperCase();

/** Floating bubble (bottom right, on every page) shown while there are unread messages. */
export function MessageBubble({ count, lifted, onOpen }: { count: number; lifted: boolean; onOpen: () => void }) {
  return (
    <button key={count} className={`msg-bubble${lifted ? " lifted" : ""}`} onClick={onOpen} aria-label={`${count} unread ${count === 1 ? "message" : "messages"}. Open messages`}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v11H9l-5 4zM8 9h8M8 12h5" /></svg>
      <span className="msg-bubble-count">{count > 99 ? "99+" : count}</span>
    </button>
  );
}

/** Messages tab: inbox, then the thread with one creator / user. */
export function MessagesView({ openId, toast, onRead }: { openId: string | null; toast: (m: string) => void; onRead: () => void }) {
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
      <div className="eyebrow">Messages</div>
      <h1>Inbox</h1>
      {list === null && <p className="note">Loading…</p>}
      {list?.length === 0 && <p className="note">No conversations yet. Open a creator’s page from Explore and press “Message” to write to them.</p>}
      <div className="convs">
        {list?.map((c) => (
          <button key={c.id} className={`conv${c.unread ? " unread" : ""}`} onClick={() => setCurrent(c.id)}>
            <div className="avatar sm">{initials(c.with.name)}</div>
            <div className="conv-body">
              <b>{c.with.name}</b>
              <span className="conv-last">{c.last.mine ? "You: " : ""}{c.last.body}</span>
            </div>
            <small className="note">{time(c.last.createdAt)}</small>
            {c.unread > 0 && <span className="badge" aria-label={`${c.unread} unread`}>{c.unread}</span>}
          </button>
        ))}
      </div>
    </section>
  );
}

function Thread({ id, toast, onRead, onBack }: { id: string; toast: (m: string) => void; onRead: () => void; onBack: () => void }) {
  const [conv, setConv] = useState<ConversationView | null>(null);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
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
      <button className="auth-link" onClick={onBack}>← Inbox</button>
      {conv && <h2>{conv.with.name}{conv.with.handle && <small className="note"> @{conv.with.handle}</small>}</h2>}
      <div className="bubbles" aria-live="polite">
        {conv?.messages.length === 0 && <p className="note">Say hello 👋</p>}
        {conv?.messages.map((m) => (
          <div key={m.id} className={`bubble${m.mine ? " mine" : ""}`}>
            <p>{m.body}</p>
            <small>{time(m.createdAt)}</small>
          </div>
        ))}
        <div ref={endRef} />
      </div>
      <form className="compose" onSubmit={send}>
        <textarea rows={2} value={text} maxLength={2000} placeholder="Write a message…" aria-label="Message"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); } }} />
        <button className="btn btn-primary" disabled={sending || !text.trim()}>Send</button>
      </form>
    </section>
  );
}
