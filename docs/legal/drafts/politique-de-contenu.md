# Politique de contenu d'OnlyCase (brouillon)

> **BROUILLON, à faire relire par un avocat. Ce n'est pas un avis juridique.** Rédigé le 9 décembre 2026 à partir du code
> de `main` (dcaba5c). Chaque règle renvoie au code qui l'applique déjà, ou dit qu'aucun code ne l'applique encore.
> Marqueurs : **[AVOCAT]** question juridique à trancher, **[À DÉCIDER]** choix de Hugo (produit ou organisation),
> **[À COMPLÉTER]** identité de la société, qui n'existe pas encore.
>
> Ligne du LEGAL_TODO : « Rédiger la politique de contenu (autorisé / interdit) » (phase 0).
> Textes liés : conditions créateurs et page « Signaler un contenu » (`src/app/[lang]/legal/content.fr-b.tsx`), CGU art. 5
> et 6 (`content.fr-a.tsx`), [`AUTHORITIES.md`](../../AUTHORITIES.md), [`MODEL_RELEASES.md`](../../MODEL_RELEASES.md),
> [`contrat-cession-droits.md`](contrat-cession-droits.md).

---

## Partie A : texte destiné aux créateurs et aux membres

### 1. À qui s'applique cette politique

Elle s'applique à tout ce qui est publié ou écrit sur OnlyCase :

- les **photos et vidéos** d'une collection (formats acceptés : images réencodées en WebP, vidéos MP4/WebM ; 12 Mo par image,
  50 Mo par vidéo, `src/server/storage.ts`, `MAX_UPLOAD_BYTES`, `MAX_VIDEO_BYTES`) ;
- l'**image de couverture** d'une collection et les **aperçus** (photo marquée « aperçu » par le créateur, montrée en basse
  résolution, moitié inférieure floutée, à tout membre connecté, `src/app/api/photos/[id]/preview/route.ts`) ;
- les **textes** : titre et description d'une collection, titre de chaque photo, nom des raretés, nom des cases, nom affiché,
  @ et biographie du créateur, pseudo des membres ;
- les **messages privés** entre un membre et un créateur (2 000 caractères au plus, `src/server/messages.ts`) ;
- les retours bêta, demandes de fonctionnalités et leurs commentaires, pièces jointes comprises.

Elle complète les CGU et les conditions créateurs. En cas de contradiction, la règle la plus protectrice pour les personnes
représentées s'applique.

### 2. Ce qui est autorisé

- Des photos et vidéos **de personnes majeures**, **toutes consentantes** à la prise de vue, à la publication sur OnlyCase
  et à la vente sous forme de tirages aléatoires, publiées par un créateur dont l'identité et la majorité ont été vérifiées.
- Des contenus à caractère érotique ou sexuel entre adultes consentants, **dans les limites fixées par la loi et par la
  présente politique**.

  **[AVOCAT] Pornographique ou érotique ?** La qualification change le régime de vérification d'âge : un service qui
  diffuse des contenus pornographiques relève de l'article 10 de la loi n° 2004-575 (LCEN) modifié par la loi SREN du
  21 mai 2024 et du référentiel Arcom (vérification d'âge « double anonymat », sanctions de l'Arcom), tandis qu'un contenu
  seulement érotique laisse plus de latitude. Le code ne fait aucune différence aujourd'hui : il n'existe ni catégorie
  « explicite / non explicite » sur une collection, ni règle de modération qui sépare les deux. Le LEGAL_TODO note
  d'ailleurs que la nature réelle des photos n'a jamais été examinée (« Points non vérifiés »). Trois options à soumettre :
  1. tout traiter comme pornographique (régime SREN complet, option la plus sûre, retenue par défaut dans ce brouillon) ;
  2. n'admettre que l'érotisme (nudité sans acte sexuel explicite, par exemple) et refuser à la modération tout contenu
     pornographique : il faut alors une définition opérationnelle que les modérateurs peuvent appliquer photo par photo ;
  3. deux catégories, avec un accès plus strict à la catégorie explicite : non codé.

- Une **couverture** non explicite : elle est montrée à tous les membres connectés (`/api/series/{slug}/cover` exige une
  session) et les conditions créateurs la disent publique. Même règle pour les aperçus floutés.
  [À DÉCIDER] Définir « non explicite » pour la couverture (pas d'organes génitaux, pas d'acte sexuel, nudité partielle ?).

### 3. Ce qui est interdit

Interdit, quelle que soit la qualification retenue au point 2, et retiré dès qu'il est constaté :

**3.1 Mineurs**
- Toute représentation d'une personne de moins de 18 ans, même habillée, même dans une collection non sexuelle.
- **Tout ce qui suggère un mineur** même quand la personne est majeure : uniforme scolaire, accessoires ou mises en scène
  infantiles, mention d'âge ou de classe, titres ou descriptions évoquant l'enfance ou l'adolescence (« petite », « lycéenne »,
  « première fois à 16 ans »…), apparence volontairement juvénile mise en avant. Article 227-23 du Code pénal (images
  pédopornographiques, y compris d'une personne dont l'aspect physique est celui d'un mineur, sauf preuve qu'elle avait
  18 ans). [AVOCAT] Valider la liste d'exemples et la formulation « apparence volontairement juvénile ».
- Les dessins, rendus 3D et images générées ou modifiées par IA représentant un mineur sont interdits au même titre.

**3.2 Consentement**
- Toute photo d'une personne qui n'a pas consenti, par écrit, à la prise de vue, à la publication et à la vente sur OnlyCase.
- Les **contenus intimes diffusés sans consentement** (« revenge porn », art. 226-2-1 C. pén.), y compris d'un ex-partenaire,
  et les images prises à l'insu de la personne (voyeurisme, art. 226-3-1 C. pén.), dans un lieu privé (art. 226-1).
- Les **hypertrucages** (deepfakes) et montages représentant une personne réelle sans son consentement (art. 226-8 et
  226-8-1 C. pén., issus de la loi SREN).
- Une personne qui retire son accord : ses photos sont retirées (voir point 6.6).

**3.3 Violence et contenus illicites**
- Violence réelle, actes sexuels non consentis ou simulés comme tels, torture, sang, mutilation.
- Zoophilie, nécrophilie, inceste (y compris mis en scène ou évoqué dans un titre).
- Contenus incitant à la haine ou à la violence, à caractère terroriste ou faisant l'apologie de crimes.
- Substances illicites mises en avant, armes réelles utilisées de façon menaçante.
- [À DÉCIDER] Pratiques entre adultes consentants à exclure malgré tout par prudence commerciale (exigences probables du
  prestataire de paiement adulte : par exemple BDSM avec marques visibles, fluides, hypnose, « non-consentement simulé »).
  Les règles des PSP adultes sont souvent plus strictes que la loi ; à reprendre dès qu'un PSP est choisi.

**3.4 Droits des tiers**
- Une photo dont le créateur n'est pas l'auteur ou n'a pas les droits (photographe, studio, autre plateforme).
- L'image d'une personne identifiable qui n'a pas consenti, même en arrière-plan.
- Marques, logos, œuvres protégées mis en avant sans autorisation.
- L'usurpation de l'identité d'une autre personne (créateur qui se fait passer pour une autre personne ou une célébrité).

**3.5 Prostitution et sollicitation**
- Proposer, demander ou organiser une rencontre tarifée, un service sexuel en personne ou un « contenu personnalisé » payé
  hors plateforme. Les messages signalés pour « sollicitation sexuelle » (`MessageReportReason.SEXUAL_SOLICITATION`) sont
  traités par les modérateurs. [AVOCAT] Risque de qualification de proxénétisme (art. 225-5 et s. C. pén.) pour la plateforme
  si elle laisse ces échanges : faut-il interdire toute coordonnée de contact externe dans les messages ?

**3.6 Fraude et contournement**
- Vendre, acheter ou échanger des photos contre de l'argent ou toute autre contrepartie, sur ou hors OnlyCase (les échanges
  sont photos contre photos, jamais d'argent ni d'éclats : `src/server/trades.ts`).
- Redistribuer, capturer ou republier ailleurs une photo obtenue sur OnlyCase (CGU art. 6).
- Faux comptes, comptes multiples pour le parrainage, contournement de la vérification d'âge ou de l'auto-exclusion.

### 4. Règles pour les textes (titres, descriptions, biographies, messages)

Tout ce qui est interdit en image est interdit en texte. En plus :

- **Titres et descriptions** : pas de vocabulaire évoquant un mineur (point 3.1), pas de nom réel d'une personne représentée
  sans son accord, pas de coordonnées (téléphone, e-mail, réseaux sociaux, liens de paiement), pas de promesse trompeuse sur
  le contenu d'une case (le tirage est aléatoire et ses probabilités sont publiques).
- **Messages privés** : pas de harcèlement, menace, insulte, pas de pression pour obtenir un contenu, pas de sollicitation
  (point 3.5), pas de spam ni de lien vers une autre plateforme pour y vendre des photos. Les motifs de signalement codés sont
  exactement : harcèlement, sollicitation sexuelle, menace, spam, mineur, autre (`src/server/message-safety.ts`,
  `MESSAGE_REPORT_REASONS`).
- **Pseudo et @** : pas de nom d'une autre personne, pas de référence à un âge mineur, pas d'injure.
- Chacun peut **bloquer** son interlocuteur : plus personne ne peut écrire dans la conversation, et la personne bloquée n'est
  pas informée de qui a bloqué (`UserBlock`, `blockStateFor`).

### 5. Ce que le créateur garantit avant de publier

- Son identité et sa majorité sont vérifiées par notre prestataire (Didit, pièce d'identité, selfie, âge ≥ 18 exigé par
  `diditOutcome` dans `src/server/kyc-didit.ts`). La vérification est exigée tant que le réglage `kycVerification` est actif
  (`src/server/creator.ts`, `publishSeries`). [À DÉCIDER] En bêta, ce réglage est coupé en production : aucune collection ne
  doit être ouverte au public avant qu'il soit rallumé.
- Il certifie détenir les droits et le consentement de chaque personne représentée (case obligatoire,
  `Series.rightsAttestedAt`). Avec le réglage `modelReleases` (coupé par défaut), il liste chaque personne (nom ou pseudo,
  majeure, accord écrit) à chaque soumission et à chaque photo ajoutée, et peut déposer l'autorisation signée, chiffrée dès
  réception (docs/MODEL_RELEASES.md).
- [À DÉCIDER] Rendre obligatoire (et non facultatif) le dépôt de l'autorisation signée et la vérification d'identité de
  chaque personne représentée (option c de MODEL_RELEASES.md) : c'est la mesure la plus protectrice, pas encore codée.

### 6. Ce que font les modérateurs

**6.1 Relecture humaine avant toute publication.** Une collection soumise passe en `IN_REVIEW` et n'est visible que de son
créateur et des modérateurs (`src/server/creator.ts`, `publishSeries` ; audit d'autorisation PR #75). Un modérateur
l'approuve (elle passe en vente, `approveSeries`) ou la renvoie en brouillon avec un motif montré au créateur
(`rejectSeries`). Une photo ajoutée à une collection déjà en ligne reste invisible et hors tirage (`Photo.pendingAt`) jusqu'à
ce qu'un modérateur l'approuve ou la refuse (`approvePhoto`, `rejectPhoto`). Aucune décision n'est prise par un moyen
automatisé, à une exception près (6.2).

**6.2 Signalements des membres.**
- Une **photo** peut être signalée par un membre qui la possède (motifs : personne qui semble mineure, diffusée sans
  consentement, contrefaçon, contenu illicite, autre ; `src/server/moderation.ts`, `reportPhoto`). Un signalement pour
  mineur, absence de consentement ou contenu illicite **masque la photo aussitôt**, en attendant la décision ; pour les autres
  motifs, elle est masquée à partir de **3 signalements ouverts** (`AUTO_HIDE_THRESHOLD`). C'est le seul effet automatique.
- Une **collection** peut être signalée par tout membre qui la voit ; elle n'est jamais retirée automatiquement
  (`reportSeries`).
- Un **message** peut être signalé par son destinataire ; une copie du message est gardée comme preuve
  (`MessageReport.bodySnapshot`). Le modérateur qui ouvre la conversation est journalisé (`VIEW_CONVERSATION`).
- Limite : 10 signalements de photos ou de collections par heure et par membre (`rateLimit("report:…")`).

**6.3 Notifications DSA (réglage `dsa`, coupé par défaut).** Toute personne, avec ou sans compte, peut notifier un contenu
illicite sur `/dsa` (art. 16 du règlement (UE) 2022/2065) : catégories pédopornographie, contenu intime non consenti, haine ou
violence, terrorisme, propriété intellectuelle, vie privée, arnaque, autre illicite (`NoticeReason`). La personne visée
reçoit un exposé des motifs (art. 17, table `Statement`) et peut former une réclamation interne pendant 6 mois (art. 20,
table `Complaint`). Détail dans le LEGAL_TODO, phase 4.

**6.4 Décisions possibles** (`decideOnPhoto`, `decideOnSeries`, `banUserTx`) :

| Décision | Effet dans le code |
|---|---|
| Classer | Les signalements sont classés ; une photo masquée automatiquement réapparaît |
| Retirer la photo | `Photo.hiddenAt` : plus servie à personne, ni aux membres qui la possèdent, ni au créateur ; seuls les modérateurs la voient |
| Suspendre la collection | `SUSPENDED` : hors vente, hors catalogue, couverture masquée ; restaurable |
| Bannir le compte | Sessions et jetons révoqués, échanges en cours clos, profil créateur coupé, cases hors vente, collections suspendues |
| Retrait d'urgence | Photo, collection ou compte masqué partout en une transaction, preuves gelées (6.5) |

Chaque action est inscrite au journal de modération (`ModerationLog`, conservé 5 ans ; 1 an pour les signalements traités,
5 ans pour un message signalé pour mineur ou menace, docs/RETENTION.md).

**6.5 Retrait d'urgence, autorités et PHAROS.** Pour un contenu pédopornographique ou sur injonction d'une autorité, tout
modérateur peut retirer une photo, une collection ou un compte d'un coup ; les données utiles sont gelées (`LegalHold`) et ne
sont plus purgées ni effacées, même si le compte est supprimé. Un contenu pédopornographique ou manifestement illicite et
grave est signalé **à la main** sur internet-signalement.gouv.fr (PHAROS) ; les modérateurs ne téléchargent ni ne
transfèrent jamais eux-mêmes les images (docs/AUTHORITIES.md). Registre des réquisitions et exports réservés au super admin.

**6.6 Retrait à la demande d'une personne représentée.** Une personne qui se reconnaît, qui n'a pas consenti ou qui retire
son accord écrit à l'adresse de signalement (page « Signaler un contenu ») ou utilise `/dsa`. La demande est traitée en
priorité ; la photo est masquée pendant l'examen. Si l'accord manque ou est retiré, les photos sont retirées pour tous
(`hiddenAt`), y compris dans les collections des membres qui les ont déjà tirées. L'attestation et l'autorisation signée
restent conservées 6 ans comme preuve (docs/MODEL_RELEASES.md). [À DÉCIDER] Délai cible de traitement (24 h ? 72 h ?) et
sort des membres qui ont payé un tirage de cette photo (voir le contrat de cession, section 8).

### 7. Sanctions

Selon la gravité, et sans préjudice d'un signalement aux autorités :

1. retrait du contenu (photo masquée, message supprimé) ;
2. suspension de la collection ;
3. bannissement du compte, sans remboursement des éclats ni des crédits ; les sommes dues au créateur pour des ventes
   antérieures restent dues sauf si le contenu vendu était illicite ([AVOCAT] retenue ou compensation des sommes dues) ;
4. pour un contenu impliquant un mineur ou un contenu intime non consenti : retrait d'urgence, gel des preuves, signalement
   PHAROS, bannissement définitif.

[À DÉCIDER] Le code ne connaît ni **avertissement**, ni **suspension temporaire**, ni restriction limitée (par exemple
interdire seulement la messagerie ou les échanges) : seuls le retrait, la suspension et le bannissement existent. Le DSA
(art. 23) demande en outre de suspendre, après avertissement, les comptes qui publient fréquemment des contenus manifestement
illicites et les auteurs de signalements manifestement infondés : non codé (LEGAL_TODO, phase 4).

Toute décision est motivée (exposé des motifs, réglage `dsa`) et peut être contestée (réclamation interne, puis organe de
règlement extrajudiciaire agréé, puis tribunaux).

### 8. Ce qui manque encore pour appliquer cette politique

- **Détection automatique de contenus pédocriminels** (hash matching, par exemple PhotoDNA ou équivalent) : non codée,
  dépend d'un prestataire (LEGAL_TODO, phase 1). [À DÉCIDER] Prestataire et calendrier ; tant qu'il n'y en a pas, chaque
  photo est vue par un humain avant publication (6.1), ce qui est la mesure principale.
- Une photo retirée d'une collection encore en vente **reste dans le tirage** (`src/server/draw.ts` ne filtre pas
  `hiddenAt`) : un membre peut tirer une photo qu'il ne pourra pas voir. [À DÉCIDER] Sortir les photos retirées du tirage
  (touche à la vérification d'équité, docs/AUTHORITIES.md « À décider ») ou suspendre la collection entière à chaque retrait.
- Guide interne des modérateurs (exemples, cas limites, délais) : à écrire une fois les choix ci-dessus faits.

---

## Partie B : notes pour l'avocat

1. **[AVOCAT]** Qualification pornographique / érotique (point 2) et conséquences : vérification d'âge SREN/Arcom sur
   quelles pages (aujourd'hui : mur d'âge déclaratif `ageGate` coupé par défaut, vérification d'âge `ageVerification` sans
   prestataire, désactivée en production pendant la bêta).
2. **[AVOCAT]** Statut d'éditeur ou d'hébergeur : la relecture humaine de chaque collection avant publication (6.1) peut
   faire pencher vers la qualification d'éditeur (responsabilité directe), contrairement à un hébergeur LCEN art. 6-I-2.
   C'est pourtant la meilleure protection contre les contenus illicites. À arbitrer.
3. **[AVOCAT]** Formulation des interdits suggérant un mineur (3.1) et des hypertrucages (3.2).
4. **[AVOCAT]** Messages et risque de proxénétisme (3.5).
5. **[AVOCAT]** Retenue des sommes dues à un créateur banni (7).
6. **[AVOCAT]** Cette politique doit-elle être acceptée comme document contractuel (annexe des CGU et des conditions
   créateurs, avec relèvement de `TERMS_VERSIONS`) ou seulement publiée ? Proposition : annexe des conditions créateurs,
   simple renvoi dans les CGU.
