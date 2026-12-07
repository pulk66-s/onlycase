import { Suspense, type ReactNode } from "react";
import { COMPANY as C, type LegalSlug } from "@/lib/legal/company";
import { V } from "./content";
import { FOIL_CHANCE } from "@/lib/draw/foil";
import { FoilOdds, Odds } from "./odds";
import { WithFlag } from "./with-flag";

/** French versions of: cookies, jeu-responsable, conditions-createurs, signalement. */
export const CONTENT_FR_B: Partial<Record<LegalSlug, ReactNode>> = {
  cookies: (
    <>
      <p>
        {C.brand} <b>n&apos;utilise aucun cookie publicitaire, d&apos;analyse d&apos;audience ou de traçage</b>. Nous n&apos;avons donc pas
        de bandeau de consentement.
      </p>
      <h2>Ce qui est enregistré sur votre appareil</h2>
      <table>
        <thead><tr><th>Nom</th><th>Type</th><th>Finalité</th><th>Durée</th></tr></thead>
        <tbody>
          <tr><td><code>oc_session</code></td><td>Cookie</td><td>Vous maintenir connecté(e) (cookie strictement nécessaire, inaccessible à JavaScript)</td><td>30 jours maximum, ou jusqu&apos;à la déconnexion</td></tr>
          <tr><td><code>oc_oauth</code></td><td>Cookie</td><td>Sécuriser la connexion avec Google (cookie temporaire, uniquement pendant la connexion)</td><td>10 minutes</td></tr>
          <WithFlag flag="twoFactor"><tr><td><code>oc_2fa</code></td><td>Cookie</td><td>Garder en attente une connexion qui doit encore être confirmée par le code de double authentification (inaccessible à JavaScript)</td><td>10 minutes</td></tr></WithFlag>
          <tr><td><code>oc_locale</code></td><td>Cookie</td><td>Mémoriser la langue de l&apos;interface que vous avez choisie (ou celle de votre compte, à la connexion)</td><td>1 an</td></tr>
          <tr><td><code>oc_age</code></td><td>Cookie</td><td>Mémoriser que vous avez confirmé avoir 18 ans ou plus sur les pages publiques (uniquement quand le mur d&apos;âge est actif)</td><td>1 an</td></tr>
          <WithFlag flag="referrals"><tr><td><code>oc_ref</code></td><td>Cookie</td><td>Retenir le code du lien de parrainage que vous avez suivi, pour récompenser la personne qui vous a invité(e) si vous créez un compte (déposé uniquement quand vous arrivez par un tel lien, inaccessible à JavaScript)</td><td>30 jours</td></tr></WithFlag>
          <tr><td><code>oc-sound</code></td><td>Stockage local</td><td>Mémoriser votre choix d&apos;activer ou de couper le son</td><td>Jusqu&apos;à suppression</td></tr>
          <tr><td><code>oc-theme</code></td><td>Stockage local</td><td>Mémoriser les couleurs et le mode clair ou sombre de l&apos;interface (une combinaison est choisie au hasard à la première visite)</td><td>Jusqu&apos;à suppression</td></tr>
          <WithFlag flag="combat"><tr><td><code>oc-combat-deck</code></td><td>Stockage local</td><td>Mémoriser le deck de combat que vous préparez</td><td>Jusqu&apos;à suppression</td></tr></WithFlag>
          <WithFlag flag="clientErrors"><tr><td><code>oc_client_errors</code></td><td>Stockage de session</td><td>Retenir les empreintes des erreurs techniques déjà signalées depuis cet onglet, pour n&apos;envoyer chacune qu&apos;une fois (aucune donnée personnelle)</td><td>Jusqu&apos;à la fermeture de l&apos;onglet</td></tr></WithFlag>
          <tr><td><code>oc-ui</code>, <code>oc-irc-theme</code>, <code>oc-chan-style</code>, <code>oc-forum-…</code>, <code>skb-…</code></td><td>Stockage local</td><td>Comparateur d&apos;interfaces réservé à l&apos;équipe de modération : la version choisie et ses préférences d&apos;affichage</td><td>Jusqu&apos;à suppression</td></tr>
        </tbody>
      </table>
      <p>Ces éléments sont nécessaires au service ou purement fonctionnels, et exemptés de consentement. Vous pouvez les supprimer dans les paramètres de votre navigateur.</p>
      <h2>Services tiers</h2>
      <p>
        Nos pages ne chargent aucun contenu tiers : scripts, polices et images sont servis par {C.brand}. Si vous choisissez de vous connecter avec
        Google, ou si vous vérifiez votre identité pour devenir créateur, vous êtes redirigé(e) vers le site de ce prestataire, qui dépose ses propres
        cookies selon sa politique.
      </p>
    </>
  ),

  "jeu-responsable": (
    <>
      <h2>Ce qu&apos;il faut savoir</h2>
      <ul>
        <li>Le résultat de chaque caisse est aléatoire : rien ne garantit que vous obtiendrez une photo précise.</li>
        <li>Les photos et les éclats n&apos;ont aucune valeur monétaire et ne peuvent pas être revendus.</li>
        <li>L&apos;ouverture de caisses est un divertissement payant : ne dépensez que ce que vous pouvez vous permettre de perdre.</li>
        <li>Accès interdit aux mineurs.</li>
      </ul>
      <h2>Probabilités publiées</h2>
      <p>Ces chiffres sont lus en direct dans la configuration de chaque tirage actuellement en vente. Le « taux réel » est le taux à long terme, pitié comprise.</p>
      <Suspense fallback={<p>Chargement des probabilités…</p>}><Odds /></Suspense>
      <p>
        <b>Fabrication d&apos;une caisse :</b> les éclats peuvent être échangés contre une ouverture gratuite d&apos;une caisse de la même collection. Elle suit les
        mêmes probabilités et le même tirage vérifiable qu&apos;une ouverture achetée. Son coût (indiqué ci-dessus, et sur la page de la collection avant que vous
        ne confirmiez) est égal à dix fois la moyenne d&apos;éclats que rapporte un doublon de cette caisse.
      </p>
      <p>
        <b>Pitié :</b> au sein d&apos;une rareté tirée, les photos que vous ne possédez pas encore sont prioritaires. Les statistiques observées sont publiques dans l&apos;onglet « Équité ».
      </p>
      <Suspense fallback={null}><FoilOdds><p>
        <b>Foil :</b> indépendamment de la rareté, chaque ouverture a {FOIL_CHANCE * 100} % de chances de donner la version foil
        (brillante) de la photo. Elle fait partie du même tirage vérifiable.
      </p></FoilOdds></Suspense>
      <h2>Tirage vérifiable</h2>
      <p>
        Avant vos tirages, nous publions l&apos;empreinte (hash) de notre graine secrète. Chaque tirage est calculé avec celle-ci et votre graine
        client ; la graine est révélée lors de sa rotation, et vous pouvez recalculer tous vos tirages.
      </p>
      <h2>Vos outils de contrôle</h2>
      <ul>
        <li><b>Plafond de dépenses hebdomadaire</b>, à définir dans votre profil : vous pouvez l&apos;abaisser à tout moment avec effet immédiat, et une hausse ne s&apos;applique qu&apos;après un délai de réflexion de 48 heures.</li>
        <li><b>Auto-exclusion</b> de 7, 30, 90 ou 180 jours depuis votre profil : les achats et les fabrications sont bloqués et elle ne peut pas être levée avant son terme.</li>
        <li>Historique complet de vos ouvertures et de vos dépenses dans votre profil.</li>
        <li>Export de vos données et possibilité de demander la clôture de votre compte.</li>
      </ul>
      <h2>Besoin d&apos;aide ?</h2>
      <p>
        Si vous avez le sentiment de dépenser plus que prévu, faites une pause et parlez-en. En France : <b>Joueurs Info Service</b>,{" "}
        09 74 75 13 13 (appel non surtaxé, 7 jours sur 7), joueurs-info-service.fr. Vous pouvez aussi nous écrire à <V>{C.email}</V> pour
        faire clôturer votre compte.
      </p>
    </>
  ),

  "conditions-createurs": (
    <>
      <h2>1. Qui peut devenir créateur</h2>
      <p>
        Tout adulte dont l&apos;identité et la majorité ont été vérifiées. Le mode créateur peut être activé et désactivé à tout moment depuis
        l&apos;espace « Créateur » ; lorsque vous le désactivez, vos drops sont retirés de la vente, mais les photos déjà obtenues par les membres leur restent acquises.
      </p>
      <h2>2. Vos contenus</h2>
      <ul>
        <li>Vous certifiez détenir tous les droits sur les photos que vous publiez.</li>
        <li>Toutes les personnes représentées sont majeures et ont donné leur consentement écrit à la publication et à la vente de leur image. Vous conservez ces justificatifs et les fournissez sur demande.</li>
        <li>Sont interdits : tout contenu impliquant un mineur, non consenti, violent, discriminatoire, ou portant atteinte à la vie privée ou aux droits d&apos;un tiers.</li>
        <WithFlag flag="modelReleases">
          <li>
            À chaque soumission d’une collection, et avec chaque photo ajoutée à une collection en ligne, vous indiquez dans le
            studio chaque personne représentée (nom ou pseudo) et attestez qu’elle est majeure et a donné son accord écrit. Une
            attestation inexacte est un manquement grave (section 5). Vous pouvez déposer l’autorisation signée de chaque
            personne : elle est chiffrée dès sa réception et seuls nos modérateurs peuvent l’ouvrir, pour un motif précis,
            chaque ouverture étant journalisée. Vous conservez les originaux.
          </li>
          <li>Vous informez les personnes représentées que leur nom ou pseudo et leur autorisation sont transmis à OnlyCase, et leur indiquez notre politique de confidentialité.</li>
        </WithFlag>
        <li>L&apos;image de couverture d&apos;une collection est publique : elle ne doit pas être explicite.</li>
      </ul>
      <h2>3. Collections, raretés et prix</h2>
      <p>
        Vous choisissez la rareté de chaque photo et le prix de chaque tirage (de 0,99 € à 99,99 € par ouverture ; le lot de 10 coûte entre 5 et 10 fois ce prix).
        Les probabilités sont calculées automatiquement à partir des raretés utilisées et sont publiques. Une fois la collection publiée, ses photos et leurs
        raretés sont figées afin de garantir l&apos;équité des tirages ; le prix reste modifiable. Vous ne pouvez pas acheter vos propres tirages.
      </p>
      <h2>4. Rémunération</h2>
      <p>
        Vous percevez <V>[80 %]</V> du prix payé par les membres, hors taxes et hors frais du prestataire de paiement. Modalités et calendrier de versement :{" "}
        <V>[à définir]</V>. Le montant affiché dans votre espace est indicatif tant que les versements ne sont pas activés.
      </p>
      <h2>5. Modération et sanctions</h2>
      <p>
        Nous pouvons retirer un contenu, suspendre une collection ou clôturer un compte en cas de manquement, de signalement fondé ou de demande d&apos;une autorité.
        Voir « Signaler un contenu ».
      </p>
    </>
  ),

  signalement: (
    <>
      <p>
        Nous retirons rapidement tout contenu illicite. Si vous voyez une photo de vous publiée sans votre consentement, représentant un
        mineur, ou illicite ou contrefaisante, signalez-la.
      </p>
      <h2>Comment signaler</h2>
      <p>Écrivez à <V>{C.abuseEmail}</V> en indiquant :</p>
      <ul>
        <li>le titre et le numéro de la photo ainsi que sa série (ou l&apos;adresse de la page) ;</li>
        <li>le motif du signalement (absence de consentement, mineur, contrefaçon, autre) ;</li>
        <li>votre nom et un moyen de vous répondre (indispensable pour une demande de retrait fondée sur vos droits).</li>
      </ul>
      <h2>Que se passe-t-il ensuite</h2>
      <p>
        Nous accusons réception, retirons immédiatement les contenus manifestement illicites, puis examinons la situation avec le
        créateur. Les contenus impliquant un mineur sont retirés sans délai et transmis aux autorités (PHAROS, internet-signalement.gouv.fr).
      </p>
      <h2>Contenus intimes diffusés sans consentement</h2>
      <p>
        Si une photo intime de vous circule sans votre consentement, écrivez-nous : nous la retirons en priorité. Vous pouvez aussi
        contacter la plateforme Point de contact (pointdecontact.net) ou le 3018 (numéro d&apos;aide aux victimes de cyberviolences en France).
      </p>
    </>
  ),
};
