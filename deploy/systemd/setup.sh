#!/usr/bin/env bash
# One-time (and after any change to onlycase-deploy.sh or onlycase@.service) server setup for the GitHub Actions deploy. Run as root:
#   sudo bash deploy/systemd/setup.sh "ssh-ed25519 AAAA... github-actions"
# Creates a `deploy` user whose only possible ssh command is `sudo onlycase-deploy "<ssh command line>"`, the script
# accepting `release <sha> <sha256>` (a release built by CI on stdin), `<sha>` (source mode), `rollback` and `status`.
# Installs the blue-green deploy (docs/DEPLOY_BLUE_GREEN.md): the first time, on a server still running the single
# onlycase.service, follow that document instead (it runs this script at the right step); the new onlycase-deploy refuses
# to run until the layout (/srv/onlycase/slots, /etc/nginx/onlycase-upstream.conf) exists. Never starts or stops anything.
set -euo pipefail

PUBKEY=${1:?usage: setup.sh "<deploy public key>"}
HERE=$(cd "$(dirname "$0")" && pwd)

install -m 0755 -o root -g root "$HERE/onlycase-deploy.sh" /usr/local/sbin/onlycase-deploy
# Picked up by each instance at its next start, which the next deploy does (the idle one) and the one after (the other).
install -m 0644 -o root -g root "$HERE/onlycase@.service" /etc/systemd/system/onlycase@.service
systemctl daemon-reload

id deploy &>/dev/null || useradd --system --create-home --shell /bin/sh deploy
install -d -m 0700 -o deploy -g deploy ~deploy/.ssh
echo "restrict,command=\"sudo /usr/local/sbin/onlycase-deploy \\\"\$SSH_ORIGINAL_COMMAND\\\"\" $PUBKEY" > ~deploy/.ssh/authorized_keys
chown deploy:deploy ~deploy/.ssh/authorized_keys
chmod 0600 ~deploy/.ssh/authorized_keys

echo 'deploy ALL=(root) NOPASSWD: /usr/local/sbin/onlycase-deploy' > /etc/sudoers.d/onlycase-deploy
chmod 0440 /etc/sudoers.d/onlycase-deploy
visudo -cf /etc/sudoers.d/onlycase-deploy

echo "deploy user ready; SSH_USER=deploy"
