#!/usr/bin/env bash
# Installed as /usr/local/sbin/onlycase-deploy by setup.sh; run as root through the deploy user's forced ssh command
# (its only argument is the ssh command line):
#   ssh deploy@server "release <sha> <sha256>" < release.tar.gz    deploy the release CI built (make-release.sh): no build here
#   git archive --format=tar.gz <sha> | ssh deploy@server <sha>     source mode (fallback): deploy that commit, built here
#   ssh deploy@server rollback                                     send the traffic back to the other instance
#   ssh deploy@server status                                       which instance is live, what each one runs
# (by hand on the server: sudo onlycase-deploy release <sha> <sha256> < release.tar.gz, sudo onlycase-deploy <sha> < src.tar.gz…)
#
# Release mode (docs/DEPLOY_BLUE_GREEN.md, « Release construite par le CI »): the tarball is a ready release directory,
# received into root's own directory (size and time capped). Its sha256 (the argument), its member list (regular files,
# directories and relative symlinks inside it only; unpacked size, free space) and its MANIFEST (the commit; the Node major
# and ABI, arch and glibc it was built with, against this server's node and glibc and EXPECTED_* below) are checked before
# anything changes; then the app user extracts it, the tree is checked to be exactly its SHA256SUMS and SYMLINKS, and sharp
# and its prisma CLI (with the schema engine) are loaded once as a dry run. Then the same steps
# as the source mode, without npm ci nor next build; the idle instance is only stopped right before the new release starts.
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
#
# Working directory: the forced ssh command starts in the deploy user's home (0700), and runuser keeps it for the commands
# run as the app (as_app) or postgres, which cannot use it: GNU find -exec then fails ("Failed to restore initial working
# directory"). So the script starts from /, works with absolute paths, and cds into the release where a tool needs it
# (npm, prisma, node -e, the smoke test). HOME for the app's commands is $ROOT (as_app), never the caller's.
cd /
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
# The node every instance runs (onlycase@.service's ExecStart), which a release built by CI must match (release mode).
# EXPECTED_* empty: whatever that node is. Set (EXPECTED_NODE_MAJOR=22, EXPECTED_ARCH=x64): a server whose node drifted
# from them (an apt upgrade to another major…) refuses every release until the config and CI's .nvmrc follow.
NODE_BIN=/usr/bin/node
EXPECTED_NODE_MAJOR=
EXPECTED_ARCH=
# Release mode: where the upload lands (root's own 0700 directory, on disk: not the app-owned releases/, not a tmpfs), and
# the limits: the upload's size (400 MiB), the release's unpacked size (1.5 GiB), the space left on /srv afterwards (3 GiB),
# the upload's duration (seconds; the lock is held meanwhile).
INCOMING_DIR=/var/lib/onlycase-deploy/incoming
MAX_RELEASE_BYTES=419430400
MAX_UNPACKED_BYTES=1610612736
MIN_FREE_BYTES=3221225472
UPLOAD_TIMEOUT=600
# The tarball's member list: at most this many members (a real release has ~15.5k), read within LIST_TIMEOUT seconds.
MAX_MEMBERS=50000
LIST_TIMEOUT=120
DEFAULTS=/etc/default/onlycase-deploy
# shellcheck source=/dev/null
[[ -r $DEFAULTS ]] && . "$DEFAULTS"

# The forced ssh command passes the whole command line as one argument ("release <sha> <sha256>"); by hand, it may come as
# several. Either way the line must match one form exactly.
ARGS="$*"
MODE=
if [[ $ARGS == rollback || $ARGS == status ]]; then
  CMD=$ARGS
elif [[ $ARGS =~ ^release\ ([0-9a-f]{40})\ ([0-9a-f]{64})$ ]]; then
  MODE=release CMD=${BASH_REMATCH[1]} TARBALL_SHA256=${BASH_REMATCH[2]}
elif [[ $ARGS =~ ^(source\ )?([0-9a-f]{40})$ ]]; then
  MODE=source CMD=${BASH_REMATCH[2]}
else
  echo "usage: onlycase-deploy release <commit sha> <sha256> < release.tar.gz | [source] <commit sha> < source.tar.gz | rollback | status" >&2
  exit 2
fi

die() { echo "!! $*" >&2; exit 1; }
unit() { echo "onlycase@$1.service"; }
other() { if [[ $1 == "${PORTS[0]}" ]]; then echo "${PORTS[1]}"; else echo "${PORTS[0]}"; fi; }
as_app() { runuser -u onlycase -- env HOME=$ROOT NEXT_TELEMETRY_DISABLED=1 "$@"; }
# The commit in the release directory $1. Releases belong to the app: root never opens a file in them itself (a REVISION
# swapped for a symlink to /etc/shadow, /dev/zero or a fifo), the app reads at most 64 bytes, and only a commit sha counts.
read_revision() {
  local r
  r=$(as_app timeout 5 head -c 64 -- "$1/REVISION" 2>/dev/null) || true
  if [[ $r =~ ^[0-9a-f]{40}$ ]]; then echo "$r"; else echo '?'; fi
}
revision() { read_revision "$SLOTS/$1"; }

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
INCOMING=
SLOT_WAS=$(readlink "$SLOTS/$IDLE" || true)

# Root's upload directory: created if missing, refused if it is not a real directory of root's. Uploads a run left behind
# (killed: no cleanup) go, under the lock, at the start of every deploy, as do those of the first release-mode script,
# which kept them in releases/ (deleted as entries, never followed).
incoming_dir() {
  install -d -m 0700 -o root -g root "$INCOMING_DIR"
  [[ -d $INCOMING_DIR && ! -L $INCOMING_DIR && $(stat -c %u "$INCOMING_DIR") == "$(id -u)" ]] \
    || die "$INCOMING_DIR is not a directory owned by $(id -un) (a symlink?): refusing to write there"
  chmod 0700 "$INCOMING_DIR"
}
sweep_incoming() {
  if [[ -d $INCOMING_DIR && ! -L $INCOMING_DIR ]]; then
    find "$INCOMING_DIR" -mindepth 1 -maxdepth 1 -name 'release-*' -printf '    stale upload removed: %f\n' -delete
  fi
  find "$RELEASES" -mindepth 1 -maxdepth 1 -name '.incoming-*' -printf '    stale upload removed: %f\n' -delete 2>/dev/null || true
}

# Removes the releases no slot points to (under the lock: no other deploy is building one). Directories only, by their
# entry: a symlink in releases/ is removed, never followed.
prune_releases() {
  local d
  for d in "$RELEASES"/*; do
    [[ -e $d || -L $d ]] || continue
    [[ ! -L $d && ( $d -ef $SLOTS/${PORTS[0]} || $d -ef $SLOTS/${PORTS[1]} ) ]] && continue
    echo "    removing $d (no slot points to it)"
    rm -rf -- "$d"
  done
}

# Reads `tar -tvz` lines as they stream (never the whole listing in memory), prints the unpacked size of the regular files.
# Fails (saying why) as soon as there are more than MAX_MEMBERS members, or on any member that is not a regular file, a
# directory or a symlink (hard links, devices, fifos), with setuid/setgid/sticky bits, outside ./ or with a .. component,
# with " -> " in its name, under a symlink, or a symlink that is absolute or leads out of the release from its directory.
check_listing() {
  LC_ALL=C awk -v max="$MAX_MEMBERS" '
    function bad(msg) { print "!! " msg > "/dev/stderr"; err = 1; exit 1 }
    {
      if (NR > max) bad("more than MAX_MEMBERS=" max " members: refused")
      type = substr($1, 1, 1); line = $0
      sub(/^[^ ]+ +[^ ]+ +[^ ]+ +[^ ]+ +[^ ]+ +/, "", line) # mode, owner/group, size, date, time
      name = line; target = ""
      if (type != "-" && type != "d" && type != "l") bad("member neither a file, a directory nor a symlink: " $0)
      if ($1 ~ /[sStT]/) bad("setuid, setgid or sticky member: " $0)
      if (type == "l") {
        i = index(line, " -> "); if (!i) bad("unreadable symlink: " $0)
        name = substr(line, 1, i - 1); target = substr(line, i + 4)
        if (index(target, " -> ")) bad("member name with \" -> \": " $0)
      } else if (index(line, " -> ")) bad("member name with \" -> \": " $0)
      if (name !~ /^\.(\/|$)/) bad("member outside ./: " name)
      if (name ~ /(^|\/)\.\.(\/|$)/) bad(".. in a member path: " name)
      if (type == "l") {
        if (target == "" || target ~ /^\//) bad("absolute symlink: " name " -> " target)
        n = split(name, part, "/"); depth = 0
        for (k = 2; k < n; k++) if (part[k] != "" && part[k] != ".") depth++
        m = split(target, part, "/")
        for (k = 1; k <= m; k++) {
          if (part[k] == "..") { if (--depth < 0) bad("symlink out of the release: " name " -> " target) }
          else if (part[k] != "" && part[k] != ".") depth++
        }
        links[name "/"] = 1
      }
      names[NR] = name
      if (type == "-") total += $3
    }
    END {
      if (err) exit 1
      # Each member'"'"'s parent directories looked up among the symlinks: names x depth, not names x links.
      for (i in names) {
        n = split(names[i], part, "/"); prefix = part[1]
        for (k = 2; k < n; k++) {
          prefix = prefix "/" part[k]
          if ((prefix "/") in links) { print "!! member under a symlink: " names[i] > "/dev/stderr"; exit 1 }
        }
      }
      printf "%d\n", total
    }'
}

# Run as the app in the release directory $1 (SHA256SUMS' sha256 from the MANIFEST in $2): the files on disk are exactly
# those SHA256SUMS lists, with those sums; the symlinks exactly those SYMLINKS lists, each resolving inside the release;
# nothing else (no fifo, no device).
# shellcheck disable=SC2016 # expanded by the inner bash
VERIFY_TREE='set -euo pipefail; cd "$1"; export LC_ALL=C
no() { echo "!! $*" >&2; exit 1; }
[[ -f SHA256SUMS && ! -L SHA256SUMS && -f SYMLINKS && ! -L SYMLINKS ]] || no "no SHA256SUMS or SYMLINKS file in the release"
[[ $(sha256sum SHA256SUMS | cut -d" " -f1) == "$2" ]] || no "SHA256SUMS does not match the MANIFEST"
[[ -z $(find . ! -type f ! -type d ! -type l -print -quit) ]] || no "the release holds something else than files, directories and symlinks"
diff <(find . -type f ! -path ./SHA256SUMS ! -path ./MANIFEST | sort) <(cut -c67- SHA256SUMS | sort) >&2 \
  || no "files on disk and SHA256SUMS differ (above)"
diff <(find . -type l -printf "%p\t%l\n" | sort) SYMLINKS >&2 || no "symlinks on disk and SYMLINKS differ (above)"
root=$(realpath -e .)
while IFS=$(printf "\t") read -r link _; do
  t=$(realpath -e "$link") && [[ $t == "$root"/* ]] || no "$link resolves outside the release"
done <SYMLINKS
sha256sum -c --quiet --strict SHA256SUMS || no "files of the release do not match its SHA256SUMS"'

# Release mode: the tarball from stdin, its sha256 checked against the argument, then its MANIFEST against this server.
# Nothing has changed yet when one of them refuses.
version_le() { [[ $(printf '%s\n%s\n' "$1" "$2" | sort -V | head -n 1) == "$1" ]]; }
check_release() {
  local got manifest server node_v node_abi node_arch glibc major m_node m_major m_abi m_arch m_glibc
  local rc=0 size unpacked avail
  echo "==> Receiving the release"
  install -d -o onlycase -g onlycase "$RELEASES"
  incoming_dir
  # A new file (mktemp: O_EXCL, never an existing one or a symlink) in root's own directory; at most one byte over the cap
  # is read, within UPLOAD_TIMEOUT.
  INCOMING=$(mktemp "$INCOMING_DIR/release-XXXXXXXXXX")
  timeout "$UPLOAD_TIMEOUT" head -c $((MAX_RELEASE_BYTES + 1)) >"$INCOMING" || rc=$?
  (( rc != 124 )) || die "upload not finished after ${UPLOAD_TIMEOUT}s (UPLOAD_TIMEOUT): refused"
  (( rc == 0 )) || die "could not receive the upload (exit $rc)"
  size=$(stat -c %s "$INCOMING")
  (( size <= MAX_RELEASE_BYTES )) || die "upload larger than MAX_RELEASE_BYTES=$MAX_RELEASE_BYTES ($DEFAULTS): refused"
  got=$(sha256sum <"$INCOMING" | cut -d' ' -f1)
  [[ $got == "$TARBALL_SHA256" ]] || die "checksum mismatch: received $(du -h "$INCOMING" | cut -f1) with sha256 $got, expected $TARBALL_SHA256 (truncated upload?)"
  unpacked=$(timeout "$LIST_TIMEOUT" tar -tvzf "$INCOMING" | check_listing) \
    || die "unsafe or unreadable release tarball (above, or its listing took over ${LIST_TIMEOUT}s): refused"
  (( unpacked <= MAX_UNPACKED_BYTES )) || die "release of $unpacked bytes unpacked, over MAX_UNPACKED_BYTES=$MAX_UNPACKED_BYTES ($DEFAULTS): refused"
  avail=$(df -P -B1 "$RELEASES" | awk 'NR == 2 { print $4 }')
  [[ $avail =~ ^[0-9]+$ ]] && (( avail - unpacked >= MIN_FREE_BYTES )) \
    || die "not enough space on $RELEASES: ${avail:-?} bytes free, the release takes $unpacked and MIN_FREE_BYTES=$MIN_FREE_BYTES must stay free"
  manifest=$({ tar -xzOf "$INCOMING" ./MANIFEST 2>/dev/null || true; } | head -c 4096)
  [[ -n $manifest ]] || die "no MANIFEST in the tarball: not a release built by make-release.sh (a source tree? deploy it with <sha> alone)"
  mf() { sed -n "s/^$1=//p" <<<"$manifest" | head -n 1; }
  [[ $(mf FORMAT) == 1 ]] || die "MANIFEST format '$(mf FORMAT)' unknown to this onlycase-deploy (reinstall it from the release's deploy/systemd)"
  [[ $(mf SHA) == "$SHA" ]] || die "MANIFEST is for commit '$(mf SHA)', not $SHA"
  server=$("$NODE_BIN" -p '[process.version, process.versions.modules, process.arch].join(" ")') || die "$NODE_BIN does not run"
  read -r node_v node_abi node_arch <<<"$server"
  glibc=$(getconf GNU_LIBC_VERSION | awk '{print $2}')
  m_node=$(mf NODE_VERSION) m_abi=$(mf NODE_ABI) m_arch=$(mf ARCH) m_glibc=$(mf GLIBC)
  echo "    release: node $m_node (ABI $m_abi), $(mf PLATFORM)-$m_arch, glibc $m_glibc, built $(mf BUILT_AT)"
  echo "    server:  node $node_v (ABI $node_abi), linux-$node_arch, glibc $glibc"
  major=${node_v#v} m_major=${m_node#v}
  major=${major%%.*} m_major=${m_major%%.*}
  [[ -z $EXPECTED_NODE_MAJOR || $major == "$EXPECTED_NODE_MAJOR" ]] \
    || die "$NODE_BIN is $node_v but EXPECTED_NODE_MAJOR=$EXPECTED_NODE_MAJOR ($DEFAULTS): the server's node changed; align it, .nvmrc and the config"
  [[ -z $EXPECTED_ARCH || $node_arch == "$EXPECTED_ARCH" ]] || die "this server is $node_arch but EXPECTED_ARCH=$EXPECTED_ARCH ($DEFAULTS)"
  [[ -n $m_major && $m_major == "$major" ]] || die "release built with node $m_node, this server runs $node_v: another major (.nvmrc must name the server's)"
  [[ $m_abi == "$node_abi" ]] || die "release built for node ABI $m_abi, this server's node has ABI $node_abi"
  [[ $(mf PLATFORM) == linux && $m_arch == "$node_arch" ]] || die "release built for $(mf PLATFORM)-$m_arch, this server is linux-$node_arch"
  [[ $(mf LIBC) == glibc && -n $m_glibc && -n $glibc ]] || die "release built for libc '$(mf LIBC)' $m_glibc, this server has glibc '$glibc'"
  version_le "$m_glibc" "$glibc" || die "release built against glibc $m_glibc, newer than this server's $glibc: its native modules may not load"
  RELEASE_SUMS=$(mf SHA256SUMS)
}

# Extracts the checked release and tries what is native in it (sharp, the prisma CLI and its schema engine), as the app.
install_release() {
  echo "==> Unpacking into $REL"
  # Everything in releases/ (the app's) is done as the app: root only hands it the tarball on stdin. mkdir fails if
  # anything already has that name.
  as_app mkdir "$REL"
  as_app tar -xz -C "$REL" --no-same-owner --no-same-permissions <"$INCOMING"
  rm -f "$INCOMING"
  as_app find "$REL" -type f -perm /7000 -exec chmod ugo-st {} +
  as_app bash -c "$VERIFY_TREE" verify-release "$REL" "$RELEASE_SUMS" || die "the unpacked release is not what its MANIFEST describes (above)"
  [[ $(read_revision "$REL") == "$SHA" ]] || die "REVISION of the release is not $SHA"
  [[ -f $REL/.next/standalone/server.js ]] || die "no .next/standalone/server.js in the release"
  as_app ln -s $ROOT/.env "$REL/.env"
  cd "$REL"
  (cd .next/standalone && as_app "$NODE_BIN" -e 'require("sharp")') || die "sharp does not load from the release on this server"
  as_app CHECKPOINT_DISABLE=1 "$NODE_BIN" node_modules/prisma/build/index.js --version >/dev/null \
    || die "the release's prisma CLI (or its schema engine) does not run on this server"
}

# Before the switch, a failure (any step: set -e) undoes what this deploy did, and only that: the live instance is never
# touched. Migrations already applied stay (they are additive).
on_exit() {
  local rc=$?
  uninterruptible
  [[ -z $INCOMING ]] || rm -f "$INCOMING"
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

echo "==> Deploying $SHA ($MODE mode) on :$IDLE (live: :$ACTIVE, $(revision "$ACTIVE"))"
# The idle instance is the previous release kept for a rollback: its window ends here.
stop_idle() {
  cancel_stop "$IDLE"
  if systemctl is-active --quiet "$(unit "$IDLE")"; then
    echo "==> Stopping the idle :$IDLE ($(revision "$IDLE")): its rollback window ends"
  fi
  systemctl stop "$(unit "$IDLE")"
}

sweep_incoming
# What a run killed before its cleanup (SIGKILL, power loss) left in releases/ goes too.
prune_releases
if [[ $MODE == release ]]; then
  check_release
  install_release
else
  # Source mode: now, before the build needs the memory.
  stop_idle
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
fi

echo "==> Backing up the database"
install -d -m 0700 -o postgres -g root "$BACKUPS"
# From /: the working directory here is the release, the app's, which postgres need not be able to read.
(cd / && runuser -u postgres -- pg_dump -Fc -f "$BACKUPS/onlycase-$(date -u +%Y%m%d-%H%M%S)-predeploy-${SHA:0:7}.dump" onlycase)
# shellcheck disable=SC2012 # names without spaces
ls -1t "$BACKUPS"/*-predeploy-*.dump | tail -n +$((KEEP_BACKUPS + 1)) | xargs -r rm -f --

# From here the live instance (old code) runs on the new schema: additive migrations only.
echo "==> Migrating the database"
if [[ $MODE == release ]]; then
  as_app CHECKPOINT_DISABLE=1 "$NODE_BIN" node_modules/prisma/build/index.js migrate deploy
  # No build here: the previous release keeps its rollback window until its port is needed.
  stop_idle
else
  as_app npx prisma migrate deploy
fi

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
prune_releases

echo "==> Deployed $SHA on :$IDLE"
