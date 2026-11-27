"use client";

import { Fragment, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { useLocale, useT } from "@/i18n/provider";
import type { BetaSection } from "./beta";
import { useFlags } from "./flags";
import { HELP_PAGES, HELP_TEXT, type HelpGroup, type HelpMeta, type HelpTarget, type HelpText } from "./help-content";

const GROUPS: { id: HelpGroup; label: string }[] = [
  { id: "member", label: "Member side" },
  { id: "creator", label: "Creator side" },
  { id: "beta", label: "Beta" },
];
/** Beta pages lead to their own section of the beta space. */
const BETA_SECTION: Record<string, BetaSection> = { "feature-board": "features", quests: "quests" };

/** Renders `[[Label]]` as an on-screen label and `**text**` in bold. */
function rich(s: string): ReactNode {
  return s.split(/(\[\[.+?\]\]|\*\*.+?\*\*)/).map((part, i) =>
    part.startsWith("[[") ? <span key={i} className="ui-label">{part.slice(2, -2)}</span>
      : part.startsWith("**") ? <b key={i}>{part.slice(2, -2)}</b>
        : <Fragment key={i}>{part}</Fragment>);
}
const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

type Page = HelpMeta & { text: HelpText };

type GoTo = (target: HelpTarget, betaSection?: BetaSection) => void;

/**
 * The help guide: one page per feature, with how to use it step by step. Pages of switched-off features are hidden.
 * In the app, `onGo` leads to the feature's tab. Without it (the public /aide page), the open topic follows the URL hash
 * (/aide#trades) so a topic can be linked to.
 */
export function HelpView({ onGo, toTop = () => window.scrollTo({ top: 0 }), initialId = null }: { onGo?: GoTo; toTop?: () => void; initialId?: string | null }) {
  const t = useT();
  const locale = useLocale();
  const flags = useFlags();
  /** `initialId`: the page to open at once (« Learn more → » of an onboarding tip). */
  const [openId, setOpenId] = useState<string | null>(initialId);
  const [query, setQuery] = useState("");
  const pages: Page[] = useMemo(
    () => HELP_PAGES.filter((p) => !p.flags || p.flags.every((f) => flags[f])).map((p) => ({ ...p, text: HELP_TEXT[locale][p.id] })),
    [flags, locale],
  );
  const q = norm(query.trim());
  const matches = q ? pages.filter((p) => norm(`${p.text.title} ${p.text.keywords} ${p.text.card}`).includes(q)) : pages;
  const page = pages.find((p) => p.id === openId);
  const open = (id: string | null) => {
    setOpenId(id); toTop();
    if (!onGo) history.replaceState(null, "", id ? `#${id}` : window.location.pathname + window.location.search);
  };
  useEffect(() => {
    if (onGo) return;
    const fromHash = () => setOpenId(HELP_PAGES.some((p) => p.id === window.location.hash.slice(1)) ? window.location.hash.slice(1) : null);
    queueMicrotask(fromHash);
    window.addEventListener("hashchange", fromHash);
    return () => window.removeEventListener("hashchange", fromHash);
  }, [onGo]);

  const nav = (
    <nav className="help-nav" aria-label={t("Help topics")}>
      <input type="search" className="help-search" value={query} onChange={(e) => setQuery(e.target.value)}
        placeholder={t("Search: shards, trade, subscription…")} aria-label={t("Search the help guide")} />
      {GROUPS.map((g) => {
        const items = matches.filter((p) => p.group === g.id);
        if (!items.length) return null;
        return (
          <div key={g.id} className="help-grp">
            <h3>{t(g.label)}</h3>
            {items.map((p) => (
              <button key={p.id} type="button" className={`help-link${p.id === openId ? " on" : ""}`} onClick={() => open(p.id)}>
                <i className="help-dot" style={{ "--c": p.color } as CSSProperties} />{p.text.title}
              </button>
            ))}
          </div>
        );
      })}
      {!matches.length && <p className="note">{t("No topic matches.")}</p>}
    </nav>
  );

  return (
    <div className={`help${page ? " reading" : ""}`}>
      {nav}
      <div className="help-main">{page ? <HelpPage page={page} pages={pages} onOpen={open} onGo={onGo} /> : (
        <section className="section">
          <div className="eyebrow">{t("Help")}</div>
          <h1>{t("Everything you can do on OnlyCase")}</h1>
          <p className="sub">{t("Open cases, collect your favourite creators' photos, swap your duplicates, and publish your own collections. Pick a topic to see how, step by step.")}</p>
          <input type="search" className="help-search mobile-search" value={query} onChange={(e) => setQuery(e.target.value)}
            placeholder={t("Search: shards, trade, subscription…")} aria-label={t("Search the help guide")} />
          {GROUPS.map((g) => {
            const items = matches.filter((p) => p.group === g.id);
            if (!items.length) return null;
            return (
              <Fragment key={g.id}>
                <h2 className="help-h2">{t(g.label)}</h2>
                <div className="help-cards">
                  {items.map((p) => (
                    <button key={p.id} type="button" className="help-card" onClick={() => open(p.id)}>
                      <b><i className="help-dot" style={{ "--c": p.color } as CSSProperties} />{p.text.title}</b>
                      <span>{p.text.card}</span>
                    </button>
                  ))}
                </div>
              </Fragment>
            );
          })}
          {!matches.length && <p className="note">{t("No topic matches.")}</p>}
        </section>
      )}</div>
    </div>
  );
}

function HelpPage({ page, pages, onOpen, onGo }: { page: Page; pages: Page[]; onOpen: (id: string | null) => void; onGo?: GoTo }) {
  const t = useT();
  const flags = useFlags();
  const { text } = page;
  const i = pages.indexOf(page), prev = pages[i - 1], next = pages[i + 1];
  return (
    <article className="section help-page">
      <button type="button" className="auth-link" onClick={() => onOpen(null)}>{t("← All topics")}</button>
      <div className="eyebrow">{t(GROUPS.find((g) => g.id === page.group)!.label)}</div>
      <h1>{text.title}</h1>
      <p className="help-lede">{rich(text.lede)}</p>
      <div className="row">
        <span className="help-where">{t("Where:")} {rich(text.where)}</span>
        {page.target && onGo && <button type="button" className="btn btn-outline btn-sm" onClick={() => onGo(page.target!, BETA_SECTION[page.id])}>{t("Go there →")}</button>}
      </div>
      {text.sections.filter((s) => !s.flags || s.flags.every((f) => flags[f])).map((s) => (
        <Fragment key={s.h}>
          <h2 className="help-h2">{s.h}</h2>
          {s.steps && (
            <ol className="help-steps">
              {s.steps.map(([what, detail], k) => <li key={k}><div>{rich(what)}{detail && <span>{rich(detail)}</span>}</div></li>)}
            </ol>
          )}
          {s.after && <p className="note">{rich(s.after)}</p>}
          {s.facts && <ul className="help-facts">{s.facts.map((f, k) => <li key={k}>{rich(f)}</li>)}</ul>}
          {s.table && (
            <div className="table-wrap">
              <table>
                <thead><tr>{s.table.head.map((h) => <th key={h}>{h}</th>)}</tr></thead>
                <tbody>
                  {s.table.rows.map((r) => (
                    <tr key={r.cells[0]}>{r.cells.map((c, k) => <td key={k}>{k === 0 && <i className="help-dot" style={{ "--c": r.color } as CSSProperties} />}{c}</td>)}</tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Fragment>
      ))}
      {text.note && <p className="help-note">{rich(text.note)}</p>}
      <nav className="help-pager" aria-label={t("Neighbouring topics")}>
        {prev ? <button type="button" onClick={() => onOpen(prev.id)}><small>{t("← Previous")}</small><span>{prev.text.title}</span></button> : <span />}
        {next && <button type="button" className="next" onClick={() => onOpen(next.id)}><small>{t("Next →")}</small><span>{next.text.title}</span></button>}
      </nav>
    </article>
  );
}
