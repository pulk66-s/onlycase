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
#   journal_errors  « Failed to proxy », « EPROTO », « ⨯ », « [identity-retention] » or « [bad-rarities] » in journalctl -u 'onlycase@*', read after a journald cursor;
#   restarts        automatic restarts after a crash only, over RESTART_WINDOW_MIN: « <unit>: Scheduled restart job »
#                   lines (systemd logs them for Restart= only, never for a systemctl start/stop/restart, so never for
#                   onlycase-deploy), or NRestarts of the live instance going up (same restarts: max of the two per pass);
#   client_errors   « [client-error] » lines in that same journalctl read (the app logs one per browser error new for
#                   the day, and again at its 10th, 100th… report of the day; flag clientErrors): at least
#                   CLIENT_ERRORS_THRESHOLD over CLIENT_ERRORS_WINDOW_MIN; none at all while the flag is off;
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
#
# Cost: a steady-state pass is a handful of processes (flock, stat, dd+awk on the new log bytes, one journalctl, one
# systemctl, one df, two curl), everything else is bash builtins; test-monitor.sh counts them. journalctl gets explicit
# unit names: a glob (-u 'onlycase@*') makes it walk every journal file (seconds of CPU, the cgroup filled with the
# journal's page cache).
set -euo pipefail
umask 077
export LC_ALL=C TZ=UTC

CONFIG=${ONLYCASE_MONITOR_CONFIG:-/etc/default/onlycase-monitor}

# Defaults; /etc/default/onlycase-monitor overrides them.
STATE_DIR=/var/lib/onlycase-monitor
CHECKS="nginx_5xx journal_errors restarts client_errors site_app site_nginx disk backup"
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
INSTANCE_PORTS="3000 3001"
JOURNAL_UNITS=                # empty = onlycase@<port>.service for each of INSTANCE_PORTS (explicit names, never a glob)
JOURNAL_ERRORS_THRESHOLD=1
JOURNAL_WINDOW_MIN=15
RESTART_THRESHOLD=3
RESTART_WINDOW_MIN=15
CLIENT_ERRORS_THRESHOLD=10
CLIENT_ERRORS_WINDOW_MIN=15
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

log() { echo "onlycase-monitor: $*" >&2; }

# The journal's units, as -u options. The old default glob maps to the explicit names; another glob still works, slowly.
JOURNAL_ARGS=()
for _u in ${JOURNAL_UNITS:-onlycase@*}; do
  if [[ $_u == 'onlycase@*' ]]; then
    for _p in $INSTANCE_PORTS; do JOURNAL_ARGS+=(-u "onlycase@$_p.service"); done
  else
    [[ $_u == *[*?[]* ]] && log "JOURNAL_UNITS has a glob ($_u): journalctl reads every journal file for it, name the units"
    JOURNAL_ARGS+=(-u "$_u")
  fi
done
unset _u _p

# MONITOR_NOW: the tests' clock.
NOW=${MONITOR_NOW:-}
[[ -n $NOW ]] || printf -v NOW '%(%s)T' -1
HOST=${HOSTNAME:-server}

fmt_time() { printf '%(%Y-%m-%d %H:%M UTC)T' "$1"; }
fmt_dur() { local s=$1; if (( s >= 3600 )); then echo "$((s / 3600)) h $(((s % 3600) / 60)) min"; else echo "$((s / 60)) min"; fi; }
# oneline <text> [max]: on one line, cut at max bytes (300), into ONELINE. No fork.
oneline() { ONELINE=${1//[$'\n\r\t']/ }; ONELINE=${ONELINE:0:${2:-300}}; }

label() {
  case $1 in
    nginx_5xx) echo "Erreurs 5xx nginx" ;;
    journal_errors) echo "Erreurs dans le journal de l'app" ;;
    restarts) echo "Redémarrages en boucle" ;;
    client_errors) echo "Erreurs du navigateur" ;;
    site_app) echo "Site, instance en ligne" ;;
    site_nginx) echo "Site, via nginx" ;;
    disk) echo "Disque" ;;
    backup) echo "Sauvegarde nocturne" ;;
    *) echo "$1" ;;
  esac
}

# ---------------------------------------------------------------- state (key=value files, one per check)
declare -A S=() S0=()
STATE_FOUND=0
state_load() {
  local f=$STATE_DIR/$1.state k v
  S=() S0=() STATE_FOUND=0
  [[ -f $f ]] || return 0
  STATE_FOUND=1
  while IFS='=' read -r k v; do [[ -n $k ]] && S[$k]=$v && S0[$k]=$v; done <"$f"
}
# Rewritten (tmp + rename) only when something changed: most passes write nothing.
state_save() {
  local f=$STATE_DIR/$1.state k out='' changed=0
  (( STATE_FOUND && ${#S[@]} == ${#S0[@]} )) || changed=1
  for k in "${!S[@]}"; do
    oneline "${S[$k]}" 500
    out+="$k=$ONELINE"$'\n'
    [[ ${S0[$k]+set} && ${S0[$k]} == "$ONELINE" ]] || changed=1
  done
  (( changed )) || return 0
  printf '%s' "$out" >"$f.tmp"
  mv -f "$f.tmp" "$f"
}
st() { echo "${S[$1]:-${2:-}}"; }

# Event counts per pass, kept for the longest window a check needs: "<epoch> <count>" lines.
# bucket_add <name> <count> <window min>: records the count, drops the old ones, sum over the window in BSUM. The file is
# only rewritten when a line comes or goes.
BSUM=0
bucket_add() {
  local f=$STATE_DIR/$1.buckets from=$((NOW - $3 * 60)) t c out='' changed=0
  BSUM=0
  if [[ -f $f ]]; then
    while read -r t c; do
      if [[ $t =~ ^[0-9]+$ && $c =~ ^[0-9]+$ ]] && (( t > from )); then out+="$t $c"$'\n' BSUM=$((BSUM + c)); else changed=1; fi
    done <"$f"
  else
    changed=1
  fi
  if (( $2 > 0 )); then out+="$NOW $2"$'\n' BSUM=$((BSUM + $2)) changed=1; fi
  (( changed )) || return 0
  printf '%s' "$out" >"$f.tmp"
  mv -f "$f.tmp" "$f"
}

# ---------------------------------------------------------------- silence
SILENCE_FILE=$STATE_DIR/silence
# Silenced: the file exists and holds no epoch, or an epoch still to come. An expired one is removed.
silenced() {
  [[ -f $SILENCE_FILE ]] || return 1
  local until=''
  read -r -n 32 until <"$SILENCE_FILE" || true
  until=${until//[!0-9]/}
  [[ -z $until ]] && return 0
  (( until > NOW )) && return 0
  rm -f "$SILENCE_FILE"; log "silence expired"
  return 1
}

# ---------------------------------------------------------------- readers (cursors), run even when silenced
# Results land in these globals.
NG_5XX=0 NG_TOTAL=0 NG_NOTE=''
J_ERRORS=0 J_RESTARTS=0 J_SAMPLES='' J_NOTE='' J_CLIENT=0 J_CLIENT_SAMPLES=''
RESTART_DELTA=0 LIVE_PORT=
declare -A BACKUP_PROPS=()

# scan <file> <offset> <end> <whole>: for the complete lines in [offset, end) (whole=1: every byte, the file is closed),
# sets SC_5XX, SC_LINES, SC_BYTES (consumed). The status is the first word after the quoted request (combined format).
# Only the new bytes are read (dd skip), by one awk.
scan() {
  local n=$(($3 - $2))
  SC_5XX=0 SC_LINES=0 SC_BYTES=0
  (( n > 0 )) || return 0
  read -r SC_5XX SC_LINES SC_BYTES < <(dd if="$1" bs=65536 iflag=skip_bytes,count_bytes skip="$2" count="$n" status=none 2>/dev/null \
    | awk -v n="$n" -v whole="$4" '
      function take(l,   q, w) { split(l, q, "\""); split(q[3], w, " "); tot++; if (w[1] ~ /^5[0-9][0-9]$/) bad++; bytes += length(l) + 1 }
      NR > 1 { take(prev) }
      { prev = $0; seen = 1 }
      END {
        if (seen && (whole || bytes + length(prev) + 1 <= n)) take(prev)
        if (whole || bytes > n) bytes = n
        printf "%d %d %d\n", bad, tot, bytes
      }')
}

read_nginx() {
  local cur=$STATE_DIR/nginx.cursor ino='' size=0 sino='' soff=0 rino='' rsize=0 f i s
  if [[ ! -r $NGINX_ACCESS_LOG ]]; then NG_NOTE="$NGINX_ACCESS_LOG illisible"; return; fi
  # One stat for both files (the rotated one may be missing: its line is then absent).
  while read -r i s f; do
    if [[ $f == "$NGINX_ACCESS_LOG" ]]; then ino=$i size=$s; else rino=$i rsize=$s; fi
  done < <(stat -Lc '%i %s %n' -- "$NGINX_ACCESS_LOG" "$NGINX_ROTATED_LOG" 2>/dev/null || true)
  [[ -n $ino ]] || { NG_NOTE="$NGINX_ACCESS_LOG illisible"; return; }
  if [[ -f $cur ]]; then read -r sino soff <"$cur" || true; fi
  if [[ -z $sino || ! $soff =~ ^[0-9]+$ ]]; then
    echo "$ino $size" >"$cur"   # first pass: start at the end, the history is not news
    NG_NOTE=first; return
  fi
  if [[ $sino != "$ino" ]]; then
    # Rotated: the end of the old file (now <log>.1, same inode) first, then the new file from its start.
    if [[ -r $NGINX_ROTATED_LOG && $rino == "$sino" ]]; then
      (( soff <= rsize )) || soff=0
      scan "$NGINX_ROTATED_LOG" "$soff" "$rsize" 1
      NG_5XX=$((NG_5XX + SC_5XX)) NG_TOTAL=$((NG_TOTAL + SC_LINES))
    else
      log "$NGINX_ACCESS_LOG rotated and its previous file is gone (compressed?): its last lines are not counted"
    fi
    soff=0
  elif (( size < soff )); then
    soff=0   # truncated in place (copytruncate)
  fi
  scan "$NGINX_ACCESS_LOG" "$soff" "$size" 0
  NG_5XX=$((NG_5XX + SC_5XX)) NG_TOTAL=$((NG_TOTAL + SC_LINES))
  [[ "$ino $((soff + SC_BYTES))" == "$sino $soff" ]] || echo "$ino $((soff + SC_BYTES))" >"$cur"
}

read_journal() {
  local cf=$STATE_DIR/journal.cursor sf=$STATE_DIR/journal.since out rc=0 from=()
  if [[ ! -s $cf ]]; then
    if [[ ! -s $sf ]]; then
      # First pass: the newest entry only, to get a cursor (its text is history: ignored). No entry at all (no cursor
      # written): the next pass reads from now on (--since).
      journalctl "${JOURNAL_ARGS[@]}" -n 1 --cursor-file="$cf" -o cat -q --no-pager >/dev/null 2>&1 || true
      [[ -s $cf ]] || echo "$NOW" >"$sf"
      J_NOTE=first; return
    fi
    local since=''
    read -r since <"$sf" || true
    from=(--since "@$since")
  fi
  # One journalctl per pass, after the cursor: both journal_errors and the automatic restarts come from it. -u <unit>
  # includes systemd's own lines about the unit (_PID=1, UNIT=<unit>): « onlycase@3001.service: Scheduled restart job,
  # restart counter is at N. », one per automatic restart. « Main process exited », « Failed with result », « Started »
  # and « Stopped » are not counted: a crash counts once, a deploy's start or stop never. The app's « [client-error] »
  # lines (browser errors, flag clientErrors) are counted apart, never as journal errors whatever their message says;
  # their samples come after a « @@client » line. The app's « [request-error] » lines (src/instrumentation.ts: the method
  # and path of a request Next failed, printed next to Next's own « ⨯ » line, which has no URL) join the samples, at most
  # three, never the count.
  out=$(journalctl "${JOURNAL_ARGS[@]}" "${from[@]}" --cursor-file="$cf" -o cat -q --no-pager 2>&1 \
    | awk '
      /\[client-error\] / { c++; if (c <= 3) cs = cs "\n    " substr($0, 1, 240); next }
      /\[request-error\] / { if (r < 3) { r++; s = s "\n    " substr($0, 1, 240) }; next }
      /Failed to proxy|EPROTO|⨯|\[identity-retention\] |\[bad-rarities\] / { e++; if (e <= 3) s = s "\n    " substr($0, 1, 240) }
      /: Scheduled restart job/ { st++ }
      END { printf "%d %d %d%s\n@@client%s\n", e, st, c, s, cs }') || rc=$?
  if (( rc != 0 )); then
    log "journalctl failed (exit $rc): cursor reset"; rm -f "$cf" "$sf"; J_NOTE=error; return
  fi
  if [[ -s $cf && -e $sf ]]; then rm -f "$sf"; fi
  read -r J_ERRORS J_RESTARTS J_CLIENT <<<"${out%%$'\n'*}"
  J_CLIENT=${J_CLIENT:-0}
  if [[ $out == *$'\n@@client\n'* ]]; then J_CLIENT_SAMPLES=${out#*$'\n@@client\n'}; fi
  out=${out%%$'\n@@client'*}
  if [[ $out == *$'\n'* ]]; then J_SAMPLES=${out#*$'\n'}; fi
}

# The live port: the `server 127.0.0.1:<port>;` line of the upstream file (read by bash, no sed).
live_port() {
  local l
  LIVE_PORT=''
  [[ -r $UPSTREAM_FILE ]] || return 0
  while IFS= read -r l || [[ -n $l ]]; do
    if [[ $l =~ ^[[:space:]]*server[[:space:]]+127\.0\.0\.1:([0-9]+)\; ]]; then LIVE_PORT=${BASH_REMATCH[1]}; return 0; fi
  done <"$UPSTREAM_FILE"
}

# One systemctl call per pass: NRestarts of the live instance and the backup unit's properties (one block per unit, in
# the order given, separated by an empty line).
read_units() {
  local f n='' prev='' k v block=0 units=()
  live_port
  [[ -n $LIVE_PORT ]] && units+=("onlycase@$LIVE_PORT.service")
  units+=("$BACKUP_UNIT")
  while IFS='=' read -r k v; do
    if [[ -z $k ]]; then block=$((block + 1)); continue; fi
    if [[ -n $LIVE_PORT ]] && (( block == 0 )); then
      [[ $k == NRestarts ]] && n=$v
    else
      BACKUP_PROPS[$k]=$v
    fi
  done < <(systemctl show --timestamp=unix -p NRestarts -p LoadState -p ActiveState -p Result -p ExecMainStatus \
    -p ExecMainExitTimestamp -- "${units[@]}" 2>/dev/null || true)
  [[ -n $LIVE_PORT && $n =~ ^[0-9]+$ ]] || return 0
  f=$STATE_DIR/nrestarts.$LIVE_PORT
  if [[ -f $f ]]; then read -r prev <"$f" || true; fi
  # A manual start resets NRestarts: a lower value is a new baseline, not a restart.
  [[ $prev =~ ^[0-9]+$ ]] && (( n > prev )) && RESTART_DELTA=$((n - prev))
  [[ $n == "$prev" ]] || echo "$n" >"$f"
}

# ---------------------------------------------------------------- checks: each sets RESULT (ok|bad|skip) and DETAIL
RESULT=ok DETAIL=''

check_nginx_5xx() {
  local sum
  [[ $NG_NOTE == first ]] && { RESULT=skip; return; }
  if [[ -n $NG_NOTE ]]; then RESULT=skip; log "$NG_NOTE"; return; fi
  bucket_add nginx_5xx "$NG_5XX" "$NGINX_5XX_WINDOW_MIN"; sum=$BSUM
  if (( sum >= NGINX_5XX_THRESHOLD )); then
    RESULT=bad DETAIL="$sum réponses 5xx en $NGINX_5XX_WINDOW_MIN min dans $NGINX_ACCESS_LOG (seuil $NGINX_5XX_THRESHOLD)"
  fi
}

check_journal_errors() {
  local sum
  [[ -n $J_NOTE ]] && { RESULT=skip; return; }
  bucket_add journal_errors "$J_ERRORS" "$JOURNAL_WINDOW_MIN"; sum=$BSUM
  if (( sum >= JOURNAL_ERRORS_THRESHOLD )); then
    RESULT=bad DETAIL="$sum ligne(s) « Failed to proxy », « EPROTO », « ⨯ », « [identity-retention] » ou « [bad-rarities] » en $JOURNAL_WINDOW_MIN min (journalctl ${JOURNAL_ARGS[*]})"
    if [[ -n $J_SAMPLES ]]; then DETAIL+=$'\n'"  dernières :"$'\n'"$J_SAMPLES"; fi
  fi
}

check_restarts() {
  local n sum
  # NRestarts and the « Scheduled restart job » lines see the same restarts: the larger of the two, never their sum.
  n=$RESTART_DELTA
  (( J_RESTARTS > n )) && n=$J_RESTARTS
  # The window of the first versions (restarts.buckets) counted every « Started » line, a deploy's included: dropped once,
  # so an incident it opened closes on the next pass.
  if [[ -e $STATE_DIR/restarts.buckets ]]; then rm -f "$STATE_DIR/restarts.buckets"; fi
  bucket_add crash_restarts "$n" "$RESTART_WINDOW_MIN"; sum=$BSUM
  if (( sum >= RESTART_THRESHOLD )); then
    RESULT=bad DETAIL="$sum redémarrages automatiques après un crash de onlycase@ en $RESTART_WINDOW_MIN min (« Scheduled restart job », seuil $RESTART_THRESHOLD ; instance en ligne :${LIVE_PORT:-?})"
  fi
}

check_client_errors() {
  local sum
  [[ -n $J_NOTE ]] && { RESULT=skip; return; }
  bucket_add client_errors "$J_CLIENT" "$CLIENT_ERRORS_WINDOW_MIN"; sum=$BSUM
  if (( sum >= CLIENT_ERRORS_THRESHOLD )); then
    RESULT=bad DETAIL="$sum ligne(s) « [client-error] » en $CLIENT_ERRORS_WINDOW_MIN min (erreurs du navigateur nouvelles du jour, ou leur 10e, 100e… rapport du jour ; seuil $CLIENT_ERRORS_THRESHOLD ; détail dans la table ClientError)"
    if [[ -n $J_CLIENT_SAMPLES ]]; then DETAIL+=$'\n'"  dernières :"$'\n'"$J_CLIENT_SAMPLES"; fi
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
  fails=${S[fails]:-0}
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
  local m pct bad='' mounts=()
  read -r -a mounts <<<"$DISK_MOUNTS"
  (( ${#mounts[@]} )) || return 0
  # One df for every mount; its "File" column is the path as given, a missing path only gets a line on stderr.
  while read -r m pct; do
    pct=${pct%\%}
    [[ $pct =~ ^[0-9]+$ ]] || continue
    (( pct > DISK_MAX_PCT )) && bad+="${bad:+, }$m à $pct %"
  done < <(df --output=file,pcent -- "${mounts[@]}" 2>/dev/null || true)
  [[ -z $bad ]] || RESULT=bad DETAIL="$bad (seuil $DISK_MAX_PCT %)"
}

check_backup() {
  # The properties come from read_units' single systemctl call.
  local load=${BACKUP_PROPS[LoadState]:-} active=${BACKUP_PROPS[ActiveState]:-} result=${BACKUP_PROPS[Result]:-}
  local status=${BACKUP_PROPS[ExecMainStatus]:-} exit_ts=${BACKUP_PROPS[ExecMainExitTimestamp]:-} last_ok ref
  exit_ts=${exit_ts#@}
  if [[ $load != loaded ]]; then RESULT=bad DETAIL="unité $BACKUP_UNIT introuvable (LoadState=${load:-?}) : BACKUP_UNIT dans $CONFIG ?"; return; fi
  last_ok=${S[last_ok]:-}
  if [[ $result == success && $exit_ts =~ ^[0-9]+$ && ${status:-0} == 0 ]] && (( exit_ts > ${last_ok:-0} )); then
    last_ok=$exit_ts S[last_ok]=$exit_ts
  fi
  # No success known yet (just installed, or systemd forgot it at a reboot): counted from the first look.
  [[ -n ${S[first_seen]:-} ]] || S[first_seen]=$NOW
  ref=${last_ok:-${S[first_seen]}}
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
  incident=${S[incident]:-} alerted=${S[alerted]:-0} last_sent=${S[last_sent]:-0}
  if [[ $RESULT == bad ]]; then
    if [[ -z $incident ]]; then incident=$NOW alerted=0; S[incident]=$NOW S[alerted]=0; oneline "$DETAIL"; log "$c: bad: $ONELINE"; fi
    S[detail]=$DETAIL
    if (( ! alerted )); then
      queue "$c" alert "ALERTE · $(label "$c") (depuis $(fmt_time "$incident"))"$'\n'"  $DETAIL"
    elif (( REMIND_HOURS > 0 && NOW - last_sent >= REMIND_HOURS * 3600 )); then
      queue "$c" reminder "TOUJOURS EN COURS · $(label "$c") (depuis $(fmt_time "$incident"), $(fmt_dur $((NOW - incident))))"$'\n'"  $DETAIL"
    fi
    S[status]=bad
  else
    if [[ -n $incident ]]; then
      [[ ${S[status]:-} == bad ]] && log "$c: rétabli"
      local note=""
      (( alerted )) || note=$'\n'"  (l'alerte n'avait pas pu partir) : ${S[detail]:-}"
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
      if [[ ${S[status]:-} == bad ]]; then S[last_sent]=$NOW; else unset 'S[incident]' 'S[detail]'; S[alerted]=0 S[last_sent]=$NOW; fi ;;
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
      "$from" "$to" "$(b64 "$1")" "$(printf '%(%a, %d %b %Y %H:%M:%S +0000)T' "$NOW")" "$NOW" "$$" "$HOST"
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
  local c u=''
  if silenced; then
    read -r -n 32 u <"$SILENCE_FILE" || true
    u=${u//[!0-9]/}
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
  # Created 0700 (the unit's StateDirectoryMode keeps it so): no chmod on every pass.
  [[ -d $STATE_DIR ]] || install -d -m 0700 "$STATE_DIR"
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
  read_units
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
