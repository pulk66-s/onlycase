"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useT } from "@/i18n/provider";
import { Sheet } from "./collection";
import { eur, type SearchSort } from "./types";

/** « 5 € » rather than « 5,00 € » when the amount is whole (filter chips). */
const euros = (cents: number) => (cents % 100 === 0 ? eur(cents).replace(/[.,]00(?=\D*$)/, "") : eur(cents));

/** The Explorer's filters (all of them read data that already exists, see src/server/search.ts). Prices are typed in euros. */
export type Filters = {
  type: "all" | "creators" | "series" | "cases";
  min: string; max: string;
  isNew: boolean;
  collection: "" | "started" | "not_started" | "complete";
  subscribed: boolean;
  craftable: boolean;
  /** Empty: the tab's default (relevance, or « recently added » in Favoris). */
  sort: "" | SearchSort;
};
export type Mode = "all" | "favourites";
export const NO_FILTERS: Filters = { type: "all", min: "", max: "", isNew: false, collection: "", subscribed: false, craftable: false, sort: "" };

/** « 4,5 » or « 4.50 » € → 450 cents; anything else → null. */
export const toCents = (s: string) => {
  const n = Number(s.trim().replace(",", "."));
  return s.trim() && Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : null;
};

export function searchQueryOf(q: string, f: Filters, mode: Mode) {
  const p = new URLSearchParams();
  if (q.trim()) p.set("q", q.trim());
  if (mode === "favourites") p.set("favourites", "1");
  else if (f.type !== "all") p.set("type", f.type);
  const min = toCents(f.min), max = toCents(f.max);
  if (min !== null) p.set("minCents", String(min));
  if (max !== null) p.set("maxCents", String(max));
  if (f.isNew) p.set("new", "1");
  if (f.collection) p.set("collection", f.collection);
  if (f.subscribed) p.set("subscribed", "1");
  if (f.craftable) p.set("craftable", "1");
  if (f.sort) p.set("sort", f.sort);
  return p.toString();
}

export const defaultSort = (mode: Mode): SearchSort => (mode === "favourites" ? "recent" : "relevance");

function useLabels() {
  const t = useT();
  return {
    types: [["all", t("Everything")], ["creators", t("Creators")], ["series", t("Collections")], ["cases", t("Cases")]] as [Filters["type"], string][],
    collections: [["", t("All")], ["started", t("In progress")], ["not_started", t("Not started")], ["complete", t("Complete")]] as [Filters["collection"], string][],
    sorts: (mode: Mode) => [
      ...(mode === "favourites" ? [["recent", t("Recently added")]] : []),
      ["relevance", t("Relevance")], ["newest", t("Newest")], ["price_asc", t("Price: low to high")], ["price_desc", t("Price: high to low")], ["name", t("Name A → Z")],
    ] as [SearchSort, string][],
    price: (f: Filters) => {
      const min = toCents(f.min), max = toCents(f.max);
      if (min !== null && max !== null) return t("{min} to {max}", { min: euros(min), max: euros(max) });
      if (max !== null) return t("up to {price}", { price: euros(max) });
      if (min !== null) return t("from {price}", { price: euros(min) });
      return null;
    },
  };
}

/** The filters in use, each with a way to take it off (chips of the phone and of the no-result state). */
export function useActiveFilters(f: Filters, mode: Mode, set: (patch: Partial<Filters>) => void) {
  const t = useT();
  const l = useLabels();
  const out: { key: string; label: string; clear: () => void }[] = [];
  if (mode === "all" && f.type !== "all") out.push({ key: "type", label: `${t("Type:")} ${l.types.find((x) => x[0] === f.type)?.[1]}`, clear: () => set({ type: "all" }) });
  const price = l.price(f);
  if (price) out.push({ key: "price", label: `${t("Price:")} ${price}`, clear: () => set({ min: "", max: "" }) });
  if (f.collection) out.push({ key: "collection", label: `${t("My collection:")} ${l.collections.find((x) => x[0] === f.collection)?.[1].toLowerCase()}`, clear: () => set({ collection: "" }) });
  if (f.subscribed) out.push({ key: "subscribed", label: t("My subscriptions"), clear: () => set({ subscribed: false }) });
  if (f.isNew) out.push({ key: "new", label: t("New drops"), clear: () => set({ isNew: false }) });
  if (f.craftable) out.push({ key: "craftable", label: t("Craftable with your shards"), clear: () => set({ craftable: false }) });
  return out;
}

export function useSortLabel() {
  const l = useLabels();
  return (mode: Mode, sort: SearchSort) => l.sorts(mode).find((s) => s[0] === sort)?.[1] ?? "";
}

const Chevron = () => <svg className="xchev" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>;
const Cross = () => <svg className="xchev" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>;

/** A filter chip that opens a small panel under it; closes on a click outside or Escape. */
function Pop({ label, value, on, children }: { label: string; value?: string | null; on: boolean; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", key); };
  }, [open]);
  return (
    <div className="xpop" ref={ref}>
      <button type="button" className={`xchip${on ? " on" : ""}`} aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen((o) => !o)}>
        <span className="xchip-k">{label}</span>{value && <span>{value}</span>}<Chevron />
      </button>
      {open && <div className="xpop-panel" role="dialog" aria-label={label}>{children(() => setOpen(false))}</div>}
    </div>
  );
}

/** One choice out of a few, as pills (`role=radio`). */
function Choice<V extends string>({ label, value, options, onChange, vertical = false }: { label: string; value: V; options: [V, string][]; onChange: (v: V) => void; vertical?: boolean }) {
  return (
    <div className={`xchoice${vertical ? " col" : ""}`} role="radiogroup" aria-label={label}>
      {options.map(([v, text]) => (
        <button key={v} type="button" role="radio" aria-checked={value === v} className={value === v ? "on" : undefined} onClick={() => onChange(v)}>{text}</button>
      ))}
    </div>
  );
}

function PriceInputs({ f, set }: { f: Filters; set: (patch: Partial<Filters>) => void }) {
  const t = useT();
  const field = (key: "min" | "max", label: string) => (
    <label className="xprice-f">
      <span>{label}</span>
      <span className="xprice-in"><input inputMode="decimal" value={f[key]} placeholder={key === "min" ? "0" : ""} aria-label={`${t("Price of a case")} · ${label}`}
        onChange={(e) => set({ [key]: e.target.value.replace(/[^0-9.,]/g, "").slice(0, 8) })} /><i>€</i></span>
    </label>
  );
  return <div className="xprice">{field("min", t("Min"))}{field("max", t("Max"))}</div>;
}

/** Computer: the row of filter chips. */
export function FilterBar({ f, set, mode }: { f: Filters; set: (patch: Partial<Filters>) => void; mode: Mode }) {
  const t = useT();
  const l = useLabels();
  const toggle = (key: "subscribed" | "isNew" | "craftable", label: string) => (
    <button type="button" className={`xchip${f[key] ? " on" : ""}`} aria-pressed={f[key]} onClick={() => set({ [key]: !f[key] })}>{label}</button>
  );
  return (
    <div className="xfilters" role="group" aria-label={t("Filters")}>
      {mode === "all" && (
        <Pop label={t("Type:")} value={l.types.find((x) => x[0] === f.type)?.[1]} on={f.type !== "all"}>
          {(close) => <Choice vertical label={t("Type")} value={f.type} options={l.types} onChange={(type) => { set({ type }); close(); }} />}
        </Pop>
      )}
      <Pop label={l.price(f) ? t("Price:") : t("Price")} value={l.price(f)} on={!!l.price(f)}>
        {() => <><b className="xpop-h">{t("Price of a case")}</b><PriceInputs f={f} set={set} /></>}
      </Pop>
      <Pop label={f.collection ? t("My collection:") : t("My collection")} value={f.collection ? l.collections.find((x) => x[0] === f.collection)?.[1].toLowerCase() : null} on={!!f.collection}>
        {(close) => <Choice vertical label={t("My collection")} value={f.collection} options={l.collections} onChange={(collection) => { set({ collection }); close(); }} />}
      </Pop>
      {toggle("subscribed", t("My subscriptions"))}
      {toggle("isNew", t("New drops"))}
      {toggle("craftable", t("Craftable with your shards"))}
    </div>
  );
}

/** « Trier par : … » (a native select, styled). */
export function SortSelect({ mode, sort, onChange }: { mode: Mode; sort: SearchSort; onChange: (s: SearchSort) => void }) {
  const t = useT();
  const l = useLabels();
  return (
    <label className="xsort">
      <span>{t("Sort by:")}</span>
      <select value={sort} onChange={(e) => onChange(e.target.value as SearchSort)}>
        {l.sorts(mode).map(([v, text]) => <option key={v} value={v}>{text}</option>)}
      </select>
      <Chevron />
    </label>
  );
}

/** Chips of the filters in use, each with its ✕. */
export function ActiveChips({ chips, className = "" }: { chips: { key: string; label: string; clear: () => void }[]; className?: string }) {
  const t = useT();
  return (
    <>
      {chips.map((c) => (
        <button key={c.key} type="button" className={`xchip on xchip-x ${className}`} onClick={c.clear} aria-label={t("Remove the filter {name}", { name: c.label })}>
          <span>{c.label}</span><Cross />
        </button>
      ))}
    </>
  );
}

/** Phone: every filter and the sort in a sheet. Changes apply at once; the button shows how many results they give. */
export function FilterSheet({ f, set, mode, results, onReset, onClose }: {
  f: Filters; set: (patch: Partial<Filters>) => void; mode: Mode; results: number | null; onReset: () => void; onClose: () => void;
}) {
  const t = useT();
  const l = useLabels();
  const sw = (key: "subscribed" | "isNew" | "craftable", title: string, sub: string) => (
    <label className="xsw">
      <span><b>{title}</b><small>{sub}</small></span>
      <span className="switch"><input type="checkbox" role="switch" checked={f[key]} onChange={(e) => set({ [key]: e.target.checked })} /><i aria-hidden /></span>
    </label>
  );
  return (
    <Sheet label={t("Filters")} onClose={onClose}>
      <div className="xsheet">
        {mode === "all" && <section><h3>{t("Type")}</h3><Choice label={t("Type")} value={f.type} options={l.types} onChange={(type) => set({ type })} /></section>}
        <section><h3>{t("Price of a case")}</h3><PriceInputs f={f} set={set} /></section>
        <section><h3>{t("My collection")}</h3><Choice label={t("My collection")} value={f.collection} options={l.collections} onChange={(collection) => set({ collection })} /></section>
        <section>
          <h3>{t("Only show")}</h3>
          {sw("subscribed", t("My subscriptions"), t("Creators you subscribe to"))}
          {sw("isNew", t("New drops"), t("Put on sale in the last 30 days"))}
          {sw("craftable", t("Craftable with your shards"), t("You have enough shards in the series"))}
        </section>
        <section><h3>{t("Sort by")}</h3><Choice label={t("Sort by")} value={f.sort || defaultSort(mode)} options={l.sorts(mode)} onChange={(sort) => set({ sort })} /></section>
      </div>
      <div className="xsheet-foot">
        <button type="button" className="btn btn-outline" onClick={onReset}>{t("Reset")}</button>
        <button type="button" className="btn btn-primary" onClick={onClose}>
          {results === null ? t("See the results") : results === 1 ? t("See {n} result", { n: results }) : t("See {n} results", { n: results })}
        </button>
      </div>
    </Sheet>
  );
}
