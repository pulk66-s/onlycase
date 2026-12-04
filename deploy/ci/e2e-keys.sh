#!/usr/bin/env bash
# Throwaway encryption keys for the CI smoke job's e2e journeys, generated per run and never stored anywhere but that
# job's $GITHUB_ENV file. Called at the end of make-release.sh (the « Package the release » step: CI logic lives in repo
# scripts, the workflow can't be changed by the merge token), i.e. after the build and the tarball, before the step that
# starts the release's server: the server, smoke-standalone.sh and Playwright of that job then see the key.
#
#   TWO_FACTOR_KEY  so the twoFactor journey (e2e/flags.spec.ts) runs the whole path (enrol, code, recovery code)
#                   instead of only the « no key » refusal.
#
# Does nothing (exit 0) unless ALL of these hold, so it can't reach production:
#   - GITHUB_ACTIONS=true and GITHUB_ENV names a writable file: only a GitHub Actions runner sets them. The production
#     server never runs this script (onlycase@.service starts server.js with /srv/onlycase/.env as its only environment;
#     onlycase-deploy installs a release, it never calls make-release.sh), and a local make-release.sh has no GITHUB_ENV.
#   - the variable is unset: a key given by the environment (a repository secret, someone's shell) is kept as is.
# The key goes to $GITHUB_ENV only: never into the release (the tarball is already written; make-release.sh also drops
# any .env next to server.js), never into the repository. $GITHUB_ENV is per job: the deploy job, which runs on other
# runners and only forwards the tarball, never sees it. It is masked in the job's log.
set -euo pipefail

[[ ${GITHUB_ACTIONS:-} == true && -n ${GITHUB_ENV:-} && -f ${GITHUB_ENV} && -w ${GITHUB_ENV} ]] || exit 0

for name in TWO_FACTOR_KEY; do
  if [[ -n ${!name:-} ]]; then
    echo "e2e: $name already set by the environment: kept"
    continue
  fi
  key=$(node -e 'process.stdout.write(require("crypto").randomBytes(32).toString("base64"))')
  [[ $key =~ ^[A-Za-z0-9+/]{43}=$ ]] || { echo "e2e: could not generate $name" >&2; exit 1; }
  echo "::add-mask::$key"
  echo "$name=$key" >>"$GITHUB_ENV"
  echo "e2e: throwaway $name generated for this job's later steps (server and Playwright), not stored anywhere else"
done
