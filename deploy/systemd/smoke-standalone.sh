#!/usr/bin/env bash
# Smoke test of a production server as production runs it: `node .next/standalone/server.js` bound to 127.0.0.1 (with
# public/ and .next/static copied next to it, as onlycase-deploy does), answering on the given port.
#
#   deploy/systemd/smoke-standalone.sh <port>
#
# Every check runs twice: as is (the deploy's own health check), and as nginx forwards a visitor (Host, X-Forwarded-*).
# Checks status codes and redirect chains, <html lang> per cookie / Accept-Language, the security headers (enforced CSP,
# report-only CSP with its nonce on pages, no X-Powered-By) and the CSP report endpoint, Cache-Control of pages, that every
# /_next/static asset of the home page loads, and that no redirect points at localhost. With SMOKE_UNIT=<systemd --user
# unit> or SMOKE_LOG=<file>, also fails if the server logged « Failed to proxy » (a proxy rewrite that left the process).
# SMOKE_LANG_ES=off (default, the flag's default) or on: the Spanish checks for that state of the `lang_es` flag.
# Run the off checks on a server started while the flag was off: the prerendered public pages (language menu,
# hreflang) only follow a flag switched off on a running server once regenerated in the background (up to a minute,
# then one more request), so turning the flag off and smoke-testing right away would report a leak that is not one.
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
  "/en/opengraph-image/card|200"
  "/fr/opengraph-image/card|200"
  "/opengraph-image|308 -> /en/opengraph-image/card | 200"
  "/fr/opengraph-image|308 -> /fr/opengraph-image/card | 200"
)

# <html lang> of / for: expected lang, then curl headers.
LANG_CASES=(
  "en|"
  "fr|-H|Accept-Language: fr-FR,fr;q=0.9,en;q=0.8"
  "fr|-H|Cookie: oc_locale=fr"
  "en|-H|Cookie: oc_session=x|-H|Accept-Language: fr"
  "en|-H|Cookie: oc_locale=en|-H|Accept-Language: fr"
  "en|-H|Accept-Language: fr;q=0"
  "en|-H|Accept-Language: fr-FR;q=0.000, en;q=0.5"
  "fr|-H|Accept-Language: en;q=0, fr;q=0.1"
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

  echo "-- stale session cookie: cleared by GET /api/me only (Max-Age=0), so the browser's language applies again"
  local sc api
  for api in /api/me /api/me/history; do
    sc=$(curl -s -o /dev/null -D - "${extra[@]}" -H 'Cookie: oc_session=stale-token' "$BASE$api" | tr -d '\r' | awk 'tolower($1) == "set-cookie:" && $2 ~ /^oc_session=/ { $1 = ""; print substr($0, 2) }')
    printf '  %-16s with a stale oc_session: Set-Cookie %s\n' "$api" "${sc:-(none)}"
    if [[ $api == /api/me ]]; then
      [[ $sc == "oc_session=;"* && $sc == *Max-Age=0* ]] || fail "$api with a stale oc_session: expected Set-Cookie oc_session=; Max-Age=0, got « ${sc:-none} »"
    else
      # Any other route leaves it: a request in flight after a password change must not delete the new cookie.
      [[ -z $sc ]] || fail "$api with a stale oc_session: expected no Set-Cookie, got « $sc »"
    fi
  done

  echo "-- POST /api/client-errors (browser error reports): 204, another site 403, a body over 8 KiB 413"
  local ce_body='{"kind":"error","message":"smoke","frames":[],"path":"/"}' ce_got
  ce_got=$(curl -s -o /dev/null -w '%{http_code}' "${extra[@]}" -X POST -H 'Content-Type: text/plain;charset=UTF-8' --data "$ce_body" "$BASE/api/client-errors")
  ce_got+=" $(curl -s -o /dev/null -w '%{http_code}' "${extra[@]}" -X POST -H 'Origin: https://evil.example' --data "$ce_body" "$BASE/api/client-errors")"
  ce_got+=" $(head -c 9000 /dev/zero | tr '\0' x | curl -s -o /dev/null -w '%{http_code}' "${extra[@]}" -X POST --data-binary @- "$BASE/api/client-errors")"
  printf '  %s\n' "$ce_got"
  [[ $ce_got == "204 403 413" ]] || fail "/api/client-errors: expected « 204 403 413 », got « $ce_got »"

  echo "-- Spanish (flag lang_es ${SMOKE_LANG_ES:-off}): bare paths only ever redirected to /es, never rewritten"
  local es_cases spec2 p want2 got2
  if [[ ${SMOKE_LANG_ES:-off} == on ]]; then
    es_cases=(
      "/es||200" "/es/aide||200" "/es/legal/cgu||200" "/es/demo||307 -> /demo | 200"
      "/|Cookie: oc_locale=es|307 -> /es | 200"
      "/aide|Accept-Language: es-ES,es;q=0.9|307 -> /es/aide | 200"
      "/demo|Cookie: oc_locale=es|200"
      "/|Accept-Language: fr, es;q=0.5|200"
    )
  else
    es_cases=(
      "/es||404" "/es/aide||404" "/es/legal/cgu||404" "/es/opengraph-image/card||404"
      "/|Cookie: oc_locale=es|200" "/aide|Accept-Language: es-ES,es;q=0.9|200"
    )
  fi
  for spec2 in "${es_cases[@]}"; do
    IFS='|' read -r p hdr want2 <<<"$spec2"; want2=${spec2#*|*|}
    if [[ -n $hdr ]]; then got2=$(chain "$p" "${extra[@]}" -H "$hdr"); else got2=$(chain "$p" "${extra[@]}"); fi
    printf '  %-14s %-34s %s\n' "$p" "${hdr:-(no header)}" "$got2"
    [[ $got2 == "$want2" ]] || fail "$p ${hdr}: expected « $want2 », got « $got2 »"
    [[ $got2 == *localhost* ]] && fail "$p: a redirect points at localhost"
  done
  local es_lang_cases=("/|Cookie: oc_locale=es" "/|Accept-Language: es" "/aide|Accept-Language: es-ES" "/demo|Cookie: oc_locale=es")
  [[ ${SMOKE_LANG_ES:-off} == on ]] && es_lang_cases=("/demo|Cookie: oc_locale=es")
  for spec2 in "${es_lang_cases[@]}"; do
    IFS='|' read -r p hdr <<<"$spec2"
    html=$(curl -s "${extra[@]}" -H "$hdr" "$BASE$p" | grep -oE '<html[^>]* lang="[^"]*"' | grep -oE 'lang="[^"]*"' | head -1)
    printf '  <html> of %-8s %-30s %s\n' "$p" "$hdr" "$html"
    [[ $html == 'lang="en"' ]] || fail "$p with $hdr: expected lang=\"en\", got ${html:-none}"
  done
  # A member, or a visitor who chose French, keeps their language whatever the browser says (both modes).
  local who want_lang
  for spec2 in "oc_session=x|en" "oc_locale=fr|fr"; do
    IFS='|' read -r who want_lang <<<"$spec2"
    got2=$(chain / "${extra[@]}" -H "Cookie: $who" -H "Accept-Language: es-ES,es;q=0.9")
    html=$(curl -s "${extra[@]}" -H "Cookie: $who" -H "Accept-Language: es-ES,es;q=0.9" "$BASE/" | grep -oE '<html[^>]* lang="[^"]*"' | grep -oE 'lang="[^"]*"' | head -1)
    printf '  /  Cookie: %-14s Accept-Language: es   %s %s\n' "$who" "$got2" "$html"
    [[ $got2 == 200 && $html == "lang=\"$want_lang\"" ]] || fail "/ with $who and a Spanish browser: expected 200 lang=\"$want_lang\", got « $got2 » ${html:-none}"
  done
  if [[ ${SMOKE_LANG_ES:-off} == on ]]; then
    html=$(curl -s "${extra[@]}" "$BASE/es" | grep -oE '<html[^>]* lang="[^"]*"' | grep -oE 'lang="[^"]*"' | head -1)
    printf '  <html> of /es  %s\n' "$html"
    [[ $html == 'lang="es"' ]] || fail "/es: expected lang=\"es\", got ${html:-none}"
    # The redirect depends on the cookie or the browser: never stored by a shared cache.
    local cc307
    for hdr in "Cookie: oc_locale=es" "Accept-Language: es"; do
      cc307=$(curl -sI "${extra[@]}" -H "$hdr" "$BASE/aide" | tr -d '\r' | awk 'tolower($1) == "cache-control:" { $1 = ""; print substr($0, 2) }')
      printf '  307 of /aide (%s): Cache-Control %s\n' "$hdr" "$cc307"
      [[ $cc307 == *private* && $cc307 == *no-store* ]] || fail "307 of /aide with $hdr: Cache-Control « $cc307 » is not private, no-store"
    done
  else
    local leak
    leak=$(curl -s "${extra[@]}" "$BASE/sitemap.xml"; curl -s "${extra[@]}" "$BASE/fr"; curl -s "${extra[@]}" "$BASE/")
    if grep -qE '/es[/"<]|hrefLang="es"|>Español<' <<<"$leak"; then fail "Spanish leaks (sitemap, hreflang or language menu) while lang_es is off"; else echo "  no /es in the sitemap, no es hreflang, no Español in the menu"; fi
  fi

  echo "-- security headers (next.config.ts; report-only CSP with a fresh nonce on pages, src/proxy.ts)"
  local hdrs want_h ro nonce nonces code body
  for path in / /aide /fr/aide /demo /api/flags /sitemap.xml; do
    hdrs=$(curl -s -o /dev/null -D - "${extra[@]}" "$BASE$path" | tr -d '\r' | tr 'A-Z' 'a-z')
    for want_h in "x-content-type-options: nosniff" "x-frame-options: deny" "referrer-policy: strict-origin-when-cross-origin" \
      "strict-transport-security: max-age=63072000; includesubdomains" "permissions-policy: camera=(), microphone=(), geolocation=(), payment=()" \
      "content-security-policy: default-src 'self'; script-src 'self' 'unsafe-inline'; " 'reporting-endpoints: csp-endpoint="/api/csp-report"'; do
      grep -qF "$want_h" <<<"$hdrs" || fail "$path: no « $want_h »"
    done
    grep -q '^x-powered-by:' <<<"$hdrs" && fail "$path: X-Powered-By is sent"
    ro=$(grep '^content-security-policy-report-only:' <<<"$hdrs")
    case $path in
      /api/*|*.xml) [[ -z $ro ]] || fail "$path: a report-only CSP on a non-page response" ;;
      *)
        [[ $ro == *"script-src 'self' 'nonce-"*"' 'sha256-"* && $ro == *"report-to csp-endpoint"* ]] || fail "$path: report-only CSP « ${ro:-none} »"
        # How many tags of the page carry the nonce of its header: information only, never a failure. The static shell's
        # tags carry none, and a shell regenerated in the background keeps the nonce of the request that triggered it
        # (src/lib/csp.ts), so the count varies; only the dynamic part of the page is sure to carry this nonce.
        body=$(mktemp)
        nonce=$(curl -s -D - "${extra[@]}" "$BASE$path" -o "$body" | tr -d '\r' | grep -i '^content-security-policy-report-only:' | grep -oE "'nonce-[^']+'" | tr -d "'" | sed 's/^nonce-//')
        nonces=$(grep -oF "nonce=\"$nonce\"" "$body" | wc -l); rm -f "$body"
        printf '  %-14s report-only CSP ok, %s tags with its nonce\n' "$path" "$nonces" ;;
    esac
  done
  # An RSC fetch of a prefixed page (the language matchers run the proxy on it) gets no nonce: Next strips the RSC
  # header before the proxy, which goes by Sec-Fetch-Dest (src/proxy.ts). `_rsc=` is the hash of a bare RSC request.
  ro=$(curl -s -D - -o /dev/null "${extra[@]}" -H 'RSC: 1' -H 'Sec-Fetch-Dest: empty' "$BASE/fr/aide?_rsc=" | tr -d '\r' | grep -i '^content-security-policy-report-only:' || true)
  [[ -z $ro ]] || fail "RSC fetch of /fr/aide: report-only CSP « $ro »"
  printf '  %-14s no report-only CSP\n' "RSC /fr/aide"
  # A real (not known-noise) report, on purpose: it goes through the whole path, so each run of this smoke test (each
  # deploy) logs one `[csp] report script-src-elem blocked=inline path=/smoke` line per mode and writes one rate-limit
  # row per mode in the database (the limiter's own housekeeping drops it after a day). Expected, not an incident.
  code=$(curl -s -o /dev/null -w '%{http_code}' "${extra[@]}" -X POST -H 'Content-Type: application/csp-report' \
    --data '{"csp-report":{"document-uri":"https://onlycase.fr/smoke","effective-directive":"script-src-elem","blocked-uri":"inline"}}' "$BASE/api/csp-report")
  printf '  POST /api/csp-report  %s\n' "$code"
  [[ $code == 204 || $code == 429 ]] || fail "POST /api/csp-report answered $code"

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
