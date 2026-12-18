# Registre des activités de traitement d'OnlyCase (art. 30 RGPD), brouillon

> **BROUILLON, à faire relire par un avocat ou un DPO. Ce n'est pas un avis juridique.** Rédigé le 9 décembre 2026 à partir
> du code de `main` (dcaba5c) : `prisma/schema.prisma`, `src/server/*`, [`RETENTION.md`](../../RETENTION.md),
> [`MODEL_RELEASES.md`](../../MODEL_RELEASES.md), [`AUTHORITIES.md`](../../AUTHORITIES.md), politique de confidentialité
> (`src/app/[lang]/legal/content.fr-a.tsx`, section `confidentialite`). Un traitement derrière un réglage (« flag ») coupé
> par défaut est signalé ; il entre dans le registre dès qu'il est activé.
> Marqueurs : **[AVOCAT]**, **[À DÉCIDER]**, **[À COMPLÉTER]** (identité de la société, prestataires non choisis).
>
> Ligne du LEGAL_TODO : « AIPD (la vie sexuelle est une donnée sensible, art. 9) + registre des traitements » (phase 3).
> L'analyse d'impact est dans [`aipd.md`](aipd.md).

## 0. Responsable de traitement et contacts

| | |
|---|---|
| Responsable de traitement | [RAISON SOCIALE], [FORME], [ADRESSE DU SIÈGE], RCS [VILLE + SIREN] (`COMPANY` dans `src/lib/legal/company.ts`, gabarits) |
| Représentant légal | [NOM DU PRÉSIDENT / DIRECTEUR DE LA PUBLICATION] |
| DPO ou référent | [À DÉCIDER] Aucun désigné (LEGAL_TODO, phase 3, « Désigner un DPO ou un référent »). [AVOCAT] Désignation obligatoire (art. 37-1-c : traitement à grande échelle de données de l'art. 9 comme activité de base) ? Probable dès l'ouverture publique |
| Contact protection des données | [dpo@…] (`COMPANY.dpoEmail`, gabarit) |
| Point de contact DSA | [report@…] (`COMPANY.abuseEmail`, gabarit) |

## 1. Sous-traitants et destinataires (vue d'ensemble)

| Prestataire | Rôle | Données | Lieu | Contrat (art. 28) | État |
|---|---|---|---|---|---|
| OVHcloud (serveur de production `onlycase.fr`, Ubuntu, systemd, Postgres local, nginx) | Hébergeur, sous-traitant | Toutes (base, médias dans `STORAGE_DIR=/srv/onlycase/storage`, journaux) | [À COMPLÉTER] centre de données (UE) | [À DÉCIDER] Accepter le DPA standard OVH et l'archiver | En service |
| VPS « my_world » de Hugo (sauvegardes nocturnes) | Stockage des sauvegardes | `pg_dump` complet de la base et copie `rsync` de `STORAGE_DIR` (médias, autorisations chiffrées, pièces des réquisitions) | [À COMPLÉTER] hébergeur et pays du VPS | [À DÉCIDER] Si le VPS est loué au nom de Hugo et non de la société : convention écrite ou reprise par la société | En service depuis le 27 novembre 2026 |
| Fournisseur SMTP (`SMTP_URL`, `MAIL_FROM` = no-reply@onlycase.fr) | Envoi des e-mails, sous-traitant | Adresse e-mail, objet et contenu des e-mails (liens à usage unique, reçus, factures, exposés des motifs) | [À COMPLÉTER] prestataire (OVH ?) | [À DÉCIDER] | En service |
| Didit (didit.me) | Vérification d'identité des créateurs (KYC), sous-traitant | Pièce d'identité, selfie, vivacité, comparaison faciale (données biométriques), âge ; OnlyCase ne reçoit que le statut | [AVOCAT] siège et lieux de traitement à vérifier, transferts hors UE ? | Non signé : LEGAL_TODO « signer son DPA » | Codé (`KYC_VERIFICATION=didit`), clés non renseignées en production |
| Prestataire de paiement (PSP adulte) | Paiement, remboursements, rétrofacturations | Montant, référence d'achat ; carte bancaire chez lui seulement | [À COMPLÉTER] | [À DÉCIDER] | Non choisi : paiement simulé (`PAYMENT_PROVIDER=mock`) en bêta |
| Prestataire de vérification d'âge (référentiel Arcom, double anonymat) | Vérification d'âge des membres | Selon la solution ; OnlyCase ne garde que `User.ageVerifiedAt` | [À COMPLÉTER] | [À DÉCIDER] | Non choisi (`COMPANY.ageProvider` gabarit) ; réglage `ageVerification` coupé en production pendant la bêta |
| Google (connexion « Se connecter avec Google ») | Responsable distinct (fournisseur d'identité) | Identifiant Google (`User.googleId`), e-mail vérifié | États-Unis (cadre EU-US DPF) [AVOCAT] | Conditions Google | En service |
| Outil « my_world » de Hugo (tableau de bord local) | Lit les retours bêta et demandes de fonctionnalités par `GET /api/admin/feedback` et `/api/feature-requests` (jeton `admin:read`) | Texte des retours, pseudo de l'auteur, onglet, navigateur | PC de Hugo | Usage interne du responsable | En service (bêta) |
| Autorités (police, justice, Arcom, PHAROS) | Destinataires sur réquisition | Selon la réquisition (export JSON horodaté, SHA-256) | France | Obligation légale | Registre en place |

Transferts hors UE : aucun depuis le navigateur (CSP `'self'`, aucun script ni police tiers). [AVOCAT] À vérifier pour Didit,
Google et les futurs PSP / prestataire d'âge.

## 2. Fiches de traitement

Pour chaque fiche : finalité, base légale, personnes, données (tables Prisma), destinataires, durée (docs/RETENTION.md),
sécurité. Les mesures de sécurité communes sont regroupées au § 3.

### T1. Comptes membres et authentification
- **Finalité** : créer et sécuriser le compte, vérifier l'adresse, connexion par mot de passe ou Google, double
  authentification, alertes de nouvelle connexion.
- **Base légale** : contrat (art. 6-1-b) ; sécurité : intérêt légitime (6-1-f).
- **Personnes** : membres, créateurs, modérateurs.
- **Données** : `User` (e-mail, pseudo, rôle, empreinte scrypt du mot de passe, `googleId`, dates d'acceptation des CGU et
  version `termsVersion`, déclaration de majorité `adultDeclaredAt`, langue, renonciation à la rétractation
  `withdrawalWaivedAt`, préférences d'astuces) ; `Session` et `EmailToken` (empreintes de jetons seulement) ; `ApiToken`
  (MCP, réglage `mcp` coupé) ; `TwoFactor` (secret TOTP chiffré AES-256-GCM par `TWO_FACTOR_KEY`), `TwoFactorRecoveryCode`
  (SHA-256), `TwoFactorChallenge` (réglage `twoFactor` coupé) ; cookies `oc_session`, `oc_oauth`, `oc_2fa`, `oc_locale`.
- **Destinataires** : modérateurs (recherche de comptes) ; Google pour la connexion Google ; SMTP.
- **Durée** : durée de vie du compte ; à la suppression, la ligne `User` est pseudonymisée (`src/server/account-deletion.ts`).
  Sessions, jetons e-mail et MCP : expiration + 7 jours ; connexions 2FA en attente : 1 jour. [AVOCAT] Comptes inactifs
  3 ans et comptes jamais vérifiés : aucune règle (RETENTION.md « À décider »).

### T2. Journal de connexion (LCEN)
- **Finalité** : conserver les données de connexion exigées par la loi ; détecter les intrusions ; alertes de nouvelle
  connexion (réglage `loginAlerts`, coupé).
- **Base légale** : obligation légale (6-1-c : LCEN art. 6-II, décret n° 2021-1362) ; intérêt légitime (sécurité).
- **Données** : `ConnectionLog` (date, IP, navigateur coupé à 300 caractères, méthode, succès, code d'erreur) ; jamais le mot
  de passe, ni le jeton, ni l'adresse saisie.
- **Destinataires** : administrateurs ; autorités sur réquisition.
- **Durée** : 1 an, y compris après la suppression du compte (rattaché à l'identifiant pseudonymisé). [AVOCAT] Le décret
  2021-1362 vise aussi les données d'identification (1 an après la fermeture du compte) : aujourd'hui l'e-mail est effacé
  tout de suite (RETENTION.md).

### T3. Vérification d'âge des membres
- **Finalité** : interdire l'accès des mineurs ; condition des achats, fabrications, abonnements, échanges et de l'accès
  créateur (réglage `ageVerification`).
- **Base légale** : obligation légale (LCEN art. 10 / loi SREN si contenu pornographique, [AVOCAT]) ; déclaration de majorité
  à l'inscription : contrat.
- **Données** : `User.adultDeclaredAt`, `User.ageVerifiedAt` (résultat seulement) ; `AgeCheckSession` (identifiant de
  session chez le prestataire et statut, aucune image ni date de naissance) ; cookie `oc_age` du mur d'âge déclaratif
  (réglage `ageGate`, coupé).
- **Destinataires** : Didit (`AGE_VERIFICATION=didit`, estimation d'âge par selfie ou pièce d'identité), sous-traitant ;
  DPA à signer, comme pour le KYC.
- **Durée** : `ageVerifiedAt` pendant la vie du compte ; sessions non abouties purgées après 90 jours (chez Didit aussi) ;
  toutes effacées chez Didit à la suppression du compte.
- **État** : Didit branché, réglage `ageVerification` coupé en production pendant la bêta ; conformité au référentiel
  Arcom (double anonymat) [AVOCAT]. Le mode `AGE_VERIFICATION=mock` est ignoré en production (`src/server/accounts.ts`).

### T4. Créateurs et vérification d'identité (KYC)
- **Finalité** : vérifier l'identité et la majorité de qui publie ; profil public du créateur ; rémunération.
- **Base légale** : obligation légale [AVOCAT : laquelle exactement ? LCEN art. 6 (identification des fournisseurs de
  contenus), DAC7 pour les vendeurs] et intérêt légitime (lutte contre les contenus illicites) ; contrat (conditions
  créateurs). **Biométrie** chez Didit (comparaison faciale) : art. 9-1 ; [AVOCAT] fondement art. 9-2 (consentement explicite
  du créateur ?).
- **Données** : `Creator` (@, nom affiché, bio, page publique, `revenueShareBps`, `kycVerifiedAt`), `KycSession` (fournisseur,
  identifiant chez lui, URL, statut). Pièces et selfie restent chez Didit.
- **Destinataires** : Didit ; public (profil et page `/creators/<handle>`, indexée, désactivable par le créateur).
- **Durée** : session approuvée : durée de vie du créateur ; session non aboutie : 90 jours, d'abord effacée chez Didit
  (`eraseKycSessions`). [À DÉCIDER] Durée de conservation chez Didit après approbation (à fixer dans le DPA).

### T5. Personnes représentées et autorisations signées (réglage `modelReleases`, coupé)
- **Finalité** : prouver la majorité et le consentement des personnes représentées ; traiter les signalements ; répondre aux
  autorités.
- **Base légale** : obligation légale et intérêt légitime (constatation, exercice et défense de droits). Données de l'art. 9
  (vie sexuelle des personnes représentées) : [AVOCAT] art. 9-2-a (consentement explicite recueilli par le créateur dans
  l'autorisation) et 9-2-f (droits en justice).
- **Personnes** : personnes représentées, souvent non membres ; créateurs.
- **Données** : `DepictedPerson`, `DepictedAttestation` (historique en ajout seul), `ReleaseAttestationText`, `ModelRelease`
  (fichier chiffré, clé enveloppée), `ReleaseAccessLog`.
- **Destinataires** : modérateurs, avec motif journalisé ; autorités sur réquisition.
- **Durée** : tant que les photos de la collection restent accessibles sur OnlyCase, puis 6 ans (art. 8 CPP).
- **Information des personnes** : faite par le créateur (conditions créateurs) ; art. 14 RGPD [AVOCAT] suffisant ?

### T6. Publication et diffusion des contenus (collections, photos, vidéos)
- **Finalité** : héberger, relire, mettre en vente et servir les photos aux membres qui les ont obtenues.
- **Base légale** : contrat avec le créateur (conditions créateurs, contrat de cession) ; pour l'image des personnes
  représentées : leur consentement écrit recueilli par le créateur. Données de l'art. 9 (vie sexuelle) : [AVOCAT] art. 9-2-a
  ou 9-2-e (données manifestement rendues publiques par la personne concernée ? douteux pour des contenus vendus à l'unité).
- **Données** : `Series`, `Photo` (fichier sous clé aléatoire de 128 bits, titre, rareté), `Case`, couverture ; images
  réencodées en WebP sans EXIF ; métadonnées des vidéos retirées à l'envoi (`src/server/video-metadata.ts`).
- **Destinataires** : modérateurs (relecture avant publication) ; membres qui possèdent la photo ; membres connectés pour
  la couverture et les aperçus floutés.
- **Durée** : aucune suppression d'une photo publiée n'existe : durée du service (voir le contrat de cession § 8).

### T7. Achats, paiement, facturation
- **Finalité** : vendre des ouvertures et des abonnements, émettre les factures, gérer remboursements et litiges, plafonds.
- **Base légale** : contrat ; obligation légale (comptabilité, C. com. L.123-22 ; preuve de la renonciation au droit de
  rétractation, C. conso. L.221-28 13°).
- **Données** : `Purchase` (montant, statut, fournisseur, référence chez lui, clé d'idempotence), `Invoice` (sans donnée
  personnelle : référence client), `InvoiceCounter`, `Subscription`, `SubscriptionPlan`, `User.withdrawalWaivedAt`,
  `BudgetRequest` et `User.testBudgetCents` (argent fictif de la bêta).
- **Destinataires** : PSP [À DÉCIDER] ; expert-comptable [À COMPLÉTER] ; administration fiscale.
- **Durée** : 10 ans (factures, achats) ; demandes de budget de test : 1 an après la décision.
- **Remarque** : l'historique d'achats d'un membre révèle sa consommation de contenus adultes (voir AIPD, risque R1).

### T8. Tirages vérifiables, collection, éclats
- **Finalité** : exécuter les tirages, constituer la collection, prouver l'équité (graines publiées puis révélées).
- **Base légale** : contrat ; intérêt légitime (preuve de l'équité).
- **Données** : `Opening` (journal en ajout seul, trigger), `ServerSeed`, `PityState`, `InventoryItem`, `ShardBalance`,
  `ShardTransaction`, `SeriesCompletion`.
- **Durée** : durée du service ; rattachées à un compte pseudonymisé après suppression ; graine révélée sans ouverture :
  30 jours. [AVOCAT] Conservation illimitée d'un journal pseudonymisé : proportionnée ?

### T9. Jeu responsable
- **Finalité** : plafond de dépenses hebdomadaire (hausse différée de 48 h), auto-exclusion (7 à 180 jours), alertes de
  dépense.
- **Base légale** : intérêt légitime (protection des membres) [AVOCAT : obligation légale si qualification de jeu].
- **Données** : `User.weeklySpendLimitCents`, `pendingWeeklySpendLimitCents`, `selfExcludedUntil`, `spendAlertEmails` ;
  `SpendAlert`.
- **Durée** : durée du compte ; alertes : 1 an. Donnée révélant une vulnérabilité possible (AIPD, R6).

### T10. Abonnements, séries, parrainage, favoris, recommandations, classements
- **Finalité** : fonctions d'engagement : abonnements payants ou gratuits, cases offertes pour des visites consécutives,
  parrainage, favoris, recommandations, « Top créateurs ».
- **Base légale** : contrat.
- **Données** : `Subscription*`, `StreakGoal`, `CreatorStreak`, `StreakReward`, `Referral`, `User.referralCode`,
  `User.referredById`, `User.referralCredits`, cookie `oc_ref` (30 jours), `Favourite`. Les recommandations
  (`src/server/recommendations.ts`) sont calculées à la volée à partir des ouvertures du membre par créateur et de sa
  progression, sans profil stocké ; le Top créateurs compte des personnes, jamais des montants, et n'est gardé qu'en mémoire.
- **Durée** : durée du compte.

### T11. Messagerie privée et blocages
- **Finalité** : échanges entre membres et créateurs ; blocage.
- **Base légale** : contrat.
- **Données** : `Conversation`, `Message` (2 000 caractères), `UserBlock`.
- **Destinataires** : modérateurs, seulement la conversation visée par un signalement, accès journalisé
  (`VIEW_CONVERSATION`) ; autorités sur réquisition (conversations nommées seulement, sauf demande expresse).
- **Durée** : 3 ans sans message dans la conversation ; supprimés avec le compte, sauf preuve d'un signalement ou gel.

### T12. Échanges entre membres (réglage `trading`, actif)
- **Finalité** : échanger des doubles, photo contre photo.
- **Base légale** : contrat (participation volontaire, `User.tradingOptInAt`).
- **Données** : `TradeOffer`, `TradeItem`. Les autres échangeurs voient le pseudo, la liste des doubles (titre, numéro,
  rareté, collection), jamais l'image d'une photo qu'ils ne possèdent pas (`photoView` dans `src/server/trades.ts`).
- **Durée** : [À DÉCIDER] aucune purge de l'historique des échanges aujourd'hui (brouillon PR #39, point 8).

### T13. Combat de cartes (réglage `combat`, coupé)
- **Finalité** : jeu solo sans mise contre des entraîneurs ; preuve du consentement des créateurs.
- **Base légale** : contrat ; consentement du créateur par collection (intérêt légitime pour la preuve).
- **Données** : `CombatGame`, `CombatProgress`, `CombatConsent` ; stockage local `oc-combat-deck`.
- **Durée** : parties terminées 1 an, abandonnées 30 jours ; progression : durée du compte ; consentements : jamais purgés.

### T14. Signalements et modération
- **Finalité** : relecture avant publication, traitement des signalements, sanctions, preuve des décisions.
- **Base légale** : obligation légale (LCEN, DSA) ; intérêt légitime (sécurité de la plateforme, défense en justice).
- **Données** : `Report`, `SeriesReport`, `MessageReport` (copie du message), `ModerationLog`, `User.bannedAt`/`banReason`,
  `Series.reviewNote`.
- **Durée** : signalements traités 1 an ; 5 ans pour un message signalé pour mineur ou menace ; journal 5 ans (sauf entrées
  des réquisitions, retraits et gels : jamais purgées).

### T15. DSA : notifications, exposés des motifs, réclamations (réglage `dsa`, coupé ; files visibles des modérateurs)
- **Finalité** : art. 16, 17 et 20 du règlement (UE) 2022/2065.
- **Base légale** : obligation légale.
- **Personnes** : auteurs de notifications (avec ou sans compte), personnes visées.
- **Données** : `Notice` (nom, e-mail facultatifs pour la seule pédopornographie, explication, copie d'un message),
  `Statement`, `Complaint`.
- **Durée** : 1 an après la décision ; nom et e-mail retirés si l'auteur supprime son compte.

### T16. Autorités : réquisitions, gels judiciaires, retraits d'urgence
- **Finalité** : répondre aux réquisitions, conserver les preuves, retirer en urgence.
- **Base légale** : obligation légale (CPP, LCEN) ; art. 10 RGPD (données relatives aux infractions) : [AVOCAT] le
  registre des réquisitions entre-t-il dans l'art. 10 ?
- **Données** : `Requisition`, `RequisitionAttachment` (fichiers avec SHA-256, `STORAGE_DIR/legal/`), `RequisitionExport`,
  `LegalHold`, `Takedown`.
- **Destinataires** : super admin seul (`SUPER_ADMIN_EMAIL`) ; autorité requérante.
- **Durée** : [AVOCAT] sans purge pour l'instant (RETENTION.md « À décider »).

### T17. Bêta privée
- **Finalité** : sélectionner les testeurs, recueillir les retours, tableau des demandes de fonctionnalités, concours bêta.
- **Base légale** : intérêt légitime ; contrat pour les membres.
- **Données** : `AccessRequest` (prénom, nom, e-mail, pseudo souhaité, message, souhait d'être créateur), `Feedback`
  (message, page, navigateur), `FeatureRequest`, `FeatureVote`, `FeatureComment`, `FeatureFollow`,
  `FeatureRequestAttachment`, `BetaPoint`.
- **Destinataires** : modérateurs ; outil my_world de Hugo (§ 1) ; les autres membres voient le tableau des demandes.
- **Durée** : demande sans compte 1 an après la décision ; retour résolu 2 ans ; pièces jointes 1 an après clôture ; tout est
  supprimé avec le compte.

### T18. E-mails et annonces
- **Finalité** : e-mails transactionnels (vérification, mot de passe, reçus, factures, alertes, décisions de modération) et
  annonces du super admin.
- **Base légale** : contrat ; obligation légale (reçu sur support durable, L.221-13) ; annonces : [AVOCAT] intérêt légitime
  ou consentement selon leur contenu (prospection ?).
- **Données** : `EmailLog` (destinataire, type, objet, statut ; jamais le corps), `Broadcast`, `BroadcastRecipient`.
- **Destinataires** : fournisseur SMTP.
- **Durée** : journal 180 jours ; destinataires d'une annonce supprimés une fois l'envoi fini.

### T19. Exercice des droits
- **Finalité** : export (« Télécharger mes données »), suppression du compte, report de l'effacement pendant un gel
  (art. 17-3-b et e), réponses à dpo@.
- **Base légale** : obligation légale.
- **Données** : celles des autres traitements ; `User.deletedAt`, `User.erasureDeferredAt`, journal (`DEFER_ERASURE`,
  `COMPLETE_ERASURE`).
- **Durée** : [À DÉCIDER] trace des demandes reçues par e-mail (non outillée).

### T20. Sécurité technique et diagnostic
- **Finalité** : limiter les abus, quotas de stockage, erreurs du navigateur, rapports CSP, supervision.
- **Base légale** : intérêt légitime.
- **Données** : `RateLimitHit` (clés pouvant contenir une IP ou une adresse e-mail normalisée, 2 jours), `StorageUpload`
  (2 jours), `StorageQuotaAlert`, `ClientError` (sans donnée personnelle, 30 jours), rapports CSP (`src/server/csp-report.ts`),
  journaux nginx et journald (IP, URL). [À COMPLÉTER] Durée de conservation des journaux nginx et journald sur le serveur
  (non fixée dans ce dépôt). Supervision `deploy/monitor` : alertes par e-mail ou vers my_world.

### T21. Sauvegardes
- **Finalité** : continuité et restauration.
- **Base légale** : intérêt légitime (sécurité, art. 32).
- **Données** : toute la base (`pg_dump -Fc`) et `STORAGE_DIR` (médias, autorisations chiffrées, pièces des réquisitions),
  chaque nuit à 03:30 UTC vers le VPS my_world (`~/backups/onlycase`, clé SSH restreinte par rrsync, fichiers supprimés
  gardés 30 jours) ; `pg_dump` avant chaque migration sur le serveur (`/var/backups/onlycase`, 20 derniers). Les clés
  (`/srv/onlycase/.env` : `MODEL_RELEASE_KEY`, `TWO_FACTOR_KEY`, `SEED_MASTER_KEY`) ne sont dans aucune sauvegarde.
- **Durée** : [À DÉCIDER] rotation des sauvegardes nocturnes (combien de jours ?). Conséquence : une donnée effacée
  (suppression de compte, purge) survit dans les sauvegardes jusqu'à leur rotation, à indiquer dans la politique de
  confidentialité.
- **Sécurité** : [À DÉCIDER] les sauvegardes ne sont pas chiffrées côté source à notre connaissance ; AUTHORITIES.md demande
  qu'elles le soient. Voir AIPD, R4.

## 3. Mesures de sécurité communes (art. 32), telles que codées

| Mesure | Où | État |
|---|---|---|
| HTTPS, HSTS 2 ans, CSP `'self'`, `frame-ancestors 'none'`, nosniff, pas de `X-Powered-By` | `next.config.ts`, `src/proxy.ts`, PR #71 | En place |
| Mots de passe scrypt, comparaison en temps constant, jetons stockés en empreinte | `src/server/password.ts`, `session.ts` | En place |
| Limites de débit persistantes (connexion, inscription, signalements, messages 20/min, échanges, DSA par IP ou /64) ; anti-énumération des adresses | `src/server/ratelimit.ts`, PR #73 | En place |
| Audit d'autorisation des 150 routes (collection en revue invisible des autres) | PR #75 | En place |
| Audit des envois de fichiers (taille bornée avant lecture, bombes d'images) | PR #77 | En place |
| Mises à jour de sécurité des dépendances | PR #76 | En place |
| Médias sous clé aléatoire de 128 bits, fichiers 0600 hors `public/`, servis au seul détenteur | `src/server/storage.ts`, route `/api/photos/[id]/image` | En place |
| URL de médias signées (HMAC, 1 à 2 h, liées au membre) | `src/server/media-url.ts`, réglage `privateMedia` | Codé, **coupé** |
| Chiffrement des autorisations signées (AES-256-GCM, enveloppe, AAD) | `src/lib/release-crypto.ts` | Codé, réglage `modelReleases` coupé ; clé générée |
| Double authentification TOTP, obligatoire pour les outils de modération quand le réglage est actif | `src/server/two-factor.ts`, réglage `twoFactor` | Codé, **coupé** |
| Accès super admin seul au registre des réquisitions ; journal de chaque consultation | `src/server/super-admin.ts`, `legal.ts` | En place |
| Journal de modération en ajout seul ; journal des tirages en ajout seul (trigger) | `ModerationLog`, `Opening` | En place |
| Purge automatique des durées de conservation | `src/server/retention.ts`, réglage `retentionPurge` | Codé, **coupé** (passe à blanc) |
| Suppression des métadonnées (EXIF, GPS des vidéos) | `src/server/storage.ts`, `video-metadata.ts` | En place |
| Chiffrement au repos des médias et de la base | — | [À DÉCIDER] Non fait (LEGAL_TODO « Médias privés ») |
| Chiffrement des sauvegardes | — | [À DÉCIDER] |
| Détection de contenus pédocriminels (hash matching) | — | [À DÉCIDER] Non fait |
| Audit de sécurité externe | — | [À DÉCIDER] LEGAL_TODO phase 5 |

Références d'audits citées par Hugo : my_world #237, #240, #242 ([À COMPLÉTER] faire correspondre aux PR #71 à #77 ci-dessus).

## 4. Points ouverts du registre

- [À COMPLÉTER] Identité du responsable, DPO, hébergeur exact (centre de données), SMTP, hébergeur du VPS de sauvegarde.
- [À DÉCIDER] DPA à signer : OVH, SMTP, Didit, PSP, vérification d'âge (LEGAL_TODO, phase 3).
- [AVOCAT] Base légale de l'art. 9 pour chaque traitement qui révèle la vie sexuelle (T6, T7, T8, T10, T11, T12).
- [AVOCAT] Désignation d'un DPO (art. 37) et d'un représentant si besoin.
- Le registre doit être tenu à jour à chaque nouveau réglage activé ; proposition : une ligne « Registre » dans la check-list
  d'activation des réglages (comme la politique de confidentialité, affichée par `WithFlag`).
