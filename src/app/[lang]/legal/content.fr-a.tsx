import Link from "next/link";
import type { ReactNode } from "react";
import { COMPANY as C, type LegalSlug } from "@/lib/legal/company";
import { V } from "./content";
import { WithFlag } from "./with-flag";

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
      <h2>3. Droit de rétractation</h2>
      <p>
        Conformément à l’article L.221-28, 13° du Code de la consommation, vous demandez l’exécution immédiate du service et
        renoncez à votre droit de rétractation de 14 jours <b>dès la fourniture du contenu</b>, celui-ci étant fourni immédiatement.
        Avant votre premier achat, vous devez cocher une case expresse à cet effet ; nous conservons la date de cette confirmation à titre de preuve, et le rappel reste affiché à côté de chaque bouton d’achat.
      </p>
      <h2>4. Remboursements</h2>
      <p>
        Hors droit de rétractation, nous remboursons toute caisse qui n’a pas été ouverte ou qui a été mal exécutée (paiement débité sans tirage, double
        débit, erreur technique avérée). Écrivez-nous à <V>{C.email}</V> en indiquant l’identifiant de l’achat.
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
          <WithFlag flag="retainDeletedIdentity">
            <tr><td>Après la fermeture du compte : e-mail, nom d’utilisateur, identifiant Google, date de création du compte (et, pour un créateur, son identifiant et son nom de créateur), chiffrés</td><td>Répondre à une demande d’une autorité judiciaire</td><td>Obligation légale (LCEN, art. 6-II ; décret n° 2021-1362)</td><td>1 an après la fermeture du compte, puis suppression automatique</td></tr>
          </WithFlag>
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
          <tr><td>Bêta : demande d’accès (prénom, nom, e-mail, message), retours, fichiers joints aux demandes de fonctionnalités</td><td>Gérer l’accès à la bêta et améliorer le service</td><td>Intérêt légitime</td><td>Demande non devenue un compte : 1 an après la décision ; retour traité : 2 ans (durée du compte s’il vous a rapporté des points) ; fichiers : 1 an après la livraison ou le refus de la demande ; tout est supprimé avec le compte</td></tr>
          <tr><td>Alertes de dépense envoyées</td><td>Jeu responsable : ne pas vous relancer sans cesse</td><td>Intérêt légitime</td><td>1 an</td></tr>
          <tr><td>Préférences (son)</td><td>Confort d’utilisation, stockées sur votre appareil</td><td>Nécessaire au service</td><td>Sur votre appareil</td></tr>
        </tbody>
      </table>
      <p>Nous ne vendons pas vos données, n’utilisons aucun traceur publicitaire et ne vous profilons pas à des fins commerciales.</p>
      <h2>Qui y a accès</h2>
      <p>
        Notre hébergeur (<V>{C.host.name}</V>), notre prestataire de paiement (<V>{C.paymentProvider}</V>) et notre prestataire de vérification
        d’âge (<V>{C.ageProvider}</V>), uniquement pour fournir leur service. Tout transfert hors de l’Union européenne est
        encadré par des garanties appropriées.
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
