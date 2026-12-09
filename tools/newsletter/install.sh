#!/usr/bin/env bash
# Installs the weekly Claude job of the newsletter as a systemd user timer (docs/NEWSLETTER.md). Run it again after
# changing the files of tools/newsletter/: it copies them out of the repository, so the job never depends on what the
# checkout happens to have.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEST="$HOME/.local/share/onlycase-newsletter"
UNITS="$HOME/.config/systemd/user"
mkdir -p "$DEST" "$UNITS" "$HOME/.config/onlycase-newsletter"
install -m 755 "$HERE/weekly-draft.sh" "$DEST/weekly-draft.sh"
install -m 644 "$HERE/prompt.md" "$HERE/items.schema.json" "$DEST/"
install -m 644 "$HERE/onlycase-newsletter.service" "$HERE/onlycase-newsletter.timer" "$UNITS/"
CONF="$HOME/.config/onlycase-newsletter/env"
if [[ ! -f "$CONF" ]]; then
  umask 077
  printf 'ONLYCASE_URL=https://onlycase.fr\nONLYCASE_TOKEN=\nONLYCASE_REPO=%s\n' "$(cd "$HERE/../.." && git rev-parse --path-format=absolute --git-common-dir | sed 's#/.git$##')" > "$CONF"
  echo "Wrote $CONF: put the admin:write token in ONLYCASE_TOKEN."
fi
systemctl --user daemon-reload
systemctl --user enable --now onlycase-newsletter.timer
systemctl --user list-timers onlycase-newsletter.timer --no-pager
