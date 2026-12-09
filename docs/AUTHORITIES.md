# Autorités : retrait d'urgence, gels, réquisitions, PHAROS

Code : [`src/server/legal.ts`](../src/server/legal.ts) (et `legal-hold.ts`), miroir Rust
[`rust/crates/moderation/src/legal.rs`](../rust/crates/moderation/src/legal.rs). Interface : Modération → onglet
**Autorités**. Point de la feuille de route : `docs/LEGAL_TODO.md`, « Retrait immédiat et gestion des réquisitions des
autorités ».

## Qui a accès

| Quoi | Qui |
|---|---|
| Retrait d'urgence, envoi d'un exposé des motifs retenu | tout modérateur (`requireAdmin`) |
| Levée d'un retrait, registre des réquisitions, pièces jointes, export pour une autorité, gels | le **super admin** seul (`SUPER_ADMIN_EMAIL`, `requisitionAccess` dans `super-admin.ts`) |

`SUPER_ADMIN_EMAIL` est **obligatoire en production** (`.env.example`, `/srv/onlycase/.env` lu par `deploy/systemd/onlycase@.service`) : sans lui, en
production, personne n'accède au registre, aux gels ni aux exports, et la page le dit (des comptes ADMIN de démo au mot de
passe connu peuvent exister). Hors production seulement, tout `ADMIN` y accède, avec un avertissement. Toute ouverture d'une réquisition, tout téléchargement d'une pièce et tout export s'inscrit au journal de
modération (`VIEW_REQUISITION`, `VIEW_REQUISITION_FILE`, `EXPORT_REQUISITION`).

## Retrait d'urgence

Pour un contenu pédopornographique ou sur injonction d'une autorité (inscrite d'abord au registre). Cible : une photo, une
collection ou un compte. Dans une seule transaction :

- **photo** : masquée (`hiddenAt`) ;
- **collection** : suspendue, marquée `takenDownAt`, toutes ses photos masquées ;
- **compte** : banni (sessions et jetons révoqués, échanges clos, profil créateur et cas coupés), marqué `takenDownAt`,
  toutes ses collections retirées comme ci-dessus ;
- **gels** : le contenu lui-même, les données de connexion de la personne concernée, et tout son compte pour un contenu
  pédopornographique ;
- **journal** : `EMERGENCY_TAKEDOWN` (plus `HIDE_PHOTO`, `SUSPEND_SERIES`, `BAN_USER`, `PLACE_HOLD`) ;
- **exposé des motifs** (DSA art. 17) envoyé tout de suite, **sauf** si l'autorité exige la confidentialité : on note
  alors qui l'exige et pourquoi, et une date ou une condition. Rien n'est envoyé automatiquement : à la date (la ligne
  passe en jaune), vérifier auprès de l'autorité, puis « Envoyer l'exposé des motifs ».

Ce qui ne montre plus le contenu, pour personne sauf les modérateurs (créateur compris) : Explorer, recherche, Top
créateurs, pages créateurs et pages de cas (et leurs stats), favoris, collections des membres, échanges (pas d'URL de
média), route des images et des aperçus (photo masquée), couverture (image neutre), MCP (mêmes services), exports RGPD des
autres membres et historique (titre remplacé par `[removed]`), conversations avec un compte retiré.

Rien ne remet le contenu en ligne tant que le retrait est actif : « Rétablir » une photo ou une collection, « Lever le
ban », classer les signalements d'une photo masquée, et une **réclamation** (DSA art. 20) qui donnerait raison au membre
sont refusés ou sans effet. La levée du retrait (super admin) ne réaffiche rien d'elle-même : on rétablit à la main après
examen. Les gels restent jusqu'à leur propre levée.

## Gels judiciaires (`LegalHold`)

Un gel porte sur un compte (`USER` : toutes ses données), ses données de connexion (`CONNECTION_LOGS`), une adresse e-mail
(`EMAIL`, avec ou sans compte), une photo, une collection, un message ou une conversation. Posé automatiquement par une
réquisition (les comptes visés) et par un retrait d'urgence, ou à la main. Tant qu'il est actif :

- **purge de conservation** : rien de ce qu'il couvre n'est supprimé, quelle que soit la durée (voir
  [`RETENTION.md`](RETENTION.md)) ;
- **suppression de compte** : le compte est fermé tout de suite (plus de connexion possible), mais l'effacement des données
  gelées est **reporté**, avec exactement le prédicat de la purge (`src/server/hold-sql.ts`) : une conversation ou un
  message couvert par un gel, quelle que soit la partie gelée, reste, et l'identité de son auteur aussi ; si ses données de
  connexion, ses photos ou ses collections sont gelées, son identité (adresse, pseudo, @ et nom de créateur, vérifications
  d'identité chez le prestataire) reste ; le reste est effacé. Le membre est informé du report (RGPD art. 17-3-b et e), sauf si
  un gel vient d'une réquisition ou d'un retrait **confidentiel** : il voit alors le message ordinaire de fermeture, et le
  journal note pourquoi. L'effacement se termine de lui-même à la levée du gel (`completeDeferredErasures`, aussi lancé chaque
  jour). Journal : `DEFER_ERASURE`, puis `COMPLETE_ERASURE` ;
- **réclamations** : une décision annulée ne rétablit rien de ce qui est gelé ;
- **studio et modération** : une collection sous retrait d'urgence est figée (aucune modification, ajout, soumission ni
  suppression par le créateur, aucune approbation de la collection ou d'une photo ajoutée) tant que le retrait tient ;
- **suppressions manuelles** : un créateur ne peut pas supprimer une photo ou une collection gelée (message neutre), un
  modérateur ne peut pas supprimer un message gelé ni refuser (supprimer) une photo gelée.

## Registre des réquisitions

Autorité, référence, date de réception, objet, données visées, comptes visés (gelés), conversations visées (gelées),
données demandées, échéance,
confidentialité, réponse (texte, date), statut. Pièces jointes : PDF, JPEG ou PNG, 20 Mo, 20 par réquisition, gardées
octet pour octet (preuve) avec leur SHA-256, dans le stockage privé (`legal/…`, hors `public/`), jamais servies autrement
qu'en téléchargement au super admin.

## Export pour une autorité

« Exporter les données » produit **un seul fichier JSON** horodaté
(`requisition-<référence>-<AAAAMMJJTHHMMSSZ>.json`, format `onlycase-requisition-export/1`) :

- la réquisition (autorité, référence, date, objet, données visées et demandées) ;
- pour chaque compte visé : **identité** (e-mail, pseudo, rôle, dates de création, de vérification, de ban, de suppression ;
  pour un créateur : @, nom affiché, statut KYC et fournisseur, **jamais les pièces d'identité** qui restent chez le
  prestataire) ;
- selon la demande : **données de connexion** LCEN (date, IP, navigateur, méthode, résultat), **achats**, **ouvertures**,
  **messages** (seulement les conversations visées par la réquisition ; toutes celles des comptes seulement si « tous les
  messages » est explicitement demandé ; le choix est écrit dans le paquet, `requisition.messages`), **modération** (journal, exposés des motifs, signalements de messages,
  notifications DSA) ;
- les retraits d'urgence liés.

Son SHA-256 (aussi dans l'en-tête `X-Content-SHA256`), sa taille et l'heure sont inscrits au registre (`RequisitionExport`)
et au journal. Remettre le fichier par le canal demandé par l'autorité, en lui indiquant l'empreinte.

**Sauvegardes** : les pièces jointes sont dans `STORAGE_DIR/legal/`, donc dans les sauvegardes des médias. Ces sauvegardes
doivent être chiffrées et d'accès aussi restreint que le registre ; une pièce supprimée reste dans les sauvegardes jusqu'à
leur rotation.

## PHAROS : quand et comment signaler

**Aucun signalement automatique.** Une personne décide et signale à la main sur
[internet-signalement.gouv.fr](https://www.internet-signalement.gouv.fr).

1. **Quand** : tout contenu pédopornographique, et tout contenu manifestement illicite et grave (terrorisme, incitation à
   la haine ou à la violence, traite des êtres humains), dès qu'il est constaté (signalement, notification DSA, modération).
2. **D'abord** : retrait d'urgence, motif « Contenu pédopornographique ». Le contenu disparaît et ses preuves sont gelées.
3. **Puis** : signaler sur internet-signalement.gouv.fr en donnant l'adresse du contenu, sa nature, la date, le compte qui
   l'a publié (identifiant, pseudo). **Ne jamais télécharger, copier ni transférer soi-même les images**, pas même aux
   autorités : elles les demanderont par réquisition.
4. **Conserver** : l'accusé de réception de PHAROS (l'inscrire au registre comme une réquisition de l'autorité « PHAROS »,
   fichier joint), le retrait et ses gels. Ne pas les lever sans l'accord des autorités.
5. Si l'autorité demande ensuite des données : nouvelle réquisition au registre, export, réponse.

La détection automatique (hash matching) reste à faire : `LEGAL_TODO.md`, ligne « Détection de contenus pédocriminels »,
dépend d'un prestataire.

## À décider

- Durée de conservation du registre, des pièces et de la trace des exports (aucune purge pour l'instant).
- Le message affiché au membre dont l'effacement est reporté peut alerter une personne visée par une enquête
  confidentielle : le garder générique (actuel) ou ne rien dire tant que la réquisition est confidentielle ?
- Les photos retirées restent dans le tirage d'un cas encore en vente (retrait d'une seule photo) : les sortir du tirage
  touche à la vérification d'équité, à trancher.
- Faut-il joindre les médias eux-mêmes à l'export (jamais pour un contenu pédopornographique) ?
