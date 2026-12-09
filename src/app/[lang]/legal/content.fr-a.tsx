import Link from "next/link";
import type { ReactNode } from "react";
import { COMPANY as C, type LegalSlug } from "@/lib/legal/company";
import { V } from "./content";
import { WithFlag, WithKycProvider } from "./with-flag";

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
        <li>Les doublons sont convertis en éclats ✦, que vous pouvez dépenser pour fabriquer une caisse de la même collection : une ouverture gratuite, tirée au hasard comme les autres.</li>
        <li>Les photos, éclats et autres objets n’ont <b>aucune valeur monétaire</b> : ils ne peuvent être échangés, revendus ni remboursés en argent.</li>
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
        <li>Elles ne s’ouvrent que dans la collection choisie par le créateur, et seulement tant que cette collection est en vente : si elle est retirée de la vente (par son créateur ou par la modération) ou si le compte du créateur est fermé, elles ne peuvent plus être ouvertes. <V>[À DÉCIDER : sort des cases offertes non ouvertes d’une collection retirée définitivement]</V></li>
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
          <li>Le parrainage doit rester loyal : créer ou faire créer des comptes fictifs, multiples ou de complaisance, ou vous parrainer vous-même par un autre compte, est interdit. En cas d’abus, nous pouvons annuler les crédits non utilisés obtenus de cette façon et suspendre ou fermer les comptes concernés (article 6). <V>[À DÉCIDER : aucun outil ne permet aujourd’hui d’annuler des crédits de parrainage ; seule la suspension du compte existe]</V></li>
          <li>Nous pouvons modifier ou arrêter le parrainage à tout moment ; les crédits déjà reçus restent utilisables.</li>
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
          <li>Tant que le paiement est indiqué comme simulé (mention « Paiement simulé » sous les boutons d’achat), aucun paiement réel n’est demandé ni débité : les achats se font en argent fictif, sans valeur, et ne donnent lieu ni à une facture ni à un remboursement. Les caisses, photos, éclats ✦ et crédits obtenus ainsi n’ont aucune valeur monétaire. <V>[À DÉCIDER : sort, à la fin de la bêta, des collections, éclats et crédits obtenus en argent fictif (conservés ou remis à zéro)]</V></li>
          <WithFlag flag="betaScore">
            <li>Les points bêta (retours notés, demandes de fonctionnalités acceptées<WithFlag flag="quests">, quêtes</WithFlag>) récompensent votre participation ; ils n’ont aucune valeur monétaire et ne peuvent être ni cédés ni convertis. <V>[À DÉCIDER : l’espace bêta annonce que « les meilleurs testeurs seront récompensés lors d’un concours à la fin de la bêta » : nature des récompenses et règlement du concours à rédiger]</V></li>
          </WithFlag>
          <li>En nous envoyant un retour ou une idée, vous nous autorisez à l’utiliser librement pour améliorer le service, sans contrepartie <V>[À DÉCIDER : portée de cette autorisation (idées, captures et fichiers joints)]</V>.</li>
          <li>La fin de la bêta ou l’ouverture au public peuvent s’accompagner de nouvelles conditions, que vous serez invité à accepter.</li>
        </ul>
      </WithFlag>
      <h2>8. Modification des conditions</h2>
      <p>Nous pouvons mettre à jour les présentes conditions ; les modifications importantes vous seront notifiées à l’avance. Le droit français s’applique, sans préjudice des règles de protection des consommateurs de votre pays de résidence.</p>
      <h2>9. Langue</h2>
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
        <li><b>Reconduction.</b> L’abonnement est reconduit tacitement à la fin de chaque période, pour une période de même durée, au même prix et avec le même nombre de cases, jusqu’à sa résiliation. Chaque période est facturée et compte dans votre plafond de dépenses hebdomadaire. <V>[À DÉCIDER : information avant chaque reconduction (L.215-1 C. conso) ; aucun rappel n’est envoyé aujourd’hui]</V></li>
        <li><b>Prix.</b> Le prix, la périodicité et le nombre de cases de votre abonnement sont ceux affichés lors de votre souscription. Le créateur peut modifier son offre à tout moment, mais ses modifications ne valent que pour les nouveaux abonnés : vos conditions ne changent pas tant que votre abonnement continue. Si vous vous abonnez de nouveau après la fin de votre abonnement, les conditions alors en vigueur s’appliquent.</li>
        <li><b>Résiliation.</b> Vous pouvez résilier à tout moment depuis votre profil, sans frais ni motif. La résiliation prend effet à la fin de la période en cours, déjà payée : aucune nouvelle période n’est facturée et la période en cours n’est pas remboursée. Jusqu’à cette date, vous pouvez revenir sur votre résiliation. Un abonnement dont la première période n’a pas été payée prend fin immédiatement.</li>
        <li><b>Cases non ouvertes.</b> Les cases créditées vous restent acquises après la résiliation ou la fin de l’abonnement. Elles n’ont pas de date d’expiration et s’ouvrent quand vous le souhaitez, tant que la collection est en vente. Elles ne sont pas remboursées, sauf dans les cas prévus à l’article 4.</li>
        <li><b>Retrait de l’offre par le créateur.</b> Le créateur peut retirer son offre à tout moment : elle n’est plus proposée, et les abonnements en cours prennent fin au terme de leur période en cours, sans nouvelle facturation. Il en va de même si son compte est fermé.</li>
        <li><b>Autres cas de fin.</b> L’abonnement prend également fin, au lieu d’être reconduit, si la collection n’est plus en vente, si vous êtes en auto-exclusion, si le renouvellement dépasserait votre plafond de dépenses, si le paiement du renouvellement échoue, ou si votre compte est suspendu ou supprimé. Vous en êtes informé par e-mail, avec le motif et le rappel que les cases déjà créditées restent utilisables (sauf si votre compte a été supprimé).</li>
        <li><b>Rétractation.</b> La renonciation prévue à l’article 3 s’applique aux abonnements payants. <V>[À DÉCIDER (avocat) : la renonciation de l’article L.221-28, 13° couvre-t-elle les cases créditées mais pas encore ouvertes, ou le droit de rétractation de 14 jours subsiste-t-il pour elles ?]</V></li>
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
        Une caisse est un contenu numérique fourni immédiatement : dès que le paiement est confirmé, les tirages sont effectués, dans
        la même opération. Le résultat d’un tirage, tiré au hasard selon les probabilités publiées, ne justifie pas de remboursement :
        un doublon, une rareté basse ou une collection incomplète ne sont pas des défauts.
      </p>
      <p>Nous vous remboursons intégralement :</p>
      <ul>
        <li>un paiement débité sans que les tirages correspondants aient été effectués ;</li>
        <li>un même achat débité deux fois ;</li>
        <li>un achat affecté par une erreur technique avérée de notre part, notamment un tirage qui ne correspond pas aux probabilités publiées ou que la vérification par graines ne confirme pas ;</li>
        <li>une période d’abonnement facturée après votre résiliation ou après la fin de l’abonnement ;</li>
        <li>les cases d’un abonnement payant, créditées et non ouvertes, qui ne peuvent plus être ouvertes parce que la collection a été retirée définitivement de la vente ou que le compte du créateur a été fermé, au prorata du prix des périodes concernées. <V>[À DÉCIDER : remboursement ou autre compensation, et délai au-delà duquel un retrait de la vente est considéré comme définitif]</V></li>
      </ul>
      <p>
        Si un contenu n’est pas conforme (par exemple une photo qui ne s’affiche pas), la garantie légale de conformité s’applique
        (article 6) : nous le rendons conforme et, à défaut, vous pouvez obtenir une réduction du prix ou la résolution du contrat et
        son remboursement, dans les conditions prévues par la loi.
      </p>
      <p>
        Pour demander un remboursement, écrivez-nous à <V>{C.email}</V> en indiquant l’identifiant de l’achat ou le numéro de la
        facture. Le remboursement est fait sur le moyen de paiement utilisé, dans un délai de <V>[À DÉCIDER : délai ; 14 jours au plus en cas de défaut de conformité]</V>,
        et donne lieu à une facture d’avoir. <V>[À DÉCIDER : sort des photos obtenues par un achat remboursé (retirées de la collection ou conservées) ; conséquences d’une contestation de paiement auprès de la banque]</V>
      </p>
      <p>
        Les ouvertures gratuites (caisses fabriquées avec des éclats ✦, cases offertes, crédits de parrainage) et les achats en argent
        fictif pendant la bêta ne donnent lieu à aucun remboursement en argent. <V>[À DÉCIDER : en cas d’erreur technique sur une ouverture gratuite, rétablir les éclats ou le crédit utilisé (aucun outil aujourd’hui)]</V>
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
      <h2>8. Langue</h2>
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
          <tr><td>Vérification d’âge (résultat uniquement)</td><td>Bloquer l’accès aux mineurs</td><td>Obligation légale</td><td>Durée de vie du compte</td></tr>
          <tr><td>Vérification d’identité des créateurs (résultat uniquement, les documents restent chez le prestataire)</td><td>Vérifier qui publie des photos</td><td>Obligation légale, intérêt légitime</td><td>Vérification réussie : durée de vie du compte ; non aboutie : 90 jours après sa dernière mise à jour</td></tr>
          <tr><td>Achats et montants, factures</td><td>Facturation, plafonds de dépenses, litiges</td><td>Contrat, obligation légale</td><td>10 ans au moins (comptabilité)</td></tr>
          <tr><td>Tirages, collection, éclats et graines qui ont servi à vos tirages</td><td>Faire fonctionner le service et prouver l’équité</td><td>Contrat, intérêt légitime</td><td>Conservés sans limite de durée (journal des tirages en ajout seul), rattachés à un compte anonymisé après la suppression du vôtre ; une graine révélée qui n’a servi à aucun tirage : 30 jours</td></tr>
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
          confiée à Didit (didit.me) <V>[À DÉCIDER : raison sociale et siège de Didit, d’après son DPA]</V>, qui agit pour notre compte
          en tant que sous-traitant (art. 28 du RGPD).
        </p>
        <ul>
          <li><b>Ce que nous transmettons à Didit</b> : votre adresse e-mail, un identifiant interne de votre compte créateur (pas votre nom) et la langue de l’interface.</li>
          <li><b>Ce que Didit collecte directement auprès de vous</b>, sur sa propre page : une photo de votre pièce d’identité et les informations qu’elle porte (notamment nom, date de naissance, numéro du document), un selfie avec un contrôle de présence (vivacité), et la comparaison de votre visage avec la photo du document, pour établir que vous êtes majeur.</li>
          <li><b>Ce que nous conservons</b> : uniquement le résultat de la vérification (réussie, refusée, expirée ou en attente), sa date et la référence de la session chez Didit. Vos documents, votre selfie et votre date de naissance ne sont jamais enregistrés chez nous.</li>
          <li><b>Finalité</b> : nous assurer que chaque personne qui publie des photos est majeure et identifiable, prévenir la publication de contenus illicites et pouvoir répondre aux autorités. <b>Base légale</b> : obligation légale et intérêt légitime <V>[À DÉCIDER (avocat) : base légale exacte ; la comparaison faciale traite une donnée biométrique (art. 9 du RGPD) : exception à retenir, par exemple le consentement explicite]</V>.</li>
          <li><b>Durée de conservation chez nous</b> : vérification réussie, durée de vie du compte ; vérification non aboutie (en attente, refusée ou expirée), 90 jours après sa dernière mise à jour, après effacement de la session chez Didit. À la suppression de votre compte, nous demandons à Didit d’effacer toutes vos sessions de vérification et leurs documents.</li>
          <li><b>Durée de conservation chez Didit</b> : <V>[À DÉCIDER : durée de conservation des documents et images chez Didit, d’après son DPA]</V>. Nous ne demandons l’effacement d’une vérification réussie qu’à la suppression du compte.</li>
          <li><b>Transferts</b> : <V>[À DÉCIDER : Didit ou ses sous-traitants ultérieurs traitent-ils des données hors de l’Union européenne ? Si oui, garanties à indiquer ici (décision d’adéquation, clauses contractuelles types)]</V></li>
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
          <li><b>Base légale</b> : intérêt légitime (réserver la bêta à des testeurs choisis) <V>[À DÉCIDER (avocat) : ou mesures précontractuelles prises à votre demande]</V>.</li>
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
          <li><b>Destinataires</b> : nos administrateurs, qui reçoivent aussi chaque retour par e-mail, et l’outil interne de suivi des tâches de l’éditeur, qui reçoit votre pseudo, le type et le texte du retour <V>[À DÉCIDER : hébergement de cet outil et, s’il est fourni par un tiers, sa qualité de sous-traitant]</V>.</li>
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
