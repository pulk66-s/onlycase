"use client";
/* eslint-disable @next/next/no-img-element -- media are served by /api/photos as-is, next/image adds nothing here */

import Link from "next/link";
import { useEffect, useState } from "react";
import { api, PITY_DISABLED, type CaseData, type Collection, type Profile } from "../types";
import { eur, pct } from "../lab/shared";
import { Barcode, BoxFront, type BoxInfo } from "./parts";
import { clean, hash, hrefOf, type Job } from "./shared";
import { SeriesShelf } from "./shelf";

/** A box pulled from the shelf: front and back of the sleeve, then the counter where it is rented. */
export function BoxPage({ slug, me, version, onPlay }: { slug: string; me: Profile; version: number; onPlay: (j: Omit<Job, "id">) => void }) {
  const [d, setD] = useState<CaseData | null>(null);
  const [col, setCol] = useState<Collection | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [back, setBack] = useState(false);

  useEffect(() => { api<CaseData>(`/api/cases/${slug}`).then(setD).catch((e: Error) => setErr(e.message)); }, [slug, version]);
  useEffect(() => {
    if (d) api<Collection>(`/api/series/${d.series.slug}/collection`).then(setCol).catch(() => setCol(null));
  }, [d]);

  if (err) return <p className="vc-wait">{err}</p>;
  if (!d) return <p className="vc-wait">On cherche la jaquette…</p>;

  const b: BoxInfo = { slug: d.case.slug, title: d.series.title, caseName: d.case.name, creator: d.creator.displayName, coverUrl: d.series.coverUrl, photoCount: d.series.photoCount };
  const until = me.selfExcludedUntil && new Date(me.selfExcludedUntil) > new Date() ? new Date(me.selfExcludedUntil) : null;
  const blocked = !d.case.active || !!until;
  const discount = Math.round((1 - d.case.bundlePriceCents / (d.case.priceCents * 10)) * 100);
  const play = (quantity: 1 | 10) => onPlay({ kind: "open", slug: d.case.slug, quantity, seriesSlug: d.series.slug, seriesTitle: d.series.title, caseName: d.case.name });

  return (
    <article className="vc-boxpage">
      <a className="vc-back" href={hrefOf({ v: "store" })}>Retour aux rayons</a>

      <div className="vc-boxgrid">
        <div className={`vc-boxpair${back ? " is-back" : ""}`}>
          <BoxFront b={b} className="vc-front-big" />
          <BoxBack d={d} />
          <button type="button" className="vc-flip" onClick={() => setBack((x) => !x)} aria-pressed={back}>
            {back ? "Voir la jaquette" : "Retourner la boîte"}
          </button>
        </div>

        <aside className="vc-counter" aria-label="Comptoir">
          <div className="vc-letterboard" aria-hidden="true">
            <span>Tarifs</span>
            <span>1 K7 … {eur(d.case.priceCents)}</span>
            <span>Coffret 10 … {eur(d.case.bundlePriceCents)}</span>
          </div>
          <h1 className="vc-counter-title">{d.series.title}</h1>
          <p className="vc-counter-by">{d.case.name.split(/\s+[—–-]\s+/)[1] ?? "Standard"} · par <b>{clean(d.creator.displayName)}</b></p>
          {d.collection && (
            <p className="vc-counter-owned">Chez toi : <b>{d.collection.owned}/{d.collection.total}</b> photos · {d.collection.shardBalance} éclats{d.collection.completedAt && <span className="vc-done">Complète</span>}</p>
          )}

          <div className="vc-rent">
            <button className="vc-btn vc-btn-hot vc-btn-big" disabled={blocked} onClick={() => play(1)}>
              Louer la cassette<small>{eur(d.case.priceCents)}</small>
            </button>
            <button className="vc-btn vc-btn-big" disabled={blocked} onClick={() => play(10)}>
              Coffret 10 cassettes<small>{eur(d.case.bundlePriceCents)}{discount > 0 && <em> soit −{discount} %</em>}</small>
            </button>
          </div>
          {!d.case.active && <p className="vc-blocked">Retirée du rayon : plus en location.</p>}
          {until && <p className="vc-blocked">Carte suspendue à votre demande jusqu&apos;au {until.toLocaleDateString("fr-FR")}.</p>}
          {d.me?.spendAlert && (
            <p className="vc-postit">
              Cette semaine : {eur(d.me.weeklySpentCents)}{d.me.weeklySpendLimitCents != null ? ` sur ${eur(d.me.weeklySpendLimitCents)}` : ""}.
              {" "}On souffle un peu ? <Link href="/">Faire une pause</Link>
            </p>
          )}
          <p className="vc-fine">
            En louant, vous demandez la livraison immédiate du contenu et renoncez au droit de rétractation (<Link href="/legal/cgv">CGV</Link>).
            Tirage aléatoire, sans valeur monétaire (<Link href="/legal/jeu-responsable">probabilités</Link>). Paiement simulé en local.
          </p>
        </aside>
      </div>

      <section className="vc-boxseries" aria-labelledby="vc-boxseries-title">
        <h2 id="vc-boxseries-title" className="vc-placard vc-placard-yellow">Toute la série</h2>
        {col ? <SeriesShelf col={col} previews={d.previews} /> : <p className="vc-wait">On compte les cassettes…</p>}
      </section>
    </article>
  );
}

/** The back of the sleeve: tagline, stills, the technical block (odds) and the rewind counters (pity). */
function BoxBack({ d }: { d: CaseData }) {
  const me = d.me;
  const counters = me ? [
    { label: d.guaranteeTier.label, color: d.guaranteeTier.color, every: d.pity.rareEvery, left: me.rareGuaranteedIn },
    { label: d.topTier.label, color: d.topTier.color, every: d.pity.hard, left: me.legendaryGuaranteedIn },
  ].filter((r) => r.every < PITY_DISABLED) : [];
  return (
    <div className="vc-backside">
      <p className="vc-back-tag">{d.series.description ?? `${d.series.photoCount} photos, une seule cassette à la fois.`}</p>

      {d.previews.length > 0 && (
        <div className="vc-stills" aria-label="Extraits">
          {d.previews.slice(0, 3).map((p) => (
            <figure key={p.id}><img src={p.previewUrl} alt="" loading="lazy" draggable={false} /><figcaption style={{ color: p.rarity.color }}>{p.rarity.label}</figcaption></figure>
          ))}
        </div>
      )}

      <table className="vc-spec">
        <caption>Durée {d.series.photoCount} photos · Couleur · Secam · Mono</caption>
        <thead><tr><th scope="col">Image</th><th scope="col">Copies</th><th scope="col">Taux</th><th scope="col">Avec garantie</th></tr></thead>
        <tbody>
          {d.rarities.map((r) => (
            <tr key={r.key}>
              <th scope="row"><i className="vc-dot" style={{ background: r.color }} />{r.label}</th>
              <td>{r.photoCount}</td><td>{pct(r.baseRate)}</td><td>{pct(r.consolidatedRate)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {counters.length > 0 && (
        <div className="vc-rewind">
          <p className="vc-rewind-title">Rembobinez SVP</p>
          {counters.map((c) => (
            <p key={c.label} className="vc-rewind-row">
              <span className="vc-odometer" aria-hidden="true">{String(c.left).padStart(4, "0").split("").map((n, i) => <i key={i}>{n}</i>)}</span>
              <span><b style={{ color: c.color }}>{c.label}</b> garantie dans {c.left} {c.left > 1 ? "locations" : "location"}</span>
            </p>
          ))}
        </div>
      )}

      <div className="vc-back-foot">
        <Barcode seed={hash(d.case.slug)} digits={`3 ${String(hash(d.case.slug)).padStart(10, "0").slice(0, 6)} ${String(hash(d.series.slug)).slice(0, 6)}`} />
        <p>© {new Date().getFullYear()} {clean(d.creator.displayName)}. Location uniquement, copie et diffusion interdites. <span className="vc-18">18</span></p>
      </div>
    </div>
  );
}
