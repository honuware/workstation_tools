#!/bin/bash
# Sets up the review website on its own small instance (Ubuntu 24.04), and updates it: safe to run again.
# SETUP.md has the steps before and after. Run from the copied site folder:
#
#   sudo bash setup/setup.sh --domain honuware.dev --bucket <bucket> --region <region> --pc-token-hash <hash>
#
# A setting left out keeps the value it has. GitHub's client id and secret are asked for the first time, and with
# --github; the secret doesn't show, and is kept only in /etc/review-site.env, which only root can read.
set -euo pipefail

ENV_FILE=/etc/review-site.env
APP=/opt/review-site
DATA=/var/lib/review-site
SOURCE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

fail() { echo "setup: $*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || fail "run it with sudo"
[ -f "$SOURCE/src/main.ts" ] || fail "the site isn't beside this script ($SOURCE)"

# The settings it has already, read as text: never run as a script.
have() { [ -f "$ENV_FILE" ] && sed -n "s/^$1=//p" "$ENV_FILE" | head -n 1 || true; }
origin="$(have REVIEW_ORIGIN)"; domain="${origin#https://}"
bucket="$(have REVIEW_BUCKET)"; region="$(have REVIEW_REGION)"; hash="$(have REVIEW_PC_TOKEN_SHA256)"
client="$(have GITHUB_CLIENT_ID)"; secret="$(have GITHUB_CLIENT_SECRET)"
zone="$(have REVIEW_TIME_ZONE)"; zone="${zone:-America/Los_Angeles}"
ask_github=""
while [ $# -gt 0 ]; do
  case "$1" in
    --github) ask_github=1; shift; continue ;;
    --domain|--bucket|--region|--pc-token-hash|--time-zone) [ $# -ge 2 ] || fail "$1 needs a value" ;;
    *) fail "no such option: $1" ;;
  esac
  case "$1" in
    --domain) domain="$2" ;;
    --bucket) bucket="$2" ;;
    --region) region="$2" ;;
    --pc-token-hash) hash="$2" ;;
    --time-zone) zone="$2" ;;
  esac
  shift 2
done
[[ "$domain" =~ ^[a-z0-9.-]+$ ]] || fail "--domain is missing, or isn't a domain name"
[[ "$bucket" =~ ^[a-z0-9-]{3,63}$ ]] || fail "--bucket is missing, or has characters other than a-z, 0-9 and -"
[[ "$region" =~ ^[a-z0-9-]+$ ]] || fail "--region is missing"
[[ "$hash" =~ ^[0-9a-f]{64}$ ]] || fail "--pc-token-hash is missing: wst saveReviewSite prints it on the PC"
if [ -n "$ask_github" ] || [ -z "$client" ] || [ -z "$secret" ]; then
  read -r -p "GitHub's client id: " client
  read -r -s -p "GitHub's client secret (it doesn't show): " secret; echo
fi
[[ "$client" =~ ^[A-Za-z0-9._-]+$ && "$secret" =~ ^[A-Za-z0-9._-]+$ ]] || fail "that isn't a client id and a secret"

export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -y -q ca-certificates curl gnupg xz-utils unattended-upgrades

# Caddy, from its own package source, so that the security updates below include it.
if ! command -v caddy > /dev/null; then
  curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt > /etc/apt/sources.list.d/caddy-stable.list
  chmod o+r /usr/share/keyrings/caddy-stable-archive-keyring.gpg /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -q
  apt-get install -y -q caddy
fi

# The newest node 22, checked against the list of sums that comes with it.
case "$(uname -m)" in aarch64) arch=arm64 ;; x86_64) arch=x64 ;; *) fail "no node for $(uname -m)" ;; esac
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
curl -fsSL https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt -o "$work/sums"
file="$(grep -o "node-v22[0-9.]*-linux-$arch\.tar\.xz" "$work/sums" | head -n 1)"
[ -n "$file" ] || fail "nodejs.org lists no node 22 for $arch"
node="/opt/${file%.tar.xz}"
if [ ! -x "$node/bin/node" ]; then
  curl -fsSL "https://nodejs.org/dist/latest-v22.x/$file" -o "$work/$file"
  (cd "$work" && grep " $file\$" sums | sha256sum -c -)
  tar -xJf "$work/$file" -C /opt --no-same-owner
fi

id review-site > /dev/null 2>&1 || useradd --system --home-dir "$DATA" --shell /usr/sbin/nologin review-site
install -d -o review-site -g review-site -m 700 "$DATA"

# The site's own code, owned by root: the site can't change it.
rm -rf "$APP.new"
install -d -m 755 "$APP.new"
cp -r "$SOURCE/src" "$SOURCE/package.json" "$APP.new/"
chown -R root:root "$APP.new"
chmod -R u=rwX,go=rX "$APP.new"
rm -rf "$APP.old"
[ ! -d "$APP" ] || mv "$APP" "$APP.old"
mv "$APP.new" "$APP"
rm -rf "$APP.old"

(umask 077; cat > "$ENV_FILE.new" <<EOF
REVIEW_ORIGIN=https://$domain
REVIEW_PC_TOKEN_SHA256=$hash
REVIEW_BUCKET=$bucket
REVIEW_REGION=$region
REVIEW_TIME_ZONE=$zone
REVIEW_DATA=$DATA
REVIEW_PORT=8460
GITHUB_CLIENT_ID=$client
GITHUB_CLIENT_SECRET=$secret
EOF
)
mv "$ENV_FILE.new" "$ENV_FILE"

# node's own --permission lets it read its code and write its data, and start no program at all.
cat > /etc/systemd/system/review-site.service <<EOF
[Unit]
Description=The review website
After=network-online.target
Wants=network-online.target

[Service]
User=review-site
EnvironmentFile=$ENV_FILE
ExecStart=$node/bin/node --no-warnings --experimental-strip-types --permission --allow-fs-read=$APP/* --allow-fs-read=$DATA/* --allow-fs-write=$DATA/* $APP/src/main.ts
WorkingDirectory=$APP
Restart=always
RestartSec=5
UMask=0077
NoNewPrivileges=yes
ProtectSystem=strict
ReadWritePaths=$DATA
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX
CapabilityBoundingSet=

[Install]
WantedBy=multi-user.target
EOF

cat > /etc/caddy/Caddyfile <<EOF
$domain {
	header Strict-Transport-Security "max-age=31536000"
	request_body {
		max_size 210MB
	}
	reverse_proxy 127.0.0.1:8460
}
EOF
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile > /dev/null 2>&1 || fail "Caddy doesn't take /etc/caddy/Caddyfile"

# Security updates by themselves, Caddy's too, with a restart at night when one needs it.
cat > /etc/apt/apt.conf.d/52review-site <<'EOF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
Unattended-Upgrade::Origins-Pattern { "site=dl.cloudsmith.io"; };
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "11:00";
EOF

systemctl daemon-reload
systemctl enable review-site caddy
systemctl restart review-site
systemctl reload-or-restart caddy

for _ in $(seq 20); do
  if curl -fsS -o /dev/null http://127.0.0.1:8460/style.css 2> /dev/null; then
    echo "The site runs. Open https://$domain once the domain points here."
    exit 0
  fi
  sleep 1
done
journalctl -u review-site -n 20 --no-pager >&2 || true
fail "the site didn't start; its last lines are above"
