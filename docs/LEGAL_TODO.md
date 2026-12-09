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
- [ ] Rédiger la politique de contenu (autorisé / interdit) — brouillon PR #97, fusionné le 09/12, non validé par l’avocat : `docs/legal/drafts/politique-de-contenu.md`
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
- [x] Retrait immédiat et gestion des réquisitions des autorités : retrait d'urgence (photo, collection, compte), gels
  judiciaires (purge, suppression de compte, réclamations), registre des réquisitions (super admin), export horodaté avec
  SHA-256, procédure PHAROS sans signalement automatique (décembre 2026, [`AUTHORITIES.md`](AUTHORITIES.md))
  - [ ] Faire valider par l'avocat : durée de conservation du registre, contenu de l'export, message au membre dont
    l'effacement est reporté (risque d'alerter la personne visée par une enquête confidentielle)
- [x] Signalement et blocage dans la messagerie

### Créateurs
- [x] Vrai KYC (identité et majorité du créateur) : Didit branché (`KYC_VERIFICATION=didit`, 22 octobre 2026)
  - [ ] Créer le workflow et le webhook dans la console Didit, renseigner les clés en production
  - [ ] Confirmer par écrit que Didit accepte une plateforme de contenus adultes ; signer son DPA (sous-traitant, art. 28)
  - [ ] Politique de confidentialité : mentionner Didit (finalité, données traitées par lui, durée de conservation) — PR #98 fusionné le 09/12, non validé par l’avocat
    - [ ] [AVOCAT] Base légale du KYC (obligation légale ou intérêt légitime) ; la comparaison faciale traite une donnée biométrique (art. 9 RGPD) : quelle exception (consentement explicite ?) (retiré des pages publiques le 9 décembre 2026)
    - [ ] [À DÉCIDER] Raison sociale et siège de Didit, durée de conservation chez Didit, sous-traitants ultérieurs et transferts hors UE, d'après le DPA à signer. La page dit aujourd'hui « pour notre compte et selon nos instructions » et « garanties appropriées » : à confirmer par le DPA (retiré des pages publiques le 9 décembre 2026)
- [ ] Vérification de l'identité et de l'âge des personnes représentées + conservation chiffrée des consentements écrits
  - [x] Liste attestée des personnes représentées (pseudo/nom, majeur·e, accord écrit, texte versionné) à chaque nouvelle soumission et à chaque photo ajoutée à une collection en ligne ; dépôt facultatif de l'autorisation signée, chiffrée (AES-256-GCM, clé `MODEL_RELEASE_KEY`), ouverte seulement par un modérateur avec motif, journalisée (flag `modelReleases`, coupé ; miroir Rust ; docs/MODEL_RELEASES.md, 4 décembre 2026)
  - [x] `MODEL_RELEASE_KEY` générée en production (4 décembre 2026, keyId `5e511b71cbd01516`) ; copie hors ligne remise à Hugo (gestionnaire de mots de passe + papier à faire par lui)
  - [x] Durée de conservation : tant que les photos restent accessibles sur OnlyCase, puis 6 ans (prescription des délits, art. 8 CPP ; C. pén. 226-1, 226-2-1) ; les conservations légales priment (crochet `releasesDeletable`) ; docs/MODEL_RELEASES.md
  - [x] Politique de confidentialité et conditions créateurs (FR et EN) : passages affichés seulement quand le flag `modelReleases` est actif (4 décembre 2026)
  - [ ] Vérification Didit de chaque personne représentée (option c)
- [ ] Contrat de cession de droits et d'image (L.131-3 CPI) avec procédure de retrait — brouillon PR #97, fusionné le 09/12, non validé par l’avocat : `docs/legal/drafts/contrat-cession-droits.md`
- [ ] Conditions de paiement des créateurs (aujourd'hui « to be defined »)
  - [x] Assiette de la part créateur alignée sur les conditions créateurs : hors TVA et hors frais du prestataire de paiement, arrondie vers le bas achat par achat (`src/lib/revenue-share.ts`, miroir Rust `economy::revenue_share`, 1er décembre 2026). Rien n'est stocké : tableau de bord, studio et abonnements recalculent la part à l'affichage.
  - [ ] [À DÉCIDER] TVA OSS : la part prend la TVA de la facture (ou 20 % via `VAT_RATE_BPS` sans facture) ; à revoir avec le taux du pays de l'acheteur
  - [ ] [À DÉCIDER] Frais du vrai PSP : `PSP_FEE_FIXED_CENTS` + `PSP_FEE_BPS` (0 tant que le paiement est simulé) ; idéalement stocker les frais réels par paiement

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
- [x] Clause de langue (1er décembre 2026) : « la version française fait foi, sans préjudice des dispositions impératives du droit de la consommation » ajoutée aux CGU (art. 9), CGV (art. 8) et à la politique de confidentialité (section « Langue »), en français et en anglais (`src/app/[lang]/legal/content*.tsx`). `TERMS_VERSIONS` n'a pas été relevé : personne n'est invité à réaccepter pour cet ajout. La date affichée (« Dernière mise à jour ») passe au 1er décembre 2026 (`COMPANY.updatedAt`, miroir Rust).
  - [ ] Faire valider par l'avocat : la formulation, son effet face à un consommateur d'un autre État membre (Rome I art. 6, la langue du contrat ne peut pas le priver de sa protection), et s'il faut relever `TERMS_VERSIONS` (re-consentement de tous) pour cet ajout
- [x] Version des CGU par langue (1er décembre 2026) : `TERMS_VERSIONS` (`src/lib/legal/company.ts`, miroir Rust `economy::company`). Un membre accepte la version des textes qu'il lit : ceux de sa langue s'ils sont validés, sinon les textes français. Relever la date d'une langue ne redemande l'acceptation qu'aux membres de cette langue (version acceptée plus ancienne que celle en vigueur). Pas de migration : `User.termsVersion` garde la date acceptée et `User.locale` donne la langue ; les membres actuels ont accepté « 2026-10-10 », qui reste la version en vigueur en anglais et en français. Un membre qui change de langue peut se voir redemander l'acceptation si la version de sa nouvelle langue est plus récente.
  - [ ] Décider avec l'avocat si une modification des textes français (qui font foi) doit relever toutes les langues
- [x] Repli pour une langue sans traduction juridique validée (1er décembre 2026) : la page légale affiche le texte français, avec un bandeau traduit (« Cette page est affichée en français, la version qui fait foi. Une traduction validée par un avocat arrive bientôt. ») ; le membre accepte alors la version française. Réglé par `legalValidated` dans `src/i18n/locales.ts`. Ne concerne aucune langue proposée aujourd'hui (anglais et français : textes actuels).
  - [x] Espagnol (PR 2, flag `lang_es`) : ouvert avec le repli français (`legalValidated: false`) ; la traduction validée des textes légaux reste à faire, voir l'entrée suivante
- [ ] Espagnol (1er décembre 2026, flag `lang_es`, coupé par défaut) : interface, guide d'aide et e-mails traduits en espagnol d'Espagne (tutoiement), textes légaux NON traduits : `legalValidated: false`, les visiteurs espagnols lisent le texte français (qui fait foi) avec le bandeau traduit (« la versión francesa es la que da fe ») et acceptent la version française. Avant de passer `legalValidated` à `true` pour `es` (et d'ajouter `TERMS_VERSIONS.es`, miroir Rust) :
  - [ ] Faire relire par un avocat en Espagne : droit espagnol de la consommation (TRLGDCU, desistimiento : la renonciation au droit de rétractation pour un contenu numérique, la référence à l'art. L.221-28 13° du Code de la consommation français dans la facture et l'écran d'achat), validité d'un contrat rédigé en français face à un consommateur espagnol
  - [ ] Registre : le tutoiement (« tú ») est-il acceptable dans les CGU/CGV et les écrans d'achat, ou faut-il « usted » pour les textes contractuels ?
  - [ ] Loot boxes / récompenses aléatoires : règles espagnoles (projet de loi sur les mécanismes de récompense aléatoire, Ley 13/2011 du jeu et position de la DGOJ), affichage des probabilités, interdiction éventuelle aux mineurs, messages de jeu responsable ; la ligne d'aide citée est française (Joueurs Info Service) : prévoir l'équivalent espagnol
  - [ ] Vérification d'âge : exigences espagnoles (AEPD, contenus pour adultes), 18+ et mentions
  - [ ] E-mails et écrans à relire en priorité (traduction IA) : reçu/facture, renonciation au droit de rétractation, auto-exclusion, limites de dépense et alertes, fin d'abonnement, vérification d'identité (KYC), signalements (DSA), suppression de compte

## Phase 2 – Obligations consommateur
- [x] Vraie case à cocher de renonciation à la rétractation avant la première ouverture (L.221-28 13°) – à vérifier dans `src/components/app.tsx` (~l.319)
- [x] Email de confirmation sur support durable (L.221-13) + reçu / facture
- [ ] TVA et guichet OSS pour les ventes UE
- [ ] Informations marketplace (L.111-7) : qui est le vendeur, rôle de la plateforme, classement des créateurs
- [ ] Décrire shards et crafts dans les CGV
  - Flag `shardsOnDecraftOnly` (éteint par défaut, my_world #217) : allumé, un doublon tiré ne crédite plus d'éclats au tirage, seulement quand on le décrafte (avant, il payait deux fois : au tirage puis au décraft). Le coût du craft (« dix doublons moyens ») ne change pas et correspond alors à la réalité. Le jour où il est allumé, la rédaction des CGV (brouillon #39) doit dire « un doublon se transforme en éclats quand tu le décraftes », pas « chaque doublon rapporte des éclats au tirage ». Textes à revoir à ce moment-là (l'aide « Gagner des éclats », l'écran d'ouverture et l'astuce du premier doublon suivent déjà le flag) : `src/i18n/fr/landing.ts` (l.17 « Les doublons se transforment en éclats », l.36 « Un doublon rapporte des éclats selon sa rareté »), `src/i18n/fr/app.ts` (« Every duplicate gives you shards ✦… », « Further openings would only give duplicates, so shards. »), `src/i18n/fr/studio.ts` (« shards earned when a duplicate is drawn »), `src/app/legal/content.fr-a.tsx` (l.56 « Les doublons sont convertis en éclats ✦ »), sa version anglaise `src/app/legal/content.tsx` (l.61 « Duplicates are converted into shards ✦ »), l'aide « Ouvrir une case » (`help-content.ts`, badge « [[Doublon · +n ✦]] pour un doublon transformé en éclats », FR et EN). Les thèmes du comparateur de design n'affichent plus « +0 » (helper `creditedOr`). Règle effective : crédit au décraft seulement si `shardsOnDecraftOnly` ET `decraft` sont allumés, et seulement pour un exemplaire que le décraft pourra prendre (une foil en double quand une foil est déjà possédée est créditée au tirage). Aucun éclat déjà crédité n'est repris. Échanges : une foil créditée au tirage garde ce crédit chez son nouveau propriétaire (`InventoryItem.creditedCopies`), le décraft ne la paie donc jamais une seconde fois, même après des allers-retours ; la collection affiche alors « +0 ✦ » pour cette copie.
- [ ] Politique de remboursement détaillée — PR #98 fusionné le 09/12, non validé par l’avocat
  - [ ] [À DÉCIDER] Délai au-delà duquel un retrait de la vente est « définitif » (remboursement au prorata des cases d'abonnement payées non ouvrables) (retiré des pages publiques le 9 décembre 2026)
  - [ ] [AVOCAT] « Aucun remboursement d'une caisse ouverte » hors garantie de conformité : confirmer ; remèdes de conformité (L.224-25-20 s.) et facture d'avoir (retiré des pages publiques le 9 décembre 2026)
- [x] Générer le tableau des taux de la page jeu-responsable depuis les données réelles (codé en dur pour une seule série)
- [x] Pouvoir relever la limite de dépense (avec délai de réflexion)  (relèvement différé de 48 h ; reste : auto-exclusion et alertes)

## Phase 3 – RGPD
- [x] Suppression de compte (shards, messages, données créateur inclus)
- [x] Résoudre le conflit avec le trigger append-only sur `Opening` (pseudonymiser l'utilisateur plutôt que supprimer)
- [x] Compléter l'export (messages, seeds, données créateur)
- [ ] AIPD (la vie sexuelle est une donnée sensible, art. 9) + registre des traitements — brouillon PR #97, fusionné le 09/12, non validé par l’avocat : `docs/legal/drafts/aipd.md`, `docs/legal/drafts/registre-des-traitements.md`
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
- [x] Métadonnées des images de démo (1er décembre 2026). L'art téléchargé pour les données de démo (`STORAGE_DIR/_demo-cache` : picsum, Wikimedia Commons) était mis en cache tel quel, EXIF et parfois GPS compris. Un JPEG, PNG ou WebP est maintenant réencodé avant la mise en cache, orientation appliquée, sans EXIF, GPS, XMP, IPTC ni commentaires (`src/server/demo-exif.ts`, miroir Rust `demo_exif.rs`).
  - [ ] Lancer `npm run media:strip-demo-exif` sur le serveur pour les fichiers déjà en cache. D'abord `--dry-run`, puis sans (commande dans le README, section « Technical guarantees »).

## Phase 4 – DSA et sécurité
- [x] Point de contact DSA, notice-and-action, exposé des motifs des décisions de modération (1er décembre 2026 ; en production le 7 décembre derrière le flag `dsa`, **coupé par défaut**)
  - Flag `dsa` coupé : pas de page `/dsa` (404), pas de lien dans le pied de page ni de liens « Signaler un contenu illicite (DSA) », pas de section DSA dans les mentions légales et la politique de confidentialité, `POST /api/dsa/notices` et `/api/dsa/complaints` en 404, et les décisions sur les signalements de membres restent comme avant (pas de champ « faits », pas d'exposé des motifs envoyé). Les files « Signalements DSA » et « Réclamations DSA » restent visibles des modérateurs. À activer (Modération → Features) une fois l'adresse `COMPANY.abuseEmail` remplie.
  - Point de contact unique (art. 11 et 12) : adresse `COMPANY.abuseEmail` (src/lib/legal/company.ts, **encore un gabarit à remplir**), affichée dans les mentions légales et sur la page publique `/dsa` (FR/EN), langues acceptées : français et anglais.
  - Notice-and-action (art. 16) : formulaire sans compte sur `/dsa`, prérempli par le lien « Signaler un contenu illicite (DSA) » de chaque photo (fenêtre de signalement), collection, page de créateur (publique) et message privé. Catégories de contenus illicites, emplacement exact, explication, nom et e-mail (facultatifs pour les seuls contenus pédopornographiques), déclaration de bonne foi. `POST /api/dsa/notices` : en-tête Origin obligatoire et égal à APP_URL, 5 signalements par heure et 20 par jour par adresse IPv4 ou par /64 IPv6. Seuls les contenus visibles du public peuvent être visés ; un message privé, seulement par un participant de la conversation. Accusé de réception par e-mail (FR/EN) : référence, catégorie et heure seulement, jamais le texte saisi (pas de relais d'hameçonnage), 3 par jour au plus par boîte destinataire (adresse normalisée : sans `+étiquette`, sans points pour Gmail) et 200 par heure au plus sur tout le site. Les modérateurs reçoivent au plus un e-mail par tranche de 10 minutes (urgent / autre). Table `Notice`.
  - File de modération « Signalements DSA » : délai depuis la réception (ou de traitement), décision : aucune mesure, contenu retiré, restreint (collection hors vente et hors catalogue), compte suspendu ; fondement (illicite / CGU), texte ou clause invoqué, faits destinés à la personne (champ distinct, obligatoire ; la note interne du journal n'est jamais envoyée). L'auteur du signalement reçoit la décision (art. 16(5)).
  - Exposé des motifs (art. 17) envoyé par e-mail à la personne visée : décision et contenu, faits, fondement et clause, absence de moyens automatisés, voies de recours (réclamation interne, règlement extrajudiciaire art. 21, tribunaux). Aussi après les décisions sur les signalements de membres (photo retirée, collection suspendue, créateur ou membre banni). Table `Statement`.
  - Réclamation interne (art. 20) : lien signé dans l'e-mail (pas besoin de compte : un membre suspendu ne peut plus se connecter), 6 mois, une par décision, ouverte aussi à l'auteur du signalement. File « Réclamations DSA » : décision maintenue ou annulée avec réponse motivée envoyée par e-mail. Une annulation ne défait que ce que la décision contestée a changé (enregistré sur l'exposé : photos masquées, collections suspendues avec leur état précédent, bannissement, profil créateur et caisses), et pas ce qu'une décision ultérieure a modifié ; sinon le modérateur et l'auteur de la réclamation sont prévenus que l'état actuel résulte d'une autre décision. Une réclamation par décision (index unique). Table `Complaint`.
  - Tout est au journal de modération (RECEIVE_NOTICE, DECIDE_NOTICE, SEND_STATEMENT, RECEIVE_COMPLAINT, DECIDE_COMPLAINT). Conservation : 1 an après la décision, comme les signalements (docs/RETENTION.md).
  - [ ] Remplir l'adresse du point de contact (`abuseEmail`) et vérifier qu'elle est relevée par une personne.
  - [ ] Rapports de transparence (art. 15 et 24) : nombre de signalements, délais médians, décisions par catégorie, réclamations et leur issue. Les données sont en base (`Notice`, `Statement`, `Complaint`, journal), il reste l'export et la publication ; transmission des exposés des motifs à la base de données de la Commission (art. 24(5)).
  - [ ] Signaleurs de confiance (art. 22) : traitement prioritaire des signalements d'entités désignées par l'Arcom (aujourd'hui seuls les motifs graves passent en tête de file).
  - [ ] Mesures contre les abus (art. 23) : suspendre le traitement des signalements manifestement infondés d'un même auteur après avertissement (aujourd'hui : limite par adresse IP seulement) et suspendre les comptes qui publient fréquemment des contenus manifestement illicites.
  - [ ] Exposé des motifs pour les actions directes des modérateurs hors file (bannissement depuis la liste des comptes, suspension ou masquage depuis « Retirés ») et pour le masquage automatique provisoire déclenché par un signalement grave (aujourd'hui seules les décisions sur un signalement envoient l'exposé).
  - [ ] Signalement aux autorités des infractions menaçant la vie ou la sécurité des personnes (art. 18) : procédure écrite (PHAROS) à rattacher à la décision.
  - [x] RGPD : signalements faits, exposés des motifs reçus et réclamations dans l'export ; la suppression du compte efface nom et e-mail de l'auteur sur ses signalements ; section dédiée dans la politique de confidentialité (FR/EN).
  - [ ] Mentionner la page `/dsa` dans les CGU (section « Signaler un contenu ») et compléter le tableau des durées de la politique de confidentialité.
  - [ ] Faire relire par l'avocat les textes de `/dsa`, les e-mails et les clauses proposées par défaut (Code pénal, CPI, etc.).
  - [ ] Remplir `COMPANY.abuseEmail` (aucune adresse de rôle surveillée n'existe encore : seuls `no-reply@` (envoi) et `dmarc@` (rapports DMARC) sur onlycase.fr), puis activer le flag `dsa`.
- [ ] Vérifier avec l'avocat si la taille de l'entreprise exempte de certaines obligations (art. 29)
- [x] CSP et headers de sécurité (`next.config.ts`)
- [ ] Stockage objet privé avec URLs signées (URLs signées faites le 27 novembre 2026, derrière le flag `privateMedia` ; reste le stockage, voir « Médias privés » plus bas)
- [x] Rate limiting persistant (aujourd'hui en mémoire)
- [ ] Réévaluer la page cookies si Google OAuth, PSP ou vérif. d'âge ajoutent des traceurs
  - Inventaire refait le 7 décembre 2026 dans le code : cookies `oc_session`, `oc_oauth` (Google, 10 min, chemin /api/auth/google), `oc_2fa` (flag `twoFactor`), `oc_locale`, `oc_age` (flag `ageGate`), `oc_ref` (flag `referrals`, 30 jours, chemin /api) ; stockage local `oc-sound`, `oc-theme`, `oc-combat-deck` (flag `combat`) et les clés du comparateur d'interfaces réservé aux modérateurs (`oc-ui`, `oc-irc-theme`, `oc-chan-style`, `oc-forum-…`, `skb-…`) ; stockage de session `oc_client_errors` (flag `clientErrors`). Aucune requête tierce depuis le navigateur (CSP `'self'`, polices et images servies par le site) ; Google et Didit (KYC) sont des redirections vers leur site. Aucun outil d'audience.
  - La page n'était pas à jour (manquaient `oc_locale`, `oc_ref`, `oc_2fa`, `oc-theme`, `oc-combat-deck`, `oc_client_errors` et les clés du comparateur) : corrigée en FR et EN, avec un paragraphe « Services tiers » ; les lignes des fonctions sous flag ne s'affichent que flag actif (`WithFlag`). TERMS_VERSIONS inchangé (pas de nouvelle acceptation).
  - Reste : faire valider que `oc_ref` (cookie de parrainage déposé sans consentement) est bien exempté ; refaire l'inventaire à l'arrivée d'un PSP ou d'un prestataire de vérification d'âge.

## Échanges entre membres (flag `trading`, activé ; coupable depuis Modération → Vue d'ensemble)
Rendre les photos tirées transférables entre joueurs les rapproche d'objets ayant une valeur : c'est le critère qui fait basculer une loot box vers le jeu d'argent (L.320-1 CSI) ou le régime JONUM (loi SREN 2024, jeux à objets numériques monétisables). Garde-fous déjà codés : doubles uniquement, photos contre photos (ni argent ni éclats, pas de don), opt-in, majeurs vérifiés, 5 photos max par côté, offres limitées et journalisées.
- [ ] Faire valider par l'avocat **avant l'ouverture au public** (sinon couper le flag) : les échanges sans argent suffisent-ils à écarter la qualification, sachant qu'une revente hors plateforme reste possible ?
- [ ] Ajouter une clause CGU : échanges sans contrepartie financière, interdiction de vendre ou d'acheter des photos hors plateforme, sanction (bannissement)
- [ ] Accord des créateurs : la photo change de détenteur sans nouvelle vente (droits d'image, rémunération) — brouillon PR #97, fusionné le 09/12, non validé par l’avocat : `docs/legal/drafts/accord-echanges-createurs.md`
- [ ] Mentionner les échanges (pseudo et doubles visibles des autres échangeurs) dans la politique de confidentialité

## Bêta privée (flags `beta` et `feedback`, activés)
Inscription sur demande (prénom, nom, e-mail) validée à la main, et retours des testeurs (message, onglet de l'app, navigateur). Déjà codé : demande et retours supprimés avec le compte, inclus dans l'export RGPD, mêmes réponses que la personne soit membre ou non.
- [ ] Politique de confidentialité : mentionner les demandes d'accès et les retours bêta (finalité, durée de conservation) — PR #98 fusionné le 09/12, non validé par l’avocat
  - [ ] [AVOCAT] Base légale des demandes d'accès : intérêt légitime (retenu sur la page) ou mesures précontractuelles (retiré des pages publiques le 9 décembre 2026)
  - [ ] [À DÉCIDER] my_world (outil interne recevant pseudo, type et texte des retours) : hébergement et qualité de sous-traitant éventuel (retiré des pages publiques le 9 décembre 2026)
- [x] Purger les demandes refusées ou jamais utilisées : règle `AccessRequest` de docs/RETENTION.md, suppression 1 an après la décision (acceptée ou refusée sans compte ; jamais une demande en attente, devenue compte ou dont l'invitation vaut encore), derrière le flag `retentionPurge` (coupé), durée à valider. À noter : supprimer une demande refusée libère l'adresse, qui peut alors refaire une demande (aujourd'hui, une adresse refusée ne peut pas redemander) ; à Hugo de dire si c'est voulu
- [ ] CGU : préciser que le service est en bêta (fonctionnalités susceptibles de changer, disponibilité non garantie) — PR #98 fusionné le 09/12, non validé par l’avocat
  - [ ] [AVOCAT] Clause « fonctionnalités modifiables sans préavis » face à un consommateur (R.212-1 C. conso) (retiré des pages publiques le 9 décembre 2026)
  - [ ] [À DÉCIDER] Concours bêta annoncé dans l'espace bêta (« les meilleurs testeurs seront récompensés ») : nature des récompenses et règlement ; la CGU dit seulement que les récompenses éventuelles n'ont pas de valeur monétaire (retiré des pages publiques le 9 décembre 2026)
  - [ ] [AVOCAT] Autorisation d'usage des retours, limitée à l'amélioration du service (idées, captures, fichiers joints) : suffisante ? (retiré des pages publiques le 9 décembre 2026)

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
- [ ] CGV : clause abonnement (reconduction, prix, résiliation, sort des cases non ouvertes, retrait de l'offre par le créateur) — PR #98 fusionné le 09/12, non validé par l’avocat
  - [ ] [AVOCAT] La renonciation L.221-28 13° couvre-t-elle les cases d'abonnement créditées mais pas encore ouvertes, ou le droit de rétractation subsiste-t-il pour elles ? (retiré des pages publiques le 9 décembre 2026)
  - [ ] [AVOCAT] Information avant reconduction (L.215-1) pour des périodes de 1 à 90 jours ; aucun rappel envoyé aujourd'hui (retiré des pages publiques le 9 décembre 2026)
- [ ] Vérifier l'obligation de bouton de résiliation « en trois clics » (L.215-1-1 C. conso) et l'information avant reconduction
  - Vérifié le 7 décembre 2026 (L.215-1-1, décret 2023-417, art. D.215-1 s.). Avant : bouton « Annuler » (libellé ambigu) et une simple confirmation du navigateur, pas de récapitulatif, pas d'accusé de réception sur support durable, abonnement « paiement en attente » non résiliable depuis l'interface, liens `/#abonnements` des e-mails sans effet.
  - Codé derrière le flag `subscriptionCancellation` (désactivé) : bouton « Résilier votre abonnement » dans le profil, lien « Résilier un abonnement » dans le pied de page, page récapitulative (abonnement, prix, référence, adresse de la confirmation, date et heure de prise d'effet, effets), bouton « Notifier la résiliation », e-mail de confirmation (date de réception, référence, date de prise d'effet, effets, possibilité de reprendre). Miroir Rust fait.
  - [ ] Activer le flag `subscriptionCancellation` en production
  - [ ] Avocat : la fonction est derrière la connexion au compte (le décret interdit d'exiger la *création* d'un espace personnel ; ici le compte existe déjà, l'abonnement ne se souscrit que connecté) : suffisant ?
  - [ ] Avocat / décision : information avant reconduction (L.215-1). Aucun rappel n'est envoyé avant un renouvellement. La fenêtre légale (au plus tôt 3 mois, au plus tard 1 mois avant l'échéance) est inapplicable à des périodes de 1 à 90 jours, résiliables à tout moment pour la fin de la période. L.215-1 s'applique-t-il à ces abonnements ? Sinon rien à faire ; si oui, choisir la forme (ex. rappel par e-mail avant chaque échéance des abonnements payants de 30 jours et plus).
- [ ] Facturation récurrente chez le PSP (le renouvellement est aujourd'hui déclenché par le serveur avec le paiement simulé)
- [x] E-mail au membre quand un abonnement s'arrête (limite, auto-exclusion, offre retirée, tirage retiré de la vente, compte fermé, paiement refusé) : envoyé dans sa langue après la clôture, avec la raison et le rappel que les cases déjà créditées restent utilisables ; pas d'e-mail de fin pour une résiliation demandée par le membre (elle a sa propre confirmation, envoyée au moment de la résiliation, flag `subscriptionCancellation`)
- [ ] Risque jeu de hasard : un abonnement à des tirages aléatoires renforce l'argument d'incitation — à faire valider

## Abonnements gratuits et séries (15 octobre 2026)
Un créateur peut proposer un abonnement à 0 € (cases offertes à intervalle régulier : ni paiement, ni facture, ni renonciation à la rétractation) et des objectifs de série : un membre qui pointe sur sa page N jours d'affilée (jours calendaires de Paris) reçoit des cases offertes, une fois par série ou à chaque multiple de N.
Déjà en place : la série compte des visites, jamais des dépenses ; vérification d'âge exigée ; pointage, abonnement gratuit et ouverture refusés pendant une auto-exclusion ; pas de série sur sa propre page ; interrupteur « Streaks » dans les fonctionnalités.
- [ ] Mécanique de rétention quotidienne sur des tirages aléatoires : à faire valider (incitation, public vulnérable), comme les abonnements
- [ ] CGU : clause sur les cases offertes (pas de valeur monétaire, retrait d'un objectif par le créateur, cases gagnées conservées) — PR #98 fusionné le 09/12, non validé par l’avocat
  - [ ] Règle publiée le 09/12 : cases offertes non ouvertes d'une collection retirée définitivement = perdues, sans valeur ni compensation. [AVOCAT] À valider (retiré des pages publiques le 9 décembre 2026)

## Parrainage (15 octobre 2026)
Chaque membre a un lien de parrainage (/?ref=CODE). Un compte créé avec ce lien (ou dont la demande d'accès bêta est passée par lui) rapporte au parrain 1 crédit dès que son email est vérifié, dans la limite de 50 filleuls récompensés. Un crédit ouvre n'importe quelle case gratuitement (achat à 0 €, fournisseur « referral »), offert par la plateforme.
Déjà en place : vérification d'âge exigée et ouverture refusée pendant une auto-exclusion ; pas de crédit sur ses propres drops ; parrain banni ou supprimé non récompensé ; un seul parrainage par filleul ; interrupteur « Referrals » dans les fonctionnalités.
- [ ] Rémunération du créateur sur les ouvertures payées en crédits : aujourd'hui 0 € (bêta fermée en argent fictif), à décider avant les vrais paiements
- [ ] CGU : clause parrainage (crédits sans valeur monétaire, non cessibles, plafond, retrait en cas d'abus ou de faux comptes) — PR #98 fusionné le 09/12, non validé par l’avocat
  - [ ] Règle publiée le 09/12 : en cas d'abus, suspension ou fermeture du compte, crédits non utilisés perdus (aucun outil d'annulation des crédits seuls). [À DÉCIDER] Outil d'annulation des crédits (retiré des pages publiques le 9 décembre 2026)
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

## Combat de cartes (1er décembre 2026, flag `combat`, coupé par défaut)
Demande my_world #37 (« Meteo », acceptée), cadrage du 1er décembre 2026. V1 en solo contre trois entraîneurs (Capucine, Basile, Inès, niveaux 1 à 3), depuis le Profil et le menu de gauche (sous Collection). Le serveur rejoue chaque combat et fait foi (`src/lib/combat/engine.ts`, `src/server/combat.ts`, miroir Rust).
Déjà en place :
- **Aucune composante de jeu d'argent** : ni mise, ni droit d'entrée, ni gain de valeur. On ne gagne que des badges et des niveaux d'entraîneur (table `CombatProgress`) ; jamais d'éclats, de cases, de crédits, de photos ni de points bêta. Une carte « hors jeu » ne l'est que pour le combat : rien ne quitte la collection. Un test échoue si le module de combat importe ou interroge les achats, ouvertures, éclats, abonnements, factures ou montants, et un autre montre qu'une victoire ne change aucune de ces tables.
- **Aucun hasard** : chaque carte vaut 10 points, répartis entre ATK et PV par un hachage public (SHA-256 de « combat-v1:série:numéro ») ; la rareté et les copies brillantes restent purement visuelles. Seules les égalités exactes de l'IA sont départagées par une graine propre au combat (HMAC de la clé serveur et « combat-v1|id »), publiée hachée au départ et révélée à la fin, sans aucun lien avec les graines des tirages.
- **Rien d'achetable** sur les écrans de combat : ni bouton d'achat, ni lien vers les cases, ni « il te manque une carte ». Des cartes d'entraînement (illustrations) complètent n'importe quel deck : on peut jouer sans rien posséder.
- **Consentement des créateurs** : interrupteur « Autoriser le combat de cartes » par collection dans le studio (`Series.combatAllowedAt`), coupé par défaut pour toutes les collections, réservé au créateur de la collection ; le retrait sort la collection des nouveaux combats, sans perte pour les membres. Chaque bascule est enregistrée comme preuve (table `CombatConsent` : collection, créateur, membre qui a agi, activé ou coupé, date), jamais purgée ; une partie en cours n'affiche plus une photo dont le consentement est retiré (ni masquée, ni en relecture, ni d'une collection suspendue), seules ses stats figées restent. Le membre voit seulement, sans pression, que certaines de ses photos ne sont pas jouables car leur créateur n'a pas activé le combat.
- **Droit à l'image et respect de l'œuvre** : entraîneurs, cartes d'entraînement et cartes adverses sont des illustrations faites dans le code (SVG), jamais des photos ; la photo d'un membre ne s'affiche que pour lui, comme dans sa collection (URLs signées si `privateMedia`) ; aucun effet visuel sur la photo quand elle perd des PV (seulement des chiffres et une barre) ; vocabulaire « hors jeu », jamais « KO » ni « détruite ».
- **Jeu responsable** : combat coupé pendant une auto-exclusion (message calme, rien d'autre à l'écran) ; majeurs à l'âge vérifié uniquement (tant que `ageVerification` est actif) ; limite de débit sur les départs et les coups.
- **RGPD** : parties terminées purgées après 1 an (`docs/RETENTION.md`), parties et progression effacées avec le compte. Pas exposé par MCP.
- [ ] Clause « combat » dans le contrat de cession créateur (l'usage en jeu doit être nommé, art. L.131-3 CPI) et consentement des autres personnes représentées, avant d'allumer le flag en dehors de la bêta
- [ ] Clause « combat de cartes » dans les CGU (absence de mise et de gain, retrait possible)
- [ ] Prévenir les créateurs actuels avant la V1 (l'interrupteur est coupé pour tous)
- [ ] Faire relire les textes (tutoiement) avec les autres textes destinés aux membres
- [ ] Avocat : un PvP, même sans mise, crée-t-il une valeur d'usage qui alourdit la qualification des échanges ? (PvP non construit)
