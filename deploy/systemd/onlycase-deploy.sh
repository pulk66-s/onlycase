#!/usr/bin/env bash
# Installed as /usr/local/sbin/onlycase-deploy by setup.sh; run as root through the deploy user's forced ssh command
# (its only argument is the ssh command line):
#   git archive --format=tar.gz <sha> | ssh deploy@server <sha>     deploy that commit
#   ssh deploy@server rollback                                     send the traffic back to the other instance
#   ssh deploy@server status                                       which instance is live, what each one runs
# (by hand on the server: sudo onlycase-deploy <sha> < release.tar.gz, sudo onlycase-deploy rollback…)
#
# Blue-green (docs/DEPLOY_BLUE_GREEN.md): two instances of the standalone server, onlycase@3000 and onlycase@3001, each
# running the release its slot /srv/onlycase/slots/<port> points to (a directory of /srv/onlycase/releases). nginx sends
# the traffic to the one named in /etc/nginx/onlycase-upstream.conf (the live one); the other is idle.
# A deploy builds the new release in its own directory, dumps the database (last $KEEP_BACKUPS kept in $BACKUPS), migrates
# it, starts the new release on the idle port and health-checks it there (its static assets as is, as nginx forwards a
# visitor and in French, then the release's own deploy/systemd/smoke-standalone.sh). Only then is nginx switched to it
# (atomic file swap, nginx -t, reload: nginx's old workers finish the requests in flight on the old instance). Any failure
# before the switch leaves the live instance untouched: it never stops serving; the new instance is stopped, its slot put
# back, its release deleted.
# The old instance stays up, idle, for $ROLLBACK_WINDOW (`rollback` sends the traffic back to it at once), then gets a
# SIGTERM: it drains what it still serves and exits. After the window, `rollback` starts it again first (a few seconds).
# Migrations are not rolled back, and the old release runs on the new schema (during the deploy, and after a rollback):
# they must be additive (docs/DEPLOY_BLUE_GREEN.md); restore a dump with pg_restore --clean if one goes wrong.
set -euo pipefail

ROOT=/srv/onlycase
RELEASES=$ROOT/releases
SLOTS=$ROOT/slots
# Symlink to the live release, kept for the commands run "in the app" (README) and for its REVISION.
CURRENT=$ROOT/app
UPSTREAM=/etc/nginx/onlycase-upstream.conf
PORTS=(3000 3001)
BACKUPS=/var/backups/onlycase
KEEP_BACKUPS=20
LOCK=/run/onlycase-deploy.lock
LOG=/var/log/onlycase-deploy.log
# How long the previous instance stays up after a switch (a systemd time span; 0 stops it right away). Overridable in
# /etc/default/onlycase-deploy (ROLLBACK_WINDOW=30min, SMOKE=0).
ROLLBACK_WINDOW=10min
SMOKE=1
DEFAULTS=/etc/default/onlycase-deploy
# shellcheck source=/dev/null
[[ -r $DEFAULTS ]] && . "$DEFAULTS"

CMD=${1:-}
case $CMD in
  rollback | status) ;;
  *) [[ $CMD =~ ^[0-9a-f]{40}$ ]] || { echo "usage: onlycase-deploy <commit sha> < release.tar.gz | rollback | status" >&2; exit 2; } ;;
esac

die() { echo "!! $*" >&2; exit 1; }
unit() { echo "onlycase@$1.service"; }
other() { if [[ $1 == "${PORTS[0]}" ]]; then echo "${PORTS[1]}"; else echo "${PORTS[0]}"; fi; }
revision() { cat "$SLOTS/$1/REVISION" 2>/dev/null || echo '?'; }
as_app() { runuser -u onlycase -- env HOME=$ROOT NEXT_TELEMETRY_DISABLED=1 "$@"; }

# The live port is the one nginx sends the traffic to: the upstream file is the only record of it.
upstream_port() { sed -nE 's/^[[:space:]]*server[[:space:]]+127\.0\.0\.1:([0-9]+);.*/\1/p' "$UPSTREAM" 2>/dev/null | head -n 1 || true; }
read_active() {
  ACTIVE=$(upstream_port)
  [[ $ACTIVE == "${PORTS[0]}" || $ACTIVE == "${PORTS[1]}" ]] && [[ -d $SLOTS ]] \
    || die "no blue-green layout here ($UPSTREAM naming 127.0.0.1:${PORTS[0]} or :${PORTS[1]}, $SLOTS): see docs/DEPLOY_BLUE_GREEN.md"
  IDLE=$(other "$ACTIVE")
}

if [[ $CMD == status ]]; then
  read_active
  echo "live: :$ACTIVE ($(revision "$ACTIVE"))"
  for p in "${PORTS[@]}"; do
    echo ":$p  $(systemctl is-active "$(unit "$p")" || true)  $(readlink "$SLOTS/$p" || echo '(no release)')  $(revision "$p")"
  done
  systemctl list-timers --all --no-pager 'onlycase-stop-*' || true
  exit 0
fi

# Everything also goes to $LOG, through a tee that outlives the ssh connection: when CI's ssh drops (no tty, so no SIGHUP,
# just a closed pipe), the script's own writes never fail (EPIPE would stop it under set -e), and the cleanup or the end of
# a switch still runs. tee -p keeps writing the log once its stdout is gone.
exec > >(trap '' INT TERM HUP PIPE; exec tee -p -a "$LOG") 2>&1
trap '' PIPE

exec 9>"$LOCK"
flock -n 9 || die "another deploy is running"
# Read under the lock only: a deploy that held it may just have switched, and its live instance must not be taken for the idle one.
read_active
# The file may not be what nginx serves: a run killed (SIGKILL, power loss) between the file's rename and the reload leaves
# it naming the new port while nginx still sends the traffic to the old one. When the port it names does not answer and
# the other does, that is likely, and acting on the file would stop the instance really serving: refuse, without guessing
# (docs/DEPLOY_BLUE_GREEN.md, « Fichier upstream et nginx en désaccord »).
answers() { [[ $(curl -s -o /dev/null -m 5 -w '%{http_code}' "http://127.0.0.1:$1/" || true) =~ ^[23] ]]; }
if ! answers "$ACTIVE" && answers "$IDLE"; then
  die "$UPSTREAM names :$ACTIVE, which does not answer, while :$IDLE does: nginx may be serving :$IDLE. Nothing done; see docs/DEPLOY_BLUE_GREEN.md (« Fichier upstream et nginx en désaccord »)"
fi

# Every script and stylesheet the home page links must load too: a server missing .next/static still answers / with a 200.
# Extra arguments go to every curl (headers).
assets_ok() {
  local url=$1 page assets asset code rc; shift
  page=$(curl -sL --max-redirs 10 "$@" "$url"); rc=$?
  if (( rc != 0 )); then
    # Say why: a redirect loop (curl 47), a refused connection (7), a timeout (28)… with the first answer's status and Location.
    echo "!! curl -sL $* $url failed (curl exit $rc): $(curl -s -o /dev/null -w 'HTTP %{http_code}, Location: %{redirect_url}' "$@" "$url" || true)" >&2
    return 1
  fi
  assets=$(grep -oE '/_next/static/[^"]+\.(css|js)' <<<"$page" | sort -u)
  [[ -n $assets ]] || { echo "!! $url ($*) links no /_next/static asset" >&2; return 1; }
  for asset in $assets; do
    code=$(curl -s -o /dev/null -w '%{http_code}' "$@" "${url%/}$asset" || true)
    [[ $code == 200 ]] || { echo "!! $asset ($*) answered $code" >&2; return 1; }
  done
  echo "    $(wc -l <<<"$assets") static assets OK${*:+ ($*)}"
}

# Waits up to a minute for the instance on port $1 to answer, then checks its assets: plain, as nginx forwards a visitor
# (https + public host), and in French (the Accept-Language rewrite to /fr).
healthy() {
  local url="http://127.0.0.1:$1/" code
  for _ in $(seq 30); do
    code=$(curl -s -o /dev/null -w '%{http_code}' "$url" || true)
    if [[ $code =~ ^[23] ]]; then
      assets_ok "$url" && assets_ok "$url" -H 'X-Forwarded-Proto: https' -H 'Host: onlycase.fr' \
        && assets_ok "$url" -H 'X-Forwarded-Proto: https' -H 'Host: onlycase.fr' -H 'Accept-Language: fr-FR,fr;q=0.9'
      return
    fi
    sleep 2
  done
  echo "!! $url is not answering" >&2
  return 1
}

# The release's own smoke test (redirect chains, <html lang>, Cache-Control…) against the instance on port $1, for the
# state the lang_es flag has in the database. Releases older than the script skip it.
smoke() {
  local port=$1 script=$2/deploy/systemd/smoke-standalone.sh lang_es=off out hits
  [[ $SMOKE == 1 ]] || { echo "    smoke test off (SMOKE=$SMOKE)"; return 0; }
  [[ -f $script ]] || { echo "    no deploy/systemd/smoke-standalone.sh in this release: smoke test skipped"; return 0; }
  [[ $(curl -s "http://127.0.0.1:$port/api/flags" || true) == *'"lang_es":true'* ]] && lang_es=on
  if ! out=$(as_app env SMOKE_LANG_ES=$lang_es bash "$script" "$port" 2>&1); then
    echo "$out" | grep -E 'FAIL|^==' >&2
    echo "!! smoke-standalone.sh $port failed (lang_es $lang_es)" >&2
    return 1
  fi
  hits=$(journalctl -u "$(unit "$port")" --since "@$STARTED_AT" -o cat --no-pager 2>/dev/null | grep -c 'Failed to proxy' || true)
  (( ${hits:-0} == 0 )) || { echo "!! onlycase@$port logged « Failed to proxy » $hits times" >&2; return 1; }
  echo "    smoke-standalone.sh OK (lang_es $lang_es)"
}

write_upstream() {
  local tmp
  tmp=$(mktemp "$UPSTREAM.XXXXXX")
  printf '# Written by onlycase-deploy: the live instance, onlycase@%s. Included by the upstream block of the site.\nserver 127.0.0.1:%s;\n' "$1" "$1" >"$tmp"
  chmod 0644 "$tmp"
  mv -f "$tmp" "$UPSTREAM"
}

# Sends the traffic to port $1: a reload lets nginx's old workers finish their requests on the old instance. On a refusal
# (nginx -t, reload), the file goes back as it was and nothing changed for visitors.
switch_to() {
  write_upstream "$1"
  # A write that failed (mktemp, mv) leaves the file on the live port: nginx -t and the reload would pass, and the switch
  # would count as done while nginx still serves the old instance, which its timer then stops. Check what the file says.
  if [[ $(upstream_port) == "$1" ]] && nginx -t -q && systemctl reload nginx; then return 0; fi
  echo "!! nginx refused the switch to :$1, the traffic stays on :$ACTIVE" >&2
  write_upstream "$ACTIVE"
  systemctl reload nginx || true
  return 1
}

# The timer, and its service in case it already fired and is draining the instance (that stop cannot be undone: whoever
# needs the instance up starts it again afterwards, `systemctl start` waiting for the stop to end).
cancel_stop() { systemctl stop "onlycase-stop-$1.timer" "onlycase-stop-$1.service" 2>/dev/null || true; }

schedule_stop() {
  cancel_stop "$1"
  systemd-run --quiet --collect --unit="onlycase-stop-$1" --on-active="$ROLLBACK_WINDOW" --timer-property=AccuracySec=1s \
    /bin/systemctl stop "$(unit "$1")"
}

# On a failure before the commit: if the upstream file names port $1 (the switch was under way), the live port $2 goes back
# into it and nginx reloads, before anything is stopped. Fails when nginx won't take it: then nginx may be sending the
# traffic to $1, which must stay up.
back_to() {
  [[ $(upstream_port) == "$1" ]] || return 0
  echo "!! $UPSTREAM names :$1: putting :$2 back before stopping anything" >&2
  write_upstream "$2" && [[ $(upstream_port) == "$2" ]] && nginx -t -q && systemctl reload nginx && return 0
  echo "!! nginx did not take :$2 back: it may be sending the traffic to :$1, left running. Fix nginx, then onlycase-deploy status" >&2
  return 1
}

# After a switch: the new live instance starts at boot (not the other one), the app symlink follows, and the old instance
# drains and stops, now or after the rollback window.
after_switch() {
  local live=$1 old=$2 tmp
  systemctl enable --quiet "$(unit "$live")" || echo "!! could not enable $(unit "$live")" >&2
  systemctl disable --quiet "$(unit "$old")" || echo "!! could not disable $(unit "$old")" >&2
  if [[ -L $CURRENT || ! -e $CURRENT ]]; then
    tmp=$CURRENT.tmp-$$
    ln -sfn "$(readlink "$SLOTS/$live")" "$tmp" && mv -fT "$tmp" "$CURRENT" || echo "!! could not point $CURRENT at the live release" >&2
  else
    echo "!! $CURRENT is not a symlink: left as is (docs/DEPLOY_BLUE_GREEN.md, step 6)" >&2
  fi
  if [[ $ROLLBACK_WINDOW == 0 ]]; then
    cancel_stop "$old"
    sleep 2 # nginx's reload is asynchronous: let the new workers take over before the old instance stops accepting
    echo "==> Stopping :$old (drains the requests in flight)"
    systemctl stop "$(unit "$old")" || echo "!! could not stop $(unit "$old")" >&2
  elif schedule_stop "$old"; then
    echo "==> :$old ($(revision "$old")) stays up $ROLLBACK_WINDOW for \`onlycase-deploy rollback\`, then drains and stops"
  else
    echo "!! could not schedule the stop of :$old: stopping it now" >&2
    systemctl stop "$(unit "$old")" || true
  fi
}

STARTED=0
COMMITTED=0
STARTED_AT=$(date +%s)
# Before the switch a signal (Ctrl-C, ssh gone) stops the run and its cleanup undoes it. From the switch on, signals are
# ignored: the switch and what follows it (the old instance's stop, the boot unit) always run to the end.
trap 'exit 1' INT TERM HUP
uninterruptible() { trap '' INT TERM HUP; }

if [[ $CMD == rollback ]]; then
  TARGET=$IDLE
  [[ -L $SLOTS/$TARGET && -d $SLOTS/$TARGET/ ]] || die "no previous release on :$TARGET to roll back to"
  WAS_RUNNING=0
  on_exit() {
    local rc=$?
    uninterruptible
    (( rc != 0 && !COMMITTED )) || return 0
    set +e
    echo "!! rollback failed: :$ACTIVE ($(revision "$ACTIVE")) keeps serving" >&2
    back_to "$TARGET" "$ACTIVE" || return 0
    # An instance this run brought up goes down again; one that was already up (rollback window) gets its stop back.
    if (( WAS_RUNNING )); then schedule_stop "$TARGET"; elif (( STARTED )); then systemctl stop "$(unit "$TARGET")"; fi
  }
  trap on_exit EXIT
  echo "==> Rolling back from :$ACTIVE ($(revision "$ACTIVE")) to :$TARGET ($(revision "$TARGET"))"
  systemctl is-active --quiet "$(unit "$TARGET")" && WAS_RUNNING=1
  (( WAS_RUNNING )) || echo "    :$TARGET is stopped (rollback window over): starting it"
  cancel_stop "$TARGET"
  STARTED=1
  # Always: a no-op on a running instance, and a restart of one whose window just ended (its stop already under way).
  systemctl start "$(unit "$TARGET")"
  healthy "$TARGET" || exit 1
  uninterruptible # the switch
  switch_to "$TARGET" || exit 1
  COMMITTED=1
  set +e
  after_switch "$TARGET" "$ACTIVE"
  echo "==> Live on :$TARGET ($(revision "$TARGET")); \`onlycase-deploy rollback\` again goes forward to $(revision "$ACTIVE")"
  exit 0
fi

SHA=$CMD
REL=$RELEASES/$SHA-$(date -u +%Y%m%d-%H%M%S)
SLOT_WAS=$(readlink "$SLOTS/$IDLE" || true)

# Before the switch, a failure (any step: set -e) undoes what this deploy did, and only that: the live instance is never
# touched. Migrations already applied stay (they are additive).
on_exit() {
  local rc=$?
  uninterruptible
  (( rc != 0 && !COMMITTED )) || return 0
  set +e
  echo "!! deploy of $SHA failed before the switch: :$ACTIVE ($(revision "$ACTIVE")) keeps serving" >&2
  # Stopped mid-switch (signals are ignored there, so by a failure the switch did not handle itself): the upstream file is
  # the authority, and if it names :$IDLE, nginx goes back to :$ACTIVE first. Safer than counting the switch as done: the live instance is known good and still up, while nginx may never have loaded
  # :$IDLE (a failed nginx -t), and committing would then stop the instance it still sends the traffic to.
  back_to "$IDLE" "$ACTIVE" || { echo "!! $REL kept" >&2; return 0; }
  if (( STARTED )); then
    journalctl -u "$(unit "$IDLE")" -n 40 --no-pager >&2
    systemctl stop "$(unit "$IDLE")"
  fi
  if [[ -n $SLOT_WAS ]]; then ln -sfn "$SLOT_WAS" "$SLOTS/$IDLE"; else rm -f "$SLOTS/$IDLE"; fi
  rm -rf "$REL"
}
trap on_exit EXIT

echo "==> Deploying $SHA on :$IDLE (live: :$ACTIVE, $(revision "$ACTIVE"))"
# The idle instance is the previous release kept for a rollback: it goes now, before the build needs the memory.
cancel_stop "$IDLE"
if systemctl is-active --quiet "$(unit "$IDLE")"; then
  echo "==> Stopping the idle :$IDLE ($(revision "$IDLE")): its rollback window ends"
fi
systemctl stop "$(unit "$IDLE")"

echo "==> Unpacking into $REL"
install -d -o onlycase -g onlycase "$RELEASES" "$REL"
tar -xz -C "$REL" --no-same-owner
chown -R onlycase:onlycase "$REL"
ln -s $ROOT/.env "$REL/.env"
echo "$SHA" >"$REL/REVISION"

echo "==> Installing and building"
cd "$REL"
as_app npm ci --no-audit --no-fund
as_app npm run build
# The standalone server (see onlycase@.service) doesn't carry the static assets: they are copied next to it, as in the Dockerfile.
as_app cp -r public .next/standalone/public
as_app cp -r .next/static .next/standalone/.next/static

echo "==> Backing up the database"
install -d -m 0700 -o postgres -g root "$BACKUPS"
runuser -u postgres -- pg_dump -Fc -f "$BACKUPS/onlycase-$(date -u +%Y%m%d-%H%M%S)-predeploy-${SHA:0:7}.dump" onlycase
# shellcheck disable=SC2012 # names without spaces
ls -1t "$BACKUPS"/*-predeploy-*.dump | tail -n +$((KEEP_BACKUPS + 1)) | xargs -r rm -f --

# From here the live instance (old code) runs on the new schema: additive migrations only.
echo "==> Migrating the database"
as_app npx prisma migrate deploy

echo "==> Starting $SHA on :$IDLE"
ln -sfn "$REL" "$SLOTS/$IDLE"
STARTED=1
STARTED_AT=$(date +%s)
systemctl start "$(unit "$IDLE")"

echo "==> Checking :$IDLE"
# Called with `|| exit 1`: errexit stays off inside them, so they report their own failures.
healthy "$IDLE" || exit 1
smoke "$IDLE" "$REL" || exit 1

echo "==> Switching nginx to :$IDLE"
uninterruptible # the switch
switch_to "$IDLE" || exit 1
COMMITTED=1
set +e
after_switch "$IDLE" "$ACTIVE"

# Releases no slot points to (the one before the previous) go; the live one and the rollback one stay.
for d in "$RELEASES"/*/; do
  d=${d%/}
  [[ -d $d ]] || continue
  [[ $d -ef $SLOTS/${PORTS[0]} || $d -ef $SLOTS/${PORTS[1]} ]] || rm -rf "$d"
done

echo "==> Deployed $SHA on :$IDLE"
