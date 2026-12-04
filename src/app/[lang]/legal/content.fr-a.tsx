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
        <li>Les photos, éclats et autres objets n’ont <b>aucune valeur monétaire</b> : ils ne peuvent être ni vendus, ni revendus, ni remboursés en argent. Seuls les doubles de photos peuvent être échangés entre membres, dans les conditions de l’article 9 ; les éclats ne passent jamais d’un compte à un autre (voir les conditions générales de vente, article 8).</li>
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
      <h2>9. Échanges entre membres</h2>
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
          <V>[À DÉCIDER : accord des créateurs pour qu’une photo change de détenteur sans nouvelle vente (droits d’image, rémunération), voir LEGAL_TODO]</V>
        </li>
        <li>
          <b>Aucune vente, sur {C.brand} ou ailleurs.</b> Il est interdit de vendre ou d’acheter des photos, des exemplaires, des
          échanges ou des comptes, ou de demander ou proposer un paiement ou un avantage ayant une valeur monétaire (argent, cartes
          cadeaux, crypto-actifs, services, etc.) en contrepartie d’un échange, que ce soit sur {C.brand} ou ailleurs (autres sites,
          réseaux sociaux, messageries).
        </li>
        <li>
          <b>Sanctions.</b> En cas de manquement, et selon sa gravité, nous pouvons vous adresser un avertissement, vous retirer
          l’accès aux échanges, suspendre temporairement votre compte ou le fermer. Toute suspension ou fermeture retire vos offres
          en cours.{" "}
          <V>[À DÉCIDER : aujourd’hui l’outil de modération ne permet que le bannissement (suspension du compte) ; l’avertissement et le retrait des seuls échanges sont à outiller, et le sort des photos obtenues par une vente hors plateforme à trancher]</V>
        </li>
        <li>Nous pouvons suspendre les échanges pour tous les membres à tout moment (maintenance, abus, obligation légale) ; les exemplaires déjà reçus restent acquis.</li>
      </ul>
      <h2>10. Comment fonctionne {C.brand}</h2>
      <p>
        Qui vend les caisses, le rôle de {C.brand}, et la manière dont les créateurs et les caisses sont référencés et classés sont
        expliqués sur la page « Comment fonctionne {C.brand} » (article L.111-7 du Code de la consommation).
      </p>
      <h2>11. Langue</h2>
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
      <h2>8. Éclats ✦ et fabrication</h2>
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
          Le doublon lui-même reste dans votre collection. Vous pouvez le garder, l’échanger (conditions générales d’utilisation,
          article 9) ou le transformer en éclats : chaque exemplaire en trop rapporte alors les éclats d’un doublon de sa rareté.
          Vous gardez toujours un exemplaire de chaque photo, et les exemplaires foil ne sont jamais transformés en éclats.
        </li>
        <li>
          Exception : un doublon qui ne pourra jamais être transformé (un exemplaire foil d’une photo dont vous détenez déjà un
          exemplaire foil) vous rapporte ses éclats dès l’ouverture. Un exemplaire ainsi payé ne rapporte plus rien ensuite, même
          s’il devient transformable plus tard, y compris chez un autre membre après un échange : aucun exemplaire n’est payé deux
          fois.{" "}
          <V>[À SYNCHRONISER : cette règle est celle du réglage « shardsOnDecraftOnly », pas encore activé sur le site. Tant qu’il est désactivé, un doublon rapporte ses éclats au tirage puis de nouveau s’il est transformé. Publier cet article en même temps que l’activation du réglage.]</V>
        </li>
      </ul>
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
        cette collection n’est de nouveau en vente. Les doubles d’une telle collection peuvent toujours être transformés en éclats.{" "}
        <V>[À DÉCIDER : sort des éclats d’une collection retirée définitivement (conservés sans limite, perdus après un délai, autre compensation)]</V>
      </p>
      <p><b>Fermeture et suspension du compte.</b></p>
      <p>
        Les éclats ne sont ni remboursés ni transférés à la fermeture de votre compte : le compte est anonymisé et le journal des
        éclats est conservé comme preuve des tirages, mais plus personne ne peut s’en servir. Pendant une suspension, vous n’avez plus
        accès à votre compte, éclats compris ; si la suspension est levée, votre solde est inchangé.{" "}
        <V>[À DÉCIDER : sort des éclats d’un compte banni définitivement, et information du membre, avant la fermeture, que ses éclats seront perdus]</V>
      </p>
      <p><b>Modifications.</b></p>
      <p>
        La fabrication et la transformation en éclats peuvent être suspendues temporairement (maintenance, abus) ; votre solde est
        conservé. Nous pouvons modifier pour l’avenir les règles d’obtention et d’utilisation des éclats (par exemple le coût de
        fabrication) ; ces modifications sont annoncées à l’avance et ne touchent pas aux éclats déjà gagnés.{" "}
        <V>[À DÉCIDER : délai de préavis, et nécessité ou non de l’acceptation des membres pour une baisse de valeur ou une hausse du coût de fabrication]</V>
      </p>
      <h2>9. Qui vend les caisses</h2>
      <p>
        Les caisses, les lots de 10 et les abonnements sont vendus par <V>{C.legalName}</V>, qui encaisse le paiement (par{" "}
        <V>{C.paymentProvider}</V>), émet la facture en son nom et répond envers vous de la fourniture du contenu, de la garantie
        légale de conformité et des remboursements. Le créateur de la collection fournit les photos et perçoit une part du prix
        payé, fixée par les conditions créateurs.{" "}
        <V>[À DÉCIDER : qualification juridique de la vente (revente par OnlyCase en son nom propre, ou intermédiation pour le compte du créateur) et statut des créateurs (professionnels ou particuliers)]</V>{" "}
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
          <tr><td>Vérification d’âge (résultat uniquement)</td><td>Bloquer l’accès aux mineurs</td><td>Obligation légale</td><td>Durée de vie du compte</td></tr>
          <tr><td>Vérification d’identité des créateurs (résultat uniquement, les documents restent chez le prestataire)</td><td>Vérifier qui publie des photos</td><td>Obligation légale, intérêt légitime</td><td>Vérification réussie : durée de vie du compte ; non aboutie : 90 jours après sa dernière mise à jour</td></tr>
          <tr><td>Achats et montants, factures</td><td>Facturation, plafonds de dépenses, litiges</td><td>Contrat, obligation légale</td><td>10 ans au moins (comptabilité)</td></tr>
          <tr><td>Tirages, collection, éclats et graines qui ont servi à vos tirages</td><td>Faire fonctionner le service et prouver l’équité</td><td>Contrat, intérêt légitime</td><td>Conservés sans limite de durée (journal des tirages en ajout seul), rattachés à un compte anonymisé après la suppression du vôtre ; une graine révélée qui n’a servi à aucun tirage : 30 jours</td></tr>
          <tr><td>Échanges : date d’activation des échanges, offres envoyées et reçues (l’autre membre, les photos, les dates et l’issue)</td><td>Faire fonctionner les échanges entre membres, conserver l’historique des échanges</td><td>Contrat</td><td>Offres et historique conservés sans limite de durée à ce jour <V>[À DÉCIDER : durée de conservation de l’historique des échanges]</V> ; offres en cours retirées quand vous arrêtez les échanges ou supprimez votre compte</td></tr>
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
