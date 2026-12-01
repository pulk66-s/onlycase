"use client";

import { useEffect, useState } from "react";
import { useLocale, useT } from "@/i18n/provider";
import { useFlags } from "./flags";
import { api, type MyReferrals } from "./types";

const creditsLabel = (t: ReturnType<typeof useT>, n: number) => t.plural(n, { one: "{n} credit", other: "{n} credits" });

/** Profile section: the member's referral link, their referral credits and the accounts created through the link. */
export function ReferralSection({ toast }: { toast: (m: string) => void }) {
  const t = useT();
  const locale = useLocale();
  const flags = useFlags();
  const [data, setData] = useState<MyReferrals | null>(null);
  useEffect(() => {
    if (flags.referrals) api<MyReferrals>("/api/me/referrals").then(setData, () => setData(null));
  }, [flags.referrals]);
  if (!flags.referrals || !data) return null;

  async function copy() {
    try {
      await navigator.clipboard.writeText(data!.link);
      toast(t("Link copied ✓"));
    } catch { toast(data!.link); }
  }
  async function share() {
    try { await navigator.share({ title: "OnlyCase", text: t("Join me on OnlyCase!"), url: data!.link }); } catch { /* cancelled */ }
  }
  const full = data.rewarded >= data.maxRewarded;

  return (
    <section className="section" id="referrals">
      <h2>{t("Referrals")}</h2>
      <p className="sub">{t("Share your link: every account created through it earns you {credits} once its email address is confirmed. A credit opens any case for free.", { credits: creditsLabel(t, data.creditsPerReferral) })}</p>
      <div className="referral-link">
        <input readOnly value={data.link} aria-label={t("Your referral link")} onFocus={(e) => e.target.select()} />
        <button className="btn btn-primary btn-sm" onClick={() => void copy()}>{t("Copy")}</button>
        {typeof navigator !== "undefined" && "share" in navigator && <button className="btn btn-outline btn-sm" onClick={() => void share()}>{t("Share")}</button>}
      </div>
      <p className="note">{t("Your code: {code}", { code: data.code })}</p>
      <div className="kpis">
        <div className="kpi"><b>🎁 {data.credits}</b><span>{t("credits to use")}</span></div>
        <div className="kpi"><b>{data.referees.length}</b><span>{t.plural(data.referees.length, { one: "account created", other: "accounts created" })}</span></div>
        <div className="kpi"><b>{data.rewarded}/{data.maxRewarded}</b><span>{t("rewarded")}</span></div>
      </div>
      {data.credits > 0 && <p className="note">{t("Open any drop and use your credits from its page.")}</p>}
      {full && <p className="note">{t("You reached the {max} rewarded referrals: new accounts still count, without credits.", { max: data.maxRewarded })}</p>}
      {data.referees.length > 0 && (
        <ul className="referees">
          {data.referees.map((r) => (
            <li key={r.username}>
              <b>@{r.username}</b> <span className="note">· {new Date(r.joinedAt).toLocaleDateString(locale, { day: "numeric", month: "short" })}</span>
              <span className={`status ${r.credits !== null ? "ok" : "draft"}`}>{r.credits !== null ? `+${creditsLabel(t, r.credits)}` : t("email not confirmed yet")}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
