#!/usr/bin/env bash
# Exercises deploy/ci/npm-ci-retry.sh with an npm stub (no network, ~30 s). Usage: deploy/ci/test-npm-ci-retry.sh [path to npm-ci-retry.sh]
set -u
script=$(realpath "${1:-$(dirname "$0")/npm-ci-retry.sh}")
work=$(mktemp -d)
stub=$work/npm
cat >"$stub" <<'EOF'
#!/usr/bin/env bash
# Stub npm: behaviour per attempt from $STUB_PLAN (e.g. "hang ok"), attempt counter in $STUB_STATE.
n=$(( $(cat "$STUB_STATE" 2>/dev/null || echo 0) + 1 )); echo "$n" >"$STUB_STATE"
read -ra plan <<<"$STUB_PLAN"; what=${plan[$((n - 1))]}
echo "stub npm $* (attempt $n: $what; fetch-timeout=$npm_config_fetch_timeout retries=$npm_config_fetch_retries min=$npm_config_fetch_retry_mintimeout max=$npm_config_fetch_retry_maxtimeout)"
[[ -e node_modules ]] && echo "stub: node_modules left over from before!"
mkdir -p node_modules/half-written && echo partial >node_modules/half-written/index.js
case $what in
  ok) exit 0 ;;
  net) echo "npm error code ECONNRESET" >&2; echo "npm error network aborted" >&2; exit 1 ;;
  stubborn) trap "" TERM; while :; do sleep 1; done ;;  # ignores TERM, children too: only the KILL ends it
  hang) sleep 1000 & echo $! >"$STUB_STATE.child"; trap '' TERM; wait ;;  # ignores TERM: needs the KILL
esac
EOF
chmod +x "$stub"

run() {
  local name=$1 plan=$2 expect=$3
  rm -rf "$work/proj" "$work/state" "$work/state.child"; mkdir "$work/proj"
  echo "================ $name (plan: $plan; expect exit $expect)"
  local t0=$SECONDS rc=0
  (cd "$work/proj" && STUB_PLAN=$plan STUB_STATE=$work/state NPM=$stub NPM_CI_ATTEMPT_TIMEOUT=3 NPM_CI_RETRY_PAUSE=1 \
    "$script" --no-audit --no-fund) || rc=$?
  local left=no; [[ -e $work/proj/node_modules ]] && left=yes
  local orphan=no
  [[ -f $work/state.child ]] && kill -0 "$(cat "$work/state.child")" 2>/dev/null && orphan=yes
  echo "-> exit $rc in $((SECONDS - t0))s, attempts $(cat "$work/state"), node_modules after: $left, orphan sleep alive: $orphan"
  [[ $rc == "$expect" ]] && echo "PASS" || { echo "FAIL"; FAILED=1; }
}
FAILED=0
run "first attempt succeeds" "ok" 0
run "network failure, then success" "net ok" 0
run "hang, then success" "hang ok" 0
run "network failure twice" "net net" 1
run "hang twice" "hang hang" 1
run "hang, then network failure" "hang net" 1
run "TERM ignored (KILL after 10 s), then success" "stubborn ok" 0
rm -rf "$work"
exit $FAILED
