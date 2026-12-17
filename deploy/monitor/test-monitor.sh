#!/usr/bin/env bash
# shellcheck disable=SC2016 # the checks and stubs are single-quoted on purpose: evaluated later
# Dry run of onlycase-monitor.sh as a normal user: no root, no network, no systemd, no mail. Each scenario runs the script
# in a temporary directory with stub curl (HTTP answers from files; SMTP and my_world requests recorded, never sent),
# journalctl (a text file as the journal, line numbers as cursors), systemctl (NRestarts, the backup unit's properties) and
# df, and a fake clock (MONITOR_NOW).
#   bash deploy/monitor/test-monitor.sh
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
SCRIPT=$HERE/onlycase-monitor.sh
fails=0
cases=0
T=
NOW=1800000000

cleanup() { [[ -n $T && -d $T ]] && rm -rf "$T"; return 0; }
trap cleanup EXIT

stub() { printf '#!/usr/bin/env bash\n%s\n' "$2" >"$T/bin/$1"; chmod +x "$T/bin/$1"; }

fresh() {
  cleanup
  T=$(mktemp -d)
  export T
  mkdir -p "$T/bin"
  NOW=1800000000
  cat >"$T/config" <<EOF
STATE_DIR=$T/state
NGINX_ACCESS_LOG=$T/access.log
UPSTREAM_FILE=$T/upstream
DEPLOY_LOG=$T/deploy.log
APP_ENV_FILE=$T/env
ALERT_EMAIL_TO=hugo@example.org,ops@example.org
EOF
  # The app's .env: percent-encoded user and password, as nodemailer reads them.
  cat >"$T/env" <<'EOF'
DATABASE_URL="postgresql://x"
SMTP_URL="smtps://alerts%40onlycase.fr:p%40ss%22w@smtp.example.net"
MAIL_FROM="OnlyCase <no-reply@onlycase.fr>"
EOF
  printf 'server 127.0.0.1:3001;\n' >"$T/upstream"
  printf '==> Live on :3001\n' >"$T/deploy.log"
  : >"$T/access.log"
  : >"$T/journal"
  echo 200 >"$T/http.app"
  echo 200 >"$T/http.nginx"
  echo 0 >"$T/nrestarts"
  echo 40 >"$T/df"
  backup_ok $((NOW - 3600))

  stub curl '
args="$*"
if [[ $args == *--mail-from* ]]; then
  prev=; cfg=; for a; do [[ $prev == -K ]] && cfg=$a; prev=$a; done
  cfgtext=$(cat "$cfg"); msg=$(cat)
  if [[ -f $T/mail.fail ]]; then echo "curl: (7) Failed to connect to smtp.example.net port 465" >&2; exit 7; fi
  n=$(( $(cat "$T/mail.count" 2>/dev/null || echo 0) + 1 )); echo "$n" >"$T/mail.count"
  printf "%s\n" "$msg" >"$T/mail.$n"; printf "%s\n" "$cfgtext" >"$T/mail.$n.cfg"; echo "$args" >"$T/mail.$n.args"
  exit 0
fi
if [[ $args == */tasks* ]]; then
  prev=; cfg=; body=; for a; do [[ $prev == -K ]] && cfg=$a; [[ $prev == --data-binary ]] && body=$a; prev=$a; done
  cat "$cfg" >"$T/mw.cfg"; echo "$body" >"$T/mw.body"; echo "$args" >"$T/mw.args"; printf 201; exit 0
fi
if [[ $args == *--resolve* ]]; then echo "$args" >"$T/http.nginx.args"; code=$(cat "$T/http.nginx")
else echo "$args" >"$T/http.app.args"; code=$(cat "$T/http.app"); fi
printf "%s" "$code"; [[ $code == 000 ]] && exit 28; exit 0'

  stub journalctl '
cf=; one=; prev=
for a; do case $a in --cursor-file=*) cf=${a#*=} ;; esac; [[ $prev == -n && $a == 1 ]] && one=1; prev=$a; done
echo "$*" >>"$T/journalctl.calls"
total=$(wc -l <"$T/journal")
if [[ -n $cf && -s $cf ]]; then
  [[ -f $T/journal.fail ]] && { echo "Failed to seek to cursor" >&2; exit 1; }
  tail -n +$(( $(cat "$cf") + 1 )) "$T/journal"
elif [[ -n $one ]]; then tail -n 1 "$T/journal"
else cat "$T/journal"; fi
[[ -n $cf ]] && (( total > 0 )) && echo "$total" >"$cf"
exit 0'

  # systemctl show [-p …] -- <unit>…: one block of properties per unit, in order, separated by an empty line.
  stub systemctl '
[[ $1 == show ]] || exit 1
units=(); seen=; for a; do [[ -n $seen ]] && units+=("$a"); [[ $a == -- ]] && seen=1; done
first=1
for u in "${units[@]}"; do
  (( first )) || echo; first=0
  if [[ $u == onlycase@3001.service ]]; then printf "NRestarts=%s\nLoadState=loaded\nActiveState=active\nResult=success\n" "$(cat "$T/nrestarts")"
  elif [[ $u == onlycase@* ]]; then printf "NRestarts=0\nLoadState=loaded\nActiveState=inactive\nResult=success\n"
  else echo NRestarts=0; cat "$T/backup.props"; fi
done'

  # df --output=file,pcent -- <path>…: the path as given, its use (df.<path with _> or df).
  stub df '
paths=(); seen=; for a; do [[ -n $seen ]] && paths+=("$a"); [[ $a == -- ]] && seen=1; done
echo "File Use%"
for m in "${paths[@]}"; do p=$(cat "$T/df.${m//\//_}" 2>/dev/null || cat "$T/df"); printf "%s %s%%\n" "$m" "$p"; done'
}

backup_ok() { printf 'LoadState=loaded\nActiveState=inactive\nResult=success\nExecMainStatus=0\nExecMainExitTimestamp=@%s\n' "$1" >"$T/backup.props"; }

run() { # extra args to the script; stderr kept in $T/run.log
  PATH="$T/bin:$PATH" ONLYCASE_MONITOR_CONFIG=$T/config MONITOR_NOW=$NOW bash "$SCRIPT" "$@" 2>"$T/run.log"
}
tick() { NOW=$((NOW + ${1:-60})); run "${@:2}"; }

mails() { cat "$T/mail.count" 2>/dev/null || echo 0; }
subject() { # of mail $1 (default the last), decoded
  local n=${1:-$(mails)}
  sed -n 's/^Subject: =?UTF-8?B?\(.*\)?=$/\1/p' "$T/mail.$n" | base64 -d
}
body() { sed '1,/^$/d' "$T/mail.${1:-$(mails)}"; }
access() { # count status: appends combined-format lines
  local i
  for ((i = 0; i < $1; i++)); do
    printf '1.2.3.4 - - [02/Dec/2026:10:00:00 +0000] "GET /x?q=\\x22a HTTP/1.1" %s 512 "https://onlycase.fr/" "Mozilla/5.0 (X11; \\"Linux\\")"\n' "$2"
  done >>"$T/access.log"
}

check() { # description, condition (evaluated)
  cases=$((cases + 1))
  if eval "$2"; then echo "  ok   $1"; else echo "  FAIL $1   [$2]"; fails=$((fails + 1)); [[ -f $T/run.log ]] && sed 's/^/         | /' "$T/run.log"; fi
}

echo "== first pass: cursors at the end, no flood of history"
fresh
access 300 502
printf 'Failed to proxy http://x\n ⨯ Error: EPROTO\nStarted onlycase@3001.service\nStarted onlycase@3001.service\nStarted onlycase@3001.service\n' >"$T/journal"
echo 5 >"$T/nrestarts"
run
check "no alert on the first pass" '[[ $(mails) == 0 ]]'
check "nginx cursor at the end of the log" '[[ $(cat $T/state/nginx.cursor) == "$(stat -c %i $T/access.log) $(stat -c %s $T/access.log)" ]]'
check "journal cursor taken from the newest entry only (-n 1)" '[[ $(cat $T/state/journal.cursor) == 5 ]] && grep -q -- "-n 1" $T/journalctl.calls'
check "state dir is 0700" '[[ $(stat -c %a $T/state) == 700 ]]'
tick
check "nothing on the second pass either" '[[ $(mails) == 0 ]]'

echo "== nginx 5xx: bad, anti-repeat, rétabli"
fresh; run
access 50 200; access 19 502
tick
check "19 5xx (threshold 20): no alert" '[[ $(mails) == 0 ]]'
access 1 504; access 3 404
tick
check "20th 5xx in the window: one alert" '[[ $(mails) == 1 ]] && [[ $(subject) == *"ALERTE (1)"*"Erreurs 5xx nginx"* ]]'
check "the alert says how many" 'body | grep -q "20 réponses 5xx en 5 min"'
check "mail sent to both recipients, from the app sender" 'grep -q -- "--mail-rcpt hugo@example.org --mail-rcpt ops@example.org" $T/mail.1.args && grep -q -- "--mail-from no-reply@onlycase.fr" $T/mail.1.args'
check "headers: From, To, UTF-8 subject" 'grep -q "^From: OnlyCase <no-reply@onlycase.fr>" $T/mail.1 && grep -q "^To: hugo@example.org, ops@example.org" $T/mail.1 && grep -q "charset=UTF-8" $T/mail.1'
check "SMTP url and decoded credentials only in the -K config, not argv" 'grep -qx "url = \"smtps://smtp.example.net:465\"" $T/mail.1.cfg && grep -qxF "user = \"alerts@onlycase.fr:p@ss\\\"w\"" $T/mail.1.cfg && ! grep -q "p@ss\|smtp.example" $T/mail.1.args'
tick; tick
check "still bad: nothing more" '[[ $(mails) == 1 ]]'
tick 300
check "out of the window: one « rétabli »" '[[ $(mails) == 2 ]] && [[ $(subject) == *"rétabli (1)"*"Erreurs 5xx nginx"* ]] && body | grep -q "RÉTABLI"'
tick
check "and then silence" '[[ $(mails) == 2 ]]'

echo "== nginx log: partial line, rotation, copytruncate"
fresh; run
access 19 502
printf '1.2.3.4 - - [02/Dec/2026:10:00:00 +0000] "GET / HTTP/1.1" 50' >>"$T/access.log"
tick
check "partial last line not consumed" '[[ $(mails) == 0 ]] && [[ $(cut -d" " -f2 $T/state/nginx.cursor) -lt $(stat -c %s $T/access.log) ]]'
printf '2 0 "-" "curl"\n' >>"$T/access.log"
tick
check "completed line counted once (20th 5xx)" '[[ $(mails) == 1 ]]'
fresh; run
access 10 502
mv "$T/access.log" "$T/access.log.1"
access 12 503
tick
check "rotation: end of access.log.1 + new file = 22 5xx, alert" '[[ $(mails) == 1 ]] && body | grep -q "22 réponses 5xx"'
check "cursor follows the new file" '[[ $(cat $T/state/nginx.cursor) == "$(stat -c %i $T/access.log) $(stat -c %s $T/access.log)" ]]'
fresh; run
access 5 502
mv "$T/access.log" "$T/access.log.1"
access 3 502
gzip "$T/access.log.1"
tick
check "rotated file gone (compressed): new file read from its start, logged" '[[ $(cat $T/state/nginx.cursor) == "$(stat -c %i $T/access.log) $(stat -c %s $T/access.log)" ]] && grep -q "previous file is gone" $T/run.log'
fresh; access 40 200; run
: >"$T/access.log"; access 21 500
tick
check "copytruncate (file shorter than the cursor): read from 0, alert" '[[ $(mails) == 1 ]]'

echo "== journal errors"
fresh; run
printf 'ready\n' >>"$T/journal"
tick
check "a normal line: nothing" '[[ $(mails) == 0 ]]'
printf ' ⨯ Error: write EPROTO 1234:error:0A00010B\nFailed to proxy http://localhost:3001/x\n' >>"$T/journal"
tick
check "« ⨯ / EPROTO / Failed to proxy »: one alert with samples" '[[ $(mails) == 1 ]] && body | grep -qF "2 ligne(s)" && body | grep -q "Failed to proxy http://localhost"'
check "read after the cursor (--cursor-file)" 'tail -n 1 $T/journalctl.calls | grep -q -- "--cursor-file=$T/state/journal.cursor"'
tick 600
check "within 15 min: still one mail" '[[ $(mails) == 1 ]]'
tick 600
check "15 min without: rétabli" '[[ $(mails) == 2 ]] && [[ $(subject) == *rétabli* ]]'
touch "$T/journal.fail"
tick
check "journalctl failure: cursor reset, logged, no alert" '[[ ! -e $T/state/journal.cursor ]] && grep -q "journalctl failed" $T/run.log && [[ $(mails) == 2 ]]'

echo "== request errors give the URL"
fresh; run
printf ' ⨯ Error: Couldn'"'"'t find all resumable slots by key/index during replaying.\n[request-error] GET /fr/creators/x (render /[lang]/creators/[handle] dynamic-resume) Error\n' >>"$T/journal"
tick
check "« [request-error] »: in the samples, not counted" '[[ $(mails) == 1 ]] && body | grep -qF "1 ligne(s)" && body | grep -qF "[request-error] GET /fr/creators/x"'

echo "== collection with invalid rarities"
fresh; run
printf '[bad-rarities] collection pistes-cyclables-absurdes: 2.label Too big\n' >>"$T/journal"
tick
check "« [bad-rarities] »: a journal error alert citing the collection" '[[ $(mails) == 1 ]] && body | grep -qF "1 ligne(s)" && body | grep -qF "collection pistes-cyclables-absurdes"'

echo "== identity retention without its key"
fresh; run
printf '[identity-retention] flag retainDeletedIdentity is on but IDENTITY_RETENTION_KEY is not set: closed accounts are erased without their identity being retained.\n' >>"$T/journal"
tick
check "« [identity-retention] » (flag on, key missing): a journal error alert citing it" '[[ $(mails) == 1 ]] && [[ $(subject) == *"Erreurs dans le journal"* ]] && body | grep -qF "IDENTITY_RETENTION_KEY is not set"'

echo "== restart loop"
fresh; echo 2 >"$T/nrestarts"; run
echo 4 >"$T/nrestarts"; tick
check "NRestarts +2: below 3" '[[ $(mails) == 0 ]]'
echo 5 >"$T/nrestarts"; tick
check "NRestarts +3 in 15 min: alert" '[[ $(mails) == 1 ]] && [[ $(subject) == *"Redémarrages en boucle"* ]] && body | grep -q ":3001"'
echo 0 >"$T/nrestarts"; tick 1000
check "reset (manual start) is not a restart; window over: rétabli" '[[ $(mails) == 2 ]] && [[ $(subject) == *rétabli* ]]'
fresh; run
check "empty journal on the first pass: no cursor, a --since mark instead" '[[ ! -e $T/state/journal.cursor && $(cat $T/state/journal.since) == $NOW ]]'
printf 'Started onlycase@3000.service - OnlyCase\nStopped onlycase@3000.service\n' >>"$T/journal"; tick
check "next pass reads --since that mark, then keeps the cursor" 'grep -q -- "--since @$((NOW - 60))" $T/journalctl.calls && [[ -s $T/state/journal.cursor && ! -e $T/state/journal.since ]]'

# What systemd writes (journalctl -o cat -u onlycase@N.service, its own lines included) for a deploy and for a crash.
deploy_lines() { # port started, port stopped
  printf 'Starting onlycase@%s.service - OnlyCase (Next.js) on port %s...\nStarted onlycase@%s.service - OnlyCase (Next.js) on port %s.\n' "$1" "$1" "$1" "$1"
  printf 'Stopping onlycase@%s.service - OnlyCase (Next.js) on port %s...\nonlycase@%s.service: Deactivated successfully.\nStopped onlycase@%s.service - OnlyCase (Next.js) on port %s.\n' "$2" "$2" "$2" "$2" "$2"
}
crash_lines() { # port, restart counter
  printf 'onlycase@%s.service: Main process exited, code=exited, status=1/FAILURE\nonlycase@%s.service: Failed with result '"'"'exit-code'"'"'.\n' "$1" "$1"
  printf 'onlycase@%s.service: Scheduled restart job, restart counter is at %s.\nStopped onlycase@%s.service - OnlyCase (Next.js) on port %s.\n' "$1" "$2" "$1" "$1"
  printf 'Starting onlycase@%s.service - OnlyCase (Next.js) on port %s...\nStarted onlycase@%s.service - OnlyCase (Next.js) on port %s.\n' "$1" "$1" "$1" "$1"
}
fresh; printf 'boot\n' >"$T/journal"; run
deploy_lines 3000 3001 >>"$T/journal"; printf 'server 127.0.0.1:3000;\n' >"$T/upstream"; tick
deploy_lines 3001 3000 >>"$T/journal"; printf 'server 127.0.0.1:3001;\n' >"$T/upstream"; tick
# a rollback-style restart of the live one: systemctl restart (NRestarts flushed to 0 by the explicit start)
deploy_lines 3001 3001 >>"$T/journal"; echo 0 >"$T/nrestarts"; tick
check "3 deploys in 15 min (Started/Stopped lines, NRestarts not up): no alert" '[[ $(mails) == 0 ]] && ! grep -q "status=bad" $T/state/restarts.state'
crash_lines 3001 1 >>"$T/journal"; echo 1 >"$T/nrestarts"; tick
crash_lines 3001 2 >>"$T/journal"; echo 2 >"$T/nrestarts"; tick
check "2 crashes (Main process exited + Scheduled restart job, NRestarts +1 each): no alert" '[[ $(mails) == 0 ]]'
crash_lines 3001 3 >>"$T/journal"; echo 3 >"$T/nrestarts"; tick
check "3rd crash in 15 min: alert" '[[ $(mails) == 1 ]] && [[ $(subject) == *"Redémarrages en boucle"* ]] && body | grep -q "redémarrages automatiques après un crash"'
check "…a crash counts once (journal line and NRestarts are the same restart): 3, not 6" 'body | grep -q "^  3 redémarrages automatiques"'
tick 960
check "15 min without a crash: one « rétabli »" '[[ $(mails) == 2 ]] && [[ $(subject) == *"rétabli (1)"*"Redémarrages en boucle"* ]]'
fresh; printf 'boot\n' >"$T/journal"; run
{ crash_lines 3000 1; crash_lines 3000 2; crash_lines 3000 3; } >>"$T/journal"; tick
check "the idle instance crash-looping (journal only, live NRestarts unchanged): alert" '[[ $(mails) == 1 ]] && body | grep -q "^  3 redémarrages automatiques"'
# Reinstall over the first versions' state: an incident opened by three deploys' « Started » lines (the false positive).
fresh; printf 'boot\n' >"$T/journal"; run
printf '%s 1\n%s 1\n%s 1\n' $((NOW - 120)) $((NOW - 60)) "$NOW" >"$T/state/restarts.buckets"
printf 'alerted=1\nincident=%s\ndetail=3 (re)démarrages de onlycase@ en 15 min (seuil 3 ; instance en ligne :3001)\nstatus=bad\nlast_sent=%s\n' $((NOW - 60)) $((NOW - 60)) >"$T/state/restarts.state"
deploy_lines 3000 3001 >>"$T/journal"; tick
check "reinstall: the old window is dropped and the open incident closes with one « rétabli »" \
  '[[ $(mails) == 1 ]] && [[ $(subject) == *"rétabli (1)"*"Redémarrages en boucle"* ]] && body | grep -q "RÉTABLI · Redémarrages en boucle : incident du" && [[ ! -e $T/state/restarts.buckets ]] && grep -q "^status=ok" $T/state/restarts.state'
tick
check "…then nothing" '[[ $(mails) == 1 ]]'

echo "== client errors (flag clientErrors): a spike of « [client-error] » lines"
client_lines() { # count, first number: what the app logs for a browser error new today
  local i
  for ((i = 0; i < $1; i++)); do printf '[client-error] fp=%08x n=1 path=/fr/collection msg=TypeError: x is undefined (EPROTO in the text)\n' $(($2 + i)); done
}
fresh; printf 'boot\n' >"$T/journal"; run
printf 'ready\nGET / 200\n' >>"$T/journal"; tick; tick
check "flag off (no line): ok, nothing" '[[ $(mails) == 0 ]] && grep -q "^status=ok" $T/state/client_errors.state'
client_lines 9 0 >>"$T/journal"; tick
check "9 lines (threshold 10): no alert" '[[ $(mails) == 0 ]]'
client_lines 1 9 >>"$T/journal"; tick
check "10th line in 15 min: one alert with the latest lines" '[[ $(mails) == 1 ]] && [[ $(subject) == *"ALERTE (1)"*"Erreurs du navigateur"* ]] && body | grep -q "10 ligne(s) « \[client-error\] » en 15 min" && body | grep -q "fp=00000009 n=1 path=/fr/collection"'
check "…never counted as journal errors, whatever their text" '! grep -q "status=bad" $T/state/journal_errors.state'
client_lines 3 20 >>"$T/journal"; tick
check "still bad: nothing more" '[[ $(mails) == 1 ]]'
tick 960
check "15 min without: one « rétabli »" '[[ $(mails) == 2 ]] && [[ $(subject) == *"rétabli (1)"*"Erreurs du navigateur"* ]]'
tick
check "…then nothing" '[[ $(mails) == 2 ]]'
fresh; printf 'CLIENT_ERRORS_THRESHOLD=3\nCLIENT_ERRORS_WINDOW_MIN=5\n' >>"$T/config"; printf 'boot\n' >"$T/journal"; run
client_lines 2 0 >>"$T/journal"; tick
tick 360
client_lines 2 2 >>"$T/journal"; tick
check "threshold and window from the config: 2 + 2 lines 6 min apart (window 5): no alert" '[[ $(mails) == 0 ]]'
client_lines 1 4 >>"$T/journal"; tick
check "…3 within 5 min: alert naming the configured values" '[[ $(mails) == 1 ]] && body | grep -q "3 ligne(s) « \[client-error\] » en 5 min" && body | grep -q "seuil 3"'

echo "== site: 2 consecutive failures"
fresh; run
check "live port with nginx headers" 'grep -q "Host: onlycase.fr" $T/http.app.args && grep -q "X-Forwarded-Proto: https" $T/http.app.args && grep -q "http://127.0.0.1:3001/" $T/http.app.args'
check "nginx path through --resolve onlycase.fr:443:127.0.0.1" 'grep -q -- "--resolve onlycase.fr:443:127.0.0.1 https://onlycase.fr/" $T/http.nginx.args'
echo 502 >"$T/http.app"; tick
check "one failure (a switch): nothing" '[[ $(mails) == 0 ]]'
echo 200 >"$T/http.app"; tick
echo 502 >"$T/http.app"; tick
check "failure, success, failure: still nothing" '[[ $(mails) == 0 ]]'
tick
check "two in a row: alert, with the deploy log tail" '[[ $(mails) == 1 ]] && [[ $(subject) == *"Site, instance en ligne"* ]] && body | grep -q "502 au lieu de 200 (2 passages de suite)" && body | grep -q "Live on :3001"'
tick; tick
check "stays bad: nothing more" '[[ $(mails) == 1 ]]'
echo 200 >"$T/http.app"; tick
check "one success: rétabli" '[[ $(mails) == 2 ]] && [[ $(subject) == *rétabli* ]]'
echo 000 >"$T/http.nginx"; tick; tick
check "nginx path timing out twice: alert" '[[ $(mails) == 3 ]] && [[ $(subject) == *"Site, via nginx"* ]] && body | grep -q "répondu 000"'
fresh; run
echo garbage >"$T/upstream"; tick; tick
check "no live port in the upstream file: alert" '[[ $(mails) == 1 ]] && body | grep -q "port en ligne illisible"'

echo "== disk, reminder"
fresh; run
echo 85 >"$T/df"; tick
check "85 % exactly: fine" '[[ $(mails) == 0 ]]'
echo 70 >"$T/df"; echo 91 >"$T/df._srv"; tick
check "/srv at 91 %: alert naming /srv only" '[[ $(mails) == 1 ]] && body | grep -q "/srv à 91 %" && ! body | grep -q "^  / à"'
tick 3600; tick 3600
check "nothing for 2 h" '[[ $(mails) == 1 ]]'
tick $((4 * 3600))
check "reminder after 6 h" '[[ $(mails) == 2 ]] && body | grep -q "TOUJOURS EN COURS"'
tick 3600
check "no second reminder an hour later" '[[ $(mails) == 2 ]]'
rm "$T/df._srv"; tick
check "rétabli after the reminder" '[[ $(mails) == 3 ]] && [[ $(subject) == *rétabli* ]]'
fresh; echo 'REMIND_HOURS=0' >>"$T/config"; run
echo 99 >"$T/df"; tick; NOW=$((NOW + 30 * 3600)); backup_ok "$NOW"; run
check "REMIND_HOURS=0: no reminder" '[[ $(mails) == 1 ]]'

echo "== backup"
fresh; run
check "recent success: fine" '[[ $(mails) == 0 ]]'
printf 'LoadState=loaded\nActiveState=failed\nResult=exit-code\nExecMainStatus=1\nExecMainExitTimestamp=@%s\n' "$NOW" >"$T/backup.props"; tick
check "Result=exit-code: alert" '[[ $(mails) == 1 ]] && [[ $(subject) == *"Sauvegarde nocturne"* ]] && body | grep -q "Result=exit-code, code 1"'
backup_ok "$NOW"; tick
check "next run succeeds: rétabli" '[[ $(mails) == 2 ]] && [[ $(subject) == *rétabli* ]]'
tick $((27 * 3600))
check "no successful run for 26 h: alert" '[[ $(mails) == 3 ]] && body | grep -q "aucune sauvegarde réussie depuis 26 h"'
fresh
printf 'LoadState=loaded\nActiveState=inactive\nResult=success\nExecMainStatus=0\nExecMainExitTimestamp=\n' >"$T/backup.props"; run
tick $((25 * 3600))
check "no timestamp (reboot): counted from the first look, fine at 25 h" '[[ $(mails) == 0 ]]'
tick $((2 * 3600))
check "…and alert at 27 h" '[[ $(mails) == 1 ]]'
printf 'LoadState=loaded\nActiveState=activating\nResult=success\nExecMainStatus=0\nExecMainExitTimestamp=\n' >"$T/backup.props"
fresh; printf 'LoadState=not-found\nActiveState=inactive\nResult=success\n' >"$T/backup.props"; run
check "unit not found: alert naming BACKUP_UNIT" '[[ $(mails) == 1 ]] && body | grep -q "onlycase-backup.service introuvable"'

echo "== channel failure, retry"
fresh; run
touch "$T/mail.fail"
echo 95 >"$T/df"; tick
check "channel down: nothing sent, logged to the journal (stderr)" '[[ $(mails) == 0 ]] && grep -q "ALERT CHANNEL FAILED" $T/run.log && grep -q "Failed to connect" $T/run.log'
tick
check "still down: retried, still logged" '[[ $(mails) == 0 ]] && grep -q "ALERT CHANNEL FAILED" $T/run.log'
rm "$T/mail.fail"; tick
check "channel back: the alert goes out once, with the original start time" '[[ $(mails) == 1 ]] && body | grep -q "depuis $(date -u -d @$((NOW - 120)) "+%Y-%m-%d %H:%M UTC")"'
tick
check "then nothing" '[[ $(mails) == 1 ]]'
touch "$T/mail.fail"; echo 40 >"$T/df"; tick
check "recovery while down: not sent" '[[ $(mails) == 1 ]]'
rm "$T/mail.fail"; tick
check "recovery retried and sent" '[[ $(mails) == 2 ]] && [[ $(subject) == *rétabli* ]]'
tick
check "then nothing" '[[ $(mails) == 2 ]]'
fresh; run
touch "$T/mail.fail"; echo 95 >"$T/df"; tick; echo 40 >"$T/df"; tick
rm "$T/mail.fail"; tick
check "incident over before its alert could leave: one « rétabli » saying so" '[[ $(mails) == 1 ]] && body | grep -q "n.avait pas pu partir" && body | grep -q "/ à 95 %"'
fresh; run
touch "$T/mail.fail"; echo 95 >"$T/df"; tick
rm "$T/mail.fail"; echo 0 >"$T/df"; tick
check "pending alert, recovered on the retry pass: only the « rétabli »" '[[ $(mails) == 1 ]] && [[ $(subject) == *rétabli* ]]'

echo "== several checks in one pass: one mail"
fresh; run
echo 95 >"$T/df"; printf 'LoadState=loaded\nActiveState=failed\nResult=exit-code\nExecMainStatus=2\n' >"$T/backup.props"; tick
check "disk + backup in one mail" '[[ $(mails) == 1 ]] && [[ $(subject) == *"ALERTE (2)"*Disque*Sauvegarde* ]]'
echo 502 >"$T/http.app"; tick
echo 40 >"$T/df"; tick
check "rétabli + alert in one mail" '[[ $(mails) == 2 ]] && [[ $(subject) == *"ALERTE (1), rétabli (1)"* ]]'

echo "== silence"
fresh; run
run --silence 2h >/dev/null
check "--silence writes an end time" '[[ $(cat $T/state/silence) == $((NOW + 7200)) ]]'
echo 95 >"$T/df"; access 30 502; printf 'EPROTO\n' >>"$T/journal"; echo 502 >"$T/http.app"
tick; tick
check "silenced: no alert, no state change" '[[ $(mails) == 0 ]] && grep -q "^status=ok" $T/state/disk.state && grep -q "^fails=0" $T/state/site_app.state && grep -q silenced $T/run.log'
check "silenced: cursors still advance" '[[ $(cut -d" " -f2 $T/state/nginx.cursor) == $(stat -c %s $T/access.log) ]] && [[ $(cat $T/state/journal.cursor) == 1 ]]'
run --status >"$T/status.out"
check "--status shows it" 'grep -q "silence: on until" $T/status.out'
echo 200 >"$T/http.app"
tick 7200
check "silence over: removed; the disk still full alerts; the 5xx and EPROTO read during it do not" '[[ ! -e $T/state/silence ]] && [[ $(mails) == 1 ]] && [[ $(subject) == *"ALERTE (1)"*Disque* ]]'
touch "$T/state/silence"; echo 40 >"$T/df"; tick
check "a bare silence file (touch) silences with no end" '[[ $(mails) == 1 ]]'
run --unsilence >/dev/null; tick
check "--unsilence: the « rétabli » goes out" '[[ $(mails) == 2 ]] && [[ $(subject) == *rétabli* ]]'
check "--silence refuses a bad duration" '! run --silence soon'

echo "== --test-alert, --status, my_world"
fresh
run --test-alert >/dev/null
check "--test-alert sends one mail" '[[ $(mails) == 1 ]] && [[ $(subject) == *"test de l"*"alerte"* ]]'
touch "$T/mail.fail"
check "--test-alert exits 1 when the channel fails" '! run --test-alert >/dev/null'
check "--test-alert touches no state" '[[ ! -e $T/state/disk.state ]]'
rm "$T/mail.fail"; run; touch "$T/state/test-alert"; tick
check "test-alert flag file: one test mail from a normal pass, flag removed" '[[ $(mails) == 2 ]] && [[ $(subject) == *"test de l"* ]] && body | grep -q "state/test-alert (onlycase-monitor.service)" && [[ ! -e $T/state/test-alert ]]'
tick
check "…and only once" '[[ $(mails) == 2 ]]'
check "--status lists every check" '[[ $(run --status | grep -cE "^(nginx_5xx|journal_errors|restarts|site_app|site_nginx|disk|backup) ") == 7 ]]'
fresh
echo 'ALERT_EMAIL_TO=' >>"$T/config"
check "no ALERT_EMAIL_TO: --test-alert fails, says why" '! run --test-alert >/dev/null && grep -q "ALERT_EMAIL_TO is empty" $T/run.log'
fresh
printf 'ALERT_CHANNEL=my_world\nMY_WORLD_API_URL=https://mw.example/api/\nMY_WORLD_API_TOKEN='"'"'tok"en'"'"'\nMY_WORLD_PROJECT_ID=7\n' >>"$T/config"
run --test-alert >/dev/null
check "my_world: POST /tasks with a JSON title, token only in -K" 'grep -q "https://mw.example/api/tasks" $T/mw.args && grep -q "\"projectId\":7" $T/mw.body && grep -q "\"title\":\"\[OnlyCase\] test" $T/mw.body && grep -qF "Bearer tok\\\"en" $T/mw.cfg && ! grep -q "tok" $T/mw.args'
check "my_world body is valid JSON" '! command -v python3 >/dev/null || python3 -c "import json,sys; json.load(open(sys.argv[1]))" $T/mw.body'
fresh
printf 'ALERT_CHANNEL=mail,my_world\n' >>"$T/config"
run --test-alert >/dev/null
check "mail,my_world without my_world config: delivered by mail, my_world logged" '[[ $(mails) == 1 ]] && grep -q "my_world: MY_WORLD_API_URL" $T/run.log'
fresh
sed -i 's|^SMTP_URL=.*|SMTP_URL=smtp://relay.local|' "$T/env"
run --test-alert >/dev/null
check "smtp:// without a port: 587 with STARTTLS required" 'grep -qx "url = \"smtp://relay.local:587\"" $T/mail.1.cfg && grep -q -- "--ssl-reqd" $T/mail.1.args && ! grep -q "^user" $T/mail.1.cfg'
fresh
sed -i 's|^SMTP_URL=.*|SMTP_URL=smtp://localhost:25|' "$T/env"
run --test-alert >/dev/null
check "smtp://localhost:25: no STARTTLS" '! grep -q -- "--ssl-reqd" $T/mail.1.args'

echo "== cost of a steady-state pass (process launches, journal units, bytes read)"
# Every external command goes through a shim that logs it, and PATH holds only the shims and the stubs: a new process in a
# pass shows up here (and one missing from the list fails the pass).
counted() { # runs one pass with counting shims; launches in $T/execs, one name (and args) per line
  local t
  mkdir -p "$T/shim"
  for t in stat dd awk flock mv rm install base64 cat head tail tr cut sed date hostname chmod grep paste sleep env mkdir; do
    # One write per launch (concurrent launches in a pipeline append whole lines).
    printf '#!%s\nl=; (( $# )) && printf -v l " %%q" "$@"; echo "%s$l" >>"$T/execs"\nexec %s "$@"\n' "$BASH" "$t" "$(command -v "$t")" >"$T/shim/$t"
    chmod +x "$T/shim/$t"
  done
  ln -sf "$BASH" "$T/shim/bash"   # for the stubs' #!/usr/bin/env bash, not counted
  # The stubs themselves run with the full PATH: their own cat/tail are not the script's launches.
  for t in curl journalctl systemctl df; do
    [[ -f $T/bin/$t.real ]] || mv "$T/bin/$t" "$T/bin/$t.real"
    printf '#!%s\nl=; (( $# )) && printf -v l " %%s" "$@"; echo "%s$l" >>"$T/execs"\nPATH=%q exec "%s" "$@"\n' "$BASH" "$t" "$PATH" "$T/bin/$t.real" >"$T/bin/$t"
    chmod +x "$T/bin/$t"
  done
  : >"$T/execs"
  NOW=$((NOW + 60))
  PATH="$T/bin:$T/shim" ONLYCASE_MONITOR_CONFIG=$T/config MONITOR_NOW=$NOW "$BASH" "$SCRIPT" 2>"$T/run.log"
}
launches() { awk '{ print $1 }' "$T/execs" | sort | uniq -c | awk '{ printf "%s%s×%s", sep, $2, $1; sep = " " }'; }
fresh; printf 'boot\n' >"$T/journal"; run; access 5 200; printf 'ready\n' >>"$T/journal"; tick; tick
access 30 200; printf 'GET /x 200\n' >>"$T/journal"
counted
# awk×2: one on the new log bytes, one on the journal's new lines.
check "healthy pass with new log lines: 10 launches (flock stat dd awk×2 journalctl systemctl df curl×2) [$(launches)]" \
  '[[ $(launches) == "awk×2 curl×2 dd×1 df×1 flock×1 journalctl×1 stat×1 systemctl×1" ]]'
check "…one journalctl, explicit units, after the cursor (no glob)" \
  'grep -c "^journalctl" $T/execs | grep -qx 1 && grep -q "^journalctl -u onlycase@3000.service -u onlycase@3001.service --cursor-file=" $T/execs && ! grep -q "\*" $T/execs'
check "…one systemctl for the live instance and the backup unit" 'grep -q "^systemctl show .* -- onlycase@3001.service onlycase-backup.service$" $T/execs'
check "…nothing rewritten: no mv (state, buckets unchanged)" '! grep -q "^mv" $T/execs'
counted
check "idle pass (no new log bytes): 8 launches, no dd [$(launches)]" '[[ $(launches) == "awk×1 curl×2 df×1 flock×1 journalctl×1 stat×1 systemctl×1" ]]'
check "still every check ok" '[[ $(mails) == 0 ]] && ! grep -q "status=bad" $T/state/*.state'
fresh; echo "JOURNAL_UNITS='onlycase@*'" >>"$T/config"; printf 'boot\n' >"$T/journal"; run; printf 'x\n' >>"$T/journal"; counted
check "an old JOURNAL_UNITS='onlycase@*' becomes the explicit names" 'grep -q "^journalctl -u onlycase@3000.service -u onlycase@3001.service " $T/execs && ! grep -q "has a glob" $T/run.log'
fresh; printf 'INSTANCE_PORTS="4000"\n' >>"$T/config"; printf 'boot\n' >"$T/journal"; run; printf 'x\n' >>"$T/journal"; counted
check "INSTANCE_PORTS drives the unit names" 'grep -q "^journalctl -u onlycase@4000.service --cursor-file" $T/execs'
fresh; { yes '1.2.3.4 - - [02/Dec/2026:10:00:00 +0000] "GET / HTTP/1.1" 200 5 "-" "x"' || true; } | head -c 30000000 >"$T/access.log"; echo >>"$T/access.log"
run
# shellcheck disable=SC2034 # read by the check below (eval)
size0=$(stat -c %s "$T/access.log")
access 25 502
counted
check "30 MB log: only the new bytes are read (dd skip=<old size>), and they count" \
  'grep -q "^dd .*skip=$size0 count=$(( $(stat -c %s $T/access.log) - size0 ))" $T/execs && [[ $(mails) == 1 ]] && [[ $(subject) == *"Erreurs 5xx nginx"* ]]'

echo
if (( fails )); then echo "$fails/$cases checks FAILED"; exit 1; fi
echo "$cases/$cases checks passed"
