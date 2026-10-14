"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { useLocale, useT } from "@/i18n/provider";
import { api, eur } from "./types";

type BudgetStatus = "PENDING" | "APPROVED" | "REJECTED";
type TestBudget =
  | { enabled: false }
  | { enabled: true; balanceCents: number; requests: { id: string; amountCents: number; justification: string; status: BudgetStatus; reviewNote: string | null; createdAt: string }[] };

const MIN_JUSTIFICATION = 10;
const MAX_JUSTIFICATION = 500;
const STATUS_CLASS: Record<BudgetStatus, string> = { PENDING: "draft", APPROVED: "ok", REJECTED: "ko" };

/** TEST_BUDGET=1: test payments are paid from a budget the super admin grants on request. Hidden when the flag is off. */
export function TestBudgetSection({ toast }: { toast: (m: string) => void }) {
  const t = useT();
  const locale = useLocale();
  const dateFmt = useMemo(() => new Intl.DateTimeFormat(locale, { day: "2-digit", month: "short" }), [locale]);
  const [b, setB] = useState<TestBudget | null>(null);
  const [amount, setAmount] = useState("");
  const [why, setWhy] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => api<TestBudget>("/api/me/test-budget").then(setB).catch(() => setB({ enabled: false })), []);
  useEffect(() => { queueMicrotask(() => void load()); }, [load]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      setB(await api<TestBudget>("/api/me/test-budget", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ amountCents: Math.round(Number(amount) * 100), justification: why.trim() }) }));
      toast(t("Request sent to the administrator ✓"));
      setAmount(""); setWhy("");
    } catch (err) { toast((err as Error).message); }
    setBusy(false);
  }

  if (!b?.enabled) return null;
  const pending = b.requests.some((r) => r.status === "PENDING");
  const labels: Record<BudgetStatus, string> = { PENDING: t("Pending"), APPROVED: t("Approved"), REJECTED: t("Declined") };
  return (
    <section className="section" id="test-budget">
      <h2>{t("Test budget")}</h2>
      <p className="sub">{t("Test payments are paid from this budget. Ask the administrator for more, explaining what you need it for.")}</p>
      <div className="kv"><span>{t("Left")}</span><b>{eur(b.balanceCents)}</b></div>
      {pending ? <p className="note">{t("Your request is waiting for the administrator.")}</p> : (
        <form onSubmit={submit} className="set-form stack">
          <input type="number" inputMode="decimal" min={1} max={1000} step={1} value={amount} onChange={(e) => setAmount(e.target.value)} placeholder={t("Amount in €")} aria-label={t("Amount in €")} />
          <textarea value={why} onChange={(e) => setWhy(e.target.value)} maxLength={MAX_JUSTIFICATION} rows={3} placeholder={t("Why do you need it? (what you want to test)")} aria-label={t("Justification")} />
          <div className="set-form-foot">
            <small>{why.trim().length}/{MAX_JUSTIFICATION}</small>
            <button className="btn btn-primary btn-sm" disabled={busy || !(Number(amount) >= 1) || why.trim().length < MIN_JUSTIFICATION}>{t("Request")}</button>
          </div>
        </form>
      )}
      {b.requests.map((r) => (
        <div key={r.id} className="kv">
          <span>{dateFmt.format(new Date(r.createdAt))} · {eur(r.amountCents)}{r.reviewNote ? ` · ${r.reviewNote}` : ""}</span>
          <span className={`status ${STATUS_CLASS[r.status]}`}>{labels[r.status]}</span>
        </div>
      ))}
    </section>
  );
}
