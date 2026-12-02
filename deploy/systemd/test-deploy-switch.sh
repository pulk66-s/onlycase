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
# Every scenario runs from a working directory nobody else can use, as the forced ssh command does (the deploy user's
# 0700 home): the runuser stub below makes the app's commands fail there the way they do on the server.
LOCKED=$(mktemp -d)
cd "$LOCKED" && chmod 000 "$LOCKED"
trap 'chmod 700 "$LOCKED"; rmdir "$LOCKED"' EXIT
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
# "no-manifest" leaves the MANIFEST out. Like a real build, it holds a relative symlink inside the release (SYMLINKS).
release_tarball() { # out, sha, kind
  local src
  src=$(mktemp -d)
  mkdir -p "$src/.next/standalone/.next/static" "$src/deploy/systemd" "$src/node_modules/prisma/build" "$src/prisma/migrations" \
    "$src/.next/standalone/node_modules/sharp" "$src/.next/standalone/.next/node_modules"
  echo 'require("http")' >"$src/.next/standalone/server.js"
  echo '// sharp' >"$src/.next/standalone/node_modules/sharp/index.js"
  ln -s ../../node_modules/sharp "$src/.next/standalone/.next/node_modules/sharp-20c6a5da84e2135f"
  printf './.next/standalone/.next/node_modules/sharp-20c6a5da84e2135f\t../../node_modules/sharp\n' >"$src/SYMLINKS"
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

# Adds one member to the release tarball $1 (and updates $1.sha256), as a hostile or broken build could: kinds below.
inject() { # tarball, kind
  python3 -I - "$1" "$2" <<'PY'
import io, sys, tarfile
path, kind = sys.argv[1], sys.argv[2]
src = tarfile.open(path, "r:gz")
members = [(m, src.extractfile(m).read() if m.isfile() else None) for m in src.getmembers()]
src.close()
def info(name, type=tarfile.REGTYPE, **kw):
    t = tarfile.TarInfo(name); t.type = type; t.mode = kw.pop("mode", 0o644); t.mtime = 1764633600
    for k, v in kw.items(): setattr(t, k, v)
    return t
extra = {
    "symlink-abs": [(info("./evil", tarfile.SYMTYPE, linkname="/etc/passwd"), None)],
    "symlink-out": [(info("./deploy/evil", tarfile.SYMTYPE, linkname="../../etc"), None)],
    "hardlink": [(info("./evil", tarfile.LNKTYPE, linkname="./REVISION"), None)],
    "fifo": [(info("./evil", tarfile.FIFOTYPE), None)],
    "device": [(info("./evil", tarfile.CHRTYPE, devmajor=1, devminor=5), None)],
    "absolute": [(info("/tmp/onlycase-test-evil"), b"x")],
    "dotdot": [(info("./deploy/../../evil"), b"x")],
    "setuid": [(info("./evil", mode=0o4755), b"x")],
    "under-symlink": [(info("./lnk", tarfile.SYMTYPE, linkname="deploy"), None), (info("./lnk/evil"), b"x")],
    "extra-file": [(info("./deploy/extra.sh"), b"echo not in SHA256SUMS")],
    "unlisted-symlink": [(info("./deploy/lnk", tarfile.SYMTYPE, linkname="systemd"), None)],
    "double-arrow": [(info("./deploy/a -> b", tarfile.SYMTYPE, linkname="systemd"), None)],
}[kind]
out = tarfile.open(path, "w:gz", format=tarfile.GNU_FORMAT)
for m, data in members + extra:
    if data is not None: m.size = len(data)
    out.addfile(m, io.BytesIO(data) if data is not None else None)
out.close()
PY
  sha256sum "$1" | cut -d' ' -f1 >"$1.sha256"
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
      -e "s#^INCOMING_DIR=.*#INCOMING_DIR=$T/incoming#" \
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
  # runuser keeps the caller's working directory. The app user cannot use one it may not read (here: any the test user
  # may not read): GNU find then fails as on the server, and so does any other command, stricter than the server, so
  # that no as_app call depends on the caller's directory. FAIL_APP_FIND=1: the app's find fails anyway (a failure right
  # after the unpack).
  stub runuser 'shift 3
cmd=$1; [[ $cmd == env ]] && { shift; while [[ $1 == *=* ]]; do shift; done; cmd=$1; }
if [[ ! -r . || ! -x . ]]; then
  if [[ $cmd == find ]]; then echo "find: Failed to restore initial working directory: $PWD: Permission denied" >&2
  else echo "runuser stub: $cmd run as the app from $PWD, which it cannot use" >&2; fi
  exit 1
fi
[[ $cmd == find && -n ${FAIL_APP_FIND:-} ]] && { echo "find: failed (FAIL_APP_FIND)" >&2; exit 1; }
exec "$@"'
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
  # FREE: the bytes df reports free on /srv (plenty by default).
  stub df 'printf "Filesystem 1-blocks Used Available Capacity Mounted\n/dev/sda1 0 0 %s 1%% /srv\n" "${FREE:-99999999999}"'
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
nreleases() { (cd / && find "$T/srv/releases" -mindepth 1 -maxdepth 1 -type d) | wc -l; }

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
  expect "no release nor upload left ($(ls -A "$T/srv/releases" "$T/incoming" 2>/dev/null | tr '\n' ' '))" \
    test "$(ls -A "$T/srv/releases")-$(ls -A "$T/incoming" 2>/dev/null)" = "$OLD-1-"
  expect "no migration" bash -c "! test -e '$T/migrations.log'"
}

setup; rel "$NEW"
expect "exit 0 (got $code)" test "$code" = 0
expect "nginx serves :3001 with the new release" test "$(serving)-$(rev 3001)" = "3001-$NEW"
expect ":3001 running, :3000 kept for the window" bash -c "test -e '$T/units/onlycase@3001.service' && test -e '$T/units/onlycase@3000.service'"
expect "migrated with the release's prisma CLI" grep -q "^release $NEW" "$T/migrations.log"
expect "no npm at all (no npm ci, no build)" bash -c "! test -e '$T/npm.log'"
expect "the release has the .env link" test -L "$T/srv/slots/3001/.env"
expect "the upload is gone" bash -c "! ls -A '$T/srv/releases' | grep -q incoming && test -z \"\$(ls -A '$T/incoming')\""
expect "the upload directory is private" test "$(stat -c %a "$T/incoming")" = 700
expect "the release's symlink is there and inside" test "$(readlink "$T/srv/slots/3001/.next/standalone/.next/node_modules/sharp-20c6a5da84e2135f")" = ../../node_modules/sharp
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

# ---- Release mode: what the tarball may hold, how big, where it lands.
if command -v python3 >/dev/null; then
  for kind in symlink-abs symlink-out hardlink fifo device absolute dotdot setuid under-symlink double-arrow; do
    setup; release_tarball "$T/rel.tar.gz" "$NEW"; inject "$T/rel.tar.gz" "$kind"
    STDIN=$T/rel.tar.gz run "release $NEW $(cat "$T/rel.tar.gz.sha256")"
    refused 'unsafe or unreadable release tarball'
    expect "nothing written outside" bash -c "! test -e /tmp/onlycase-test-evil && ! test -e '$T/srv/evil' && ! test -e '$T/evil'"
    finish "release: a member '$kind' is refused before anything changes"
  done
  for kind in extra-file unlisted-symlink; do
    setup; release_tarball "$T/rel.tar.gz" "$NEW"; inject "$T/rel.tar.gz" "$kind"
    STDIN=$T/rel.tar.gz run "release $NEW $(cat "$T/rel.tar.gz.sha256")"; untouched
    expect "says why" grep -qE 'differ \(above\)' "$T/deploy.log"
    expect "no systemctl call at all" bash -c "! test -s '$T/systemctl.log'"
    finish "release: an unpacked tree with '$kind' (not in SHA256SUMS / SYMLINKS) is refused, nothing stopped"
  done
else
  echo "skip (no python3): hostile tarball members"
fi

setup; echo MAX_RELEASE_BYTES=100 >"$T/defaults"; rel "$NEW"
refused 'larger than MAX_RELEASE_BYTES=100'
finish "release: an upload over MAX_RELEASE_BYTES is refused before anything changes"

setup; echo MAX_UNPACKED_BYTES=10 >"$T/defaults"; rel "$NEW"
refused 'over MAX_UNPACKED_BYTES=10'
finish "release: a release over MAX_UNPACKED_BYTES unpacked is refused before anything changes"

setup; FREE=3221225000 rel "$NEW"
refused 'not enough space'
finish "release: too little free space (MIN_FREE_BYTES left after) is refused before anything changes"

setup; echo UPLOAD_TIMEOUT=1 >"$T/defaults"; mkfifo "$T/fifo"; (exec 3>"$T/fifo"; /bin/sleep 4) & writer=$!
STDIN=$T/fifo run "release $NEW $(printf '%064d' 0)"; wait "$writer" 2>/dev/null || true
refused 'not finished after 1s'
finish "release: a stalled upload is cut after UPLOAD_TIMEOUT and refused"

# A compromised app owns releases/: what it plants there must never be followed by root.
setup; mkdir "$T/victim"; ln -s "$T/victim" "$T/incoming"; rel "$NEW"
refused 'is not a directory owned by'
expect "nothing written through the link" test -z "$(ls -A "$T/victim")"
finish "release: an upload directory that is a symlink is refused, nothing written through it"

setup; echo secret >"$T/victim"; ln -s "$T/victim" "$T/srv/releases/.incoming-$NEW-1234.tar.gz"; rel "$NEW"
expect "exit 0 (got $code)" test "$code" = 0
expect "the planted link removed, not followed" bash -c "! test -L '$T/srv/releases/.incoming-$NEW-1234.tar.gz' && test \"\$(cat '$T/victim')\" = secret"
expect "deployed" test "$(serving)-$(rev 3001)" = "3001-$NEW"
finish "release: a symlink planted at the old upload path is removed, never written through"

setup; mkdir -p "$T/incoming"; echo partial >"$T/incoming/release-AbCdEf1234"; rel "$NEW"
expect "exit 0 (got $code)" test "$code" = 0
expect "the stale upload swept" bash -c "! test -e '$T/incoming/release-AbCdEf1234'"
expect "said so" grep -q 'stale upload removed: release-AbCdEf1234' "$T/deploy.log"
finish "release: an upload a killed run left behind is swept under the lock"

setup; mkdir -p "$T/incoming"; echo partial >"$T/incoming/release-AbCdEf1234"; run "$NEW"
expect "exit 0 (got $code)" test "$code" = 0
expect "the stale upload swept by a source-mode deploy too" bash -c "! test -e '$T/incoming/release-AbCdEf1234'"
finish "source mode: also sweeps stale uploads"

setup; echo MAX_MEMBERS=5 >"$T/defaults"; rel "$NEW"
refused 'more than MAX_MEMBERS=5 members'
finish "release: more members than MAX_MEMBERS is refused before anything changes"

# A member-count bomb: 200k empty members (a few hundred KB gzipped), against the default MAX_MEMBERS (50000). The listing
# streams through awk, which stops at the cap: refused quickly, without holding the listing in memory.
if command -v python3 >/dev/null; then
  setup
  python3 -I - "$T/bomb.tar.gz" <<'PY'
import sys, tarfile
out = tarfile.open(sys.argv[1], "w:gz", format=tarfile.GNU_FORMAT)
for i in range(200000):
    t = tarfile.TarInfo("./f%d" % i); t.mtime = 1764633600; out.addfile(t)
out.close()
PY
  SECONDS=0; STDIN=$T/bomb.tar.gz run "release $NEW $(sha256sum <"$T/bomb.tar.gz" | cut -d' ' -f1)"; took=$SECONDS
  refused 'more than MAX_MEMBERS=50000 members'
  expect "refused quickly (${took}s)" test "$took" -lt 30
  finish "release: a member-count bomb is cut at MAX_MEMBERS while streaming"
fi

# Releases belong to the app: a REVISION it swapped for a symlink is read by the app, 64 bytes at most, and only a commit
# sha is shown. Never the target's content (here a shadow-like line), never an endless read.
setup; printf 'root:$6$SECRETHASHxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx:19000:0:99999:7:::\n' >"$T/shadow"
rm "$T/srv/releases/$OLD-1/REVISION"; ln -s "$T/shadow" "$T/srv/releases/$OLD-1/REVISION"
run status
expect "status shows ? for :3000" grep -q '^live: :3000 (?)' "$T/out"
rel "$NEW"
expect "the deploy still works (exit $code)" test "$code" = 0
expect "the target never printed" bash -c "! grep -q SECRETHASH '$T/out' '$T/deploy.log'"
finish "a REVISION symlinked to a root-only file is never printed"

setup; rm "$T/srv/releases/$OLD-1/REVISION"; ln -s /dev/zero "$T/srv/releases/$OLD-1/REVISION"
SECONDS=0; run status; took=$SECONDS
expect "status shows ? for :3000" grep -q '^live: :3000 (?)' "$T/out"
expect "answered at once (${took}s)" test "$took" -lt 10
finish "a REVISION symlinked to /dev/zero is read 64 bytes at most"

# The server's first release-mode deploy: a failure right after the unpack (there, the app's find in the caller's
# directory). Nothing may stay behind: not the partial release, not the upload.
setup; FAIL_APP_FIND=1 rel "$NEW"; untouched
expect "said why" grep -q 'FAIL_APP_FIND' "$T/deploy.log"
expect "no systemctl call at all" bash -c "! test -s '$T/systemctl.log'"
expect "no upload left" test -z "$(ls -A "$T/incoming")"
finish "release: a failure right after the unpack removes the partial release"

# A run killed before its cleanup leaves a release no slot points to: the next deploy removes it first (and a symlink
# planted in releases/ is removed, never followed).
setup; mkdir -p "$T/srv/releases/$NEW-20261202-105539/.next" "$T/victim"; touch "$T/victim/keep"
ln -s "$T/victim" "$T/srv/releases/planted"; rel "$NEW"
expect "exit 0 (got $code)" test "$code" = 0
expect "the leftover removed" bash -c "! test -e '$T/srv/releases/$NEW-20261202-105539'"
expect "the planted link removed, its target untouched" bash -c "! test -L '$T/srv/releases/planted' && test -e '$T/victim/keep'"
expect "deployed" test "$(serving)-$(rev 3001)" = "3001-$NEW"
finish "a release left by a killed run is removed by the next deploy"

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
