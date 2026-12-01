# Todo légale – OnlyCase (France / UE)

> Analyse technique, **pas un avis d'avocat**. Basée sur une lecture du code au 12 octobre 2026.
> Effort global estimé : ~3 à 4 mois de dev solo + 10 à 20 k€ de budget juridique et conformité.
> Le goulot d'étranglement est la phase 0 (PSP adulte, prestataire d'âge, qualification éditeur/hébergeur).

## Phase 0 – Cadrage (avant de coder davantage)
- [ ] Consulter un avocat en droit du numérique et contenus adultes (3 à 10 k€). Questions à trancher :
  - [ ] Éditeur ou hébergeur ?
  - [ ] Contenu pornographique ou érotique ? (change le régime de vérification d'âge)
  - [ ] Risque de qualification en jeu de hasard (L.320-1 CSI)
  - [ ] Statut des créateurs (professionnels ou particuliers)
- [ ] Créer la structure juridique (SAS ou autre) : SIREN, RCS, TVA
- [ ] Rédiger la politique de contenu (autorisé / interdit)
- [ ] Trouver un PSP adulte et un prestataire de vérification d'âge qui acceptent le projet (ils conditionnent l'architecture)

## Phase 1 – Bloquants lancement

### Âge
- [ ] Intégrer un prestataire conforme au référentiel Arcom/CNIL (double anonymat) – loi SREN 2024
- [ ] Mur d'âge sur toutes les pages publiques (landing, inscription, covers)

### Contenus illicites et modération
- [x] Modèle `Report`, formulaire de signalement, file de modération, journal des décisions
- [x] Back-office admin (le rôle `ADMIN` existe mais n'est branché nulle part)
- [x] Validation humaine avant publication d'une série
- [ ] Détection de contenus pédocriminels (hash matching) + procédure de signalement PHAROS
- [ ] Retrait immédiat et gestion des réquisitions des autorités
- [x] Signalement et blocage dans la messagerie

### Créateurs
- [x] Vrai KYC (identité et majorité du créateur) : Didit branché (`KYC_VERIFICATION=didit`, 22 octobre 2026)
  - [ ] Créer le workflow et le webhook dans la console Didit, renseigner les clés en production
  - [ ] Confirmer par écrit que Didit accepte une plateforme de contenus adultes ; signer son DPA (sous-traitant, art. 28)
  - [ ] Politique de confidentialité : mentionner Didit (finalité, données traitées par lui, durée de conservation)
- [ ] Vérification de l'identité et de l'âge des personnes représentées + conservation chiffrée des consentements écrits
- [ ] Contrat de cession de droits et d'image (L.131-3 CPI) avec procédure de retrait
- [ ] Conditions de paiement des créateurs (aujourd'hui « to be defined »)

### Paiement
- [ ] PSP avec split payment (évite le statut d'établissement de paiement) + webhook signé
- [ ] Remboursements et chargebacks
- [ ] Versements aux créateurs
- [ ] DAC7 et information fiscale des créateurs

### Textes légaux
- [ ] Remplacer tous les placeholders (raison sociale, RCS, TVA, hébergeur, directeur de publication, DPO, email d'abus)
- [x] Traduire toutes les pages en français (loi Toubon)
- [ ] Nommer un médiateur de la consommation (L.612-1) et l'indiquer dans les CGV
- [ ] Relecture avocat : CGU, CGV, confidentialité, conditions créateurs

## Phase 2 – Obligations consommateur
- [x] Vraie case à cocher de renonciation à la rétractation avant la première ouverture (L.221-28 13°) – à vérifier dans `src/components/app.tsx` (~l.319)
- [x] Email de confirmation sur support durable (L.221-13) + reçu / facture
- [ ] TVA et guichet OSS pour les ventes UE
- [ ] Informations marketplace (L.111-7) : qui est le vendeur, rôle de la plateforme, classement des créateurs
- [ ] Décrire shards et crafts dans les CGV
- [ ] Politique de remboursement détaillée
- [x] Générer le tableau des taux de la page jeu-responsable depuis les données réelles (codé en dur pour une seule série)
- [x] Pouvoir relever la limite de dépense (avec délai de réflexion)  (relèvement différé de 48 h ; reste : auto-exclusion et alertes)

## Phase 3 – RGPD
- [x] Suppression de compte (shards, messages, données créateur inclus)
- [x] Résoudre le conflit avec le trigger append-only sur `Opening` (pseudonymiser l'utilisateur plutôt que supprimer)
- [x] Compléter l'export (messages, seeds, données créateur)
- [ ] AIPD (la vie sexuelle est une donnée sensible, art. 9) + registre des traitements
- [ ] Désigner un DPO ou un référent
- [x] Définir et implémenter les durées de rétention (messages, sessions, tokens, seeds révélées) avec job de purge (docs/RETENTION.md, flag `retentionPurge` coupé par défaut ; reste : faire valider les durées)
- [x] Conserver les logs de connexion 1 an (LCEN)  (table `ConnectionLog`, purgée à 1 an, décrite dans la politique de confidentialité ; reste à trancher : données d'identification après fermeture du compte, voir docs/RETENTION.md)
- [ ] Documenter l'hébergeur
- [ ] DPA avec les sous-traitants (hébergeur, SMTP, PSP, vérif. d'âge, KYC) ; encadrer les transferts hors UE
- [x] Enregistrer la version des CGU acceptées + re-consentement
- [x] Métadonnées des vidéos (27 novembre 2026). Elles sont retirées à l'envoi, sans réencodage (`src/server/video-metadata.ts`, miroir Rust `video_metadata.rs`) : GPS (©xyz, clés QuickTime de localisation, XMP), marque et modèle de l'appareil, dates de création (mvhd/tkhd/mdhd, DateUTC), encodeur et muxer, titres et commentaires, pistes autres que vidéo et audio (sous-titres, métadonnées temporisées, chapitres). Une vidéo illisible est refusée et jamais stockée telle quelle. Les images étaient déjà réencodées en WebP sans EXIF.
  - [ ] Lancer la reprise des vidéos déjà stockées en production. D'abord `--dry-run`, puis sans (commande dans le README, section « Technical guarantees »).
  - Ce qui reste, comme avec `ffmpeg -c copy` : les métadonnées écrites dans le flux vidéo lui-même, par exemple les SEI « user data » H.264/HEVC (réglages x264, GPS des drones DJI). Le contenu de l'image n'est pas analysé (visages, lieux reconnaissables). Les vidéos WebM avec couche alpha perdent leur transparence (les BlockAdditions sont retirées). Les étiquettes et pochettes FLAC sont retirées (seul STREAMINFO reste). Les vidéos chiffrées (DRM) sont refusées.
  - Revue de sécurité (27 novembre 2026) : une vidéo piégée ne peut ni bloquer ni faire tomber le serveur. Les compteurs sont bornés par les octets réels, le nombre de boîtes est plafonné, et l'analyse tourne dans un worker séparé (mémoire limitée, 10 s au plus).

## Phase 4 – DSA et sécurité
- [x] Point de contact DSA, notice-and-action, exposé des motifs des décisions de modération (1er décembre 2026, sans flag)
  - Point de contact unique (art. 11 et 12) : adresse `COMPANY.abuseEmail` (src/lib/legal/company.ts, **encore un gabarit à remplir**), affichée dans les mentions légales et sur la page publique `/dsa` (FR/EN), langues acceptées : français et anglais.
  - Notice-and-action (art. 16) : formulaire sans compte sur `/dsa`, prérempli par le lien « Signaler un contenu illicite (DSA) » de chaque photo (fenêtre de signalement), collection, page de créateur (publique) et message privé. Catégories de contenus illicites, emplacement exact, explication, nom et e-mail (facultatifs pour les seuls contenus pédopornographiques), déclaration de bonne foi. `POST /api/dsa/notices` : en-tête Origin obligatoire et égal à APP_URL, 5 signalements par heure et 20 par jour par adresse IPv4 ou par /64 IPv6. Seuls les contenus visibles du public peuvent être visés ; un message privé, seulement par un participant de la conversation. Accusé de réception par e-mail (FR/EN) : référence, catégorie et heure seulement, jamais le texte saisi (pas de relais d'hameçonnage), 3 par jour au plus par boîte destinataire (adresse normalisée : sans `+étiquette`, sans points pour Gmail) et 200 par heure au plus sur tout le site. Les modérateurs reçoivent au plus un e-mail par tranche de 10 minutes (urgent / autre). Table `Notice`.
  - File de modération « Signalements DSA » : délai depuis la réception (ou de traitement), décision : aucune mesure, contenu retiré, restreint (collection hors vente et hors catalogue), compte suspendu ; fondement (illicite / CGU), texte ou clause invoqué, faits destinés à la personne (champ distinct, obligatoire ; la note interne du journal n'est jamais envoyée). L'auteur du signalement reçoit la décision (art. 16(5)).
  - Exposé des motifs (art. 17) envoyé par e-mail à la personne visée : décision et contenu, faits, fondement et clause, absence de moyens automatisés, voies de recours (réclamation interne, règlement extrajudiciaire art. 21, tribunaux). Aussi après les décisions sur les signalements de membres (photo retirée, collection suspendue, créateur ou membre banni). Table `Statement`.
  - Réclamation interne (art. 20) : lien signé dans l'e-mail (pas besoin de compte : un membre suspendu ne peut plus se connecter), 6 mois, une par décision, ouverte aussi à l'auteur du signalement. File « Réclamations DSA » : décision maintenue ou annulée avec réponse motivée envoyée par e-mail. Une annulation ne défait que ce que la décision contestée a changé (enregistré sur l'exposé : photos masquées, collections suspendues avec leur état précédent, bannissement, profil créateur et caisses), et pas ce qu'une décision ultérieure a modifié ; sinon le modérateur et l'auteur de la réclamation sont prévenus que l'état actuel résulte d'une autre décision. Une réclamation par décision (index unique). Table `Complaint`.
  - Tout est au journal de modération (RECEIVE_NOTICE, DECIDE_NOTICE, SEND_STATEMENT, RECEIVE_COMPLAINT, DECIDE_COMPLAINT). Conservation : 1 an après la décision, comme les signalements (docs/RETENTION.md).
  - [ ] Remplir l'adresse du point de contact (`abuseEmail`) et vérifier qu'elle est relevée par une personne.
  - [ ] Rapports de transparence (art. 15 et 24) : nombre de signalements, délais médians, décisions par catégorie, réclamations et leur issue.
    - [x] Génération (1er décembre 2026) : `GET /api/admin/transparency?from=&to=` (modérateurs, miroir Rust) et l'onglet « Transparence DSA » du panneau de modération, avec « Télécharger (JSON) ». Période au choix (jours UTC, bornes incluses) ; par défaut l'année civile précédente, et l'année en cours à ce jour. Contenu : signalements par catégorie et par origine (signaleurs de confiance et autorités : 0, aucun canal), décisions sur signalement par type et par motif (illicite / conditions), délais médian et P90, actions de notre propre initiative tirées du journal (photos masquées, collections suspendues, comptes suspendus, refus à l'examen, signalements de messages), exposés des motifs, réclamations et leur issue (maintenue / annulée / annulée en partie) avec le délai médian, suspensions de compte, moyens automatisés (`src/server/dsa-transparency.ts`).
    - Aucune donnée personnelle : des nombres et des durées seulement. Plancher choisi : de 1 à 4, la case affiche « <5 » ; dans une ventilation où une seule case serait masquée, la plus petite autre case non nulle l'est aussi (sinon on la retrouverait par soustraction du total) ; médianes et P90 seulement à partir de 5 valeurs.
    - Moyens automatisés : aucune détection ni décision automatisée. Seule exception, déclarée dans le rapport : une photo est masquée automatiquement, en attente d'examen, quand un signalement de membre est grave ou que 3 membres la signalent (`AUTOMATIC_HIDE_PHOTO`). À valider avec l'avocat : la formulation « aucun moyen automatisé » des exposés des motifs.
    - Limite : la purge de rétention efface les signalements, exposés et réclamations traités après leur durée de conservation ; générer et archiver le rapport annuel avant.
    - [ ] Publier le rapport (au moins une fois par an, art. 15 et 24(2) : nombre moyen mensuel de destinataires actifs, tous les six mois).
    - [ ] Transmettre les exposés des motifs à la base de données de la Commission (art. 24(5)).
  - [ ] Signaleurs de confiance (art. 22) : traitement prioritaire des signalements d'entités désignées par l'Arcom (aujourd'hui seuls les motifs graves passent en tête de file).
  - [ ] Mesures contre les abus (art. 23) : suspendre le traitement des signalements manifestement infondés d'un même auteur après avertissement (aujourd'hui : limite par adresse IP seulement) et suspendre les comptes qui publient fréquemment des contenus manifestement illicites.
  - [ ] Exposé des motifs pour les actions directes des modérateurs hors file (bannissement depuis la liste des comptes, suspension ou masquage depuis « Retirés ») et pour le masquage automatique provisoire déclenché par un signalement grave (aujourd'hui seules les décisions sur un signalement envoient l'exposé).
  - [ ] Signalement aux autorités des infractions menaçant la vie ou la sécurité des personnes (art. 18) : procédure écrite (PHAROS) à rattacher à la décision.
  - [x] RGPD : signalements faits, exposés des motifs reçus et réclamations dans l'export ; la suppression du compte efface nom et e-mail de l'auteur sur ses signalements ; section dédiée dans la politique de confidentialité (FR/EN).
  - [ ] Mentionner la page `/dsa` dans les CGU (section « Signaler un contenu ») et compléter le tableau des durées de la politique de confidentialité.
  - [ ] Faire relire par l'avocat les textes de `/dsa`, les e-mails et les clauses proposées par défaut (Code pénal, CPI, etc.).
- [ ] Vérifier avec l'avocat si la taille de l'entreprise exempte de certaines obligations (art. 29)
- [x] CSP et headers de sécurité (`next.config.ts`)
- [ ] Stockage objet privé avec URLs signées (URLs signées faites le 27 novembre 2026, derrière le flag `privateMedia` ; reste le stockage, voir « Médias privés » plus bas)
- [x] Rate limiting persistant (aujourd'hui en mémoire)
- [ ] Réévaluer la page cookies si Google OAuth, PSP ou vérif. d'âge ajoutent des traceurs

## Échanges entre membres (flag `trading`, activé ; coupable depuis Modération → Vue d'ensemble)
Rendre les photos tirées transférables entre joueurs les rapproche d'objets ayant une valeur : c'est le critère qui fait basculer une loot box vers le jeu d'argent (L.320-1 CSI) ou le régime JONUM (loi SREN 2024, jeux à objets numériques monétisables). Garde-fous déjà codés : doubles uniquement, photos contre photos (ni argent ni éclats, pas de don), opt-in, majeurs vérifiés, 5 photos max par côté, offres limitées et journalisées.
- [ ] Faire valider par l'avocat **avant l'ouverture au public** (sinon couper le flag) : les échanges sans argent suffisent-ils à écarter la qualification, sachant qu'une revente hors plateforme reste possible ?
- [ ] Ajouter une clause CGU : échanges sans contrepartie financière, interdiction de vendre ou d'acheter des photos hors plateforme, sanction (bannissement)
- [ ] Accord des créateurs : la photo change de détenteur sans nouvelle vente (droits d'image, rémunération)
- [ ] Mentionner les échanges (pseudo et doubles visibles des autres échangeurs) dans la politique de confidentialité

## Bêta privée (flags `beta` et `feedback`, activés)
Inscription sur demande (prénom, nom, e-mail) validée à la main, et retours des testeurs (message, onglet de l'app, navigateur). Déjà codé : demande et retours supprimés avec le compte, inclus dans l'export RGPD, mêmes réponses que la personne soit membre ou non.
- [ ] Politique de confidentialité : mentionner les demandes d'accès et les retours bêta (finalité, durée de conservation)
- [ ] Purger les demandes refusées ou jamais utilisées après une durée à fixer (aucune purge automatique aujourd'hui)
- [ ] CGU : préciser que le service est en bêta (fonctionnalités susceptibles de changer, disponibilité non garantie)

## Phase 5 – Avant ouverture
- [ ] Test de bout en bout avec les vrais prestataires
- [ ] Bêta fermée
- [ ] Audit de sécurité
- [ ] Assurances (cyber, RC) et comptes bancaires adaptés

## Médias privés et URLs signées (27 novembre 2026, flag `privateMedia`, coupé par défaut)
Les médias restent sur le disque du serveur (STORAGE_DIR, hors `public/`), sous des clés aléatoires de 128 bits, en fichiers 0600 ; les images sont réencodées en WebP (métadonnées EXIF supprimées), les miniatures faites à l'envoi et les aperçus floutés calculés une fois puis gardés sur disque. Aucun changement d'hébergement.
Déjà en place :
- Toutes les routes de médias exigent une session (401 sinon). `/api/photos/:id/image` n'est servie qu'au détenteur de la photo ou au créateur de la collection, jamais une photo retirée par la modération ; un refus répond 404, comme une photo qui n'existe pas.
- Les modérateurs voient les photos retirées selon `mayModerate` (et non plus le seul rôle ADMIN) : quand SUPER_ADMIN_EMAIL est défini, un autre ADMIN n'y a plus accès. Même règle pour l'aperçu et la couverture d'une collection suspendue. Correction appliquée que le flag soit activé ou non.
- Flag `privateMedia` activé : chaque URL de photo ou de vidéo (taille réelle et miniature) est signée pour le membre à qui elle est donnée : `?exp=<unix>&sig=<base64url HMAC-SHA256(photo|id|taille|userId|exp)>`. La clé est dérivée de SEED_MASTER_KEY par un HMAC étiqueté (`onlycase-media-url-v1`), jamais la clé maîtresse elle-même. Les signatures sont comparées en temps constant. `exp` est arrondi à l'heure supérieure (une URL vaut de 1 à 2 h et reste identique pendant toute l'heure, donc le cache du navigateur sert encore).
- La route vérifie la signature en plus de la session et des droits, jamais à leur place, dans cet ordre : session (401), signature (403 si expirée, modifiée, faite pour un autre compte ou pour une autre taille, ou absente après la période de grâce), droits (404). Choix retenu : un non-détenteur reçoit toujours 404 ; il ne reçoit 403 que s'il présente une URL signée pour quelqu'un d'autre (ou invalide). La signature est vérifiée avant toute lecture en base : un 403 ne révèle rien sur la photo.
- Cache avec le flag : `Cache-Control: private, max-age=<reste de validité, 1 h au plus>`, sans `immutable`, `Vary: Cookie`. Après une déconnexion ou un retrait par la modération, une photo ne reste donc qu'une heure au plus dans le cache du navigateur (contre 24 h et `immutable` avant). Les aperçus floutés et les couvertures restent non signés (publics par nature, derrière la connexion).
- Période de grâce : jusqu'à la date PRIVATE_MEDIA_GRACE_UNTIL (variable d'environnement, RFC 3339 strict avec fuseau, ex. `2026-12-01T12:00:00Z`, lu de la même façon par Node et Rust), une URL sans signature est encore servie (sans cache), pour les pages ouvertes avant l'activation ; une signature fausse est refusée même pendant la grâce. Sans la variable, ou avec une valeur invalide, pas de grâce ; une valeur invalide ou à plus de 7 jours est signalée dans le journal au démarrage (une grâce trop longue garderait les URLs non signées valables). Mise en route : définir PRIVATE_MEDIA_GRACE_UNTIL à environ 2 h après l'heure prévue, redémarrer, activer le flag. Retour arrière : couper le flag (les URLs redeviennent simples, les signatures déjà dans les pages sont ignorées).
- Pages restées ouvertes : la page Collection recharge ses données toutes les 30 minutes et au retour sur l'onglet après 30 minutes. Partout ailleurs (studio, échanges, modération, résultat d'ouverture, pages de démo), une image ou vidéo dont l'URL signée a expiré demande une URL neuve (`GET /api/photos/:id/url`, qui ne donne aucun accès par elle-même) et la remplace, en gardant la position d'une vidéo ; une seule tentative par URL, sans boucle.
- Le serveur MCP ne transmet aucune URL de média : `redact()` retire toute clé finissant par `Url`/`Urls` (testé avec le flag activé).
- Même comportement dans les services Rust (`platform::media_url`), signature identique à l'octet près.

Reste à faire :
- [x] Emplacement des médias en production (vérifié le 27 novembre 2026) : `/srv/onlycase/.env`, chargé par le service (`EnvironmentFile`), définit `STORAGE_DIR="/srv/onlycase/storage"`, un dossier permanent hors de la release (environ 2 900 fichiers, 256 Mo) : un déploiement ne touche pas aux médias.
- [ ] Sauvegarde quotidienne de la base et des médias vers un hôte hors serveur : en cours de mise en place côté infrastructure, hors de ce dépôt (`onlycase-deploy.sh` ne fait qu'un dump de la base avant chaque déploiement).
- [ ] Chiffrement au repos des médias (aujourd'hui en clair sur le disque, protégés seulement par les droits 0600 et le compte `onlycase`)
- [ ] Supprimer les métadonnées des vidéos (MP4/WebM stockées telles qu'envoyées : date, appareil, parfois position GPS), comme c'est déjà fait pour les images
- [ ] Plus tard, en option : un adaptateur de stockage (disque local ou S3 compatible avec URLs présignées), sans changer les routes ni le format des URLs signées
- [ ] Activer le flag `privateMedia` en production après un essai (avec PRIVATE_MEDIA_GRACE_UNTIL)

## Fait le 13 octobre 2026
Voir les cases cochées. Auto-exclusion (7/30/90/180 jours), reçu par e-mail (avec facture numérotée et TVA, taux unique) et interface/pages légales en français (à relire par un avocat) ajoutés ensuite. Alertes de dépense (80 % / limite atteinte / dépense élevée sans limite) et facture TVA ajoutées ensuite. Reste : TVA OSS par pays de l'acheteur (taux unique 20 % configurable via VAT_RATE_BPS), avoirs en cas de remboursement, informations marketplace (qui vend ?), CSP sans nonce (`'unsafe-inline'` requis par Next + cacheComponents), purge automatique des suppressions de compte (aucune), auto-exclusion.

## Abonnements créateurs (14 octobre 2026)
Les créateurs peuvent proposer des abonnements (prix, fréquence de 1 à 90 jours, 1 à 30 cases par période) à reconduction tacite.
Déjà en place : récapitulatif explicite avant paiement, résiliation en un clic depuis le profil (effet en fin de période, cases déjà créditées conservées), facture par période, renouvellements comptés dans la limite hebdomadaire, arrêt automatique en cas d'auto-exclusion ou de dépassement de limite, conditions figées pour les abonnés en cours quand le créateur modifie son offre.
- [ ] CGV : clause abonnement (reconduction, prix, résiliation, sort des cases non ouvertes, retrait de l'offre par le créateur)
- [ ] Vérifier l'obligation de bouton de résiliation « en trois clics » (L.215-1-1 C. conso) et l'information avant reconduction
- [ ] Facturation récurrente chez le PSP (le renouvellement est aujourd'hui déclenché par le serveur avec le paiement simulé)
- [x] E-mail au membre quand un abonnement s'arrête (limite, auto-exclusion, offre retirée, tirage retiré de la vente, compte fermé, paiement refusé) : envoyé dans sa langue après la clôture, avec la raison et le rappel que les cases déjà créditées restent utilisables ; pas d'e-mail pour une résiliation demandée par le membre (il n'existe pas d'e-mail de confirmation de résiliation)
- [ ] Risque jeu de hasard : un abonnement à des tirages aléatoires renforce l'argument d'incitation — à faire valider

## Abonnements gratuits et séries (15 octobre 2026)
Un créateur peut proposer un abonnement à 0 € (cases offertes à intervalle régulier : ni paiement, ni facture, ni renonciation à la rétractation) et des objectifs de série : un membre qui pointe sur sa page N jours d'affilée (jours calendaires de Paris) reçoit des cases offertes, une fois par série ou à chaque multiple de N.
Déjà en place : la série compte des visites, jamais des dépenses ; vérification d'âge exigée ; pointage, abonnement gratuit et ouverture refusés pendant une auto-exclusion ; pas de série sur sa propre page ; interrupteur « Streaks » dans les fonctionnalités.
- [ ] Mécanique de rétention quotidienne sur des tirages aléatoires : à faire valider (incitation, public vulnérable), comme les abonnements
- [ ] CGU : clause sur les cases offertes (pas de valeur monétaire, retrait d'un objectif par le créateur, cases gagnées conservées)

## Parrainage (15 octobre 2026)
Chaque membre a un lien de parrainage (/?ref=CODE). Un compte créé avec ce lien (ou dont la demande d'accès bêta est passée par lui) rapporte au parrain 1 crédit dès que son email est vérifié, dans la limite de 50 filleuls récompensés. Un crédit ouvre n'importe quelle case gratuitement (achat à 0 €, fournisseur « referral »), offert par la plateforme.
Déjà en place : vérification d'âge exigée et ouverture refusée pendant une auto-exclusion ; pas de crédit sur ses propres drops ; parrain banni ou supprimé non récompensé ; un seul parrainage par filleul ; interrupteur « Referrals » dans les fonctionnalités.
- [ ] Rémunération du créateur sur les ouvertures payées en crédits : aujourd'hui 0 € (bêta fermée en argent fictif), à décider avant les vrais paiements
- [ ] CGU : clause parrainage (crédits sans valeur monétaire, non cessibles, plafond, retrait en cas d'abus ou de faux comptes)
- [ ] Incitation à recruter sur une plateforme de tirages aléatoires pour adultes : à faire valider (public vulnérable, publicité)

## Achat de cases depuis la collection (13 novembre 2026)
L'onglet Collection propose d'acheter les cases d'une série directement, dans un bloc « Compléter la collection » qui affiche le nombre de photos manquantes (« N photos manquantes »), avec des boutons ×1 et ×10. Ce sont des tirages au hasard, jamais l'achat d'une photo précise.
Déjà en place : même parcours d'achat que la page case (même route serveur, prix relu en base, vérification d'âge, renonciation à la rétractation avant le premier achat, confirmation explicite du ×10, limite hebdomadaire et auto-exclusion vérifiées par le serveur et boutons désactivés à l'avance avec la raison affichée) ; même mention de consentement (CGV, probabilités) sous les boutons ; lien vers les probabilités de la case ; mention « impossible de choisir une photo » ; achat interrompu si le prix a changé depuis l'affichage ; bloc masqué si l'interrupteur « Purchases » est coupé, sur ses propres séries, pour une série qui n'est plus en ligne et quand il ne manque plus rien.
- [ ] Incitation à la complétion (« N photos manquantes » à côté d'un bouton d'achat de tirages aléatoires) : à faire valider (incitation, public vulnérable), comme les abonnements et les séries
- [x] Probabilités sur la même page que le bouton d'achat (18 novembre 2026) : une ligne compacte sous les boutons ×1 et ×10 donne, pour la case choisie, le taux réel de chaque rareté garantie comprise, calculé par la même fonction que la page case (rarityRates, simulation consolidée) ; elle figure dans le panneau de l'ordinateur, dans le panneau complet du téléphone et dans l'étape « Confirmer l'achat » qui précède tout paiement sur téléphone. Le lien « Voir les probabilités » vers le tableau complet reste à côté. La barre collante du téléphone, trop étroite, n'affiche que les deux boutons : toucher l'un d'eux ouvre d'abord l'étape de confirmation avec les probabilités.

### Collection en album (proposition B)
Le bloc « Compléter la collection » devient une carte à deux onglets (Acheter / Fabriquer) en haut de l'album d'une série ; boutons ×1 et ×10, mention de consentement, lien vers les probabilités, phrase « impossible de choisir une photo », limite hebdomadaire et auto-exclusion inchangés. Le compteur « N photos manquantes » disparaît du bloc d'achat ; la progression s'affiche dans l'en-tête de l'album (anneau x/total). La carte se replie quand la série est complète (rien n'y est plus à vendre).
- [ ] Incitation à la complétion : compteurs par rareté (« Légendaire 0/1 »), mini-barre par rareté sur les couvertures et anneau x/total, à faire valider comme le point ci-dessus

### Collection, version finale (14 novembre 2026)
L'album « proposition B » est remplacé. Ordinateur : la liste des collections est dans le menu de gauche, sous « Collection » ; à droite des photos, un panneau fixe « Compléter la collection » dans cet ordre : Acheter (boutons ×1 et ×10, lien « Voir les probabilités », mention de consentement), Fabriquer, Doublons, puis la phrase « Chaque ouverture est un tirage au hasard : impossible de choisir une photo, mais dans la rareté tirée, les photos manquantes passent en premier. » Le panneau se replie quand la série est complète. L'achat reste celui de la page case (renonciation avant le premier achat, confirmation du ×10, limite hebdomadaire, auto-exclusion, boutons désactivés avec la raison).
Téléphone : une barre collante au-dessus des onglets garde ×1 et ×10 ; toucher l'un d'eux n'achète jamais directement. Une étape « Confirmer l'achat » s'ouvre d'abord : case et quantité, prix, la phrase « impossible de choisir une photo », « Voir les probabilités », la mention de consentement, puis « Payer » et « Annuler ». Pour un ×10, elle reprend la phrase de la fenêtre ×10 de la page case (« Vous êtes sur le point de dépenser X € pour une ouverture ×10 de … Cet achat est irréversible. »). Avant le premier achat, cette étape contient aussi l'explication de la fenêtre de renonciation (« Le contenu est livré numériquement dès que vous ouvrez une case… droit de rétractation de 14 jours. ») et sa case à cocher (même texte que la fenêtre de la page case, « Payer » reste grisé tant qu'elle n'est pas cochée ; la renonciation est enregistrée par le serveur avant l'achat). Cette étape remplace, sur téléphone, la fenêtre de confirmation du ×10 : il n'y a pas deux confirmations à la suite. Une fois « Payer » touché, l'étape ne peut plus être fermée ni annulée tant que l'achat démarre (pas d'achat qui continue derrière une fenêtre fermée). Le panneau complet (« Fabriquer · Doublons ▴ ») montre aussi la phrase et la mention.
Aucun compteur « Plus que N » ou « N manquantes » à côté des boutons d'achat. Compteurs qui restent ailleurs sur la page : progression x/total avec une barre dans l'en-tête et dans chaque ligne de la liste des collections, filtre « Manquantes N », compteurs par rareté (« Légendaire 1/2 ») sur les filtres, séparateur « Manquantes · N » dans la grille, cartes manquantes hachurées avec leur numéro, photo bonus « Verrouillée · à x/x ».
- [ ] Incitation à la complétion : ces compteurs (en-tête, liste, filtres par rareté, séparateur « Manquantes · N », cartes à trouver) restent sur la même page que les boutons d'achat, à faire valider comme les points ci-dessus
- [x] Badge de remise sur le ×10 (« −16 % », calculé contre dix ×1) : retiré à la demande de Hugo le 14 novembre 2026, avant la mise en production ; les boutons affichent seulement les deux prix (la page case garde son badge d'origine, antérieur à cette refonte)

## Astuces d'accueil (flag `onboardingTips`, 24 novembre 2026)
Pas de tutoriel bloquant : une carte « Bienvenue {pseudo} ! » à la première visite d'Explorer (« OK », « Ne pas afficher d'astuces »), puis une courte astuce à la première visite de chaque écran clé : Explorer (créateur → série → case, « tirée au hasard »), page d'une case, Collection, premier doublon (après la fermeture de l'écran d'ouverture, jamais pendant la révélation) et Profil. Chaque astuce a « Compris », « En savoir plus → » (la rubrique du guide d'aide) et « Passer les astuces » (les coupe toutes). Profil → « Aide et astuces » : interrupteur, liste des astuces vues, « Revoir toutes les astuces », lien vers le guide. L'état est enregistré sur le compte (`User.tipsSeen`, `User.tipsOff`) ; la migration marque tous les comptes existants comme ayant tout vu. Désactivé par défaut.
Déjà en place :
- Rien ne pousse à l'achat : aucun bouton « Ouvre ta première case », aucune urgence, aucun compteur, aucun bonus ; aucune astuce ne pointe ni n'encadre un bouton ou un panneau d'achat, ni ne se place dessus (les positions qui couvriraient un bouton d'achat, la barre d'achat, le paquet cliquable ou les probabilités sont écartées ; l'astuce de la Collection est ancrée sur les filtres des photos, pas sur « Compléter la collection » ; l'astuce de la case est dans la page : sur téléphone sous le titre, avant le paquet, sur ordinateur en tête de la colonne des probabilités).
- Probabilités tôt : l'astuce de la case dit « Chaque ouverture est un tirage au hasard » et affiche les taux réels de la case (taux avec pitié, par rareté) et ses garanties réelles (pitié), lus dans les données de la page, avant tout achat.
- Garder le contrôle tôt : l'astuce du Profil présente la limite de dépense sur 7 jours (avec la limite actuelle du membre) et l'auto-exclusion de 7 à 180 jours, et met en évidence ces deux sections.
- Le premier doublon explique les éclats ✦ et, seulement si le craft est activé, la case fabriquée « sans payer », sans renvoyer vers l'achat.
- Facultatif : « Passer les astuces » sur chaque astuce, « Ne pas afficher d'astuces » sur l'accueil, interrupteur dans le Profil ; aucune astuce ne prend le focus ni ne bloque l'écran ; Échap la ferme.
- [ ] Faire relire les textes des astuces (tutoiement) avec les autres textes destinés aux membres

## Points non vérifiés
- Nature réelle des photos (explicites ou non) : aucune image examinée
- La renonciation à la rétractation est-elle une vraie case à cocher ?
- Comportement des clés étrangères à la suppression d'une photo (Photo → InventoryItem / Opening)
- Contenu du dossier `prototype/`

## Favoris et filtres de l'Explorer (24 novembre 2026)
Une étoile ☆/★ sur chaque case (cartes, lignes, en-tête de la page case « Dans tes favoris »), un onglet « Tout | ★ Favoris » dans l'Explorer et « Favoris (N) » dans le menu de gauche. Recherche sur les créateurs, les séries et les cases ; filtres type, prix d'une case, nouveautés (30 jours), ma collection, mes abonnements, fabricable avec tes éclats ; tris pertinence, plus récentes, prix, nom (et « ajoutées récemment » dans les favoris). Données existantes seulement, sauf la table `Favourite` (membre, case, date), comprise dans l'export RGPD et effacée avec le compte. Pas de flag.
Déjà en place :
- Rien ne pousse à l'achat : ni badge d'urgence, ni stock, ni « Tendance » (le badge « Tendance ce mois-ci » des recommandations est retiré de l'Explorer) ; seuls badges : progression de la collection du membre (« À continuer · 17/30 », « Complète ») et « Nouveauté ».
- Prix écrits en clair sur chaque carte : « X € la case · Y € les 10 », même taille, même graisse, même couleur ; plus de prix en pastille sur la couverture ni de bouton « Voir · ×10 Y € ».
- Pas de bouton d'achat sur les cartes : seulement « Voir la case » ; l'étoile n'achète rien et ne déclenche aucune relance ni notification.
- Une case favorite qui n'est plus en vente reste dans les favoris avec « Plus en vente » (image grisée), sans aucun appel à l'achat.
- [ ] Faire relire les textes (tutoiement) avec les autres textes destinés aux membres

## Top créateurs (27 novembre 2026)
« Top créateurs » dans le menu de gauche (sous Explorer) et 3e segment « Top » d'Explorer sur téléphone. Trois classements, chacun sur 7 jours, 30 jours ou Tout : « Les plus collectionnés » (collections complétées), « Coups de cœur » (membres distincts ayant mis une case du créateur en favori), « Nouveaux talents » (collectionneurs distincts, créateurs inscrits depuis moins de 90 jours). Calculé chaque jour vers 6 h (Paris) et gardé en mémoire : aucune table, aucun historique du rang. Pas de flag.
Déjà en place :
- Aucun critère d'argent : ni achats, ni ouvertures, ni abonnements, ni factures, ni montants, ni éclats ne sont lus ; un test échoue si le module les importe ou les interroge, et d'autres montrent qu'un achat ou un abonnement ne change pas le classement.
- Aucun créateur ne paie pour être classé ou mis en avant ; pas de flèche de progression, pas d'urgence, pas de bouton d'achat (seulement « Voir le créateur »).
- « Comment c'est calculé ? » sur chaque onglet (feuille sur téléphone, panneau sur ordinateur) : critère de chaque onglet, « Ce qui ne compte jamais » (« On compte des personnes, jamais de l'argent » : ni montant dépensé, ni nombre de cases achetées, ni éclats, ni abonnements payants, ni paiement pour être classé), seuil de 3 fans distincts, égalité par ordre alphabétique, mise à jour à 6 h (transparence du classement, art. L.111-7 C. conso et art. 27 DSA).
- Ne comptent jamais : le compte du créateur lui-même, l'équipe (comptes ADMIN), les comptes bannis ou supprimés.
- Peu de données : pas de podium, « Pas encore assez d'activité » et une liste « À découvrir » par ordre alphabétique, sans rang.
- [ ] Faire relire les textes (tutoiement) avec les autres textes destinés aux membres
- À savoir : les critères reflètent indirectement l'activité d'ouverture. Une collection complétée et un collectionneur (« Nouveaux talents » compte les lignes d'inventaire) supposent des photos obtenues, surtout par des ouvertures (aussi échanges, fabrication avec des éclats, récompenses). Le texte ne dit donc pas que les ouvertures ne comptent « jamais », seulement qu'on compte des personnes, pas des montants ni des nombres de cases. À faire valider.
- [ ] Les créateurs de démo « [Bot] » sont classés comme les autres pendant la bêta fermée : à retirer du Top (ou de la base) avant l'ouverture
