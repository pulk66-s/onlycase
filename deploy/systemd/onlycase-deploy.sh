#!/usr/bin/env bash
# Installed as /usr/local/sbin/onlycase-deploy by setup.sh; run as root through the deploy user's forced ssh command:
#   git archive --format=tar.gz <sha> | ssh deploy@server <sha>
# Builds the release next to the live one, dumps the database (last $KEEP_BACKUPS kept in $BACKUPS), migrates it, swaps
# the directories (service stopped in between), starts the service and rolls the code back if the app or its static assets don't answer. Migrations are not rolled back,
# so they must stay backward compatible; restore a dump with pg_restore --clean if one goes wrong.
set -euo pipefail

ROOT=/srv/onlycase
APP=$ROOT/app
NEXT=$ROOT/app.next
PREV=$ROOT/app.prev
SERVICE=onlycase.service
URL=http://127.0.0.1:3000/
BACKUPS=/var/backups/onlycase
KEEP_BACKUPS=20

SHA=${1:-}
[[ $SHA =~ ^[0-9a-f]{40}$ ]] || { echo "usage: onlycase-deploy <commit sha> < release.tar.gz" >&2; exit 2; }

exec 9>/run/onlycase-deploy.lock
flock -n 9 || { echo "another deploy is running" >&2; exit 1; }

as_app() { runuser -u onlycase -- env HOME=$ROOT NEXT_TELEMETRY_DISABLED=1 "$@"; }

echo "==> Unpacking $SHA"
rm -rf "$NEXT"
install -d -o onlycase -g onlycase "$NEXT"
tar -xz -C "$NEXT" --no-same-owner
chown -R onlycase:onlycase "$NEXT"
ln -s $ROOT/.env "$NEXT/.env"
echo "$SHA" > "$NEXT/REVISION"

echo "==> Installing and building"
cd "$NEXT"
as_app npm ci --no-audit --no-fund
as_app npm run build
# The standalone server (see onlycase.service) doesn't carry the static assets: they are copied next to it, as in the Dockerfile.
as_app cp -r public .next/standalone/public
as_app cp -r .next/static .next/standalone/.next/static

echo "==> Backing up the database"
install -d -m 0700 -o postgres -g root "$BACKUPS"
runuser -u postgres -- pg_dump -Fc -f "$BACKUPS/onlycase-$(date -u +%Y%m%d-%H%M%S)-predeploy-${SHA:0:7}.dump" onlycase
ls -1t "$BACKUPS"/*-predeploy-*.dump | tail -n +$((KEEP_BACKUPS + 1)) | xargs -r rm -f --

echo "==> Migrating the database"
as_app npx prisma migrate deploy

# Puts the previous release back in $APP and starts it, whatever step the switch stopped at (after the stop, after one
# rename, after both); the rollback below uses it too. Best effort, without set -e: every step that can be done is done.
restore_previous() {
  trap - ERR
  set +e
  systemctl stop $SERVICE
  if [[ -d $PREV ]]; then
    if [[ -d $APP ]]; then rm -rf "$NEXT"; mv "$APP" "$NEXT"; fi
    mv "$PREV" "$APP"
  fi
  systemctl start $SERVICE
}

echo "==> Switching release"
rm -rf "$PREV"
# From the stop on, a failing step (a rename, the start) brings the previous release back up instead of leaving the site down.
trap 'echo "!! switching release failed, restoring the previous one" >&2; restore_previous; exit 1' ERR
# Stop first: while it drains, the old server still loads chunks lazily from $APP, which must stay its own release.
systemctl stop $SERVICE
mv "$APP" "$PREV"
mv "$NEXT" "$APP"
systemctl start $SERVICE
trap - ERR

# Every script and stylesheet the home page links must load too: a server missing .next/static still answers / with a 200.
# Extra arguments go to every curl (headers): run once as is and once as nginx forwards a visitor (Host, https).
assets_ok() {
  local page assets asset code rc
  page=$(curl -sL --max-redirs 10 "$@" "$URL"); rc=$?
  if (( rc != 0 )); then
    # Say why: a redirect loop (curl 47), a refused connection (7), a timeout (28)… with the first answer's status and Location.
    echo "!! curl -sL $* $URL failed (curl exit $rc): $(curl -s -o /dev/null -w 'HTTP %{http_code}, Location: %{redirect_url}' "$@" "$URL" || true)" >&2
    return 1
  fi
  assets=$(grep -oE '/_next/static/[^"]+\.(css|js)' <<<"$page" | sort -u)
  [[ -n $assets ]] || { echo "!! $URL ($*) links no /_next/static asset" >&2; return 1; }
  for asset in $assets; do
    code=$(curl -s -o /dev/null -w '%{http_code}' "$@" "${URL%/}$asset" || true)
    [[ $code == 200 ]] || { echo "!! $asset ($*) answered $code" >&2; return 1; }
  done
  echo "    $(wc -l <<<"$assets") static assets OK${*:+ ($*)}"
}

healthy() {
  for _ in $(seq 30); do
    code=$(curl -s -o /dev/null -w '%{http_code}' "$URL" || true)
    # Plain, as nginx sends it (https + public host), and in French (the Accept-Language rewrite to /fr).
    [[ $code =~ ^[23] ]] && { assets_ok && assets_ok -H 'X-Forwarded-Proto: https' -H 'Host: onlycase.fr' \
      && assets_ok -H 'X-Forwarded-Proto: https' -H 'Host: onlycase.fr' -H 'Accept-Language: fr-FR,fr;q=0.9'; return; }
    sleep 2
  done
  return 1
}

if healthy; then
  echo "==> Deployed $SHA"
else
  echo "!! $URL is not answering, rolling back to $(cat "$PREV/REVISION" 2>/dev/null || echo 'the previous release')" >&2
  journalctl -u $SERVICE -n 40 --no-pager >&2 || true
  restore_previous
  exit 1
fi
