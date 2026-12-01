"use client";

import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useLocale, useT } from "@/i18n/provider";
import { api, eur, type HistoryItem } from "./types";

const PAGE_SIZE = 10;

/** Value that follows `value` after `ms` without change: avoids one request per keystroke while typing a search. */
function useDebounced<T>(value: T, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => { const id = setTimeout(() => setV(value), ms); return () => clearTimeout(id); }, [value, ms]);
  return v;
}

/**
 * Fetches one page of a server-side list. Any change of the filters goes back to page 1; a late answer to an old query never
 * overwrites a newer one.
 */
function usePagedList<T>(url: string, params: Record<string, string>, key: "openings" | "invoices", onError: (m: string) => void) {
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{ items: T[]; total: number } | null>(null);
  const [loading, setLoading] = useState(true);
  const sig = JSON.stringify(params);
  const [lastSig, setLastSig] = useState(sig);
  if (sig !== lastSig) { setLastSig(sig); setPage(1); }
  const seq = useRef(0);
  const errRef = useRef(onError);
  useEffect(() => { errRef.current = onError; });
  useEffect(() => {
    const id = ++seq.current;
    const qs = new URLSearchParams({ ...JSON.parse(sig), page: String(page), pageSize: String(PAGE_SIZE) });
    queueMicrotask(() => setLoading(true));
    api<Record<string, unknown>>(`${url}?${qs}`)
      .then((r) => { if (id === seq.current) setData({ items: r[key] as T[], total: r.total as number }); })
      .catch((e) => { if (id === seq.current) errRef.current((e as Error).message); })
      .finally(() => { if (id === seq.current) setLoading(false); });
  }, [url, sig, page, key]);
  const pages = Math.max(1, Math.ceil((data?.total ?? 0) / PAGE_SIZE));
  return { items: data?.items ?? [], total: data?.total ?? 0, page: Math.min(page, pages), pages, setPage, loading, ready: data !== null };
}

/** Page numbers to show: first, last, and a window around the current page, with "…" for the gaps. */
function pageList(page: number, pages: number): (number | "gap")[] {
  const keep = new Set([1, pages, page - 1, page, page + 1].filter((n) => n >= 1 && n <= pages));
  const out: (number | "gap")[] = [];
  let prev = 0;
  for (const n of [...keep].sort((x, y) => x - y)) {
    if (n - prev > 1) out.push("gap");
    out.push(n);
    prev = n;
  }
  return out;
}

function Pager({ page, pages, total, loading, onPage }: { page: number; pages: number; total: number; loading: boolean; onPage: (p: number) => void }) {
  const t = useT();
  if (total === 0) return null;
  const from = (page - 1) * PAGE_SIZE + 1;
  const to = Math.min(total, page * PAGE_SIZE);
  return (
    <nav className="pager" aria-label={t("Pagination")} aria-busy={loading}>
      <span className="pager-count">{t("{from}–{to} of {total}", { from, to, total })}</span>
      {pages > 1 && (
        <div className="pager-pages">
          <button type="button" className="pg" disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label={t("Previous page")}>‹</button>
          {pageList(page, pages).map((n, i) => n === "gap"
            ? <span key={`g${i}`} className="pg-gap" aria-hidden>…</span>
            : <button key={n} type="button" className={`pg${n === page ? " on" : ""}`} aria-current={n === page ? "page" : undefined} onClick={() => onPage(n)}>{n}</button>)}
          <button type="button" className="pg" disabled={page >= pages} onClick={() => onPage(page + 1)} aria-label={t("Next page")}>›</button>
        </div>
      )}
    </nav>
  );
}

/** Search box, collapsible filter panel, sort toggle and the chips of the filters currently applied. */
function Toolbar({ q, onQ, placeholder, order, onOrder, chips, onReset, children }: {
  q: string; onQ: (v: string) => void; placeholder: string; order: "asc" | "desc"; onOrder: (o: "asc" | "desc") => void;
  chips: { label: string; clear: () => void }[]; onReset: () => void; children: ReactNode;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <div className="lt">
      <div className="lt-bar">
        <div className="lt-search">
          <svg className="i" viewBox="0 0 24 24" aria-hidden><path d="M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4" /></svg>
          <input type="search" value={q} onChange={(e) => onQ(e.target.value)} placeholder={placeholder} aria-label={t("Search")} />
          {q && <button type="button" className="lt-clear" onClick={() => onQ("")} aria-label={t("Clear")}>×</button>}
        </div>
        <button type="button" className={`lt-btn${open || chips.length ? " on" : ""}`} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          <svg className="i" viewBox="0 0 24 24" aria-hidden><path d="M4 6h16M7 12h10M10 18h4" /></svg>{t("Filters")}{chips.length > 0 && <em>{chips.length}</em>}
        </button>
        <button type="button" className="lt-btn" onClick={() => onOrder(order === "desc" ? "asc" : "desc")} aria-label={t("Sort order")}>
          <svg className="i" viewBox="0 0 24 24" aria-hidden><path d={order === "desc" ? "M12 5v14M6 13l6 6 6-6" : "M12 19V5M6 11l6-6 6 6"} /></svg>
          <span className="lt-btn-txt">{order === "desc" ? t("Newest first") : t("Oldest first")}</span>
        </button>
      </div>
      {open && <div className="lt-panel">{children}</div>}
      {chips.length > 0 && (
        <div className="lt-chips">
          {chips.map((c) => <button key={c.label} type="button" className="lt-chip" onClick={c.clear} aria-label={`${t("Remove filter")}: ${c.label}`}>{c.label} <span aria-hidden>×</span></button>)}
          <button type="button" className="lt-reset" onClick={onReset}>{t("Reset")}</button>
        </div>
      )}
    </div>
  );
}

function DateRange({ from, to, onFrom, onTo }: { from: string; to: string; onFrom: (v: string) => void; onTo: (v: string) => void }) {
  const t = useT();
  return (
    <div className="lt-field">
      <span>{t("Period")}</span>
      <div className="lt-pair">
        <input type="date" value={from} max={to || undefined} onChange={(e) => onFrom(e.target.value)} aria-label={t("From")} />
        <i aria-hidden>→</i>
        <input type="date" value={to} min={from || undefined} onChange={(e) => onTo(e.target.value)} aria-label={t("To")} />
      </div>
    </div>
  );
}

function Skeleton() {
  return <div className="lt-skel" aria-hidden><i /><i /><i /></div>;
}

function Empty({ filtered, text, onReset }: { filtered: boolean; text: string; onReset: () => void }) {
  const t = useT();
  return (
    <div className="lt-empty">
      <p>{text}</p>
      {filtered && <button type="button" className="btn btn-outline btn-sm" onClick={onReset}>{t("Reset filters")}</button>}
    </div>
  );
}

export function HistorySection({ toast }: { toast: (m: string) => void }) {
  const t = useT();
  const locale = useLocale();
  const dateFmt = useMemo(() => new Intl.DateTimeFormat(locale, { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }), [locale]);
  const dayFmt = useMemo(() => new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" }), [locale]);
  const [q, setQ] = useState("");
  const [onlyNew, setOnlyNew] = useState(false);
  const [bundle, setBundle] = useState(false);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [order, setOrder] = useState<"desc" | "asc">("desc");
  const dq = useDebounced(q.trim());
  const params = useMemo(() => ({ q: dq, from, to, order, ...(onlyNew && { onlyNew: "1" }), ...(bundle && { bundle: "1" }) }), [dq, from, to, order, onlyNew, bundle]);
  const list = usePagedList<HistoryItem & { caseName: string }>("/api/me/history", params, "openings", toast);
  const filtered = !!(dq || from || to || onlyNew || bundle);
  const reset = () => { setQ(""); setFrom(""); setTo(""); setOnlyNew(false); setBundle(false); };
  const chips = [
    ...(onlyNew ? [{ label: t("New photos only"), clear: () => setOnlyNew(false) }] : []),
    ...(bundle ? [{ label: "×10", clear: () => setBundle(false) }] : []),
    ...(from || to ? [{ label: `${from ? dayFmt.format(new Date(from)) : "…"} → ${to ? dayFmt.format(new Date(to)) : "…"}`, clear: () => { setFrom(""); setTo(""); } }] : []),
  ];

  return (
    <section className="section" id="history">
      <div className="lt-head"><h2>{t("History")}</h2>{list.ready && <span className="lt-total">{list.total}</span>}</div>
      <Toolbar q={q} onQ={setQ} placeholder={t("Search a photo, #number, collection…")} order={order} onOrder={setOrder} chips={chips} onReset={reset}>
        <DateRange from={from} to={to} onFrom={setFrom} onTo={setTo} />
        <div className="lt-field">
          <span>{t("Show")}</span>
          <div className="filters">
            <button type="button" className={`fchip${onlyNew ? " on" : ""}`} aria-pressed={onlyNew} onClick={() => setOnlyNew((v) => !v)}>{t("New photos only")}</button>
            <button type="button" className={`fchip${bundle ? " on" : ""}`} aria-pressed={bundle} onClick={() => setBundle((v) => !v)}>×10</button>
          </div>
        </div>
      </Toolbar>
      {!list.ready ? <Skeleton /> : list.total === 0 ? (
        <Empty filtered={filtered} text={filtered ? t("No opening matches these filters.") : t("No openings yet.")} onReset={reset} />
      ) : (
        <ul className="lt-list" style={{ opacity: list.loading ? 0.55 : 1 }}>
          {list.items.map((h) => (
            <li key={h.id} style={{ "--c": h.rarity.color } as CSSProperties}>
              <i className="lt-dot" />
              <div className="lt-main">
                <b><span className="lt-num">#{h.photo.number}</span> {h.photo.title}</b>
                <small>{h.rarity.label}{h.bundle === 10 ? " · ×10" : ""} · {h.caseName}</small>
              </div>
              <div className="lt-side">
                <span className={`pill ${h.isNew ? "new" : "dup"}`}>{h.isNew ? t("NEW") : h.shardsGained > 0 ? `+${h.shardsGained} ✦` : t("Duplicate photo") /* drawn under shardsOnDecraftOnly: nothing credited */}</span>
                {h.foil && <span className="foil-tag">{t("Foil")}</span>}
                <time>{dateFmt.format(new Date(h.at))}</time>
              </div>
            </li>
          ))}
        </ul>
      )}
      <Pager page={list.page} pages={list.pages} total={list.total} loading={list.loading} onPage={list.setPage} />
    </section>
  );
}

type InvoiceRow = { id: string; number: string; issuedAt: string; totalCents: number; description: string };

export function InvoicesSection({ toast }: { toast: (m: string) => void }) {
  const t = useT();
  const locale = useLocale();
  const dateFmt = useMemo(() => new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" }), [locale]);
  const [q, setQ] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [min, setMin] = useState("");
  const [max, setMax] = useState("");
  const [order, setOrder] = useState<"desc" | "asc">("desc");
  const dq = useDebounced(q.trim());
  const dmin = useDebounced(min);
  const dmax = useDebounced(max);
  const params = useMemo(() => ({ q: dq, from, to, min: dmin, max: dmax, order }), [dq, from, to, dmin, dmax, order]);
  const list = usePagedList<InvoiceRow>("/api/me/invoices", params, "invoices", toast);
  const filtered = !!(dq || from || to || dmin || dmax);
  const reset = () => { setQ(""); setFrom(""); setTo(""); setMin(""); setMax(""); };
  const chips = [
    ...(from || to ? [{ label: `${from ? dateFmt.format(new Date(from)) : "…"} → ${to ? dateFmt.format(new Date(to)) : "…"}`, clear: () => { setFrom(""); setTo(""); } }] : []),
    ...(min || max ? [{ label: `${min || "0"} € → ${max ? `${max} €` : "…"}`, clear: () => { setMin(""); setMax(""); } }] : []),
  ];

  return (
    <section className="section" id="invoices">
      <div className="lt-head"><h2>{t("My invoices")}</h2>{list.ready && <span className="lt-total">{list.total}</span>}</div>
      <Toolbar q={q} onQ={setQ} placeholder={t("Search a number, a collection…")} order={order} onOrder={setOrder} chips={chips} onReset={reset}>
        <DateRange from={from} to={to} onFrom={setFrom} onTo={setTo} />
        <div className="lt-field">
          <span>{t("Amount")}</span>
          <div className="lt-pair">
            <input type="number" inputMode="decimal" min={0} value={min} onChange={(e) => setMin(e.target.value)} placeholder={t("Min €")} aria-label={t("Min €")} />
            <i aria-hidden>→</i>
            <input type="number" inputMode="decimal" min={0} value={max} onChange={(e) => setMax(e.target.value)} placeholder={t("Max €")} aria-label={t("Max €")} />
          </div>
        </div>
      </Toolbar>
      {!list.ready ? <Skeleton /> : list.total === 0 ? (
        <Empty filtered={filtered} text={filtered ? t("No invoice matches these filters.") : t("No invoice yet: one is issued for each paid purchase.")} onReset={reset} />
      ) : (
        <ul className="lt-list inv" style={{ opacity: list.loading ? 0.55 : 1 }}>
          {list.items.map((inv) => (
            <li key={inv.id}>
              <div className="lt-main">
                <b>{inv.number}</b>
                <small>{inv.description} · {dateFmt.format(new Date(inv.issuedAt))}</small>
              </div>
              <div className="lt-side">
                <b className="lt-amount">{eur(inv.totalCents)}</b>
                <a className="btn btn-outline btn-sm" href={`/api/me/invoices/${inv.id}`} target="_blank" rel="noreferrer">{t("View")}</a>
                <a className="btn btn-outline btn-sm" href={`/api/me/invoices/${inv.id}?download=1`} download>{t("Download")}</a>
              </div>
            </li>
          ))}
        </ul>
      )}
      <Pager page={list.page} pages={list.pages} total={list.total} loading={list.loading} onPage={list.setPage} />
    </section>
  );
}
