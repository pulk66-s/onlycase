"use client";

import { useEffect, useState } from "react";
import { useT } from "@/i18n/provider";
import type { TFunction } from "@/i18n/translate";
import { DECISION_LABEL } from "./dsa-admin";
import { noticeReasonLabel } from "./report";
import { api } from "./types";

/**
 * DSA transparency report (art. 15 and 24, src/server/dsa-transparency.ts): counts and durations of a period, small counts
 * shown as "<5", downloadable as JSON for publication.
 */
type Cell = number | "<5";
type Breakdown = Record<string, Cell>;
type Report = {
  period: { from: string; to: string }; generatedAt: string; smallCountFloor: number;
  notices: { received: Cell; byCategory: Breakdown; bySource: Breakdown; authorityOrders: number };
  noticeDecisions: { total: Cell; byType: Breakdown; byGround: Breakdown; medianHours: number | null; p90Hours: number | null };
  ownInitiative: { total: Cell; byType: Breakdown; statementsOfReasons: { total: Cell; byType: Breakdown; byGround: Breakdown } };
  complaints: { received: Cell; byComplainant: Breakdown; stillOpen: Cell; decided: Cell; outcomes: Breakdown; medianHours: number | null };
  accountSuspensions: { total: Cell; ON_NOTICES: Cell; OWN_INITIATIVE: Cell };
  automatedMeans: { contentAnalysis: string; automatedHiding: string; automaticHides: Cell; decisionAfterReview: string };
};

const LABEL: Record<string, string> = {
  INDIVIDUALS: "Individuals", TRUSTED_FLAGGERS: "Trusted flaggers", AUTHORITIES: "Authorities",
  ILLEGAL: "Illegal content", TERMS: "Breach of our terms", NONE: "No action (no ground)",
  HIDE_PHOTO: "Photos hidden by a moderator", AUTOMATIC_HIDE_PHOTO: "Photos hidden automatically, pending review", SUSPEND_SERIES: "Collections suspended",
  BAN_USER: "Accounts suspended", REJECT_PHOTO: "Added photos refused at review", REJECT_SERIES: "Collections sent back at review", MESSAGE_REPORT_ACTIONED: "Message reports acted on",
  PERSON_AFFECTED: "By the person affected", NOTIFIER: "By the notifier",
  MAINTAINED: "Decision maintained", REVERSED: "Decision reversed", PARTIALLY_REVERSED: "Partly reversed",
  ON_NOTICES: "After a notice", OWN_INITIATIVE: "On our own initiative",
};
const label = (t: TFunction, k: string) => (k in DECISION_LABEL ? t(DECISION_LABEL[k as keyof typeof DECISION_LABEL]) : LABEL[k] ? t(LABEL[k]) : noticeReasonLabel(k, t));
const hours = (t: TFunction, h: number | null) => (h === null ? t("not shown (fewer than 5)") : t("{n} h", { n: h }));

const isoDay = (d: Date) => d.toISOString().slice(0, 10);
function presets(now = new Date()) {
  const y = now.getUTCFullYear();
  return { previousYear: { from: `${y - 1}-01-01`, to: `${y - 1}-12-31` }, yearToDate: { from: `${y}-01-01`, to: isoDay(now) } };
}

function Rows({ title, data }: { title: string; data: Breakdown }) {
  const t = useT();
  return (
    <div className="section">
      <h3>{title}</h3>
      <ul className="dash-list">
        {Object.entries(data).map(([k, v]) => <li key={k}><span>{label(t, k)}</span><b>{v}</b></li>)}
      </ul>
    </div>
  );
}

export function TransparencyReport() {
  const t = useT();
  const p = presets();
  const [period, setPeriod] = useState(p.previousYear);
  const [draft, setDraft] = useState(p.previousYear);
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<Report>(`/api/admin/transparency?from=${period.from}&to=${period.to}`)
      .then((r) => { setReport(r); setError(null); })
      .catch((e) => { setReport(null); setError((e as Error).message); });
  }, [period]);
  const pick = (x: { from: string; to: string }) => { setDraft(x); setPeriod(x); };
  const download = () => {
    if (!report) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: "application/json" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: `onlycase-dsa-transparency-${report.period.from}_${report.period.to}.json` });
    a.click();
    URL.revokeObjectURL(url);
  };
  const same = (x: { from: string; to: string }) => x.from === period.from && x.to === period.to;
  const r = report;
  return (
    <>
      <section className="section">
        <h3>{t("Transparency report (DSA art. 15 and 24)")}</h3>
        <p className="note">{t("Counts and durations only, no personal data. Counts from 1 to 4 are shown as “<5”, with one more cell hidden when a single one could be worked out from the total.")}</p>
        <div className="filters">
          <button className={`fchip${same(p.previousYear) ? " on" : ""}`} onClick={() => pick(p.previousYear)}>{t("Year {year}", { year: p.previousYear.from.slice(0, 4) })}</button>
          <button className={`fchip${same(p.yearToDate) ? " on" : ""}`} onClick={() => pick(p.yearToDate)}>{t("{year} to date", { year: p.yearToDate.from.slice(0, 4) })}</button>
        </div>
        <div className="transparency-period">
          <label className="inline-label">{t("From")} <input type="date" value={draft.from} onChange={(e) => setDraft({ ...draft, from: e.target.value })} /></label>
          <label className="inline-label">{t("To")} <input type="date" value={draft.to} onChange={(e) => setDraft({ ...draft, to: e.target.value })} /></label>
          <button className="btn btn-outline btn-sm" disabled={!draft.from || !draft.to || same(draft)} onClick={() => setPeriod(draft)}>{t("Show")}</button>
          <button className="btn btn-primary btn-sm" disabled={!r} onClick={download}>{t("Download (JSON)")}</button>
        </div>
        {error && <p className="note error">{error}</p>}
      </section>
      {!r ? (!error && <p className="section note">{t("Loading…")}</p>) : (
        <>
          <section className="section">
            <p className="note">{t("From {from} to {to}, both included (UTC).", { from: r.period.from, to: r.period.to })}</p>
            <div className="kpis">
              <div className="kpi"><b>{r.notices.received}</b><span>{t("notices received")}</span></div>
              <div className="kpi"><b>{r.noticeDecisions.total}</b><span>{t("decisions on notices")}</span></div>
              <div className="kpi"><b>{hours(t, r.noticeDecisions.medianHours)}</b><span>{t("median time to decide")}</span></div>
              <div className="kpi"><b>{hours(t, r.noticeDecisions.p90Hours)}</b><span>{t("time to decide, 90th percentile")}</span></div>
              <div className="kpi"><b>{r.ownInitiative.total}</b><span>{t("actions on our own initiative")}</span></div>
              <div className="kpi"><b>{r.complaints.received}</b><span>{t("complaints received")}</span></div>
              <div className="kpi"><b>{r.accountSuspensions.total}</b><span>{t("account suspensions")}</span></div>
            </div>
          </section>
          <div className="dash-grid">
            <Rows title={t("Notices by category")} data={r.notices.byCategory} />
            <Rows title={t("Notices by source")} data={{ ...r.notices.bySource }} />
            <Rows title={t("Decisions on notices, by type")} data={r.noticeDecisions.byType} />
            <Rows title={t("Decisions on notices, by ground")} data={r.noticeDecisions.byGround} />
            <Rows title={t("Moderation on our own initiative")} data={r.ownInitiative.byType} />
            <Rows title={t("Statements of reasons on our own initiative")} data={{ ...r.ownInitiative.statementsOfReasons.byType, ...r.ownInitiative.statementsOfReasons.byGround }} />
            <Rows title={t("Complaints (art. 20)")} data={{ ...r.complaints.byComplainant, ...r.complaints.outcomes }} />
            <div className="section">
              <h3>{t("Account suspensions")}</h3>
              <ul className="dash-list">
                <li><span>{label(t, "ON_NOTICES")}</span><b>{r.accountSuspensions.ON_NOTICES}</b></li>
                <li><span>{label(t, "OWN_INITIATIVE")}</span><b>{r.accountSuspensions.OWN_INITIATIVE}</b></li>
              </ul>
              <h3 style={{ marginTop: 14 }}>{t("Complaints: handling")}</h3>
              <ul className="dash-list">
                <li><span>{t("Decided")}</span><b>{r.complaints.decided}</b></li>
                <li><span>{t("Still open")}</span><b>{r.complaints.stillOpen}</b></li>
                <li><span>{t("Median handling time")}</span><b>{hours(t, r.complaints.medianHours)}</b></li>
              </ul>
            </div>
            <div className="section">
              <h3>{t("Automated means")}</h3>
              <p className="note">{t("No automated analysis of content. Automated hiding exists: a photo is hidden automatically, pending a moderator's review, when one report gives a serious reason (minor, no consent, illegal content) or when three reports are open on it. These hides are counted separately below. The decision that follows is taken by a moderator.")}</p>
              <ul className="dash-list">
                <li><span>{label(t, "AUTOMATIC_HIDE_PHOTO")}</span><b>{r.automatedMeans.automaticHides}</b></li>
                <li><span>{t("Orders from authorities (art. 9 and 10)")}</span><b>{r.notices.authorityOrders}</b></li>
              </ul>
            </div>
          </div>
        </>
      )}
    </>
  );
}
