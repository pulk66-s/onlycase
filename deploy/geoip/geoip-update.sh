#!/bin/sh
# Downloads the free DB-IP "IP to Country Lite" database (CC BY 4.0, https://db-ip.com) for the rules by country
# (flag `jurisdictions`, src/server/geo.ts), and swaps it in atomically: the app re-reads GEOIP_DB within an hour.
# Usage: sudo geoip-update [target] (default /srv/onlycase/geoip/country.mmdb). Run monthly by onlycase-geoip.timer.
set -eu
TARGET="${1:-/srv/onlycase/geoip/country.mmdb}"
DIR="$(dirname "$TARGET")"
mkdir -p "$DIR"
TMP="$(mktemp "$DIR/.country.XXXXXX")"
trap 'rm -f "$TMP" "$TMP.gz"' EXIT
# The file of the month is published at the start of the month: fall back to last month's.
for MONTH in "$(date -u +%Y-%m)" "$(date -u -d '-1 month' +%Y-%m)"; do
  if curl -fsSL --max-time 300 -o "$TMP.gz" "https://download.db-ip.com/free/dbip-country-lite-$MONTH.mmdb.gz"; then
    gunzip -c "$TMP.gz" > "$TMP"
    # Sanity check: a real database is several megabytes and ends with the MaxMind metadata marker.
    if [ "$(stat -c %s "$TMP")" -gt 1000000 ] && grep -q "MaxMind.com" "$TMP"; then
      chmod 644 "$TMP"
      mv -f "$TMP" "$TARGET"
      echo "geoip: $MONTH installed in $TARGET"
      exit 0
    fi
    echo "geoip: $MONTH download looks broken, ignored" >&2
  fi
done
echo "geoip: no database downloaded, the previous one stays" >&2
exit 1
