# Questions pour l'avocat – OnlyCase

> Toutes les questions juridiques ouvertes sur OnlyCase, regroupées le 8 décembre 2026. Ce document sert de base à la
> consultation : chaque question donne le contexte, ce qui est déjà prêt et ce qu'on fera selon la réponse. Rien ici n'est
> un avis juridique.
>
> Les « Réf. » renvoient aux tâches de suivi internes et aux PR GitHub ; l'avocat peut les ignorer.
>
> **Mise à jour du 9 décembre 2026.** Ajout des questions laissées par les PR #97, #98, #99, #39 et #102, fusionnées ce
> jour-là. **Attention : ces textes sont fusionnés mais pas validés par un avocat.**
> - Publiés sur le site (pages `/legal`) : les clauses et passages des PR #98 (Didit, demandes d'accès et retours bêta,
>   service en bêta, abonnements, cases offertes, parrainage, remboursement) et #39 (CGU « Échanges entre membres »,
>   CGV « Éclats et fabrication », page « Comment fonctionne OnlyCase », confidentialité « Échanges »). Les passages liés à
>   une fonction coupée ne s'affichent que si elle est activée. La PR #99 a retiré des pages publiques toutes les questions
>   internes (« à décider », « avocat ») : elles sont reprises ici. L'acceptation des membres n'a pas été redemandée pour
>   ces ajouts (choix de Hugo, voir D.7).
> - Non publiés (brouillons dans le dépôt, PR #97) : `docs/legal/drafts/politique-de-contenu.md`, `aipd.md`,
>   `registre-des-traitements.md`, `contrat-cession-droits.md`, `accord-echanges-createurs.md`.

**OnlyCase en deux lignes** : plateforme française (bêta fermée) où des créateurs adultes publient des collections de
photos ; les membres achètent des tirages aléatoires (« cases ») qui leur donnent des photos de rareté variable, peuvent
transformer leurs doublons en « éclats » pour fabriquer des cases, et échanger des photos entre eux (sans argent).

Les questions marquées **bloquant** conditionnent l'ouverture au public ou une fonction déjà codée qui attend la réponse.

---

## A. Cadrage (à traiter en premier : les autres réponses en dépendent)

1. **Éditeur ou hébergeur ?** OnlyCase valide chaque collection avant publication (modération humaine) et fixe les
   mécaniques de vente. Est-on hébergeur au sens de la LCEN (art. 6-I-2), éditeur, ou les deux selon les contenus ?
   *Conséquence* : régime de responsabilité, obligations de conservation (section B), DSA. **Bloquant.** Réf. #279.
   La relecture humaine de chaque collection avant publication est notre meilleure protection contre les contenus
   illicites, mais peut faire pencher vers l'éditeur : à arbitrer (brouillon de politique de contenu, art. 6.1 et note 2).
2. **Contenu pornographique ou érotique ?** Le régime de vérification d'âge (loi SREN 2024, référentiel Arcom) en dépend.
   **Bloquant.** Réf. #280. Aujourd'hui : mur d'âge déclaratif coupé, vérification d'âge sans prestataire, désactivée
   pendant la bêta ; sur quelles pages faut-il vérifier l'âge ? (Brouillon de politique de contenu, point 2 et note 1.)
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
   **Publié le 9 décembre** (PR #39) : la page `/legal/fonctionnement` et les CGV art. 9 décrivent une **revente en nom
   propre** par OnlyCase. Si c'est une intermédiation, ou si les créateurs sont des particuliers, ces textes changent.
   Le brouillon de contrat créateur (`contrat-cession-droits.md`, note 4, art. 8 et 12) en dépend aussi.
5. **Taille de l'entreprise** : l'exemption des micro et petites entreprises (DSA art. 19 et 29) s'applique-t-elle, et pour
   quelles obligations ? Réf. #324.
6. **Messagerie et proxénétisme** (art. 225-5 et s. C. pén.) : les membres peuvent s'écrire ; un message proposant une
   rencontre tarifée ou un « contenu personnalisé » payé hors plateforme est interdit et peut être signalé (motif
   « sollicitation sexuelle »), puis traité par un modérateur. La plateforme court-elle un risque si de tels échanges
   passent ? Faut-il interdire toute coordonnée de contact externe dans les messages ? (Brouillon de politique de contenu,
   art. 3.5 et note 4.)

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
   - **Base légale du KYC** : obligation légale (laquelle : LCEN art. 6 ?) ou intérêt légitime ? La comparaison faciale
     de Didit traite une donnée biométrique (RGPD art. 9) : quelle exception (consentement explicite) ? Le passage Didit
     de la politique de confidentialité est publié (PR #98) sans trancher ce point. (Registre, fiche T4 ; LEGAL_TODO,
     « Créateurs ».)
   - **Transferts hors UE** : siège et lieux de traitement de Didit à vérifier ; connexion Google (États-Unis, cadre
     EU-US DPF) : suffisant ? (Registre, tableau des destinataires ; AIPD, mesures.)
4. **Registre des réquisitions** (en production depuis le 9 décembre 2026, PR #49, réservé au super admin ; procédure
   dans `docs/AUTHORITIES.md`) : combien de temps garder une réquisition close, ses pièces jointes et la trace de ce qui a
   été remis (aucune purge aujourd'hui) ? Le contenu de l'export est-il le bon ? Peut-on joindre les photos ou vidéos
   visées à un export pour les autorités (jamais pour un contenu pédocriminel, qui suit la procédure PHAROS) ? Un gel
   judiciaire doit-il se lever de lui-même à la clôture de la réquisition ?
   - **Message au membre dont l'effacement est reporté** par un gel : aujourd'hui un message neutre. Il peut alerter une
     personne visée par une enquête confidentielle : le garder, ou ne rien dire tant que la réquisition est confidentielle ?
     (AUTHORITIES.md « À décider » ; AIPD, risque R8.)
   - Le registre relève-t-il de l'art. 10 RGPD (données relatives aux infractions) ? (Registre, fiche T16.)
5. **Historique des échanges** entre membres : aucune purge aujourd'hui. Quelle durée ? (PR #39 point 8.)
6. **Cookie de parrainage `oc_ref`** : déposé sans consentement, présenté comme exempté (strictement nécessaire au service
   demandé). Est-ce tenable ? Réf. #338.
7. **AIPD et DPO** : la plateforme traite des données concernant la vie sexuelle (RGPD art. 9). Une AIPD est-elle
   obligatoire, et faut-il désigner un DPO ou un simple référent ? Brouillons à relire : `docs/legal/drafts/aipd.md` et
   `registre-des-traitements.md` (PR #97, non publiés). Questions qu'ils posent :
   - **Calendrier** : la bêta fermée tourne depuis octobre 2026 avec de vrais comptes (argent fictif, données de bêta
     supprimées à la fin, CGU art. 7 bis). Faut-il finaliser l'AIPD avant de poursuivre la bêta ? Si un risque résiduel
     élevé demeure, faut-il consulter la CNIL (art. 36) ? (AIPD, introduction et conclusion.)
   - **Base de l'art. 9-2** pour chaque traitement qui révèle la vie sexuelle (compte, collection, tirages, messages,
     recommandations…) : consentement explicite à l'inscription, dont le retrait ferme le compte (est-il alors « libre » ?),
     ou ne traiter sous 9-2-a que les données fines (préférences déduites) ? Aujourd'hui la politique de confidentialité
     cite seulement contrat, obligation légale et intérêt légitime. (AIPD 3.1 ; registre, points ouverts.)
   - **Personnes représentées sur les photos** : base de l'art. 9 (consentement explicite recueilli par le créateur ?),
     information art. 14 faite par le créateur : suffisante ? Le créateur est-il responsable de traitement distinct pour
     les autorisations qu'il recueille ? (Registre, fiches T5 et T6 ; contrat créateur, art. 7 et 12.)
   - **DPO** : désignation obligatoire (art. 37-1-c, données de l'art. 9 à grande échelle comme activité de base) ? Un
     représentant ? (Registre, en-tête et points ouverts.)
   - **Autres bases et durées du registre** : tirages et éclats gardés sans limite, rattachés à un compte pseudonymisé
     (proportionné ?) ; jeu responsable : intérêt légitime, ou obligation légale si le service est qualifié de jeu (A.3) ;
     annonces par e-mail du super admin : intérêt légitime ou consentement (prospection ?). (Registre, fiches T8, T9, T18.)
8. **Textes de la politique de confidentialité ajoutés** (publiés le 9 décembre 2026, PR #98 et #39, à relire) : le
   prestataire d'identité Didit (Réf. #293), les demandes d'accès et retours bêta (Réf. #312), les échanges (pseudo et
   doubles visibles des autres échangeurs, affiché seulement quand les échanges sont actifs, Réf. #311).
   - Demandes d'accès à la bêta : base légale retenue sur la page, l'intérêt légitime ; ou mesures précontractuelles ?

## C. DSA et modération

1. **Textes publics du DSA** (en production, coupés) : page `/dsa`, e-mails d'accusé de réception, de décision et
   d'exposé des motifs, clauses proposées par défaut aux modérateurs (Code pénal, CPI…). À relire.
2. **« Moyens automatisés : aucun »** dans les exposés des motifs : en réalité, une photo est **masquée
   automatiquement** dès un signalement grave (mineur, absence de consentement, illicite) ou trois signalements, jusqu'à
   la revue d'un modérateur. Quelle formulation ? Faut-il un exposé des motifs pour ce masquage provisoire ? Le rapport de
   transparence (PR #44, réservé aux modérateurs, non publié) s'en tient désormais aux faits : aucune analyse automatisée
   des contenus, masquage automatisé en attente d'examen humain compté à part, décision ensuite prise par un modérateur.
3. **Photo retirée seule** d'une collection en vente : aujourd'hui elle reste dans le tirage de sa case (preuve de
   l'équité des tirages déjà faits). Acceptable ? (PR #49.) Une option est codée, coupée (PR #102, réglage
   `excludeHiddenFromDraws`) : une photo masquée par la modération ou retirée en urgence n'est plus jamais tirée ; les
   chances publiées par rareté ne changent pas, et chaque ouverture garde la liste des photos écartées pour que la preuve
   reste vérifiable. Conséquence : si une rareté n'a plus aucune photo, **le tirage est temporairement fermé** (achat
   refusé avant tout débit ; cases offertes et crédits conservés jusqu'au rétablissement d'une photo). Les textes ne
   disent rien de ces deux cas : faut-il l'écrire (page « Comment fonctionne OnlyCase », CGV, clause des cases offertes)
   avant d'activer le réglage ? (LEGAL_TODO, « Photos masquées hors des tirages ».)
4. **Politique de contenu** (brouillon `docs/legal/drafts/politique-de-contenu.md`, PR #97, non publié) :
   - interdits qui suggèrent un mineur même quand la personne est majeure (liste d'exemples, formule « apparence
     volontairement juvénile », art. 227-23 C. pén.) et hypertrucages : formulation à valider (art. 3.1 et 3.2) ;
   - doit-elle être acceptée comme document contractuel (annexe des conditions créateurs, avec nouvelle acceptation) ou
     seulement publiée ? Proposition : annexe des conditions créateurs, simple renvoi dans les CGU (note 6).
   (Proxénétisme : A.6 ; sommes dues à un créateur banni : D.3.)

## D. Textes contractuels (CGU, CGV, conditions créateurs)

Relecture complète des CGU, CGV, politique de confidentialité et conditions créateurs (Réf. #302). Les brouillons sont
de la PR #39 et les clauses de la PR #98 sont **publiés depuis le 9 décembre 2026, sans validation d'avocat** ; les
brouillons de contrats sont dans `docs/legal/drafts` (PR #97, non publiés). Questions précises :

1. **Éclats** (monnaie interne sans valeur monétaire) :
   - sort des éclats d'une collection retirée définitivement : gardés, perdus après un délai, compensés ?
   - sort des éclats d'un compte banni définitivement ; faut-il un préavis avant la fermeture ?
   - modification des règles (valeur d'un doublon, coût de fabrication) : quel préavis ? une baisse demande-t-elle
     l'acceptation des membres ?
   - **Règles publiées le 9 décembre** (CGV art. 8, PR #39) : éclats d'une collection retirée définitivement inutilisables,
     sans valeur ni compensation ; compte fermé définitivement : éclats perdus, sans compensation ; changements de règles
     « annoncés à l'avance ». À valider, avec le délai de préavis et l'information du membre banni que ses éclats sont
     perdus.
2. **Échanges** : clause « sans contrepartie financière, vente hors plateforme interdite, sanction » (Réf. #309) ; seul le
   bannissement existe, faut-il un avertissement ou une restriction aux seuls échanges ? Sort des photos obtenues par une
   vente hors plateforme. Accord des créateurs à ce qu'une photo change de détenteur sans nouvelle vente (droit à
   l'image, rémunération, Réf. #310).
   - **Publié le 9 décembre** (CGU art. 4 quater, PR #39, affiché seulement quand les échanges sont actifs) : sanction =
     suspension ou fermeture du compte, seul outil existant.
   - **Avenant créateurs** (brouillon `accord-echanges-createurs.md`) : un échange ne crée aucune copie, il transfère le
     droit de consulter un exemplaire existant. Est-ce un nouvel acte de représentation à autoriser expressément
     (l'épuisement ne joue pas en ligne, CJUE Tom Kabinet, 2019) ? Une autorisation sans rémunération est-elle valable
     (L.131-4, L.122-7) ? (Notes 1 et 2, art. 5.3.) Les échanges tournent déjà en bêta sans cet accord.
3. **Créateurs** : contrat de cession de droits et d'image (CPI L.131-3) avec procédure de retrait (Réf. #295).
   Brouillon : `docs/legal/drafts/contrat-cession-droits.md` (PR #97, non publié). Questions :
   - cession non exclusive limitée à OnlyCase (retenue) ou licence non exclusive ? (note 1)
   - droit à l'image : une photo tirée reste dans la collection du membre sans limite de durée ; le brouillon propose une
     durée déterminée renouvelable. Compatible avec le droit à l'image et le droit de retrait ou de repentir de l'auteur
     (L.121-4) ? Qui indemnise les membres en cas de retrait ? Sort d'un contenu retiré après le tirage ? (note 2, art. 5
     et 9)
   - rémunération nulle de certains modes (échanges, combat, ouvertures gratuites, promotion), lignes « Néant » : valables
     au regard de L.122-7 et L.131-4 ? (note 3, art. 8)
   - garantie due par un créateur particulier : clause abusive ? (art. 3)
   - résiliation par OnlyCase sans faute : préavis (règlement P2B 2019/1150 si le créateur est professionnel) ;
     juridiction et médiation selon son statut (art. 11 et 13)
   - sommes dues à un créateur banni : peut-on les retenir ou les compenser quand le contenu vendu était illicite ?
     (politique de contenu, art. 7 et note 5)
4. **Informations de place de marché** (C. consom. L.111-7) : qui est le vendeur, rôle de la plateforme, classement des
   créateurs ; page `/legal/fonctionnement` publiée le 9 décembre (PR #39 ; qualification de la vente : voir A.4)
   (Réf. #320).
5. **Abonnements** : clause (reconduction, prix, résiliation, cases non ouvertes, retrait de l'offre par le créateur ;
   Réf. #327).
   - L'information avant reconduction (L.215-1) s'applique-t-elle à des abonnements de 1 à 90 jours résiliables à tout
     moment ? Si oui, un e-mail avant chaque échéance sera ajouté.
   - La résiliation n'est accessible qu'une fois connecté (le compte existe déjà, l'abonnement ne se souscrit que
     connecté) : est-ce conforme au décret sur la résiliation en trois clics ?
   - La renonciation au droit de rétractation (L.221-28 13°) couvre-t-elle les cases d'abonnement créditées mais pas
     encore ouvertes, ou le droit de rétractation subsiste-t-il pour elles ? (Clause publiée le 9 décembre, PR #98.)
6. **Clauses à valider** (publiées le 9 décembre, PR #98) : service en bêta (Réf. #313), cases offertes (Réf. #330),
   parrainage (Réf. #332), politique de remboursement (Réf. #322). Points précis :
   - bêta : « fonctionnalités modifiables sans préavis » face à un consommateur (R.212-1 C. consom.) ; autorisation
     d'utiliser les retours des testeurs (idées, captures, fichiers), limitée à l'amélioration du service : suffisante ?
   - cases offertes : celles d'une collection retirée définitivement sont perdues, sans valeur ni compensation ;
   - parrainage : en cas d'abus, suspension ou fermeture du compte et perte des crédits non utilisés ;
   - remboursement : « aucun remboursement d'une caisse ouverte » hors garantie de conformité ; remèdes de conformité
     (L.224-25-20 et s.) et facture d'avoir.
7. **Langue** : la clause « la version française fait foi, sans préjudice des dispositions impératives du droit de la
   consommation » tient-elle face à un consommateur d'un autre État membre (Rome I art. 6) ? Une modification des textes
   français doit-elle redemander l'acceptation des membres de toutes les langues ?
   - Pour les ajouts du 9 décembre (A.4, D.1, D.2, D.5, D.6), Hugo a choisi de **ne pas** redemander l'acceptation des
     membres. Est-ce tenable, en bêta fermée et pour des clauses qui précisent plus qu'elles ne changent ?

## E. Hors de ce dossier

- **Espagne** : la version espagnole (coupée) demande un avocat en Espagne (consommation, loot boxes, vérification d'âge,
  tutoiement dans les textes contractuels). Liste dans [`LEGAL_TODO.md`](LEGAL_TODO.md), section « Espagnol ».
