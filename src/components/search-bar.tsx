"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { useT } from "@/i18n/provider";
import { api, type CreatorSummary } from "./types";

/** Highlights the part of the text that matches the search. */
function Highlight({ text, q }: { text: string; q: string }) {
  const i = q ? text.toLowerCase().indexOf(q.toLowerCase()) : -1;
  if (i < 0) return <>{text}</>;
  return <>{text.slice(0, i)}<mark>{text.slice(i, i + q.length)}</mark>{text.slice(i + q.length)}</>;
}

/** Creator search bar: live suggestions, keyboard navigation (↑ ↓ Enter Esc). */
export function SearchBar({ onSelect }: { onSelect: (handle: string) => void }) {
  const t = useT();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<CreatorSummary[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const seq = useRef(0); // ignores stale responses when typing fast
  const listId = useId();

  const q = query.trim().replace(/^@/, "");

  useEffect(() => {
    const id = ++seq.current;
    if (!q) { queueMicrotask(() => { if (id === seq.current) { setResults(null); setLoading(false); setError(false); } }); return; }
    queueMicrotask(() => { if (id === seq.current) setLoading(true); });
    const t = setTimeout(async () => {
      try {
        const r = await api<{ creators: CreatorSummary[] }>(`/api/creators?q=${encodeURIComponent(q)}`);
        if (id === seq.current) { setResults(r.creators); setError(false); setActive(-1); }
      } catch { if (id === seq.current) { setResults(null); setError(true); } }
      finally { if (id === seq.current) setLoading(false); }
    }, 200);
    return () => clearTimeout(t);
  }, [q]);

  // Click outside: close the list.
  useEffect(() => {
    const close = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, []);

  function pick(c: CreatorSummary) {
    setOpen(false);
    setQuery("");
    input.current?.blur();
    onSelect(c.handle);
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    const n = results?.length ?? 0;
    if (e.key === "ArrowDown" && n) { e.preventDefault(); setOpen(true); setActive((a) => (a + 1) % n); }
    else if (e.key === "ArrowUp" && n) { e.preventDefault(); setOpen(true); setActive((a) => (a <= 0 ? n - 1 : a - 1)); }
    else if (e.key === "Enter" && results) { e.preventDefault(); const c = results[active >= 0 ? active : 0]; if (c) pick(c); }
    else if (e.key === "Escape") { if (open) setOpen(false); else setQuery(""); }
  }

  const showPanel = open && !!q;

  return (
    <div className="sb" ref={box}>
      <div className="sb-field">
        <svg className="sb-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-5-5" /></svg>
        <input
          ref={input} type="text" role="combobox" autoComplete="off" spellCheck={false} enterKeyHint="search"
          placeholder={t("Search for a creator or a @username")} aria-label={t("Search for a creator")}
          aria-expanded={showPanel} aria-controls={listId} aria-autocomplete="list"
          aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
          value={query} onFocus={() => setOpen(true)} onKeyDown={onKeyDown}
          onChange={(e) => { setQuery(e.target.value); setOpen(true); }}
        />
        {loading && <span className="sb-spin" role="status" aria-label={t("Searching")} />}
        {query && (
          <button className="sb-clear" aria-label={t("Clear search")} onClick={() => { setQuery(""); input.current?.focus(); }}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
          </button>
        )}
      </div>

      {showPanel && (
        <ul className="sb-panel" id={listId} role="listbox" aria-label={t("Creators")}>
          {error && <li className="sb-empty" role="presentation">{t("Search failed. Please try again.")}</li>}
          {!error && results?.length === 0 && !loading && <li className="sb-empty" role="presentation">{t("No creator matches “{q}”.", { q })}</li>}
          {!error && results?.map((c, i) => (
            <li
              key={c.handle} id={`${listId}-${i}`} role="option" aria-selected={i === active} className={`sb-item${i === active ? " active" : ""}`}
              onPointerDown={(e) => e.preventDefault()} onClick={() => pick(c)} onPointerEnter={() => setActive(i)}
            >
              <span className="avatar sm">{c.displayName.slice(0, 2).toUpperCase()}</span>
              <span className="sb-name">
                <b><Highlight text={c.displayName} q={q} />{c.verified && <i className="vbadge" title={t("Identity verified")}>✓</i>}</b>
                <small>@<Highlight text={c.handle} q={q} /></small>
              </span>
              <small className="sb-meta">{t("{n} series", { n: c.seriesCount })}</small>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
