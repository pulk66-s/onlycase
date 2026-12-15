import Link from "next/link";
import { connection } from "next/server";
import { Suspense, type CSSProperties, type ReactNode } from "react";
import { Footer } from "@/components/footer";
import type { Locale } from "@/i18n/config";
import type { FlagKey } from "@/lib/flags";
import { localeHref } from "@/lib/public-paths";
import { isEnabled } from "@/server/flags";

/**
 * Welcome booklet: a French-only page, prerendered. Only the small islands that depend on a feature flag (the "Bientôt"
 * badges, a few sentences) read it at request time, each in its own Suspense boundary, like the legal texts' `WithFlag`.
 */

const RARITIES = [
  { key: "COMMON", name: "Common", base: 60, real: 57.1, shards: 1 },
  { key: "UNCOMMON", name: "Uncommon", base: 25, real: 23.8, shards: 3 },
  { key: "RARE", name: "Rare", base: 10, real: 12.3, shards: 10 },
  { key: "EPIC", name: "Epic", base: 4, real: 5.0, shards: 30 },
  { key: "LEGENDARY", name: "Legendary", base: 1, real: 1.8, shards: 100 },
] as const;

const pct = (n: number) => `${n.toLocaleString("fr-FR")} %`;
const rarityVar = (key: string) => ({ "--c": `var(--r-${key})` }) as CSSProperties;

/** Shown next to a feature whose flag is still off; nothing once it is on. */
function Soon({ flag }: { flag: FlagKey }) {
  return <Suspense fallback={null}><SoonGate flag={flag} /></Suspense>;
}

async function SoonGate({ flag }: { flag: FlagKey }) {
  await connection();
  return (await isEnabled(flag)) ? null : <span className="lv-soon" title="Déjà prête, l'équipe l'ouvre pendant la bêta">Bientôt</span>;
}

/** `on` while the flag is on, `off` otherwise (nothing until the flag is read). */
function ByFlag({ flag, on, off }: { flag: FlagKey; on: ReactNode; off: ReactNode }) {
  return <Suspense fallback={null}><ByFlagGate flag={flag} on={on} off={off} /></Suspense>;
}

async function ByFlagGate({ flag, on, off }: { flag: FlagKey; on: ReactNode; off: ReactNode }) {
  await connection();
  return <>{(await isEnabled(flag)) ? on : off}</>;
}

function Steps({ items }: { items: ReactNode[] }) {
  return (
    <ol className="lv-steps">
      {items.map((s, i) => <li key={i}><span className="lv-num">{i + 1}</span><div>{s}</div></li>)}
    </ol>
  );
}

function Card({ icon, title, children, flag, wide }: { icon: string; title: string; children: ReactNode; flag?: FlagKey; wide?: boolean }) {
  return (
    <article className={`lv-card${wide ? " wide" : ""}`}>
      <h3><span className="lv-ico" aria-hidden>{icon}</span>{title}{flag && <Soon flag={flag} />}</h3>
      {children}
    </article>
  );
}

function Chapter({ id, kicker, title, lead, tone, children }: { id: string; kicker: string; title: string; lead: string; tone?: "creator"; children: ReactNode }) {
  return (
    <section id={id} className={`lv-chapter${tone ? ` ${tone}` : ""}`}>
      <header className="lv-chead">
        <span className="lv-kicker">{kicker}</span>
        <h2>{title}</h2>
        <p>{lead}</p>
      </header>
      {children}
    </section>
  );
}

const TABS = [
  ["🧭", "Explorer", "Tirages en vente, recherche, filtres, favoris, recommandations, top créateurs"],
  ["🗂️", "Collection", "Vos photos, votre progression, vos éclats, le craft et le décraft"],
  ["🔁", "Échanges", "Troquer vos doublons avec les autres membres"],
  ["✉️", "Messages", "Vos conversations avec les créateurs"],
  ["🎨", "Studio", "Devenir créateur et publier ses collections"],
  ["⚖️", "Équité", "Vérifier ses tirages et lire les statistiques publiques"],
  ["👤", "Profil", "Compte, abonnements, séries, parrainage, limites, factures, données"],
  ["🧪", "Espace bêta", "Feedback, idées de fonctionnalités, quêtes et classement"],
] as const;

const EFFECT_STAGES = ["Toucher", "Charge", "Paliers de rareté", "Suspense", "Ouverture", "Révélation des cartes", "Collection complète"];

/** The OnlyCase Discord server (guild id 1582460031658627232); the link opens it for members. */
const DISCORD_URL = "https://discord.com/channels/1582460031658627232";

const FAQ: [string, ReactNode][] = [
  ["Est-ce que je paie vraiment pendant la bêta ?", "Non : les achats utilisent de l'argent fictif, et les versements aux créateurs ne sont pas encore branchés."],
  ["Puis-je choisir la photo que je tire ?", "Non, chaque ouverture est un tirage au hasard. Dans la rareté tirée, les photos qui vous manquent passent en premier, et la pitié garantit une Legendary au plus tard à la 90ᵉ ouverture."],
  ["Que deviennent mes doublons ?", "Vous les échangez avec d'autres membres, ou vous les transformez en éclats pour fabriquer des cases gratuites. Vous gardez toujours au moins un exemplaire de chaque photo."],
  ["Comment savoir si un tirage est honnête ?", "Onglet Équité : révélez votre graine et chaque tirage est recalculé devant vous."],
  ["Une fonction décrite ici n'apparaît pas dans mon app.", "Elle porte sans doute le badge Bientôt : elle est prête, et l'équipe l'ouvrira pendant la bêta."],
  ["Pourquoi ma collection n'est-elle pas encore en ligne ?", "Un modérateur la relit d'abord. Si elle vous est renvoyée, sa note s'affiche dans le Studio."],
  ["Je veux faire une pause.", "Profil → Ma limite de dépenses (Pause à 0 €) ou Auto-exclusion de 7 à 180 jours."],
  ["Où trouver de l'aide ?", "Le bouton ? en haut de l'écran ouvre le guide pas à pas, aussi disponible sur la page publique /aide. Pour un bug ou une idée : le bouton Bêta · Feedback, qui vous rapporte des points. Pour parler à l'équipe : le serveur Discord OnlyCase."],
];

export function Livret({ locale }: { locale: Locale }) {
  const href = (p: string) => localeHref(locale, p);
  return (
    <div className="lv" lang="fr">
      <header className="lv-top">
        <Link href={href("/")} className="logo">Only<b>Case</b></Link>
        <nav className="lv-toc" aria-label="Sommaire">
          <a href="#demarrer">Démarrer</a>
          <a href="#membre">Membre</a>
          <a href="#createur">Créateur</a>
          <a href="#regles">Règles</a>
          <a href="#faq">FAQ</a>
          <a href="#contact">Contact</a>
        </nav>
        <Link href={href("/#auth")} className="btn btn-primary btn-sm">Rejoindre la bêta</Link>
      </header>

      {/* ---------- Hero ---------- */}
      <section className="lv-hero">
        <div className="lv-hero-text">
          <span className="lv-pill">Livret d&apos;accueil · Bêta fermée</span>
          <h1>Ouvrez des cases.<br />Complétez des collections.<br /><em>Ou créez les vôtres.</em></h1>
          <p>
            OnlyCase est une plateforme de cases photo : chaque ouverture révèle au hasard une photo de la collection d&apos;un
            créateur, avec 5 raretés, une garantie anti-malchance et un tirage vérifiable.
          </p>
          <div className="lv-facts">
            <span>💶 Argent fictif pendant la bêta</span>
            <span>🛡️ Contenu tout public (SFW)</span>
            <span>🔞 Réservé aux 18 ans et plus</span>
          </div>
          <div className="lv-paths">
            <a href="#membre" className="lv-path">
              <span className="lv-path-ico" aria-hidden>🃏</span>
              <b>Je collectionne</b>
              <span>Le livret membre, de la première case à la collection complète →</span>
            </a>
            <a href="#createur" className="lv-path creator">
              <span className="lv-path-ico" aria-hidden>📸</span>
              <b>Je crée</b>
              <span>Le livret créateur : publier, fidéliser, suivre ses ventes →</span>
            </a>
          </div>
        </div>
        <div className="lv-fan" aria-hidden>
          {(["RARE", "LEGENDARY", "EPIC"] as const).map((k, i) => (
            <div key={k} className={`lv-fcard c${i}${k === "LEGENDARY" ? " foil" : ""}`} style={rarityVar(k)}>
              <span className="lv-fcard-r">{k === "LEGENDARY" ? "Legendary" : k === "EPIC" ? "Epic" : "Rare"}</span>
              <span className="lv-fcard-n">#{[12, 1, 7][i]}</span>
            </div>
          ))}
        </div>
      </section>

      <main className="lv-main">
        {/* ---------- Démarrer ---------- */}
        <Chapter id="demarrer" kicker="Prise en main" title="Rejoindre la bêta et se repérer" lead="Un compte est obligatoire, et pendant la bêta il s'obtient sur demande d'accès validée à la main.">
          <div className="lv-grid two">
            <Card icon="🎟️" title="Rejoindre la bêta">
              <Steps items={[
                <>Sur <b>onlycase.fr</b>, remplissez la demande d&apos;accès : prénom, nom, pseudo souhaité et e-mail (visibles par l&apos;équipe seulement).</>,
                <>L&apos;équipe examine chaque demande et vous écrit dès qu&apos;elle est acceptée, avec un lien pour créer votre compte.</>,
                <>Choisissez un pseudo et un mot de passe (10 caractères minimum), cochez « 18 ans ou plus » et acceptez les CGU.</>,
                <>Confirmez votre e-mail avec le lien reçu (valable 24 h). Un e-mail de bienvenue rappelle les règles de la bêta.</>,
              ]} />
              <p className="lv-note">Connexion Google possible avec l&apos;adresse invitée. Mot de passe oublié : lien valable 1 h, toutes les sessions sont déconnectées. Une session dure 30 jours.</p>
            </Card>
            <Card icon="🧩" title="La barre du haut">
              <ul className="lv-keys">
                <li><kbd>?</kbd>ouvre le guide d&apos;aide, depuis n&apos;importe quel écran</li>
                <li><kbd>🐞</kbd><span><b>Bêta · Feedback</b> signale un bug ou propose une idée</span></li>
                <li><kbd>★</kbd>le menu des points bêta : votre niveau et vos quêtes</li>
                <li><kbd>⚙︎</kbd>apparence : roue de couleurs et mode sombre, sur cet appareil</li>
                <li><kbd>●</kbd>des badges signalent messages non lus, offres d&apos;échange et quêtes à réclamer</li>
              </ul>
              <p className="lv-note">
                Les comptes <b>[Bot]</b> sont des créateurs de démonstration.{" "}
                <b>Astuces de démarrage</b> <Soon flag="onboardingTips" /> : une carte de bienvenue, puis une astuce la première fois que vous ouvrez chaque écran (Profil → Aide et astuces pour les rejouer).
              </p>
            </Card>
          </div>
          <h3 className="lv-sub">Les onglets <small>en bas sur mobile, à gauche sur ordinateur</small></h3>
          <div className="lv-tabs">
            {TABS.map(([ico, name, desc]) => (
              <div key={name} className="lv-tab">
                <span className="lv-tab-ico" aria-hidden>{ico}</span>
                <b>{name}{name === "Échanges" && <Soon flag="trading" />}</b>
                <span>{desc}</span>
              </div>
            ))}
          </div>
        </Chapter>

        {/* ---------- Livret membre ---------- */}
        <Chapter id="membre" kicker="Livret membre" title="Ouvrir, collectionner, échanger" lead="Un membre ouvre des cases, complète des collections, échange ses doublons et suit ses créateurs préférés, en gardant toujours la main sur ses dépenses.">
          <div className="lv-grid two">
            <Card icon="📦" title="Ouvrir une case">
              <Steps items={[
                <>Dans <b>Explorer</b>, touchez un tirage : collection, créateur, photos à collectionner et celles qui vous manquent.</>,
                <><b>Ouvrir · prix</b> pour une case, ou <b>×10</b> pour dix cases, moins chères qu&apos;à l&apos;unité (−10 % par défaut).</>,
                <>À la première ouverture, cochez la renonciation au droit de rétractation. Un lot de 10 demande une confirmation.</>,
                <>Déchirez le paquet ou retournez chaque carte (<b>Tout révéler</b> en ×10). Les légendaires ont leur propre cinématique.</>,
                <><span className="lv-tag new">NOUVEAU !</span> pour une photo inédite, <span className="lv-tag">Doublon</span> pour un exemplaire de plus.</>,
              ]} />
            </Card>
            <Card icon="🎯" title="Sur la page d'un tirage">
              <ul className="lv-list">
                <li><b>Aperçu</b> flouté choisi par le créateur</li>
                <li><b>Vos probabilités</b> : taux annoncés et taux réels</li>
                <li>Le compteur de <b>pitié</b></li>
                <li>Votre <b>portefeuille</b> : éclats et dépenses sur 7 jours</li>
                <li>En grand : plein écran, vidéos avec le son, et <b>⚑ Signaler</b> si un contenu pose problème</li>
              </ul>
            </Card>
          </div>

          {/* Odds */}
          <div className="lv-panel">
            <div className="lv-panel-head">
              <h3><span className="lv-ico" aria-hidden>🎲</span>Probabilités, pitié et foils</h3>
              <p>Chaque tirage affiche ses taux avant l&apos;achat. Avec les réglages par défaut :</p>
            </div>
            <div className="lv-stack" role="img" aria-label="Répartition des raretés : Common 60 %, Uncommon 25 %, Rare 10 %, Epic 4 %, Legendary 1 %">
              {RARITIES.map((r) => <span key={r.key} style={{ ...rarityVar(r.key), flexGrow: r.base }} />)}
            </div>
            <div className="lv-odds">
              <div className="lv-odds-row head"><span>Rareté</span><span>Taux de base</span><span>Taux réel avec pitié</span><span>Éclats / doublon</span></div>
              {RARITIES.map((r) => (
                <div key={r.key} className="lv-odds-row" style={rarityVar(r.key)}>
                  <span className="lv-rname"><i />{r.name}</span>
                  <span className="lv-bar"><i style={{ width: `${(r.base / 60) * 100}%` }} />{pct(r.base)}</span>
                  <span className="lv-bar real"><i style={{ width: `${(r.real / 60) * 100}%` }} />{pct(r.real)}</span>
                  <span className="lv-shard">✦ {r.shards}</span>
                </div>
              ))}
            </div>

            <h4 className="lv-h4">La pitié, ouverture après ouverture</h4>
            <div className="lv-pity" role="img" aria-label="Rare ou mieux toutes les 10 ouvertures, pitié douce à partir de la 76e, Legendary garantie à la 90e">
              <div className="lv-pity-track">
                <span className="soft" style={{ left: `${(75 / 90) * 100}%` }} />
                {[10, 20, 30, 40, 50, 60, 70, 80].map((n) => <i key={n} style={{ left: `${(n / 90) * 100}%` }} />)}
              </div>
              <div className="lv-pity-nums">
                <b style={{ left: `${(10 / 90) * 100}%` }}>10</b>
                <b style={{ left: `${(76 / 90) * 100}%` }}>76</b>
                <b className="end">90</b>
              </div>
              <div className="lv-pity-legend">
                <span><b>10</b>Au moins une Rare ou mieux toutes les 10 ouvertures</span>
                <span><b>76</b>Pitié douce : vos chances de Legendary montent de 6 points par ouverture</span>
                <span><b>90</b>Legendary garantie au plus tard à la 90ᵉ ouverture</span>
              </div>
            </div>
            <div className="lv-grid three tight">
              <div className="lv-mini"><b>Les manquantes d&apos;abord</b><span>Dans la rareté tirée, les photos qui vous manquent sortent en priorité.</span></div>
              <div className="lv-mini foil"><b>Foil · 1 chance sur 20 <Soon flag="foils" /></b><span>Une version brillante à reflet arc-en-ciel, quelle que soit la rareté.</span></div>
              <div className="lv-mini"><b>Réglages du créateur</b><span>Un créateur peut définir ses propres raretés et garanties ; la page du tirage affiche toujours les siennes.</span></div>
            </div>
          </div>

          <div className="lv-grid two">
            <Card icon="🗂️" title="Votre collection">
              <ul className="lv-list">
                <li>Toutes vos séries, en cours puis complètes, avec une recherche par série ou créateur.</li>
                <li>Progression, doublons et éclats ✦ ; la barre passe au vert quand la série est complète.</li>
                <li>Filtres : Toutes, Possédées, Manquantes, et par rareté. Les manquantes sont hachurées.</li>
                <li>Compléter une série débloque sa <b>photo bonus</b> 🎁.</li>
                <li><b>Compléter la collection</b> : acheter, fabriquer une case et gérer ses doublons sans quitter l&apos;écran.</li>
              </ul>
            </Card>
            <Card icon="✦" title="Éclats, craft et décraft" flag="decraft">
              <div className="lv-flow">
                <span className="lv-node">🃏 Doublon</span>
                <span className="lv-arrow">Décrafter</span>
                <span className="lv-node shard">✦ Éclats</span>
                <span className="lv-arrow">Fabriquer</span>
                <span className="lv-node">📦 Case gratuite</span>
              </div>
              <p>Un doublon n&apos;est jamais perdu : il vaut 1, 3, 10, 30 ou 100 éclats selon sa rareté. Une case coûte environ dix doublons moyens (<b>Compléter la collection → Fabriquer</b>).</p>
              <p className="lv-note">
                Vous gardez toujours au moins un exemplaire de chaque photo, et une foil n&apos;est jamais transformée en éclats.{" "}
                <ByFlag flag="shardsOnDecraftOnly"
                  on="Un doublon tiré rejoint votre collection : il ne rapporte ses éclats qu'au décraft, une seule fois."
                  off={<>Bientôt, un doublon tiré ne rapportera ses éclats qu&apos;au décraft, une seule fois.</>} />
              </p>
            </Card>
          </div>

          <div className="lv-grid three">
            <Card icon="🔁" title="Échanger" flag="trading">
              <p>Photo contre photo, jamais d&apos;argent ni d&apos;éclats.</p>
              <Steps items={[
                <><b>Échanges → Trouver un échange</b> : les membres qui ont les doubles qui vous manquent.</>,
                <><b>Proposer</b> : jusqu&apos;à 5 photos de chaque côté.</>,
                <>L&apos;autre membre accepte ou refuse : l&apos;échange est immédiat.</>,
              ]} />
              <p className="lv-note">Doublons uniquement · offre valable 7 jours · 10 offres en attente max · pas de photo bonus · une foil reste foil.</p>
            </Card>
            <Card icon="🔎" title="Trouver des créateurs">
              <ul className="lv-list">
                <li><b>Recherche</b> par nom ou @pseudo, au fil de la frappe.</li>
                <li><b>Filtres</b> : prix, récents, mes abonnements, ma collection, craftables.</li>
                <li><b>Favoris ★</b> et <b>Recommandé pour vous</b>, avec la raison.</li>
                <li><b>Top créateurs</b> : compte des personnes, jamais l&apos;argent dépensé ; mis à jour chaque jour à 6 h.</li>
                <li><b>Page créateur</b> publique : bio, badge ✓, tirages, abonnements, série, ✉ Message.</li>
              </ul>
            </Card>
            <Card icon="🔔" title="Abonnements">
              <p>Des cases créditées à intervalle régulier, à ouvrir quand vous voulez ; certains sont gratuits.</p>
              <Steps items={[
                <>Choisissez une formule dans <b>S&apos;abonner à ce tirage</b>.</>,
                <><b>Ouvrir avec mon abonnement</b> quand vous voulez (×10 dès 10 cases en réserve).</>,
                <><b>Profil → Mes abonnements</b> : renouvellement, annuler ou reprendre.</>,
              ]} />
              <p className="lv-note">Les renouvellements comptent dans votre limite de dépense. Résiliation guidée avec e-mail de confirmation <Soon flag="subscriptionCancellation" /></p>
            </Card>
            <Card icon="🔥" title="Séries quotidiennes" flag="streaks">
              <p>Touchez <b>Pointer aujourd&apos;hui</b> sur la page d&apos;un créateur ou dans <b>Profil → Mes séries</b>. Certains paliers offrent des cases (<b>Ouvrir ma récompense</b>).</p>
              <div className="lv-streak" aria-hidden>{[1, 2, 3, 4, 5, 6, 7].map((d) => <span key={d} className={d === 7 ? "gift" : ""}>{d === 7 ? "🎁" : "🔥"}</span>)}</div>
              <p className="lv-note">Un jour manqué et la série repart de zéro. Les journées suivent l&apos;heure de Paris.</p>
            </Card>
            <Card icon="🤝" title="Parrainage" flag="referrals">
              <p><b>Profil → Parrainage</b> donne votre lien et votre code. Chaque ami qui crée son compte avec et confirme son e-mail vous offre un crédit : une case gratuite du tirage de votre choix.</p>
            </Card>
            <Card icon="✉️" title="Messagerie" flag="messaging">
              <ul className="lv-list">
                <li><b>✉ Message</b> sur la page d&apos;un créateur ; l&apos;onglet Messages les regroupe. 2 000 caractères par message.</li>
                <li><b>Signaler</b> un message envoie le message et son contexte à la modération.</li>
                <li><b>Bloquer</b> coupe la conversation ; Débloquer annule.</li>
              </ul>
            </Card>
          </div>

          {/* Fairness */}
          <div className="lv-panel dark">
            <div className="lv-panel-head">
              <h3><span className="lv-ico" aria-hidden>🔐</span>Un tirage vérifiable</h3>
              <p>L&apos;empreinte de la graine serveur est publiée avant vos tirages, vous choisissez votre graine client après, et chaque tirage combine les deux.</p>
            </div>
            <div className="lv-proof">
              <div className="lv-proof-in">
                <span><small>Publiée avant</small>Graine serveur <code>sha256(…)</code></span>
                <span><small>Choisie par vous</small>Graine client</span>
              </div>
              <span className="lv-proof-op">HMAC-SHA256</span>
              <div className="lv-proof-out">
                <span>Rareté</span><span>Photo</span><span>Foil</span>
              </div>
            </div>
            <Steps items={[
              <>Dans <b>Équité</b>, modifiez si vous voulez votre graine client.</>,
              <>Ouvrez des cases normalement.</>,
              <><b>Révéler et renouveler la graine</b> : tous les tirages de cette graine sont recalculés. <b>Vérifier</b> relance le calcul d&apos;une ancienne graine à tout moment.</>,
            ]} />
          </div>

          <div className="lv-grid three">
            <Card icon="⚔️" title="Combat de cartes" flag="combat">
              <p>Jouez vos photos en solo contre trois entraîneurs : Capucine, Basile et Inès. Un deck de 5 cartes, mêmes stats quelle que soit la rareté.</p>
              <p className="lv-note">Aucune mise, aucun hasard : les victoires rapportent des badges et débloquent le niveau suivant. Seules les collections autorisées par leur créateur sont jouables.</p>
            </Card>
            <Card icon="👤" title="Profil et compte">
              <ul className="lv-list">
                <li><b>Réglages</b> : pseudo, mot de passe, langue (français, anglais<ByFlag flag="lang_es" on=", espagnol" off={null} />), notifications.</li>
                <li><b>Suivi</b> : tirages par rareté, 50 dernières ouvertures, factures.</li>
                <li><b>Données</b> : tout exporter, ou supprimer son compte (immédiat).</li>
                <li>Double authentification <Soon flag="twoFactor" /> et alerte de connexion depuis un nouvel appareil <Soon flag="loginAlerts" /></li>
              </ul>
            </Card>
            <Card icon="🧘" title="Garder le contrôle">
              <div className="lv-limit" aria-hidden>
                <span className="lv-limit-bar"><i /></span>
                <span className="lv-limit-scale"><b>0 €</b><b>10</b><b>25</b><b>50</b><b>100</b><b>500 €</b></span>
              </div>
              <ul className="lv-list">
                <li><b>Limite de dépense</b> sur 7 jours glissants. <b>Pause (0 €)</b> bloque tout achat. Une baisse est immédiate, une hausse attend 48 h.</li>
                <li><b>Auto-exclusion</b> : 7, 30, 90 ou 180 jours, prolongeable mais jamais levée avant la fin.</li>
              </ul>
              <p className="lv-note">Besoin d&apos;aide ? Joueurs Info Service : <a href="tel:+33974751313">09 74 75 13 13</a>.</p>
            </Card>
          </div>

          <div className="lv-panel beta">
            <div className="lv-panel-head">
              <h3><span className="lv-ico" aria-hidden>🧪</span>Espace bêta : chaque retour rapporte des points</h3>
            </div>
            <div className="lv-grid four tight">
              <div className="lv-mini"><b>🐞 Feedback</b><span>Joint l&apos;écran où vous êtes. Mineur 5 · Utile 15 · Majeur 30 · Critique 50 points.</span></div>
              <div className="lv-mini"><b>💡 Idées <Soon flag="featureRequests" /></b><span>Proposez, votez, suivez. +10 quand l&apos;idée est acceptée, +20 quand elle est livrée.</span></div>
              <div className="lv-mini"><b>🎯 Quêtes <Soon flag="quests" /></b><span>3 du jour, 3 de la semaine, et un arbre de défis jusqu&apos;à « Maître d&apos;OnlyCase ».</span></div>
              <div className="lv-mini"><b>🏆 Classement</b><span>Votre score, votre niveau (de Nouveau venu à Mythique) et votre rang parmi les testeurs.</span></div>
            </div>
          </div>
        </Chapter>

        {/* ---------- Livret créateur ---------- */}
        <Chapter id="createur" tone="creator" kicker="Livret créateur" title="Publier, fidéliser, vendre" lead="N'importe quel membre peut devenir créateur en quelques secondes, publier des collections de photos, les vendre en cases et fidéliser ses membres. Tout se passe dans l'onglet Studio.">
          <div className="lv-grid two">
            <Card icon="✨" title="Devenir créateur" flag="studio">
              <Steps items={[
                <>Ouvrez <b>Studio → Devenir créateur</b>.</>,
                <>Choisissez votre identifiant public : 3 à 24 caractères (a-z, 0-9, _). <b>Il est définitif.</b></>,
                <>Nom affiché (2 à 40 caractères) et bio facultative (300 caractères).</>,
                <>Acceptez les conditions créateurs, puis <b>Activer le mode créateur</b>.</>,
              ]} />
              <p className="lv-note">
                <ByFlag flag="kycVerification"
                  on={<><b>Vérifier mon identité</b> passe par un prestataire de vérification ; seul le résultat est conservé, et elle est requise pour soumettre une collection.</>}
                  off={<><b>Vérifier mon identité</b> passera par un prestataire de vérification ; pendant la bêta, elle est suspendue.</>} />
              </p>
            </Card>
            <Card icon="🖼️" title="Publier une première collection">
              <Steps items={[
                <>Un titre, puis <b>+ Créer</b>.</>,
                <><b>+ Ajouter des photos</b> : JPEG, PNG ou WebP, 12 Mo max, de 5 à 60 photos.</>,
                <>Une rareté par photo : le studio affiche la part des ouvertures de chacune.</>,
                <><b>Prix par ouverture</b> de 0,99 à 99,99 € ; le lot de 10 est proposé à −10 %.</>,
                <>Certifiez les droits et le consentement des personnes représentées, majeures, puis <b>Soumettre pour revue</b>.</>,
              ]} />
            </Card>
          </div>

          <div className="lv-review" aria-label="Statuts d'une collection">
            <span className="st draft">Brouillon</span>
            <span className="lv-arrow">Soumettre</span>
            <span className="st review">En cours de revue</span>
            <span className="lv-arrow">Modérateur</span>
            <span className="st live">En ligne</span>
            <p>Une collection renvoyée affiche la note du modérateur ; <b>Retirer de la revue</b> permet de la modifier. Après soumission, photos et raretés sont figées. En ligne, vous pouvez encore ajouter des photos dans une rareté existante, chacune validée avant d&apos;entrer dans le tirage.</p>
          </div>

          <h3 className="lv-sub">Plus de personnalisation <small>vue complète</small></h3>
          <div className="lv-tiles">
            <div><b>Présentation</b><span>Description (500 caractères) et couverture non explicite dans Explorer</span></div>
            <div><b>Médias</b><span>Photos, GIF animés, vidéos MP4 ou WebM jusqu&apos;à 50 Mo</span></div>
            <div><b>Raretés</b><span>2 à 7 raretés : nom, couleur, éclats par doublon, ordre</span></div>
            <div><b>Aperçu</b><span>Jusqu&apos;à 6 photos montrées floutées sur la page du tirage</span></div>
            <div><b>Bonus</b><span>Une photo réservée à ceux qui complètent la série</span></div>
            <div><b>Tirages</b><span>Plusieurs tirages par collection, chacun avec son prix ×1 et ×10</span></div>
            <div><b>Probabilités</b><span>Suggestion automatique ou réglage à la main, verrouillées au premier achat</span></div>
            <div><b>Garanties</b><span>Rareté max garantie (ouverture 10 à 1000), rareté min toutes les 2 à 1000</span></div>
            <div><b>Combat <Soon flag="combat" /></b><span>Autoriser le jeu des photos en combat, révocable à tout moment</span></div>
          </div>

          <div className="lv-panel creator">
            <div className="lv-panel-head">
              <h3><span className="lv-ico" aria-hidden>🎆</span>Studio d&apos;effets</h3>
              <p>Chaque tirage peut avoir son animation d&apos;ouverture : <b>Vue complète → Effets d&apos;ouverture → Personnaliser l&apos;ouverture</b>. Partez d&apos;un thème, ou copiez l&apos;effet d&apos;un autre tirage.</p>
            </div>
            <ol className="lv-stages">{EFFECT_STAGES.map((s) => <li key={s}>{s}</li>)}</ol>
            <div className="lv-grid three tight">
              <div className="lv-mini"><b>4 modes par étape</b><span>Plateforme, Ajouter par-dessus, Remplacer, ou Aucun.</span></div>
              <div className="lv-mini"><b>Couches</b><span>Jusqu&apos;à 4 couches de particules et 4 de son, plus tremblement, zoom, flash, vibration.</span></div>
              <div className="lv-mini"><b>Testez</b><span><b>Aperçu ×1</b> et <b>Aperçu ×10</b> avant de publier.</span></div>
            </div>
          </div>

          <div className="lv-grid three">
            <Card icon="🔔" title="Abonnements">
              <p><b>+ Nouvel abonnement</b> : gratuit ou de 0,99 à 199,99 € par période, 1 à 30 cases, quotidien, hebdo, mensuel ou personnalisé (1 à 90 jours).</p>
              <p className="lv-note">5 actifs max · une modification ne vaut que pour les nouveaux abonnés · Retirer arrête les inscriptions.</p>
            </Card>
            <Card icon="🔥" title="Objectifs de série" flag="streaks">
              <p><b>+ Nouvel objectif</b> : tirage offert, 2 à 365 jours d&apos;affilée, 1 à 10 cases offertes. <b>Répéter</b> récompense à chaque palier.</p>
              <p className="lv-note">5 objectifs actifs max ; le studio montre combien de membres sont en série chez vous.</p>
            </Card>
            <Card icon="🌐" title="Page publique et messages">
              <p><b>Ma page publique</b> montre votre page telle que les membres la voient, indexée par les moteurs de recherche (/creators/votre-identifiant). Les membres vous y écrivent, vous répondez dans <b>Messages</b>.</p>
            </Card>
          </div>

          <div className="lv-sales">
            <div className="lv-share"><b>80 %</b><span>votre part du prix HT, hors frais de paiement, par défaut</span></div>
            <div className="lv-sales-text">
              <h3>Tableau de bord des ventes</h3>
              <p>Les 30 derniers jours comparés aux 30 précédents :</p>
              <div className="lv-kpis">
                {["Chiffre d'affaires", "Votre part", "Achats", "Panier moyen", "Acheteurs", "Nouveaux acheteurs", "Taux de rachat", "Collections complétées", "Meilleures ventes"].map((k) => <span key={k}>{k}</span>)}
              </div>
              <p className="lv-note">Pendant la bêta, les versements ne sont pas branchés : la part est indicative. Le Top créateurs vous classe selon vos collectionneurs et vos fans, jamais selon l&apos;argent dépensé.</p>
            </div>
          </div>

          <h3 className="lv-sub">Protéger vos contenus</h3>
          <div className="lv-grid three">
            <Card icon="📝" title="Autorisations des modèles" flag="modelReleases">
              <p>Listez les personnes représentées (pseudo, majeur, consentement) et joignez l&apos;autorisation signée de chacune. Stockées chiffrées ; seul un modérateur peut en ouvrir une, avec un motif inscrit au journal.</p>
            </Card>
            <Card icon="💾" title="Quotas de stockage" flag="storageQuota">
              <p>Par défaut 2 Go de fichiers par 24 h, 20 Go au total et 10 collections en brouillon à la fois, avec un message clair quand une limite est atteinte.</p>
            </Card>
            <Card icon="🔗" title="Liens de médias privés" flag="privateMedia">
              <p>Les liens vers vos photos et vidéos sont signés pour le membre connecté et expirent sous deux heures.</p>
            </Card>
          </div>
        </Chapter>

        {/* ---------- Règles ---------- */}
        <Chapter id="regles" kicker="Règles et confidentialité" title="Un espace sûr, pour tout le monde" lead="OnlyCase est réservé aux majeurs, toute collection est relue par un modérateur avant sa mise en ligne, et pendant la bêta tout contenu doit rester tout public.">
          <div className="lv-rules">
            <div><span aria-hidden>🔞</span><b>18 ans ou plus</b>et e-mail vérifié</div>
            <div><span aria-hidden>©️</span><b>Droits et consentement</b>chaque personne représentée est majeure et consentante</div>
            <div><span aria-hidden>🔁</span><b>Photo contre photo</b>jamais d&apos;échange contre de l&apos;argent</div>
            <div><span aria-hidden>🤖</span><b>Comptes [Bot]</b>des créateurs de démonstration, jamais de vraies personnes</div>
          </div>
          <div className="lv-grid two">
            <Card icon="⚑" title="Signaler un contenu">
              <p><b>⚑ Signaler</b> sur une photo, une collection entière (même sans en posséder de carte) ou un message. La collection reste en ligne jusqu&apos;à la décision d&apos;un modérateur.</p>
              <p className="lv-note">Motifs : harcèlement, contenu sexuel non désiré, menaces, spam ou arnaque, personne qui semble mineure, autre.</p>
              <p className="lv-note"><b>Contenus illicites (DSA)</b> <Soon flag="dsa" /> : une page /dsa ouverte à tous, même sans compte, avec exposé des motifs et contestation.</p>
            </Card>
            <Card icon="🔒" title="Vos données">
              <ul className="lv-list">
                <li>Seule l&apos;empreinte du mot de passe et du jeton de session est stockée.</li>
                <li><b>Télécharger mes données</b> exporte tout ; <b>Supprimer mon compte</b> efface tout immédiatement.</li>
                <li>Factures et achats sont conservés pour les obligations légales ; le reste a une durée limitée.</li>
                <li>Assistants IA comme Claude en lecture seule, avec un jeton personnel <Soon flag="mcp" /> : ils n&apos;ouvrent jamais de case.</li>
              </ul>
            </Card>
          </div>
          <div className="lv-legal">
            <span>Les textes de référence :</span>
            <Link href={href("/legal/mentions-legales")}>Mentions légales</Link>
            <Link href={href("/legal/cgu")}>CGU</Link>
            <Link href={href("/legal/cgv")}>CGV</Link>
            <Link href={href("/legal/confidentialite")}>Confidentialité</Link>
            <Link href={href("/legal/cookies")}>Cookies</Link>
            <Link href={href("/legal/jeu-responsable")}>Jeu responsable</Link>
            <Link href={href("/legal/conditions-createurs")}>Conditions créateurs</Link>
            <Link href={href("/legal/signalement")}>Signalement</Link>
          </div>
        </Chapter>

        {/* ---------- FAQ ---------- */}
        <Chapter id="faq" kicker="FAQ et aide" title="Questions fréquentes" lead="Le bouton ? en haut de l'app reprend chaque fonction pas à pas.">
          <div className="lv-faq">
            {FAQ.map(([q, a]) => <details key={q}><summary>{q}</summary><p>{a}</p></details>)}
          </div>
          <div className="lv-panel beta lv-contact" id="contact">
            <div className="lv-panel-head">
              <h3><span className="lv-ico" aria-hidden>💬</span>Nous contacter</h3>
            </div>
            <div className="lv-grid four tight">
              <div className="lv-mini"><b>💬 Discord</b><span>Parlez à l&apos;équipe et aux autres testeurs, suivez les annonces de la bêta : <a href={DISCORD_URL} target="_blank" rel="noopener noreferrer">serveur Discord OnlyCase</a>.</span></div>
              <div className="lv-mini"><b>🐞 Bêta · Feedback</b><span>Un bug ou une idée : le bouton joint l&apos;écran où vous êtes et vous rapporte des points.</span></div>
              <div className="lv-mini"><b>⚑ Signaler</b><span>Une photo, une collection ou un message qui pose problème : un modérateur le relit.</span></div>
              <div className="lv-mini"><b>? Guide</b><span>Le bouton ? en haut de l&apos;app, ou la page <Link href={href("/aide")}>/aide</Link>, reprend chaque fonction pas à pas.</span></div>
            </div>
            <p className="lv-note">Si quelqu&apos;un est en danger immédiat, contactez les services d&apos;urgence (112).</p>
          </div>
          <div className="lv-cta">
            <b>Prêt à ouvrir votre première case ?</b>
            <div className="row">
              <Link href={href("/#auth")} className="btn btn-primary">Rejoindre la bêta</Link>
              <Link href={href("/aide")} className="btn btn-outline">Guide pas à pas</Link>
            </div>
          </div>
        </Chapter>
      </main>
      <Footer />
    </div>
  );
}
