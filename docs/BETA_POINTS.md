# Stratégie de points de la bêta

Le score bêta sert au concours de fin de bêta. Il doit récompenser ce qui nous aide vraiment : **trouver des bugs et
proposer de bonnes idées**, et **utiliser régulièrement toutes les parties de l'app** (c'est ce qui fait remonter les bugs).

## Principes

1. **La qualité paie le plus.** Les signalements notés à la main restent la source principale de points : un seul
   signalement « Utile » (15) vaut plus qu'une journée complète de quêtes (~11), un « Critique » (50) presque une semaine.
2. **La régularité plutôt que le volume.** L'argent de test est illimité pendant la bêta : ouvrir 1 000 cases ne doit rien
   rapporter de plus que d'en ouvrir 10. Les quêtes sont donc **plafonnées par jour et par semaine** et payées une seule fois.
3. **Explorer toute l'app.** Les quêtes tournent chaque jour et chaque semaine (ouvertures, échanges, messages, pointage,
   craft/décraft, collections…) pour pousser les testeurs vers des écrans qu'ils n'auraient pas ouverts.
4. **Un sentiment d'avancement.** Niveaux avec titres, barre de progression, série de jours (🔥), rang dans le classement,
   pastille « à réclamer » dans la barre du haut et dans le menu.
5. **Rien de truquable.** La progression est lue dans les données existantes (ouvertures, échanges, check-ins…) ; une
   réclamation est une ligne unique `(QUEST, membre:période:quête)` dans le registre `BetaPoint`, impossible à compter deux fois.

## Barème

| Source | Points | Fréquence |
| --- | --- | --- |
| Bug / idée noté par l'équipe | 5 · 15 · 30 · 50 (Mineur → Critique) | illimité, noté à la main |
| Demande de fonctionnalité acceptée | +10 | une fois par demande |
| Demande de fonctionnalité livrée | +20 de plus | une fois par demande |
| Quêtes du jour (4 + bonus) | 1 à 3 chacune, +3 si toutes | chaque jour (minuit, heure de Paris) |
| Quêtes de la semaine (4 + bonus) | 5 à 15 chacune, +10 si toutes | chaque semaine (lundi 0 h) |
| Arbre des quêtes (21 quêtes) | 3 à 40 chacune, 246 au total | une seule fois |

**Plafond des quêtes** : environ 11 pts/jour et ~45 pts/semaine, soit **~120 pts/semaine** au maximum pour un joueur
assidu. Un bon testeur qui envoie 2–3 signalements utiles par semaine double ce total.

### Quêtes du jour

- Toujours : **Passer aujourd'hui** (+1) — la réclamer suffit, elle entretient la série 🔥.
- 3 tirées au sort chaque jour (les mêmes pour tout le monde, jamais deux qui comptent la même action) :
  ouvrir 3 / 10 cases, découvrir 2 nouvelles photos, pointer chez un créateur, décrafter un doublon, ouvrir une case avec
  ses éclats, envoyer un message à un créateur, proposer un échange.
- Bonus **Toutes les quêtes du jour** (+3).

### Quêtes de la semaine

- Toujours : **Réclamer une quête du jour sur 5 jours différents** (+10).
- 3 tirées au sort chaque semaine : ouvrir 50 cases, tirer 3 Rares ou mieux, ouvrir chez 3 créateurs différents,
  compléter une collection (+15), atteindre une série de 5 jours chez un créateur, décrafter les doublons de 10 photos,
  conclure 2 échanges, envoyer un bug ou une idée, proposer une fonctionnalité.
- Bonus **Toutes les quêtes de la semaine** (+10).

Une quête dont la fonctionnalité est coupée (flag) n'est pas proposée.

## Arbre des quêtes

Des quêtes **uniques**, dessinées comme un arbre technologique à la Civilization : 6 ères en colonnes (Premiers pas →
Collectionneur → Artisan → Négociant → Légende → Maître), chaque quête se débloque quand ses prérequis sont **réclamés**.
Elles font découvrir toute l'app au testeur (ouvertures, tirages rares, messages, pointage, décraft/craft, échanges,
abonnement, parrainage, signalements, fonctionnalités) jusqu'à la quête finale « Maître d'OnlyCase ».

- Progression mesurée sur **tout l'historique** du membre (rétroactif) ; une quête faite mais verrouillée attend ses prérequis.
- Points croissants par ère : 3 · 5 · 8 · 12 · 20 · 40, soit **246 pts pour tout l'arbre**, une seule fois
  (≈ cinq signalements « Utile »).
- Réclamation : ligne unique `(QUEST, membre:t:quête)` dans `BetaPoint`. « Tout réclamer » descend l'arbre tant que des
  quêtes débloquées sont déjà faites.
- Où : **Espace bêta → 🗺️ Arbre des quêtes** (lien direct `/#quests`), aussi dans le menu de points.

## Niveaux

| Niveau | Titre | Points |
| --- | --- | --- |
| 1 | Nouveau venu | 0 |
| 2 | Explorateur | 20 |
| 3 | Testeur | 50 |
| 4 | Chasseur de bugs | 100 |
| 5 | Œil de lynx | 170 |
| 6 | Éclaireur | 260 |
| 7 | Vétéran | 380 |
| 8 | Expert | 530 |
| 9 | Élite | 720 |
| 10 | Maître | 950 |
| 11 | Légende | 1 220 |
| 12 | Mythique | 1 530 (+350 par niveau ensuite) |

Les premiers niveaux tombent vite (niveau 2 en 2 jours de quêtes) pour accrocher ; ensuite il faut contribuer
(signalements) pour monter rapidement.

## Où le voir

- **Barre du haut** : pastille « niveau · points » avec le nombre de récompenses à réclamer ; un clic ouvre le menu
  (niveau, progression, rang, série, quête suivante, liens Quêtes / Classement / Signaler un bug).
- **Menu latéral / barre d'onglets** : badge sur « Bêta » quand une quête est à réclamer.
- **Espace bêta → 🎯 Quêtes** : carte de niveau, série 🔥, quêtes du jour et de la semaine avec compte à rebours,
  « Tout réclamer », feuille de route des niveaux, fenêtre « Niveau supérieur ! ».
- **Espace bêta → 🏆 Classement** : barème complet et historique des points (quêtes incluses).

## Réglages

- Flag **Beta quests** (`quests`, Modération → Features) : coupe les quêtes et le menu de points sans toucher au score.
- Le catalogue, les points et les niveaux sont dans `src/lib/quests.ts` ; la mesure et les réclamations dans
  `src/server/quests.ts`.
