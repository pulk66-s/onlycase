#!/usr/bin/env bash
# npm ci for the CI, bounded and retried once: a slow or stuck npm registry must fail the run with a clear message (nothing
# deployed, re-run it), never hang it until the job's timeout cancels it (one smoke job's npm ci hung for 1180 s).
#
# Usage: deploy/ci/npm-ci-retry.sh [npm ci arguments…]      e.g. deploy/ci/npm-ci-retry.sh --no-audit --no-fund
# Tunables (environment): NPM_CI_ATTEMPTS (2), NPM_CI_ATTEMPT_TIMEOUT (seconds per attempt, 210), NPM_CI_RETRY_PAUSE
# (seconds between attempts, 5), NPM (the npm executable; tests point it at a stub).
#
# Each attempt runs under `timeout` (TERM, then KILL 10 s later; GNU timeout signals its whole process group, so the
# postinstall's children go too). Two attempts fit the step's 8 minutes: 2 × (210 + 10) s + 5 s pause + cleanup ≈ 7.5 min.
# A normal npm ci takes 14–24 s on the runners: 210 s is ~10× that.
# npm's own network limits are shortened so a dead connection fails over to npm's internal retries quickly instead of
# waiting up to 5 minutes per request (npm 10 defaults: fetch-timeout 300000, fetch-retries 2, mintimeout 10000,
# maxtimeout 60000). Set through npm_config_* variables: nothing is written to ~/.npmrc.
# --prefer-offline: tarballs already in ~/.npm (restored by setup-node's `cache: npm`) are used without revalidation;
# whatever is missing still comes from the registry, so it is just as correct on a cache miss.
set -uo pipefail

attempts=${NPM_CI_ATTEMPTS:-2}
per_attempt=${NPM_CI_ATTEMPT_TIMEOUT:-210}
pause=${NPM_CI_RETRY_PAUSE:-5}
npm_cmd=${NPM:-npm}

export npm_config_fetch_timeout=${npm_config_fetch_timeout:-60000}
export npm_config_fetch_retries=${npm_config_fetch_retries:-3}
export npm_config_fetch_retry_mintimeout=${npm_config_fetch_retry_mintimeout:-2000}
export npm_config_fetch_retry_maxtimeout=${npm_config_fetch_retry_maxtimeout:-15000}

for ((i = 1; i <= attempts; i++)); do
  echo "::group::npm ci, attempt $i/$attempts (at most ${per_attempt}s)"
  start=$SECONDS
  rc=0
  timeout --kill-after=10 "$per_attempt" "$npm_cmd" ci --prefer-offline "$@" || rc=$?
  echo "::endgroup::"
  if ((rc == 0)); then
    echo "npm ci done in $((SECONDS - start))s (attempt $i/$attempts)"
    exit 0
  fi
  if ((rc == 124 || rc == 137)); then
    why="timed out after ${per_attempt}s"
  else
    why="failed (exit $rc) after $((SECONDS - start))s"
  fi
  if ((i < attempts)); then
    echo "::warning title=npm ci::attempt $i/$attempts $why: cleaning node_modules and retrying"
    # What a killed attempt left half-written goes before the next one starts from scratch.
    rm -rf node_modules
    sleep "$pause"
  else
    echo "npm ci attempt $i/$attempts $why"
  fi
done
rm -rf node_modules
echo "::error title=npm ci::npm registry unreachable or too slow after $attempts attempts, nothing was deployed; re-run the workflow"
exit 1
