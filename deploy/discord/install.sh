#!/usr/bin/env bash
# Builds the Discord bot on this PC (in Docker, against an older glibc than the server's) and installs or updates it on
# the OnlyCase server. docs/DISCORD.md.
#
#   deploy/discord/install.sh ubuntu@57.129.182.95            # build + copy + restart
#   deploy/discord/install.sh ubuntu@57.129.182.95 --no-build # copy the binary built last time
#
# First install: /srv/onlycase/discord.env is created on the server (DATABASE_URL, APP_URL, NODE_ENV and SUPER_ADMIN_EMAIL
# copied from the site's .env, DISCORD_LINK_SECRET and GITHUB_WEBHOOK_SECRET generated there, DISCORD_TOKEN left empty:
# the service then runs its web side only). Secrets never leave the server. nginx: add deploy/discord/nginx-location.conf
# to the site (then nginx -t && reload).
set -euo pipefail

HOST="${1:?usage: install.sh <ssh host> [--no-build]}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
BIN="$ROOT/rust/target/discord-release/onlycase-discord"
IMAGE="rust:1-bookworm" # glibc 2.36: runs on Ubuntu 22.04 and later

if [[ "${2:-}" != "--no-build" ]]; then
  echo "→ build (docker $IMAGE, release)"
  mkdir -p "$ROOT/rust/target/discord-release"
  docker run --rm -u "$(id -u):$(id -g)" -e CARGO_HOME=/src/rust/target/.cargo-docker \
    -v "$ROOT:/src" -w /src/rust "$IMAGE" \
    cargo build --release -j2 -p discord --bin onlycase-discord --target-dir target/discord-docker
  cp "$ROOT/rust/target/discord-docker/release/onlycase-discord" "$BIN"
fi
[[ -x "$BIN" ]] || { echo "no binary at $BIN: run without --no-build" >&2; exit 1; }

need_glibc="$(objdump -T "$BIN" | grep -o 'GLIBC_[0-9.]*' | sort -V | tail -1 | cut -d_ -f2)"
have_glibc="$(ssh "$HOST" 'ldd --version | head -1 | grep -o "[0-9.]*$"')"
if [[ "$(printf '%s\n%s\n' "$need_glibc" "$have_glibc" | sort -V | head -1)" != "$need_glibc" ]]; then
  echo "the binary needs glibc $need_glibc, the server has $have_glibc: build with an older image" >&2
  exit 1
fi

echo "→ copy"
scp -q "$BIN" "$HOST:/tmp/onlycase-discord.new"
scp -q "$ROOT/deploy/discord/onlycase-discord.service" "$HOST:/tmp/onlycase-discord.service"

ssh "$HOST" 'sudo bash -s' <<'REMOTE'
set -euo pipefail
install -d -o onlycase -g onlycase -m 750 /srv/onlycase/discord
if [[ ! -f /srv/onlycase/discord.env ]]; then
  umask 077
  {
    echo "# Created by deploy/discord/install.sh on $(date -u +%F). See deploy/discord/discord.env.example."
    grep -E '^(DATABASE_URL|APP_URL|NODE_ENV|SUPER_ADMIN_EMAIL)=' /srv/onlycase/.env
    echo "DISCORD_TOKEN="
    echo "DISCORD_GUILD_ID=1582460031658627232"
    echo "DISCORD_LINK_SECRET=$(openssl rand -hex 32)"
    echo "GITHUB_WEBHOOK_SECRET=$(openssl rand -hex 32)"
  } > /srv/onlycase/discord.env
  echo "created /srv/onlycase/discord.env (DISCORD_TOKEN empty: web side only until it is set)"
fi
for v in DATABASE_URL APP_URL DISCORD_LINK_SECRET; do
  grep -q "^$v=." /srv/onlycase/discord.env || { echo "$v missing in /srv/onlycase/discord.env" >&2; exit 1; }
done
chown root:onlycase /srv/onlycase/discord.env && chmod 640 /srv/onlycase/discord.env
[[ -x /srv/onlycase/discord/onlycase-discord ]] && cp /srv/onlycase/discord/onlycase-discord /srv/onlycase/discord/onlycase-discord.prev
install -o root -g onlycase -m 750 /tmp/onlycase-discord.new /srv/onlycase/discord/onlycase-discord
install -o root -g root -m 644 /tmp/onlycase-discord.service /etc/systemd/system/onlycase-discord.service
rm -f /tmp/onlycase-discord.new /tmp/onlycase-discord.service
systemctl daemon-reload
systemctl enable --quiet onlycase-discord
systemctl restart onlycase-discord
sleep 5
systemctl is-active --quiet onlycase-discord || { journalctl -u onlycase-discord -n 30 --no-pager; exit 1; }
curl -fsS http://127.0.0.1:4100/discord/health >/dev/null && echo "bot running, web side ok"
grep -q "location ^~ /discord/" /etc/nginx/sites-enabled/* 2>/dev/null || echo "nginx: /discord/ not routed yet, add deploy/discord/nginx-location.conf to the site"
REMOTE
echo "→ done. Rollback: ssh $HOST 'sudo cp /srv/onlycase/discord/onlycase-discord.prev /srv/onlycase/discord/onlycase-discord && sudo systemctl restart onlycase-discord'"
