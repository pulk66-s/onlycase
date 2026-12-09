# Newsletter hebdomadaire

Chaque semaine, un récapitulatif des nouveautés et corrections visibles par les membres est préparé **tout seul** ;
le super admin le relit, le modifie et décide de l'envoyer (ou d'ignorer la semaine). Rien ne part aux membres sans
son clic.

Flag : `newsletter` (**off** par défaut). Éteint : aucun brouillon automatique, envoi bloqué, interrupteur du profil
masqué ; le panneau permet quand même de préparer, modifier et tester un brouillon.

## Le cycle d'une semaine

Une semaine = lundi 00:00 → lundi suivant 00:00, heure de Paris, nommée par sa semaine ISO (`2026-W50`).

| Quand (Paris)          | Qui                                       | Quoi |
|------------------------|-------------------------------------------|------|
| lundi 00:00 (+15 min)  | serveur (`runWeeklyNewsletter`, toutes les 15 min) | crée le brouillon de la semaine écoulée avec les éléments automatiques : flags **activés** pendant la semaine et toujours actifs (hors flags internes), idées du tableau passées **livrées** pendant la semaine |
| lundi 08:00            | job Claude sur le PC (`tools/newsletter/`) | lit les commits de `origin/main` de la semaine, garde ce que les membres voient vraiment (un changement derrière un flag éteint est ignoré), rédige les éléments en français et les pousse dans le brouillon |
| lundi 10:00            | serveur                                    | e-mail au super admin « Newsletter 2026-W50 prête à relire », avec le lien vers Modération → E-mails |
| quand il veut          | super admin                                | relit, coche/décoche, réécrit, réordonne, ajoute ; « M'envoyer un test » ; puis « Envoyer à N membres » ou « Ignorer cette semaine » |

L'envoi réutilise les broadcasts (`src/server/broadcasts.ts`) : un exemplaire à la fois, reprise après redémarrage,
jamais deux fois au même membre. Destinataires : comptes vérifiés, non bannis, non supprimés, hors démo, et **pas
désinscrits** (vérifié encore au moment de chaque exemplaire).

**Ne pas revenir à une release antérieure à la newsletter pendant un envoi** (`onlycase-deploy rollback`) : l'ancien
code reprendrait la livraison sans exclure les désinscrits ni mettre le lien de désinscription.

### Ce qui n'est jamais écrasé

Un élément modifié à la main (texte, rubrique, case cochée) est marqué `edited` : ni le job Claude ni les passes
automatiques n'y touchent plus. Le job Claude remplace à chaque passage **ses** éléments non modifiés (il renvoie sa
liste complète) ; un élément qu'il envoie avec la même `ref` qu'un élément automatique (`flag:<clé>`, `fr:<id>`) le
remplace s'il n'a pas été modifié. Un élément supprimé à la main reste gardé en coulisse (jamais affiché ni envoyé)
pour qu'aucune passe ne le rajoute. Enregistrer, envoyer ou ignorer est refusé si le brouillon a changé depuis son
ouverture dans le panneau (le job Claude a poussé entre-temps) : on recharge, on relit. Une fois envoyée ou ignorée, la newsletter n'accepte plus de modification
(« Reprendre ce brouillon » ramène une semaine ignorée).

## Désinscription

- Interrupteur « Newsletter hebdo » dans Profil (avec le flag).
- Chaque exemplaire porte le lien personnel `…/api/newsletter/unsubscribe?t=<id>.<HMAC>` signé avec
  `EMAIL_ACTION_SECRET` (sans expiration) et les en-têtes `List-Unsubscribe` / `List-Unsubscribe-Post` : désinscription
  en un clic depuis Gmail, Outlook… (RFC 8058). Le GET n'affiche qu'une page de confirmation (les antivirus de messagerie
  ouvrent les liens) ; le POST désinscrit. `User.newsletterOptOutAt` garde la date.
- Sans `EMAIL_ACTION_SECRET` en production, le lien mène au site (l'interrupteur du profil reste possible) : à éviter.

## Le job Claude (PC du propriétaire)

`tools/newsletter/weekly-draft.sh` : récupère le contexte (`GET /api/admin/newsletter/claude`), `git fetch` puis
`git log origin/main` sur la période, lance `claude -p` en lecture seule (Read/Grep/Glob, `git log/show/diff` ; aucune
écriture) avec `tools/newsletter/prompt.md` et une sortie JSON validée par `items.schema.json`, puis `PUT` les
éléments. `--dry-run` affiche les éléments sans rien pousser ; `WEEK=2026-W50` vise une autre semaine.

Installation (une fois, puis après chaque modification de `tools/newsletter/`) :

```sh
# 1. sur le serveur : un jeton admin:write au nom du super admin (affiché une seule fois)
cd /srv/onlycase/app && sudo -u onlycase npm run mcp:token -- <e-mail du super admin> --name "Newsletter (Claude)" --admin --write --days 365
# 2. sur le PC
tools/newsletter/install.sh            # copie le job dans ~/.local/share/onlycase-newsletter, active le timer
$EDITOR ~/.config/onlycase-newsletter/env   # ONLYCASE_TOKEN=oc_pat_…
~/.local/share/onlycase-newsletter/weekly-draft.sh --dry-run   # essai
```

Timer `onlycase-newsletter.timer` : lundi 08:00 (Europe/Paris), `Persistent=true` (PC éteint le lundi matin : le job
part au démarrage suivant ; le brouillon reste ouvert tant qu'il n'est pas envoyé). Journal :
`journalctl --user -u onlycase-newsletter`. Lancer à la main : `systemctl --user start onlycase-newsletter`.

Si le job ne tourne pas une semaine, le brouillon existe quand même avec les éléments automatiques, et le super admin
peut ajouter les siens à la main.

## API

| Route | Accès | Rôle |
|-------|-------|------|
| `GET /api/admin/newsletter` | super admin | les 12 dernières semaines (avec l'e-mail rendu), audience, flag |
| `PUT /api/admin/newsletter` | super admin | enregistre un brouillon (liste complète des éléments) |
| `POST /api/admin/newsletter/prepare` `{which: "previous"\|"current"}` | super admin | crée/complète le brouillon de la semaine écoulée ou en cours |
| `POST /api/admin/newsletter/test` `{week}` | super admin | test vers sa propre adresse |
| `POST /api/admin/newsletter/send` `{week}` | super admin, flag | envoi aux membres |
| `POST /api/admin/newsletter/skip` `{week, undo?}` | super admin | ignorer / reprendre |
| `GET /api/admin/newsletter/claude?week=` | super admin, ou jeton admin:read/admin:write du super admin | contexte pour le job Claude |
| `PUT /api/admin/newsletter/claude` `{week?, items}` | super admin, ou jeton admin:write du super admin | éléments du job Claude |
| `GET/POST /api/newsletter/unsubscribe?t=` | lien signé | désinscription |
| `PUT /api/me/newsletter` `{enabled}` | membre | interrupteur du profil |

Le serveur Rust (`rust/`) ne porte pas encore la newsletter (comme le flux des idées pour my_world) : seul le flag est
déclaré côté Rust pour garder les listes de flags identiques.

## Pour les PR à venir

Un titre de PR / message de commit clair sur **ce qui change pour les membres** et la mention du flag qui le protège
suffisent au job Claude pour bien rédiger. Rien d'autre à faire.
