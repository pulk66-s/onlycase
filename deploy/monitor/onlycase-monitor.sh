#!/usr/bin/env bash
# Installed as /usr/local/sbin/onlycase-monitor (docs/MONITORING.md); run by onlycase-monitor.timer every minute, as root,
# through onlycase-monitor.service (oneshot, sandboxed). Bash, coreutils, awk, curl, journalctl and systemctl only: no
# node, nothing from the app. Alerts do not need the app to be up (SMTP straight from curl).
#
#   onlycase-monitor                    one pass of every check (what the timer runs)
#   onlycase-monitor --test-alert       sends a test message through the configured channel; exit 1 if it fails
#   onlycase-monitor --status           the state of every check, the silence, the cursors
#   onlycase-monitor --silence <30m|2h|1d>   no alert and no state change until then (maintenance)
#   onlycase-monitor --unsilence
# A file named test-alert in STATE_DIR makes the next pass send a test message (from inside the service's sandbox).
#
# Checks (thresholds in /etc/default/onlycase-monitor, see deploy/monitor/onlycase-monitor.default):
#   nginx_5xx       5xx answers in the nginx access log (combined format) over the last NGINX_5XX_WINDOW_MIN minutes,
#                   read from a byte-offset cursor (inode + offset), following a rotation to <log>.1;
#   journal_errors  « Failed to proxy », « EPROTO » or « ⨯ » in journalctl -u 'onlycase@*', read after a journald cursor;
#   restarts        NRestarts of the live instance going up, or « Started onlycase@… » lines, over RESTART_WINDOW_MIN;
#   site_app        GET / on the live port (from /etc/nginx/onlycase-upstream.conf) with nginx's headers: 200 expected;
#   site_nginx      GET https://onlycase.fr/ through the local nginx (--resolve to 127.0.0.1): 200 expected;
#                   both site checks only count as bad after HTTP_FAILS consecutive failures (a deploy's switch);
#   disk            use of DISK_MOUNTS above DISK_MAX_PCT;
#   backup          BACKUP_UNIT's Result is not success, or no successful run for BACKUP_MAX_AGE_H hours.
#
# Anti-repeat: one state file per check in STATE_DIR (root, 0700). A check that goes bad opens an incident and sends one
# alert; nothing more while it stays bad (but a reminder every REMIND_HOURS, 0 = never); one « rétabli » when it clears.
# Every message of a pass goes in one e-mail. If the channel fails, the failure goes to the journal and nothing is marked as
# sent: the next pass sends it again (an incident that cleared before its alert could leave gets a « rétabli » saying so).
# The first pass only places the cursors at the end of the logs: no flood of old history.
set -euo pipefail
umask 077
export LC_ALL=C

CONFIG=${ONLYCASE_MONITOR_CONFIG:-/etc/default/onlycase-monitor}

# Defaults; /etc/default/onlycase-monitor overrides them.
STATE_DIR=/var/lib/onlycase-monitor
CHECKS="nginx_5xx journal_errors restarts site_app site_nginx disk backup"
ALERT_CHANNEL=mail            # mail, my_world, or mail,my_world (delivered when at least one of them succeeds)
ALERT_EMAIL_TO=               # required for mail: one or more addresses, separated by spaces or commas
APP_ENV_FILE=/srv/onlycase/.env   # SMTP_URL and MAIL_FROM are read from it (never sourced), unless set below
ALERT_SMTP_URL=
ALERT_FROM=
ALERT_SMTP_STARTTLS=auto      # smtp:// only: auto (required except to localhost), yes, no
MY_WORLD_API_URL=             # optional channel; unset here = read from APP_ENV_FILE
MY_WORLD_API_TOKEN=
MY_WORLD_PROJECT_ID=
REMIND_HOURS=6
NGINX_ACCESS_LOG=/var/log/nginx/access.log
NGINX_ROTATED_LOG=            # empty = $NGINX_ACCESS_LOG.1
NGINX_5XX_THRESHOLD=20
NGINX_5XX_WINDOW_MIN=5
JOURNAL_UNITS='onlycase@*'
JOURNAL_ERRORS_THRESHOLD=1
JOURNAL_WINDOW_MIN=15
RESTART_THRESHOLD=3
RESTART_WINDOW_MIN=15
UPSTREAM_FILE=/etc/nginx/onlycase-upstream.conf
SITE_HOST=onlycase.fr
SITE_PATH=/
HTTP_TIMEOUT=8
HTTP_FAILS=2
DISK_MOUNTS="/ /srv"
DISK_MAX_PCT=85
BACKUP_UNIT=onlycase-backup.service
BACKUP_MAX_AGE_H=26
DEPLOY_LOG=/var/log/onlycase-deploy.log
# shellcheck source=/dev/null
[[ -r $CONFIG ]] && . "$CONFIG"
NGINX_ROTATED_LOG=${NGINX_ROTATED_LOG:-$NGINX_ACCESS_LOG.1}

# MONITOR_NOW: the tests' clock.
NOW=${MONITOR_NOW:-$(date +%s)}
HOST=$(hostname 2>/dev/null || echo server)

log() { echo "onlycase-monitor: $*" >&2; }
fmt_time() { date -u -d "@$1" '+%Y-%m-%d %H:%M UTC'; }
fmt_dur() { local s=$1; if (( s >= 3600 )); then echo "$((s / 3600)) h $(((s % 3600) / 60)) min"; else echo "$((s / 60)) min"; fi; }
oneline() { tr '\n\r\t' '   ' | cut -c1-"${1:-300}"; }

label() {
  case $1 in
    nginx_5xx) echo "Erreurs 5xx nginx" ;;
    journal_errors) echo "Erreurs dans le journal de l'app" ;;
    restarts) echo "Redémarrages en boucle" ;;
    site_app) echo "Site, instance en ligne" ;;
    site_nginx) echo "Site, via nginx" ;;
    disk) echo "Disque" ;;
    backup) echo "Sauvegarde nocturne" ;;
    *) echo "$1" ;;
  esac
}

# ---------------------------------------------------------------- state (key=value files, one per check)
declare -A S=()
state_load() {
  local f=$STATE_DIR/$1.state k v
  S=()
  [[ -f $f ]] || return 0
  while IFS='=' read -r k v; do [[ -n $k ]] && S[$k]=$v; done <"$f"
}
state_save() {
  local f=$STATE_DIR/$1.state k
  { for k in "${!S[@]}"; do printf '%s=%s\n' "$k" "$(printf '%s' "${S[$k]}" | oneline 500)"; done; } >"$f.tmp"
  mv -f "$f.tmp" "$f"
}
st() { echo "${S[$1]:-${2:-}}"; }

# Event counts per pass, kept for the longest window a check needs: "<epoch> <count>" lines.
# bucket_add <name> <count> <window min>: records the count, drops the old ones, prints the sum over the window.
bucket_add() {
  local f=$STATE_DIR/$1.buckets
  { cat "$f" 2>/dev/null || true; if (( $2 > 0 )); then echo "$NOW $2"; fi; } \
    | awk -v from=$((NOW - $3 * 60)) '$1 > from' >"$f.tmp"
  mv -f "$f.tmp" "$f"
  awk '{ s += $2 } END { printf "%d\n", s }' "$f"
}

# ---------------------------------------------------------------- silence
SILENCE_FILE=$STATE_DIR/silence
# Silenced: the file exists and holds no epoch, or an epoch still to come. An expired one is removed.
silenced() {
  [[ -f $SILENCE_FILE ]] || return 1
  local until
  until=$(head -c 32 "$SILENCE_FILE" | tr -dc 0-9)
  [[ -z $until ]] && return 0
  (( until > NOW )) && return 0
  rm -f "$SILENCE_FILE"; log "silence expired"
  return 1
}

# ---------------------------------------------------------------- readers (cursors), run even when silenced
# Results land in these globals.
NG_5XX=0 NG_TOTAL=0 NG_NOTE=''
J_ERRORS=0 J_STARTS=0 J_SAMPLES='' J_NOTE=''
RESTART_DELTA=0 LIVE_PORT=

# scan <file> <offset> <end> <whole>: prints "<5xx> <lines> <bytes consumed>" for the complete lines in [offset, end)
# (whole=1: every byte, the file is closed). The status is the first word after the quoted request (combined format).
scan() {
  local n=$(($3 - $2))
  (( n > 0 )) || { echo "0 0 0"; return; }
  dd if="$1" bs=65536 iflag=skip_bytes,count_bytes skip="$2" count="$n" status=none 2>/dev/null \
    | awk -v n="$n" -v whole="$4" '
      function take(l,   q, w) { split(l, q, "\""); split(q[3], w, " "); tot++; if (w[1] ~ /^5[0-9][0-9]$/) bad++; bytes += length(l) + 1 }
      NR > 1 { take(prev) }
      { prev = $0; seen = 1 }
      END {
        if (seen && (whole || bytes + length(prev) + 1 <= n)) take(prev)
        if (whole || bytes > n) bytes = n
        printf "%d %d %d\n", bad, tot, bytes
      }'
}

read_nginx() {
  local cur=$STATE_DIR/nginx.cursor ino size sino='' soff=0 a b c rsize
  if [[ ! -r $NGINX_ACCESS_LOG ]]; then NG_NOTE="$NGINX_ACCESS_LOG illisible"; return; fi
  ino=$(stat -Lc %i "$NGINX_ACCESS_LOG"); size=$(stat -Lc %s "$NGINX_ACCESS_LOG")
  if [[ -f $cur ]]; then read -r sino soff <"$cur" || true; fi
  if [[ -z $sino || ! $soff =~ ^[0-9]+$ ]]; then
    echo "$ino $size" >"$cur"   # first pass: start at the end, the history is not news
    NG_NOTE=first; return
  fi
  if [[ $sino != "$ino" ]]; then
    # Rotated: the end of the old file (now <log>.1, same inode) first, then the new file from its start.
    if [[ -r $NGINX_ROTATED_LOG && $(stat -Lc %i "$NGINX_ROTATED_LOG") == "$sino" ]]; then
      rsize=$(stat -Lc %s "$NGINX_ROTATED_LOG")
      (( soff <= rsize )) || soff=0
      read -r a b c < <(scan "$NGINX_ROTATED_LOG" "$soff" "$rsize" 1)
      NG_5XX=$((NG_5XX + a)) NG_TOTAL=$((NG_TOTAL + b))
    else
      log "$NGINX_ACCESS_LOG rotated and its previous file is gone (compressed?): its last lines are not counted"
    fi
    soff=0
  elif (( size < soff )); then
    soff=0   # truncated in place (copytruncate)
  fi
  read -r a b c < <(scan "$NGINX_ACCESS_LOG" "$soff" "$size" 0)
  NG_5XX=$((NG_5XX + a)) NG_TOTAL=$((NG_TOTAL + b))
  echo "$ino $((soff + c))" >"$cur"
}

read_journal() {
  local cf=$STATE_DIR/journal.cursor sf=$STATE_DIR/journal.since out rc=0 from=()
  if [[ ! -s $cf ]]; then
    if [[ ! -s $sf ]]; then
      # First pass: the newest entry only, to get a cursor (its text is history: ignored). No entry at all (no cursor
      # written): the next pass reads from now on (--since).
      journalctl -u "$JOURNAL_UNITS" -n 1 --cursor-file="$cf" -o cat -q --no-pager >/dev/null 2>&1 || true
      [[ -s $cf ]] || echo "$NOW" >"$sf"
      J_NOTE=first; return
    fi
    from=(--since "@$(cat "$sf")")
  fi
  out=$(journalctl -u "$JOURNAL_UNITS" "${from[@]}" --cursor-file="$cf" -o cat -q --no-pager 2>&1 \
    | awk '
      /Failed to proxy|EPROTO|⨯/ { e++; if (e <= 3) s = s "\n    " substr($0, 1, 240) }
      /^Started onlycase@/ { st++ }
      END { printf "%d %d%s\n", e, st, s }') || rc=$?
  if (( rc != 0 )); then
    log "journalctl failed (exit $rc): cursor reset"; rm -f "$cf" "$sf"; J_NOTE=error; return
  fi
  [[ -s $cf ]] && rm -f "$sf"
  read -r J_ERRORS J_STARTS <<<"${out%%$'\n'*}"
  if [[ $out == *$'\n'* ]]; then J_SAMPLES=${out#*$'\n'}; fi
}

live_port() {
  sed -nE 's/^[[:space:]]*server[[:space:]]+127\.0\.0\.1:([0-9]+);.*/\1/p' "$UPSTREAM_FILE" 2>/dev/null | head -n 1 || true
}

read_restarts() {
  local f n prev
  LIVE_PORT=$(live_port)
  [[ -n $LIVE_PORT ]] || return 0
  f=$STATE_DIR/nrestarts.$LIVE_PORT
  n=$(systemctl show -p NRestarts --value "onlycase@$LIVE_PORT.service" 2>/dev/null || true)
  [[ $n =~ ^[0-9]+$ ]] || return 0
  prev=$(cat "$f" 2>/dev/null || true)
  # A manual start resets NRestarts: a lower value is a new baseline, not a restart.
  [[ $prev =~ ^[0-9]+$ ]] && (( n > prev )) && RESTART_DELTA=$((n - prev))
  echo "$n" >"$f"
}

# ---------------------------------------------------------------- checks: each sets RESULT (ok|bad|skip) and DETAIL
RESULT=ok DETAIL=''

check_nginx_5xx() {
  local sum
  [[ $NG_NOTE == first ]] && { RESULT=skip; return; }
  if [[ -n $NG_NOTE ]]; then RESULT=skip; log "$NG_NOTE"; return; fi
  sum=$(bucket_add nginx_5xx "$NG_5XX" "$NGINX_5XX_WINDOW_MIN")
  if (( sum >= NGINX_5XX_THRESHOLD )); then
    RESULT=bad DETAIL="$sum réponses 5xx en $NGINX_5XX_WINDOW_MIN min dans $NGINX_ACCESS_LOG (seuil $NGINX_5XX_THRESHOLD)"
  fi
}

check_journal_errors() {
  local sum
  [[ -n $J_NOTE ]] && { RESULT=skip; return; }
  sum=$(bucket_add journal_errors "$J_ERRORS" "$JOURNAL_WINDOW_MIN")
  if (( sum >= JOURNAL_ERRORS_THRESHOLD )); then
    RESULT=bad DETAIL="$sum ligne(s) « Failed to proxy », « EPROTO » ou « ⨯ » en $JOURNAL_WINDOW_MIN min (journalctl -u '$JOURNAL_UNITS')"
    if [[ -n $J_SAMPLES ]]; then DETAIL+=$'\n'"  dernières :"$'\n'"$J_SAMPLES"; fi
  fi
}

check_restarts() {
  local n sum
  n=$RESTART_DELTA
  (( J_STARTS > n )) && n=$J_STARTS
  sum=$(bucket_add restarts "$n" "$RESTART_WINDOW_MIN")
  if (( sum >= RESTART_THRESHOLD )); then
    RESULT=bad DETAIL="$sum (re)démarrages de onlycase@ en $RESTART_WINDOW_MIN min (seuil $RESTART_THRESHOLD ; instance en ligne :${LIVE_PORT:-?})"
  fi
}

deploy_tail() {
  [[ -r $DEPLOY_LOG ]] || return 0
  printf '\n  fin de %s :\n' "$DEPLOY_LOG"
  tail -n 3 "$DEPLOY_LOG" 2>/dev/null | cut -c1-200 | sed 's/^/    /'
}

# Consecutive failures: bad only from the HTTP_FAILS-th one in a row (a deploy's switch is a single blip).
consecutive() { # check, failed(0/1), detail
  local fails
  fails=$(st fails 0)
  if (( $2 )); then fails=$((fails + 1)); else fails=0; fi
  S[fails]=$fails
  if (( fails >= HTTP_FAILS )); then RESULT=bad DETAIL="$3 ($fails passages de suite)$(deploy_tail)"; fi
}

http_code() { curl -s -o /dev/null -m "$HTTP_TIMEOUT" --connect-timeout 3 -w '%{http_code}' "$@" 2>/dev/null || true; }

check_site_app() {
  local code
  if [[ -z $LIVE_PORT ]]; then consecutive site_app 1 "port en ligne illisible dans $UPSTREAM_FILE"; return; fi
  code=$(http_code -H "Host: $SITE_HOST" -H 'X-Forwarded-Proto: https' "http://127.0.0.1:$LIVE_PORT$SITE_PATH")
  local failed=1; [[ $code == 200 ]] && failed=0
  consecutive site_app "$failed" "http://127.0.0.1:$LIVE_PORT$SITE_PATH (Host $SITE_HOST) a répondu ${code:-rien} au lieu de 200"
}

check_site_nginx() {
  local code
  code=$(http_code --resolve "$SITE_HOST:443:127.0.0.1" "https://$SITE_HOST$SITE_PATH")
  local failed=1; [[ $code == 200 ]] && failed=0
  consecutive site_nginx "$failed" "https://$SITE_HOST$SITE_PATH via le nginx local a répondu ${code:-rien} au lieu de 200"
}

check_disk() {
  local m pct bad=
  for m in $DISK_MOUNTS; do
    pct=$(df -P -- "$m" 2>/dev/null | awk 'NR == 2 { sub(/%/, "", $5); print $5 }' || true)
    [[ $pct =~ ^[0-9]+$ ]] || continue
    (( pct > DISK_MAX_PCT )) && bad+="${bad:+, }$m à $pct %"
  done
  [[ -z $bad ]] || RESULT=bad DETAIL="$bad (seuil $DISK_MAX_PCT %)"
}

check_backup() {
  local k v load='' active='' result='' status='' exit_ts='' last_ok ref
  while IFS='=' read -r k v; do
    case $k in
      LoadState) load=$v ;; ActiveState) active=$v ;; Result) result=$v ;;
      ExecMainStatus) status=$v ;; ExecMainExitTimestamp) exit_ts=${v#@} ;;
    esac
  done < <(systemctl show "$BACKUP_UNIT" --timestamp=unix -p LoadState -p ActiveState -p Result -p ExecMainStatus \
    -p ExecMainExitTimestamp 2>/dev/null || true)
  if [[ $load != loaded ]]; then RESULT=bad DETAIL="unité $BACKUP_UNIT introuvable (LoadState=${load:-?}) : BACKUP_UNIT dans $CONFIG ?"; return; fi
  last_ok=$(st last_ok)
  if [[ $result == success && $exit_ts =~ ^[0-9]+$ && ${status:-0} == 0 ]] && (( exit_ts > ${last_ok:-0} )); then
    last_ok=$exit_ts S[last_ok]=$exit_ts
  fi
  # No success known yet (just installed, or systemd forgot it at a reboot): counted from the first look.
  [[ -n $(st first_seen) ]] || S[first_seen]=$NOW
  ref=${last_ok:-$(st first_seen)}
  if [[ $active == failed || ( $result != success && $active != activating ) ]]; then
    RESULT=bad DETAIL="$BACKUP_UNIT : Result=$result, code $status${exit_ts:+, fin $(fmt_time "$exit_ts")}"
  elif (( NOW - ref > BACKUP_MAX_AGE_H * 3600 )); then
    RESULT=bad DETAIL="aucune sauvegarde réussie depuis ${BACKUP_MAX_AGE_H} h (dernière : $(if [[ -n $last_ok ]]; then fmt_time "$last_ok"; else echo inconnue; fi))"
  fi
}

# ---------------------------------------------------------------- incidents and messages
QUEUE=()     # "check kind" with kind alert|reminder|recovery
MSG_LINES=""

queue() { # check kind text
  QUEUE+=("$1 $2")
  MSG_LINES+="$3"$'\n\n'
}

evaluate() { # check
  local c=$1 incident alerted last_sent
  incident=$(st incident) alerted=$(st alerted 0) last_sent=$(st last_sent 0)
  if [[ $RESULT == bad ]]; then
    if [[ -z $incident ]]; then incident=$NOW alerted=0; S[incident]=$NOW S[alerted]=0; log "$c: bad: $(oneline <<<"$DETAIL")"; fi
    S[detail]=$DETAIL
    if (( ! alerted )); then
      queue "$c" alert "ALERTE · $(label "$c") (depuis $(fmt_time "$incident"))"$'\n'"  $DETAIL"
    elif (( REMIND_HOURS > 0 && NOW - last_sent >= REMIND_HOURS * 3600 )); then
      queue "$c" reminder "TOUJOURS EN COURS · $(label "$c") (depuis $(fmt_time "$incident"), $(fmt_dur $((NOW - incident))))"$'\n'"  $DETAIL"
    fi
    S[status]=bad
  else
    if [[ -n $incident ]]; then
      [[ $(st status) == bad ]] && log "$c: rétabli"
      local note=""
      (( alerted )) || note=$'\n'"  (l'alerte n'avait pas pu partir) : $(st detail)"
      queue "$c" recovery "RÉTABLI · $(label "$c") : incident du $(fmt_time "$incident") au $(fmt_time "$NOW") ($(fmt_dur $((NOW - incident))))$note"
    fi
    S[status]=ok
  fi
}

mark_sent() { # check kind
  state_load "$1"
  case $2 in
    alert | reminder) S[alerted]=1 S[last_sent]=$NOW ;;
    recovery)
      # Bad again since (the « rétabli » waited for the channel): the incident goes on, already reported.
      if [[ $(st status) == bad ]]; then S[last_sent]=$NOW; else unset 'S[incident]' 'S[detail]'; S[alerted]=0 S[last_sent]=$NOW; fi ;;
  esac
  state_save "$1"
}

# ---------------------------------------------------------------- channels
env_value() { # name: its value in APP_ENV_FILE (KEY=value, optional export and quotes), never sourced
  [[ -r $APP_ENV_FILE ]] || return 0
  sed -nE "s/^[[:space:]]*(export[[:space:]]+)?$1[[:space:]]*=[[:space:]]*(.*)$/\2/p" "$APP_ENV_FILE" | tail -n 1 \
    | sed -E 's/[[:space:]]+$//; s/^"(.*)"$/\1/; s/^'"'"'(.*)'"'"'$/\1/'
}
urldecode() { local s=${1//+/%2B}; printf '%b' "${s//%/\\x}"; }
curl_cfg_quote() { local s=${1//\\/\\\\}; printf '"%s"' "${s//\"/\\\"}"; }
b64() { printf '%s' "$1" | base64 -w0; }

send_mail() { # subject body
  local url from fromaddr to rcpt scheme userinfo host port query user pass tls=() args=() cfg
  url=${ALERT_SMTP_URL:-$(env_value SMTP_URL)}
  from=${ALERT_FROM:-$(env_value MAIL_FROM)}; from=${from:-OnlyCase <no-reply@$SITE_HOST>}
  [[ -n $ALERT_EMAIL_TO ]] || { log "mail: ALERT_EMAIL_TO is empty in $CONFIG"; return 1; }
  [[ -n $url ]] || { log "mail: no SMTP_URL (ALERT_SMTP_URL in $CONFIG, or SMTP_URL in $APP_ENV_FILE)"; return 1; }
  # The app's SMTP_URL (nodemailer): smtp[s]://[user[:pass]@]host[:port][/][?secure=true]
  if [[ ! $url =~ ^(smtps?)://((.*)@)?([^@/:?]+)(:([0-9]+))?/?(\?.*)?$ ]]; then log "mail: SMTP_URL not understood"; return 1; fi
  scheme=${BASH_REMATCH[1]} userinfo=${BASH_REMATCH[3]} host=${BASH_REMATCH[4]} port=${BASH_REMATCH[6]} query=${BASH_REMATCH[7]}
  [[ $query == *secure=true* ]] && scheme=smtps
  # nodemailer's default ports (curl's would be 25)
  [[ -n $port ]] || { [[ $scheme == smtps ]] && port=465 || port=587; }
  if [[ $scheme == smtp ]]; then
    case $ALERT_SMTP_STARTTLS in
      yes) tls=(--ssl-reqd) ;; no) ;;
      *) [[ $host == localhost || $host == 127.0.0.1 ]] || tls=(--ssl-reqd) ;;
    esac
  fi
  user=$(urldecode "${userinfo%%:*}"); pass=
  [[ $userinfo == *:* ]] && pass=$(urldecode "${userinfo#*:}")
  fromaddr=$from; [[ $from =~ \<([^>]+)\> ]] && fromaddr=${BASH_REMATCH[1]}
  to=
  for rcpt in ${ALERT_EMAIL_TO//,/ }; do args+=(--mail-rcpt "$rcpt"); to+="${to:+, }$rcpt"; done
  # Credentials through a config file on a pipe, never on the command line (ps).
  cfg="url = $(curl_cfg_quote "$scheme://$host:$port")"$'\n'
  [[ -n $userinfo ]] && cfg+="user = $(curl_cfg_quote "$user:$pass")"$'\n'
  {
    printf 'From: %s\nTo: %s\nSubject: =?UTF-8?B?%s?=\nDate: %s\nMessage-ID: <onlycase-monitor.%s.%s@%s>\n' \
      "$from" "$to" "$(b64 "$1")" "$(date -R -d "@$NOW")" "$NOW" "$$" "$HOST"
    printf 'MIME-Version: 1.0\nContent-Type: text/plain; charset=UTF-8\nContent-Transfer-Encoding: 8bit\nAuto-Submitted: auto-generated\n\n%s\n' "$2"
  } | curl -sS --max-time 25 --connect-timeout 8 "${tls[@]}" -K <(printf '%s' "$cfg") --crlf \
        --mail-from "$fromaddr" "${args[@]}" -T - 2>&1 >/dev/null | while read -r l; do log "mail: $l"; done
  return "${PIPESTATUS[1]}"
}

json_str() { printf '"%s"' "$(printf '%s' "$1" | tr '\n\r\t' '   ' | sed 's/\\/\\\\/g; s/"/\\"/g' | tr -d '\000-\037')"; }

send_my_world() { # subject body: a task titled with the subject (my_world tasks have no description)
  local api=${MY_WORLD_API_URL:-$(env_value MY_WORLD_API_URL)} token=${MY_WORLD_API_TOKEN:-$(env_value MY_WORLD_API_TOKEN)}
  local project=${MY_WORLD_PROJECT_ID:-$(env_value MY_WORLD_PROJECT_ID)} title=$1 body code
  [[ -n $api && -n $token ]] || { log "my_world: MY_WORLD_API_URL / MY_WORLD_API_TOKEN not set"; return 1; }
  (( ${#title} > 140 )) && title="${title:0:139}…"
  body="{\"title\":$(json_str "$title"),\"priority\":1,\"status\":\"todo\",\"domain\":\"pro\",\"source\":{\"kind\":\"manual\",\"label\":\"onlycase monitor\"}${project:+,\"projectId\":$project}}"
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 -X POST -H 'Content-Type: application/json' \
    -K <(printf 'header = %s\n' "$(curl_cfg_quote "Authorization: Bearer $token")") --data-binary "$body" "${api%/}/tasks" || true)
  [[ $code =~ ^2 ]] || { log "my_world: POST /tasks answered ${code:-nothing}"; return 1; }
}

deliver() { # subject body: 0 when at least one channel took it
  local ch ok=1
  for ch in ${ALERT_CHANNEL//,/ }; do
    case $ch in
      mail) send_mail "$1" "$2" && ok=0 ;;
      my_world) send_my_world "$1" "$2" && ok=0 ;;
      *) log "unknown ALERT_CHANNEL $ch" ;;
    esac
  done
  return $ok
}

# ---------------------------------------------------------------- commands
cmd_status() {
  local c
  local u
  if silenced; then
    u=$(head -c 32 "$SILENCE_FILE" | tr -dc 0-9)
    if [[ -n $u ]]; then echo "silence: on until $(fmt_time "$u")"; else echo "silence: on (no end: rm $SILENCE_FILE)"; fi
  else echo "silence: off"; fi
  for c in $CHECKS; do
    state_load "$c"
    printf '%-15s %-4s%s%s\n' "$c" "$(st status '-')" "${S[incident]:+  incident since $(fmt_time "${S[incident]}")}" \
      "${S[incident]:+$( (( $(st alerted 0) )) && echo ', alerted' || echo ', alert NOT sent yet')}"
  done
  echo "nginx cursor: $(cat "$STATE_DIR/nginx.cursor" 2>/dev/null || echo none); journal cursor: $([[ -s $STATE_DIR/journal.cursor ]] && echo yes || echo none)"
}

setup_state_dir() {
  [[ -d $STATE_DIR ]] || install -d -m 0700 "$STATE_DIR"
  chmod 0700 "$STATE_DIR"
}

test_alert() { # origin
  deliver "[OnlyCase] test de l'alerte ($HOST)" "Message de test envoyé par $1 le $(fmt_time "$NOW").
Si tu le lis, le canal d'alerte ($ALERT_CHANNEL) marche."
}

main() {
  case ${1:-} in
    --test-alert)
      test_alert "onlycase-monitor --test-alert" && { echo "test alert sent ($ALERT_CHANNEL)"; return 0; }
      echo "test alert FAILED ($ALERT_CHANNEL): see the lines above" >&2; return 1 ;;
    --silence)
      [[ ${2:-} =~ ^([0-9]+)([mhd])$ ]] || { echo "usage: onlycase-monitor --silence <N>m|<N>h|<N>d" >&2; return 2; }
      local mult=60; [[ ${BASH_REMATCH[2]} == h ]] && mult=3600; [[ ${BASH_REMATCH[2]} == d ]] && mult=86400
      setup_state_dir
      echo $((NOW + BASH_REMATCH[1] * mult)) >"$SILENCE_FILE"
      echo "silenced until $(fmt_time $((NOW + BASH_REMATCH[1] * mult)))"; return 0 ;;
    --unsilence) rm -f "$SILENCE_FILE"; echo "silence off"; return 0 ;;
    --status) cmd_status; return 0 ;;
    '') ;;
    *) echo "usage: onlycase-monitor [--test-alert | --status | --silence <30m|2h|1d> | --unsilence]" >&2; return 2 ;;
  esac

  setup_state_dir
  exec 9>"$STATE_DIR/.lock"
  flock -n 9 || { log "another pass is running"; return 0; }

  # A test from inside the service's sandbox (docs/MONITORING.md): touch $STATE_DIR/test-alert, start the service.
  if [[ -f $STATE_DIR/test-alert ]]; then
    rm -f "$STATE_DIR/test-alert"
    if test_alert "$STATE_DIR/test-alert (onlycase-monitor.service)"; then log "test alert sent ($ALERT_CHANNEL)"; else log "test alert FAILED ($ALERT_CHANNEL)"; fi
  fi

  # The cursors move even when silenced: maintenance noise is never read later as news.
  read_nginx
  read_journal
  read_restarts
  if silenced; then log "silenced ($SILENCE_FILE): no check"; return 0; fi

  local c
  for c in $CHECKS; do
    state_load "$c"
    RESULT=ok DETAIL=
    if declare -F "check_$c" >/dev/null; then "check_$c"; else log "unknown check $c"; continue; fi
    [[ $RESULT == skip ]] || evaluate "$c"
    state_save "$c"
  done

  (( ${#QUEUE[@]} )) || return 0
  local n_alert=0 n_rec=0 item subject
  for item in "${QUEUE[@]}"; do [[ $item == *recovery ]] && n_rec=$((n_rec + 1)) || n_alert=$((n_alert + 1)); done
  subject="[OnlyCase] "
  (( n_alert )) && subject+="ALERTE ($n_alert)"
  (( n_alert && n_rec )) && subject+=", "
  (( n_rec )) && subject+="rétabli ($n_rec)"
  subject+=" :"
  for item in "${QUEUE[@]}"; do subject+=" $(label "${item% *}") ;"; done
  subject=${subject% ;}
  if deliver "$subject" "${MSG_LINES}Serveur $HOST, $(fmt_time "$NOW"). État : onlycase-monitor --status ; silence : onlycase-monitor --silence 2h"; then
    for item in "${QUEUE[@]}"; do mark_sent "${item% *}" "${item#* }"; done
    log "sent: $subject"
  else
    log "ALERT CHANNEL FAILED ($ALERT_CHANNEL), will retry next pass: $subject"
  fi
}

main "$@"
