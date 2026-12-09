"use client";

import { useEffect, useState } from "react";
import { LOCALE_FORMAT_TAGS, type Locale } from "@/i18n/config";
import { useLocale, useT } from "@/i18n/provider";
import type { TFunction } from "@/i18n/translate";
import { noticeReasonLabel } from "./report";
import { api } from "./types";

/**
 * Moderation queues of the Digital Services Act (src/server/dsa.ts): notices of illegal content (art. 16) with the time since
 * they were received and the decision taken, and internal complaints against decisions (art. 20).
 */
type Run = (fn: () => Promise<unknown>, ok: string | (() => string)) => Promise<void>;
type Decision = "NO_ACTION" | "REMOVED" | "RESTRICTED" | "ACCOUNT_SUSPENDED";
type NoticeItem = {
  id: string; targetType: "PHOTO" | "SERIES" | "CREATOR" | "MESSAGE"; targetId: string; targetLabel: string; location: string; excerpt: string | null;
  reason: string; explanation: string; urgent: boolean; notifier: { name: string | null; email: string | null; member: string | null };
  status: "OPEN" | "DECIDED"; decision: Decision | null; decisionNote: string | null; decisions: Decision[];
  receivedAt: string; resolvedAt: string | null; resolvedBy: string | null; complaints: number;
};
type ComplaintItem = {
  id: string; by: "affected" | "notifier"; body: string; status: "OPEN" | "UPHELD" | "REVERSED"; outcomeNote: string | null;
  receivedAt: string; resolvedAt: string | null; resolvedBy: string | null; ref: string; decision: Decision | null; targetLabel: string;
  ground: "ILLEGAL" | "TERMS" | null; clause: string | null; facts: string | null; complainant: string | null;
};

export const DECISION_LABEL: Record<Decision, string> = {
  NO_ACTION: "No action", REMOVED: "Content removed", RESTRICTED: "Content restricted", ACCOUNT_SUSPENDED: "Account suspended",
};
const TARGET_LABEL: Record<NoticeItem["targetType"], string> = { PHOTO: "Photo", SERIES: "Collection", CREATOR: "Creator", MESSAGE: "Private message" };
/** What each decision does, by kind of target (shown next to the choice). */
const EFFECT: Record<string, string> = {
  "PHOTO:REMOVED": "The photo is hidden for everyone.",
  "PHOTO:ACCOUNT_SUSPENDED": "The photo is hidden and its creator is banned.",
  "SERIES:RESTRICTED": "The collection is suspended: off sale and out of the catalogue.",
  "SERIES:ACCOUNT_SUSPENDED": "The creator is banned and all their collections are suspended.",
  "CREATOR:RESTRICTED": "Every published collection of the creator is suspended.",
  "CREATOR:ACCOUNT_SUSPENDED": "The creator is banned and all their collections are suspended.",
  "MESSAGE:REMOVED": "The message is deleted (this notice keeps a copy).",
  "MESSAGE:ACCOUNT_SUSPENDED": "The sender is banned.",
};
const DEFAULT_CLAUSE: Record<string, string> = {
  CHILD_SEXUAL_ABUSE: "French Criminal Code, art. 227-23",
  NON_CONSENSUAL_INTIMATE: "French Criminal Code, art. 226-2-1",
  TERRORISM: "French Criminal Code, art. 421-2-5",
  HATE_OR_VIOLENCE: "Law of 29 July 1881 on the freedom of the press, art. 24",
  INTELLECTUAL_PROPERTY: "Intellectual Property Code, art. L. 335-2",
  PRIVACY: "Civil Code, art. 9",
  SCAM_OR_FRAUD: "French Criminal Code, art. 313-1",
};
const TERMS_CLAUSE = "Creator terms, art. 2 (Your content) and art. 5 (Moderation and sanctions)";

const fmt = (locale: Locale, iso: string) =>
  new Intl.DateTimeFormat(LOCALE_FORMAT_TAGS[locale], { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));

/** "3 h", "2 d": time between two instants (the processing delay of a notice). */
export function elapsed(t: TFunction, fromIso: string, to = Date.now()) {
  const minutes = Math.max(0, Math.round((to - new Date(fromIso).getTime()) / 60_000));
  if (minutes < 60) return t("{n} min", { n: minutes });
  const hours = Math.round(minutes / 60);
  return hours < 48 ? t("{n} h", { n: hours }) : t("{n} d", { n: Math.round(hours / 24) });
}

/** What the person concerned will read in their statement of reasons (required for any sanction; the journal note never leaves the panel). */
export function FactsField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const t = useT();
  return (
    <label className="inline-label dsa-facts">{t("Facts for the person concerned (sent by e-mail; required to remove, suspend or ban)")}
      <textarea rows={2} maxLength={1000} value={value} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

function ViewSwitch({ view, set }: { view: "open" | "done"; set: (v: "open" | "done") => void }) {
  const t = useT();
  return (
    <section className="section">
      <div className="filters">
        <button className={`fchip${view === "open" ? " on" : ""}`} onClick={() => set("open")}>{t("To review")}</button>
        <button className={`fchip${view === "done" ? " on" : ""}`} onClick={() => set("done")}>{t("Handled")}</button>
      </div>
    </section>
  );
}

/** Notices of illegal content (DSA art. 16), sent by anyone, with or without an account. */
export function NoticeQueue({ run }: { run: Run }) {
  const t = useT();
  const [view, setView] = useState<"open" | "done">("open");
  const [items, setItems] = useState<NoticeItem[] | null>(null);
  useEffect(() => {
    api<{ items: NoticeItem[] }>(`/api/admin/notices?view=${view}`).then((r) => setItems(r.items)).catch(() => setItems([]));
  }, [view]);
  return (
    <>
      <ViewSwitch view={view} set={(v) => { setItems(null); setView(v); }} />
      {!items ? <p className="section note">{t("Loading…")}</p>
        : items.length === 0 ? <p className="section note">{view === "open" ? t("No notice to review 🎉") : t("No handled notice yet.")}</p>
        : items.map((it) => <NoticeCard key={it.id} it={it} run={run} />)}
    </>
  );
}

function NoticeCard({ it, run }: { it: NoticeItem; run: Run }) {
  const t = useT();
  const locale = useLocale();
  const [decision, setDecision] = useState<Decision>("NO_ACTION");
  const [ground, setGround] = useState<"ILLEGAL" | "TERMS">("ILLEGAL");
  const [clause, setClause] = useState(DEFAULT_CLAUSE[it.reason] ? t(DEFAULT_CLAUSE[it.reason]) : "");
  const [facts, setFacts] = useState("");
  const [note, setNote] = useState("");
  const acting = decision !== "NO_ACTION";
  const ready = !acting || (!!clause.trim() && !!facts.trim());
  const pickGround = (g: "ILLEGAL" | "TERMS") => {
    setGround(g);
    setClause(g === "TERMS" ? t(TERMS_CLAUSE) : DEFAULT_CLAUSE[it.reason] ? t(DEFAULT_CLAUSE[it.reason]) : "");
  };
  const decide = () => {
    if (acting && !window.confirm(t("Apply “{decision}”? The person concerned gets the statement of reasons by e-mail.", { decision: t(DECISION_LABEL[decision]) }))) return;
    void run(() => api(`/api/admin/notices/${it.id}`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(acting ? { decision, ground, clause: clause.trim(), facts: facts.trim(), note: note.trim() || null } : { decision, note: note.trim() || null }),
    }), t("Notice decided"));
  };
  const notifier = it.notifier.name || it.notifier.email ? [it.notifier.name, it.notifier.email].filter(Boolean).join(" · ") : t("Anonymous");
  return (
    <section className={`section report dsa-card${it.urgent ? " urgent" : ""}`}>
      <div>
        <b>{t(TARGET_LABEL[it.targetType])} · {it.targetLabel}</b>
        <p className="note">
          {t("Received {date}", { date: fmt(locale, it.receivedAt) })} · {it.status === "OPEN"
            ? t("waiting for {time}", { time: elapsed(t, it.receivedAt) })
            : t("handled in {time}", { time: elapsed(t, it.receivedAt, new Date(it.resolvedAt ?? it.receivedAt).getTime()) })}
        </p>
        <div>
          {it.urgent && <span className="status ko">{t("Serious")}</span>}{" "}
          {it.decision && <span className={`status ${it.decision === "NO_ACTION" ? "ok" : "ko"}`}>{t(DECISION_LABEL[it.decision])}</span>}
          {it.complaints > 0 && <> <span className="status">{t("Contested")}</span></>}
        </div>
      </div>
      <ul className="report-list">
        <li><b>{noticeReasonLabel(it.reason, t)}</b> <small>· {notifier}{it.notifier.member ? ` (@${it.notifier.member})` : ""}</small><p className="note">“{it.explanation}”</p></li>
        <li><small>{t("Location: {location}", { location: it.location })}</small></li>
        {it.excerpt && <li><small>{t("Message copy:")}</small><p className="note">“{it.excerpt}”</p></li>}
        {it.status === "DECIDED" && <li><small>{t("Decided by {user} on {date}", { user: it.resolvedBy ?? "?", date: fmt(locale, it.resolvedAt ?? it.receivedAt) })}</small>{it.decisionNote && <p className="note">{it.decisionNote}</p>}</li>}
      </ul>
      {it.status === "OPEN" && (
        <>
          <fieldset className="reasons">
            <legend className="note">{t("Decision")}</legend>
            {it.decisions.map((d) => (
              <label key={d} className="check small"><input type="radio" name={`decision-${it.id}`} checked={decision === d} onChange={() => setDecision(d)} />
                <span>{t(DECISION_LABEL[d])}{EFFECT[`${it.targetType}:${d}`] ? ` · ${t(EFFECT[`${it.targetType}:${d}`])}` : ""}</span></label>
            ))}
          </fieldset>
          {acting && (
            <>
              <fieldset className="reasons">
                <legend className="note">{t("Ground (sent to the person concerned)")}</legend>
                <label className="check small"><input type="radio" name={`ground-${it.id}`} checked={ground === "ILLEGAL"} onChange={() => pickGround("ILLEGAL")} /><span>{t("Illegal content")}</span></label>
                <label className="check small"><input type="radio" name={`ground-${it.id}`} checked={ground === "TERMS"} onChange={() => pickGround("TERMS")} /><span>{t("Breach of our terms")}</span></label>
              </fieldset>
              <label className="inline-label">{ground === "ILLEGAL" ? t("Law relied on") : t("Clause of our terms")}
                <input type="text" maxLength={300} value={clause} onChange={(e) => setClause(e.target.value)} style={{ width: "100%" }} />
              </label>
              <label className="inline-label">{t("Facts and circumstances (sent to the person concerned)")}
                <textarea rows={3} maxLength={1000} value={facts} onChange={(e) => setFacts(e.target.value)} />
              </label>
            </>
          )}
          <label className="inline-label">{t("Internal note for the journal (optional, never sent)")}
            <input type="text" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} style={{ width: "100%" }} />
          </label>
          <div className="actions">
            <button className={`btn btn-sm ${acting ? "btn-primary" : "btn-outline"}`} disabled={!ready} onClick={decide}>{t("Decide")}</button>
          </div>
        </>
      )}
    </section>
  );
}

/** Internal complaints against moderation decisions (DSA art. 20). */
export function ComplaintQueue({ run }: { run: Run }) {
  const t = useT();
  const [view, setView] = useState<"open" | "done">("open");
  const [items, setItems] = useState<ComplaintItem[] | null>(null);
  useEffect(() => {
    api<{ items: ComplaintItem[] }>(`/api/admin/complaints?view=${view}`).then((r) => setItems(r.items)).catch(() => setItems([]));
  }, [view]);
  return (
    <>
      <ViewSwitch view={view} set={(v) => { setItems(null); setView(v); }} />
      {!items ? <p className="section note">{t("Loading…")}</p>
        : items.length === 0 ? <p className="section note">{view === "open" ? t("No complaint to review 🎉") : t("No handled complaint yet.")}</p>
        : items.map((it) => <ComplaintCard key={it.id} it={it} run={run} />)}
    </>
  );
}

function ComplaintCard({ it, run }: { it: ComplaintItem; run: Run }) {
  const t = useT();
  const locale = useLocale();
  const [note, setNote] = useState("");
  const decide = (outcome: "UPHELD" | "REVERSED") => {
    if (outcome === "REVERSED" && !window.confirm(t("Reverse the decision? Only what this decision changed is undone (photo shown again, collection back to its previous status, ban lifted), and not where a later decision changed it again."))) return;
    let restored = true;
    void run(async () => {
      const r = await api<{ restored: boolean }>(`/api/admin/complaints/${it.id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ outcome, note: note.trim() }) });
      restored = r.restored;
    }, () => (restored ? t("Complaint decided") : t("Decision reversed, but not everything could be restored: a later decision changed the content, or it was deleted. Check it by hand.")));
  };
  return (
    <section className="section report dsa-card">
      <div>
        <b>{it.targetLabel}</b>
        <p className="note">
          {it.by === "affected" ? t("By the person affected") : t("By the notifier")}{it.complainant ? ` (${it.complainant})` : ""} · {t("Received {date}", { date: fmt(locale, it.receivedAt) })}
          {" · "}{it.status === "OPEN" ? t("waiting for {time}", { time: elapsed(t, it.receivedAt) }) : t("handled in {time}", { time: elapsed(t, it.receivedAt, new Date(it.resolvedAt ?? it.receivedAt).getTime()) })}
        </p>
        <div>
          {it.decision && <span className="status ko">{t(DECISION_LABEL[it.decision])}</span>}{" "}
          {it.status !== "OPEN" && <span className={`status ${it.status === "REVERSED" ? "ok" : ""}`}>{it.status === "REVERSED" ? t("Decision reversed") : t("Decision maintained")}</span>}
        </div>
      </div>
      <ul className="report-list">
        <li><small>{t("Decision ref. {ref}", { ref: it.ref })}{it.clause ? ` · ${it.clause}` : ""}</small>{it.facts && <p className="note">{it.facts}</p>}</li>
        <li><b>{t("Complaint")}</b><p className="note">“{it.body}”</p></li>
        {it.status !== "OPEN" && <li><small>{t("Decided by {user} on {date}", { user: it.resolvedBy ?? "?", date: fmt(locale, it.resolvedAt ?? it.receivedAt) })}</small>{it.outcomeNote && <p className="note">{it.outcomeNote}</p>}</li>}
      </ul>
      {it.status === "OPEN" && (
        <>
          <label className="inline-label">{t("Reasoned answer (sent to the person who complained)")}
            <textarea rows={3} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          <div className="actions">
            <button className="btn btn-outline btn-sm" disabled={!note.trim()} onClick={() => decide("UPHELD")}>{t("Maintain the decision")}</button>
            <button className="btn btn-primary btn-sm" disabled={!note.trim()} onClick={() => decide("REVERSED")}>{t("Reverse the decision")}</button>
          </div>
        </>
      )}
    </section>
  );
}
