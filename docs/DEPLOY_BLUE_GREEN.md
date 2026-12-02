# Déploiement blue-green (sans coupure)

Deux instances du serveur standalone tournent sur la même machine : `onlycase@3000` et `onlycase@3001` (unité systemd
modèle [`deploy/systemd/onlycase@.service`](../deploy/systemd/onlycase@.service), l'instance = le port). nginx envoie le
trafic à une seule, celle que nomme `/etc/nginx/onlycase-upstream.conf` (`server 127.0.0.1:<port>;`) : c'est la seule
trace de « qui est en ligne ». L'autre est au repos.

## Ce que fait un déploiement

[`deploy/systemd/onlycase-deploy.sh`](../deploy/systemd/onlycase-deploy.sh) (installé en `/usr/local/sbin/onlycase-deploy`).
La CI lui envoie la release qu'elle a construite et testée : `ssh deploy@serveur "release <sha> <sha256>" < release.tar.gz`
(mode release, section « Release construite par le CI »). L'ancien mode, où le serveur construit lui-même
(`git archive … | ssh deploy@serveur <sha>`, mode source), reste en secours. En mode source :

1. arrête l'instance au repos si elle tourne encore (c'est la release précédente gardée pour un retour arrière : elle libère
   la mémoire avant le build) ;
2. décompresse la release dans son propre dossier `/srv/onlycase/releases/<sha>-<date>`, `npm ci`, `npm run build`, copie
   `public/` et `.next/static` à côté du serveur standalone ;
3. `pg_dump` de la base (les 20 derniers gardés dans `/var/backups/onlycase`), puis `prisma migrate deploy` ;
4. pointe le slot du port au repos (`/srv/onlycase/slots/<port>` → la release) et démarre `onlycase@<port>` ;
5. le vérifie **sur son port, avant tout trafic** : les assets `/_next/static` de `/` tels quels, comme nginx transmet un
   visiteur (`Host: onlycase.fr`, `X-Forwarded-Proto: https`) et en français (`Accept-Language: fr`), puis
   `deploy/systemd/smoke-standalone.sh <port>` **de la release elle-même** (avec `SMOKE_LANG_ES` lu dans `/api/flags`), et
   aucun « Failed to proxy » dans son journal ;
6. bascule nginx : nouveau fichier upstream écrit à côté puis renommé (atomique), `nginx -t`, `systemctl reload nginx`. Le
   reload est gracieux : les anciens workers finissent leurs requêtes vers l'ancienne instance, les nouveaux envoient tout
   à la nouvelle. Si `nginx -t` ou le reload échoue, le fichier est remis tel quel ;
7. active la nouvelle instance au démarrage de la machine (`enable`), désactive l'ancienne, fait pointer `/srv/onlycase/app`
   (lien symbolique) sur la release en ligne ;
8. laisse l'ancienne instance en marche, sans trafic, pendant `ROLLBACK_WINDOW` (10 min par défaut, un timer systemd
   transitoire `onlycase-stop-<port>.timer`), puis lui envoie SIGTERM : elle draine ce qui lui reste (15 s max, cf.
   `src/lib/shutdown.ts`) et s'arrête ;
9. supprime les releases qu'aucun slot ne référence (il en reste deux : l'en-ligne et celle du retour arrière).

En mode release, les étapes 1 et 2 deviennent : vérifier la somme sha256 du tarball et son `MANIFEST` face au serveur, le
décompresser, vérifier chaque fichier (`SHA256SUMS`), charger sharp et le CLI prisma de la release (sans rien changer) ;
**ni `npm ci` ni `next build`**. L'instance au repos n'est arrêtée qu'après les migrations, juste avant que la nouvelle
release prenne son port. Les étapes 3 à 9 sont les mêmes.

**Tout échec avant la bascule (étapes 1 à 6) ne touche jamais l'instance en ligne** : elle n'est ni arrêtée ni modifiée.
Le script arrête la nouvelle instance si elle a démarré, remet le slot comme avant et supprime la release. Le fichier
upstream fait foi : si un échec survient alors qu'il nomme déjà la nouvelle instance, le nettoyage remet d'abord l'ancienne
dans nginx (`nginx -t`, reload), et n'arrête rien si nginx refuse. Le port en ligne est lu **après** avoir pris le verrou.
Pendant la bascule et jusqu'à la fin, les signaux (Ctrl-C, ssh coupé) sont ignorés : une bascule commencée va jusqu'au
bout. Toute la sortie va aussi dans `/var/log/onlycase-deploy.log`, par un `tee` qui survit à la coupure de ssh, pour
qu'une écriture sur un tuyau fermé n'interrompe jamais le nettoyage. Seule une
migration déjà appliquée reste (d'où la règle ci-dessous). Un déploiement en cours empêche les autres
(`flock /run/onlycase-deploy.lock`).

### Commandes

```sh
sudo onlycase-deploy status      # port en ligne, état et release de chaque instance, arrêt programmé
sudo onlycase-deploy rollback    # renvoie le trafic sur l'autre instance (la release précédente)
sudo onlycase-deploy release <sha> <sha256> < release.tar.gz   # une release construite par le CI (artefact « release »)
sudo onlycase-deploy <sha> < source.tar.gz                     # mode source (secours) : le serveur construit, comme avant
```

Avec la clé de la CI : `ssh deploy@serveur rollback` / `ssh deploy@serveur status` (la commande forcée passe la ligne ssh
comme seul argument).

`rollback` : pendant la fenêtre, l'ancienne instance tourne encore, la bascule est immédiate (vérification des assets puis
nginx). Après la fenêtre, elle est d'abord redémarrée et vérifiée (quelques secondes), toujours sans coupure : le trafic
reste sur l'instance en ligne tant que l'autre ne répond pas. Un `rollback` est lui-même un changement d'instance : un
second `rollback` revient en avant. Il ne défait **pas** les migrations. Il annule l'arrêt programmé de l'instance visée
(le timer, et son service s'il est déjà en train de l'arrêter) puis fait toujours `systemctl start` (sans effet sur une
instance en marche ; sinon il attend la fin de l'arrêt en cours et la relance). Un `rollback` raté rend à une instance
qui tournait déjà son arrêt programmé, et arrête celle qu'il avait démarrée.

### Durée de vie de l'ancienne instance (RAM)

L'unité `onlycase.service` actuelle n'a **pas** de `MemoryMax` (le modèle non plus) ; la machine est petite. Choix :
**10 minutes**, puis arrêt.

- En mode release, plus de build sur le serveur : le pic d'un déploiement est le `pg_dump` puis `prisma migrate deploy`
  (un CLI Node de ~200 Mo) pendant que l'instance en ligne et, le cas échéant, l'ancienne dans sa fenêtre tournent ; puis
  l'ancienne s'arrête avant que la nouvelle démarre : jamais plus de deux instances.
- En mode source (secours), le build (`npm ci` + `next build`, le plus gros) tourne avec une seule instance Node en marche,
  car l'instance au repos est arrêtée avant (étape 1).
- Deux instances ne coexistent que pendant la vérification (≈ 30 s à 1 min) et la fenêtre de retour arrière.
- Garder l'ancienne jusqu'au déploiement suivant doublerait la mémoire du serveur en permanence pour un gain faible : un
  problème qui justifie un retour arrière se voit presque toujours dans les minutes qui suivent, et après la fenêtre le
  retour arrière reste possible (redémarrage à froid, toujours sans coupure).

Réglable sans toucher au script, dans `/etc/default/onlycase-deploy` (lu par le script) :

```sh
ROLLBACK_WINDOW=30min   # une durée systemd ; 0 = arrêt (avec drainage) juste après la bascule
SMOKE=0                 # désactive smoke-standalone.sh (les vérifications des assets restent)
```

Si `free -m` montre moins de deux fois la mémoire d'une instance (`systemctl show onlycase@3000 -p MemoryCurrent`),
mettre `ROLLBACK_WINDOW=0`.

## Règle des migrations : additives seulement

Les migrations passent **avant** le démarrage de la nouvelle instance, pendant que l'ancienne sert le trafic, et
l'ancienne release peut revenir en ligne par `rollback`. **L'ancien code doit donc fonctionner sur le nouveau schéma.**

Permis dans une migration : nouvelle table ; nouvelle colonne **nullable ou avec une valeur par défaut** ; nouvel index
(sur une grosse table : `CREATE INDEX CONCURRENTLY`, à part) ; nouvelle valeur d'enum **tant que l'ancien code ne lit pas
de ligne qui la porte** (Prisma rejette une valeur d'enum inconnue à la lecture).

Interdit dans la même release que le code qui en dépend : supprimer ou renommer une table ou une colonne, rendre une
colonne `NOT NULL` sans défaut, changer un type, retirer une valeur d'enum. Les faire en deux temps (« expand / contract ») :

1. release N : ajouter le nouveau (colonne, table), le code écrit les deux et lit le nouveau ;
2. release N+1 (une fois N en ligne et la fenêtre de retour arrière passée) : supprimer l'ancien.

Le `pg_dump` avant chaque migration reste (`/var/backups/onlycase/*-predeploy-*.dump`) : en cas de migration ratée,
`pg_restore --clean`.

## Tâches de fond avec deux instances

`src/instrumentation.ts` (et `rust/crates/server/src/jobs.rs`, son miroir) lance au démarrage et périodiquement :

| Tâche | Avec deux instances en même temps |
|---|---|
| Rétrogradation des autres admins (`SUPER_ADMIN_EMAIL`), contrôle du trousseau des model releases | Au démarrage seulement, idempotent. |
| Renouvellement des abonnements (5 min) | Verrous `FOR UPDATE` sur l'utilisateur puis l'abonnement, une clé par période : jamais facturé deux fois (« Several instances can run it »). |
| Reprise des broadcasts (1 min) | Chaque copie est réservée (`PENDING` → `SENDING` par `updateMany` conditionnel) : au plus un envoi par membre. |
| Purge de rétention (1 jour) | Lots `FOR UPDATE … SKIP LOCKED`, règle revérifiée dans le `DELETE` : idempotent. |
| Check-in des fans de démo (1 h) | Idempotent dans la journée ; ne touche que les comptes `bot_…`. |
| « Top créateurs » (10 min) | En mémoire, propre à chaque instance ; lecture seule en base. |

Choix : **rien de plus**. Chaque tâche est déjà sûre à plusieurs instances (c'était une exigence de leur conception), et
la période où deux instances tournent est courte (vérification + fenêtre de retour arrière). Pendant la fenêtre,
l'ancienne instance continue ses tâches avec l'ancien code, sur le nouveau schéma : c'est la même contrainte que la règle
des migrations, déjà nécessaire pour les requêtes qu'elle sert avant la bascule. Une future tâche **non** idempotente
devra prendre un verrou en base (`pg_try_advisory_lock`) ; le serveur Rust sait déjà être lancé sans tâches (`JOBS=0`),
Next pas encore.

## Droits du compte `deploy`

Inchangés : tout ce qui demande root (systemctl, nginx, le fichier upstream, runuser, pg_dump) se passe **dans**
`onlycase-deploy`, lancé en root par la seule règle sudo existante. `/etc/sudoers.d/onlycase-deploy` :

```
deploy ALL=(root) NOPASSWD: /usr/local/sbin/onlycase-deploy
```

et `~deploy/.ssh/authorized_keys` reste `restrict,command="sudo /usr/local/sbin/onlycase-deploy \"$SSH_ORIGINAL_COMMAND\"" <clé>`
(le script valide son argument, la ligne ssh entière : `release <sha de 40> <sha256 de 64>`, `[source ]<sha de 40>`,
`rollback` ou `status`, rien d'autre ; toute autre ligne sort en 2 sans rien toucher).

Pour mémoire, des droits fins sans le script ressembleraient à ceci, **à ne pas installer** : écrire le fichier upstream
reviendrait à donner au compte `deploy` la main sur la configuration nginx (n'importe quelle directive dans le bloc
`upstream`).

```
deploy ALL=(root) NOPASSWD: /usr/bin/systemctl start onlycase@3000.service, /usr/bin/systemctl start onlycase@3001.service, \
  /usr/bin/systemctl stop onlycase@3000.service, /usr/bin/systemctl stop onlycase@3001.service, \
  /usr/sbin/nginx -t -q, /usr/bin/systemctl reload nginx
```

## nginx

- [`deploy/nginx/onlycase-upstream.conf`](../deploy/nginx/onlycase-upstream.conf) → `/etc/nginx/onlycase-upstream.conf`
  (une ligne, `server 127.0.0.1:3000;`, réécrite par le script) ;
- [`deploy/nginx/onlycase-site.snippet.conf`](../deploy/nginx/onlycase-site.snippet.conf) : le bloc
  `upstream onlycase_app { include /etc/nginx/onlycase-upstream.conf; }` à ajouter en tête du site, et
  `proxy_pass http://127.0.0.1:3000;` → `proxy_pass http://onlycase_app;`. Le reste du site ne change pas.

Une bascule ne compte que si le fichier nomme bien le nouveau port après l'écriture : un `mktemp` ou un `mv` raté (disque
plein, /etc en lecture seule) est un échec de bascule, rien n'est validé ni arrêté.

### Fichier upstream et nginx en désaccord

Le script ne peut pas lire ce que nginx a chargé : il se fie au fichier. Les deux ne divergent que si le script est tué
sans pouvoir réagir (SIGKILL, coupure de courant), car il ignore les autres signaux pendant la bascule.

**Tué entre le renommage du fichier et le reload.** Le fichier nomme le nouveau port, nginx sert encore l'ancien. Au
lancement suivant (`<sha>` ou `rollback`), le script refuse si le port du fichier ne répond pas et que l'autre répond :
« … names :X, which does not answer, while :Y does: nginx may be serving :Y ». Il ne devine pas. Si les **deux** répondent
(la nouvelle instance avait passé ses vérifications), il ne peut pas le voir. Avant de relancer quoi que ce soit après
un déploiement interrompu brutalement, vérifier donc à la main :

```sh
sudo onlycase-deploy status                                        # ce que dit le fichier
for i in 1 2 3; do curl -s -o /dev/null https://onlycase.fr/; done
sudo ss -tn state time-wait '( dport = :3000 or dport = :3001 )'   # où vont vraiment les requêtes
```

Correction : décider quel port doit servir (celui qui reçoit le trafic, ou la nouvelle release si elle est saine), puis
aligner fichier et nginx, et s'assurer que cette instance tourne et démarre au boot :

```sh
P=3000   # le port choisi
printf 'server 127.0.0.1:%s;\n' $P | sudo tee /etc/nginx/onlycase-upstream.conf.new >/dev/null
sudo mv /etc/nginx/onlycase-upstream.conf.new /etc/nginx/onlycase-upstream.conf
sudo nginx -t && sudo systemctl reload nginx
sudo systemctl start onlycase@$P && sudo systemctl enable onlycase@$P
sudo onlycase-deploy status
```

L'autre instance peut rester en marche : le prochain déploiement l'arrête avant son build.

**Tué après le reload.** nginx et le fichier sont d'accord : le site sert la nouvelle release, rien à corriger pour les
visiteurs. Il manque seulement la fin de la bascule. Le boot active encore l'ancienne unité et pas la nouvelle, et il n'y a
pas de timer d'arrêt, donc l'ancienne instance tourne jusqu'au prochain déploiement, qui l'arrête et corrige l'activation
au boot. Seul risque : un **redémarrage de la machine** avant ce prochain déploiement démarrerait l'ancienne unité, et
pas celle que nomme le fichier (site en 502). Corriger tout de suite :
`sudo systemctl enable onlycase@<port en ligne> && sudo systemctl disable onlycase@<autre port>`, puis, au choix,
`sudo systemctl stop onlycase@<autre port>`.

## Tests

`bash deploy/systemd/test-deploy-switch.sh` : tout le banc tourne depuis un dossier de travail illisible (comme la
commande forcée, lancée dans le home 0700 de `deploy`), et le faux `runuser` fait échouer toute commande de l'application
lancée depuis un dossier qu'elle ne peut pas lire (`find` avec le message exact du serveur). Le script tourne dans un dossier temporaire avec des faux `systemctl`,
`nginx`, `systemd-run`, `curl`, `npm`, `node`, `getconf`, `df`, `pg_dump`. Mode release : une bonne release (avec un lien
symbolique relatif, comme un vrai build) se déploie sans npm ; somme fausse ou upload tronqué, membre hostile du tarball
(lien symbolique absolu ou qui sort de la release, lien physique, fifo, périphérique, chemin absolu ou avec `..`, bit
setuid, membre sous un lien ; construits avec le `tarfile` de python3, sautés sans python3), upload au-delà de
`MAX_RELEASE_BYTES`, release décompressée au-delà de `MAX_UNPACKED_BYTES`, trop peu de place sur /srv, upload bloqué
(`UPLOAD_TIMEOUT`), plus de `MAX_MEMBERS` membres (dont une bombe de 200 000 en-têtes vides, coupée vite), nom
contenant ` -> `, dossier d'upload remplacé par un lien symbolique, Node d'un autre major ou d'un autre ABI, autre arch, glibc plus récente que celle du
serveur, `EXPECTED_NODE_MAJOR` non respecté, `MANIFEST` d'un autre commit ou absent, ligne de commande invalide : refus
**avant tout changement** (aucun appel à systemctl, aucune release ni upload laissés) ; un lien planté à l'ancien
chemin d'upload est supprimé sans être suivi ; un upload laissé par un run tué est balayé (dans les deux modes) ; fichier
altéré, fichier en trop hors de `SHA256SUMS`, `REVISION` remplacé par un lien vers un fichier de root ou `/dev/zero`
(jamais affiché, lu 64 octets au plus), lien hors de `SYMLINKS`, sharp qui ne charge pas,
migration ratée, release malsaine : l'instance en ligne sert toujours ; l'instance au repos reste dans sa fenêtre jusqu'aux
migrations ; le mode source marche toujours (`<sha>` et `source <sha>`), y compris après un déploiement en mode release.
Mode source, scénarios : déploiement sain (bascule, ancienne instance drainée, ou
gardée pendant la fenêtre puis arrêtée) ; release malsaine, smoke test en échec, démarrage raté, migration ratée,
`nginx -t` ou reload refusés (jamais de bascule, l'instance en ligne intacte) ; `rollback` pendant et après la fenêtre,
vers une instance qui ne répond pas ; fichier upstream impossible à écrire ; fichier et nginx en désaccord (refus) ; deux déploiements de suite qui alternent les ports ; refus sans la structure
blue-green ; `status`.

## Release construite par le CI

Le serveur (3,8 Go de RAM, sans swap) ne construit plus rien : `npm ci` + `next build` y étaient le principal risque
mémoire. Le job `smoke` de [`.github/workflows/deploy.yml`](../.github/workflows/deploy.yml) construit la release **une
fois**, la teste telle quelle, et le job `deploy` envoie ce même fichier.

### Le tarball (`deploy/systemd/make-release.sh <sha> <out.tar.gz>`)

C'est le dossier de la release tel que le serveur l'installe dans `/srv/onlycase/releases/<sha>-<date>` :

| Chemin | Contenu |
|---|---|
| `.next/standalone/` | le serveur standalone, avec `.next/static` et `public/` copiés dedans (ce que lance `onlycase@.service`) ; ses `.env*` retirés |
| `node_modules/` | seulement le CLI `prisma` (et ses dépendances, dont le schema engine natif `schema-engine-debian-openssl-3.0.x`) et `dotenv` : de quoi lancer `prisma migrate deploy` |
| `prisma/`, `prisma.config.ts` | schéma et migrations |
| `deploy/` | dont `deploy/systemd/smoke-standalone.sh`, lancé contre la nouvelle instance |
| `REVISION` | le commit |
| `SYMLINKS` | `<lien>\t<cible>` de chaque lien symbolique : le build standalone en fait trois (`.next/standalone/.next/node_modules/<paquet>-<hash>` → `../../node_modules/<paquet>`, pour sharp, pg, @prisma/client), relatifs et dans la release ; `make-release.sh` refuse tout autre lien et tout fichier spécial |
| `SHA256SUMS` | sha256 de chaque autre fichier ordinaire (y compris `SYMLINKS`) |
| `MANIFEST` | `FORMAT`, `SHA`, `BUILT_AT`, `NODE_VERSION`, `NODE_ABI`, `PLATFORM`, `ARCH`, `LIBC`, `GLIBC` (celle du runner), `PRISMA_SCHEMA_ENGINE`, `SHA256SUMS` (sha256 du fichier du même nom) |

Plus `<out>.sha256`, la somme du tarball, à côté.

Le client Prisma 7 de l'application (générateur `prisma-client`, `@prisma/adapter-pg`) est sans moteur natif : le query
compiler est en WebAssembly dans le bundle, il n'y a pas de `libquery_engine*.so.node` ni de `binaryTargets` à fixer. Le
seul binaire Prisma est le schema engine du CLI, pour les migrations : celui du runner (`debian-openssl-3.0.x`), qui
convient à l'OpenSSL 3.5 du serveur (même `libssl.so.3`). sharp vient de ses paquets précompilés
`@img/sharp-linux-x64` et `@img/sharp-libvips-linux-x64` (glibc), que la trace du build standalone embarque.

### Dans le CI

1. `smoke` : `npm ci`, `prisma migrate deploy` sur la base du job (le build prérend depuis elle), `npm run build`, puis
   `make-release.sh`. Le tarball est ensuite décompressé dans `$RUNNER_TEMP/release`, **hors du checkout et sans aucun
   `node_modules` au-dessus** : vérification de `SHA256SUMS`, migration d'une base vide (`release_check`) par le CLI prisma
   **de la release**, chargement de sharp, démarrage de **son** `server.js` sur 127.0.0.1:3000, puis **son**
   `smoke-standalone.sh`. Seulement alors l'artefact `release` (tarball + `.sha256`, gardé 7 jours) est publié.
2. `deploy` : télécharge l'artefact, revérifie la somme, puis
   `ssh server "release $GITHUB_SHA $sum" < release/release.tar.gz`, par la clé et la commande forcée existantes.
   `workflow_dispatch` avec `deploy_mode: source` repasse à l'ancien envoi (`git archive | ssh server <sha>`).

Node : `.nvmrc` (`22.22.1`, la version du serveur) est la seule source de la version ; les trois jobs le lisent
(`setup-node` `node-version-file`). Le jour où le serveur change de major (paquet `nodejs` d'Ubuntu), changer `.nvmrc` et
`EXPECTED_NODE_MAJOR` ensemble ; d'ici là, le déploiement refuse toute release d'un autre major.

Ce que le build fige : les pages prérendues lisent `GOOGLE_SITE_VERIFICATION`, `BING_SITE_VERIFICATION` (balises
`<meta>` du layout) et `APP_URL` au moment du build. Avant, le build tournait sur le serveur avec `/srv/onlycase/.env` ;
maintenant il prend `APP_URL=https://onlycase.fr` (env du job) et les deux autres dans les **variables** du dépôt (valeurs
publiques, déjà dans le HTML ; pas des secrets). Tout le reste (`DATABASE_URL`, clés, mail…) est lu à l'exécution, dans
`/srv/onlycase/.env` comme avant : aucune valeur factice du CI ne se retrouve dans la release (vérifié en construisant avec
des valeurs sentinelles et en les cherchant dans la release).

Les langues à drapeau (`lang_es`) : `offeredLocales()` (menu des langues, `hreflang` des pages publiques prérendues) est
calculée au build, avec la base du CI, vide : les langues à drapeau y sont donc éteintes, alors qu'avant le build lisait la
base de production. Sans effet tant que `lang_es` est éteint en production (le cas aujourd'hui). S'il est allumé un jour,
chaque démarrage d'une release sert pendant environ une minute des pages publiques sans l'espagnol dans le menu ni dans les
`hreflang`, jusqu'à leur régénération en arrière-plan (`cacheLife` : revalidation à 60 s) ; les adresses `/es/…`
elles-mêmes marchent tout de suite (le proxy lit les drapeaux à chaque requête). Pour l'éviter le jour venu : poser le
drapeau dans la base du job `smoke` avant le build.

### Sur le serveur (mode release)

`onlycase-deploy release <sha> <sha256>`, le tarball sur l'entrée standard :

1. sous le verrou, sans rien changer : balaie les uploads laissés par un run tué, puis enregistre le tarball dans un
   fichier neuf (`mktemp`) du dossier de root `/var/lib/onlycase-deploy/incoming` (0700, sur disque et non en tmpfs ;
   créé s'il manque, refus s'il n'est pas un vrai dossier de root), jamais dans `releases/` qui appartient à l'application ;
   supprimé à la fin quoi qu'il arrive. Il lit au plus `MAX_RELEASE_BYTES` + 1 octets en `UPLOAD_TIMEOUT` secondes, refuse
   au-delà, vérifie la somme sha256, puis la liste du tarball (`tar -tvz`, lue au fil de l'eau, jamais gardée en mémoire,
   en `LIST_TIMEOUT` secondes, coupée dès que `MAX_MEMBERS` membres sont dépassés) : seulement des fichiers ordinaires, des
   dossiers et des liens symboliques relatifs qui restent dans la release, tous sous `./`, sans `..`, sans bit
   setuid/setgid/sticky, pas de ` -> ` dans un nom, aucun membre sous un lien ; taille décompressée ≤ `MAX_UNPACKED_BYTES` et au moins
   `MIN_FREE_BYTES` libres sur /srv après. Il lit ensuite son `MANIFEST` et refuse s'il ne correspond pas : autre commit, major ou ABI
   de Node différent de `NODE_BIN -v` (`/usr/bin/node`, celui des instances), autre arch, autre libc, glibc du build **plus
   récente** que celle du serveur (une plus ancienne est normale : runner Ubuntu 24.04, glibc 2.39 ; serveur 26.04, 2.43),
   ou serveur qui ne respecte plus `EXPECTED_NODE_MAJOR` / `EXPECTED_ARCH`. Il affiche les deux versions de Node (mineure
   comprise) ;
2. **en tant que `onlycase`** (root ne fait que lui passer le tarball sur l'entrée standard, il n'écrit rien dans
   `releases/`) : crée `releases/<sha>-<date>` (refus si le nom existe), décompresse (`--no-same-owner
   --no-same-permissions`, bits setuid retirés), vérifie `SHA256SUMS` contre le `MANIFEST`, que les fichiers sur disque
   sont **exactement** ceux de `SHA256SUMS` et les liens exactement ceux de `SYMLINKS` (chacun résolu dans la release),
   rien d'autre (fifo, périphérique), puis la somme de chaque fichier ; `REVISION`, lie `.env`, charge sharp et lance
   `prisma --version` (qui exécute le schema engine) ;
3. `pg_dump`, `prisma migrate deploy` avec le CLI de la release (`node node_modules/prisma/build/index.js`) ;
4. arrête l'instance au repos (fin de sa fenêtre de retour arrière), démarre la nouvelle, mêmes vérifications, bascule,
   drainage, nettoyage que le mode source.

Root n'ouvre jamais lui-même un fichier d'une release (elles appartiennent à l'application, qui pourrait y remplacer
`REVISION` par un lien vers `/etc/shadow`, `/dev/zero` ou une fifo) : `REVISION`, pour `status`, le journal et la
vérification, est lu par `onlycase`, 64 octets au plus en 5 s, et seul un sha de commit est affiché (sinon « ? ») ; le
reste (`SHA256SUMS`, `SYMLINKS`, les fichiers) n'est lu que par `onlycase`. Le `MANIFEST` est lu avant décompression,
depuis l'upload de root, 4 Kio au plus.

Dossier de travail : la commande forcée démarre dans le home de `deploy` (0700) et `runuser` le garde ; l'application
ne peut pas l'utiliser (`find -exec` y échouait : « Failed to restore initial working directory », premier déploiement en
mode release). Le script commence donc par `cd /`, travaille en chemins absolus et ne se place dans la release que pour
les outils qui en ont besoin (npm, prisma, `node -e`, le smoke test) ; `pg_dump` part de `/`. Au début de chaque
déploiement, sous le verrou, les releases qu'aucun slot ne référence (laissées par un run tué) sont supprimées, comme
après une bascule (un lien symbolique planté dans `releases/` est supprimé, jamais suivi).

Un refus à l'étape 1 ne touche à rien (ni systemctl, ni slot, ni release). Un échec ensuite est nettoyé comme en mode
source (instance en ligne intacte, release supprimée).

Configuration, dans `/etc/default/onlycase-deploy` (facultative ; vides par défaut = « ce que dit le serveur ») :

```sh
EXPECTED_NODE_MAJOR=22   # le major de /usr/bin/node attendu ; s'il change (mise à jour apt), refus jusqu'à alignement
EXPECTED_ARCH=x64        # process.arch attendu
# NODE_BIN=/usr/bin/node # le node des instances (ExecStart de onlycase@.service) : ne changer qu'avec l'unité
# Limites (valeurs par défaut) :
# MAX_RELEASE_BYTES=419430400     # 400 Mio : taille du tarball reçu (aujourd'hui ~115 Mo)
# MAX_UNPACKED_BYTES=1610612736   # 1,5 Gio : taille décompressée (aujourd'hui ~370 Mo)
# MIN_FREE_BYTES=3221225472       # 3 Gio libres sur /srv après décompression
# UPLOAD_TIMEOUT=600              # secondes pour recevoir le tarball (le verrou est tenu pendant ce temps)
# MAX_MEMBERS=50000               # membres du tarball (aujourd'hui ~18k avec les dossiers)
# LIST_TIMEOUT=120                # secondes pour lister le tarball
# INCOMING_DIR=/var/lib/onlycase-deploy/incoming   # dossier d'upload de root (0700)
```

Vérifier à la main qu'une release convient au serveur :

```sh
node -v; node -p 'process.versions.modules + " " + process.arch'; getconf GNU_LIBC_VERSION; openssl version
tar -xzOf release.tar.gz ./MANIFEST          # NODE_VERSION (même major), NODE_ABI, ARCH, GLIBC (≤ celle du serveur)
```

L'artefact `release` d'un run se télécharge depuis la page du run (ou `gh run download <id> -n release`) ; le déployer à la
main : `sudo onlycase-deploy release <sha> "$(cat release.tar.gz.sha256)" < release.tar.gz`.

### Mise en place (pour la session [TASKS])

Le compte `deploy`, sa clé, sa commande forcée et la règle sudo **ne changent pas** : seul le script installé change. Le
nouveau script accepte encore l'envoi actuel de la CI (`<sha>` seul, mode source) : l'installer **avant** de fusionner la
branche. Dans l'autre ordre, le premier déploiement échouerait sans rien toucher (« usage », sortie 2) et il suffirait
d'installer le script puis de relancer le workflow.

**1. Vérifier le serveur** (lecture seule, à noter dans le compte rendu) :

```sh
node -v                                  # v22.x : le major de .nvmrc
node -p 'process.versions.modules'       # 127 pour Node 22
node -p 'process.arch'                   # x64
getconf GNU_LIBC_VERSION                 # ≥ 2.39 (celle du runner)
openssl version                          # 3.x (libssl.so.3, pour le schema engine debian-openssl-3.0.x)
readlink -f "$(command -v node)"         # /usr/bin/node, celui de onlycase@.service
df -h /srv                               # une release ≈ 0,5 Go décompressée + le tarball pendant le déploiement
sudo grep -E '^(GOOGLE|BING)_SITE_VERIFICATION=' /srv/onlycase/.env   # valeurs à recopier à l'étape 3
```

**2. Installer le script** (après la fusion de la branche dans une copie locale, ou depuis la branche) :

```sh
# sur la machine qui a le dépôt
git archive --format=tar.gz <sha de la branche> deploy | ssh ubuntu@serveur 'rm -rf ~/cirel && mkdir ~/cirel && tar -xz -C ~/cirel'
# sur le serveur
sudo cp -a /usr/local/sbin/onlycase-deploy /root/onlycase-deploy.pre-release
sudo install -m 0755 -o root -g root ~/cirel/deploy/systemd/onlycase-deploy.sh /usr/local/sbin/onlycase-deploy
```

Vérifier : `sudo onlycase-deploy status` (inchangé) ; `sudo onlycase-deploy release x; echo $?` → l'usage et `2`, rien
d'autre ; `bash ~/cirel/deploy/systemd/test-deploy-switch.sh` (en utilisateur normal, sans sudo : tout est simulé) →
« 86/86 scenarios passed ». Rien à créer : le script crée `/var/lib/onlycase-deploy/incoming` (root, 0700) au
premier déploiement en mode release (pour l'enlever en annulant : `sudo rm -rf /var/lib/onlycase-deploy`).

Annuler : `sudo install -m 0755 -o root -g root /root/onlycase-deploy.pre-release /usr/local/sbin/onlycase-deploy`.

**3. Variables du dépôt** pour les balises de vérification (seulement celles que l'étape 1 a trouvées) :

```sh
gh variable set GOOGLE_SITE_VERIFICATION -R pulk66-s/onlycase --body '<valeur>'
gh variable set BING_SITE_VERIFICATION -R pulk66-s/onlycase --body '<valeur>'
```

Vérifier : `gh variable list -R pulk66-s/onlycase`. Annuler : `gh variable delete <NOM> -R pulk66-s/onlycase`.

**4. Configurer les attentes** (`/etc/default/onlycase-deploy` peut déjà exister, pour `ROLLBACK_WINDOW`) :

```sh
sudo cp -a /etc/default/onlycase-deploy /root/onlycase-deploy.default.pre-release 2>/dev/null || true
printf 'EXPECTED_NODE_MAJOR=22\nEXPECTED_ARCH=x64\n' | sudo tee -a /etc/default/onlycase-deploy >/dev/null
```

Vérifier : `cat /etc/default/onlycase-deploy` ; `sudo onlycase-deploy status` marche toujours (le fichier est lu par bash).

Annuler : `sudo sed -i '/^EXPECTED_\(NODE_MAJOR\|ARCH\)=/d' /etc/default/onlycase-deploy` (ou remettre la copie de
`/root`, ou supprimer le fichier s'il n'existait pas).

**5. Fusionner, puis suivre le premier déploiement** :

```sh
sudo tail -f /var/log/onlycase-deploy.log     # « (release mode) », « release: node v22.22.1 … server: node v22.22.1 … », pas de « Installing and building »
sudo onlycase-deploy status
ls /srv/onlycase/releases/*/                  # la nouvelle : .next MANIFEST REVISION SHA256SUMS deploy node_modules prisma … (pas de src/)
curl -s https://onlycase.fr/ | grep -o '<meta name="google-site-verification"[^>]*>'   # si la variable est posée
free -m                                       # plus de pic de build
```

Annuler (revenir au build sur le serveur) : lancer le workflow « Deploy » à la main avec `deploy_mode: source`, ou
revenir sur le commit de la CI ; le nouveau script sert les deux modes, il peut rester.

---

## Migration du serveur (pour la session [TASKS])

Point de départ : `onlycase.service` sert `/srv/onlycase/app` sur 127.0.0.1:3000, nginx fait `proxy_pass` vers
`127.0.0.1:3000`. Arrivée : `onlycase@3001` en ligne, `onlycase@3000` libre pour le prochain déploiement. Chaque étape a
sa vérification et son annulation ; aucune ne coupe le site (le trafic ne change d'instance qu'à l'étape 5, par un reload
nginx). Dans les commandes, `SITE` = le fichier du site dans `/etc/nginx/sites-available/`.

### 0. Préparer (rien ne change)

Récupérer les fichiers de la branche fusionnée sur le serveur :

```sh
# sur la machine qui a le dépôt
git archive --format=tar.gz <sha de main> deploy | ssh ubuntu@serveur 'rm -rf ~/bg && mkdir ~/bg && tar -xz -C ~/bg'
```

Vérifications (à noter dans le compte rendu) :

```sh
grep -nE '^(PORT|HOSTNAME)=' /srv/onlycase/.env           # sans effet sur le modèle (ExecStart les impose), mais à savoir
grep -n '^STORAGE_DIR=' /srv/onlycase/.env                 # doit valoir "/srv/onlycase/storage" : hors des releases, sinon les médias suivraient la release
free -m; systemctl show onlycase -p MemoryCurrent          # mémoire libre vs une instance (fenêtre de 10 min : il en faut 2)
df -h /srv; sudo du -sh /srv/onlycase/app                  # l'étape 2 copie la release : il faut sa taille en plus
ss -ltn | grep -E ':300[01] '                              # seul :3000 doit écouter
grep -rn 'proxy_pass\|proxy_set_header Host' /etc/nginx/sites-enabled/
sudo grep -rln 'onlycase.service\|/srv/onlycase/app' /etc/systemd /usr/local/sbin /etc/cron* 2>/dev/null
cat /srv/onlycase/app/REVISION; ls /srv/onlycase/app/deploy/systemd/smoke-standalone.sh
```

- La dernière commande `grep -rln` liste ce qui dépend encore de `onlycase.service` ou de `/srv/onlycase/app` (en
  dehors de l'unité et du script de déploiement) : `/srv/onlycase/app` restera valable (lien symbolique, étape 6), mais
  un `systemctl restart onlycase` ailleurs devra viser `onlycase@<port en ligne>`.
- Le site doit avoir `proxy_set_header Host $host;` (sinon l'upstream nommé changerait l'en-tête Host).

Geler les déploiements pendant la migration : ne rien fusionner sur main, et tenir le verrou dans un terminal à part (un
déploiement de la CI échouerait alors aussitôt avec « another deploy is running », sans rien toucher ; le relancer après) :

```sh
tmux new -s bg-freeze 'sudo flock /run/onlycase-deploy.lock sleep infinity'    # Ctrl-C (tmux attach -t bg-freeze) à l'étape 8
```

Le gel tient tant que ce processus vit : si le terminal (ou la connexion ssh) qui le porte meurt, le verrou est rendu
**sans prévenir** et un push sur main déploierait en pleine migration. D'où tmux (ou screen), qui survit à une déconnexion ;
vérifier de temps en temps qu'il tient : `sudo flock -n /run/onlycase-deploy.lock true && echo "GEL PERDU"`.

### 1. Installer le modèle d'unité (rien ne démarre)

```sh
sudo install -m 0644 -o root -g root ~/bg/deploy/systemd/onlycase@.service /etc/systemd/system/onlycase@.service
sudo systemctl daemon-reload
```

Vérifier : `systemctl cat onlycase@3001` affiche l'unité ; `sudo systemd-analyze verify onlycase@3001.service` ne signale
rien de bloquant (un avertissement sur le dossier de travail absent est normal avant l'étape 2) ;
`systemctl is-active onlycase` → `active`.

Annuler : `sudo rm /etc/systemd/system/onlycase@.service && sudo systemctl daemon-reload`.

### 2. Créer releases/ et slots/ à partir de la release en ligne

Une **copie** (pas un déplacement : le serveur en marche charge encore des fichiers de `/srv/onlycase/app`).

```sh
REV=$(cat /srv/onlycase/app/REVISION)
sudo install -d -o onlycase -g onlycase /srv/onlycase/releases /srv/onlycase/slots
sudo cp -a /srv/onlycase/app /srv/onlycase/releases/$REV-migrated
sudo ln -sfn /srv/onlycase/releases/$REV-migrated /srv/onlycase/slots/3001
```

Vérifier : `cat /srv/onlycase/slots/3001/REVISION` = `$REV` ; `ls -l /srv/onlycase/slots/3001/.env` → `/srv/onlycase/.env` ;
`ls /srv/onlycase/slots/3001/.next/standalone/server.js /srv/onlycase/slots/3001/.next/standalone/.next/static` ;
`df -h /srv`.

Annuler : `sudo rm -rf /srv/onlycase/slots /srv/onlycase/releases`.

### 3. Démarrer `onlycase@3001` à côté (toujours sans trafic)

```sh
sudo systemctl enable --now onlycase@3001
```

Activée dès maintenant (pas à l'étape 6) : si la machine redémarre entre les étapes 5 et 6, `onlycase@3001`, que nomme alors
l'upstream, démarre au boot (avec `onlycase.service`, sur :3000, sans gêne).

Les deux instances font tourner les tâches de fond en même temps : c'est sans risque (section « Tâches de fond »).

Vérifier :

```sh
systemctl is-active onlycase@3001; systemctl is-enabled onlycase@3001   # active, enabled
journalctl -u onlycase@3001 -n 20 --no-pager
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3001/            # 200
LANG_ES=$(curl -s http://127.0.0.1:3001/api/flags | grep -q '"lang_es":true' && echo on || echo off)
sudo -u onlycase env SMOKE_LANG_ES=$LANG_ES bash /srv/onlycase/slots/3001/deploy/systemd/smoke-standalone.sh 3001   # « all checks passed »
free -m
```

Annuler (après avoir annulé l'étape 5 si elle a eu lieu : l'upstream doit nommer :3000) :
`sudo systemctl disable --now onlycase@3001`.

### 4. Passer nginx par l'upstream, toujours vers :3000 (le trafic ne change pas)

```sh
sudo install -m 0644 -o root -g root ~/bg/deploy/nginx/onlycase-upstream.conf /etc/nginx/onlycase-upstream.conf   # server 127.0.0.1:3000;
sudo cp -a /etc/nginx/sites-available/SITE /root/SITE.pre-bluegreen
sudoedit /etc/nginx/sites-available/SITE
#   - en tête du fichier, hors de tout server { } :
#       upstream onlycase_app {
#           include /etc/nginx/onlycase-upstream.conf;
#       }
#   - chaque « proxy_pass http://127.0.0.1:3000; » devient « proxy_pass http://onlycase_app; »
#   (voir ~/bg/deploy/nginx/onlycase-site.snippet.conf)
sudo nginx -t && sudo systemctl reload nginx
```

Vérifier :

```sh
grep -n 'proxy_pass' /etc/nginx/sites-available/SITE              # plus aucun 127.0.0.1:3000
curl -s -o /dev/null -w '%{http_code}\n' https://onlycase.fr/      # 200
curl -s -H 'Accept-Language: fr' https://onlycase.fr/ | grep -o '<html[^>]* lang="[^"]*"' | grep -o 'lang="[^"]*"'   # lang="fr"
curl -sI https://onlycase.fr/en | grep -i '^location'              # / (pas de localhost ni de onlycase_app)
sudo tail -n 20 /var/log/nginx/error.log
```

Annuler : `sudo cp -a /root/SITE.pre-bluegreen /etc/nginx/sites-available/SITE && sudo nginx -t && sudo systemctl reload nginx && sudo rm /etc/nginx/onlycase-upstream.conf`.

### 5. Basculer le trafic sur `onlycase@3001`

```sh
printf 'server 127.0.0.1:3001;\n' | sudo tee /etc/nginx/onlycase-upstream.conf.new >/dev/null
sudo mv /etc/nginx/onlycase-upstream.conf.new /etc/nginx/onlycase-upstream.conf
sudo nginx -t && sudo systemctl reload nginx
```

Vérifier : les mêmes `curl` qu'à l'étape 4, puis que les requêtes arrivent bien sur :3001 et plus sur :3000 :

```sh
for i in 1 2 3 4 5; do curl -s -o /dev/null https://onlycase.fr/; done
sudo ss -tn state established '( dport = :3001 )' | head; sudo ss -tn state time-wait '( dport = :3001 or dport = :3000 )' | head
```

(des connexions récentes vers :3001, plus aucune nouvelle vers :3000). Se connecter au site, ouvrir une page membre.

Annuler : la même chose avec `3000` (`printf 'server 127.0.0.1:3000;\n' | …`, `mv`, `nginx -t && reload`).

### 6. Retirer `onlycase.service`

```sh
sudo systemctl stop onlycase.service        # SIGTERM : il draine ses dernières requêtes (≤ 20 s)
sudo systemctl disable onlycase.service     # onlycase@3001 est activé depuis l'étape 3
sudo mv /srv/onlycase/app /srv/onlycase/app.single
sudo ln -s /srv/onlycase/releases/$REV-migrated /srv/onlycase/app
```

(Si le shell de l'étape 2 est fermé : `REV=$(cat /srv/onlycase/app.single/REVISION)` avant la dernière ligne.)

Vérifier : `systemctl is-active onlycase` → `inactive` ; `systemctl is-enabled onlycase onlycase@3001` → `disabled`,
`enabled` ; `ss -ltn | grep -E ':300[01] '` → seul :3001 ; `readlink /srv/onlycase/app` → la release copiée ;
`curl -s -o /dev/null -w '%{http_code}\n' https://onlycase.fr/` → 200. Mettre à jour ce que l'étape 0 a trouvé
(`systemctl restart onlycase` ailleurs, etc.).

Annuler :

```sh
sudo rm /srv/onlycase/app && sudo mv /srv/onlycase/app.single /srv/onlycase/app
sudo systemctl enable --now onlycase.service
# puis l'annulation de l'étape 5 (upstream vers 3000), puis celle de l'étape 3 (onlycase@3001 désactivé et arrêté)
```

### 7. Installer le nouveau script de déploiement

Le script installé est la seule chose que la CI appelle ; le compte `deploy`, sa clé et sa règle sudo ne changent pas.

```sh
sudo cp -a /usr/local/sbin/onlycase-deploy /root/onlycase-deploy.single
sudo install -m 0755 -o root -g root ~/bg/deploy/systemd/onlycase-deploy.sh /usr/local/sbin/onlycase-deploy
```

(Équivalent : `sudo bash ~/bg/deploy/systemd/setup.sh "<clé publique actuelle>"`, qui réinstalle aussi le modèle d'unité
et réécrit à l'identique la clé et la règle sudo ; la clé : `sudo grep -oE '(ssh-ed25519|ssh-rsa|ecdsa-[^ ]+) .*' ~deploy/.ssh/authorized_keys`.)

Vérifier : `sudo onlycase-deploy status` → `live: :3001 (<REV>)`, `:3001 active …`, `:3000 inactive (no release)`.
`sudo visudo -cf /etc/sudoers.d/onlycase-deploy` → OK.

Annuler : `sudo install -m 0755 /root/onlycase-deploy.single /usr/local/sbin/onlycase-deploy` (l'ancien script ne connaît
que `/srv/onlycase/app` et `onlycase.service` : annuler aussi l'étape 6).

### 8. Premier déploiement blue-green, puis essai du retour arrière

Lâcher le verrou de l'étape 0 (Ctrl-C), puis relancer le dernier workflow « Deploy » (ou pousser sur main). Il doit aller
sur :3000 :

```sh
sudo onlycase-deploy status                 # live: :3000 (<nouveau sha>), :3001 active (fenêtre de retour arrière)
systemctl list-timers 'onlycase-stop-*'     # arrêt de :3001 dans ~10 min
curl -s -o /dev/null -w '%{http_code}\n' https://onlycase.fr/
```

Essayer le retour arrière pendant la fenêtre (sans coupure, dans les deux sens) :

```sh
sudo onlycase-deploy rollback               # live: :3001 (REV), immédiat
sudo onlycase-deploy rollback               # live: :3000 (nouveau sha) de nouveau
```

Après chaque commande : `sudo onlycase-deploy status` et le `curl` public. Dix minutes plus tard, `:3001` est `inactive`
(`journalctl -u onlycase@3001 -n 5` montre l'arrêt propre).

Annuler : `sudo onlycase-deploy rollback` remet la release d'avant en ligne ; pour revenir à l'ancien système, annuler
les étapes 7, 6, 5, 4, 3, 2, 1 dans cet ordre (après avoir remis le trafic sur :3001, la release copiée).

### 9. Nettoyage (quelques jours plus tard, irréversible)

```sh
sudo rm /etc/systemd/system/onlycase.service && sudo systemctl daemon-reload
sudo rm -rf /srv/onlycase/app.single /srv/onlycase/app.prev /srv/onlycase/app.next
```

`releases/<REV>-migrated` disparaît tout seul au deuxième déploiement (plus aucun slot ne la référence). Garder
`/root/SITE.pre-bluegreen` et `/root/onlycase-deploy.single` tant qu'on veut pouvoir revenir en arrière.
