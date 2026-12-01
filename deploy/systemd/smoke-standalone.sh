#!/usr/bin/env bash
# Smoke test of a production server as production runs it: `node .next/standalone/server.js` bound to 127.0.0.1 (with
# public/ and .next/static copied next to it, as onlycase-deploy does), answering on the given port.
#
#   deploy/systemd/smoke-standalone.sh <port>
#
# Every check runs twice: as is (the deploy's own health check), and as nginx forwards a visitor (Host, X-Forwarded-*).
# Checks status codes and redirect chains, <html lang> per cookie / Accept-Language, Cache-Control of pages, that every
# /_next/static asset of the home page loads, and that no redirect points at localhost. With SMOKE_UNIT=<systemd --user
# unit> or SMOKE_LOG=<file>, also fails if the server logged « Failed to proxy » (a proxy rewrite that left the process).
# Exits 1 on any failure.
set -uo pipefail

PORT=${1:?usage: smoke-standalone.sh <port>}
BASE="http://127.0.0.1:$PORT"
FORWARDED=(-H 'Host: onlycase.fr' -H 'X-Forwarded-Proto: https' -H 'X-Forwarded-Host: onlycase.fr' -H 'X-Forwarded-For: 1.2.3.4')
failures=0
fail() { echo "  FAIL $*"; failures=$((failures + 1)); }

# Status codes and Locations of a HEAD request and the redirects it follows, as "308 -> /aide | 200".
chain() {
  curl -sIL --max-redirs 10 "${@:2}" "$BASE$1" | tr -d '\r' | awk '
    tolower($1) ~ /^http\// { if (out != "") out = out " | "; out = out $2 }
    tolower($1) == "location:" { out = out " -> " $2 }
    END { print out }'
}

# Expected chain per path ("<status>" or "<status> -> <location> | <status>").
CASES=(
  "/|200"
  "/aide|200"
  "/legal/cgu|200"
  "/demo|200"
  "/creators|200"
  "/?x=1|200"
  "/fr|200"
  "/fr/aide|200"
  "/en|308 -> / | 200"
  "/en/aide|308 -> /aide | 200"
  "/fr/demo|307 -> /demo | 200"
  "/de/aide|404"
  "/sitemap.xml|200"
  "/api/flags|200"
)

# <html lang> of / for: expected lang, then curl headers.
LANG_CASES=(
  "en|"
  "fr|-H|Accept-Language: fr-FR,fr;q=0.9,en;q=0.8"
  "fr|-H|Cookie: oc_locale=fr"
  "en|-H|Cookie: oc_session=x|-H|Accept-Language: fr"
  "en|-H|Cookie: oc_locale=en|-H|Accept-Language: fr"
)

run() {
  local mode=$1; shift
  local extra=("$@")
  echo "== $mode"

  echo "-- status codes (curl -sIL)"
  local c path want got
  for c in "${CASES[@]}"; do
    path=${c%%|*}; want=${c#*|}
    got=$(chain "$path" "${extra[@]}")
    printf '  %-14s %s\n' "$path" "$got"
    [[ $got == "$want" ]] || fail "$path: expected « $want », got « $got »"
    [[ $got == *localhost* ]] && fail "$path: a redirect points at localhost"
  done

  echo "-- <html lang> of /"
  local spec lang args html
  for spec in "${LANG_CASES[@]}"; do
    IFS='|' read -r -a args <<<"$spec"
    lang=${args[0]}; args=("${args[@]:1}")
    [[ ${#args[@]} -eq 1 && -z ${args[0]} ]] && args=()
    html=$(curl -s "${extra[@]}" "${args[@]}" "$BASE/" | grep -oE '<html[^>]* lang="[^"]*"' | grep -oE 'lang="[^"]*"' | head -1)
    printf '  %-60s %s\n' "${args[*]:-(no header)}" "$html"
    [[ $html == "lang=\"$lang\"" ]] || fail "<html lang> with ${args[*]:-no header}: expected $lang, got ${html:-none}"
  done
  html=$(curl -s "${extra[@]}" -H 'Accept-Language: fr' "$BASE/aide" | grep -oE '<html[^>]* lang="[^"]*"' | grep -oE 'lang="[^"]*"' | head -1)
  printf '  %-60s %s\n' "/aide, Accept-Language: fr" "$html"
  [[ $html == 'lang="fr"' ]] || fail "/aide with Accept-Language fr: got ${html:-none}"

  echo "-- Cache-Control of pages"
  local cc
  for path in / /aide /fr/aide /demo; do
    cc=$(curl -sI "${extra[@]}" "$BASE$path" | tr -d '\r' | awk 'tolower($1) == "cache-control:" { $1 = ""; print substr($0, 2) }')
    printf '  %-14s %s\n' "$path" "$cc"
    [[ $cc == *private* && $cc == *no-store* ]] || fail "$path: Cache-Control « $cc » is not private, no-store"
  done

  echo "-- assets_ok (every /_next/static js/css of / answers 200)"
  local page rc assets asset code n=0
  page=$(curl -sL --max-redirs 10 "${extra[@]}" "$BASE/"); rc=$?
  if (( rc != 0 )); then
    fail "curl -sL / failed (curl exit $rc): $(curl -s -o /dev/null -w 'HTTP %{http_code}, Location: %{redirect_url}' "${extra[@]}" "$BASE/")"
  else
    assets=$(grep -oE '/_next/static/[^"]+\.(css|js)' <<<"$page" | sort -u)
    [[ -n $assets ]] || fail "/ links no /_next/static asset"
    for asset in $assets; do
      code=$(curl -s -o /dev/null -w '%{http_code}' "${extra[@]}" "$BASE$asset")
      n=$((n + 1))
      [[ $code == 200 ]] || fail "$asset answered $code"
    done
    echo "  $n static assets checked"
  fi
}

run "without proxy headers"
run "as nginx forwards (Host onlycase.fr, X-Forwarded-Proto https)" "${FORWARDED[@]}"

echo "== server log"
log=""
if [[ -n ${SMOKE_UNIT:-} ]]; then log=$(journalctl --user -u "$SMOKE_UNIT" --no-pager -o cat 2>/dev/null)
elif [[ -n ${SMOKE_LOG:-} ]]; then log=$(cat "$SMOKE_LOG")
else echo "  (no SMOKE_UNIT / SMOKE_LOG: log not checked)"
fi
if [[ -n ${SMOKE_UNIT:-}${SMOKE_LOG:-} ]]; then
  hits=$(grep -c "Failed to proxy" <<<"$log")
  echo "  « Failed to proxy »: $hits"
  (( hits == 0 )) || fail "the server logged « Failed to proxy » $hits times"
fi

if (( failures )); then echo "== $failures check(s) FAILED"; exit 1; fi
echo "== all checks passed"
