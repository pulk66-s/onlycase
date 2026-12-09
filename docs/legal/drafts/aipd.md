# Analyse d'impact relative à la protection des données (AIPD, art. 35 RGPD), brouillon

> **BROUILLON, à faire relire par un avocat ou un DPO. Ce n'est pas un avis juridique.** Rédigé le 9 décembre 2026 à partir
> du code de `main` (dcaba5c). Méthode inspirée de la méthode PIA de la CNIL (contexte, principes fondamentaux, risques,
> plan d'action). Les traitements sont décrits dans [`registre-des-traitements.md`](registre-des-traitements.md) (fiches T1
> à T21), auquel cette analyse renvoie.
> Marqueurs : **[AVOCAT]**, **[À DÉCIDER]** (mesure pas encore en place ou choix à faire), **[À COMPLÉTER]**.

## 1. Pourquoi une AIPD est obligatoire

Au moins trois critères des lignes directrices du CEPD (WP248) et de la liste CNIL des traitements soumis à AIPD sont réunis
(deux suffisent) :

1. **Données sensibles (art. 9)** : l'inscription, les achats, la collection, les échanges et les messages d'un membre
   révèlent sa consommation de contenus sexuels et souvent ses préférences (quels créateurs, quels contenus) ; les photos
   révèlent la vie sexuelle des personnes représentées ; la vérification d'identité des créateurs passe par une comparaison
   faciale (biométrie, chez Didit).
2. **Personnes vulnérables** : mécanique de tirages aléatoires payants, proche du jeu (risque d'addiction) ; risque
   d'atteinte grave pour les personnes représentées (diffusion non consentie, chantage).
3. **Grande échelle / évaluation** : vocation à ouvrir au public dans plusieurs pays (français, anglais, espagnol) ;
   recommandations à partir des ouvertures du membre (`src/server/recommendations.ts`, sans profil stocké).
4. **Usage innovant** : tirages vérifiables par graines cryptographiques, échanges d'objets numériques.

**Calendrier.** L'AIPD doit précéder le traitement. La bêta fermée tourne déjà depuis octobre 2026 avec de vrais comptes
(argent fictif, créateurs de démo « [Bot] » à côté de comptes réels). Décision du 9 décembre 2026 : tout ce qui est obtenu
pendant la bêta (argent fictif, caisses, photos, éclats, crédits, points) sera supprimé à la fin de la bêta, sans
conversion ni compensation, et la production démarrera avec des données vierges (CGU art. 7 bis). [AVOCAT] Faut-il finaliser l'AIPD avant de
poursuivre la bêta, et consulter la CNIL (art. 36) si un risque résiduel élevé demeure ?

## 2. Contexte

- **Responsable** : [RAISON SOCIALE] (non créée). Développement et exploitation par Hugo seul ; un seul compte ADMIN en
  production, qui est aussi le super admin (`SUPER_ADMIN_EMAIL`).
- **Service** : plateforme où des créateurs majeurs vendent des séries de photos et vidéos pour adultes, tirées au hasard
  dans des « cases » ; collection, doublons convertis en éclats, fabrication, échanges entre membres, messagerie
  membre-créateur, combat de cartes sans mise (coupé).
- **Personnes concernées** : membres (acheteurs), créateurs, personnes représentées (souvent non membres), auteurs de
  notifications DSA, demandeurs d'accès bêta, modérateurs.
- **Infrastructure** : un serveur OVHcloud (Next.js sous systemd, Postgres local, nginx), médias sur disque
  (`/srv/onlycase/storage`), sauvegardes nocturnes vers le VPS my_world. Miroir Rust en cours (`rust/`), mêmes règles.

## 3. Principes fondamentaux

### 3.1 Finalités et bases légales
Détaillées fiche par fiche dans le registre. Point dur : **la base de l'art. 9-2** pour les données qui révèlent la vie
sexuelle des membres.
- Option A : **consentement explicite** (9-2-a) recueilli à l'inscription, distinct de l'acceptation des CGU ; retrait =
  fermeture du compte (le service ne peut pas fonctionner sans ces données). [AVOCAT] Un consentement dont le retrait ferme le
  compte est-il « libre » ?
- Option B : considérer que l'inscription à un service adulte n'est pas en soi une donnée sur la vie sexuelle, et traiter
  seulement les données fines (préférences déduites) sous 9-2-a. [AVOCAT]
- Aujourd'hui : la politique de confidentialité cite seulement contrat, obligation légale et intérêt légitime ; aucune case
  de consentement explicite art. 9 n'existe (`src/app/[lang]/legal/content.fr-a.tsx`). [À DÉCIDER] Ajouter une case
  distincte à l'inscription si l'option A est retenue.

### 3.2 Minimisation (ce qui est déjà fait)
- Pas de nom réel des membres : e-mail et pseudo seulement ; les demandes bêta (prénom, nom) ne sont jamais copiées sur le
  compte.
- KYC : OnlyCase ne garde que le statut, pièces et selfie restent chez Didit ; sessions non abouties effacées chez Didit puis
  chez nous après 90 jours.
- Vérification d'âge : résultat seul (`ageVerifiedAt`).
- Factures sans donnée personnelle (référence client).
- Journal de connexion sans mot de passe, jeton ni adresse saisie ; journal des e-mails sans corps.
- Images réencodées sans EXIF, métadonnées des vidéos retirées (GPS, appareil, dates).
- Erreurs du navigateur sans donnée personnelle (`ClientError`).
- Échanges : un membre ne voit jamais l'image d'une photo qu'il ne possède pas.
- Aucun outil d'audience, aucun traceur publicitaire, aucune requête tierce depuis le navigateur.

### 3.3 Durées de conservation
Toutes fixées dans `src/lib/retention.ts` et docs/RETENTION.md, avec gels judiciaires prioritaires.
**Mais la purge est coupée** (réglage `retentionPurge`, passe à blanc) : rien n'est effacé aujourd'hui. [À DÉCIDER] Activer
la purge avant l'ouverture publique (la politique de confidentialité l'annonce déjà). Durées encore ouvertes : registre des
réquisitions, comptes inactifs, données d'identification après fermeture, historique des échanges, rotation des
sauvegardes, journaux nginx.

### 3.4 Droits des personnes
- Export en un clic (« Télécharger mes données »), suppression du compte en un clic (mot de passe redemandé), avec
  pseudonymisation de ce qui doit rester (achats, tirages) et report en cas de gel (`src/server/account-deletion.ts`).
- Personnes représentées non membres : droits par dpo@ et signalement (politique de confidentialité, réglage
  `modelReleases`). [À DÉCIDER] Procédure interne écrite (vérifier l'identité de la personne qui se dit représentée sans
  divulguer l'autorisation à un tiers).
- Rectification, opposition, limitation : par e-mail, non outillées. [À DÉCIDER] Registre des demandes et délai d'un mois.

### 3.5 Sous-traitants et transferts
Voir registre § 1. **Aucun DPA signé à ce jour.** [À DÉCIDER] Signer avant l'ouverture : OVH, SMTP, Didit, PSP, prestataire
d'âge. [AVOCAT] Transferts hors UE (Didit, Google, PSP).

## 4. Risques

Échelle : vraisemblance et gravité notées 1 (négligeable) à 4 (maximale), comme la méthode CNIL. « Avant » = sans les
mesures ; « Résiduel » = avec les mesures déjà codées **et actives en production**. Les mesures codées mais coupées
n'abaissent le risque qu'une fois activées.

### R1. Divulgation de l'usage du service ou de l'historique d'un membre (accès illégitime, fuite)
- **Sources** : intrusion sur le serveur, vol d'une sauvegarde, compte de membre piraté, erreur d'autorisation, modérateur
  indiscret.
- **Impacts** : révélation de la vie sexuelle, chantage, atteinte à la réputation, rupture familiale ou professionnelle.
- **Mesures en place** : HTTPS/HSTS, CSP stricte, scrypt, limites de débit et anti-énumération (PR #73), audit des
  autorisations (PR #75), médias servis au seul détenteur, journal de connexion, sessions révocables, export et suppression,
  pas de traceur tiers, un seul compte administrateur.
- **Mesures codées, coupées** : double authentification (`twoFactor`), alertes de nouvelle connexion (`loginAlerts`), URL
  signées (`privateMedia`).
- **Manquantes** : [À DÉCIDER] chiffrement des sauvegardes ; chiffrement au repos de la base et des médias ; 2FA obligatoire
  pour les modérateurs activée ; audit externe ; politique de mots de passe du serveur et des accès SSH documentée.
- **Avant** : V3 / G4. **Résiduel aujourd'hui** : V2 / G4 (élevé). **Cible** (réglages activés + sauvegardes chiffrées) :
  V1-2 / G4.

### R2. Diffusion d'une photo sans le consentement d'une personne représentée, ou d'un mineur
- **Sources** : créateur malveillant ou négligent, faux consentement, ex-partenaire, image volée à une autre plateforme,
  hypertrucage.
- **Impacts** : atteinte maximale (vie privée, dignité, infraction pénale), irréversible si copiée hors plateforme.
- **Mesures en place** : KYC du créateur (Didit, âge ≥ 18) mais **réglage `kycVerification` coupé en production** ;
  certification obligatoire des droits et consentements (`rightsAttestedAt`) ; relecture humaine de chaque collection et de
  chaque photo ajoutée avant diffusion ; signalement avec masquage immédiat pour mineur / non consenti / illicite ; retrait
  d'urgence et gels ; procédure PHAROS ; médias jamais publics (session exigée), redistribution
  interdite par les CGU.
- **Codées, coupées** : liste attestée des personnes représentées et autorisations chiffrées (`modelReleases`) ; DSA
  (`dsa`).
- **Manquantes** : [À DÉCIDER] vérification d'identité de chaque personne représentée (option c) ; dépôt obligatoire de
  l'autorisation ; détection par empreintes (hash matching) ; filigrane invisible par membre pour remonter une fuite ; sortie
  du tirage des photos retirées (`src/server/draw.ts` ne filtre pas `hiddenAt`).
- **Avant** : V3 / G4. **Résiduel aujourd'hui** : V2-3 / G4 (élevé, surtout avec le KYC coupé). **Cible** : V1-2 / G4.
- [AVOCAT] Avec un risque résiduel qui reste de gravité maximale, consultation préalable de la CNIL (art. 36) ?

### R3. Fuite des données de vérification d'identité ou des autorisations signées
- **Sources** : compromission chez Didit ; vol de la clé `MODEL_RELEASE_KEY` ; modérateur abusif.
- **Impacts** : usurpation d'identité, identification de personnes représentées.
- **Mesures** : pièces chez Didit seulement ; autorisations chiffrées en enveloppe AES-256-GCM, clé hors sauvegardes et
  copie hors ligne ; ouverture par un modérateur avec motif, journalisée avant lecture (`ReleaseAccessLog`) ; erreurs
  constantes.
- **Manquantes** : [À DÉCIDER] DPA Didit (durée chez lui, sous-traitants ultérieurs, lieu) ; Hugo doit encore recopier la
  clé dans son gestionnaire et sur papier (MODEL_RELEASES.md, « Avant d'activer le flag »).
- **Avant** : V2 / G4. **Résiduel** : V1 / G3.

### R4. Sauvegardes : copie complète hors du serveur principal
- **Sources** : compromission du VPS my_world, qui héberge aussi d'autres projets personnels.
- **Impacts** : tout R1 et une partie de R2 en une fois (base complète + médias).
- **Mesures** : clé SSH restreinte par rrsync ; clés de chiffrement hors sauvegarde (autorisations et 2FA illisibles).
- **Manquantes** : [À DÉCIDER] chiffrer les sauvegardes avant envoi (par exemple `age` ou `restic` avec une clé hors
  VPS) ; fixer la rotation ; documenter l'hébergeur et le pays du VPS ; séparer le VPS de sauvegarde des autres usages.
- **Avant** : V2 / G4. **Résiduel aujourd'hui** : V2 / G4 (élevé). **Cible** : V1 / G2.

### R5. Conservation excessive
- **Sources** : purge coupée ; données sans durée (réquisitions, échanges, journal des tirages, sauvegardes).
- **Impacts** : exposition plus longue en cas de fuite ; non-conformité art. 5-1-e.
- **Mesures** : durées définies et purge codée et testée, gels prioritaires.
- **Manquantes** : [À DÉCIDER] activer `retentionPurge` ; trancher les durées ouvertes (§ 3.3).
- **Avant** : V4 / G2. **Résiduel aujourd'hui** : V4 / G2. **Cible** : V1 / G2.

### R6. Atteinte aux membres vulnérables (dépense compulsive)
- **Sources** : tirages aléatoires payants, abonnements, séries quotidiennes, incitation à la complétion.
- **Impacts** : pertes financières, détresse ; données de jeu responsable révélant une vulnérabilité.
- **Mesures** : plafond hebdomadaire (hausse différée 48 h), auto-exclusion 7 à 180 jours non levable, alertes de dépense,
  probabilités affichées avant tout achat, aucun compteur d'urgence près des boutons d'achat, Top créateurs sans critère
  d'argent, combat sans mise.
- **Manquantes** : voir les points « à faire valider » du LEGAL_TODO (abonnements, séries, parrainage, complétion).
- **Avant** : V3 / G3. **Résiduel** : V2 / G3.

### R7. Messagerie : harcèlement, sollicitation, chantage
- **Mesures** : blocage, signalement avec copie, accès modérateur journalisé, limites de débit.
- **Avant** : V3 / G3. **Résiduel** : V2 / G3.

### R8. Réquisitions et gels : divulgation à la personne visée ou excès de remise
- **Mesures** : super admin seul, journal de chaque consultation et export, export limité aux données demandées (messages
  des conversations nommées seulement), SHA-256, message neutre en cas de gel confidentiel.
- **Manquantes** : [AVOCAT] durée du registre ; message au membre dont l'effacement est reporté.
- **Avant** : V2 / G3. **Résiduel** : V1 / G3.

### R9. Échanges : exposition entre membres
- **Mesures** : participation volontaire, pseudo seul, jamais l'image d'une photo non possédée, blocage respecté, majeurs
  vérifiés (si `ageVerification`).
- **Avant** : V2 / G2. **Résiduel** : V1 / G2.

### R10. Indisponibilité ou perte de données (intégrité)
- **Mesures** : sauvegardes nocturnes testées (restauration sur Postgres 18), `pg_dump` avant chaque migration, supervision
  (`deploy/monitor`, alerte si la sauvegarde échoue ou a plus de 26 h).
- **Avant** : V2 / G3. **Résiduel** : V1 / G2. Perte de `MODEL_RELEASE_KEY` = autorisations illisibles pour toujours
  (copie hors ligne à finir).

## 5. Synthèse et plan d'action

| Priorité | Mesure | Risques | État |
|---|---|---|---|
| 1 | Rallumer `kycVerification` (Didit en production, DPA signé) avant tout créateur réel ouvert au public | R2, R3 | [À DÉCIDER] |
| 1 | Activer `modelReleases` ; décider dépôt obligatoire de l'autorisation et vérification des personnes représentées | R2 | [À DÉCIDER] |
| 1 | Chiffrer les sauvegardes, fixer leur rotation, documenter le VPS | R1, R4 | [À DÉCIDER] |
| 1 | Activer `twoFactor` (2FA obligatoire des modérateurs) et `privateMedia` | R1 | [À DÉCIDER] |
| 1 | Activer `retentionPurge` | R5 | [À DÉCIDER] |
| 2 | Hash matching CSAM (prestataire) | R2 | [À DÉCIDER] |
| 2 | Sortir les photos retirées du tirage | R2 | [À DÉCIDER] |
| 2 | DPA : OVH, SMTP, Didit, PSP, vérification d'âge | tous | [À DÉCIDER] |
| 2 | Base art. 9 et éventuelle case de consentement explicite | tous | [AVOCAT] |
| 2 | Activer `loginAlerts` et `dsa` (une fois `abuseEmail` rempli) | R1, R2 | [À DÉCIDER] |
| 3 | Chiffrement au repos des médias et de la base | R1, R4 | [À DÉCIDER] |
| 3 | Filigrane invisible par membre | R2 | [À DÉCIDER] |
| 3 | Audit de sécurité externe avant ouverture | tous | [À DÉCIDER] |
| 3 | Procédure écrite pour les demandes des personnes représentées | R2 | [À DÉCIDER] |

**Conclusion provisoire.** Avec les mesures **actives en production aujourd'hui**, les risques R1, R2 et R4 restent
**élevés** (gravité maximale, vraisemblance non négligeable). L'ouverture au public ne devrait pas avoir lieu avant les
mesures de priorité 1. Une fois celles-ci en place, le risque résiduel de R2 reste de gravité maximale par nature :
[AVOCAT] décider s'il faut une consultation préalable de la CNIL (art. 36).

## 6. Validation

| Rôle | Nom | Date | Avis |
|---|---|---|---|
| Responsable de traitement | [NOM] | | |
| DPO / référent | [À DÉCIDER] | | |
| Avocat | | | |
| Avis des personnes concernées (art. 35-9), par exemple un panel de créateurs de la bêta | [À DÉCIDER] | | |

Révision : à chaque activation d'un réglage listé ici, à l'arrivée du PSP et du prestataire d'âge, et au moins une fois par an.
