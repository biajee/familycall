#!/usr/bin/env bash
# Adds a TURN-over-TLS endpoint on port 443 of a SECOND public IP, so relay
# traffic looks like ordinary HTTPS (survives GFW interference on 3478/5349).
# Prereqs: secondary private IP assigned to the ENI and associated with the
# elastic IP (AWS side), and a DNS A record TURN_DOMAIN -> TURN_PUBLIC_IP.
# Idempotent; run as root:
#   TURN_DOMAIN=turn.example.com TURN_PUBLIC_IP=x.x.x.x TURN_PRIVATE_IP=172.31.x.x \
#   APP_PRIVATE_IP=172.31.y.y bash deploy/setup-turn443.sh
set -euo pipefail
TURN_DOMAIN="${TURN_DOMAIN:?}"; TURN_PUBLIC_IP="${TURN_PUBLIC_IP:?}"
TURN_PRIVATE_IP="${TURN_PRIVATE_IP:?}"; APP_PRIVATE_IP="${APP_PRIVATE_IP:?}"

echo "==> Secondary IP on ens5 (now + after reboot)"
ip addr show dev ens5 | grep -q "${TURN_PRIVATE_IP}/" || ip addr add "${TURN_PRIVATE_IP}/20" dev ens5
cat > /etc/netplan/60-turn-secondary-ip.yaml <<YAML
network:
  version: 2
  ethernets:
    ens5:
      addresses: [${TURN_PRIVATE_IP}/20]
YAML
chmod 600 /etc/netplan/60-turn-secondary-ip.yaml
netplan generate

echo "==> Caddy: keep the web app on the primary IP only (frees ${TURN_PRIVATE_IP}:80/443)"
if ! grep -q "bind ${APP_PRIVATE_IP}" /etc/caddy/Caddyfile; then
  sed -i "0,/{/s//{\n\tbind ${APP_PRIVATE_IP}/" /etc/caddy/Caddyfile
  systemctl reload caddy
fi

echo "==> coturn: auxiliary endpoint on ${TURN_PRIVATE_IP}:443 (tcp+udp+tls)"
grep -q "^aux-server=${TURN_PRIVATE_IP}:443" /etc/turnserver.conf || \
  echo "aux-server=${TURN_PRIVATE_IP}:443" >> /etc/turnserver.conf
grep -q "^external-ip=${TURN_PUBLIC_IP}/${TURN_PRIVATE_IP}" /etc/turnserver.conf || \
  echo "external-ip=${TURN_PUBLIC_IP}/${TURN_PRIVATE_IP}" >> /etc/turnserver.conf
ufw allow 443/tcp >/dev/null; ufw allow 443/udp >/dev/null
# coturn runs unprivileged; let it bind port 443
mkdir -p /etc/systemd/system/coturn.service.d
cat > /etc/systemd/system/coturn.service.d/bind443.conf <<'CAP'
[Service]
AmbientCapabilities=CAP_NET_BIND_SERVICE
CAP
systemctl daemon-reload
systemctl restart coturn

echo "==> Certificate for ${TURN_DOMAIN} (needs its DNS A record -> ${TURN_PUBLIC_IP})"
if [ "$(dig +short "${TURN_DOMAIN}" @1.1.1.1 | tail -1)" != "${TURN_PUBLIC_IP}" ]; then
  echo "    DNS not ready yet: SKIPPING cert. Re-run this script once the A record resolves."
  exit 0
fi
command -v certbot >/dev/null || { apt-get update -qq && apt-get install -y -qq certbot; }
if [ ! -d "/etc/letsencrypt/live/${TURN_DOMAIN}" ]; then
  certbot certonly --standalone --preferred-challenges http --http-01-address "${TURN_PRIVATE_IP}" \
    -d "${TURN_DOMAIN}" --non-interactive --agree-tos --register-unsafely-without-email
fi
cat > /etc/letsencrypt/renewal-hooks/deploy/coturn.sh <<HOOK
#!/bin/sh
install -m 644 /etc/letsencrypt/live/${TURN_DOMAIN}/fullchain.pem /etc/coturn/cert.pem
install -m 640 -g turnserver /etc/letsencrypt/live/${TURN_DOMAIN}/privkey.pem /etc/coturn/key.pem
systemctl restart coturn
HOOK
chmod 755 /etc/letsencrypt/renewal-hooks/deploy/coturn.sh
/etc/letsencrypt/renewal-hooks/deploy/coturn.sh
rm -f /etc/cron.weekly/copy-turn-cert   # coturn now uses the ${TURN_DOMAIN} cert, not the Caddy one
echo "==> Done. Set TURN_URLS in the app .env to include:"
echo "    turn:${TURN_DOMAIN}:443?transport=udp,turns:${TURN_DOMAIN}:443?transport=tcp"
