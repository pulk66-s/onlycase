#!/usr/bin/env bash
# Dry run of onlycase-deploy.sh's release switch, as a normal user, without systemd, npm or PostgreSQL: a copy of the
# script runs in a temporary root with stub commands, and each scenario checks which release ends up live and started.
#   bash deploy/systemd/test-deploy-switch.sh
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
OLD=1111111111111111111111111111111111111111
NEW=2222222222222222222222222222222222222222
fails=0

stub() { printf '#!/usr/bin/env bash\n%s\n' "$2" >"$T/bin/$1"; chmod +x "$T/bin/$1"; }

setup() {
  T=$(mktemp -d)
  mkdir -p "$T/bin" "$T/srv/app" "$T/src/public"
  echo "$OLD" >"$T/srv/app/REVISION"
  tar -czf "$T/release.tar.gz" -C "$T/src" .
  sed -e "s#^ROOT=/srv/onlycase#ROOT=$T/srv#" -e "s#/run/onlycase-deploy.lock#$T/lock#" \
      -e "s#^BACKUPS=/var/backups/onlycase#BACKUPS=$T/backups#" "$HERE/onlycase-deploy.sh" >"$T/deploy.sh"
  # systemctl logs its calls; FAIL_START=1 makes the first start fail.
  stub systemctl 'echo "$*" >>"'"$T"'/systemctl.log"
[[ $1 == start && -n ${FAIL_START:-} && ! -e "'"$T"'/start-failed" ]] && { touch "'"$T"'/start-failed"; exit 1; }
exit 0'
  # FAIL_MV=1: the rename of the new release into place fails once.
  stub mv 'if [[ -n ${FAIL_MV:-} && $1 == *app.next && ! -e "'"$T"'/mv-failed" ]]; then touch "'"$T"'/mv-failed"; exit 1; fi
exec /bin/mv "$@"'
  stub runuser 'shift 3; exec "$@"'
  stub install 'for a; do d=$a; done; mkdir -p "$d"'
  stub chown 'exit 0'
  stub npm '[[ $1 == run ]] && mkdir -p .next/standalone/.next .next/static; exit 0'
  stub npx 'exit 0'
  stub pg_dump 'shift 2; touch "$1"'
  stub journalctl 'exit 0'
  stub sleep 'exit 0'
  # HEALTH=down: the new release never answers.
  stub curl 'if [[ " $* " == *" -o /dev/null "* ]]; then [[ ${HEALTH:-up} == up ]] && echo 200 || echo 502
else echo "<script src=\"/_next/static/app.js\"></script>"; fi'
}

check() { # name, expected exit, expected live revision
  local name=$1 want_exit=$2 want_rev=$3 got_exit=0
  PATH="$T/bin:$PATH" bash "$T/deploy.sh" "$NEW" <"$T/release.tar.gz" >"$T/out" 2>&1 || got_exit=$?
  local rev last
  rev=$(cat "$T/srv/app/REVISION" 2>/dev/null || echo none)
  last=$(tail -n 1 "$T/systemctl.log" 2>/dev/null || echo none)
  if [[ $got_exit == "$want_exit" && $rev == "$want_rev" && $last == start* ]]; then
    echo "ok   $name"
  else
    echo "FAIL $name: exit $got_exit (want $want_exit), live ${rev:0:7} (want ${want_rev:0:7}), last systemctl '$last'"
    sed 's/^/     /' "$T/out"
    fails=$((fails + 1))
  fi
  rm -rf "$T"
}

setup; check "a healthy release goes live" 0 "$NEW"
setup; FAIL_MV=1 check "a failing rename brings the previous release back up" 1 "$OLD"
setup; FAIL_START=1 check "a failing start brings the previous release back up" 1 "$OLD"
setup; HEALTH=down check "an unhealthy release is rolled back" 1 "$OLD"
exit $fails
