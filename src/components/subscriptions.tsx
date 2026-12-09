"use client";

import { useCallback, useEffect, useState } from "react";
import { isFreePlan, MAX_ACTIVE_PLANS, PLAN_CASES_MAX, PLAN_CASES_MIN, PLAN_INTERVAL_MAX_DAYS, PLAN_INTERVAL_MIN_DAYS, planError } from "@/lib/creator-rules";
import { useLocale, useT } from "@/i18n/provider";
import { useFlags } from "./flags";
import type { TFunction } from "@/i18n/translate";
import { api, eur, type MySubscription, type PlanOffer, type StudioPlan, type StudioSeries } from "./types";

const json = (method: string, body?: unknown): RequestInit => ({ method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

/** "every week", "every 3 days"… */
export function everyLabel(t: TFunction, days: number) {
  if (days === 1) return t("every day");
  if (days === 7) return t("every week");
  if (days === 30) return t("every month");
  if (days % 7 === 0) return t("every {n} weeks", { n: days / 7 });
  return t("every {n} days", { n: days });
}
export const casesLabel = (t: TFunction, n: number) => t.plural(n, { one: "{n} case", other: "{n} cases" });

/** What a plan gives, in one sentence: "2 cases of “Main drop” every week". */
export function planTerms(t: TFunction, p: { casesPerInterval: number; intervalDays: number }, caseName: string) {
  return t("{cases} of “{case}” {every}", { cases: casesLabel(t, p.casesPerInterval), case: caseName, every: everyLabel(t, p.intervalDays) });
}

/** "4,99 €", or "Free" for a free plan. */
export const planPrice = (t: TFunction, p: { priceCents: number }) => (isFreePlan(p) ? t("Free") : eur(p.priceCents));

/** A subscription offer on a creator's page or a drop's page. */
export function PlanCard({ p, subscribed, onSubscribe }: { p: PlanOffer; subscribed: boolean; onSubscribe: (p: PlanOffer) => void }) {
  const t = useT();
  const free = isFreePlan(p);
  const perCase = Math.round(p.priceCents / p.casesPerInterval);
  const save = Math.round((1 - perCase / p.case.priceCents) * 100);
  return (
    <article className={`plan${free ? " plan-free" : ""}`}>
      <div className="plan-head">
        <b>{p.name}</b>
        <span className="plan-price">{planPrice(t, p)}<small> {everyLabel(t, p.intervalDays)}</small></span>
      </div>
      <p className="plan-terms">{planTerms(t, p, p.case.name)}</p>
      {p.description && <p className="note">{p.description}</p>}
      <p className="note">
        {free ? <b className="plan-save">{t("Offered by the creator: nothing to pay, ever.")}</b> : <>
          {t("{price} per case", { price: eur(perCase) })}
          {save > 0 && <> · <b className="plan-save">{t("−{pct}% vs. single openings", { pct: save })}</b></>}
        </>}
      </p>
      <button className="btn btn-primary btn-sm" disabled={subscribed} onClick={() => onSubscribe(p)}>
        {subscribed ? t("Subscribed ✓") : free ? t("Subscribe for free") : t("Subscribe · {price}", { price: eur(p.priceCents) })}
      </button>
    </article>
  );
}

/** Offers of a page, as a block. Hidden when there are none. */
export function PlanList({ plans, mine, onSubscribe, title }: { plans: PlanOffer[]; mine: Set<string>; onSubscribe: (p: PlanOffer) => void; title?: string }) {
  const t = useT();
  if (plans.length === 0) return null;
  return (
    <section className="section">
      <h2>{title ?? t("Subscriptions")}</h2>
      <p className="sub">{t("Get cases automatically at a regular interval and open them whenever you like. Cancel at any time.")}</p>
      <div className="plans">{plans.map((p) => <PlanCard key={p.id} p={p} subscribed={mine.has(p.id)} onSubscribe={onSubscribe} />)}</div>
    </section>
  );
}

/** Ids of the plans the member is subscribed to (active and renewing or not), to mark the offers they already have. */
export function useMySubscriptions(version: number) {
  const [subs, setSubs] = useState<MySubscription[]>([]);
  useEffect(() => {
    api<{ subscriptions: MySubscription[] }>("/api/me/subscriptions").then((r) => setSubs(r.subscriptions), () => setSubs([]));
  }, [version]);
  return subs;
}
export const activePlanIds = (subs: MySubscription[]) => new Set(subs.filter((s) => s.status === "ACTIVE").map((s) => s.plan.id));

const END_REASONS: Record<string, string> = {
  CANCELED: "Cancelled",
  PLAN_WITHDRAWN: "The creator withdrew this subscription",
  CASE_UNAVAILABLE: "The drop is no longer on sale",
  SELF_EXCLUDED: "Stopped by your self-exclusion",
  SPEND_LIMIT_REACHED: "Stopped: the renewal would exceed your weekly limit",
  ACCOUNT_CLOSED: "Account closed",
  PAYMENT_FAILED: "The renewal payment failed",
};

/** Where the footer link and the emails (`/#abonnements`) lead: the profile, scrolled to this section. */
export const SUBSCRIPTIONS_ANCHOR = "abonnements";

/** Profile section: the member's subscriptions, their cases left, cancellation. */
export function MySubscriptionsSection({ toast, onOpenCase, email }: { toast: (m: string) => void; onOpenCase: (slug: string) => void; email: string }) {
  const t = useT();
  const locale = useLocale();
  // L.215-1-1 C. conso: a clearly labelled "cancel your contract" entry, a summary, a notification step and an emailed confirmation.
  const legalFlow = useFlags().subscriptionCancellation;
  const [version, setVersion] = useState(0);
  const [cancelling, setCancelling] = useState<MySubscription | null>(null);
  const subs = useMySubscriptions(version);
  const act = useCallback(async (id: string, action: "cancel" | "resume", ok: string) => {
    try { await api(`/api/subscriptions/${id}/${action}`, json("POST")); toast(ok); setVersion((v) => v + 1); } catch (e) { toast((e as Error).message); }
  }, [toast]);
  const date = (s: string | null) => (s ? new Date(s).toLocaleDateString(locale, { day: "numeric", month: "long" }) : "");
  // The full date and time the cancellation takes effect, in Paris time like the confirmation email.
  const when = (s: string | null) => (s ? new Intl.DateTimeFormat(locale, { dateStyle: "long", timeStyle: "short", timeZone: "Europe/Paris" }).format(new Date(s)) : "");

  // Opened from the footer link or an email (#abonnements): bring the section into view.
  useEffect(() => {
    if (!legalFlow) return;
    const reveal = () => {
      if (window.location.hash !== `#${SUBSCRIPTIONS_ANCHOR}`) return;
      requestAnimationFrame(() => document.getElementById(SUBSCRIPTIONS_ANCHOR)?.scrollIntoView({ block: "start" }));
      history.replaceState(null, "", window.location.pathname + window.location.search);
    };
    reveal();
    window.addEventListener("hashchange", reveal);
    return () => window.removeEventListener("hashchange", reveal);
  }, [legalFlow]);

  return (
    <section className="section" id="abonnements">
      <h2>{t("My subscriptions")}</h2>
      {subs.length === 0 && <p className="note">{t("No subscription. Creators can offer one on their page: cases delivered at a regular interval.")}</p>}
      <div className="mysubs">
        {subs.map((s) => (
          <div key={s.id} className="mysub">
            <div className="mysub-main">
              <b>{s.plan.name}</b> <span className="note">· {s.creator.displayName}</span>
              <p className="note">{planPrice(t, s)} {everyLabel(t, s.intervalDays)} · {planTerms(t, s, s.case.name)}</p>
              <p className="note">
                {s.status === "ACTIVE" && !s.cancelAtPeriodEnd && t(isFreePlan(s) ? "Next free cases on {date}" : "Renews on {date}", { date: date(s.currentPeriodEnd) })}
                {s.status === "ACTIVE" && s.cancelAtPeriodEnd && <span className="warn">{t("Cancelled: ends on {date}", { date: date(s.currentPeriodEnd) })}</span>}
                {s.status === "ENDED" && t(END_REASONS[s.endReason ?? ""] ?? "Ended")}
                {s.status === "INCOMPLETE" && t("Payment pending")}
              </p>
            </div>
            <div className="mysub-side">
              <span className="chip">{casesLabel(t, s.credits)} {t("to open")}</span>
              {s.credits > 0 && s.case.available && <button className="btn btn-primary btn-sm" onClick={() => onOpenCase(s.case.slug)}>{t("Open")}</button>}
              {legalFlow && ((s.status === "ACTIVE" && !s.cancelAtPeriodEnd) || s.status === "INCOMPLETE") && (
                <button className="btn btn-outline btn-sm" onClick={() => setCancelling(s)}>{t("Cancel your subscription")}</button>
              )}
              {!legalFlow && s.status === "ACTIVE" && !s.cancelAtPeriodEnd && (
                <button className="btn btn-outline btn-sm" onClick={() => {
                  if (window.confirm(t("Cancel this subscription? It stops at the end of the current period ({date}); the cases already credited stay yours.", { date: date(s.currentPeriodEnd) }))) {
                    void act(s.id, "cancel", t("Subscription cancelled"));
                  }
                }}>{t("Cancel")}</button>
              )}
              {s.status === "ACTIVE" && s.cancelAtPeriodEnd && s.plan.offered && (
                <button className="btn btn-outline btn-sm" onClick={() => void act(s.id, "resume", t("Subscription resumed ✓"))}>{t("Resume")}</button>
              )}
            </div>
          </div>
        ))}
      </div>
      {cancelling && (
        <CancellationSummary s={cancelling} email={email} when={when} onClose={() => setCancelling(null)} onConfirm={() => {
          const s = cancelling;
          setCancelling(null);
          void act(s.id, "cancel", t("Cancellation recorded: a confirmation is on its way to {email}", { email }));
        }} />
      )}
    </section>
  );
}

/**
 * The summary page of the online cancellation (D.215-1 and following C. conso): what is cancelled, the reference, where the
 * confirmation goes, when it takes effect and what it changes, then the button that notifies the cancellation.
 */
function CancellationSummary({ s, email, when, onClose, onConfirm }: {
  s: MySubscription; email: string; when: (d: string | null) => string; onClose: () => void; onConfirm: () => void;
}) {
  const t = useT();
  const free = isFreePlan(s);
  const immediate = s.status !== "ACTIVE";
  return (
    <div className="modal-back" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="cancel-title" onClick={(e) => e.stopPropagation()}>
        <h3 id="cancel-title">{t("Cancel your subscription")}</h3>
        <p className="note">{t("Check the details below, then confirm to notify your cancellation.")}</p>
        <ul className="cancel-summary">
          <li><b>{t("Subscription")}</b> {s.plan.name} · {s.creator.displayName}</li>
          <li><b>{t("Price")}</b> {planPrice(t, s)} {everyLabel(t, s.intervalDays)} · {planTerms(t, s, s.case.name)}</li>
          <li><b>{t("Reference")}</b> <code>{s.id}</code></li>
          <li><b>{t("Confirmation sent to")}</b> {email}</li>
          <li><b>{t("Takes effect")}</b> {immediate ? t("immediately (the first payment has not gone through)") : t("{date} (Paris time), at the end of the current period", { date: when(s.currentPeriodEnd) })}</li>
        </ul>
        <p className="note">
          {immediate
            ? t("Nothing will be charged for this subscription.")
            : free ? t("After that date it will not be renewed: no more free cases will be credited.") : t("After that date it will not be renewed and you will not be charged for it any more.")}
          {" "}{t("The cases already credited stay yours.")}
          {!immediate && <> {t("Until that date you can resume the subscription from this page.")}</>}
        </p>
        <p className="note">{t("Wrong email address? Change it in your account settings before confirming.")}</p>
        <div className="actions">
          <button className="btn btn-ghost" autoFocus onClick={onClose}>{t("Keep my subscription")}</button>
          <button className="btn btn-primary" onClick={onConfirm}>{t("Confirm the cancellation")}</button>
        </div>
      </div>
    </div>
  );
}

/* ---------- Creator studio ---------- */

type Run = (fn: () => Promise<unknown>, ok?: string) => Promise<boolean>;
const toCents = (v: string) => Math.round(parseFloat(v.replace(",", ".")) * 100);
const FREQUENCIES = [1, 7, 14, 30];

type Draft = { name: string; description: string; caseId: string; price: string; intervalDays: number; cases: number };
const draftOf = (p: StudioPlan): Draft => ({ name: p.name, description: p.description ?? "", caseId: p.case.id, price: (p.priceCents / 100).toFixed(2), intervalDays: p.intervalDays, cases: p.casesPerInterval });

function PlanForm({ initial, drops, editing, onSubmit, onCancel }: {
  initial: Draft; drops: { id: string; label: string }[]; editing: boolean; onSubmit: (d: Draft) => void; onCancel?: () => void;
}) {
  const t = useT();
  const [d, setD] = useState(initial);
  const [custom, setCustom] = useState(!FREQUENCIES.includes(initial.intervalDays));
  const set = (patch: Partial<Draft>) => setD((x) => ({ ...x, ...patch }));
  const free = toCents(d.price) === 0;
  const err = planError({ priceCents: toCents(d.price), intervalDays: d.intervalDays, casesPerInterval: d.cases }, t);
  return (
    <form className="auth-form plan-form" onSubmit={(e) => { e.preventDefault(); if (!err) onSubmit(d); }}>
      <label>{t("Name")}<input type="text" required minLength={2} maxLength={60} placeholder={t("e.g. Weekly collector")} value={d.name} onChange={(e) => set({ name: e.target.value })} /></label>
      {!editing && (
        <label>{t("Drop")}
          <select required value={d.caseId} onChange={(e) => set({ caseId: e.target.value })}>
            <option value="" disabled>{t("Choose a drop")}</option>
            {drops.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
        </label>
      )}
      <label className="check">
        <input type="checkbox" checked={free} onChange={(e) => set({ price: e.target.checked ? "0" : "4.99" })} />
        <span>{t("Free subscription: you give these cases away, subscribers never pay")}</span>
      </label>
      <div className="row plan-fields">
        {!free && <label>{t("Price per period (€)")}<input type="text" inputMode="decimal" required value={d.price} onChange={(e) => set({ price: e.target.value })} /></label>}
        <label>{t("Cases per period")}<input type="number" min={PLAN_CASES_MIN} max={PLAN_CASES_MAX} required value={d.cases} onChange={(e) => set({ cases: parseInt(e.target.value, 10) || 0 })} /></label>
      </div>
      <label>{t("Frequency")}
        <select value={custom ? "custom" : String(d.intervalDays)} onChange={(e) => {
          if (e.target.value === "custom") setCustom(true); else { setCustom(false); set({ intervalDays: Number(e.target.value) }); }
        }}>
          {FREQUENCIES.map((n) => <option key={n} value={n}>{everyLabel(t, n)}</option>)}
          <option value="custom">{t("Custom…")}</option>
        </select>
      </label>
      {custom && (
        <label>{t("Every how many days?")}<input type="number" min={PLAN_INTERVAL_MIN_DAYS} max={PLAN_INTERVAL_MAX_DAYS} required value={d.intervalDays} onChange={(e) => set({ intervalDays: parseInt(e.target.value, 10) || 0 })} /></label>
      )}
      <label>{t("Description (optional)")}<textarea maxLength={300} rows={2} value={d.description} onChange={(e) => set({ description: e.target.value })} /></label>
      {err ? <p className="auth-msg error">{err}</p> : free
        ? <p className="note">{t("Subscribers get {cases} {every}, for free.", { every: everyLabel(t, d.intervalDays), cases: casesLabel(t, d.cases) })}</p>
        : <p className="note">{t("Subscribers pay {price} {every} and get {cases} each time.", { price: eur(toCents(d.price)), every: everyLabel(t, d.intervalDays), cases: casesLabel(t, d.cases) })}</p>}
      {editing && <p className="note">{t("Changes apply to new subscribers only: current subscribers keep the terms they agreed to.")}</p>}
      <div className="row">
        <button className="btn btn-primary btn-sm" type="submit" disabled={!!err || !d.name || !d.caseId}>{editing ? t("Save") : t("Create the subscription")}</button>
        {onCancel && <button className="btn btn-ghost btn-sm" type="button" onClick={onCancel}>{t("Cancel")}</button>}
      </div>
    </form>
  );
}

/** Studio section: the creator's subscription plans. */
export function StudioPlans({ plans, series, run }: { plans: StudioPlan[]; series: StudioSeries[]; run: Run }) {
  const t = useT();
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const drops = series.flatMap((s) => s.cases.map((c) => ({ id: c.id, label: `${s.title} · ${c.name}${s.status === "LIVE" && c.active ? "" : ` (${t("not on sale")})`}` })));
  const open = plans.filter((p) => p.active).length;
  const payload = (d: Draft) => ({ name: d.name, description: d.description || null, priceCents: toCents(d.price), intervalDays: d.intervalDays, casesPerInterval: d.cases });

  return (
    <section className="section">
      <h2>{t("Subscriptions")}</h2>
      <p className="sub">{t("Offer cases on a schedule: you choose the drop, the price and how often subscribers get their cases.")}</p>
      {drops.length === 0 && <p className="note">{t("Create a drop in one of your collections first.")}</p>}
      <div className="studio-plans">
        {plans.map((p) => editing === p.id ? (
          <PlanForm key={p.id} initial={draftOf(p)} drops={drops} editing onCancel={() => setEditing(null)}
            onSubmit={(d) => void run(() => api(`/api/creator/plans/${p.id}`, json("PATCH", payload(d))), t("Subscription saved ✓")).then((ok) => ok && setEditing(null))} />
        ) : (
          <div key={p.id} className={`studio-plan${p.active ? "" : " off"}`}>
            <div>
              <b>{p.name}</b> <span className={`status ${p.active ? "ok" : "draft"}`}>{p.active ? t("Offered") : t("Withdrawn")}</span>
              <p className="note">{planPrice(t, p)} {everyLabel(t, p.intervalDays)} · {planTerms(t, p, `${p.case.seriesTitle} · ${p.case.name}`)}</p>
              <p className="note">{t.plural(p.subscribers, { one: "{n} subscriber", other: "{n} subscribers" })} · {t("{amount} earned incl. VAT (your share {share}, on the price excl. VAT)", { amount: eur(p.grossCents), share: eur(p.creatorShareCents) })}</p>
            </div>
            <div className="row">
              <button className="btn btn-outline btn-sm" onClick={() => setEditing(p.id)}>{t("Edit")}</button>
              {p.active
                ? <button className="btn btn-outline btn-sm" onClick={() => {
                    if (window.confirm(t("Withdraw this subscription? Nobody can subscribe anymore, and current subscriptions stop at the end of their period (subscribers keep the cases already credited)."))) {
                      void run(() => api(`/api/creator/plans/${p.id}`, json("PATCH", { active: false })), t("Subscription withdrawn"));
                    }
                  }}>{t("Withdraw")}</button>
                : <button className="btn btn-outline btn-sm" onClick={() => void run(() => api(`/api/creator/plans/${p.id}`, json("PATCH", { active: true })), t("Subscription offered again ✓"))}>{t("Offer again")}</button>}
              {p.subscribers === 0 && !p.active && (
                <button className="btn btn-outline btn-sm danger" onClick={() => void run(() => api(`/api/creator/plans/${p.id}`, json("DELETE")), t("Subscription deleted"))}>{t("Delete")}</button>
              )}
            </div>
          </div>
        ))}
      </div>
      {creating ? (
        <PlanForm initial={{ name: "", description: "", caseId: drops[0]?.id ?? "", price: "4.99", intervalDays: 7, cases: 1 }} drops={drops} editing={false}
          onCancel={() => setCreating(false)}
          onSubmit={(d) => void run(() => api("/api/creator/plans", json("POST", { caseId: d.caseId, ...payload(d) })), t("Subscription created ✓")).then((ok) => ok && setCreating(false))} />
      ) : (
        drops.length > 0 && (
          <button className="btn btn-primary btn-sm" disabled={open >= MAX_ACTIVE_PLANS} onClick={() => setCreating(true)}>{t("+ New subscription")}</button>
        )
      )}
      {open >= MAX_ACTIVE_PLANS && <p className="note">{t("You can offer at most {max} subscriptions at the same time.", { max: MAX_ACTIVE_PLANS })}</p>}
    </section>
  );
}
