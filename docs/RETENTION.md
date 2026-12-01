# Durées de conservation et purge automatique

Proposition à valider par Hugo (et par l'avocat pour les lignes marquées ⚖️). Chaque durée se change à un seul endroit :
`RETENTION_DAYS` dans [`src/lib/retention.ts`](../src/lib/retention.ts), recopié dans
[`rust/crates/platform/src/retention.rs`](../rust/crates/platform/src/retention.rs) (garder les deux identiques).

## Comment ça marche

- **La purge** ([`src/server/retention.ts`](../src/server/retention.ts), miroir Rust `moderation::retention`) passe sur
  chaque règle du tableau ci-dessous. Elle supprime par lots de 1 000 lignes choisies par clé primaire (aucun verrou long)
  et recommence jusqu'à ce qu'un lot revienne incomplet. Elle est idempotente : une deuxième passe ne trouve rien. Des index
  couvrent les colonnes de date qu'elle parcourt.
- **Écritures concurrentes** : chaque lot est choisi `FOR UPDATE … SKIP LOCKED` et le `DELETE` répète la règle. Une ligne
  qu'une autre transaction modifie est laissée pour la passe suivante, et une ligne verrouillée est revérifiée. Les messages
  verrouillent aussi leur conversation : une vieille conversation qui reçoit un message ou un signalement pendant la purge
  garde tout.
- **Tous les jours** (et une fois au démarrage), depuis `src/instrumentation.ts` et les tâches du serveur Rust
  (`server::jobs`, coupées par `JOBS=0`). Plusieurs instances peuvent la lancer en même temps.
- **Flag `retentionPurge`, coupé par défaut.** Tant qu'il est coupé, la passe du jour est **à blanc** : elle compte, table
  par table, ce qu'elle supprimerait et l'écrit dans les logs (`[retention] dry run, would delete: Session 3 · …`), sans
  rien supprimer. Activé (Modération → Fonctionnalités), elle supprime.
- **À la main** :
  - `npm run retention:purge -- --dry-run` : affiche les comptes par table, ne supprime rien (avec ou sans flag) ;
  - `npm run retention:purge` : supprime, seulement si le flag est activé (sinon refuse et ne fait rien) ;
  - `npm run retention:purge -- --force` : supprime même flag coupé, pour un nettoyage ponctuel décidé à la main.
- **Trace** : chaque passe écrit son résumé dans les logs ; une vraie passe qui a supprimé quelque chose ajoute une entrée
  `RETENTION_PURGE` au journal de modération (auteur « system », comptes par table en note).
- **Gel judiciaire (prime sur toutes les durées)** : une donnée sous gel actif (table `LegalHold`, posé par une réquisition
  ou un retrait d'urgence, voir [`AUTHORITIES.md`](AUTHORITIES.md)) n'est **jamais** supprimée par la purge, quelle que soit
  sa durée. Chaque règle dit quels gels couvrent ses lignes (`heldBy` : le compte, son adresse, ses données de connexion, la
  photo, la collection, le message, la conversation…) et `withHolds` ajoute l'exclusion à toutes les règles au même endroit
  (purge, passe à blanc, KYC ; même SQL en Rust). Un gel levé rend la donnée purgeable à la passe suivante. Les tests posent
  un gel sur tout et vérifient, règle par règle, que rien n'est supprimé, puis que tout part une fois les gels levés.
  Une suppression de compte demandée pendant un gel ferme le compte tout de suite mais **reporte l'effacement** des données
  gelées (RGPD art. 17-3-b et e) ; il se fait de lui-même à la levée du gel (et chaque jour, avant la purge).
- **Jamais touchés** : factures et compteur de factures, achats, ouvertures (`Opening`, trigger append-only), registre des
  éclats, comptes (`User`, pseudonymisés à la suppression). Une ligne encore utilisée est exclue par sa règle (voir la
  colonne « Épargné »). Les tests vérifient qu'aucune règle ne vise ces tables.

## Le tableau

| Données (table) | Durée proposée | Compté à partir de | Épargné | Raison |
|---|---|---|---|---|
| Sessions de connexion (`Session`) | 7 jours | l'expiration (session de 30 jours) | — | Une session expirée ne sert plus ; quelques jours de marge pour enquêter sur un incident récent (minimisation, RGPD art. 5-1-e) |
| Jetons d'API MCP (`ApiToken`) | 7 jours | l'expiration | — | Idem |
| Liens par e-mail : vérification, mot de passe oublié (`EmailToken`) | 7 jours | l'expiration ou l'utilisation | — | Idem ; le lien n'est plus valable |
| Limiteur de débit (`RateLimitHit`) | 2 jours | la tentative | — | Aucune limite ne regarde plus d'un jour en arrière ; déjà purgé au fil de l'eau |
| Journal des e-mails (`EmailLog`) | 180 jours | l'envoi | — | Support : vérifier qui a reçu quoi (déjà `EMAIL_LOG_DAYS`) ; le contenu n'est jamais gardé |
| **Journal de connexion** (`ConnectionLog`) ⚖️ | **1 an** | la tentative | — | **LCEN art. 6-II, décret n° 2021-1362** (données de connexion : 1 an) ; sécurité des comptes. Gardé même après la suppression du compte (RGPD art. 17-3-b) |
| Graines serveur révélées jamais utilisées (`ServerSeed`) | 30 jours | la révélation | toute graine derrière une ouverture | Sans ouverture, une graine ne prouve rien ; les autres prouvent l'équité des tirages et restent autant que les ouvertures |
| Vérifications d'identité non abouties (`KycSession` en attente, refusée, expirée) | 90 jours | la dernière mise à jour | les sessions APPROVED (preuve du KYC tant que le créateur existe) | Minimisation. La session est d'abord effacée chez le fournisseur ; la ligne n'est supprimée qu'après sa confirmation. Un échec garde la ligne, il est compté dans le résumé (« KycSession erasure failed 1 ») et retenté à la passe suivante |
| Demandes d'accès bêta tranchées sans compte (`AccessRequest` acceptée ou refusée) | 1 an | la décision | demande en attente (jamais purgée tant qu'elle n'est pas tranchée), demande devenue compte, invitation encore valable | Prénom, nom, e-mail d'une personne qui n'est pas devenue membre : plus de raison de les garder ; 1 an pour répondre à une contestation. **À noter** : supprimer une demande refusée libère l'adresse, qui peut alors refaire une demande (aujourd'hui, une adresse refusée ne peut pas redemander). À Hugo de dire si c'est voulu |
| Messages privés (`Message`, puis `Conversation`) ⚖️ | 3 ans sans message | le dernier message de la conversation | conversation visée par un signalement (ouvert ou traité) | Recommandation CNIL (3 ans d'inactivité) ; les messages d'un compte supprimé partent déjà avec lui |
| Signalements traités : photo, collection, message (`Report`, `SeriesReport`, `MessageReport`, avec la copie du message) ⚖️ | 1 an | la décision | signalements ouverts | Preuve de la modération (DSA) le temps d'une contestation ; même horizon que les données de connexion |
| DSA : notifications de contenu illicite tranchées (`Notice`, avec nom et e-mail de l'auteur et la copie d'un message signalé), réclamations internes tranchées (`Complaint`), exposés des motifs envoyés (`Statement`) ⚖️ | 1 an | la décision (notification, réclamation), l'envoi (exposé des motifs) | notification ouverte ; notification ou exposé des motifs visé par une réclamation ouverte | Alignée sur les signalements : preuve de la modération pendant le délai de réclamation de 6 mois (DSA art. 20) et son traitement. La décision elle-même reste au journal de modération (5 ans) |
| Signalements de message traités pour **mineur** ou **menace** (`MessageReport` MINOR, THREAT, avec la copie du message ; la conversation et ses messages restent tant que le signalement existe) ⚖️ | 5 ans | la décision | signalements ouverts | Preuve d'une infraction possible : gardée aussi longtemps que le journal de modération (prescription civile de 5 ans), plutôt que sans limite, pour ne pas conserver indéfiniment des messages privés |
| Retours bêta résolus (`Feedback`) | 2 ans | la résolution | retour récompensé de points bêta, retours ouverts | Le temps de la bêta et de son concours ; le score reste (les points ne pointent pas vers le retour) |
| Fichiers joints aux demandes de fonctionnalités closes (`FeatureRequestAttachment` + fichier) | 1 an | la livraison ou le refus | demandes encore en cours ; la demande elle-même reste | Les zips et captures peuvent contenir des données personnelles ; plus utiles une fois la demande close |
| Alertes de dépense envoyées (`SpendAlert`) | 1 an | l'envoi | — | Seuls les 7 derniers jours servent (pas de relance) ; 1 an de trace des alertes de jeu responsable |
| Demandes de budget de test traitées (`BudgetRequest`) | 1 an | la décision | demandes en attente | Bêta fermée, argent fictif |
| Journal de modération (`ModerationLog`) ⚖️ | 5 ans | l'action | entrées des réquisitions, retraits d'urgence et gels (`targetType` requisition, takedown, hold) : jamais purgées, elles prouvent ce qui a été demandé, remis et conservé | Preuve en cas de litige : prescription civile de 5 ans (C. civ. art. 2224) |

### Conservé sans purge automatique

| Données | Durée | Raison |
|---|---|---|
| Factures, compteur, achats (`Invoice`, `InvoiceCounter`, `Purchase`, y compris leurs clés d'idempotence) | 10 ans | Code de commerce L.123-22 ; les factures ne contiennent pas de données personnelles (référence client) |
| Ouvertures (`Opening`) et graines qui les ont produites, registre des éclats (`ShardTransaction`) | Durée du service | Journal append-only (trigger) ; preuve de l'équité ; l'utilisateur est pseudonymisé à la suppression du compte |
| Comptes (`User`) et tout ce qui fait le compte (collection, éclats, séries, favoris, parrainage, abonnements, points bêta, échanges) | Durée de vie du compte | Supprimés ou pseudonymisés à la suppression du compte (`src/server/account-deletion.ts`) |
| Annonces aux membres (`Broadcast`) | Durée du service | Texte écrit par l'admin, pas de données personnelles (les envois sont dans `EmailLog`) |
| Registre des réquisitions, pièces jointes, exports, gels et retraits d'urgence (`Requisition`, `RequisitionAttachment`, `RequisitionExport`, `LegalHold`, `Takedown`) ⚖️ | Sans purge pour l'instant | Preuve de ce qui a été demandé et remis aux autorités. Durée à fixer avec l'avocat (voir « À décider ») |

### À décider plus tard

- **Registre des réquisitions** : combien de temps garder une réquisition close, ses pièces et la trace de ses exports
  (5 ans comme le journal ? la prescription de l'action publique ?). Aucune règle de purge tant que ce n'est pas tranché.

- **Comptes inactifs** (aucune connexion depuis 3 ans) et **comptes jamais vérifiés** : la CNIL recommande de les
  supprimer ; ça touche aux achats et aux tirages, donc à traiter à part (pseudonymisation comme une suppression).
- **Données d'identification des membres après la fermeture du compte** : le décret n° 2021-1362 demande aussi de garder
  1 an (voire 5 ans pour certaines) les informations fournies à l'inscription. Aujourd'hui la suppression du compte efface
  l'adresse e-mail tout de suite ; le journal de connexion ne garde que l'identifiant du compte pseudonymisé. À trancher
  avec l'avocat (garder l'e-mail haché ou chiffré pendant 1 an ?).
- La politique de confidentialité (FR et EN) reprend chacune de ces durées : à changer en même temps que `RETENTION_DAYS`.
- **Mise en production** : la politique annonce une suppression automatique, qui n'a lieu qu'avec le flag `retentionPurge`
  activé. Il faut donc l'activer en prod quand ce changement est livré (décision de Hugo).
