"use client";

import { useCallback, useEffect, useState } from "react";
import { LOCALE_FORMAT_TAGS } from "@/i18n/config";
import { useLocale, useT } from "@/i18n/provider";
import { api } from "./types";

type Kind = "feature" | "improvement" | "fix" | "idea";
type Source = "flag" | "feature-request" | "claude" | "manual";
type Item = { id?: string; kind: Kind; title: string; body: string; include: boolean; source: Source; ref: string | null; note: string; edited: boolean };
type Newsletter = {
  id: string; week: string; periodStart: string; periodEnd: string; status: "DRAFT" | "SENT" | "SKIPPED"; subject: string; intro: string; outro: string;
  items: Item[]; notifiedAt: string | null; broadcastId: string | null; sentAt: string | null; updatedAt: string; html: string;
};
type Data = { newsletters: Newsletter[]; audience: number; enabled: boolean };

const KINDS: [Kind, string][] = [["feature", "New feature"], ["improvement", "Improvement"], ["fix", "Fix"], ["idea", "Your idea, shipped"]];
const SOURCE_LABEL: Record<Source, string> = { flag: "Feature switched on", "feature-request": "Feature request", claude: "Claude", manual: "Added by hand" };
const STATUS_LABEL = { DRAFT: "Draft", SENT: "Sent", SKIPPED: "Skipped" } as const;
const send = (url: string, method: string, body: unknown) => api<{ week?: string; updatedAt?: string; to?: string; recipients?: number }>(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** Super admin only: review, edit and send the weekly newsletter drafted automatically (docs/NEWSLETTER.md). */
export function NewsletterAdmin({ toast }: { toast: (m: string) => void }) {
  const t = useT();
  const locale = useLocale();
  const [data, setData] = useState<Data | null>(null);
  const [week, setWeek] = useState<string | null>(null);
  const [draft, setDraft] = useState<Newsletter | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback((select?: string) => {
    api<Data>("/api/admin/newsletter").then((d) => {
      setData(d);
      const pick = d.newsletters.find((n) => n.week === select) ?? d.newsletters.find((n) => n.status === "DRAFT") ?? d.newsletters[0] ?? null;
      setWeek(pick?.week ?? null);
      setDraft(pick ? structuredClone(pick) : null);
      setDirty(false);
    }).catch((e) => toast((e as Error).message));
  }, [toast]);
  useEffect(() => { queueMicrotask(() => load()); }, [load]);

  const choose = (n: Newsletter) => {
    if (dirty && !window.confirm(t("Leave without saving your changes?"))) return;
    setWeek(n.week); setDraft(structuredClone(n)); setDirty(false);
  };
  const change = (fn: (d: Newsletter) => Newsletter) => { setDraft((d) => (d ? fn(d) : d)); setDirty(true); };
  const setItem = (i: number, patch: Partial<Item>) => change((d) => ({ ...d, items: d.items.map((it, k) => (k === i ? { ...it, ...patch } : it)) }));
  const move = (i: number, by: number) => change((d) => {
    const items = [...d.items];
    const j = i + by;
    if (j < 0 || j >= items.length) return d;
    [items[i], items[j]] = [items[j], items[i]];
    return { ...d, items };
  });

  /** Saves the draft as edited; the server refuses it if it changed since it was loaded. Returns the new version, or null. */
  const save = async (quiet = false): Promise<string | null> => {
    if (!draft) return null;
    try {
      const r = await send("/api/admin/newsletter", "PUT", { week: draft.week, updatedAt: draft.updatedAt, subject: draft.subject, intro: draft.intro, outro: draft.outro, items: draft.items });
      if (!quiet) toast(t("Saved"));
      load(draft.week);
      return r.updatedAt ?? null;
    } catch (e) { toast((e as Error).message); return null; }
  };
  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    try { await fn(); } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  };
  const prepare = (which: "previous" | "current") => act(async () => {
    const r = await send("/api/admin/newsletter/prepare", "POST", { which });
    load(r.week);
  });
  const test = () => act(async () => {
    if (!draft || (dirty && !(await save(true)))) return;
    const r = await send("/api/admin/newsletter/test", "POST", { week: draft.week });
    toast(t("Test sent to {email}", { email: r.to ?? "" }));
  });
  const sendAll = () => act(async () => {
    if (!draft || !data) return;
    if (!window.confirm(t("Send “{subject}” to {n} members? This can't be undone.", { subject: draft.subject.trim(), n: data.audience }))) return;
    // What goes out is exactly what is on screen: saved now, or the version loaded (refused if the draft changed since).
    const version = dirty ? await save(true) : draft.updatedAt;
    if (!version) return;
    const r = await send("/api/admin/newsletter/send", "POST", { week: draft.week, updatedAt: version });
    toast(t("Sending to {n} members…", { n: r.recipients ?? 0 }));
    load(draft.week);
  });
  const skip = (undo: boolean) => act(async () => {
    if (!draft) return;
    if (!undo && !window.confirm(t("Skip the newsletter of {week}? Nothing will be sent for this week.", { week: draft.week }))) return;
    await send("/api/admin/newsletter/skip", "POST", { week: draft.week, undo, ...(undo ? {} : { updatedAt: draft.updatedAt }) });
    load(draft.week);
  });

  const day = (iso: string) => new Intl.DateTimeFormat(LOCALE_FORMAT_TAGS[locale], { day: "numeric", month: "short" }).format(new Date(iso));
  const period = (n: Newsletter) => `${day(n.periodStart)} – ${day(new Date(+new Date(n.periodEnd) - 1).toISOString())}`;
  const editable = draft?.status === "DRAFT";
  const ticked = draft?.items.filter((i) => i.include && i.title.trim()).length ?? 0;

  return (
    <section className="section">
      <h2>{t("Weekly newsletter")}</h2>
      <p className="sub">{t("Every Monday the newsletter of the past week is drafted on its own: features switched on, feature requests shipped, and what the weekly Claude job wrote from the changes deployed. You get an email at 10:00; nothing reaches the members until you send it.")}</p>
      {data && !data.enabled && <p className="note" role="status">{t("The “Weekly newsletter” feature is off: no draft is made on its own and sending is blocked. You can still prepare, edit and test one.")}</p>}
      <div className="row">
        <button className="btn btn-outline btn-sm" disabled={busy} onClick={() => void prepare("previous")}>{t("Prepare last week's")}</button>
        <button className="btn btn-outline btn-sm" disabled={busy} onClick={() => void prepare("current")}>{t("Prepare this week's")}</button>
      </div>
      {!data && <p className="note">{t("Loading…")}</p>}
      {data?.newsletters.length === 0 && <p className="note">{t("No newsletter yet.")}</p>}
      {data && data.newsletters.length > 0 && (
        <div className="filters">
          {data.newsletters.map((n) => (
            <button key={n.week} className={`fchip${week === n.week ? " on" : ""}`} onClick={() => choose(n)}>{n.week} · {t(STATUS_LABEL[n.status])}</button>
          ))}
        </div>
      )}
      {draft && (
        <>
          <p className="note">
            {t("Week of {period}", { period: period(draft) })} · {t(STATUS_LABEL[draft.status])}
            {draft.sentAt ? ` · ${new Intl.DateTimeFormat(LOCALE_FORMAT_TAGS[locale], { dateStyle: "medium", timeStyle: "short" }).format(new Date(draft.sentAt))}` : ""}
          </p>
          {editable && (
            <>
              <label className="inline-label bc-field">{t("Subject")}
                <input type="text" value={draft.subject} maxLength={200} onChange={(e) => change((d) => ({ ...d, subject: e.target.value }))} />
              </label>
              <label className="inline-label bc-field">{t("Introduction")}
                <textarea rows={4} value={draft.intro} maxLength={4000} onChange={(e) => change((d) => ({ ...d, intro: e.target.value }))} />
              </label>
              <p className="note">{t("Write {username} to greet each member by name. Untick an item to leave it out; what you change here is never overwritten by the automatic passes.")}</p>
              {draft.items.length === 0 && <p className="note">{t("No item yet: add one, or wait for the weekly Claude job.")}</p>}
              {draft.items.map((it, i) => (
                <div key={it.id ?? `new-${i}`} className="admin-row nl-item">
                  <div className="stack">
                    <div className="row">
                      <input type="checkbox" checked={it.include} onChange={(e) => setItem(i, { include: e.target.checked })} aria-label={t("Include in the newsletter")} />
                      <select value={it.kind} onChange={(e) => setItem(i, { kind: e.target.value as Kind })} aria-label={t("Section")}>
                        {KINDS.map(([k, label]) => <option key={k} value={k}>{t(label)}</option>)}
                      </select>
                      <span className="status draft">{t(SOURCE_LABEL[it.source])}</span>
                      {it.edited && <span className="status ok">{t("Edited")}</span>}
                    </div>
                    <input type="text" value={it.title} maxLength={200} placeholder={t("Title")} aria-label={t("Title")} onChange={(e) => setItem(i, { title: e.target.value })} />
                    <textarea rows={3} value={it.body} maxLength={2000} placeholder={t("What changes for the members")} aria-label={t("Text")} onChange={(e) => setItem(i, { body: e.target.value })} />
                    {it.note && <small>{it.note}</small>}
                  </div>
                  <div className="stack">
                    <button className="btn btn-outline btn-sm" disabled={i === 0} onClick={() => move(i, -1)} aria-label={t("Move up")}>↑</button>
                    <button className="btn btn-outline btn-sm" disabled={i === draft.items.length - 1} onClick={() => move(i, 1)} aria-label={t("Move down")}>↓</button>
                    <button className="btn btn-outline btn-sm" onClick={() => change((d) => ({ ...d, items: d.items.filter((_, k) => k !== i) }))} aria-label={t("Remove")}>✕</button>
                  </div>
                </div>
              ))}
              <div className="row">
                <button className="btn btn-outline btn-sm" onClick={() => change((d) => ({ ...d, items: [...d.items, { kind: "feature", title: "", body: "", include: true, source: "manual", ref: null, note: "", edited: true }] }))}>{t("Add an item")}</button>
              </div>
              <label className="inline-label bc-field">{t("Closing words")}
                <textarea rows={3} value={draft.outro} maxLength={4000} onChange={(e) => change((d) => ({ ...d, outro: e.target.value }))} />
              </label>
              <div className="row">
                <button className="btn btn-outline btn-sm" disabled={!dirty || busy} onClick={() => void act(async () => { await save(); })}>{t("Save")}</button>
                <button className="btn btn-outline btn-sm" disabled={busy || ticked === 0} onClick={() => void test()}>{t("Send me a test")}</button>
                <button className="btn btn-primary btn-sm" disabled={busy || ticked === 0 || !data?.enabled} onClick={() => void sendAll()}>
                  {t.plural(data?.audience ?? 0, { one: "Send to {n} member", other: "Send to {n} members" })}
                </button>
                <button className="btn btn-outline btn-sm" disabled={busy} onClick={() => void skip(false)}>{t("Skip this week")}</button>
              </div>
              {dirty && <p className="note">{t("Unsaved changes: the preview shows the last saved version.")}</p>}
            </>
          )}
          {draft.status === "SKIPPED" && (
            <div className="row"><button className="btn btn-outline btn-sm" disabled={busy} onClick={() => void skip(true)}>{t("Bring this draft back")}</button></div>
          )}
          <div className="bc-preview">
            <small>{t("Preview")}</small>
            <iframe title={t("Preview")} sandbox="" srcDoc={draft.html} />
          </div>
        </>
      )}
    </section>
  );
}
