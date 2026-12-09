import Link from "next/link";
import type { ReactNode } from "react";
import { COMPANY as C, type LegalSlug } from "@/lib/legal/company";
import { V } from "./content";
import { WithFlag, WithKycProvider, WithoutFlag } from "./with-flag";

/** French versions of: mentions-legales, cgu, cgv, confidentialite. */
export const CONTENT_FR_A: Partial<Record<LegalSlug, ReactNode>> = {
  "mentions-legales": (
    <>
      <h2>Éditeur du site</h2>
      <p>
        {C.brand} est édité par <V>{C.legalName}</V>, <V>{C.form}</V> au capital de <V>{C.capital}</V>,
        immatriculée sous le numéro <V>{C.registration}</V>, TVA <V>{C.vat}</V>.<br />
        Siège social : <V>{C.address}</V>.<br />
        Directeur de la publication : <V>{C.publisher}</V>.<br />
        Contact : <V>{C.email}</V>.
      </p>
      <h2>Hébergeur</h2>
      <p><V>{C.host.name}</V>, <V>{C.host.address}</V>, <V>{C.host.phone}</V>.</p>
      <h2>Médiation de la consommation</h2>
      <p>
        Si un litige avec notre service client n’a pas été résolu, vous pouvez le soumettre gratuitement au médiateur de la consommation :{" "}
        <V>{C.mediator}</V>. Vous pouvez également recourir à la plateforme européenne de règlement en ligne des litiges :{" "}
        ec.europa.eu/consumers/odr.
      </p>
      <h2>Propriété intellectuelle</h2>
      <p>
        La marque, le site, ses textes, son interface et ses animations sont protégés. Les photographies appartiennent à leurs
        créateurs ; l’achat d’une caisse confère un droit privé d’accès et de consultation, et non la propriété, ni le droit de
        diffuser, copier ou revendre ces contenus.
      </p>
      <h2>Contenu réservé aux adultes</h2>
      <p>Ce site propose du contenu pour adultes. L’accès en est strictement interdit aux mineurs.</p>
      <WithFlag flag="dsa">
        <h2>Point de contact (règlement sur les services numériques)</h2>
        <p>
          Point de contact unique pour les autorités et pour les utilisateurs (art. 11 et 12 du règlement (UE) 2022/2065) :{" "}
          <V>{C.abuseEmail}</V>. Langues acceptées : français et anglais. Pour signaler un contenu illicite, avec ou sans compte :{" "}
          <Link href="/dsa">onlycase.fr/dsa</Link>.
        </p>
      </WithFlag>
    </>
  ),

  cgu: (
    <>
      <h2>1. Objet</h2>
      <p>
        Les présentes conditions régissent l’utilisation de {C.brand}, une plateforme où les utilisateurs ouvrent des « caisses » pour
        obtenir une photo tirée au hasard dans une série, la collectionner et compléter la série.
      </p>
      <h2>2. Réservé aux adultes</h2>
      <p>
        Vous devez avoir au moins 18 ans (ou l’âge de la majorité dans votre pays s’il est supérieur). Vous déclarez être majeur lors de l’inscription et une vérification d’âge est exigée
        avant tout achat ; nous pouvons suspendre ou fermer tout compte dont la majorité n’est pas établie.
      </p>
      <h2>3. Compte</h2>
      <p>
        Vous fournissez des informations exactes, gardez vos identifiants confidentiels et êtes responsable de l’activité de votre
        compte. Un compte est strictement personnel : la revente, le prêt ou le partage sont interdits.
      </p>
      <h2>4. Fonctionnement des caisses</h2>
      <ul>
        <li>Chaque ouverture tire une photo selon des probabilités publiées pour chaque rareté (voir « Jeu responsable et probabilités »).</li>
        <li>Les doublons peuvent être transformés en éclats ✦, que vous pouvez dépenser pour fabriquer une caisse de la même collection : une ouverture gratuite, tirée au hasard comme les autres.</li>
        <li>Les photos, éclats et autres objets n’ont <b>aucune valeur monétaire</b> : ils ne peuvent être ni vendus, ni revendus, ni remboursés en argent. <WithFlag flag="trading"> Seuls les doubles de photos peuvent être échangés entre membres, dans les conditions de l’article 4 quater.</WithFlag><WithoutFlag flag="trading"> Ils ne peuvent pas être échangés entre membres.</WithoutFlag> Les éclats ne passent jamais d’un compte à un autre (voir les conditions générales de vente, article 8).</li>
        <li>Chaque tirage est vérifiable grâce à un système de graines cryptographiques ; vous pouvez le contrôler à tout moment.</li>
      </ul>
      {/* BROUILLON pour l’avocat (LEGAL_TODO, cases offertes) : src/server/subscriptions.ts, src/server/streaks.ts, src/lib/streak.ts, src/lib/creator-rules.ts. */}
      <h2>4 bis. Cases offertes par les créateurs</h2>
      <p>
        Un créateur peut vous offrir des cases d’une de ses collections au moyen d’un abonnement gratuit : à 0 €, il vous crédite un
        nombre fixe de cases à chaque période (de 1 à 90 jours), sans paiement ni facture, jusqu’à ce que vous le résiliiez ou que le
        créateur le retire.
      </p>
      <WithFlag flag="streaks">
        <p>
          Il peut aussi fixer des objectifs de série. Une série compte les jours calendaires consécutifs (heure de Paris) où vous
          pointez sur sa page, une fois par jour au plus : elle compte des visites, jamais des dépenses, et repart de zéro si vous
          manquez un jour. Quand votre série atteint un objectif (de 2 à 365 jours), vous recevez le nombre de cases prévu (de 1 à
          10), une seule fois par série ou, si le créateur l’a prévu, à chaque nouveau multiple de cette durée. Vous ne pouvez pas
          tenir de série sur votre propre page.
        </p>
      </WithFlag>
      <ul>
        <li>Les cases offertes n’ont <b>aucune valeur monétaire</b> : elles ne peuvent être ni vendues, ni données à un autre membre, ni converties en argent ou en éclats ✦, ni remboursées. Chaque ouverture est un tirage ordinaire, avec les mêmes probabilités qu’une case achetée.</li>
        <li>Elles ne s’ouvrent que dans la collection choisie par le créateur, et seulement tant que cette collection est en vente : si elle est retirée de la vente (par son créateur ou par la modération) ou si le compte du créateur est fermé, elles ne peuvent plus être ouvertes. Si la collection est retirée définitivement, les cases offertes non ouvertes sont perdues : elles n’ont aucune valeur et ne donnent lieu à aucune compensation.</li>
        <li>Le créateur peut modifier ou retirer à tout moment un abonnement gratuit ou un objectif de série. Un objectif retiré ne donne plus de cases ; un abonnement gratuit retiré n’en crédite plus à partir de la fin de la période en cours ; un objectif modifié ne vaut que pour l’avenir. Les cases déjà gagnées ou créditées vous restent acquises.</li>
        <li>Elles n’ont pas de date d’expiration. Vous ne pouvez plus les utiliser tant que votre compte est suspendu, et elles sont perdues à sa suppression.</li>
        <li>Recevoir ou ouvrir des cases offertes exige une vérification d’âge et est impossible pendant une auto-exclusion.</li>
      </ul>
      <WithFlag flag="referrals">
        {/* BROUILLON pour l’avocat (LEGAL_TODO, parrainage) : src/server/referrals.ts, src/lib/referral.ts (REFERRAL_CREDITS, MAX_REWARDED_REFERRALS). */}
        <h2>4 ter. Parrainage</h2>
        <p>
          Chaque membre dispose d’un lien de parrainage personnel. Quand une personne crée un compte en suivant ce lien (ou après une
          demande d’accès à la bêta faite par ce lien) puis vérifie son adresse e-mail, son parrain reçoit 1 crédit de parrainage,
          offert par {C.brand}. Une personne ne peut être parrainée qu’une fois, et un membre reçoit des crédits pour 50 filleuls au
          plus. La personne parrainée ne reçoit pas de crédit.
        </p>
        <ul>
          <li>Un crédit ouvre gratuitement une case de n’importe quelle collection en vente, sauf les vôtres : un tirage ordinaire, avec les mêmes probabilités qu’une case achetée. L’ouverture exige une vérification d’âge et est impossible pendant une auto-exclusion.</li>
          <li>Les crédits de parrainage n’ont <b>aucune valeur monétaire</b> : ils sont personnels et ne peuvent être ni vendus, ni cédés, ni transférés à un autre compte, ni convertis en argent ou en éclats ✦, ni remboursés. Ils n’ont pas de date d’expiration et sont perdus à la suppression du compte.</li>
          <li>Aucun crédit n’est attribué à un parrain dont le compte est suspendu ou supprimé.</li>
          <li>Le parrainage doit rester loyal : créer ou faire créer des comptes fictifs, multiples ou de complaisance, ou vous parrainer vous-même par un autre compte, est interdit. En cas d’abus, nous pouvons suspendre ou fermer les comptes concernés (article 6) ; les crédits non utilisés sont alors perdus.</li>
          <li>Nous pouvons modifier ou arrêter le parrainage à tout moment ; les crédits déjà reçus restent utilisables.</li>
        </ul>
      </WithFlag>
      <WithFlag flag="trading">
  <h2>4 quater. Échanges entre membres</h2>
        <ul>
          <li>
            <b>Facultatifs.</b> Les échanges sont désactivés tant que vous ne les activez pas dans l’espace « Échanges », et vous pouvez
            les désactiver à tout moment : vos offres en cours, envoyées et reçues, sont alors retirées. Vous ne pouvez échanger qu’avec
            des membres qui les ont activés eux aussi, dont l’âge est vérifié, dont le compte n’est pas suspendu et avec qui aucun
            blocage n’existe, dans un sens ou dans l’autre.
          </li>
          <li>
            <b>Ce qui peut être échangé.</b> Uniquement des doubles : vous gardez toujours au moins un exemplaire de chaque photo. Un
            exemplaire foil peut être proposé comme tel et reste foil pour son nouveau détenteur. Les photos bonus, les photos retirées
            par la modération ou encore en attente de validation, et les photos d’une collection qui n’est ni en ligne ni archivée
            (brouillon, en cours d’examen, suspendue) ne peuvent jamais être échangées.
          </li>
          <li>
            <b>Photos contre photos.</b> Chaque côté donne au moins une photo et au plus 5. Un échange ne comporte ni argent, ni éclats,
            ni aucune autre contrepartie ; les dons sans contrepartie ne sont pas possibles.
          </li>
          <li>
            <b>Offres.</b> Une offre est valable 7 jours. Vous pouvez avoir au plus 10 offres en attente de réponse, et le nombre
            d’offres et d’acceptations est limité dans le temps. Le destinataire accepte ou refuse ; l’expéditeur peut la retirer
            jusque-là. Tout est vérifié de nouveau à l’acceptation : soit tous les exemplaires changent de main, soit aucun.
          </li>
          <li>
            <b>Ce que transfère un échange.</b> L’exemplaire reçu confère le même droit privé d’accès et de consultation qu’un
            exemplaire obtenu en ouvrant une caisse (voir les mentions légales), et rien de plus : aucun droit de copier, de diffuser
            ni de revendre la photo.{" "}
          </li>
          <li>
            <b>Aucune vente, sur {C.brand} ou ailleurs.</b> Il est interdit de vendre ou d’acheter des photos, des exemplaires, des
            échanges ou des comptes, ou de demander ou proposer un paiement ou un avantage ayant une valeur monétaire (argent, cartes
            cadeaux, crypto-actifs, services, etc.) en contrepartie d’un échange, que ce soit sur {C.brand} ou ailleurs (autres sites,
            réseaux sociaux, messageries).
          </li>
          <li>
            <b>Sanctions.</b> En cas de manquement, nous pouvons suspendre temporairement votre compte ou le fermer ; toute suspension ou
            fermeture retire vos offres en cours.
          </li>
          <li>Nous pouvons suspendre les échanges pour tous les membres à tout moment (maintenance, abus, obligation légale) ; les exemplaires déjà reçus restent acquis.</li>
        </ul>
      </WithFlag>
      <h2>5. Contenus et créateurs</h2>
      <p>
        Les créateurs garantissent qu’ils sont majeurs, qu’ils détiennent tous les droits sur leurs contenus et qu’ils ont obtenu le consentement écrit de
        chaque personne représentée, dont la majorité est documentée. Les contenus illicites ou non consentis sont interdits et
        retirés sans délai (voir « Signaler un contenu »).
      </p>
      <h2>6. Comportements interdits</h2>
      <p>
        Fraude, contournement des limites ou de la vérification d’âge, recours à des bots ou à des failles, capture ou redistribution
        des photos, harcèlement, tout contenu illicite. Nous pouvons suspendre ou fermer un compte en cas de manquement.
      </p>
      <h2>7. Disponibilité et responsabilité</h2>
      <p>
        Nous faisons de notre mieux pour fournir un service continu, sans garantir l’absence d’interruptions. Notre responsabilité
        ne saurait être engagée pour les dommages indirects, sauf disposition légale contraire.
      </p>
      <WithFlag flag="beta">
        {/* BROUILLON pour l’avocat (LEGAL_TODO, bêta) : src/lib/flags.ts, src/server/access-requests.ts, src/server/payments.ts et test-budget.ts (argent fictif), src/server/beta-score.ts. */}
        <h2>7 bis. Service en version bêta</h2>
        <p>
          {C.brand} est actuellement en version bêta privée : l’accès est accordé sur demande, après examen de chaque demande à la main.
        </p>
        <ul>
          <li>Le service est en cours de développement : des fonctionnalités peuvent être ajoutées, modifiées, suspendues ou retirées à tout moment, sans préavis.</li>
          <li>Sa disponibilité n’est pas garantie : interruptions, erreurs et mises à jour fréquentes sont possibles pendant la bêta.</li>
          <li>Tant que le paiement est indiqué comme simulé (mention « Paiement simulé » sous les boutons d’achat), aucun paiement réel n’est demandé ni débité : les achats se font en argent fictif, sans valeur, et ne donnent lieu ni à une facture ni à un remboursement. </li>
          <li>Tout ce qui est obtenu pendant la bêta (caisses, photos, éclats ✦, crédits, cases offertes, points bêta) n’a aucune valeur monétaire et sera supprimé à la fin de la bêta, sans conversion ni compensation d’aucune sorte : le service public démarrera avec des données vierges.</li>
          <WithFlag flag="betaScore">
            <li>Les points bêta (retours notés, demandes de fonctionnalités acceptées<WithFlag flag="quests">, quêtes</WithFlag>) récompensent votre participation ; ils n’ont aucune valeur monétaire et ne peuvent être ni cédés ni convertis. Les éventuelles récompenses liées à ces points n’ont pas non plus de valeur monétaire.</li>
          </WithFlag>
          <li>En nous envoyant un retour ou une idée, vous nous autorisez à l’utiliser gratuitement, dans le seul but d’améliorer le service.</li>
          <li>La fin de la bêta ou l’ouverture au public peuvent s’accompagner de nouvelles conditions, que vous serez invité à accepter.</li>
        </ul>
      </WithFlag>
      <h2>8. Modification des conditions</h2>
      <p>Nous pouvons mettre à jour les présentes conditions ; les modifications importantes vous seront notifiées à l’avance. Le droit français s’applique, sans préjudice des règles de protection des consommateurs de votre pays de résidence.</p>
            <h2>9. Comment fonctionne {C.brand}</h2>
      <p>
        Qui vend les caisses, le rôle de {C.brand}, et la manière dont les créateurs et les caisses sont référencés et classés sont
        expliqués sur la page « Comment fonctionne {C.brand} » (article L.111-7 du Code de la consommation).
      </p>
      <h2>10. Langue</h2>
      <p>Les présentes conditions sont rédigées en français ; leurs traductions sont fournies pour votre commodité. En cas de divergence entre les versions, la version française fait foi, sans préjudice des dispositions impératives du droit de la consommation qui vous protègent, notamment celles de votre pays de résidence.</p>
    </>
  ),

  cgv: (
    <>
      <h2>1. Prix et paiement</h2>
      <p>
        Les prix sont indiqués en euros, toutes taxes comprises. Le paiement est traité par <V>{C.paymentProvider}</V> ; nous ne
        conservons pas vos données de carte bancaire. L’achat est confirmé et les tirages sont effectués une fois le paiement validé.
        Une facture indiquant la TVA est émise pour chaque achat payé ; elle vous est envoyée par e-mail et disponible dans votre profil, rubrique « Mes factures ».
      </p>
      <h2>2. Nature du service</h2>
      <p>
        Une caisse est un contenu numérique fourni immédiatement, sans support matériel : à l’ouverture, une photo est tirée et ajoutée
        à votre collection.
      </p>
      {/* BROUILLON pour l’avocat (LEGAL_TODO, clause abonnement) : src/server/subscriptions.ts, src/server/purchases.ts (confirmSubscriptionPayment), src/lib/creator-rules.ts, src/server/account-deletion.ts. */}
      <h2>2 bis. Abonnements</h2>
      <p>
        Un créateur peut proposer des abonnements à l’une de ses collections : à chaque période (de 1 à 90 jours), l’abonnement vous
        crédite un nombre fixe de cases de cette collection (de 1 à 30), à ouvrir quand vous le souhaitez ; chaque ouverture est un
        tirage ordinaire. Le prix d’une période est compris entre 0,99 € et 199,99 € TTC. Les abonnements gratuits (0 €) relèvent des
        conditions générales d’utilisation (article 4 bis).
      </p>
      <ul>
        <li><b>Souscription.</b> Avant le paiement, un récapitulatif indique le prix, la périodicité, le nombre de cases par période et la reconduction. La première période est payée à la souscription et ses cases sont créditées dès la confirmation du paiement. Vous ne pouvez pas vous abonner à vos propres collections.</li>
        <li><b>Reconduction.</b> L’abonnement est reconduit tacitement à la fin de chaque période, pour une période de même durée, au même prix et avec le même nombre de cases, jusqu’à sa résiliation. Chaque période est facturée et compte dans votre plafond de dépenses hebdomadaire.</li>
        <li><b>Prix.</b> Le prix, la périodicité et le nombre de cases de votre abonnement sont ceux affichés lors de votre souscription. Le créateur peut modifier son offre à tout moment, mais ses modifications ne valent que pour les nouveaux abonnés : vos conditions ne changent pas tant que votre abonnement continue. Si vous vous abonnez de nouveau après la fin de votre abonnement, les conditions alors en vigueur s’appliquent.</li>
        <li><b>Résiliation.</b> Vous pouvez résilier à tout moment depuis votre profil, sans frais ni motif. La résiliation prend effet à la fin de la période en cours, déjà payée : aucune nouvelle période n’est facturée et la période en cours n’est pas remboursée. Jusqu’à cette date, vous pouvez revenir sur votre résiliation. Un abonnement dont la première période n’a pas été payée prend fin immédiatement.</li>
        <li><b>Cases non ouvertes.</b> Les cases créditées vous restent acquises après la résiliation ou la fin de l’abonnement. Elles n’ont pas de date d’expiration et s’ouvrent quand vous le souhaitez, tant que la collection est en vente. Elles ne sont pas remboursées, sauf dans les cas prévus à l’article 4.</li>
        <li><b>Retrait de l’offre par le créateur.</b> Le créateur peut retirer son offre à tout moment : elle n’est plus proposée, et les abonnements en cours prennent fin au terme de leur période en cours, sans nouvelle facturation. Il en va de même si son compte est fermé.</li>
        <li><b>Autres cas de fin.</b> L’abonnement prend également fin, au lieu d’être reconduit, si la collection n’est plus en vente, si vous êtes en auto-exclusion, si le renouvellement dépasserait votre plafond de dépenses, si le paiement du renouvellement échoue, ou si votre compte est suspendu ou supprimé. Vous en êtes informé par e-mail, avec le motif et le rappel que les cases déjà créditées restent utilisables (sauf si votre compte a été supprimé).</li>
        <li><b>Rétractation.</b> La renonciation prévue à l’article 3 s’applique aux abonnements payants.</li>
      </ul>
      <WithFlag flag="subscriptionCancellation">
        <p>
          <b>Résiliation en ligne.</b> Conformément à l’article L.215-1-1 du Code de la consommation, la fonction « Résilier votre
          abonnement » est accessible depuis votre profil et par le lien « Résilier un abonnement » en bas de chaque page. Elle affiche
          un récapitulatif (abonnement, prix, référence, adresse e-mail à laquelle la confirmation sera envoyée, date et heure de prise
          d’effet, effets de la résiliation), puis le bouton « Notifier la résiliation ». Vous recevez aussitôt par e-mail une
          confirmation indiquant la date de réception de votre résiliation, sa référence, sa date de prise d’effet et ses effets.
        </p>
      </WithFlag>
      <h2>3. Droit de rétractation</h2>
      <p>
        Conformément à l’article L.221-28, 13° du Code de la consommation, vous demandez l’exécution immédiate du service et
        renoncez à votre droit de rétractation de 14 jours <b>dès la fourniture du contenu</b>, celui-ci étant fourni immédiatement.
        Avant votre premier achat, vous devez cocher une case expresse à cet effet ; nous conservons la date de cette confirmation à titre de preuve, et le rappel reste affiché à côté de chaque bouton d’achat.
      </p>
      {/* BROUILLON pour l’avocat (LEGAL_TODO, politique de remboursement) : src/server/purchases.ts (confirmPayment : paiement et tirages dans la même transaction, clé d’idempotence), src/server/subscriptions.ts, prisma/schema.prisma (PurchaseStatus). */}
      <h2>4. Remboursements</h2>
      <p>
        Une caisse est un contenu numérique fourni sans support matériel et livré immédiatement : dès que le paiement est confirmé,
        les tirages sont effectués, dans la même opération. Vous avez demandé cette exécution immédiate et renoncé expressément à
        votre droit de rétractation (article 3 ; article L.221-28, 13° du Code de la consommation). En conséquence, <b>une caisse
        ouverte n’est jamais remboursée</b>, quel que soit le résultat du tirage (doublon, rareté, collection incomplète).
      </p>
      <p>Restent dus, parce que la loi l’impose :</p>
      <ul>
        <li><b>Garantie légale de conformité</b> (articles L.224-25-1 et suivants du Code de la consommation, article 6) : si un contenu n’est pas fourni ou ne fonctionne pas à cause d’un défaut technique de notre part (par exemple une photo tirée qui ne s’affiche pas), nous le fournissons de nouveau ou le rendons conforme ; si c’est impossible, vous pouvez obtenir une réduction du prix ou la résolution du contrat et son remboursement, dans les conditions prévues par la loi.</li>
        <li><b>Erreurs de paiement sans caisse livrée</b> : un même achat débité deux fois, ou un paiement débité sans que les tirages correspondants aient été effectués, est remboursé intégralement.</li>
        <li><b>Abonnements</b> : une période facturée après que votre résiliation a pris effet ou après la fin de l’abonnement est remboursée ; les cases d’un abonnement payant, créditées et non ouvertes, qui ne peuvent plus être ouvertes parce que la collection a été retirée définitivement de la vente ou que le compte du créateur a été fermé, sont remboursées au prorata du prix des périodes concernées.</li>
      </ul>
      <p>
        Pour toute demande, écrivez-nous à <V>{C.email}</V> en indiquant l’identifiant de l’achat ou le numéro de la facture. Le
        remboursement est fait sur le moyen de paiement utilisé, dans les délais prévus par la loi, et donne lieu à une facture
        d’avoir.
      </p>
      <p>
        Les ouvertures gratuites (caisses fabriquées avec des éclats ✦, cases offertes, crédits de parrainage) et les achats en argent
        fictif pendant la bêta ne donnent lieu à aucun remboursement.
      </p>
      <h2>5. Plafond de dépenses</h2>
      <p>
        Vous pouvez définir dans votre profil un plafond de dépenses hebdomadaire, appliqué sur 7 jours glissants. Vous pouvez l’abaisser à tout
        moment avec effet immédiat.
      </p>
      <h2>6. Garanties légales</h2>
      <p>
        Vous bénéficiez de la garantie légale de conformité applicable aux contenus numériques (articles L.224-25-1 et suivants du Code de la
        consommation).
      </p>
      <h2>7. Service client et litiges</h2>
      <p>Réclamations : <V>{C.email}</V>. Médiation : voir les mentions légales.</p>
      <h2>8. Éclats ✦ et fabrication</h2>
      <WithFlag flag="shardsOnDecraftOnly">
        <p><b>Comment gagner des éclats.</b></p>
        <ul>
          <li>
            Chaque fois qu’une ouverture vous donne une photo que vous possédez déjà (un doublon), l’exemplaire en plus rejoint votre
            collection. Un doublon rapporte des éclats de la collection de cette photo <b>une seule fois</b> : quand vous le
            transformez en éclats (voir ci-dessous), et non au moment du tirage. Leur nombre dépend de la rareté : le créateur le fixe
            avant la publication de la collection, il figure dans le tableau des probabilités de la page « Jeu responsable et
            probabilités » (« Éclats par doublon ») et sur la page de la collection, et il ne peut plus changer une fois la collection
            publiée.
          </li>
          <li>
            Le doublon lui-même reste dans votre collection. Vous pouvez le garder<WithFlag flag="trading">, l’échanger (conditions générales d’utilisation,
            article 4 quater)</WithFlag> ou le transformer en éclats : chaque exemplaire en trop rapporte alors les éclats d’un doublon de sa rareté.
            Vous gardez toujours un exemplaire de chaque photo, et les exemplaires foil ne sont jamais transformés en éclats.
          </li>
          <li>
            Exception : un doublon qui ne pourra jamais être transformé (un exemplaire foil d’une photo dont vous détenez déjà un
            exemplaire foil) vous rapporte ses éclats dès l’ouverture. Un exemplaire ainsi payé ne rapporte plus rien ensuite, même
            s’il devient transformable plus tard, y compris chez un autre membre après un échange : aucun exemplaire n’est payé deux
            fois.{" "}
          </li>
        </ul>
      </WithFlag>
      <p><b>Ce que valent les éclats.</b></p>
      <ul>
        <li>
          Les éclats sont une unité de jeu propre à chaque collection : ceux d’une collection ne servent que dans cette collection.
          Ils n’ont <b>aucune valeur monétaire</b> : ils ne peuvent être ni achetés, ni vendus, ni convertis en argent, ni remboursés,
          ni utilisés comme moyen de paiement.
        </li>
        <li>Ils sont strictement personnels : ils ne peuvent pas être transférés à un autre compte et ne font jamais partie d’un échange.</li>
      </ul>
      <p><b>Fabriquer une caisse.</b></p>
      <ul>
        <li>
          Vous pouvez dépenser les éclats d’une collection pour ouvrir gratuitement l’une de ses caisses (« fabrication »), tant que
          la caisse est en vente et qu’elle n’est pas l’une des vôtres. Le coût est affiché avant votre confirmation : dix fois le
          nombre moyen d’éclats que rapporte un doublon de cette caisse, arrondi à l’unité supérieure. Il ne change plus dès que la
          caisse a été ouverte au moins une fois, ses probabilités étant alors figées.
        </li>
        <li>
          Une ouverture fabriquée suit les mêmes probabilités, la même pitié et le même tirage vérifiable qu’une ouverture achetée,
          et peut elle-même donner des doublons et des éclats. Elle ne comporte ni paiement ni facture et ne compte pas dans votre
          plafond de dépenses. Comme un achat, elle exige un âge vérifié et est impossible pendant une auto-exclusion.
        </li>
      </ul>
      <p><b>Quand une collection n’est plus en vente.</b></p>
      <p>
        Si une collection ou ses caisses sont retirées de la vente (par le créateur, par la modération, ou parce que le créateur a
        fermé son compte), ses éclats restent sur votre compte mais ne peuvent servir à aucune fabrication tant qu’aucune caisse de
        cette collection n’est de nouveau en vente. Les doubles d’une telle collection peuvent toujours être transformés en éclats. Si la collection est retirée
        définitivement, ses éclats ne peuvent plus servir : ils n’ont aucune valeur et ne donnent lieu à aucune compensation.
      </p>
      <p><b>Fermeture et suspension du compte.</b></p>
      <p>
        Les éclats ne sont ni remboursés ni transférés à la fermeture de votre compte : le compte est anonymisé et le journal des
        éclats est conservé comme preuve des tirages, mais plus personne ne peut s’en servir. Pendant une suspension, vous n’avez plus
        accès à votre compte, éclats compris ; si la suspension est levée, votre solde est inchangé. Un compte fermé définitivement perd ses éclats, sans
        compensation.
      </p>
      <p><b>Modifications.</b></p>
      <p>
        La fabrication et la transformation en éclats peuvent être suspendues temporairement (maintenance, abus) ; votre solde est
        conservé. Nous pouvons modifier pour l’avenir les règles d’obtention et d’utilisation des éclats (par exemple le coût de
        fabrication) ; ces modifications sont annoncées à l’avance et ne touchent pas aux éclats déjà gagnés.{" "}
      </p>
      <h2>9. Qui vend les caisses</h2>
      <p>
        Les caisses, les lots de 10 et les abonnements sont vendus par <V>{C.legalName}</V>, qui encaisse le paiement (par{" "}
        <V>{C.paymentProvider}</V>), émet la facture en son nom et répond envers vous de la fourniture du contenu, de la garantie
        légale de conformité et des remboursements. Le créateur de la collection fournit les photos et perçoit une part du prix
        payé, fixée par les conditions créateurs.{" "}
        La manière dont les créateurs et les caisses sont référencés et classés est expliquée sur la page « Comment fonctionne {C.brand} ».
      </p>
      <h2>10. Langue</h2>
      <p>Les présentes conditions de vente sont rédigées en français ; leurs traductions sont fournies pour votre commodité. En cas de divergence entre les versions, la version française fait foi, sans préjudice des dispositions impératives du droit de la consommation qui vous protègent, notamment celles de votre pays de résidence.</p>
    </>
  ),

  confidentialite: (
    <>
      <p>
        Le responsable de traitement est <V>{C.legalName}</V> (<V>{C.address}</V>). Contact pour la protection des données :{" "}
        <V>{C.dpoEmail}</V>. Nous traitons votre compte avec une discrétion particulière : la consommation de contenus pour adultes
        relève de votre vie privée.
      </p>
      <h2>Données que nous traitons</h2>
      <table>
        <thead><tr><th>Données</th><th>Finalité</th><th>Base légale</th><th>Durée de conservation</th></tr></thead>
        <tbody>
          <tr><td>E-mail, nom d’utilisateur, mot de passe (haché), identifiant Google si vous l’utilisez</td><td>Créer et sécuriser votre compte, vérifier votre adresse</td><td>Contrat</td><td>Durée de vie du compte</td></tr>
          <tr><td>Sessions de connexion et liens envoyés par e-mail (vérification, mot de passe oublié)</td><td>Vous garder connecté, vérifier votre adresse, réinitialiser votre mot de passe</td><td>Contrat</td><td>Jusqu’à leur expiration, puis 7 jours</td></tr>
          <tr><td>Journal de connexion : date et heure, adresse IP, navigateur, moyen de connexion (mot de passe, Google, invitation, jeton d’accès), réussite ou échec et son motif</td><td>Conserver les données de connexion comme la loi l’exige, sécuriser votre compte (repérer les tentatives d’intrusion)</td><td>Obligation légale (LCEN, art. 6-II ; décret n° 2021-1362), intérêt légitime</td><td>1 an, puis suppression automatique, y compris après la suppression du compte</td></tr>
          <WithFlag flag="retainDeletedIdentity">
            <tr><td>Après la fermeture du compte : e-mail, nom d’utilisateur, identifiant Google, date de création du compte (et, pour un créateur, son identifiant et son nom de créateur), chiffrés</td><td>Répondre à une demande d’une autorité judiciaire</td><td>Obligation légale (LCEN, art. 6-II ; décret n° 2021-1362)</td><td>1 an après la fermeture du compte, puis suppression automatique</td></tr>
          </WithFlag>
          <tr><td>Vérification d’âge (résultat uniquement)</td><td>Bloquer l’accès aux mineurs</td><td>Obligation légale</td><td>Durée de vie du compte</td></tr>
          <tr><td>Vérification d’identité des créateurs (résultat uniquement, les documents restent chez le prestataire)</td><td>Vérifier qui publie des photos</td><td>Obligation légale, intérêt légitime</td><td>Vérification réussie : durée de vie du compte ; non aboutie : 90 jours après sa dernière mise à jour</td></tr>
          <tr><td>Achats et montants, factures</td><td>Facturation, plafonds de dépenses, litiges</td><td>Contrat, obligation légale</td><td>10 ans au moins (comptabilité)</td></tr>
          <tr><td>Tirages, collection, éclats et graines qui ont servi à vos tirages</td><td>Faire fonctionner le service et prouver l’équité</td><td>Contrat, intérêt légitime</td><td>Conservés sans limite de durée (journal des tirages en ajout seul), rattachés à un compte anonymisé après la suppression du vôtre ; une graine révélée qui n’a servi à aucun tirage : 30 jours</td></tr>
          <WithFlag flag="trading"><tr><td>Échanges : date d’activation des échanges, offres envoyées et reçues (l’autre membre, les photos, les dates et l’issue)</td><td>Faire fonctionner les échanges entre membres, conserver l’historique des échanges</td><td>Contrat</td><td>Offres et historique conservés sans limite de durée à ce jour ; offres en cours retirées quand vous arrêtez les échanges ou supprimez votre compte</td></tr></WithFlag>
          <tr><td>Messages privés</td><td>Échanger avec les créateurs</td><td>Contrat</td><td>Supprimés avec votre compte ; sinon 3 ans après le dernier message de la conversation, sauf si elle fait l’objet d’un signalement</td></tr>
          <tr><td>Signalements (envoyés par vous ou vous concernant), avec la copie du message signalé</td><td>Modérer la plateforme, traiter les contenus illicites</td><td>Obligation légale, intérêt légitime</td><td>Jusqu’à la décision, puis 1 an ; 5 ans pour un message signalé pour menace ou mise en danger d’un mineur</td></tr>
          <WithFlag flag="modelReleases">
            <tr><td>Personnes représentées dans les collections : nom ou pseudo indiqué par le créateur, son attestation qu’elles sont majeures et ont consenti (date, version du texte), autorisation signée si le créateur la dépose, journal des consultations</td><td>Prouver la majorité et le consentement des personnes représentées, traiter les signalements, répondre aux autorités</td><td>Obligation légale, intérêt légitime (constatation et défense de droits)</td><td>Tant que les photos de la collection restent accessibles sur OnlyCase, y compris dans les collections des membres, puis 6 ans ; supprimées avec un brouillon de collection jamais publié</td></tr>
          </WithFlag>
          <tr><td>Journal des actions de modération</td><td>Prouver les décisions de modération en cas de contestation</td><td>Intérêt légitime</td><td>5 ans</td></tr>
          <tr><td>Journal des e-mails envoyés (adresse, type, objet, réussite ; jamais le contenu)</td><td>Vérifier qu’un e-mail est bien parti</td><td>Intérêt légitime</td><td>180 jours</td></tr>
          <tr><td>Bêta : demande d’accès (prénom, nom, e-mail, pseudo souhaité, souhait de publier des collections, message, langue, parrain éventuel), retours (message, type, onglet, navigateur), fichiers joints aux demandes de fonctionnalités</td><td>Gérer l’accès à la bêta et améliorer le service</td><td>Intérêt légitime</td><td>Demande non devenue un compte : 1 an après la décision ; retour traité : 2 ans (durée du compte s’il vous a rapporté des points) ; fichiers : 1 an après la livraison ou le refus de la demande ; tout est supprimé avec le compte</td></tr>
          <tr><td>Alertes de dépense envoyées</td><td>Jeu responsable : ne pas vous relancer sans cesse</td><td>Intérêt légitime</td><td>1 an</td></tr>
          <tr><td>Préférences (son)</td><td>Confort d’utilisation, stockées sur votre appareil</td><td>Nécessaire au service</td><td>Sur votre appareil</td></tr>
        </tbody>
      </table>
      <p>Nous ne vendons pas vos données, n’utilisons aucun traceur publicitaire et ne vous profilons pas à des fins commerciales.</p>
      <h2>Qui y a accès</h2>
      <p>
        Notre hébergeur (<V>{C.host.name}</V>), notre prestataire de paiement (<V>{C.paymentProvider}</V>) et notre prestataire de vérification
        d’âge (<V>{C.ageProvider}</V>)<WithKycProvider provider="didit">, ainsi que notre prestataire de vérification d’identité des
        créateurs (Didit, voir ci-dessous)</WithKycProvider>, uniquement pour fournir leur service. Tout transfert hors de l’Union
        européenne est encadré par des garanties appropriées.
      </p>
      <h2>Journal de connexion</h2>
      <p>
        Chaque tentative de connexion à votre compte, réussie ou non, est enregistrée : date et heure, adresse IP, navigateur,
        moyen de connexion, résultat. Nous ne gardons jamais votre mot de passe, vos jetons de connexion ni l’adresse e-mail
        saisie. La loi (LCEN, art. 6-II, et décret n° 2021-1362) nous oblige à conserver ces données pendant 1 an pour pouvoir
        les remettre aux autorités qui les demandent ; elles servent aussi à protéger votre compte. Elles sont supprimées
        automatiquement au bout d’un an, et restent conservées jusque-là même si vous supprimez votre compte. Seuls nos
        administrateurs y ont accès, pour répondre à une réquisition judiciaire ou administrative ou pour traiter un incident
        de sécurité.
      </p>
      <WithFlag flag="retainDeletedIdentity">
        <h2>Après la fermeture de votre compte</h2>
        <p>
          Quand vous supprimez votre compte, il est anonymisé aussitôt. La loi (LCEN, art. 6-II, et décret n° 2021-1362) nous
          oblige toutefois à conserver les informations que vous avez fournies à l’inscription : votre adresse e-mail, votre nom
          d’utilisateur, votre identifiant Google si vous l’utilisiez, la date de création du compte et, si vous étiez créateur,
          votre identifiant et votre nom de créateur. Elles sont conservées chiffrées, à part, pendant 1 an après la fermeture du
          compte, uniquement pour répondre à une demande d’une autorité judiciaire, puis supprimées automatiquement. Elles ne
          servent à rien d’autre ; seuls nos administrateurs peuvent les déchiffrer, en indiquant un motif, et chaque consultation
          est journalisée. Votre mot de passe n’est jamais conservé.
        </p>
      </WithFlag>
      <WithFlag flag="trading">
        <h2>Échanges entre membres</h2>
        <p>
          Rien n’est montré aux autres membres tant que vous n’avez pas activé les échanges. Une fois qu’ils sont activés, seuls les
          membres qui les ont activés eux aussi (majeurs vérifiés, comptes non suspendus, aucun blocage entre vous) peuvent voir :
        </p>
        <ul>
          <li>
            quand ils cherchent un partenaire dans une collection : votre pseudo, vos doubles dans cette collection (numéro, titre,
            rareté et collection de la photo, et si l’exemplaire est foil) et, pour chacun de leurs propres doubles, si vous possédez
            déjà cette photo ;
          </li>
          <li>dans une offre entre vous : votre pseudo, les photos de l’offre, ses dates et son issue.</li>
        </ul>
        <p>
          Ils ne voient jamais votre adresse e-mail, le nombre d’exemplaires que vous détenez, vos éclats, vos achats ni vos dépenses.
          Ils ne voient l’image d’une photo que s’ils la possèdent eux-mêmes ; sinon, seulement son numéro, son titre et sa rareté.
          Un membre qui saisit votre pseudo dans une offre obtient la même réponse, que vous n’existiez pas, que vous n’échangiez pas
          ou que vous l’ayez bloqué. Quand vous arrêtez les échanges, vous disparaissez de ces listes et vos offres en cours sont
          retirées ; après la suppression de votre compte, les autres membres voient un nom anonymisé dans leur historique d’échanges.
        </p>
      </WithFlag>
      <WithFlag flag="dsa">
        <h2>Conservation pour une procédure judiciaire (gel)</h2>
        <p>
          Lorsqu’une autorité judiciaire ou administrative nous adresse une réquisition ou une injonction, ou lorsqu’un contenu
          pédopornographique est retiré, les données concernées (compte, données de connexion, contenus, messages) peuvent être
          conservées au-delà des durées indiquées ci-dessus, le temps de la procédure, puis reviennent à leur durée normale. Pendant
          ce temps, elles ne sont pas effacées, même si vous supprimez votre compte : votre compte est alors fermé tout de suite et
          l’effacement de ces données a lieu automatiquement dès que l’obligation prend fin (RGPD, art. 17-3-b et e). Ces données ne
          sont remises qu’à l’autorité qui les demande, et seul le responsable de la plateforme y a accès.
        </p>
      </WithFlag>
      <WithFlag flag="dsa">
        <h2>Signalements de contenus illicites (règlement sur les services numériques)</h2>
        <p>
          Lorsque vous signalez un contenu avec le formulaire de la page <Link href="/dsa">/dsa</Link>, avec ou sans compte, nous traitons votre
          nom, votre adresse e-mail, votre explication, l’adresse du contenu et, pour un message privé, une copie de ce message. Lorsqu’une
          décision de modération vous concerne, nous conservons l’exposé des motifs qui vous a été adressé et, le cas échéant, votre
          réclamation. Finalité : traiter les signalements et les réclamations, vous informer de la décision. Base légale : obligation
          légale (règlement (UE) 2022/2065, art. 16, 17 et 20). Durée de conservation : un an après la décision ; cinq ans pour le journal
          de modération. Destinataires : nos seuls modérateurs ; la personne signalée ne sait jamais qui l’a signalée. Si vous supprimez
          votre compte, votre nom et votre adresse sont retirés des signalements que vous avez faits. Ces données figurent dans le
          téléchargement de vos données.
        </p>
      </WithFlag>
      <WithFlag flag="modelReleases">
        <h2>Personnes représentées dans les collections</h2>
        <p>
          Quand un créateur soumet une collection ou ajoute une photo à une collection en ligne, il indique chaque personne
          représentée (nom ou pseudo) et atteste qu’elle est majeure et a donné son accord écrit. Il peut y joindre
          l’autorisation signée de chaque personne. Ces informations nous viennent du créateur : les personnes représentées
          ne sont pas forcément membres d’OnlyCase.
        </p>
        <p>
          Les autorisations signées sont chiffrées dès leur réception, avec une clé qui n’est conservée dans aucune de nos
          sauvegardes. Seuls nos modérateurs peuvent en ouvrir une, en indiquant un motif (signalement, vérification, demande
          d’une autorité) ; chaque ouverture est journalisée. Elles ne sont communiquées qu’aux autorités qui les demandent
          légalement.
        </p>
        <p>
          Nous les conservons tant que les photos restent accessibles sur OnlyCase, puis 6 ans, le délai de prescription des
          délits (art. 8 du Code de procédure pénale), dont la diffusion de l’image d’une personne sans son consentement
          (art. 226-1 et 226-2-1 du Code pénal) : elles servent alors de preuve, pour la personne représentée comme pour nous.
        </p>
        <p>
          Une personne représentée peut exercer ses droits en écrivant à <V>{C.dpoEmail}</V>. Si elle retire son accord ou
          conteste sa présence dans une collection, elle peut aussi signaler la collection (« Signaler un contenu ») : nous
          examinons sa demande en priorité et retirons les photos dont la diffusion n’est pas ou plus couverte par son accord.
          L’attestation et l’autorisation restent alors conservées pendant le délai ci-dessus, comme preuve.
        </p>
      </WithFlag>
      <WithKycProvider provider="didit">
        {/* BROUILLON pour l’avocat (LEGAL_TODO, Didit) : src/server/kyc.ts, src/server/kyc-didit.ts, src/server/account-deletion.ts, docs/RETENTION.md (KycSession). */}
        <h2>Vérification d’identité des créateurs (Didit)</h2>
        <p>
          Avant de soumettre une collection, un créateur doit faire vérifier son identité et sa majorité. Cette vérification est
          confiée à Didit (didit.me), qui agit pour notre compte
          en tant que sous-traitant (art. 28 du RGPD).
        </p>
        <ul>
          <li><b>Ce que nous transmettons à Didit</b> : votre adresse e-mail, un identifiant interne de votre compte créateur (pas votre nom) et la langue de l’interface.</li>
          <li><b>Ce que Didit collecte directement auprès de vous</b>, sur sa propre page : une photo de votre pièce d’identité et les informations qu’elle porte (notamment nom, date de naissance, numéro du document), un selfie avec un contrôle de présence (vivacité), et la comparaison de votre visage avec la photo du document, pour établir que vous êtes majeur.</li>
          <li><b>Ce que nous conservons</b> : uniquement le résultat de la vérification (réussie, refusée, expirée ou en attente), sa date et la référence de la session chez Didit. Vos documents, votre selfie et votre date de naissance ne sont jamais enregistrés chez nous.</li>
          <li><b>Finalité</b> : nous assurer que chaque personne qui publie des photos est majeure et identifiable, prévenir la publication de contenus illicites et pouvoir répondre aux autorités. <b>Base légale</b> : obligation légale et intérêt légitime.</li>
          <li><b>Durée de conservation chez nous</b> : vérification réussie, durée de vie du compte ; vérification non aboutie (en attente, refusée ou expirée), 90 jours après sa dernière mise à jour, après effacement de la session chez Didit. À la suppression de votre compte, nous demandons à Didit d’effacer toutes vos sessions de vérification et leurs documents.</li>
          <li><b>Durée de conservation chez Didit</b> : Didit conserve ces données pour notre compte et selon nos instructions ; nous ne demandons l’effacement d’une vérification réussie qu’à la suppression du compte.</li>
          <li><b>Transferts</b> : tout transfert hors de l’Union européenne par Didit ou ses sous-traitants est encadré par des garanties appropriées (décision d’adéquation ou clauses contractuelles types).</li>
        </ul>
        <p>Pour exercer vos droits sur ces données, écrivez à <V>{C.dpoEmail}</V> : nous transmettons votre demande à Didit si nécessaire.</p>
      </WithKycProvider>
      <WithFlag flag="beta">
        {/* BROUILLON pour l’avocat (LEGAL_TODO, demandes d’accès et retours bêta) : src/server/access-requests.ts, src/server/beta.ts, src/server/my-world.ts, src/server/beta-score.ts, docs/RETENTION.md. */}
        <h2>Bêta privée : demandes d’accès</h2>
        <p>
          Pendant la bêta privée, l’inscription passe par une demande d’accès. Nous traitons votre adresse e-mail, vos prénom et nom,
          le pseudo que vous souhaitez, si vous souhaitez publier des collections, votre message éventuel, la langue du formulaire et,
          si vous êtes arrivé par un lien de parrainage, le membre qui vous a invité.
        </p>
        <ul>
          <li><b>Finalité</b> : examiner votre demande (chaque demande est examinée à la main), vous envoyer par e-mail l’invitation à créer votre compte (valable 14 jours) et préremplir votre inscription. Vos prénom et nom ne sont jamais copiés dans votre compte ni montrés aux autres membres.</li>
          <li><b>Base légale</b> : intérêt légitime (réserver la bêta à des testeurs choisis).</li>
          <li><b>Destinataires</b> : nos administrateurs ; le responsable de la plateforme reçoit chaque nouvelle demande par e-mail.</li>
          <li><b>Durée de conservation</b> : jusqu’à la décision ; si la demande ne devient pas un compte, 1 an après la décision (acceptée ou refusée), sauf invitation encore valable ; si elle devient un compte, jusqu’à la suppression du compte. Tant qu’une demande refusée est conservée, la même adresse ne peut pas en faire une nouvelle.</li>
        </ul>
      </WithFlag>
      <WithFlag flag="feedback">
        <h2>Retours bêta</h2>
        <p>
          Quand vous envoyez un retour (bug, idée ou autre), nous enregistrons votre message, son type, l’onglet de l’application où
          vous étiez et votre navigateur, rattachés à votre compte.
        </p>
        <ul>
          <li><b>Finalité</b> : corriger les problèmes et améliorer le service<WithFlag flag="betaScore"> ; si nous notons votre retour, vous attribuer des points bêta</WithFlag>. <b>Base légale</b> : intérêt légitime.</li>
          <li><b>Destinataires</b> : nos administrateurs, qui reçoivent aussi chaque retour par e-mail, et l’outil interne de suivi des tâches de l’éditeur, qui reçoit votre pseudo, le type et le texte du retour.</li>
          <li><b>Durée de conservation</b> : tant que le retour n’est pas traité ; une fois traité, 2 ans, ou la durée de vie de votre compte s’il vous a rapporté des points ; dans tous les cas, supprimé avec votre compte.</li>
          <WithFlag flag="betaScore"><li><b>Classement</b> : votre pseudo et votre score bêta peuvent apparaître dans le classement de l’espace bêta, visible des autres membres.</li></WithFlag>
        </ul>
      </WithFlag>
      <h2>Vos droits</h2>
      <p>
        Accès, rectification, effacement, limitation, opposition et portabilité. Vous pouvez télécharger vos données depuis votre profil
        (« Télécharger mes données »). Pour toute autre demande, écrivez à <V>{C.dpoEmail}</V> ; nous répondons dans un délai d’un mois. Vous pouvez également
        introduire une réclamation auprès de la CNIL (cnil.fr). Certaines données (facturation, preuve des tirages, journal de connexion) doivent être conservées malgré une demande d’effacement.
      </p>
      <h2>Sécurité</h2>
      <p>Connexions chiffrées, journal des tirages en ajout seul, photos servies uniquement à leur propriétaire.</p>
      <h2>Langue</h2>
      <p>La présente politique est rédigée en français ; ses traductions sont fournies pour votre commodité. En cas de divergence entre les versions, la version française fait foi, sans préjudice des dispositions impératives du droit de la consommation qui vous protègent, notamment celles de votre pays de résidence.</p>
    </>
  ),
};
