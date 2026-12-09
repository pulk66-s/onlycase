# Surveillance de la production (`onlycase-monitor`)

Un petit service de surveillance tourne sur le serveur de production, toutes les minutes, sous systemd. Il alerte **une
seule fois** par incident, puis envoie « rétabli » quand l'incident est terminé. Il est fait uniquement de bash, coreutils,
awk, curl, journalctl et systemctl : pas de node, rien de l'app. Il alerte donc **même quand l'app est tombée**.

| Fichier du dépôt | Installé en |
| --- | --- |
| [`deploy/monitor/onlycase-monitor.sh`](../deploy/monitor/onlycase-monitor.sh) | `/usr/local/sbin/onlycase-monitor` |
| [`deploy/monitor/onlycase-monitor.service`](../deploy/monitor/onlycase-monitor.service) | `/etc/systemd/system/onlycase-monitor.service` |
| [`deploy/monitor/onlycase-monitor.timer`](../deploy/monitor/onlycase-monitor.timer) | `/etc/systemd/system/onlycase-monitor.timer` |
| [`deploy/monitor/onlycase-monitor.default`](../deploy/monitor/onlycase-monitor.default) | `/etc/default/onlycase-monitor` (seuils, canal) |
| [`deploy/monitor/test-monitor.sh`](../deploy/monitor/test-monitor.sh) | (tests, rien à installer) |

## Ce qui est surveillé

| Check | Mauvais quand (valeurs par défaut) |
| --- | --- |
| `nginx_5xx` | au moins 20 réponses 5xx en 5 min dans `/var/log/nginx/access.log` (format `combined`) |
| `journal_errors` | « Failed to proxy », « EPROTO », « ⨯ » ou « [identity-retention] » (flag `retainDeletedIdentity` activé sans `IDENTITY_RETENTION_KEY` valable, voir docs/RETENTION.md) dans le journal de `onlycase@3000` et `onlycase@3001` dans les 15 dernières min |
| `restarts` | au moins 3 **redémarrages automatiques après un crash** en 15 min, sur l'une ou l'autre instance (voir ci-dessous) |
| `client_errors` | au moins 10 lignes « [client-error] » en 15 min dans le même journal (erreurs JavaScript des visiteurs, flag `clientErrors` ; voir ci-dessous) |
| `site_app` | `GET /` sur le port en ligne (lu dans `/etc/nginx/onlycase-upstream.conf`) avec `Host: onlycase.fr` et `X-Forwarded-Proto: https`, autre chose que 200 **deux passages de suite** |
| `site_nginx` | `GET https://onlycase.fr/` à travers le nginx local (`--resolve onlycase.fr:443:127.0.0.1`), autre chose que 200 deux passages de suite |
| `disk` | `/` ou `/srv` au-dessus de 85 % |
| `backup` | l'unité de sauvegarde (`BACKUP_UNIT`, par défaut `onlycase-backup.service`) a un `Result` autre que `success`, ou aucune exécution réussie depuis 26 h |

**Ce que compte `restarts`.** Seuls les redémarrages que systemd fait de lui-même (`Restart=always`) quand le processus
meurt sont comptés.

- **Signal principal : la ligne de systemd** « onlycase@3001.service: Scheduled restart job, restart counter is at N. ».
  - systemd ne l'écrit que pour un redémarrage automatique, jamais pour un `systemctl start`, `stop` ou `restart`. Les
    démarrages et arrêts de `onlycase-deploy` (nouvelle instance, ancienne arrêtée après la fenêtre, retour arrière) ne
    comptent donc jamais.
  - Elle arrive par le même et unique `journalctl` du passage : `-u onlycase@<port>.service` inclut les lignes de
    systemd sur l'unité.
- **Second signal :** la hausse de `NRestarts` de l'instance en ligne, qui compte les mêmes redémarrages.
- **Pas de double compte :** par passage, c'est le plus grand des deux signaux qui compte, jamais leur somme. Un crash
  (« Main process exited, code=… », « Failed with result », « Scheduled restart job », « Started ») compte donc **une**
  fois.
- **Pas de surveillance des déploiements :** sans cette ligne, un déploiement est invisible pour ce check. Il n'y a rien
  à lire dans le journal des déploiements ni de verrou à surveiller.
- **Historique :** les premières versions comptaient aussi les lignes « Started onlycase@… ». Trois déploiements en
  15 min donnaient donc une fausse alerte (2 décembre, #65 à #67).

La règle des deux échecs de suite (timeouts de 8 s) absorbe la bascule d'un déploiement blue-green. Quand le site ne
répond pas, l'alerte cite aussi les trois dernières lignes de `/var/log/onlycase-deploy.log`.

**Ce que compte `client_errors`.** Avec le flag `clientErrors` (coupé par défaut), les pages envoient les erreurs JavaScript
des visiteurs à `POST /api/client-errors` ; l'app les range dans la table `ClientError` (une ligne par erreur et par jour,
sans donnée personnelle) et écrit dans son journal une ligne courte
`[client-error] fp=<8 hex> n=<compte du jour> path=/… msg=<message nettoyé>` quand une erreur est **nouvelle pour la
journée** (`n=1`), puis à son 10e, 100e, 1000e… rapport du jour. Une avalanche de la même erreur donne donc quelques
lignes, pas des milliers.

- Le check compte ces lignes dans **le même et unique `journalctl`** du passage (même `awk`, aucun processus de plus).
  Elles ne comptent jamais comme `journal_errors`, même si leur message contient « EPROTO ».
- Mauvais à partir de `CLIENT_ERRORS_THRESHOLD` lignes (10) en `CLIENT_ERRORS_WINDOW_MIN` minutes (15) ; l'alerte cite
  les dernières lignes. Flag coupé : aucune ligne, le check reste bon.
- Pourquoi 10 en 15 min : en bêta, quelques erreurs distinctes par jour sont le bruit de fond. Un déploiement renomme
  les fichiers `/_next/static`, donc les erreurs qui reviennent réapparaissent comme nouvelles dans l'heure qui suit : le
  seuil reste au-dessus de ce bruit. 10 erreurs **différentes** (ou une erreur qui passe 1, 10, 100 en un quart
  d'heure, ce qui fait 3 lignes) signalent une version cassée. À relever si les alertes suivent chaque déploiement.
- Le détail : `SELECT "day", "count", "message", "frames", "path", "browser" FROM "ClientError" ORDER BY "lastSeen" DESC`.

**Lecture des journaux, sans tout relire à chaque minute :**

- **nginx** : un curseur en octets (`inode offset`, dans `nginx.cursor`). Seules les lignes complètes sont consommées.
  Après une rotation (l'inode change), la fin de `access.log.1` (le même inode, que `delaycompress` laisse en clair) est
  lue, puis le nouveau fichier depuis le début. Si `.1` est déjà compressé, la fin est perdue et une ligne le dit dans le
  journal. Un fichier tronqué sur place (`copytruncate`) est relu depuis 0.
- **journald** : `--cursor-file` (le curseur de journald dans `journal.cursor`). Si journalctl échoue (curseur invalide),
  le curseur est remis à zéro.
- **Premier passage** : les curseurs sont posés à la fin des journaux, sans rien analyser. Il n'y a donc pas d'avalanche
  d'alertes sur l'historique.
- Les comptes de chaque passage sont gardés par fenêtre (`*.buckets`). Un incident « 5xx » ou « journal » se termine
  quand la fenêtre redescend sous le seuil.

## Alertes : une par incident

- Un fichier d'état par check dans `/var/lib/onlycase-monitor` (root, 0700).
- Quand un check devient mauvais, un incident s'ouvre et **une** alerte part. Rien ne repart tant qu'il reste mauvais,
  sauf un **rappel toutes les 6 h** (`REMIND_HOURS`, 0 = jamais). Un seul « RÉTABLI » part quand il redevient bon, avec
  la durée de l'incident.
- Tous les messages d'un même passage partent dans **un seul e-mail**. Le sujet ressemble à
  `[OnlyCase] ALERTE (1), rétabli (1) : Disque ; Site, instance en ligne`.
- **Si le canal échoue** (SMTP injoignable…), l'échec est écrit dans le journal du service
  (`ALERT CHANNEL FAILED … will retry next pass`, avec l'erreur de curl), et rien n'est marqué comme envoyé : le passage
  suivant réessaie. Si un incident se termine avant que son alerte ait pu partir, le « rétabli » le dit et donne le
  détail de l'incident.

### Choix du canal : e-mail par curl (my_world en option)

- **E-mail, par défaut.** Le script lit `SMTP_URL` et `MAIL_FROM` dans `/srv/onlycase/.env` : ce sont les variables de
  l'app (`src/server/mail.ts`, nodemailer). Il ne source jamais ce fichier, il en lit seulement ces deux lignes. Il
  envoie ensuite avec le support SMTP de curl.
  - Il ne dépend que du serveur SMTP déjà utilisé par l'app : ni l'app, ni node, ni la base ne sont nécessaires.
  - La forme de nodemailer est comprise : `smtps://` (465), `smtp://` (587, STARTTLS exigé sauf vers localhost),
    `?secure=true`, identifiants encodés en `%xx`.
  - Les identifiants passent par une config curl sur un tube (`-K`), jamais sur la ligne de commande.
  - `ALERT_SMTP_URL` et `ALERT_FROM` dans `/etc/default/onlycase-monitor` permettent d'utiliser un autre compte.
- **my_world, en option seulement.** Le dépôt ne connaît qu'une API « push » : `POST $MY_WORLD_API_URL/tasks` avec un
  jeton Bearer (`src/server/my-world.ts`), qui reste inactive en production. my_world tourne sur le PC de Hugo et c'est lui
  qui **interroge** OnlyCase (`/api/admin/feedback?since=`, `/api/feature-requests?since=`) : le serveur ne peut pas le
  joindre. Le canal existe quand même parce qu'il coûte peu (`ALERT_CHANNEL=mail,my_world`, une tâche par message, titre =
  sujet) :
  - il sert le jour où my_world aura une URL joignable ;
  - le message est considéré comme envoyé dès qu'**un** des canaux l'a pris ;
  - my_world n'a pas de clé d'idempotence : une requête qui expire après avoir été acceptée peut créer la tâche deux fois.

## Mise en place (pour la session [TASKS])

Toutes les commandes sont réversibles (voir « Désactiver / désinstaller »). Rien ne touche nginx, l'app ni ses unités.

### 0. Vérifier sur le serveur (lecture seule, à noter dans le compte rendu)

```sh
# L'unité de la sauvegarde nocturne (le timer de 03:30 UTC) : son nom va dans BACKUP_UNIT
systemctl list-timers --all --no-pager | grep -i backup          # colonne ACTIVATES : p. ex. onlycase-backup.service
grep -rl onlycase-backup /etc/systemd/system/ 2>/dev/null
systemctl show <unité> -p Result -p ExecMainStatus -p ExecMainExitTimestamp --timestamp=unix   # Result=success, une date récente
# Le journal d'accès de nginx et son format (pas de log_format personnalisé = combined)
grep -rn 'access_log\|log_format' /etc/nginx/nginx.conf /etc/nginx/sites-enabled/
grep -n 'delaycompress\|copytruncate\|rotate' /etc/logrotate.d/nginx   # delaycompress : access.log.1 reste en clair
# Le SMTP de l'app (ne pas afficher les valeurs)
sudo grep -c '^SMTP_URL=' /srv/onlycase/.env; sudo grep '^MAIL_FROM=' /srv/onlycase/.env
curl --version | head -1; df -h / /srv
```

Si le site a son propre `access_log` (par exemple `/var/log/nginx/onlycase.access.log`), le mettre dans
`NGINX_ACCESS_LOG` à l'étape 2. Si le site utilise un autre `log_format`, il faut que le statut soit toujours le premier
mot après la requête entre guillemets, comme dans `combined`.

### 1. Installer (rien ne démarre)

```sh
# sur la machine qui a le dépôt
git archive --format=tar.gz <sha> deploy/monitor | ssh ubuntu@serveur 'rm -rf ~/mon && mkdir ~/mon && tar -xz -C ~/mon'
# sur le serveur
bash ~/mon/deploy/monitor/test-monitor.sh            # en utilisateur normal, tout est simulé : « 112/112 checks passed »
sudo install -m 0755 -o root -g root ~/mon/deploy/monitor/onlycase-monitor.sh /usr/local/sbin/onlycase-monitor
sudo install -m 0644 -o root -g root ~/mon/deploy/monitor/onlycase-monitor.service ~/mon/deploy/monitor/onlycase-monitor.timer /etc/systemd/system/
[ -e /etc/default/onlycase-monitor ] || sudo install -m 0600 -o root -g root ~/mon/deploy/monitor/onlycase-monitor.default /etc/default/onlycase-monitor
sudo systemctl daemon-reload
sudo systemd-analyze verify /etc/systemd/system/onlycase-monitor.service /etc/systemd/system/onlycase-monitor.timer   # rien
```

### 2. Configurer

```sh
sudo sed -i 's/^ALERT_EMAIL_TO=.*/ALERT_EMAIL_TO=<adresse de Hugo>/' /etc/default/onlycase-monitor
# seulement si l'étape 0 a trouvé un autre nom :
echo 'BACKUP_UNIT=<unité>.service' | sudo tee -a /etc/default/onlycase-monitor >/dev/null
# seulement si le site a son propre journal d'accès :
echo 'NGINX_ACCESS_LOG=/var/log/nginx/<fichier>' | sudo tee -a /etc/default/onlycase-monitor >/dev/null
sudo cat /etc/default/onlycase-monitor | grep -v '^#' | grep .
```

### 3. Alerte de test

```sh
sudo onlycase-monitor --test-alert        # « test alert sent (mail) », sortie 0 ; l'e-mail « [OnlyCase] test de l'alerte » arrive
```

Ensuite, le même test **depuis le bac à sable du service**. Il vérifie que la résolution DNS et le SMTP marchent sous
`ProtectSystem=strict` et les autres restrictions :

```sh
sudo install -d -m 0700 /var/lib/onlycase-monitor && sudo touch /var/lib/onlycase-monitor/test-alert
sudo systemctl start onlycase-monitor.service
journalctl -u onlycase-monitor -n 20 --no-pager     # « test alert sent (mail) » ; un 2e e-mail de test arrive
```

Ce premier passage pose aussi les curseurs (nginx, journald), sans rien analyser.

En cas d'échec, le journal donne l'erreur de curl (`mail: curl: (67) Login denied`, `(7) Failed to connect`…). Pour
essayer un autre compte : `ALERT_SMTP_URL=` dans `/etc/default/onlycase-monitor`.

### 4. Activer

```sh
sudo systemctl enable --now onlycase-monitor.timer
```

### 5. Vérifier

```sh
systemctl list-timers --no-pager onlycase-monitor.timer   # prochain passage dans moins d'une minute
sudo onlycase-monitor --status                            # les 7 checks « ok », silence off, curseurs posés
journalctl -u onlycase-monitor --since -10min --no-pager  # silencieux tant que tout va bien (seulement les changements d'état et les erreurs)
systemctl show onlycase-monitor.service -p MemoryPeak -p ExecMainStatus   # quelques Mo, 0
```

Un vrai déclenchement sans risque : le check disque avec un seuil abaissé quelques minutes. Il envoie une alerte, puis
« rétabli » :

```sh
echo 'DISK_MAX_PCT=1' | sudo tee -a /etc/default/onlycase-monitor >/dev/null   # alerte « Disque » au passage suivant
sleep 90; sudo onlycase-monitor --status                                       # disk bad, alerted
sudo sed -i '/^DISK_MAX_PCT=1$/d' /etc/default/onlycase-monitor                # « RÉTABLI · Disque » au passage suivant
```

## Maintenance : rendre l'alerte muette

```sh
sudo onlycase-monitor --silence 2h     # ou 30m, 1d : rien n'est envoyé ni enregistré jusque-là
sudo onlycase-monitor --unsilence      # fin anticipée
sudo touch /var/lib/onlycase-monitor/silence    # muet sans fin, jusqu'au rm du fichier
```

Pendant le silence :

- les curseurs avancent toujours : les 5xx et les erreurs de la maintenance ne seront pas lus plus tard comme de
  nouveaux incidents ;
- l'état des checks ne change pas.

À la fin du silence, un problème toujours présent (disque plein, site qui ne répond pas) donne une alerte. Un incident
ouvert avant le silence et terminé pendant donne son « rétabli ».

Pour un déploiement normal, aucun silence n'est nécessaire.

## Désactiver / désinstaller

```sh
sudo systemctl disable --now onlycase-monitor.timer           # arrêt (réactiver : enable --now)
# désinstallation complète :
sudo rm -f /etc/systemd/system/onlycase-monitor.service /etc/systemd/system/onlycase-monitor.timer /usr/local/sbin/onlycase-monitor
sudo systemctl daemon-reload
sudo rm -rf /var/lib/onlycase-monitor                           # état et curseurs
sudo rm -f /etc/default/onlycase-monitor                        # configuration (à garder pour une réinstallation)
```

## Ressources

- Le service est un `oneshot`, `Nice=10`, en E/S `idle`, avec `CPUQuota=50%`, `MemoryMax=64M` et `MemorySwapMax=0`.
- Bac à sable :
  - `ProtectSystem=strict` ; seul `/var/lib/onlycase-monitor` est en écriture (`ReadWritePaths`) ;
  - `ProtectHome`, `PrivateTmp`, `PrivateDevices`, `NoNewPrivileges` ;
  - comme seule capacité, `CAP_DAC_READ_SEARCH`, pour lire `access.log` (www-data:adm) et le `.env` de l'app ;
  - familles d'adresses limitées à unix et inet.
- Un passage normal lance 8 à 10 processus courts :
  - `flock` et `stat` ;
  - `dd` et `awk` sur les seuls nouveaux octets du journal nginx ;
  - un `journalctl` et son `awk` (erreurs du journal, redémarrages et lignes `[client-error]` ensemble) ;
  - un seul `systemctl show` (l'instance en ligne et la sauvegarde ensemble) ;
  - un seul `df` ;
  - deux `curl` locaux.

  Tout le reste (dates, état, fenêtres) est fait par bash, et un fichier d'état n'est réécrit que s'il change.
- Coût mesuré (journal de 1 Go, journal nginx de 200 Mo) : environ 80 ms de CPU et 8 Mo au plus par passage. La première
  version prenait 5 à 10 s de CPU et remplissait les 64 Mo du service.
  - Cause : `journalctl -u 'onlycase@*'`. Avec un motif (glob), journalctl parcourt **tous** les fichiers du journal,
    même après un curseur. Ce sont des secondes de CPU, et le cache de pages de ces fichiers mappés est compté dans le
    cgroup (mémoire « file », pas « anon »).
  - Remède : les unités sont nommées explicitement (`-u onlycase@3000.service -u onlycase@3001.service`, d'après
    `INSTANCE_PORTS`). Une ancienne config qui dit encore `JOURNAL_UNITS='onlycase@*'` est traduite en ces noms.
  - À surveiller : `systemctl show onlycase-monitor.service -p CPUUsageNSec -p MemoryPeak`, ou la ligne « Consumed … CPU
    … memory peak » de `journalctl -u onlycase-monitor`.

## Réinstaller le script

Pour une nouvelle version de `onlycase-monitor.sh`, il suffit d'installer le script. Rien d'autre à faire : ni
`daemon-reload`, ni redémarrage du timer, ni migration d'état (mêmes fichiers d'état, mêmes curseurs). Le timer prend la
nouvelle version au passage suivant.

```sh
# sur la machine qui a le dépôt
git archive --format=tar.gz <sha> deploy/monitor | ssh ubuntu@serveur 'rm -rf ~/mon && mkdir ~/mon && tar -xz -C ~/mon'
# sur le serveur
bash ~/mon/deploy/monitor/test-monitor.sh        # « 112/112 checks passed »
sudo cp -a /usr/local/sbin/onlycase-monitor /root/onlycase-monitor.prev
sudo install -m 0755 -o root -g root ~/mon/deploy/monitor/onlycase-monitor.sh /usr/local/sbin/onlycase-monitor
sleep 70; journalctl -u onlycase-monitor -n 5 --no-pager    # « Consumed … CPU …, … memory peak » du dernier passage
sudo onlycase-monitor --status                              # mêmes états qu'avant
```

Annuler : `sudo install -m 0755 -o root -g root /root/onlycase-monitor.prev /usr/local/sbin/onlycase-monitor`.

**Version qui ne compte plus que les crashs.** Le script trouve l'ancienne fenêtre `restarts.buckets` (les « Started »
des déploiements) et la supprime une fois ; la nouvelle s'appelle `crash_restarts.buckets`. Un incident « Redémarrages en
boucle » encore ouvert (la fausse alerte des déploiements) se ferme dès le premier passage, avec **un** e-mail :
« [OnlyCase] rétabli (1) : Redémarrages en boucle », dont le corps est
« RÉTABLI · Redémarrages en boucle : incident du 2026-12-02 14:11 UTC au <maintenant> (<durée>) ». Si l'incident s'était
déjà refermé tout seul (fenêtre de 15 min écoulée), aucun e-mail. Vérifier :
`sudo onlycase-monitor --status | grep restarts` donne `restarts ok`.

**Version avec `client_errors`.** Le check est dans la liste par défaut (`CHECKS`), avec ses valeurs par défaut (10 lignes
en 15 min) : rien à changer dans `/etc/default/onlycase-monitor`, sauf si ce fichier fixe sa propre ligne `CHECKS=` (alors
y ajouter `client_errors`). Pour d'autres seuils, y ajouter `CLIENT_ERRORS_THRESHOLD=…` et `CLIENT_ERRORS_WINDOW_MIN=…`
(voir [`onlycase-monitor.default`](../deploy/monitor/onlycase-monitor.default)). Au premier passage, le check crée
`client_errors.buckets` et `client_errors.state` ; `sudo onlycase-monitor --status | grep client_errors` donne
`client_errors ok`. Tant que le flag est coupé, il ne voit rien et reste bon.

Si `/etc/default/onlycase-monitor` contient `JOURNAL_UNITS='onlycase@*'`, rien à changer : le script le traduit en noms
explicites. Un autre motif marche encore, mais lentement, et le journal le signale à chaque passage.

## Tests

`bash deploy/monitor/test-monitor.sh` (111 vérifications) s'exécute en utilisateur normal, sans réseau ni systemd, avec de
faux `curl`, `journalctl`, `systemctl` et `df`, et une horloge simulée. Les requêtes SMTP et my_world sont enregistrées,
jamais envoyées. Il couvre :

- chaque check qui devient mauvais puis redevient bon ;
- l'anti-répétition et le rappel à 6 h (ou jamais avec `REMIND_HOURS=0`) ;
- les messages « rétabli » ;
- plusieurs checks dans un seul e-mail ;
- le journal nginx : ligne incomplète, rotation, `.1` compressé, `copytruncate` ;
- le premier passage sans avalanche (journald avec ou sans entrée) ;
- `restarts`, avec les vraies lignes de systemd :
  - 3 déploiements en 15 min : rien ;
  - 2 crashs : rien ;
  - le 3e crash : une alerte, chaque crash compté une fois (ligne du journal et `NRestarts` ensemble) ;
  - le « rétabli » ;
  - l'instance au repos qui boucle ;
  - la réinstallation sur un incident ouvert par l'ancienne version ;
- `journal_errors` compte aussi une ligne « [identity-retention] » (flag `retainDeletedIdentity` activé, clé absente) ;
- `client_errors` : flag coupé (aucune ligne) bon, 9 lignes rien, la 10e en 15 min une alerte avec les dernières lignes,
  jamais comptées comme `journal_errors`, le « rétabli », seuil et fenêtre lus dans la configuration ;
- la règle des deux échecs de suite ;
- un canal en panne, puis le nouvel essai (alerte et « rétabli », incident terminé avant l'envoi) ;
- le silence (durée, sans fin, `--unsilence`, curseurs qui avancent) ;
- `--test-alert`, le fichier `test-alert`, `--status` ;
- l'URL SMTP de nodemailer (ports, STARTTLS, identifiants hors ligne de commande) ;
- le canal my_world ;
- le coût d'un passage. Chaque commande externe passe par une cale qui la compte, et le PATH ne contient que ces cales :
  - un passage sain lance exactement `flock stat dd awk×2 journalctl systemctl df curl×2`, ou 8 processus sans
    nouvelles lignes nginx ;
  - un seul `journalctl`, avec des unités explicites (jamais de glob) ;
  - un seul `systemctl` ;
  - aucun fichier réécrit quand rien ne change ;
  - un ancien `JOURNAL_UNITS='onlycase@*'` et `INSTANCE_PORTS` sont traduits ;
  - sur un journal nginx de 30 Mo, seuls les nouveaux octets sont lus (`dd skip=`).
