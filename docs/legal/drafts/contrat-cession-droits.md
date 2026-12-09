# Contrat de cession de droits d'auteur et d'autorisation d'exploitation de l'image (créateurs), brouillon

> **BROUILLON, à faire relire par un avocat. Ce n'est pas un avis juridique.** Rédigé le 9 décembre 2026 à partir du code
> de `main` (dcaba5c). Les renvois au code (en italique ou entre accolades de code) sont des notes de rédaction à retirer de
> la version signée.
> Marqueurs : **[AVOCAT]**, **[À DÉCIDER]**, **[À COMPLÉTER]** (identité de la société, qui n'existe pas encore).
>
> Lignes du LEGAL_TODO : « Contrat de cession de droits et d'image (L.131-3 CPI) avec procédure de retrait » (phase 1,
> Créateurs) ; voir aussi « Clause combat dans le contrat de cession créateur » (section Combat de cartes), couverte par
> l'article 4.5. Avenant sur les échanges : [`accord-echanges-createurs.md`](accord-echanges-createurs.md).
> Textes liés : conditions créateurs (`src/app/[lang]/legal/content.fr-b.tsx`), mentions légales (« Les photographies
> appartiennent à leurs créateurs »), [`politique-de-contenu.md`](politique-de-contenu.md).

## Notes de rédaction pour l'avocat (à retirer)

1. **[AVOCAT] Cession non exclusive ou licence ?** Les mentions légales disent que les photographies « appartiennent à leurs
   créateurs » et que le membre n'acquiert qu'un « droit privé d'accès et de consultation ». Le créateur reste donc titulaire
   et peut vendre les mêmes photos ailleurs : ce brouillon retient une **cession non exclusive**, limitée à OnlyCase, qui
   satisfait au formalisme de l'art. L.131-3 CPI (chaque droit mentionné distinctement, domaine délimité quant à l'étendue,
   la destination, le lieu et la durée). Une licence non exclusive serait plus légère ; une cession exclusive serait
   contraire au modèle actuel.
2. **[AVOCAT] Droit à l'image** : l'autorisation d'exploiter l'image d'une personne doit être précise et, selon la
   jurisprudence, limitée dans le temps. Or une photo tirée reste dans la collection du membre sans limite de durée (aucun
   code ne la retire, sauf retrait par la modération). L'article 5 propose une durée déterminée renouvelable ; à valider.
3. **[AVOCAT] Rémunération nulle** de certains modes (échanges, combat, ouvertures gratuites, promotion) : admise si la
   gratuité est expresse (art. L.122-7) ? Compatible avec l'exigence d'une rémunération proportionnelle (L.131-4) quand le
   mode principal est rémunéré proportionnellement ?
4. **[AVOCAT] Statut du créateur** (professionnel ou particulier), qui vend (la plateforme en son nom ou pour le compte du
   créateur, brouillon PR #39 point 5), obligations DAC7 : conditionnent les articles 8 et 12.
5. Ce contrat remplace ou complète l'article 2 des conditions créateurs ; il doit être accepté au moment de l'activation
   du mode créateur (`enableCreator`, `acceptTerms`) et, pour les créateurs existants, avant leur prochaine soumission.
   [À DÉCIDER] Mécanique d'acceptation (version du contrat stockée, comme `termsVersion`).

---

## Entre les soussignés

**[RAISON SOCIALE]**, [FORME] au capital de [CAPITAL] €, immatriculée au RCS de [VILLE] sous le numéro [SIREN], dont le siège
est [ADRESSE], représentée par [NOM, QUALITÉ], éditrice du service OnlyCase (ci-après « **OnlyCase** »),

et

**le Créateur**, personne physique majeure dont l'identité et la majorité ont été vérifiées par le prestataire d'OnlyCase,
identifié par son compte créateur (@[HANDLE]) [ou personne morale : À DÉCIDER], ci-après « **le Créateur** ».

## Préambule

OnlyCase est une plateforme sur laquelle des créateurs proposent des collections de photos et vidéos réservées aux adultes.
Les membres achètent l'ouverture de « cases » : chaque ouverture tire au hasard une photo d'une collection, selon des
probabilités publiées, et l'ajoute à la collection personnelle du membre. Le présent contrat organise la cession à OnlyCase
des droits nécessaires à cette exploitation et l'autorisation d'exploiter l'image des personnes représentées.

## Article 1. Définitions

- **Contenu** : toute photographie ou vidéo déposée par le Créateur dans une Collection, y compris la photo bonus, ainsi que
  l'image de couverture et les textes associés (titres, descriptions).
- **Collection** : ensemble de Contenus publiés ensemble, avec ses raretés (`Series`). Une Collection compte de 5 à 60 photos
  (`MIN_PHOTOS_TO_PUBLISH`, `MAX_PHOTOS_PER_SERIES`, `src/lib/creator-rules.ts`).
- **Case** : offre d'ouverture d'une Collection, à un prix fixé par le Créateur (`Case`).
- **Tirage** : attribution aléatoire d'un Contenu à un membre lors de l'ouverture d'une Case.
- **Exemplaire** : le droit d'un membre de consulter un Contenu, inscrit dans sa collection (`InventoryItem`) ; un membre
  peut détenir plusieurs Exemplaires d'un même Contenu (doublons), dont certains en version « foil ».
- **Membre Détenteur** : membre qui détient au moins un Exemplaire d'un Contenu.
- **Échange** : transfert d'un Exemplaire en double d'un membre à un autre, régi par l'avenant « Échanges ».
- **Combat** : jeu de cartes sans mise décrit à l'article 4.5.

## Article 2. Objet

Le Créateur cède à OnlyCase, à titre non exclusif, les droits patrimoniaux d'auteur définis à l'article 4 sur les Contenus
qu'il publie, et autorise OnlyCase à exploiter son image et celle des personnes représentées dans les limites de l'article 6,
contre la rémunération de l'article 8.

## Article 3. Garanties du Créateur

Le Créateur garantit :

1. être l'auteur des Contenus ou détenir, par écrit, tous les droits nécessaires pour les céder dans les termes du présent
   contrat (photographe, studio, coauteurs) ;
2. que **chaque personne représentée** était majeure à la date de la prise de vue et l'est à la date de la publication,
   qu'elle a consenti par écrit à la prise de vue, à la publication sur OnlyCase et à **chacun des modes d'exploitation de
   l'article 4** (y compris les Échanges et, s'il l'active, le Combat), et que ce consentement est conservé (article 7) ;
3. que les Contenus respectent la politique de contenu d'OnlyCase et la loi, ne portent atteinte à aucun droit de tiers
   (droit d'auteur, droit à l'image, vie privée, marques) et n'ont pas été obtenus ou diffusés sans consentement ;
4. l'exactitude des informations transmises lors de la vérification d'identité (Didit) et de la liste des personnes
   représentées ; une attestation inexacte est un manquement grave (conditions créateurs, section 5).

Le Créateur garantit OnlyCase contre toute réclamation d'un tiers fondée sur un Contenu, sauf faute d'OnlyCase.
[AVOCAT] Portée de la garantie face à un créateur particulier (clause abusive ?).

## Article 4. Droits cédés (art. L.131-3 CPI)

Sont cédés, chacun distinctement, pour les seules destinations décrites :

### 4.1 Droit de reproduction
Le droit de reproduire les Contenus, sur tout support numérique nécessaire au service, pour :
- les stocker sur les serveurs d'OnlyCase et de ses sous-traitants, y compris dans les sauvegardes ;
- les réencoder (images converties en WebP, métadonnées retirées ; vidéos dépouillées de leurs métadonnées sans
  réencodage : `src/server/storage.ts`, `src/server/video-metadata.ts`) ;
- en produire des miniatures, un **aperçu** basse résolution à moitié flouté pour les photos que le Créateur marque comme
  aperçu (6 par Collection au plus, `MAX_PREVIEWS_PER_SERIES`), et la version « foil » (effet brillant affiché par-dessus
  la photo, sans modifier le fichier) ;
- les conserver comme preuve en cas de signalement, de litige ou de demande d'une autorité.

### 4.2 Droit de représentation
Le droit de communiquer les Contenus au public, par le site et les applications d'OnlyCase, sous les formes suivantes :
- **aux Membres Détenteurs**, pour consultation privée, en ligne, sur l'écran de leur appareil, tant qu'ils détiennent un
  Exemplaire (route `/api/photos/{id}/image`, servie au seul détenteur et au Créateur) ;
- **aux membres connectés**, pour l'image de couverture et les aperçus flous, afin de présenter la Collection ;
- **aux modérateurs** d'OnlyCase, pour la relecture avant publication et le traitement des signalements ;
- aux autorités, sur réquisition.

Le droit de représentation ne comprend **pas** : le téléchargement par les membres en vue d'une copie durable hors du service,
la diffusion publique sans connexion, l'usage publicitaire hors d'OnlyCase, la cession à des tiers autres que les Membres
Détenteurs.

### 4.3 Droit de mise à disposition par tirage aléatoire
Le droit d'offrir les Contenus à la vente sous forme de Tirages, aux prix fixés par le Créateur (de 0,99 € à 99,99 € par
ouverture ; lot de 10 entre 5 et 10 fois ce prix, `priceError`), y compris dans le cadre d'abonnements payants ou gratuits et
d'objectifs de série créés par le Créateur, de crédits de parrainage et de fabrication avec des éclats (article 8).

### 4.4 Droit d'adaptation, limité
Le droit d'apporter aux Contenus les seules modifications techniques nécessaires à 4.1 à 4.3 (format, taille, recadrage des
miniatures, flou des aperçus, effet foil, effets d'ouverture choisis par le Créateur). Aucune autre modification, et en
particulier aucune modification par intelligence artificielle, n'est autorisée. OnlyCase n'utilise pas les Contenus pour
entraîner des modèles d'intelligence artificielle. Le droit moral du Créateur est réservé.

### 4.5 Usage dans le jeu « Combat » (sur consentement du Créateur, par Collection)
Le Créateur peut autoriser, Collection par Collection, l'usage de ses Contenus comme cartes du jeu de combat d'OnlyCase
(réglage `combat`, coupé par défaut ; interrupteur « Autoriser le combat de cartes » du studio, `Series.combatAllowedAt`,
désactivé par défaut). S'il l'autorise, il cède le droit de représenter les Contenus **au seul Membre Détenteur** dans le
jeu, sous forme de carte affichant la photo et des statistiques (attaque, points de vie) calculées de façon publique et
identique pour toutes les cartes, sans lien avec la rareté ni le prix (`src/lib/combat/engine.ts`). Engagements d'OnlyCase,
déjà codés :
- les adversaires (entraîneurs) et les cartes d'entraînement sont des illustrations, jamais des photos ;
- aucun effet visuel n'est appliqué à la photo quand la carte perd des points ; vocabulaire « hors jeu », jamais
  « détruite » ;
- rien n'est misé ni gagné qui ait une valeur (badges et niveaux seulement) ; le Combat ne retire jamais un Exemplaire ;
- chaque activation et chaque retrait sont enregistrés comme preuve (`CombatConsent`, jamais purgé) ;
- le retrait de l'autorisation sort la Collection des nouvelles parties ; une partie en cours n'affiche plus la photo.

L'autorisation des personnes représentées (article 7) doit couvrir cet usage ; à défaut, le Créateur ne l'active pas.

### 4.6 Étendue, destination, lieu, durée
- **Étendue** : nombre de reproductions et de représentations illimité dans les seules destinations ci-dessus.
- **Destination** : exploitation du service OnlyCase exclusivement.
- **Lieu** : monde entier, le service étant accessible en ligne. [À DÉCIDER] Limiter aux pays où OnlyCase est
  commercialisé (France, Union européenne) si le prestataire de paiement ou de vérification d'âge l'impose.
- **Durée** : voir article 5.

## Article 5. Durée

5.1 **Mise en vente.** Le droit de mise à disposition par Tirage (4.3) dure tant que le Créateur maintient la Collection en
vente. Il prend fin quand le Créateur désactive son mode créateur ou supprime son compte, ou à la résiliation du contrat
(*code : `disableCreator` coupe les cases et les abonnements, `src/server/creator.ts` ; la suppression du compte archive
les collections, `src/server/account-deletion.ts`*).

5.2 **Exemplaires déjà attribués.** Les droits de reproduction et de représentation au profit des Membres Détenteurs
(4.1, 4.2, et 4.5 si le Combat est autorisé) survivent à la fin de la mise en vente, pour les Exemplaires déjà attribués,
pendant **[À DÉCIDER : 10 ans ? durée de vie du service ? durée de protection du droit d'auteur ?]** à compter de la
dernière attribution, renouvelable tacitement. C'est le fonctionnement actuel : « lorsque vous le désactivez, vos drops
sont retirés de la vente, mais les photos déjà obtenues par les membres leur restent acquises » (conditions créateurs, § 1).
[AVOCAT] Compatibilité d'une durée longue avec le droit à l'image (note 2) et avec le droit de retrait de l'auteur
(art. L.121-4 CPI, qui suppose une indemnisation préalable).

## Article 6. Image du Créateur

Lorsque le Créateur figure lui-même dans un Contenu, il autorise OnlyCase à exploiter son image dans les mêmes conditions
d'étendue, de destination, de lieu et de durée que l'article 4 et l'article 5. Cette autorisation est consentie dans le
cadre de la rémunération de l'article 8. Elle ne couvre aucun usage promotionnel en dehors d'OnlyCase.

## Article 7. Personnes représentées

7.1 Avant toute soumission d'une Collection et avec chaque photo ajoutée à une Collection en ligne, le Créateur indique dans
le studio chaque personne représentée (nom ou pseudo, s'il s'agit de lui-même) et atteste qu'elle est majeure et a donné son
accord écrit (*réglage `modelReleases`, coupé par défaut ; chaque attestation est datée et liée à la version du texte
accepté, `DepictedAttestation`, `ReleaseAttestationText`*). Réglage coupé : une certification unique couvre la Collection
(`Series.rightsAttestedAt`).

7.2 L'accord écrit de chaque personne représentée doit couvrir **au minimum** : la prise de vue, la publication sur
OnlyCase, la vente par Tirage aléatoire, la consultation par les Membres Détenteurs pour la durée de l'article 5.2, le
transfert d'Exemplaires entre membres (avenant « Échanges ») et, si le Créateur l'active, le Combat. [À DÉCIDER] Fournir un
modèle d'autorisation OnlyCase (bilingue) que le Créateur fait signer ; MODEL_RELEASES.md le prévoit « plus tard ».

7.3 Le Créateur conserve les originaux pendant toute la durée d'exploitation et 6 ans après, et les remet à OnlyCase sur
simple demande. Il peut les déposer dans le studio : ils sont chiffrés dès réception et ne sont ouverts que par un modérateur,
pour un motif journalisé. [À DÉCIDER] Rendre ce dépôt obligatoire et faire vérifier l'identité de chaque personne
représentée (option c de MODEL_RELEASES.md).

7.4 Le Créateur informe les personnes représentées de la transmission de leur nom ou pseudo et de leur autorisation à
OnlyCase, et leur indique la politique de confidentialité.

## Article 8. Rémunération (par mode d'exploitation)

8.1 **Règle générale.** Pour chaque achat payé et exécuté d'une ouverture de ses Cases ou d'une période de ses abonnements
payants, le Créateur perçoit une part proportionnelle égale à :

> part = arrondi inférieur de [(prix TTC − TVA − frais du prestataire de paiement) × taux de part du Créateur]

calculée achat par achat (*`creatorShareCents`, `src/lib/revenue-share.ts`, miroir Rust `economy::revenue_share`*), où :
- le **taux de part du Créateur** est de **[80 %]** (*`Creator.revenueShareBps`, 8 000 points de base par défaut*) ;
- la **TVA** est celle de la facture émise pour l'achat, ou à défaut la TVA au taux en vigueur (20 % par défaut,
  `VAT_RATE_BPS`) ; [À DÉCIDER] taux du pays de l'acheteur (guichet OSS) ;
- les **frais du prestataire de paiement** sont une part fixe et une part proportionnelle du prix TTC (`PSP_FEE_FIXED_CENTS`,
  `PSP_FEE_BPS`, 0 tant que le paiement est simulé) ; [À DÉCIDER] frais réels du PSP, idéalement enregistrés par paiement ;
- seuls comptent les achats au statut « exécuté » ; un achat remboursé ou contesté (rétrofacturation) n'ouvre pas droit
  à rémunération ou la fait reprendre. Une Case ouverte n'est jamais remboursée (CGV art. 4, décision du 9 décembre 2026) :
  un remboursement ne vient que de la garantie légale de conformité, d'une erreur de paiement sans Tirage, d'une période
  d'abonnement facturée après sa résiliation ou de cases d'abonnement payées devenues impossibles à ouvrir. [À DÉCIDER]
  Reprise d'une part déjà versée.

*Exemple : une ouverture à 2,99 € TTC, TVA 20 %, sans frais : base 2,49 €, part 80 % = 1,99 €.*

8.2 **Tableau par mode d'exploitation.**

| Mode d'exploitation | Ce qui se passe dans le code | Rémunération du Créateur |
|---|---|---|
| Ouverture payée d'une Case (×1 ou ×10) | `Purchase` `CASES`, statut `FULFILLED`, fournisseur payant | Part proportionnelle (8.1) |
| Période d'un abonnement payant | `Purchase` `SUBSCRIPTION` | Part proportionnelle (8.1) sur le prix de la période ; les ouvertures ensuite faites avec les crédits de l'abonnement ne donnent rien de plus (fournisseur `subscription`, déjà payé) |
| Abonnement gratuit, objectifs de série (cases offertes par le Créateur) | fournisseurs `free`, `streak` | Néant : offertes par le Créateur lui-même |
| Fabrication d'une case avec des éclats | fournisseur `shards` | Néant [À DÉCIDER] (les éclats viennent de doublons déjà payés) |
| Ouverture avec un crédit de parrainage (offert par OnlyCase) | fournisseur `referral` | Néant aujourd'hui. [À DÉCIDER] OnlyCase devrait-elle payer la part comme si l'ouverture avait été vendue au prix unitaire (LEGAL_TODO, Parrainage) ? Proposition la plus sûre : oui |
| Photo bonus reçue en complétant une Collection | `InventoryItem.source = REWARD` | Néant : la photo bonus fait partie de l'offre de la Collection |
| Échange entre membres | `InventoryItem.source = TRADE` | Néant (avenant « Échanges ») |
| Conversion de doublons en éclats (décraft) | l'Exemplaire disparaît | Néant |
| Combat | aucune valeur en jeu | Néant |
| Couverture, aperçus, page créateur, classement « Top créateurs », recommandations | promotion de la Collection | Néant : usage promotionnel |
| Ouvertures pendant la bêta fermée (argent fictif, `PAYMENT_PROVIDER=mock`) | montants fictifs ; tout ce qui est obtenu pendant la bêta sera supprimé à la fin de la bêta, sans conversion ni compensation (CGU art. 7 bis, décision du 9 décembre 2026) | Néant : aucun encaissement réel |

[AVOCAT] Validité des lignes « Néant » au regard de L.131-4 et L.122-7 (note 3).

8.3 **Prix.** Le Créateur fixe librement le prix de ses Cases et abonnements dans les bornes du service (8.2, article 4.3 ;
abonnements de 0,99 € à 199,99 € ou gratuits, `PLAN_PRICE_MIN_CENTS`, `PLAN_PRICE_MAX_CENTS`). Le Créateur ne peut pas
acheter ses propres Tirages.

8.4 **Relevé et versement.** Le montant indicatif de la part est affiché dans l'espace créateur (*recalculé à l'affichage,
rien n'est stocké*). [À DÉCIDER] Calendrier, seuil minimal, moyen de versement (PSP avec paiement fractionné), facturation
par le Créateur ou autofacturation, obligations DAC7 et fiscales. Tant que les versements ne sont pas activés, le montant
affiché est indicatif.

## Article 9. Retrait

9.1 **Fin de la mise en vente par le Créateur.** Le Créateur peut à tout moment désactiver son mode créateur : ses Cases sont
retirées de la vente et ses abonnements cessent de se renouveler à la fin de la période en cours. Les Exemplaires déjà
attribués restent dans les collections des membres (article 5.2) et restent échangeables
(*collections `ARCHIVED` : `TRADABLE_SERIES` dans `src/server/trades.ts`*). Une Collection publiée ne peut pas être
supprimée par le Créateur, ni une photo publiée (*`deleteSeries` et `deletePhoto` n'acceptent qu'un brouillon sans achat,
ou une photo encore en attente de relecture*).

9.2 **Retrait d'un Contenu à la demande du Créateur.** Le Créateur qui souhaite retirer un Contenu déjà publié adresse une
demande motivée à [contact@…]. OnlyCase retire le Contenu dans un délai de [À DÉCIDER] lorsque la demande est fondée sur :
(a) le retrait du consentement d'une personne représentée, (b) une atteinte aux droits d'un tiers, (c) l'exercice du droit
de retrait ou de repentir de l'auteur (art. L.121-4 CPI) [AVOCAT : indemnisation des membres à la charge du Créateur ?].
Hors ces cas, le Contenu reste consultable par les Membres Détenteurs (article 5.2).

9.3 **Ce que produit un retrait** (*code : `Photo.hiddenAt`, décisions `decideOnPhoto`, `restorePhoto`*) :
- le Contenu n'est plus servi à personne, ni aux Membres Détenteurs, ni au Créateur ; seuls les modérateurs y ont accès ;
- l'Exemplaire reste inscrit dans la collection des membres, marqué « retiré », sans image ;
- il ne peut plus être échangé, ni joué en Combat ;
- [À DÉCIDER] il **reste aujourd'hui dans le tirage** si la Case est encore en vente (`src/server/draw.ts` ne filtre pas
  les photos retirées ; docs/AUTHORITIES.md « À décider ») : un membre peut tirer un Contenu retiré. Options : sortir les
  Contenus retirés du tirage, ou suspendre la Collection à chaque retrait ;
- [À DÉCIDER] **sort des membres qui ont payé** un Tirage du Contenu retiré : la Case a été ouverte, elle n'est donc pas
  remboursée en argent (CGV art. 4, décision du 9 décembre 2026 : une Case ouverte n'est jamais remboursée, hors garantie
  légale de conformité). Restent possibles : rien (le tirage portait sur la Collection, non sur une photo précise), un crédit
  d'éclats ou une case offerte de la même Collection ; et qui le supporte (OnlyCase ou le Créateur, par compensation sur sa
  part, quand le retrait vient de son fait (9.2) ou d'un manquement à l'article 3). [AVOCAT] Un Contenu retiré après le
  Tirage relève-t-il de la garantie légale de conformité (contenu qui ne « fonctionne » plus), ce qui imposerait une
  remise en conformité ou, à défaut, une réduction du prix ?
- la preuve (attestations, autorisations, journal) est conservée 6 ans après la fin de la diffusion
  (docs/MODEL_RELEASES.md).

9.4 **Retrait par OnlyCase.** OnlyCase peut retirer un Contenu, suspendre une Collection ou bannir le Créateur selon la
politique de contenu (retrait, suspension, bannissement, retrait d'urgence), avec un exposé des motifs et une voie de
réclamation (règlement (UE) 2022/2065, art. 17 et 20). Une Collection suspendue par la modération sort de la vente et du
catalogue, mais ses Exemplaires restent consultables par les Membres Détenteurs tant que les Contenus eux-mêmes ne sont pas
retirés (*la route des images ne filtre que `hiddenAt`*) ; une Collection sous retrait d'urgence disparaît pour tous.
[À DÉCIDER] Consultation des Exemplaires d'une Collection suspendue : à garder ou à couper ?

9.5 **Retrait de l'autorisation de Combat.** Le Créateur la retire à tout moment depuis le studio (article 4.5), sans
formalité ni indemnité.

9.6 **Retrait des Échanges.** Voir l'avenant « Échanges ».

## Article 10. Modération

Toute Collection et toute photo ajoutée à une Collection en ligne sont relues par un modérateur avant d'être proposées aux
membres. OnlyCase peut refuser une Collection en indiquant le motif. Le Créateur accepte la politique de contenu, qui fait
partie du présent contrat.

## Article 11. Durée du contrat et résiliation

Le contrat prend effet à son acceptation et dure tant que le Créateur détient un compte créateur, sous réserve des
articles 5.2, 7.3 et 9.3 qui survivent. Chaque partie peut le résilier à tout moment ; la résiliation emporte la fin de la
mise en vente (5.1). OnlyCase peut le résilier sans préavis en cas de manquement grave (article 3, politique de contenu).
[AVOCAT] Préavis en cas de résiliation par OnlyCase sans faute (règlement (UE) 2019/1150 « P2B » si le Créateur est un
professionnel : 30 jours).

## Article 12. Données personnelles

OnlyCase traite les données du Créateur et des personnes représentées conformément à sa politique de confidentialité
(fiches T4, T5, T6 du registre). [AVOCAT] Le Créateur est-il responsable de traitement distinct pour les autorisations qu'il
recueille (et OnlyCase destinataire), ou responsable conjoint (art. 26) ?

## Article 13. Droit applicable, langue, litiges

Droit français. Le contrat est rédigé en français ; ses traductions sont fournies pour commodité. Tribunaux compétents :
[AVOCAT] (consommateur ou professionnel selon le statut du Créateur ; médiation P2B si professionnel).

Fait en ligne, le [DATE], par acceptation électronique horodatée (version [VERSION] du contrat).
