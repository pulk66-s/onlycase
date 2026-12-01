"use client";

import { useCallback, useEffect, useState } from "react";
import { LOCALE_FORMAT_TAGS, type Locale } from "@/i18n/config";
import { useLocale, useT } from "@/i18n/provider";
import { api } from "./types";

/**
 * « Legal » section of the moderation panel (src/server/legal.ts): emergency takedowns (any moderator), the legal holds and the
 * register of authority requisitions with the export for an authority (super admin only), and the PHAROS procedure.
 */
type Run = (fn: () => Promise<unknown>, ok: string | (() => string)) => Promise<void>;
type TargetType = "PHOTO" | "SERIES" | "USER";
type Ground = "CSAM" | "AUTHORITY_ORDER";
type HoldEntity = "USER" | "PHOTO" | "SERIES" | "MESSAGE" | "CONVERSATION" | "CONNECTION_LOGS" | "EMAIL";
type Status = "RECEIVED" | "IN_PROGRESS" | "ANSWERED" | "CLOSED";
type Takedown = {
  id: string; targetType: TargetType; targetId: string; targetLabel: string; ground: Ground; facts: string; requisition: string | null; active: boolean;
  statementSent: boolean; confidential: boolean; confidentialReason: string | null; notifyAfter: string | null; notifyCondition: string | null; statementDue: boolean;
  createdAt: string; liftedAt: string | null; liftNote: string | null;
};
type Legal = {
  access: { register: boolean; fallback: boolean; missing?: boolean };
  counts: { takedowns: number; holds: number; openRequisitions: number; overdueRequisitions: number; statementsDue: number };
  takedowns: Takedown[]; pharosUrl: string;
};
type Hold = { id: string; entityType: HoldEntity; entityId: string; label: string; reason: string; active: boolean; requisition: string | null; takedown: string | null; startedAt: string; endedAt: string | null; endNote: string | null };
type RequisitionRow = { id: string; authority: string; reference: string; receivedAt: string; deadline: string | null; status: Status; confidential: boolean; attachments: number; exports: number; overdue: boolean };
type Requisition = {
  id: string; authority: string; reference: string; receivedAt: string; subject: string; dataConcerned: string; requested: string[]; deadline: string | null;
  confidential: boolean; responseText: string | null; respondedAt: string | null; status: Status; createdAt: string;
  accounts: { id: string; username: string | null; email: string | null }[];
  conversations: string[];
  attachments: { id: string; name: string; size: number; sha256: string; createdAt: string; by: string | null }[];
  exports: { id: string; fileName: string; sha256: string; size: number; createdAt: string; by: string | null }[];
  holds: { id: string; entityType: HoldEntity; label: string; active: boolean; startedAt: string }[];
  takedowns: { id: string; targetLabel: string; ground: Ground; active: boolean }[];
};

const TARGET_LABEL: Record<TargetType, string> = { PHOTO: "Photo", SERIES: "Collection", USER: "Account" };
const TARGET_HINT: Record<TargetType, string> = { PHOTO: "Photo id", SERIES: "Collection id or address (slug)", USER: "Username, e-mail address, creator handle or id" };
const TARGET_EFFECT: Record<TargetType, string> = {
  PHOTO: "The photo is hidden everywhere at once, for everyone but the moderators (collections, trades, exports, media links).",
  SERIES: "The collection and all its photos are hidden everywhere at once, its creator and its collectors included.",
  USER: "The account is banned, its content and its conversations are hidden everywhere at once.",
};
const GROUND_LABEL: Record<Ground, string> = { CSAM: "Child sexual abuse material", AUTHORITY_ORDER: "Order of an authority" };
const HOLD_LABEL: Record<HoldEntity, string> = {
  USER: "Account (all its data)", CONNECTION_LOGS: "Connection logs of an account", EMAIL: "E-mail address", PHOTO: "Photo", SERIES: "Collection", MESSAGE: "Message", CONVERSATION: "Conversation",
};
const STATUS_LABEL: Record<Status, string> = { RECEIVED: "Not handled yet", IN_PROGRESS: "In progress", ANSWERED: "Answered", CLOSED: "Closed" };
const REQUESTED_LABEL: Record<string, string> = {
  connectionLogs: "Connection logs (IP, date, method)", purchases: "Purchases", openings: "Case openings", messages: "Messages of the conversations named",
  allMessages: "Every message of the accounts (only if the authority asks for all of them)", moderation: "Moderation history",
};
const json = (method: string, body: unknown) => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const fmt = (locale: Locale, iso: string, time = true) =>
  new Intl.DateTimeFormat(LOCALE_FORMAT_TAGS[locale], time ? { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" } : { day: "2-digit", month: "short", year: "numeric" }).format(new Date(iso));
const day = (iso: string | null) => (iso ? iso.slice(0, 10) : "");

export function LegalSection({ run, toast }: { run: Run; toast: (m: string) => void }) {
  const t = useT();
  const [data, setData] = useState<Legal | null>(null);
  const [version, setVersion] = useState(0);
  const [requisitions, setRequisitions] = useState<RequisitionRow[]>([]);
  const refresh = () => setVersion((v) => v + 1);
  useEffect(() => {
    api<Legal>("/api/admin/legal").then((d) => {
      setData(d);
      if (d.access.register) api<{ items: RequisitionRow[] }>("/api/admin/requisitions").then((r) => setRequisitions(r.items)).catch(() => {});
    }).catch((e) => toast((e as Error).message));
  }, [version, toast]);
  const act: Run = useCallback(async (fn, ok) => { await run(fn, ok); refresh(); }, [run]);
  if (!data) return <p className="section note">{t("Loading…")}</p>;
  return (
    <div className="legal">
      {data.access.missing && (
        <section className="section"><p className="legal-warn">{t("SUPER_ADMIN_EMAIL is not set on this server: the register of requisitions, the legal holds and the exports are closed until it is set (deploy/systemd/onlycase.service, .env.example).")}</p></section>
      )}
      {data.access.fallback && (
        <section className="section"><p className="legal-warn">{t("SUPER_ADMIN_EMAIL is not set: every administrator can open the register of requisitions and the legal holds. Set it in production.")}</p></section>
      )}
      <TakedownForm run={act} requisitions={data.access.register ? requisitions : []} />
      <Takedowns items={data.takedowns} run={act} canLift={data.access.register} />
      {data.access.register ? (
        <>
          <Register items={requisitions} run={act} toast={toast} version={version} />
          <Holds run={act} version={version} />
        </>
      ) : (
        <section className="section"><p className="note">{t("The register of requisitions and the legal holds are reserved to the super admin.")}</p></section>
      )}
      <Pharos url={data.pharosUrl} />
    </div>
  );
}

/* ---------- Emergency takedown ---------- */

function TakedownForm({ run, requisitions }: { run: Run; requisitions: RequisitionRow[] }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [targetType, setTargetType] = useState<TargetType>("PHOTO");
  const [ref, setRef] = useState("");
  const [ground, setGround] = useState<Ground>("CSAM");
  const [requisitionId, setRequisitionId] = useState("");
  const [facts, setFacts] = useState("");
  const [note, setNote] = useState("");
  const [confidential, setConfidential] = useState(false);
  const [reason, setReason] = useState("");
  const [after, setAfter] = useState("");
  const [condition, setCondition] = useState("");
  const ready = !!ref.trim() && !!facts.trim() && (ground === "CSAM" || !!requisitionId) && (!confidential || (!!reason.trim() && (!!after || !!condition.trim())));
  const submit = () => {
    if (!window.confirm(t("Take this content down now? {effect}", { effect: t(TARGET_EFFECT[targetType]) }))) return;
    let sent = false;
    void run(async () => {
      const r = await api<{ statementSent: boolean }>("/api/admin/legal/takedowns", json("POST", {
        targetType, ref: ref.trim(), ground, requisitionId: requisitionId || null, facts: facts.trim(), note: note.trim() || null,
        confidential, confidentialReason: confidential ? reason.trim() : null, notifyAfter: confidential && after ? after : null, notifyCondition: confidential ? condition.trim() || null : null,
      }));
      sent = r.statementSent;
      setOpen(false); setRef(""); setFacts(""); setNote(""); setConfidential(false); setReason(""); setAfter(""); setCondition("");
    }, () => (sent ? t("Taken down. The statement of reasons was sent.") : t("Taken down. The statement of reasons waits (confidentiality).")));
  };
  return (
    <section className="section">
      <div className="legal-head">
        <h2>{t("Emergency takedown")}</h2>
        {!open && <button className="btn btn-sm danger" onClick={() => setOpen(true)}>{t("Emergency takedown…")}</button>}
      </div>
      <p className="note">{t("For child sexual abuse material or an order of an authority: hides the content everywhere at once and keeps its evidence under a legal hold.")}</p>
      {open && (
        <div className="report dsa-card legal-dialog" role="dialog" aria-label={t("Emergency takedown")}>
          <fieldset className="reasons">
            <legend className="note">{t("What to take down")}</legend>
            {(["PHOTO", "SERIES", "USER"] as const).map((k) => (
              <label key={k} className="check small"><input type="radio" name="td-target" checked={targetType === k} onChange={() => setTargetType(k)} /><span>{t(TARGET_LABEL[k])} · {t(TARGET_EFFECT[k])}</span></label>
            ))}
          </fieldset>
          <label className="inline-label">{t(TARGET_HINT[targetType])}
            <input type="text" maxLength={200} value={ref} onChange={(e) => setRef(e.target.value)} />
          </label>
          <fieldset className="reasons">
            <legend className="note">{t("Ground")}</legend>
            {(["CSAM", "AUTHORITY_ORDER"] as const).map((g) => (
              <label key={g} className="check small"><input type="radio" name="td-ground" checked={ground === g} onChange={() => setGround(g)} /><span>{t(GROUND_LABEL[g])}</span></label>
            ))}
          </fieldset>
          {(ground === "AUTHORITY_ORDER" || requisitions.length > 0) && (
            <label className="inline-label">{ground === "AUTHORITY_ORDER" ? t("Order in the register (required)") : t("Linked requisition (optional)")}
              <select value={requisitionId} onChange={(e) => setRequisitionId(e.target.value)}>
                <option value="">{t("No requisition")}</option>
                {requisitions.map((r) => <option key={r.id} value={r.id}>{r.authority} · {r.reference}</option>)}
              </select>
            </label>
          )}
          <label className="inline-label">{t("Facts for the person concerned (statement of reasons)")}
            <textarea rows={3} maxLength={1000} value={facts} onChange={(e) => setFacts(e.target.value)} />
          </label>
          <label className="inline-label">{t("Internal note for the journal (optional, never sent)")}
            <input type="text" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          <label className="check small"><input type="checkbox" checked={confidential} onChange={(e) => setConfidential(e.target.checked)} />
            <span>{t("The authority requires confidentiality: do not send the statement of reasons now")}</span></label>
          {confidential && (
            <>
              <label className="inline-label">{t("Who requires it, and why (kept in the register)")}
                <input type="text" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
              </label>
              <div className="legal-row">
                <label className="inline-label">{t("Send it from")}
                  <input type="date" value={after} onChange={(e) => setAfter(e.target.value)} />
                </label>
                <label className="inline-label legal-grow">{t("or once this condition is met")}
                  <input type="text" maxLength={500} value={condition} onChange={(e) => setCondition(e.target.value)} />
                </label>
              </div>
            </>
          )}
          <div className="actions">
            <button className="btn btn-outline btn-sm" onClick={() => setOpen(false)}>{t("Cancel")}</button>
            <button className="btn btn-primary btn-sm" disabled={!ready} onClick={submit}>{t("Take down now")}</button>
          </div>
        </div>
      )}
    </section>
  );
}

function Takedowns({ items, run, canLift }: { items: Takedown[]; run: Run; canLift: boolean }) {
  const t = useT();
  const locale = useLocale();
  if (items.length === 0) return null;
  const lift = (it: Takedown) => {
    const note = window.prompt(t("Lift the takedown of {target}? Nothing is shown again by itself: restore the content by hand after review. Reason:", { target: it.targetLabel }));
    if (note === null) return;
    void run(() => api(`/api/admin/legal/takedowns/${it.id}`, json("POST", { action: "lift", note })), t("Takedown lifted"));
  };
  const send = (it: Takedown) => {
    if (!window.confirm(t("Has the confidentiality ended? The person concerned gets the statement of reasons by e-mail."))) return;
    void run(() => api(`/api/admin/legal/takedowns/${it.id}`, json("POST", { action: "send_statement" })), t("Statement of reasons sent"));
  };
  return (
    <section className="section">
      <h2>{t("Takedowns")}</h2>
      {items.map((it) => (
        <div key={it.id} className={`admin-row${it.statementDue ? " legal-due" : ""}`}>
          <div>
            <b>{t(TARGET_LABEL[it.targetType])} · {it.targetLabel}</b>{" "}
            <span className={`status ${it.active ? "ko" : "ok"}`}>{it.active ? t("Active") : t("Lifted")}</span>{" "}
            <span className="status">{t(GROUND_LABEL[it.ground])}</span>
            <small>{fmt(locale, it.createdAt)}{it.requisition ? ` · ${it.requisition}` : ""}</small>
            <small>{it.statementSent ? t("Statement of reasons sent")
              : it.confidential ? t("Statement withheld: {reason}", { reason: it.confidentialReason ?? "" }) + (it.notifyAfter ? ` · ${t("from {date}", { date: fmt(locale, it.notifyAfter, false) })}` : "") + (it.notifyCondition ? ` · ${it.notifyCondition}` : "")
              : t("No statement (account deleted)")}</small>
            {it.statementDue && <small className="legal-warn-text">{t("The date has come: check with the authority, then send the statement.")}</small>}
            {it.liftNote && <small>{t("Lifted: {note}", { note: it.liftNote })}</small>}
          </div>
          {!it.statementSent && it.confidential && <button className="btn btn-outline btn-sm" onClick={() => send(it)}>{t("Send the statement")}</button>}
          {it.active && canLift && <button className="btn btn-outline btn-sm" onClick={() => lift(it)}>{t("Lift")}</button>}
        </div>
      ))}
    </section>
  );
}

/* ---------- Register of requisitions ---------- */

type Draft = {
  authority: string; reference: string; receivedAt: string; subject: string; dataConcerned: string; accounts: string; conversations: string; requested: string[];
  deadline: string; confidential: boolean; responseText: string; respondedAt: string; status: Status;
};
const emptyDraft = (): Draft => ({
  authority: "", reference: "", receivedAt: new Date().toISOString().slice(0, 10), subject: "", dataConcerned: "", accounts: "", conversations: "", requested: ["connectionLogs"],
  deadline: "", confidential: false, responseText: "", respondedAt: "", status: "RECEIVED",
});
const toBody = (d: Draft) => ({
  ...d, accounts: d.accounts.split(/[\s,;]+/).map((a) => a.trim()).filter(Boolean), conversations: d.conversations.split(/[\s,;]+/).map((a) => a.trim()).filter(Boolean), deadline: d.deadline || null, respondedAt: d.respondedAt || null, responseText: d.responseText.trim() || null,
});

function Register({ items, run, toast, version }: { items: RequisitionRow[]; run: Run; toast: (m: string) => void; version: number }) {
  const t = useT();
  const locale = useLocale();
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  return (
    <section className="section">
      <div className="legal-head">
        <h2>{t("Register of requisitions and orders")}</h2>
        {!creating && <button className="btn btn-primary btn-sm" onClick={() => setCreating(true)}>{t("Record a requisition")}</button>}
      </div>
      <p className="note">{t("Super admin only. Every opening of a requisition, file download and export is written in the journal.")}</p>
      {creating && (
        <RequisitionForm initial={emptyDraft()} submitLabel={t("Record")} onCancel={() => setCreating(false)}
          onSubmit={(d) => run(async () => { await api("/api/admin/requisitions", json("POST", toBody(d))); setCreating(false); }, t("Requisition recorded; the accounts named are under a legal hold."))} />
      )}
      {items.length === 0 && !creating && <p className="note">{t("No requisition recorded.")}</p>}
      {items.length > 0 && (
        <div className="legal-table" role="table">
          <div className="legal-tr legal-th" role="row">
            <span role="columnheader">{t("Received")}</span><span role="columnheader">{t("Authority")}</span><span role="columnheader">{t("Reference")}</span>
            <span role="columnheader">{t("Deadline")}</span><span role="columnheader">{t("Status")}</span><span role="columnheader" />
          </div>
          {items.map((r) => (
            <div key={r.id} className={`legal-tr${r.overdue ? " legal-due" : ""}${openId === r.id ? " on" : ""}`} role="row">
              <span role="cell">{fmt(locale, r.receivedAt, false)}</span>
              <span role="cell"><b>{r.authority}</b>{r.confidential && <> <span className="status draft">{t("Confidential")}</span></>}</span>
              <span role="cell">{r.reference}</span>
              <span role="cell">{r.deadline ? fmt(locale, r.deadline, false) : "—"}{r.overdue && <> <span className="status ko">{t("Late")}</span></>}</span>
              <span role="cell"><span className={`status ${r.status === "CLOSED" || r.status === "ANSWERED" ? "ok" : ""}`}>{t(STATUS_LABEL[r.status])}</span></span>
              <span role="cell"><button className="btn btn-outline btn-sm" onClick={() => setOpenId(openId === r.id ? null : r.id)}>{openId === r.id ? t("Close") : t("Open")}</button></span>
            </div>
          ))}
        </div>
      )}
      {openId && <RequisitionDetail key={`${openId}-${version}`} id={openId} run={run} toast={toast} />}
    </section>
  );
}

function RequisitionForm({ initial, submitLabel, onSubmit, onCancel }: { initial: Draft; submitLabel: string; onSubmit: (d: Draft) => void; onCancel?: () => void }) {
  const t = useT();
  const [d, setD] = useState(initial);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }));
  const ready = !!d.authority.trim() && !!d.reference.trim() && !!d.receivedAt && !!d.subject.trim();
  return (
    <div className="report dsa-card legal-form">
      <div className="legal-row">
        <label className="inline-label legal-grow">{t("Authority")}<input type="text" maxLength={200} value={d.authority} onChange={(e) => set("authority", e.target.value)} placeholder={t("e.g. Paris court, OFMIN, gendarmerie")} /></label>
        <label className="inline-label legal-grow">{t("Their reference")}<input type="text" maxLength={200} value={d.reference} onChange={(e) => set("reference", e.target.value)} /></label>
      </div>
      <div className="legal-row">
        <label className="inline-label">{t("Received on")}<input type="date" value={d.receivedAt} onChange={(e) => set("receivedAt", e.target.value)} /></label>
        <label className="inline-label">{t("Deadline")}<input type="date" value={d.deadline} onChange={(e) => set("deadline", e.target.value)} /></label>
        <label className="inline-label">{t("Status")}
          <select value={d.status} onChange={(e) => set("status", e.target.value as Status)}>
            {(Object.keys(STATUS_LABEL) as Status[]).map((s) => <option key={s} value={s}>{t(STATUS_LABEL[s])}</option>)}
          </select>
        </label>
      </div>
      <label className="inline-label">{t("Subject")}<textarea rows={2} maxLength={4000} value={d.subject} onChange={(e) => set("subject", e.target.value)} /></label>
      <label className="inline-label">{t("Data concerned (accounts, contents, as the authority wrote them)")}<textarea rows={2} maxLength={4000} value={d.dataConcerned} onChange={(e) => set("dataConcerned", e.target.value)} /></label>
      <label className="inline-label">{t("Accounts concerned: usernames, e-mail addresses or handles, separated by commas (put under a legal hold)")}
        <input type="text" value={d.accounts} onChange={(e) => set("accounts", e.target.value)} />
      </label>
      <label className="inline-label">{t("Conversations named: their identifiers, separated by commas (put under a legal hold; the only ones exported with « Messages of the conversations named »)")}
        <input type="text" value={d.conversations} onChange={(e) => set("conversations", e.target.value)} />
      </label>
      <fieldset className="reasons">
        <legend className="note">{t("Data requested (the identity of the accounts is always included)")}</legend>
        {Object.keys(REQUESTED_LABEL).map((k) => (
          <label key={k} className="check small"><input type="checkbox" checked={d.requested.includes(k)} onChange={(e) => set("requested", e.target.checked ? [...d.requested, k] : d.requested.filter((x) => x !== k))} /><span>{t(REQUESTED_LABEL[k])}</span></label>
        ))}
      </fieldset>
      <label className="check small"><input type="checkbox" checked={d.confidential} onChange={(e) => set("confidential", e.target.checked)} /><span>{t("The authority requires confidentiality")}</span></label>
      <label className="inline-label">{t("Our answer")}<textarea rows={2} maxLength={4000} value={d.responseText} onChange={(e) => set("responseText", e.target.value)} /></label>
      <label className="inline-label">{t("Answered on")}<input type="date" value={d.respondedAt} onChange={(e) => set("respondedAt", e.target.value)} /></label>
      <div className="actions">
        {onCancel && <button className="btn btn-outline btn-sm" onClick={onCancel}>{t("Cancel")}</button>}
        <button className="btn btn-primary btn-sm" disabled={!ready} onClick={() => onSubmit(d)}>{submitLabel}</button>
      </div>
    </div>
  );
}

function RequisitionDetail({ id, run, toast }: { id: string; run: Run; toast: (m: string) => void }) {
  const t = useT();
  const locale = useLocale();
  const [r, setR] = useState<Requisition | null>(null);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => { api<Requisition>(`/api/admin/requisitions/${id}`).then(setR).catch((e) => toast((e as Error).message)); }, [id, toast]);
  if (!r) return <p className="note">{t("Loading…")}</p>;
  const upload = (file: File) => {
    const form = new FormData();
    form.append("file", file);
    void run(() => api(`/api/admin/requisitions/${id}/files`, { method: "POST", body: form }), t("File attached"));
  };
  const exportNow = async () => {
    if (!window.confirm(t("Export the data requested for {ref}? The package, its SHA-256 and the time are recorded in the register.", { ref: r.reference }))) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/admin/requisitions/${id}/export`, { method: "POST" });
      if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.error?.message ?? t("Export failed"));
      const name = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "")?.[1] ?? "export.json";
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = url; a.download = name; a.click();
      URL.revokeObjectURL(url);
      toast(t("Package exported. SHA-256: {hash}", { hash: res.headers.get("X-Content-SHA256") ?? "?" }));
      setR(await api<Requisition>(`/api/admin/requisitions/${id}`));
    } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  };
  const draft: Draft = {
    authority: r.authority, reference: r.reference, receivedAt: day(r.receivedAt), subject: r.subject, dataConcerned: r.dataConcerned,
    accounts: r.accounts.map((a) => a.username ?? a.id).join(", "), conversations: r.conversations.join(", "), requested: r.requested, deadline: day(r.deadline), confidential: r.confidential,
    responseText: r.responseText ?? "", respondedAt: day(r.respondedAt), status: r.status,
  };
  return (
    <div className="report dsa-card legal-detail">
      <div className="legal-head">
        <div><b>{r.authority} · {r.reference}</b> <span className="status">{t(STATUS_LABEL[r.status])}</span>{r.confidential && <> <span className="status draft">{t("Confidential")}</span></>}</div>
        <button className="btn btn-outline btn-sm" onClick={() => setEditing(!editing)}>{editing ? t("Cancel") : t("Edit")}</button>
      </div>
      {editing ? (
        <RequisitionForm initial={draft} submitLabel={t("Save")} onSubmit={(d) => run(async () => { await api(`/api/admin/requisitions/${id}`, json("PUT", toBody(d))); setEditing(false); }, t("Requisition updated"))} />
      ) : (
        <ul className="report-list">
          <li><small>{t("Received {date}", { date: fmt(locale, r.receivedAt, false) })}{r.deadline ? ` · ${t("deadline {date}", { date: fmt(locale, r.deadline, false) })}` : ""}</small><p className="note">{r.subject}</p></li>
          {r.dataConcerned && <li><small>{t("Data concerned")}</small><p className="note">{r.dataConcerned}</p></li>}
          <li><small>{t("Accounts concerned")}</small><p className="note">{r.accounts.length ? r.accounts.map((a) => `@${a.username ?? a.id}${a.email ? ` (${a.email})` : ""}`).join(", ") : "—"}</p></li>
          {r.conversations.length > 0 && <li><small>{t("Conversations named")}</small><p className="note legal-hash">{r.conversations.join(", ")}</p></li>}
          <li><small>{t("Data requested")}</small><p className="note">{[t("Identity"), ...r.requested.map((k) => t(REQUESTED_LABEL[k] ?? k))].join(", ")}</p></li>
          {r.responseText && <li><small>{t("Our answer")}{r.respondedAt ? ` · ${fmt(locale, r.respondedAt, false)}` : ""}</small><p className="note">{r.responseText}</p></li>}
        </ul>
      )}
      <h3>{t("Files")}</h3>
      {r.attachments.length === 0 && <p className="note">{t("No file.")}</p>}
      {r.attachments.map((a) => (
        <div key={a.id} className="admin-row">
          <div><b>{a.name}</b><small>{t("{n} KB", { n: Math.ceil(a.size / 1024) })} · {fmt(locale, a.createdAt)}{a.by ? ` · @${a.by}` : ""}</small><small className="legal-hash">SHA-256 {a.sha256}</small></div>
          <a className="btn btn-outline btn-sm" href={`/api/admin/requisition-files/${a.id}`}>{t("Download")}</a>
        </div>
      ))}
      <label className="btn btn-outline btn-sm legal-upload">{t("Attach a file (PDF, JPEG or PNG, 20 MB)")}
        <input type="file" accept="application/pdf,image/jpeg,image/png" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f); e.target.value = ""; }} />
      </label>
      <h3>{t("Export for the authority")}</h3>
      <p className="note">{t("One JSON file: the requisition's reference, the identity of each account (e-mail, username, KYC status, never the documents) and the data requested.")}</p>
      <button className="btn btn-primary btn-sm" disabled={busy || r.accounts.length === 0} onClick={() => void exportNow()}>{busy ? t("Exporting…") : t("Export the data")}</button>
      {r.exports.map((e) => (
        <div key={e.id} className="admin-row">
          <div><b>{e.fileName}</b><small>{fmt(locale, e.createdAt)}{e.by ? ` · @${e.by}` : ""} · {t("{n} KB", { n: Math.ceil(e.size / 1024) })}</small><small className="legal-hash">SHA-256 {e.sha256}</small></div>
        </div>
      ))}
      {(r.holds.length > 0 || r.takedowns.length > 0) && <h3>{t("Holds and takedowns")}</h3>}
      {r.holds.map((h) => <p key={h.id} className="note">{t(HOLD_LABEL[h.entityType])} · {h.label} · {h.active ? t("Active") : t("Lifted")}</p>)}
      {r.takedowns.map((x) => <p key={x.id} className="note">{t("Takedown")} · {x.targetLabel} · {x.active ? t("Active") : t("Lifted")}</p>)}
    </div>
  );
}

/* ---------- Legal holds ---------- */

function Holds({ run, version }: { run: Run; version: number }) {
  const t = useT();
  const locale = useLocale();
  const [items, setItems] = useState<Hold[] | null>(null);
  const [entityType, setEntityType] = useState<HoldEntity>("USER");
  const [ref, setRef] = useState("");
  const [reason, setReason] = useState("");
  useEffect(() => { api<{ items: Hold[] }>("/api/admin/legal/holds").then((r) => setItems(r.items)).catch(() => setItems([])); }, [version]);
  const place = () => run(async () => { await api("/api/admin/legal/holds", json("POST", { entityType, ref: ref.trim(), reason: reason.trim() })); setRef(""); setReason(""); }, t("Legal hold placed"));
  const lift = (h: Hold) => {
    const note = window.prompt(t("Lift the hold on {label}? Its data goes back to its normal retention, and a deferred erasure completes. Reason:", { label: h.label }));
    if (note === null) return;
    void run(() => api(`/api/admin/legal/holds/${h.id}`, json("POST", { note })), t("Legal hold lifted"));
  };
  return (
    <section className="section">
      <h2>{t("Legal holds")}</h2>
      <p className="note">{t("Held data is never deleted by the retention purge, nor by an account deletion (deferred, the member is told why), nor restored by a complaint.")}</p>
      <div className="legal-row">
        <label className="inline-label">{t("Applies to")}
          <select value={entityType} onChange={(e) => setEntityType(e.target.value as HoldEntity)}>
            {(Object.keys(HOLD_LABEL) as HoldEntity[]).map((k) => <option key={k} value={k}>{t(HOLD_LABEL[k])}</option>)}
          </select>
        </label>
        <label className="inline-label legal-grow">{t("Identifier")}<input type="text" maxLength={200} value={ref} onChange={(e) => setRef(e.target.value)} /></label>
        <label className="inline-label legal-grow">{t("Reason")}<input type="text" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
        <button className="btn btn-primary btn-sm" disabled={!ref.trim() || !reason.trim()} onClick={() => void place()}>{t("Place a hold")}</button>
      </div>
      {items?.map((h) => (
        <div key={h.id} className="admin-row">
          <div>
            <b>{t(HOLD_LABEL[h.entityType])} · {h.label}</b> <span className={`status ${h.active ? "ko" : "ok"}`}>{h.active ? t("Active") : t("Lifted")}</span>
            <small>{h.reason} · {t("since {date}", { date: fmt(locale, h.startedAt) })}{h.requisition ? ` · ${h.requisition}` : ""}{h.takedown ? ` · ${t("takedown of {target}", { target: h.takedown })}` : ""}</small>
            {h.endNote && <small>{t("Lifted: {note}", { note: h.endNote })}</small>}
          </div>
          {h.active && <button className="btn btn-outline btn-sm" onClick={() => lift(h)}>{t("Lift")}</button>}
        </div>
      ))}
    </section>
  );
}

/* ---------- PHAROS ---------- */

function Pharos({ url }: { url: string }) {
  const t = useT();
  return (
    <section className="section legal-pharos">
      <h2>{t("Reporting to PHAROS")}</h2>
      <p className="note">{t("No automatic report: a person decides and reports by hand (procedure: docs/AUTHORITIES.md).")}</p>
      <ol className="legal-steps">
        <li>{t("When: any child sexual abuse material, and any manifestly illegal content that is serious (terrorism, incitement to hatred or violence, human trafficking), as soon as you see it.")}</li>
        <li>{t("First: emergency takedown above (ground “Child sexual abuse material”). It hides the content and keeps its evidence under a legal hold.")}</li>
        <li>{t("Then report it on internet-signalement.gouv.fr: the address of the content, what it is, the date, the account that published it. Never download, copy or forward the images yourself, not even to the authorities.")}</li>
        <li>{t("Keep: the PHAROS acknowledgement (record it in the register as a requisition with the authority “PHAROS”, file attached), the takedown and its holds. Do not lift them without the authorities' word.")}</li>
      </ol>
      <a className="btn btn-outline btn-sm" href={url} target="_blank" rel="noreferrer noopener">{t("Open internet-signalement.gouv.fr")}</a>
    </section>
  );
}
