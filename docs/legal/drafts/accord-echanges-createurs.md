# Avenant « Échanges entre membres » au contrat de cession créateur, brouillon

> **BROUILLON, à faire relire par un avocat. Ce n'est pas un avis juridique.** Rédigé le 9 décembre 2026 à partir du code
> de `main` (dcaba5c), principalement `src/server/trades.ts` (miroir Rust). Les renvois au code sont des notes de rédaction
> à retirer de la version signée.
> Marqueurs : **[AVOCAT]**, **[À DÉCIDER]**, **[À COMPLÉTER]**.
>
> Ligne du LEGAL_TODO : « Accord des créateurs : la photo change de détenteur sans nouvelle vente (droits d'image,
> rémunération) » (section « Échanges entre membres », flag `trading`, **activé en bêta**). Avenant au
> [`contrat-cession-droits.md`](contrat-cession-droits.md) ; mêmes définitions. Clauses CGU sur les échanges : brouillon
> PR #39 (CGU art. 9).

## Notes de rédaction pour l'avocat (à retirer)

1. **[AVOCAT] Qualification.** Rendre les photos transférables les rapproche d'objets ayant une valeur, critère qui peut
   faire basculer vers le jeu d'argent (L.320-1 CSI) ou le régime des jeux à objets numériques monétisables (loi SREN 2024).
   Garde-fous codés : photos contre photos uniquement (ni argent, ni éclats, ni don), doubles seulement, majeurs vérifiés,
   5 photos au plus par côté. LEGAL_TODO : « Faire valider par l'avocat **avant l'ouverture au public** (sinon couper le
   flag) ». Cet avenant ne règle pas cette question ; il règle la relation avec le créateur.
2. **[AVOCAT] Épuisement / nouvelle exploitation.** Un Échange ne crée aucune copie : il transfère d'un membre à un autre
   le droit de consulter un Exemplaire existant. S'agit-il d'un nouvel acte de représentation au profit d'un nouveau public
   (à autoriser expressément, d'où cet avenant) ? La règle de l'épuisement ne s'appliquant pas aux services en ligne (CJUE,
   Tom Kabinet, 19 déc. 2019), l'autorisation expresse est l'option sûre.
3. **Les Échanges sont déjà actifs en bêta** sans accord des créateurs. [À DÉCIDER] Faire accepter cet avenant par les
   créateurs actuels, ou couper le flag `trading` pour leurs Collections tant qu'ils ne l'ont pas accepté (non codé).

---

## Article 1. Objet

Le présent avenant autorise les membres d'OnlyCase à s'échanger entre eux des Exemplaires des Contenus du Créateur, dans les
conditions ci-dessous, et précise ses effets sur les droits cédés et la rémunération.

## Article 2. Fonctionnement des Échanges (tel que codé)

1. **Participation volontaire.** Seuls échangent les membres qui l'ont activé (`User.tradingOptInAt`), majeurs à l'âge
   vérifié (tant que le contrôle d'âge est actif), non bannis, et qui ne se sont pas bloqués (`activeTrader`, `blockedBetween`).
2. **Doubles seulement.** Un membre ne peut donner qu'un Exemplaire en double : il garde toujours au moins un Exemplaire de
   chaque Contenu, et toutes ses versions foil qu'il ne donne pas (`canGive`, `spareRegular`, `spareFoils` dans
   `src/lib/draw/foil.ts`). Un Exemplaire foil reste foil chez son nouveau détenteur.
3. **Photo contre photo.** Chaque Échange comporte au moins une et au plus **5** photos de chaque côté (`MAX_PER_SIDE`) ;
   jamais d'argent, d'éclats, de crédit ni de don sans contrepartie.
4. **Contenus échangeables.** Seuls les Contenus d'une Collection **en vente ou archivée** (`LIVE`, `ARCHIVED`), ni bonus,
   ni retirés par la modération, ni en attente de relecture (`tradablePhoto`, `TRADABLE_SERIES`). Une Collection suspendue,
   en brouillon ou en relecture ne s'échange pas.
5. **Entre créateurs différents.** Un Exemplaire d'un Contenu du Créateur peut être échangé contre un Exemplaire d'un Contenu
   d'un autre créateur (aucune règle ne limite un Échange à un seul créateur).
6. **Offre et acceptation.** Une offre vaut **7 jours** (`OFFER_DAYS`) ; un membre a au plus **10** offres en attente
   (`MAX_PENDING_SENT`) ; tout est revérifié à l'acceptation, en une seule transaction : soit tout change de mains, soit
   rien (`acceptOffer`, `moveCopy`).
7. **Ce que voient les autres échangeurs.** Le pseudo du membre et la liste de ses doubles (titre, numéro, rareté,
   Collection). **L'image d'un Contenu n'est jamais montrée à un membre qui n'en détient pas d'Exemplaire** (`photoView`) :
   l'autre partie ne découvre l'image qu'une fois l'Échange conclu.
8. **Effet sur le nombre d'Exemplaires.** Un Échange ne crée ni ne détruit aucun Exemplaire : le nombre total d'Exemplaires
   d'un Contenu reste celui des Tirages, fabrications et récompenses, diminué des conversions en éclats. Il peut en revanche
   augmenter le nombre de membres distincts qui détiennent un Contenu.
9. **Complétion.** Un Contenu reçu par Échange peut compléter une Collection et faire attribuer au membre la **photo bonus**
   (`completeSeriesIfDone`, source `REWARD`), qui elle-même ne s'échange pas.
10. **Fin des offres.** Un bannissement ou une suppression de compte ferme les offres en cours du membre
    (`closeOpenTrades`) ; un Contenu retiré avant l'acceptation fait échouer l'offre (statut `UNAVAILABLE`).
11. **Historique.** Chaque offre et son issue sont conservées (`TradeOffer`, `TradeItem`). [À DÉCIDER] Durée de
    conservation : aucune purge aujourd'hui.

## Article 3. Autorisation du Créateur

Le Créateur autorise :

1. le transfert, d'un Membre Détenteur à un autre membre, du droit de consulter un Exemplaire, par la voie des Échanges
   décrits à l'article 2 ;
2. en conséquence, la représentation du Contenu au nouveau Membre Détenteur, dans les conditions des articles 4.2 et 5.2 du
   contrat (et 4.5 si le Combat est autorisé pour la Collection) ;
3. l'affichage, aux membres qui échangent, du titre, du numéro, de la rareté et de la Collection de ses Contenus (jamais de
   l'image, article 2.7).

L'Échange ne transfère au membre aucun droit d'auteur ni droit à l'image : il ne reçoit que le droit de consultation privée
attaché à l'Exemplaire.

## Article 4. Droit à l'image des personnes représentées

Le Créateur garantit que l'accord écrit de chaque personne représentée couvre la consultation de son image par **tout membre
qui détient un Exemplaire**, quel que soit le moyen par lequel il l'a obtenu (Tirage, fabrication, récompense, Échange),
pour la durée de l'article 5.2 du contrat (article 7.2 du contrat). À défaut, le Créateur en informe OnlyCase avant la
publication : [À DÉCIDER] la Collection est alors exclue des Échanges (réglage par Collection, non codé à ce jour, sur le
modèle de l'interrupteur du Combat `Series.combatAllowedAt`).

## Article 5. Rémunération

5.1 **Règle proposée : aucune rémunération supplémentaire.** Un Échange n'est pas une vente : aucun prix n'est payé, aucun
achat n'est enregistré (`Purchase`), et l'Exemplaire transféré a déjà été rémunéré lorsqu'il a été tiré dans une ouverture
payée (article 8 du contrat). Le Créateur ne perçoit donc rien de plus au titre d'un Échange, ni de la photo bonus que
l'Échange permet d'obtenir.

5.2 **[À DÉCIDER] Alternatives à soumettre à Hugo :**
- (a) aucune rémunération (5.1), la plus simple et cohérente avec le code ;
- (b) une compensation forfaitaire par Exemplaire reçu par Échange, payée par OnlyCase (par exemple un pourcentage du prix
  unitaire de la Case) : alourdit l'argument de « valeur » des Exemplaires (note 1) ;
- (c) aucune rémunération, mais un plafond du nombre d'Échanges par membre et par Collection pour que les Échanges ne
  remplacent pas les ventes.

5.3 [AVOCAT] Validité d'une exploitation sans rémunération au regard de L.131-4 CPI (note 3 du contrat) ; la gratuité est
stipulée expressément ici (art. L.122-7).

## Article 6. Interdiction de la revente

Les CGU interdisent aux membres de revendre les photos (art. 4 actuel : « aucune valeur monétaire », ni revente ni
remboursement en argent) ; la clause d'échange du brouillon PR #39 (CGU art. 9) précise l'interdiction de vendre ou
d'acheter des Exemplaires, sur ou hors OnlyCase, et de proposer un Échange contre une contrepartie extérieure (argent,
service, contenu). Note : l'art. 4 actuel dit aussi que les photos ne peuvent « être échangées », en contradiction avec le
flag `trading` actif ; le brouillon PR #39 le corrige. [À DÉCIDER] Sanction : seul le bannissement existe dans le
code (avertissement ou restriction des seuls Échanges à construire, brouillon PR #39, point 7). Le Créateur s'interdit
lui-même d'organiser ou d'encourager un tel marché.

## Article 7. Retrait

1. **Retrait d'un Contenu** (article 9.3 du contrat) : il n'est plus échangeable ; les offres en cours qui le contiennent
   échouent à l'acceptation.
2. **Fin de la mise en vente par le Créateur** : ses Collections archivées restent échangeables (article 2.4), puisque les
   Exemplaires restent acquis aux membres (article 5.2 du contrat).
3. **Retrait de l'autorisation d'Échange par le Créateur** : [À DÉCIDER] non codé. Option sûre : un interrupteur par
   Collection, comme pour le Combat ; son retrait ferme les offres en cours qui contiennent un Contenu de la Collection et
   n'enlève rien aux membres.
4. **Coupure générale** : OnlyCase peut suspendre les Échanges pour tous à tout moment (flag `trading`, Modération →
   Vue d'ensemble), sans que les Exemplaires déjà échangés soient repris.

## Article 8. Durée

Le présent avenant suit la durée du contrat de cession. Les Exemplaires transférés avant sa résiliation restent acquis à
leurs nouveaux détenteurs dans les conditions de l'article 5.2 du contrat.

Fait en ligne, le [DATE], par acceptation électronique horodatée (version [VERSION] de l'avenant).
