import type { ReactNode } from "react";
import { COMPANY as C, type LegalSlug } from "@/lib/legal/company";

/** Valeur à compléter : surlignée tant qu'elle est entre crochets. */
export function V({ children }: { children: string }) {
  return children.startsWith("[") ? <mark className="todo">{children}</mark> : <>{children}</>;
}

export const CONTENT: Record<LegalSlug, ReactNode> = {
  "mentions-legales": (
    <>
      <h2>Éditeur du site</h2>
      <p>
        {C.brand} est édité par <V>{C.legalName}</V>, <V>{C.form}</V> au capital de <V>{C.capital}</V>,
        immatriculée au <V>{C.registration}</V>, TVA <V>{C.vat}</V>.<br />
        Siège social : <V>{C.address}</V>.<br />
        Directeur de la publication : <V>{C.publisher}</V>.<br />
        Contact : <V>{C.email}</V>.
      </p>
      <h2>Hébergeur</h2>
      <p><V>{C.host.name}</V>, <V>{C.host.address}</V>, <V>{C.host.phone}</V>.</p>
      <h2>Médiation de la consommation</h2>
      <p>
        En cas de litige non résolu avec notre service client, tu peux saisir gratuitement le médiateur de la consommation :{" "}
        <V>{C.mediator}</V>. Tu peux aussi utiliser la plateforme européenne de règlement en ligne des litiges :{" "}
        ec.europa.eu/consumers/odr.
      </p>
      <h2>Propriété intellectuelle</h2>
      <p>
        La marque, le site, ses textes, son interface et ses animations sont protégés. Les photographies appartiennent à leurs
        créateurs ; l’achat d’une case donne un droit d’accès et de consultation privé, pas la propriété ni le droit de les
        diffuser, copier ou revendre.
      </p>
      <h2>Contenu réservé aux adultes</h2>
      <p>Ce site propose des contenus pour adultes. Son accès est strictement interdit aux mineurs.</p>
    </>
  ),

  cgu: (
    <>
      <h2>1. Objet</h2>
      <p>
        Les présentes conditions encadrent l’utilisation de {C.brand}, une plateforme où l’utilisateur ouvre des « cases » pour
        obtenir une photo tirée au hasard dans une série, la collectionner et la compléter.
      </p>
      <h2>2. Accès réservé aux majeurs</h2>
      <p>
        Tu dois avoir au moins 18 ans (ou l’âge de la majorité dans ton pays s’il est plus élevé). Tu déclares ta majorité à l’inscription et une vérification d’âge est exigée
        avant tout achat ; nous pouvons suspendre ou clôturer tout compte dont la majorité n’est pas établie.
      </p>
      <h2>3. Compte</h2>
      <p>
        Tu fournis des informations exactes, tu gardes tes identifiants confidentiels et tu es responsable de l’activité de ton
        compte. Un compte est strictement personnel : revente, prêt ou partage sont interdits.
      </p>
      <h2>4. Fonctionnement des cases</h2>
      <ul>
        <li>Chaque ouverture tire une photo selon des probabilités publiées pour chaque rareté (voir « Jeu responsable et probabilités »).</li>
        <li>Les doublons sont convertis en éclats ✦, que tu peux dépenser pour fabriquer une photo manquante de la même série.</li>
        <li>Les photos, éclats et autres éléments n’ont <b>aucune valeur monétaire</b> : ils ne peuvent être ni échangés, ni revendus, ni remboursés en argent.</li>
        <li>Chaque tirage est vérifiable grâce à un système de graines cryptographiques ; tu peux le contrôler à tout moment.</li>
      </ul>
      <h2>5. Contenus et créateurs</h2>
      <p>
        Les créateurs garantissent être majeurs, détenir tous les droits sur leurs contenus et avoir obtenu le consentement écrit de
        chaque personne représentée, dont la majorité est justifiée. Les contenus illicites ou non consentis sont interdits et
        retirés sans délai (voir « Signaler un contenu »).
      </p>
      <h2>6. Comportements interdits</h2>
      <p>
        Fraude, contournement des limites ou de la vérification d’âge, usage de robots ou de failles, capture ou redistribution des
        photos, harcèlement, tout contenu illégal. Nous pouvons suspendre ou clôturer un compte en cas de manquement.
      </p>
      <h2>7. Disponibilité et responsabilité</h2>
      <p>
        Nous faisons de notre mieux pour assurer un service continu, sans garantie d’absence d’interruption. Notre responsabilité ne
        peut être engagée pour des dommages indirects, sauf disposition légale contraire.
      </p>
      <h2>8. Modification des conditions</h2>
      <p>Nous pouvons faire évoluer ces conditions ; les changements importants te sont notifiés à l’avance. Droit français applicable, sans préjudice des règles protectrices du consommateur de ton pays de résidence.</p>
    </>
  ),

  cgv: (
    <>
      <h2>1. Prix et paiement</h2>
      <p>
        Les prix sont indiqués en euros, toutes taxes comprises. Le paiement est traité par <V>{C.paymentProvider}</V> ; nous ne
        conservons pas tes données de carte. L’achat est confirmé et les tirages sont réalisés une fois le paiement validé.
      </p>
      <h2>2. Nature du service</h2>
      <p>
        Une case est un contenu numérique fourni immédiatement, sans support matériel : à l’ouverture, une photo est tirée et ajoutée
        à ta collection.
      </p>
      <h2>3. Droit de rétractation</h2>
      <p>
        Conformément à l’article L.221-28, 13° du Code de la consommation, tu demandes l’exécution immédiate du service et tu
        renonces à ton droit de rétractation de 14 jours <b>dès que tu confirmes l’achat</b>, le contenu étant fourni aussitôt.
        Cette information t’est présentée avant chaque achat.
      </p>
      <h2>4. Remboursement</h2>
      <p>
        Hors droit de rétractation, nous remboursons toute case non ouverte ou mal exécutée (paiement débité sans tirage, double
        débit, erreur technique avérée). Écris-nous à <V>{C.email}</V> avec l’identifiant de l’achat.
      </p>
      <h2>5. Limite de dépense</h2>
      <p>
        Tu peux fixer une limite de dépense hebdomadaire dans ton profil, appliquée sur 7 jours glissants. Tu peux la baisser à tout
        moment avec effet immédiat.
      </p>
      <h2>6. Garanties légales</h2>
      <p>
        Tu bénéficies de la garantie légale de conformité des contenus numériques (articles L.224-25-1 et suivants du Code de la
        consommation).
      </p>
      <h2>7. Service client et litiges</h2>
      <p>Réclamations : <V>{C.email}</V>. Médiation : voir les mentions légales.</p>
    </>
  ),

  confidentialite: (
    <>
      <p>
        Le responsable du traitement est <V>{C.legalName}</V> (<V>{C.address}</V>). Contact protection des données :{" "}
        <V>{C.dpoEmail}</V>. Nous traitons ton compte avec une discrétion particulière : la consommation de contenus pour adultes
        relève de ta vie privée.
      </p>
      <h2>Données que nous traitons</h2>
      <table>
        <thead><tr><th>Donnée</th><th>Pourquoi</th><th>Base légale</th><th>Durée</th></tr></thead>
        <tbody>
          <tr><td>E-mail, pseudo, mot de passe (haché), identifiant Google si tu l’utilises</td><td>Créer et sécuriser ton compte, vérifier ton adresse</td><td>Contrat</td><td>Durée du compte</td></tr>
          <tr><td>Vérification d’âge (résultat uniquement)</td><td>Interdire l’accès aux mineurs</td><td>Obligation légale</td><td>Durée du compte</td></tr>
          <tr><td>Achats et montants</td><td>Facturation, limites de dépense, litiges</td><td>Contrat, obligation légale</td><td>10 ans (comptabilité)</td></tr>
          <tr><td>Tirages, collection, éclats, graines</td><td>Faire fonctionner le service et prouver l’équité</td><td>Contrat, intérêt légitime</td><td>Durée du compte + 5 ans (preuve)</td></tr>
          <tr><td>Préférences (son)</td><td>Confort d’usage, stockées sur ton appareil</td><td>Nécessaire au service</td><td>Sur ton appareil</td></tr>
        </tbody>
      </table>
      <p>Nous ne vendons pas tes données, n’utilisons aucun traceur publicitaire et ne te profilons pas à des fins commerciales.</p>
      <h2>Qui y accède</h2>
      <p>
        Notre hébergeur (<V>{C.host.name}</V>), notre prestataire de paiement (<V>{C.paymentProvider}</V>) et notre prestataire de
        vérification d’âge (<V>{C.ageProvider}</V>), uniquement pour fournir leur service. Tout transfert hors Union européenne est
        encadré par des garanties appropriées.
      </p>
      <h2>Tes droits</h2>
      <p>
        Accès, rectification, effacement, limitation, opposition et portabilité. Tu peux télécharger tes données depuis ton profil
        (« Télécharger mes données »). Pour le reste, écris à <V>{C.dpoEmail}</V> ; nous répondons sous un mois. Tu peux aussi
        saisir la CNIL (cnil.fr). Certaines données (facturation, preuve des tirages) doivent être conservées malgré une demande d’effacement.
      </p>
      <h2>Sécurité</h2>
      <p>Connexions chiffrées, journal des tirages en ajout seul, photos servies uniquement à leur propriétaire.</p>
    </>
  ),

  cookies: (
    <>
      <p>
        {C.brand} <b>n’utilise aucun cookie publicitaire, de mesure d’audience ou de suivi</b>. Nous n’avons donc pas de bannière de
        consentement.
      </p>
      <h2>Ce qui est stocké sur ton appareil</h2>
      <table>
        <thead><tr><th>Nom</th><th>Rôle</th><th>Durée</th></tr></thead>
        <tbody>
          <tr><td><code>oc-sound</code></td><td>Se souvenir de ton choix d’activer ou couper le son</td><td>Jusqu’à suppression</td></tr>
          <tr><td><code>oc_session</code></td><td>Te garder connecté (cookie strictement nécessaire, inaccessible au JavaScript)</td><td>30 jours maximum, ou jusqu’à la déconnexion</td></tr>
          <tr><td><code>oc_oauth</code></td><td>Sécuriser la connexion avec Google (cookie temporaire, uniquement pendant la connexion)</td><td>10 minutes</td></tr>
        </tbody>
      </table>
      <p>Ces éléments sont nécessaires au service ou purement fonctionnels, et exemptés de consentement. Tu peux les effacer dans les réglages de ton navigateur.</p>
    </>
  ),

  "jeu-responsable": (
    <>
      <h2>Ce que tu dois savoir</h2>
      <ul>
        <li>Le résultat de chaque case est aléatoire : rien ne garantit d’obtenir une photo précise.</li>
        <li>Les photos et éclats n’ont aucune valeur en argent et ne peuvent pas être revendus.</li>
        <li>Ouvrir des cases est un divertissement payant : ne dépense que ce que tu peux perdre sans conséquence.</li>
        <li>Accès interdit aux mineurs.</li>
      </ul>
      <h2>Probabilités publiées</h2>
      <p>Les taux de base de la série « Golden Hour » sont :</p>
      <table>
        <thead><tr><th>Rareté</th><th>Taux de base</th><th>Taux réel avec pitié</th><th>Éclats par doublon</th><th>Coût de fabrication</th></tr></thead>
        <tbody>
          <tr><td>Commune</td><td>60 %</td><td>57,1 %</td><td>1</td><td>5</td></tr>
          <tr><td>Peu commune</td><td>25 %</td><td>23,8 %</td><td>3</td><td>15</td></tr>
          <tr><td>Rare</td><td>10 %</td><td>12,3 %</td><td>10</td><td>50</td></tr>
          <tr><td>Épique</td><td>4 %</td><td>5,0 %</td><td>30</td><td>150</td></tr>
          <tr><td>Légendaire</td><td>1 %</td><td>1,8 %</td><td>100</td><td>500</td></tr>
        </tbody>
      </table>
      <p>
        <b>Pitié :</b> un légendaire est garanti à la 90ᵉ ouverture sans en obtenir (les chances augmentent dès la 76ᵉ), et une
        Rare ou mieux est garantie toutes les 10 ouvertures. Dans une rareté tirée, les photos que tu n’as pas encore sont
        prioritaires. Les statistiques observées sont publiques dans l’onglet « Équité ».
      </p>
      <h2>Tirage vérifiable</h2>
      <p>
        Avant tes tirages, nous publions l’empreinte (hash) de notre graine secrète. Chaque tirage est calculé avec elle et ta graine
        client ; la graine est révélée à la rotation, et tu peux recalculer tous tes tirages.
      </p>
      <h2>Tes outils de contrôle</h2>
      <ul>
        <li><b>Limite de dépense hebdomadaire</b>, à fixer dans ton profil et modifiable à la baisse à tout moment.</li>
        <li>Historique complet de tes ouvertures et de tes dépenses dans ton profil.</li>
        <li>Export de tes données et possibilité de demander la clôture de ton compte.</li>
      </ul>
      <h2>Besoin d’aide ?</h2>
      <p>
        Si tu sens que tu dépenses plus que prévu, fais une pause et parle-en. En France : <b>Joueurs Info Service</b>,{" "}
        09 74 75 13 13 (appel non surtaxé, 7j/7), joueurs-info-service.fr. Tu peux aussi nous écrire à <V>{C.email}</V> pour
        faire clôturer ton compte.
      </p>
    </>
  ),

  "conditions-createurs": (
    <>
      <h2>1. Qui peut devenir créateur</h2>
      <p>
        Toute personne majeure dont l’identité et la majorité ont été vérifiées. Le mode créateur s’active et se désactive à tout moment depuis
        l’espace « Créateur » ; en le désactivant, tes tirages sont retirés de la vente, mais les photos déjà obtenues par les membres leur restent acquises.
      </p>
      <h2>2. Tes contenus</h2>
      <ul>
        <li>Tu certifies détenir tous les droits sur les photos que tu publies.</li>
        <li>Toutes les personnes représentées sont majeures et ont donné leur consentement écrit à la publication et à la vente de leur image. Tu conserves ces justificatifs et les fournis sur demande.</li>
        <li>Sont interdits : tout contenu impliquant un mineur, non consenti, violent, discriminatoire, ou qui porte atteinte à la vie privée ou aux droits d’un tiers.</li>
        <li>L’image de couverture d’une collection est publique : elle ne doit pas être explicite.</li>
      </ul>
      <h2>3. Collections, raretés et prix</h2>
      <p>
        Tu choisis la rareté de chaque photo et le prix de chaque tirage (de 0,99 € à 99,99 € l’ouverture ; le lot de 10 coûte entre 5 et 10 fois ce prix).
        Les probabilités sont calculées automatiquement d’après les raretés utilisées et sont publiques. Une fois la collection publiée, ses photos et leurs
        raretés sont figées afin de garantir l’équité du tirage ; le prix reste modifiable. Tu ne peux pas acheter tes propres tirages.
      </p>
      <h2>4. Rémunération</h2>
      <p>
        Tu perçois <V>[80 %]</V> du prix payé par les membres, hors taxes et frais du prestataire de paiement. Modalités et calendrier de versement :{" "}
        <V>[à définir]</V>. Le montant affiché dans ton espace est indicatif tant que les versements ne sont pas en service.
      </p>
      <h2>5. Modération et sanctions</h2>
      <p>
        Nous pouvons retirer un contenu, suspendre une collection ou clôturer un compte en cas de manquement, de signalement fondé ou de demande d’une autorité.
        Voir « Signaler un contenu ».
      </p>
    </>
  ),

  signalement: (
    <>
      <p>
        Nous retirons rapidement tout contenu illicite. Si tu vois une photo qui te concerne sans ton accord, qui représente un
        mineur, ou qui est illégale ou contrefaisante, signale-la.
      </p>
      <h2>Comment signaler</h2>
      <p>Écris à <V>{C.abuseEmail}</V> en indiquant :</p>
      <ul>
        <li>le titre et le numéro de la photo et de sa série (ou l’adresse de la page) ;</li>
        <li>la raison du signalement (absence de consentement, mineur, contrefaçon, autre) ;</li>
        <li>ton nom et un moyen de te répondre (obligatoire pour une demande de retrait fondée sur tes droits).</li>
      </ul>
      <h2>Ce qui se passe ensuite</h2>
      <p>
        Nous accusons réception, retirons immédiatement le contenu manifestement illicite, puis examinons la situation avec le
        créateur. Les contenus impliquant un mineur sont retirés sans délai et transmis aux autorités (PHAROS, internet-signalement.gouv.fr).
      </p>
      <h2>Contenu intime diffusé sans accord</h2>
      <p>
        Si une photo intime de toi circule sans ton consentement, écris-nous : nous la retirons en priorité. Tu peux aussi
        contacter la plateforme Point de contact (pointdecontact.net) ou le 3018 (numéro d’aide aux victimes de cyberviolences).
      </p>
    </>
  ),
};
