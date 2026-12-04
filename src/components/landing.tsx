import Link from "next/link";
import { STATIC_LOCALES, type Locale } from "@/i18n/config";
import { translate, translator } from "@/i18n/translate";
import { DEFAULT_TIERS } from "@/lib/rarity";
import { localeHref } from "@/lib/public-paths";
import { homePath, homeSeo, SITE_NAME, SITE_URL } from "@/lib/site";
import { art, creatorPath } from "./public-creator";

/** A creator linked from the home page (see listPublicCreators). */
export type FeaturedCreator = { handle: string; displayName: string; seriesCount: number };

/** Odds of the default rarity ladder (README, "Draw rules"): base rate and actual rate once pity is counted. */
const ODDS = [["60 %", "57.1 %"], ["25 %", "23.8 %"], ["10 %", "12.3 %"], ["4 %", "5.0 %"], ["1 %", "1.8 %"]];

/** Names of the default rarities, in one key ("Rare" alone is already a plural label elsewhere in the dictionary). */
const tierNames = (t: (key: string) => string) => t("Common · Uncommon · Rare · Epic · Legendary").split(" · ");

const STEPS = [
  ["Pick a creator's case", "Every creator publishes their own photo collections, chooses the rarity of each photo and the price of each case."],
  ["Open it", "The case spins and reveals one photo out of five rarities, from Common to Legendary. Every draw can be verified afterwards."],
  ["Complete the series", "Collect every photo of a series to unlock its bonus photo. Duplicates turn into shards ✦ that craft free openings."],
];

const FEATURES = [
  ["Provably fair draws", "Each result comes from a secret seed whose fingerprint is published before you open and revealed afterwards (HMAC-SHA256): anyone can check that nothing was rigged."],
  ["Pity system", "Bad luck is capped: a Rare or better every 10 openings, and a Legendary guaranteed by the 90th opening at the latest."],
  ["Duplicates are never wasted", "A duplicate earns shards according to its rarity. Spend them to craft a free case of the same collection, or decraft spare copies."],
  ["Trading between members", "Swap your duplicates with other collectors to finish a series faster."],
  ["Subscriptions and streaks", "Follow your favourite creators, unlock their perks and keep your opening streak alive for extra rewards."],
  ["You stay in control", "Set a spending limit, take a break or exclude yourself in two clicks. Odds are public for every case."],
];

const FAQ = [
  ["What is OnlyCase?", "OnlyCase is a photo collecting platform. Creators publish collections split into rarities; members open cases to get a random photo, complete series, trade their duplicates and craft new openings."],
  ["How does a case opening work?", "Each case draws one photo among five rarities (Common, Uncommon, Rare, Epic, Legendary). Missing photos are drawn first within a rarity, and pity guarantees a Legendary by the 90th opening."],
  ["Are the draws fair?", "Yes. Before you open, OnlyCase publishes the fingerprint of a secret seed; after the opening the seed is revealed, so you can recompute the result yourself and prove it was not changed."],
  ["How can I join OnlyCase?", "OnlyCase is currently in closed beta. Request access with your email address: as soon as a place opens up, you receive a link to create your account."],
  ["I'm a creator: how do I publish my photos?", "Ask for access as a creator. You then get a creator space to upload your series, set your own rarities and prices, and follow your sales and your community."],
  ["Who can use OnlyCase?", "OnlyCase is for adults only (18+). Results are random and photos have no monetary value."],
];

const json = (data: unknown) => JSON.stringify(data).replace(/</g, "\\u003c");

/**
 * Public presentation of OnlyCase, rendered on the server under the sign-in screen: it is what search engines and link
 * previews see of the site, since everything else requires an account.
 */
export function Landing({ locale, creators = [], enabled = STATIC_LOCALES }: { locale: Locale; creators?: FeaturedCreator[]; enabled?: readonly Locale[] }) {
  const t = translator(locale);
  const href = (path: string) => localeHref(locale, path);
  const home = `${SITE_URL}${homePath(locale) === "/" ? "" : homePath(locale)}`;
  const structured = {
    "@context": "https://schema.org",
    "@graph": [
      { "@type": "Organization", "@id": `${SITE_URL}/#organization`, name: SITE_NAME, url: SITE_URL, logo: `${SITE_URL}/icon` },
      { "@type": "WebSite", "@id": `${SITE_URL}/#website`, name: SITE_NAME, url: SITE_URL, inLanguage: [...enabled], publisher: { "@id": `${SITE_URL}/#organization` } },
      {
        "@type": "WebApplication", "@id": `${home}#app`, name: SITE_NAME, url: home, inLanguage: locale,
        description: homeSeo(locale).description, applicationCategory: "EntertainmentApplication", operatingSystem: "Web",
        audience: { "@type": "PeopleAudience", suggestedMinAge: 18 }, publisher: { "@id": `${SITE_URL}/#organization` },
      },
      {
        "@type": "FAQPage", "@id": `${home}#faq`, inLanguage: locale,
        mainEntity: FAQ.map(([q, a]) => ({ "@type": "Question", name: t(q), acceptedAnswer: { "@type": "Answer", text: t(a) } })),
      },
    ],
  };

  return (
    <main className="landing" lang={locale}>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: json(structured) }} />

      <section className="landing-hero">
        <h1>{t("Open photo cases from your favourite creators")}</h1>
        <p className="landing-lead">{t("OnlyCase is the case opening platform for photos: creators publish their collections, you open cases, collect every rarity and complete the series. Every draw is provably fair.")}</p>
        <a className="btn btn-primary" href="#auth">{t("Join the beta")}</a>
      </section>

      <section aria-labelledby="landing-how">
        <h2 id="landing-how">{t("How it works")}</h2>
        <ol className="landing-steps">
          {STEPS.map(([title, text]) => <li key={title}><h3>{t(title)}</h3><p>{t(text)}</p></li>)}
        </ol>
      </section>

      <section aria-labelledby="landing-odds">
        <h2 id="landing-odds">{t("Five rarities, public odds")}</h2>
        <p>{t("The default odds of a case, before and after the pity system is counted. Each creator can tune the rarities of their collections, and the exact odds are always shown before you open.")}</p>
        <div className="landing-table">
          <table>
            <thead><tr><th scope="col">{t("Rarity")}</th><th scope="col">{t("Base rate")}</th><th scope="col">{t("Actual rate with pity")}</th><th scope="col">{t("Shards per duplicate")}</th></tr></thead>
            <tbody>
              {DEFAULT_TIERS.map((tier, i) => (
                <tr key={tier.key}>
                  <th scope="row"><span className="landing-dot" style={{ background: tier.color }} />{tierNames(t)[i]}</th>
                  <td>{ODDS[i][0]}</td><td>{ODDS[i][1]}</td><td>{tier.shards}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p><Link href={href("/legal/jeu-responsable")}>{t("Read how the odds and the verifiable draw work →")}</Link></p>
      </section>

      <section aria-labelledby="landing-features">
        <h2 id="landing-features">{t("Why collectors choose OnlyCase")}</h2>
        <ul className="landing-grid">
          {FEATURES.map(([title, text]) => <li key={title}><h3>{t(title)}</h3><p>{t(text)}</p></li>)}
        </ul>
      </section>

      <section aria-labelledby="landing-creators" className="landing-creators">
        <h2 id="landing-creators">{t("For creators")}</h2>
        <p>{t("Turn your photos into collectible series. Upload a collection, set the rarity of each photo, your own rarity names and colours and the price of each case. Your dashboard follows your sales, revenue and best sellers, and you can message your community.")}</p>
        <p><Link href={href("/legal/conditions-createurs")}>{t("Creator terms")}</Link></p>
      </section>

      {creators.length > 0 && (
        <section aria-labelledby="landing-featured">
          <h2 id="landing-featured">{t("Discover the creators")}</h2>
          <ul className="landing-creator-list">
            {creators.map((c) => (
              <li key={c.handle}>
                <Link href={href(creatorPath(c.handle))}>
                  <span className="pub-avatar" style={art(c.handle)} aria-hidden="true">{c.displayName.replace(/^\[Bot\]\s*/, "").slice(0, 2).toUpperCase()}</span>
                  <span><b>{c.displayName}</b><small>{t.plural(c.seriesCount, { one: "{n} collection", other: "{n} collections" })}</small></span>
                </Link>
              </li>
            ))}
          </ul>
          <p><Link href={href("/creators")}>{t("See all creators →")}</Link></p>
        </section>
      )}

      <section aria-labelledby="landing-faq">
        <h2 id="landing-faq">{t("Frequently asked questions")}</h2>
        <div className="landing-faq">
          {FAQ.map(([q, a]) => <details key={q}><summary><h3>{t(q)}</h3></summary><p>{t(a)}</p></details>)}
        </div>
      </section>

      <p className="landing-langs">
        {/* "OnlyCase in English" reads "OnlyCase en français" in French: each link is written in its own language. */}
        {enabled.filter((l) => l !== locale).map((l) => <Link key={l} href={homePath(l)} hrefLang={l} lang={l}>{translate(l, "OnlyCase in English")}</Link>)}
      </p>
    </main>
  );
}
