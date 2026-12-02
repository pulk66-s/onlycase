#!/usr/bin/env bash
# Dry run of onlycase-deploy.sh's blue-green switch, as a normal user, without systemd, nginx, npm, node or PostgreSQL: a copy
# of the script runs in a temporary root with stub commands. systemctl keeps the state of the units as files (a running
# instance is one whose file exists), nginx -t checks the upstream file, a reload copies it to what "nginx serves", and
# curl answers for a port only while its instance runs (502 when its release is marked BROKEN). Each scenario checks
# which port nginx serves, the release it runs, and what happened to the other instance. Both modes: source (a git archive,
# built on the server) and release (a tarball from make-release.sh, checked against the server, no build).
#   bash deploy/systemd/test-deploy-switch.sh
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
OLD=1111111111111111111111111111111111111111
NEW=2222222222222222222222222222222222222222
NEW2=3333333333333333333333333333333333333333
fails=0
cases=0

stub() { printf '#!/usr/bin/env bash\n%s\n' "$2" >"$T/bin/$1"; chmod +x "$T/bin/$1"; }

# A source tree as `git archive` sends it; "broken" makes the built server answer 502, "smoke-fails" its smoke test fail.
tarball() { # out, kind
  local src
  src=$(mktemp -d)
  mkdir -p "$src/public" "$src/deploy/systemd"
  printf '#!/usr/bin/env bash\n[[ -z ${FAIL_SMOKE:-} ]]\n' >"$src/deploy/systemd/smoke-standalone.sh"
  [[ ${2:-} == broken ]] && touch "$src/BROKEN"
  tar -czf "$1" -C "$src" .
  rm -rf "$src"
}

# A release as make-release.sh packs it, for commit $2 ($OUT.sha256: its sha256). M_NODE, M_ABI, M_ARCH, M_GLIBC, M_SHA
# change what its MANIFEST says; "broken" makes its server answer 502, "tampered" changes a file after SHA256SUMS,
# "no-manifest" leaves the MANIFEST out.
release_tarball() { # out, sha, kind
  local src
  src=$(mktemp -d)
  mkdir -p "$src/.next/standalone/.next/static" "$src/deploy/systemd" "$src/node_modules/prisma/build" "$src/prisma/migrations"
  echo 'require("http")' >"$src/.next/standalone/server.js"
  echo '// prisma CLI' >"$src/node_modules/prisma/build/index.js"
  printf '#!/usr/bin/env bash\n[[ -z ${FAIL_SMOKE:-} ]]\n' >"$src/deploy/systemd/smoke-standalone.sh"
  echo "$2" >"$src/REVISION"
  [[ ${3:-} == broken ]] && touch "$src/BROKEN"
  (cd "$src" && find . -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum) >"$src.sums" && mv "$src.sums" "$src/SHA256SUMS"
  [[ ${3:-} == tampered ]] && echo '// changed' >>"$src/.next/standalone/server.js"
  [[ ${3:-} == no-manifest ]] || printf '%s\n' FORMAT=1 "SHA=${M_SHA:-$2}" BUILT_AT=2026-12-02T00:00:00Z "NODE_VERSION=${M_NODE:-v22.22.1}" \
    "NODE_ABI=${M_ABI:-127}" PLATFORM=linux "ARCH=${M_ARCH:-x64}" LIBC=glibc "GLIBC=${M_GLIBC:-2.39}" \
    PRISMA_SCHEMA_ENGINE=schema-engine-debian-openssl-3.0.x "SHA256SUMS=$(sha256sum "$src/SHA256SUMS" | cut -d' ' -f1)" >"$src/MANIFEST"
  tar -czf "$1" -C "$src" .
  sha256sum "$1" | cut -d' ' -f1 >"$1.sha256"
  rm -rf "$src"
}

setup() {
  T=$(mktemp -d)
  mkdir -p "$T/bin" "$T/srv/releases/$OLD-1" "$T/srv/slots" "$T/units" "$T/timers" "$T/nginx"
  echo "$OLD" >"$T/srv/releases/$OLD-1/REVISION"
  ln -s "$T/srv/releases/$OLD-1" "$T/srv/slots/3000"
  ln -s "$T/srv/releases/$OLD-1" "$T/srv/app"
  printf 'server 127.0.0.1:3000;\n' >"$T/nginx/onlycase-upstream.conf"
  cp "$T/nginx/onlycase-upstream.conf" "$T/nginx-serves"
  touch "$T/units/onlycase@3000.service"
  : >"$T/defaults"
  tarball "$T/new.tar.gz"
  sed -e "s#^ROOT=/srv/onlycase#ROOT=$T/srv#" -e "s#^LOCK=.*#LOCK=$T/lock#" \
      -e "s#^UPSTREAM=.*#UPSTREAM=$T/nginx/onlycase-upstream.conf#" \
      -e "s#^DEFAULTS=.*#DEFAULTS=$T/defaults#" \
      -e "s#^LOG=.*#LOG=$T/deploy.log#" \
      -e "s#^NODE_BIN=.*#NODE_BIN=$T/bin/fakenode#" \
      -e "s#^BACKUPS=/var/backups/onlycase#BACKUPS=$T/backups#" "$HERE/onlycase-deploy.sh" >"$T/deploy.sh"
  # NOGUARD=1: the switch is not shielded from signals, to check that the cleanup alone also gets nginx back.
  [[ -n ${NOGUARD:-} ]] && sed -i 's/uninterruptible # the switch/: # unguarded (test)/' "$T/deploy.sh"

  # SIG_AT=nginx-t | reload: that step sends the deploy script a SIGTERM (once), as a dropped ssh or a Ctrl-C would.
  stub signal '[[ ${SIG_AT:-} == "$1" && ! -e "'"$T"'/signalled" ]] || exit 0; touch "'"$T"'/signalled"; kill -TERM "$2"'
  # systemctl: units as files in $T/units. FAIL_START=1: starting an instance fails. FAIL_RELOAD=1: nginx's reload fails.
  # A file onlycase-stop-<port>.service is a fired stop timer, its instance draining: the drain ends (the instance stops)
  # when that service is stopped (a stop job cannot be cancelled) or at the next nginx reload (later, on its own).
  stub systemctl 'U='"$T"'/units; echo "$*" >>"'"$T"'/systemctl.log"
drain() { local s p; for s in "$U"/onlycase-stop-*.service; do [[ -e $s ]] || continue; p=${s##*-stop-}; rm -f "$s" "$U/onlycase@$p"; done; }
case $1 in
  start) [[ -n ${FAIL_START:-} ]] && exit 1; touch "$U/$2" ;;
  stop) shift; rc=0
    for u; do
      if [[ $u == onlycase-stop-*.service && -e $U/$u ]]; then p=${u##*-stop-}; rm -f "$U/$u" "$U/onlycase@$p"
      elif [[ -e $U/$u ]]; then rm -f "$U/$u"
      elif [[ $u == onlycase-stop-* ]]; then rc=5; fi
    done; exit $rc ;;
  is-active) q=; [[ $2 == --quiet ]] && { q=1; shift; }; [[ -e $U/$2 ]] && { [[ $q ]] || echo active; exit 0; }; [[ $q ]] || echo inactive; exit 3 ;;
  reload) [[ $2 == nginx && -z ${FAIL_RELOAD:-} ]] || exit 1; signal reload $PPID
    cp "'"$T"'/nginx/onlycase-upstream.conf" "'"$T"'/nginx-serves"; drain ;;
  enable|disable|list-timers) ;;
  *) exit 1 ;;
esac'
  # systemd-run: the timer is a unit file, the command it would run is kept to be fired by the test.
  stub systemd-run 'for a; do [[ $a == --unit=* ]] && name=${a#--unit=}; done
while [[ $1 == -* ]]; do shift; done
touch "'"$T"'/units/$name.timer"; echo "$*" >"'"$T"'/timers/$name"'
  # FAIL_NGINX_T=1: the configuration test fails.
  stub nginx 'signal nginx-t $PPID; [[ -z ${FAIL_NGINX_T:-} ]] && grep -qE "^server 127\.0\.0\.1:300[01];$" "'"$T"'/nginx/onlycase-upstream.conf"'
  # curl: refused (exit 7) unless the instance of the port runs; 502 from a BROKEN release.
  stub curl 'url=${*: -1}; port=${url#http://127.0.0.1:}; port=${port%%/*}
[[ -e "'"$T"'/units/onlycase@$port.service" ]] || exit 7
code=200; [[ -e "'"$T"'/srv/slots/$port/BROKEN" ]] && code=502
if [[ " $* " == *" -o /dev/null "* ]]; then echo $code
elif [[ $url == */api/flags ]]; then echo "{\"lang_es\":false}"
elif [[ $code == 200 ]]; then echo "<script src=\"/_next/static/app.js\"></script>"
else echo "Bad Gateway"; fi'
  stub runuser 'shift 3; exec "$@"'
  stub install 'for a; do d=$a; done; mkdir -p "$d"'
  stub chown 'exit 0'
  # FAIL_MV_UPSTREAM=1: renaming anything onto the upstream file fails (full disk, read-only /etc…).
  stub mv '[[ -n ${FAIL_MV_UPSTREAM:-} && ${*: -1} == */onlycase-upstream.conf ]] && exit 1; exec /bin/mv "$@"'
  stub npm 'echo "$*" >>"'"$T"'/npm.log"; [[ $1 == run ]] && mkdir -p .next/standalone/.next .next/static; exit 0'
  # FAIL_MIGRATE=1: prisma migrate deploy fails (a failure half-way through the deploy).
  stub npx '[[ -z ${FAIL_MIGRATE:-} ]] && echo "npx $*" >>"'"$T"'/migrations.log"'
  # The server's node (NODE_BIN): SERVER_NODE, SERVER_ABI, SERVER_ARCH; FAIL_SHARP=1: sharp does not load. Runs the
  # release's prisma CLI (FAIL_MIGRATE as above), logging the migration and whether the idle instance was still up then.
  stub fakenode 'case $1 in
  -p) echo "${SERVER_NODE:-v22.22.1} ${SERVER_ABI:-127} ${SERVER_ARCH:-x64}" ;;
  -e) [[ -z ${FAIL_SHARP:-} ]] ;;
  node_modules/prisma/build/index.js) [[ -f $1 ]] || exit 1
    if [[ $2 == migrate ]]; then
      [[ -z ${FAIL_MIGRATE:-} ]] || exit 1
      echo "release $(cat REVISION) idle-up:$(ls "'"$T"'/units" | grep -c "onlycase@300[01].service")" >>"'"$T"'/migrations.log"
    fi ;;
  *) exit 1 ;;
esac'
  stub getconf 'echo "glibc ${SERVER_GLIBC:-2.43}"'
  stub pg_dump 'shift 2; touch "$1"'
  stub journalctl 'exit 0'
  stub sleep 'exit 0'
}

run() { # command [tarball]: runs the deploy script, sets $code
  code=0
  PATH="$T/bin:$PATH" bash "$T/deploy.sh" "$@" <"${STDIN:-$T/new.tar.gz}" >>"$T/out" 2>&1 || code=$?
}

# Fires the pending stop of port $1 (its rollback window is over).
fire() { local c; c=$(cat "$T/timers/onlycase-stop-$1"); rm -f "$T/units/onlycase-stop-$1.timer"; PATH="$T/bin:$PATH" ${c#/bin/}; }

serving() { sed -nE 's/^server 127\.0\.0\.1:([0-9]+);/\1/p' "$T/nginx-serves"; }
upstream() { sed -nE 's/^server 127\.0\.0\.1:([0-9]+);/\1/p' "$T/nginx/onlycase-upstream.conf"; }
rev() { cat "$T/srv/slots/$1/REVISION" 2>/dev/null || echo none; }
running() { [[ -e $T/units/onlycase@$1.service ]]; }
timer() { [[ -e $T/units/onlycase-stop-$1.timer ]]; }
nreleases() { find "$T/srv/releases" -mindepth 1 -maxdepth 1 -type d | wc -l; }

problems=()
expect() { # description, condition...
  local what=$1; shift
  "$@" || problems+=("$what")
}
finish() { # scenario name
  cases=$((cases + 1))
  if (( ${#problems[@]} == 0 )); then
    echo "ok   $1"
  else
    echo "FAIL $1"
    printf '     - %s\n' "${problems[@]}"
    sed 's/^/     | /' "$T/out"
    fails=$((fails + 1))
  fi
  problems=()
  rm -rf "$T"
}

# The live instance kept serving the old release, untouched; the new one is gone without a trace.
untouched() {
  expect "exit 1 (got $code)" test "$code" = 1
  expect "nginx still serves :3000 (serves :$(serving))" test "$(serving)" = 3000
  expect "upstream file still :3000 (is :$(upstream))" test "$(upstream)" = 3000
  expect ":3000 still runs $OLD" test "$(rev 3000)" = "$OLD"
  expect ":3000 still running" running 3000
  expect ":3000 never stopped" bash -c "! grep -qs '^stop onlycase@3000' '$T/systemctl.log'"
  expect ":3001 not left running" bash -c "! test -e '$T/units/onlycase@3001.service'"
  expect "slot 3001 put back (none before)" bash -c "! test -e '$T/srv/slots/3001'"
  expect "new release deleted ($(nreleases) releases)" test "$(nreleases)" = 1
  expect "app still the old release" test "$(cat "$T/srv/app/REVISION")" = "$OLD"
}

setup; echo ROLLBACK_WINDOW=0 >"$T/defaults"; run "$NEW"
expect "exit 0 (got $code)" test "$code" = 0
expect "nginx serves :3001" test "$(serving)" = 3001
expect ":3001 runs the new release" test "$(rev 3001)" = "$NEW"
expect ":3001 running" running 3001
expect ":3000 drained and stopped" bash -c "! test -e '$T/units/onlycase@3000.service'"
expect "nginx reloaded before :3000 stopped" bash -c "grep -n '' '$T/systemctl.log' | grep -E 'reload nginx|stop onlycase@3000' | head -1 | grep -q reload"
expect "onlycase@3001 enabled, @3000 disabled" grep -q 'disable --quiet onlycase@3000' "$T/systemctl.log"
expect "app points at the new release" test "$(cat "$T/srv/app/REVISION")" = "$NEW"
finish "a healthy deploy switches nginx and drains the old instance (ROLLBACK_WINDOW=0)"

setup; run "$NEW"
expect "exit 0 (got $code)" test "$code" = 0
expect "nginx serves :3001" test "$(serving)" = 3001
expect ":3000 still up for a rollback" running 3000
expect "its stop scheduled" grep -q 'systemctl stop onlycase@3000.service' "$T/timers/onlycase-stop-3000"
fire 3000
expect ":3000 stopped once the window is over" bash -c "! test -e '$T/units/onlycase@3000.service'"
expect "both releases kept for a rollback" test "$(nreleases)" = 2
finish "a healthy deploy keeps the old instance up for the rollback window, then stops it"

setup; tarball "$T/new.tar.gz" broken; run "$NEW"; untouched
expect "nginx never reloaded" bash -c "! grep -q 'reload nginx' '$T/systemctl.log'"
finish "an unhealthy release never gets the traffic"

setup; FAIL_SMOKE=1 run "$NEW"; untouched
finish "a release failing its smoke test never gets the traffic"

setup; FAIL_START=1 run "$NEW"; untouched
finish "a release that does not start never gets the traffic"

setup; FAIL_MIGRATE=1 run "$NEW"; untouched
expect "new instance never started" bash -c "! grep -qs 'start onlycase@3001' '$T/systemctl.log'"
finish "a failure half-way (migration) leaves the live instance serving"

setup; FAIL_NGINX_T=1 run "$NEW"; untouched
finish "nginx -t refusing the switch puts the upstream back and stops the new instance"

setup; FAIL_RELOAD=1 run "$NEW"; untouched
finish "a failing nginx reload puts the upstream back"

setup; run "$NEW"; run rollback
expect "exit 0 (got $code)" test "$code" = 0
expect "nginx serves :3000 again" test "$(serving)" = 3000
expect ":3000 runs the old release" test "$(rev 3000)" = "$OLD"
expect ":3000 never stopped (instant: its start is a no-op)" bash -c "! grep -qs '^stop onlycase@3000' '$T/systemctl.log'"
expect "its pending stop cancelled" bash -c "! test -e '$T/units/onlycase-stop-3000.timer'"
expect ":3001 kept up for a roll forward" running 3001
expect ":3001 stop scheduled" test -e "$T/timers/onlycase-stop-3001"
expect "app points at the old release" test "$(cat "$T/srv/app/REVISION")" = "$OLD"
run rollback
expect "rollback again goes forward to :3001" test "$(serving)-$(rev 3001)" = "3001-$NEW"
finish "rollback within the window switches back at once (and again forward)"

setup; run "$NEW"; fire 3000; run rollback
expect "exit 0 (got $code)" test "$code" = 0
expect ":3000 started again" grep -q 'start onlycase@3000' "$T/systemctl.log"
expect "nginx serves :3000" test "$(serving)-$(rev 3000)" = "3000-$OLD"
finish "rollback after the window starts the previous release first"

setup; tarball "$T/new.tar.gz"; run "$NEW"; fire 3000; touch "$T/srv/releases/$OLD-1/BROKEN"; run rollback
expect "exit 1 (got $code)" test "$code" = 1
expect "nginx still serves :3001" test "$(serving)-$(rev 3001)" = "3001-$NEW"
expect ":3000 stopped again" bash -c "! test -e '$T/units/onlycase@3000.service'"
finish "a rollback to an instance that does not answer never switches"

setup; run "$NEW"; tarball "$T/new2.tar.gz"; STDIN=$T/new2.tar.gz run "$NEW2"
expect "exit 0 (got $code)" test "$code" = 0
expect "second deploy back on :3000" test "$(serving)-$(rev 3000)" = "3000-$NEW2"
expect ":3001 keeps the first deploy for a rollback" test "$(rev 3001)" = "$NEW"
expect "the oldest release pruned" test "$(nreleases)" = 2
STDIN=$T/new.tar.gz run "$OLD"
expect "third deploy on :3001 again" test "$(serving)-$(rev 3001)" = "3001-$OLD"
finish "deploys in a row alternate ports"

setup; rm "$T/nginx/onlycase-upstream.conf"; run "$NEW"
expect "exit 1 (got $code)" test "$code" = 1
expect "nothing started" bash -c "! test -s '$T/systemctl.log'"
finish "without the blue-green layout the script refuses before doing anything"

setup; run status
expect "status names the live port" grep -q '^live: :3000' "$T/out"
finish "status"

# Signals during the switch. Shielded (the real script): the switch completes. Unshielded: the cleanup reads the upstream
# file, puts nginx back on the live instance, and only then stops the new one.
for at in nginx-t reload; do
  setup; SIG_AT=$at run "$NEW"
  expect "signal sent" test -e "$T/signalled"
  expect "exit 0 (got $code)" test "$code" = 0
  expect "nginx serves :3001 with the new release, running" test "$(serving)-$(upstream)-$(rev 3001)" = "3001-3001-$NEW"
  expect ":3001 running" running 3001
  finish "a signal during $at does not stop the deploy's switch half-way"

  NOGUARD=1 setup; SIG_AT=$at run "$NEW"; untouched
  expect "signal sent" test -e "$T/signalled"
  finish "a signal during $at, unshielded: the cleanup puts nginx back on :3000 before stopping :3001"

  setup; run "$NEW"; SIG_AT=$at run rollback
  expect "exit 0 (got $code)" test "$code" = 0
  expect "nginx serves :3000 with the old release" test "$(serving)-$(upstream)-$(rev 3000)" = "3000-3000-$OLD"
  finish "a signal during $at does not stop the rollback's switch half-way"

  NOGUARD=1 setup; run "$NEW"; SIG_AT=$at run rollback
  expect "signal sent" test -e "$T/signalled"
  expect "exit 1 (got $code)" test "$code" = 1
  expect "nginx back on :3001 (serves :$(serving), file :$(upstream))" test "$(serving)-$(upstream)" = "3001-3001"
  expect ":3001 running" running 3001
  expect ":3000 still up, its stop armed again" bash -c "test -e '$T/units/onlycase@3000.service' && test -e '$T/units/onlycase-stop-3000.timer'"
  finish "a signal during $at of a rollback, unshielded: nginx back on :3001, :3000 keeps its stop"
done

setup; flock "$T/lock" sleep 30 & holder=$!
for _ in $(seq 50); do flock -n "$T/lock" true || break; /bin/sleep 0.1; done
run "$NEW"; kill "$holder"; wait "$holder" 2>/dev/null || true
expect "exit 1 (got $code)" test "$code" = 1
expect "said so" grep -q 'another deploy is running' "$T/out" "$T/deploy.log"
expect "nothing started or stopped" bash -c "! test -s '$T/systemctl.log'"
expect "nginx still on :3000" test "$(serving)" = 3000
finish "a deploy while another holds the lock does nothing"

# The live port is read under the lock: here the lock is only granted once "another deploy" has switched to :3001.
setup; mkdir -p "$T/srv/releases/$NEW2-0"; echo "$NEW2" >"$T/srv/releases/$NEW2-0/REVISION"
stub flock 'ln -sfn "'"$T"'/srv/releases/'"$NEW2"'-0" "'"$T"'/srv/slots/3001"; touch "'"$T"'/units/onlycase@3001.service"
printf "server 127.0.0.1:3001;\n" | tee "'"$T"'/nginx/onlycase-upstream.conf" >"'"$T"'/nginx-serves"
exec /usr/bin/flock "$@"'
run "$NEW"
expect "exit 0 (got $code)" test "$code" = 0
expect "deployed on :3000, the idle one by then" test "$(serving)-$(rev 3000)" = "3000-$NEW"
expect ":3001 (just live) never stopped" bash -c "! grep -q '^stop.*onlycase@3001' '$T/systemctl.log'"
expect ":3001 kept for a rollback" bash -c "test -e '$T/units/onlycase@3001.service' && test -e '$T/timers/onlycase-stop-3001'"
finish "the live port is read after taking the lock"

# Rollback right as the old instance's window ends: its stop timer has fired, the instance is draining.
setup; run "$NEW"; rm "$T/units/onlycase-stop-3000.timer"; touch "$T/units/onlycase-stop-3000.service"; run rollback
expect "exit 0 (got $code)" test "$code" = 0
expect "the draining stop cancelled" grep -q 'onlycase-stop-3000.service' "$T/systemctl.log"
expect ":3000 started again" grep -q '^start onlycase@3000' "$T/systemctl.log"
expect "nginx serves :3000, running" bash -c "test \"\$(sed -nE 's/^server 127.0.0.1:([0-9]+);/\1/p' '$T/nginx-serves')\" = 3000 && test -e '$T/units/onlycase@3000.service'"
finish "rollback while the old instance's stop is under way starts it again before switching"

setup; run "$NEW"; touch "$T/srv/releases/$OLD-1/BROKEN"; run rollback
expect "exit 1 (got $code)" test "$code" = 1
expect "nginx still serves :3001" test "$(serving)" = 3001
expect ":3000 still up (it was)" running 3000
expect "its stop armed again" timer 3000
finish "a failed rollback to an instance in its window gives it its stop back"

setup; mkdir -p "$T/srv/releases/stale-0"; run "$NEW"
expect "exit 0 (got $code)" test "$code" = 0
expect "the release no slot points to pruned" bash -c "! test -e '$T/srv/releases/stale-0'"
expect "both slot releases kept" bash -c "test -f '$T/srv/slots/3000/REVISION' && test -f '$T/srv/slots/3001/REVISION'"
expect "two releases left" test "$(nreleases)" = 2
finish "pruning keeps every release a slot points to"

setup; run "$NEW"; run rollback; fire 3001
expect "nginx serves :3000, running" bash -c "test -e '$T/units/onlycase@3000.service'"
expect "nginx serves :3000" test "$(serving)" = 3000
expect ":3001 stopped by its timer" bash -c "! test -e '$T/units/onlycase@3001.service'"
expect "no stop left for :3000" bash -c "! test -e '$T/units/onlycase-stop-3000.timer'"
finish "after a re-switch, only the now idle instance's timer fires"

# ssh gone without a tty: the reader of the script's output closes before the first line. The deploy still completes
# (and a failing one still cleans up), its output in the log.
setup; set +o pipefail; PATH="$T/bin:$PATH" bash "$T/deploy.sh" "$NEW" <"$T/new.tar.gz" 2>&1 | true; code=${PIPESTATUS[0]}; set -o pipefail
expect "exit 0 (got $code)" test "$code" = 0
expect "nginx serves :3001 with the new release" test "$(serving)-$(rev 3001)" = "3001-$NEW"
expect "output kept in the log" grep -q '==> Deployed' "$T/deploy.log"
cp "$T/deploy.log" "$T/out" 2>/dev/null || true
finish "a deploy whose output pipe is closed (ssh dropped) still completes"

setup; tarball "$T/new.tar.gz" broken; set +o pipefail; PATH="$T/bin:$PATH" bash "$T/deploy.sh" "$NEW" <"$T/new.tar.gz" 2>&1 | true; code=${PIPESTATUS[0]}; set -o pipefail
cp "$T/deploy.log" "$T/out" 2>/dev/null || true; untouched
finish "a failing deploy whose output pipe is closed still cleans up"

setup; FAIL_MV_UPSTREAM=1 run "$NEW"; untouched
expect "no stop scheduled for :3000" bash -c "! test -e '$T/timers/onlycase-stop-3000'"
finish "an upstream file that cannot be written never counts as a switch"

setup; run "$NEW"; FAIL_MV_UPSTREAM=1 run rollback
expect "exit 1 (got $code)" test "$code" = 1
expect "nginx and the file still on :3001" test "$(serving)-$(upstream)" = "3001-3001"
expect ":3001 never stopped, nor timed" bash -c "test -e '$T/units/onlycase@3001.service' && ! test -e '$T/timers/onlycase-stop-3001'"
expect ":3000 keeps its stop" timer 3000
finish "a rollback whose upstream file cannot be written changes nothing"

# Killed between the file's rename and the reload: the file names :3001 (stopped here), nginx still serves :3000.
for cmd in "$NEW" rollback; do
  setup; mkdir -p "$T/srv/releases/$NEW2-0"; echo "$NEW2" >"$T/srv/releases/$NEW2-0/REVISION"
  ln -s "$T/srv/releases/$NEW2-0" "$T/srv/slots/3001"
  printf 'server 127.0.0.1:3001;\n' >"$T/nginx/onlycase-upstream.conf"
  run "$cmd"
  expect "exit 1 (got $code)" test "$code" = 1
  expect "says why" grep -q 'nginx may be serving :3000' "$T/deploy.log"
  expect "nothing started, stopped or reloaded" bash -c "! test -s '$T/systemctl.log'"
  expect ":3000 still serving and running" bash -c "test -e '$T/units/onlycase@3000.service'"
  expect "nginx still on :3000" test "$(serving)" = 3000
  expect "releases untouched" test "$(nreleases)" = 2
  finish "${cmd/$NEW/deploy} refuses when the upstream file names a port that does not answer and the other does"
done

# ---- Release mode: a tarball built by CI (make-release.sh), nothing built here.
rel() { # sha [kind]: packs $T/rel.tar.gz and runs `release <sha> <its sha256>` as the forced ssh command passes it (one argument)
  release_tarball "$T/rel.tar.gz" "$@"
  STDIN=$T/rel.tar.gz run "release $1 $(cat "$T/rel.tar.gz.sha256")"
}
# Refused before anything changed: nothing stopped, started or reloaded, no release left, nginx on :3000.
refused() { # reason (grep -E in the log)
  expect "exit 1 (got $code)" test "$code" = 1
  expect "says why ($1)" grep -qE "$1" "$T/deploy.log"
  expect "no systemctl call at all" bash -c "! test -s '$T/systemctl.log'"
  expect "nginx and the file still on :3000" test "$(serving)-$(upstream)" = "3000-3000"
  expect ":3000 still running $OLD" bash -c "test -e '$T/units/onlycase@3000.service' && test \"\$(cat '$T/srv/slots/3000/REVISION')\" = $OLD"
  expect "no slot 3001" bash -c "! test -e '$T/srv/slots/3001'"
  expect "no release nor upload left ($(ls -A "$T/srv/releases" | tr '\n' ' '))" test "$(ls -A "$T/srv/releases")" = "$OLD-1"
  expect "no migration" bash -c "! test -e '$T/migrations.log'"
}

setup; rel "$NEW"
expect "exit 0 (got $code)" test "$code" = 0
expect "nginx serves :3001 with the new release" test "$(serving)-$(rev 3001)" = "3001-$NEW"
expect ":3001 running, :3000 kept for the window" bash -c "test -e '$T/units/onlycase@3001.service' && test -e '$T/units/onlycase@3000.service'"
expect "migrated with the release's prisma CLI" grep -q "^release $NEW" "$T/migrations.log"
expect "no npm at all (no npm ci, no build)" bash -c "! test -e '$T/npm.log'"
expect "the release has the .env link" test -L "$T/srv/slots/3001/.env"
expect "the upload is gone" bash -c "! ls -A '$T/srv/releases' | grep -q incoming"
expect "the release mode is logged" grep -q "release mode" "$T/deploy.log"
expect "server node logged" grep -q 'server:  node v22.22.1' "$T/deploy.log"
finish "release: a good artifact deploys without npm"

setup; release_tarball "$T/rel.tar.gz" "$NEW"; STDIN=$T/rel.tar.gz run release "$NEW" "$(cat "$T/rel.tar.gz.sha256")"
expect "exit 0 (got $code)" test "$code" = 0
expect "nginx serves :3001 with the new release" test "$(serving)-$(rev 3001)" = "3001-$NEW"
finish "release: the by-hand form (three arguments) works too"

setup; release_tarball "$T/rel.tar.gz" "$NEW"; STDIN=$T/rel.tar.gz run "release $NEW $(sha256sum <"$T/new.tar.gz" | cut -d' ' -f1)"
refused 'checksum mismatch'
finish "release: a bad checksum is refused before anything changes"

setup; release_tarball "$T/rel.tar.gz" "$NEW"; head -c 200 "$T/rel.tar.gz" >"$T/cut.tar.gz"
STDIN=$T/cut.tar.gz run "release $NEW $(cat "$T/rel.tar.gz.sha256")"
refused 'checksum mismatch'
finish "release: a truncated upload is refused before anything changes"

setup; M_NODE=v24.11.0 M_ABI=137 rel "$NEW"
refused 'built with node v24.11.0, this server runs v22.22.1'
finish "release: a wrong node major is refused before anything changes"

setup; M_ABI=131 rel "$NEW"
refused 'ABI 131'
finish "release: a wrong node ABI is refused before anything changes"

setup; M_ARCH=arm64 rel "$NEW"
refused 'built for linux-arm64, this server is linux-x64'
finish "release: a wrong arch is refused before anything changes"

setup; M_GLIBC=2.45 rel "$NEW"
refused 'glibc 2.45, newer than this server.s 2.43'
finish "release: a glibc newer than the server's is refused before anything changes"

setup; echo EXPECTED_NODE_MAJOR=24 >"$T/defaults"; rel "$NEW"
refused 'EXPECTED_NODE_MAJOR=24'
finish "release: a server node that is not EXPECTED_NODE_MAJOR is refused before anything changes"

setup; echo 'EXPECTED_NODE_MAJOR=22 EXPECTED_ARCH=x64' >"$T/defaults"; SERVER_GLIBC=2.39 rel "$NEW"
expect "exit 0 (got $code)" test "$code" = 0
expect "nginx serves :3001" test "$(serving)-$(rev 3001)" = "3001-$NEW"
finish "release: matching EXPECTED_* and the same glibc deploy"

setup; M_SHA=$NEW2 rel "$NEW"
refused "MANIFEST is for commit '$NEW2'"
finish "release: a MANIFEST for another commit is refused before anything changes"

setup; rel "$NEW" no-manifest
refused 'no MANIFEST'
finish "release: a tarball without MANIFEST (a source tree) is refused before anything changes"

for bad in "release $NEW" "release $NEW abc" "release ${NEW}0 $(printf '%064d' 0)" "release $NEW $(printf '%064d' 0) x" "$NEW extra" "source"; do
  setup; run "$bad"
  expect "exit 2 (got $code)" test "$code" = 2
  expect "nothing at all" bash -c "! test -s '$T/systemctl.log' && ! test -e '$T/deploy.log'"
  finish "release: the command line '${bad//$NEW/<sha>}' is refused"
done

setup; rel "$NEW" tampered
untouched
expect "says why" grep -q 'do not match its SHA256SUMS' "$T/deploy.log"
expect "no systemctl call at all" bash -c "! test -s '$T/systemctl.log'"
finish "release: a file that does not match SHA256SUMS is refused, nothing stopped"

setup; FAIL_SHARP=1 rel "$NEW"; untouched
expect "says why" grep -q 'sharp does not load' "$T/deploy.log"
expect "no systemctl call at all" bash -c "! test -s '$T/systemctl.log'"
finish "release: sharp that does not load on the server is refused, nothing stopped"

setup; FAIL_MIGRATE=1 rel "$NEW"; untouched
expect "new instance never started" bash -c "! grep -qs 'start onlycase@3001' '$T/systemctl.log'"
finish "release: a migration failure leaves the live instance serving"

# The previous release (here :3000, in its rollback window) stays up through the checks and the migration.
setup; rel "$NEW"; FAIL_MIGRATE=1 rel "$NEW2"
expect "exit 1 (got $code)" test "$code" = 1
expect "nginx still on :3001 with $NEW" test "$(serving)-$(rev 3001)" = "3001-$NEW"
expect ":3000 still up, its stop still armed" bash -c "test -e '$T/units/onlycase@3000.service' && test -e '$T/units/onlycase-stop-3000.timer'"
finish "release: a failed migration keeps the rollback instance in its window"
setup; rel "$NEW"; rel "$NEW2"
expect "exit 0 (got $code)" test "$code" = 0
expect "the rollback instance was still up during the migration" grep -q "^release $NEW2 idle-up:2" "$T/migrations.log"
expect "back on :3000 with $NEW2" test "$(serving)-$(rev 3000)" = "3000-$NEW2"
finish "release: the idle instance is only stopped after the migration"

setup; rel "$NEW" broken; untouched
finish "release: an unhealthy release never gets the traffic"

# The source mode stays, as the fallback (`<sha>` or `source <sha>`).
setup; run "source $NEW"
expect "exit 0 (got $code)" test "$code" = 0
expect "nginx serves :3001 with the new release" test "$(serving)-$(rev 3001)" = "3001-$NEW"
expect "built here (npm ci + build)" bash -c "grep -q '^ci' '$T/npm.log' && grep -q '^run build' '$T/npm.log'"
expect "migrated with npx" grep -q '^npx prisma migrate deploy' "$T/migrations.log"
finish "source mode: 'source <sha>' still builds and deploys"

setup; rel "$NEW"; run "$NEW2" <"$T/new.tar.gz"
expect "exit 0 (got $code)" test "$code" = 0
expect "back on :3000 with $NEW2" test "$(serving)-$(rev 3000)" = "3000-$NEW2"
run rollback
expect "rollback to the release-mode deploy" test "$(serving)-$(rev 3001)" = "3001-$NEW"
finish "source mode after a release-mode deploy, then rollback"

echo "$((cases - fails))/$cases scenarios passed"
exit $((fails > 0))
