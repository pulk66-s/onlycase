"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { useLocaleHref, useT } from "@/i18n/provider";
import { LEGAL_PAGES } from "@/lib/legal/company";
import { useFlags } from "./flags";
import { LocaleSwitcher } from "./locale-switcher";
import { SUBSCRIPTIONS_ANCHOR } from "./subscriptions";

export type FooterTab = "explore" | "collection" | "studio" | "fairness" | "profile" | "help";

const PRODUCT: { tab: FooterTab; label: string }[] = [
  { tab: "explore", label: "Explore draws" },
  { tab: "collection", label: "My collection" },
  { tab: "studio", label: "Creator space" },
  { tab: "fairness", label: "Fairness & verified draws" },
  { tab: "profile", label: "My profile & spending limit" },
  { tab: "help", label: "Help guide" },
];
const LEGAL_SLUGS = ["mentions-legales", "cgu", "cgv", "confidentialite", "cookies", "conditions-createurs", "fonctionnement"];
const SAFETY_SLUGS = ["jeu-responsable", "signalement"];
const legal = (slugs: string[]) => LEGAL_PAGES.filter((p) => slugs.includes(p.slug));

function Col({ title, children }: { title: string; children: ReactNode }) {
  return (
    <nav className="fcol" aria-label={title}>
      <h3>{title}</h3>
      <ul>{children}</ul>
    </nav>
  );
}

/**
 * Footer. Inside the app, `onNavigate` switches tab without reloading;
 * elsewhere (legal pages), the links lead back to the home page.
 */
export function Footer({ onNavigate }: { onNavigate?: (tab: FooterTab) => void }) {
  const t = useT();
  const href = useLocaleHref();
  const flags = useFlags();
  return (
    <footer className="footer">
      <div className="footer-in">
        <div className="footer-grid">
          <div className="fbrand">
            <div className="logo">Only<b>Case</b></div>
            <p>{t("Open a case, collect the photo. Creators publish their own collections, set their rarities and prices — every draw is provably fair.")}</p>
            <ul className="fbadges" aria-label={t("Our commitments")}>
              <li><b>18+</b> {t("Adults only")}</li>
              <li>{t("✓ Verifiable draws")}</li>
              <li>{t("✓ Spending limits")}</li>
            </ul>
          </div>

          <Col title={t("Product")}>
            {PRODUCT.map((p) => (
              <li key={p.tab}>
                {onNavigate
                  ? <button type="button" className="flink" onClick={() => onNavigate(p.tab)}>{t(p.label)}</button>
                  : <Link className="flink" href={href(p.tab === "help" ? "/aide" : "/")}>{t(p.label)}</Link>}
              </li>
            ))}
            <li><Link className="flink" href={href("/creators")}>{t("All creators")}</Link></li>
          </Col>

          <Col title={t("Legal")}>
            {legal(LEGAL_SLUGS).map((p) => <li key={p.slug}><Link className="flink" href={href(`/legal/${p.slug}`)}>{t(p.title)}</Link></li>)}
          </Col>

          <Col title={t("Help & safety")}>
            {legal(SAFETY_SLUGS).map((p) => <li key={p.slug}><Link className="flink" href={href(`/legal/${p.slug}`)}>{t(p.title)}</Link></li>)}
            {/* L.215-1-1 C. conso: the online cancellation, easy to find (flag subscriptionCancellation). */}
            {flags.subscriptionCancellation && (
              <li>
                {onNavigate
                  ? <button type="button" className="flink" onClick={() => { onNavigate("profile"); window.location.hash = SUBSCRIPTIONS_ANCHOR; }}>{t("Cancel a subscription")}</button>
                  : <a className="flink" href={`${href("/")}#${SUBSCRIPTIONS_ANCHOR}`}>{t("Cancel a subscription")}</a>}
              </li>
            )}
            {flags.dsa && <li><Link className="flink" href="/dsa">{t("Illegal content (DSA)")}</Link></li>}
            <li className="fhelp">{t("Spending too much?")} <b>Joueurs Info Service</b> ({t("France")})<br /><a className="flink" href="tel:0974751313">09 74 75 13 13</a> · {t("7 days a week")}</li>
          </Col>
        </div>

        <div className="footer-bottom">
          <p>{t("© 2026 OnlyCase. All rights reserved.")}</p>
          <LocaleSwitcher />
          <p className="fnote">{t("Adults-only content. Results are random and photos have no monetary value. Play responsibly.")}</p>
        </div>
      </div>
    </footer>
  );
}
