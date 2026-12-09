#!/usr/bin/env bash
# Weekly Claude job of the OnlyCase newsletter (docs/NEWSLETTER.md). Runs on the owner's computer (systemd user timer,
# Monday 08:00): reads the changes deployed on origin/main during last week, has Claude write the member-facing items in
# French, and pushes them into that week's draft on onlycase.fr. Nothing is sent to the members: the super admin reviews
# the draft (email at 10:00) and sends it from the moderation panel.
#
#   tools/newsletter/weekly-draft.sh              last full week, pushed to the draft
#   tools/newsletter/weekly-draft.sh --dry-run    prints the items, pushes nothing
#   WEEK=2026-W50 tools/newsletter/weekly-draft.sh
#
# Configuration: ~/.config/onlycase-newsletter/env (or $ONLYCASE_NEWSLETTER_ENV), shell syntax:
#   ONLYCASE_URL=https://onlycase.fr
#   ONLYCASE_TOKEN=oc_pat_…        the super admin's token with admin:write (npm run mcp:token -- <email> --admin --write)
#   ONLYCASE_REPO=$HOME/Perso/onlycase   a clone of the repository (only fetched and read: its working copy is left alone)
#   CLAUDE_MODEL=                  optional
set -euo pipefail

DRY_RUN=0
[[ "${1:-}" == "--dry-run" ]] && DRY_RUN=1

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONF="${ONLYCASE_NEWSLETTER_ENV:-$HOME/.config/onlycase-newsletter/env}"
[[ -f "$CONF" ]] || { echo "missing $CONF (see the header of this script)" >&2; exit 1; }
# shellcheck disable=SC1090
source "$CONF"
: "${ONLYCASE_URL:?set ONLYCASE_URL in $CONF}" "${ONLYCASE_TOKEN:?set ONLYCASE_TOKEN in $CONF}"
REPO="${ONLYCASE_REPO:-$HOME/Perso/onlycase}"
CLAUDE="${CLAUDE_BIN:-$(command -v claude || echo "$HOME/.local/bin/claude")}"

WORK="$(mktemp -d "${TMPDIR:-/tmp}/onlycase-newsletter.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
# The token reaches curl through a config on a pipe (printf is a builtin): never on a command line (ps, /proc).
api() { curl -fsS --max-time 60 -K <(printf 'header = "Authorization: Bearer %s"\n' "$ONLYCASE_TOKEN") "$@"; }

echo "[newsletter] context${WEEK:+ for $WEEK}…"
api "$ONLYCASE_URL/api/admin/newsletter/claude${WEEK:+?week=$WEEK}" > "$WORK/context.json"
week="$(jq -r .week "$WORK/context.json")"
status="$(jq -r '.status // "none"' "$WORK/context.json")"
start="$(jq -r .periodStart "$WORK/context.json")"
end="$(jq -r .periodEnd "$WORK/context.json")"
if [[ "$status" == "SENT" || "$status" == "SKIPPED" ]]; then
  echo "[newsletter] $week is already $status: nothing to do."
  exit 0
fi

git -C "$REPO" fetch -q origin main
# What reached main during the week: main as it was at the end, minus main as it was at the start (dates of the
# first-parent commits, i.e. of the merges and pushes), so a commit written earlier but merged during the week counts.
before="$(git -C "$REPO" rev-list -1 --first-parent --before="$start" origin/main || true)"
after="$(git -C "$REPO" rev-list -1 --first-parent --before="$end" origin/main || true)"
: > "$WORK/merges.txt"
: > "$WORK/changes.txt"
if [[ -n "$after" && "$after" != "$before" ]]; then
  range="${before:+$before..}$after"
  git -C "$REPO" log "$range" --first-parent --date=iso-strict --format='%h %cd %s' > "$WORK/merges.txt"
  git -C "$REPO" log "$range" --no-merges --date=iso-strict --format='=== %h %cd%n%B' > "$WORK/changes.txt"
fi
echo "[newsletter] $week ($start → $end): $(wc -l < "$WORK/merges.txt") commit(s) on main"

prompt="$(cat "$HERE/prompt.md")

Semaine : $week, du $start au $end (UTC).
Fichiers préparés pour toi (lis-les avec Read) : $WORK/context.json, $WORK/merges.txt, $WORK/changes.txt."

echo "[newsletter] Claude writes the items…"
(cd "$REPO" && "$CLAUDE" -p "$prompt" \
  --output-format json \
  --json-schema "$(cat "$HERE/items.schema.json")" \
  --permission-mode dontAsk \
  --allowedTools "Read" "Grep" "Glob" "Bash(git log:*)" "Bash(git show:*)" "Bash(git diff:*)" \
  --disallowedTools "Edit" "Write" "NotebookEdit" "WebFetch" "WebSearch" \
  --add-dir "$WORK" \
  --no-session-persistence \
  ${CLAUDE_MODEL:+--model "$CLAUDE_MODEL"}) > "$WORK/claude.json"

jq -e '.structured_output.items' "$WORK/claude.json" > /dev/null || { echo "[newsletter] no structured output:" >&2; jq -r '.result // .' "$WORK/claude.json" >&2; exit 1; }
jq --arg week "$week" '{ week: $week, items: .structured_output.items }' "$WORK/claude.json" > "$WORK/push.json"
echo "[newsletter] $(jq '.items | length' "$WORK/push.json") item(s):"
jq -r '.items[] | "  - [\(.kind)\(if .include then "" else ", unticked" end)] \(.title)"' "$WORK/push.json"

if [[ $DRY_RUN == 1 ]]; then
  jq . "$WORK/push.json"
  exit 0
fi
api -X PUT -H "Content-Type: application/json" --data-binary "@$WORK/push.json" "$ONLYCASE_URL/api/admin/newsletter/claude"
echo
echo "[newsletter] pushed to the draft of $week."
