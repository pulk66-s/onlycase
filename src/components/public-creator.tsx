import Link from "next/link";
import type { CSSProperties } from "react";
import { LOCALE_FORMAT_TAGS, type Locale } from "@/i18n/config";
import { translator } from "@/i18n/translate";
import { SITE_NAME, SITE_URL } from "@/lib/site";
import type { PublicCreator, listPublicCreators } from "@/server/public-creators";

/** The public notice form (DSA art. 16), prefilled for this content (same address as `noticeHref` in report.tsx). */
const notice = (type: "creator" | "series", id: string) => `/dsa?type=${type}&id=${encodeURIComponent(id)}#notice`;

/** Same hue as the placeholder covers (api/series/[slug]/cover): a page keeps the colours a member sees in the app. */
const hue = (s: string) => [...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 7);
/** Generated art standing in for images, which stay behind sign-in. */
export const art = (seed: string): CSSProperties => {
  const h = hue(seed);
  return { background: `hsl(${h} 32% 40%)` };
};
const initials = (name: string) => name.replace(/^\[Bot\]\s*/, "").slice(0, 2).toUpperCase();
const json = (data: unknown) => JSON.stringify(data).replace(/</g, "\\u003c");
export const creatorPath = (handle: string) => `/creators/${handle}`;

function money(locale: Locale) {
  const f = new Intl.NumberFormat(LOCALE_FORMAT_TAGS[locale], { style: "currency", currency: "EUR" });
  return (cents: number) => f.format(cents / 100);
}

export function CreatorDirectory({ creators, locale }: { creators: Awaited<ReturnType<typeof listPublicCreators>>; locale: Locale }) {
  const t = translator(locale);
  const structured = {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    name: t("OnlyCase creators"),
    url: `${SITE_URL}/creators`,
    isPartOf: { "@id": `${SITE_URL}/#website` },
    mainEntity: {
      "@type": "ItemList",
      itemListElement: creators.map((c, i) => ({ "@type": "ListItem", position: i + 1, url: `${SITE_URL}${creatorPath(c.handle)}`, name: c.displayName })),
    },
  };
  return (
    <main className="pub-main">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: json(structured) }} />
      <nav className="pub-crumbs" aria-label={t("Breadcrumb")}><Link href="/">{SITE_NAME}</Link> › <span>{t("Creators")}</span></nav>
      <h1>{t("OnlyCase creators")}</h1>
      <p className="pub-lead">{t("Every creator publishes their own photo collections, chooses the rarity of each photo and the price of each case. Pick a creator to discover their collections.")}</p>
      {creators.length === 0 ? <p className="note">{t("No collection is on sale yet.")}</p> : (
        <ul className="pub-cards">
          {creators.map((c) => (
            <li key={c.handle}>
              <Link href={creatorPath(c.handle)} className="pub-card">
                <span className="pub-avatar" style={art(c.handle)} aria-hidden="true">{initials(c.displayName)}</span>
                <span className="pub-card-body">
                  <b>{c.displayName}{c.verified && <span className="pub-verified" title={t("Identity verified")}> ✓</span>}</b>
                  <small>@{c.handle} · {t(c.seriesCount === 1 ? "{n} collection" : "{n} collections", { n: c.seriesCount })} · {t(c.photoCount === 1 ? "{n} photo" : "{n} photos", { n: c.photoCount })}</small>
                  {c.bio && <span className="pub-card-bio">{c.bio}</span>}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}

export function CreatorProfile({ creator: c, locale }: { creator: PublicCreator; locale: Locale }) {
  const t = translator(locale);
  const eur = money(locale);
  const url = `${SITE_URL}${creatorPath(c.handle)}`;
  const structured = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "ProfilePage", "@id": url, url, name: `${c.displayName} (@${c.handle})`, inLanguage: locale,
        dateCreated: c.memberSince.toISOString(), dateModified: c.updatedAt.toISOString(), isPartOf: { "@id": `${SITE_URL}/#website` },
        mainEntity: {
          "@type": "Person", "@id": `${url}#creator`, name: c.displayName, alternateName: `@${c.handle}`, identifier: c.handle,
          ...(c.bio ? { description: c.bio } : {}),
        },
        hasPart: c.series.map((s) => ({
          "@type": "CreativeWork", "@id": `${url}#${s.slug}`, name: s.title, ...(s.description ? { description: s.description } : {}),
          creator: { "@id": `${url}#creator` }, dateCreated: s.createdAt.toISOString(),
        })),
      },
      {
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: SITE_NAME, item: SITE_URL },
          { "@type": "ListItem", position: 2, name: t("Creators"), item: `${SITE_URL}/creators` },
          { "@type": "ListItem", position: 3, name: c.displayName, item: url },
        ],
      },
    ],
  };

  return (
    <main className="pub-main">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: json(structured) }} />
      <nav className="pub-crumbs" aria-label={t("Breadcrumb")}><Link href="/">{SITE_NAME}</Link> › <Link href="/creators">{t("Creators")}</Link> › <span>{c.displayName}</span></nav>

      <header className="pub-head">
        <span className="pub-avatar pub-avatar-lg" style={art(c.handle)} aria-hidden="true">{initials(c.displayName)}</span>
        <div>
          <h1>{c.displayName}</h1>
          <p className="pub-handle">@{c.handle}{c.verified && <span className="pub-badge">{t("✓ Identity verified")}</span>}</p>
          {c.bio && <p className="pub-bio">{c.bio}</p>}
        </div>
      </header>

      <ul className="pub-stats">
        <li><b>{c.series.length}</b>{t(c.series.length === 1 ? "collection" : "collections")}</li>
        <li><b>{c.photoCount}</b>{t(c.photoCount === 1 ? "photo to collect" : "photos to collect")}</li>
        {c.fromCents !== null && <li><b>{eur(c.fromCents)}</b>{t("lowest price per opening")}</li>}
      </ul>

      <a className="btn btn-primary pub-cta" href={`/#creator=${c.handle}`}>{t("Open the cases")}</a>

      <section aria-labelledby="pub-collections">
        <h2 id="pub-collections">{t("Collections by {name}", { name: c.displayName })}</h2>
        <div className="pub-series">
          {c.series.map((s) => (
            <article key={s.slug} id={s.slug} className="pub-serie">
              <div className="pub-cover" style={art(s.slug)} aria-hidden="true"><span>{s.title.slice(0, 1)}</span></div>
              <div className="pub-serie-body">
                <h3>{s.title}</h3>
                <p className="note">{t(s.photoCount === 1 ? "{n} photo" : "{n} photos", { n: s.photoCount })}{s.hasBonus && ` · ${t("+ a bonus photo for completing the series")}`}</p>
                {s.description && <p>{s.description}</p>}
                <p className="note"><a href={notice("series", s.slug)}>{t("⚖ Report illegal content (DSA)")}</a></p>
                <ul className="pub-tiers" aria-label={t("Rarities")}>
                  {s.tiers.filter((x) => x.count > 0).map((x) => <li key={x.label}><span className="landing-dot" style={{ background: x.color }} />{x.label} <small>×{x.count}</small></li>)}
                </ul>
                <ul className="pub-drops">
                  {s.cases.map((x) => (
                    <li key={x.slug}><b>{x.name}</b><span>{t("{price} per opening · {bundle} for 10", { price: eur(x.priceCents), bundle: eur(x.bundlePriceCents) })}</span></li>
                  ))}
                </ul>
              </div>
            </article>
          ))}
        </div>
      </section>

      <p className="note pub-note">{t("Photos are only shown to members: sign in to see the previews and open the cases. Adults only (18+).")} <Link href="/legal/jeu-responsable">{t("Odds and responsible play")}</Link></p>
      <p className="note pub-note"><a href={notice("creator", c.handle)}>{t("⚖ Report illegal content (DSA)")}</a></p>
    </main>
  );
}
