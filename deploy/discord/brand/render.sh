#!/bin/sh
# Renders the bot's brand images (rust/crates/discord/assets) from these HTML templates with headless Chromium.
# Local trusted templates only, hence --no-sandbox (unprivileged user namespaces are often off).
# Usage: deploy/discord/brand/render.sh   (CHROME=/path/to/chrome-headless-shell to choose the binary)
set -eu
here=$(cd "$(dirname "$0")" && pwd)
out="$here/../../../rust/crates/discord/assets"
mkdir -p "$out"
chrome=${CHROME:-$(ls -d "$HOME"/.cache/ms-playwright/chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell 2>/dev/null | tail -1)}
shot() { # file#hash width height output
  "$chrome" --headless --no-sandbox --disable-gpu --hide-scrollbars --force-device-scale-factor=1 --default-background-color=00000000 \
    --virtual-time-budget=3000 --window-size="$2,$3" --screenshot="$out/$4" "file://$here/$1" >/dev/null 2>&1
  echo "$4"
}
shot avatar.html 1024 1024 avatar.png
shot profile.html 1360 480 profile-banner.png
for h in bienvenue regles support faq statut annonces devlog roles bots; do shot "header.html#$h" 1600 560 "header-$h.png"; done
