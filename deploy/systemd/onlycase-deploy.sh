#!/usr/bin/env bash
# Installed as /usr/local/sbin/onlycase-deploy by setup.sh; run as root through the deploy user's forced ssh command:
#   git archive --format=tar.gz <sha> | ssh deploy@server <sha>
# Builds the release next to the live one, migrates the database, swaps the directories, restarts the service and
# rolls the code back if the app doesn't answer. Migrations are not rolled back, so they must stay backward compatible.
set -euo pipefail

ROOT=/srv/onlycase
APP=$ROOT/app
NEXT=$ROOT/app.next
PREV=$ROOT/app.prev
SERVICE=onlycase.service
URL=http://127.0.0.1:3000/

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

echo "==> Migrating the database"
as_app npx prisma migrate deploy

echo "==> Switching release"
rm -rf "$PREV"
mv "$APP" "$PREV"
mv "$NEXT" "$APP"
systemctl restart $SERVICE

healthy() {
  for _ in $(seq 30); do
    code=$(curl -s -o /dev/null -w '%{http_code}' "$URL" || true)
    [[ $code =~ ^[23] ]] && return 0
    sleep 2
  done
  return 1
}

if healthy; then
  echo "==> Deployed $SHA"
else
  echo "!! $URL is not answering, rolling back to $(cat "$PREV/REVISION" 2>/dev/null || echo 'the previous release')" >&2
  journalctl -u $SERVICE -n 40 --no-pager >&2 || true
  rm -rf "$NEXT"
  mv "$APP" "$NEXT"
  mv "$PREV" "$APP"
  systemctl restart $SERVICE
  exit 1
fi
