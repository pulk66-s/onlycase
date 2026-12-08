# Questions pour l'avocat – OnlyCase

> Toutes les questions juridiques ouvertes sur OnlyCase, regroupées le 8 décembre 2026. Ce document sert de base à la
> consultation : chaque question donne le contexte, ce qui est déjà prêt et ce qu'on fera selon la réponse. Rien ici n'est
> un avis juridique.
>
> Les « Réf. » renvoient aux tâches de suivi internes et aux PR GitHub ; l'avocat peut les ignorer.

**OnlyCase en deux lignes** : plateforme française (bêta fermée) où des créateurs adultes publient des collections de
photos ; les membres achètent des tirages aléatoires (« cases ») qui leur donnent des photos de rareté variable, peuvent
transformer leurs doublons en « éclats » pour fabriquer des cases, et échanger des photos entre eux (sans argent).

Les questions marquées **bloquant** conditionnent l'ouverture au public ou une fonction déjà codée qui attend la réponse.

---

## A. Cadrage (à traiter en premier : les autres réponses en dépendent)

1. **Éditeur ou hébergeur ?** OnlyCase valide chaque collection avant publication (modération humaine) et fixe les
   mécaniques de vente. Est-on hébergeur au sens de la LCEN (art. 6-I-2), éditeur, ou les deux selon les contenus ?
   *Conséquence* : régime de responsabilité, obligations de conservation (section B), DSA. **Bloquant.** Réf. #279.
2. **Contenu pornographique ou érotique ?** Le régime de vérification d'âge (loi SREN 2024, référentiel Arcom) en dépend.
   **Bloquant.** Réf. #280.
3. **Jeu de hasard (art. L.320-1 CSI)** : un tirage payant à l'issue aléatoire, dont le résultat a une valeur (rareté,
   éclats, possibilité d'échange), est-il une loterie prohibée ? **Bloquant.** Éléments qui peuvent alourdir la
   qualification, à apprécier ensemble :
   - les **échanges** entre membres, sans argent sur la plateforme, mais une revente hors plateforme reste possible
     (Réf. #288) ;
   - les **abonnements** à des tirages (Réf. #314) ;
   - les **cases offertes chaque jour** et les objectifs de série (rétention quotidienne, Réf. #315) ;
   - le **parrainage** (incitation à recruter, Réf. #316) ;
   - l'affichage « N photos manquantes » à côté du bouton d'achat (incitation à la complétion, Réf. #317) ;
   - le **combat de cartes** (codé, coupé) : même sans mise, crée-t-il une valeur d'usage qui alourdit la qualification ?
   - les **mini-jeux** à récompense (idée, rien de codé : Réf. #275).
   Pour chacun : acceptable, acceptable avec garde-fous (lesquels), ou à retirer ?
4. **Statut des créateurs** : professionnels ou particuliers ? Qui vend juridiquement, OnlyCase en son nom ou pour le
   compte du créateur ? (conséquences : CGV, informations L.111-7, TVA, DAC7). Réf. #282, PR #39 point 5.
5. **Taille de l'entreprise** : l'exemption des micro et petites entreprises (DSA art. 19 et 29) s'applique-t-elle, et pour
   quelles obligations ? Réf. #324.

## B. Données personnelles et durées de conservation (RGPD, LCEN)

Le tableau complet est dans [`RETENTION.md`](RETENTION.md) ; la purge automatique tourne en production depuis le
4 décembre 2026.

1. **Durées à valider** (lignes ⚖️ du tableau). Sont-elles justes ou faut-il les changer ?

   | Données | Durée proposée | Fondement retenu |
   |---|---|---|
   | Journal de connexion (date, IP, navigateur, méthode, succès), même après suppression du compte | 1 an | LCEN art. 6-II, décret n° 2021-1362 ; RGPD art. 17-3-b |
   | Messages privés | 3 ans après le dernier message | Recommandation CNIL (inactivité) |
   | Signalements traités (photo, collection, message) | 1 an après la décision | Preuve de la modération le temps d'une contestation |
   | Notifications DSA, réclamations, exposés des motifs | 1 an après la décision ou l'envoi | DSA art. 20 (réclamation sous 6 mois) |
   | Signalements de message pour **mineur** ou **menace**, avec la copie du message | 5 ans | Preuve d'une infraction possible ; aligné sur le journal |
   | Journal de modération | 5 ans | Prescription civile (C. civ. art. 2224) |

   Question complémentaire : pour les signalements mineur/menace, faut-il plutôt la prescription de l'action publique
   (plus longue pour certaines infractions sur mineurs) ?
2. **Identité des membres après la fermeture du compte** (décret n° 2021-1362). Aujourd'hui la suppression du compte
   efface tout de suite l'adresse e-mail ; seul le journal de connexion reste (1 an), rattaché à un compte pseudonymisé.
   - Le décret s'applique-t-il à OnlyCase (selon la réponse A.1) ?
   - Si oui, quelles données et combien de temps ? Le décret distingue l'**identité civile** (dont, semble-t-il, l'adresse
     e-mail : 5 ans après la fin du contrat) et les **autres informations** données à l'inscription (identifiant, pseudo :
     1 an). Nous ne collectons ni nom, ni adresse postale, ni téléphone des membres.
   - **Prêt** : conservation de l'e-mail, du pseudo et de l'identifiant Google, **chiffrés**, lisibles seulement sur demande
     d'une autorité (lecture journalisée), puis supprimés. Codé derrière un réglage coupé ; durée réglable en un seul
     endroit (1 an par défaut, 5 ans si vous le confirmez). Il suffit de votre réponse pour l'activer.
     La politique de confidentialité affiche le passage correspondant dès l'activation.
3. **Créateurs** : leur identité est vérifiée par un prestataire (Didit) ; à la suppression du compte, OnlyCase demande
   l'effacement de la vérification. Faut-il au contraire garder l'identité civile du créateur 5 ans (décret n° 2021-1362),
   et qui la garde, nous ou le prestataire ? Les autorisations signées des personnes représentées sont déjà gardées 6 ans
   après le retrait des photos (art. 8 CPP ; C. pén. 226-1, 226-2-1) : durée à confirmer.
4. **Registre des réquisitions** (codé, en attente de fusion : PR #49) : combien de temps garder une réquisition close, ses
   pièces jointes et la trace de ce qui a été remis ? Peut-on joindre les photos ou vidéos visées à un export pour les
   autorités (jamais pour un contenu pédocriminel, qui suit la procédure PHAROS) ? Un gel judiciaire doit-il se lever de
   lui-même à la clôture de la réquisition ?
5. **Historique des échanges** entre membres : aucune purge aujourd'hui. Quelle durée ? (PR #39 point 8.)
6. **Cookie de parrainage `oc_ref`** : déposé sans consentement, présenté comme exempté (strictement nécessaire au service
   demandé). Est-ce tenable ? Réf. #338.
7. **AIPD et DPO** : la plateforme traite des données concernant la vie sexuelle (RGPD art. 9). Une AIPD est-elle
   obligatoire, et faut-il désigner un DPO ou un simple référent ?
8. **Textes de la politique de confidentialité à ajouter** (brouillons à relire) : le prestataire d'identité Didit
   (Réf. #293), les demandes d'accès et retours bêta (Réf. #312), les échanges (pseudo et doubles visibles des autres
   échangeurs, Réf. #311).

## C. DSA et modération

1. **Textes publics du DSA** (en production, coupés) : page `/dsa`, e-mails d'accusé de réception, de décision et
   d'exposé des motifs, clauses proposées par défaut aux modérateurs (Code pénal, CPI…). À relire.
2. **« Moyens automatisés : aucun »** dans les exposés des motifs et le rapport de transparence : en réalité, une photo est
   **masquée automatiquement** dès un signalement grave (mineur, absence de consentement, illicite) ou trois signalements,
   jusqu'à la revue d'un modérateur. Quelle formulation ? Faut-il un exposé des motifs pour ce masquage provisoire ?
   (PR #44.)
3. **Photo retirée seule** d'une collection en vente : elle reste dans le tirage de sa case (preuve de l'équité des
   tirages déjà faits). Acceptable ? (PR #49.)

## D. Textes contractuels (CGU, CGV, conditions créateurs)

Relecture complète des CGU, CGV, politique de confidentialité et conditions créateurs (Réf. #302). Les brouillons sont
dans la PR #39 (non publiée) et dans les tâches citées. Questions précises :

1. **Éclats** (monnaie interne sans valeur monétaire) :
   - sort des éclats d'une collection retirée définitivement : gardés, perdus après un délai, compensés ?
   - sort des éclats d'un compte banni définitivement ; faut-il un préavis avant la fermeture ?
   - modification des règles (valeur d'un doublon, coût de fabrication) : quel préavis ? une baisse demande-t-elle
     l'acceptation des membres ?
2. **Échanges** : clause « sans contrepartie financière, vente hors plateforme interdite, sanction » (Réf. #309) ; seul le
   bannissement existe, faut-il un avertissement ou une restriction aux seuls échanges ? Sort des photos obtenues par une
   vente hors plateforme. Accord des créateurs à ce qu'une photo change de détenteur sans nouvelle vente (droit à
   l'image, rémunération, Réf. #310).
3. **Créateurs** : contrat de cession de droits et d'image (CPI L.131-3) avec procédure de retrait (Réf. #295).
4. **Informations de place de marché** (C. consom. L.111-7) : qui est le vendeur, rôle de la plateforme, classement des
   créateurs ; brouillon de page `/legal/fonctionnement` (Réf. #320).
5. **Abonnements** : clause (reconduction, prix, résiliation, cases non ouvertes, retrait de l'offre par le créateur ;
   Réf. #327).
   - L'information avant reconduction (L.215-1) s'applique-t-elle à des abonnements de 1 à 90 jours résiliables à tout
     moment ? Si oui, un e-mail avant chaque échéance sera ajouté.
   - La résiliation n'est accessible qu'une fois connecté (le compte existe déjà, l'abonnement ne se souscrit que
     connecté) : est-ce conforme au décret sur la résiliation en trois clics ?
6. **Clauses à valider** : service en bêta (Réf. #313), cases offertes (Réf. #330), parrainage (Réf. #332), politique de
   remboursement (Réf. #322).
7. **Langue** : la clause « la version française fait foi, sans préjudice des dispositions impératives du droit de la
   consommation » tient-elle face à un consommateur d'un autre État membre (Rome I art. 6) ? Une modification des textes
   français doit-elle redemander l'acceptation des membres de toutes les langues ?

## E. Hors de ce dossier

- **Espagne** : la version espagnole (coupée) demande un avocat en Espagne (consommation, loot boxes, vérification d'âge,
  tutoiement dans les textes contractuels). Liste dans [`LEGAL_TODO.md`](LEGAL_TODO.md), section « Espagnol ».
