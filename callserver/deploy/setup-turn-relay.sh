#!/usr/bin/env bash
# Stand-alone TURN relay box (e.g. a Hong Kong instance close to China), sharing
# the app server's TURN_SECRET so the same time-limited credentials work on both.
# Serves turn on 3478 (udp/tcp), turns on 5349, and everything incl. TLS on 443.
# Run as root on a fresh Ubuntu 22.04/24.04:
#   TURN_DOMAIN=turnhk.example.com TURN_SECRET=... bash setup-turn-relay.sh
# DNS A record for TURN_DOMAIN must already point at this box's public IP.
set -euo pipefail
TURN_DOMAIN="${TURN_DOMAIN:?}"; TURN_SECRET="${TURN_SECRET:?}"
PUBLIC_IP="$(curl -4fsS https://api.ipify.org)"
PRIVATE_IP="$(ip -4 route get 1.1.1.1 | awk '{for(i=1;i<=NF;i++) if($i=="src") print $(i+1)}' | head -1)"
EXTERNAL_IP="${PUBLIC_IP}"; [ "${PRIVATE_IP}" != "${PUBLIC_IP}" ] && EXTERNAL_IP="${PUBLIC_IP}/${PRIVATE_IP}"

export DEBIAN_FRONTEND=noninteractive
apt-get update -qq && apt-get install -y -qq coturn certbot

cat > /etc/turnserver.conf <<CONF
listening-port=3478
tls-listening-port=5349
aux-server=${PRIVATE_IP}:443
external-ip=${EXTERNAL_IP}
realm=${TURN_DOMAIN}
server-name=${TURN_DOMAIN}
fingerprint
use-auth-secret
static-auth-secret=${TURN_SECRET}
min-port=49152
max-port=65535
cert=/etc/coturn/cert.pem
pkey=/etc/coturn/key.pem
no-cli
no-multicast-peers
no-tlsv1
no-tlsv1_1
denied-peer-ip=0.0.0.0-0.255.255.255
denied-peer-ip=10.0.0.0-10.255.255.255
denied-peer-ip=100.64.0.0-100.127.255.255
denied-peer-ip=127.0.0.0-127.255.255.255
denied-peer-ip=169.254.0.0-169.254.255.255
denied-peer-ip=172.16.0.0-172.31.255.255
denied-peer-ip=192.0.0.0-192.0.0.255
denied-peer-ip=192.0.2.0-192.0.2.255
denied-peer-ip=192.168.0.0-192.168.255.255
denied-peer-ip=198.18.0.0-198.19.255.255
denied-peer-ip=224.0.0.0-255.255.255.255
total-quota=20
user-quota=8
simple-log
CONF
chmod 640 /etc/turnserver.conf && chgrp turnserver /etc/turnserver.conf
[ -f /etc/default/coturn ] && sed -i 's/^#\?TURNSERVER_ENABLED=.*/TURNSERVER_ENABLED=1/' /etc/default/coturn
mkdir -p /etc/systemd/system/coturn.service.d
printf '[Service]\nAmbientCapabilities=CAP_NET_BIND_SERVICE\n' > /etc/systemd/system/coturn.service.d/bind443.conf
systemctl daemon-reload

echo "==> Certificate for ${TURN_DOMAIN}"
if [ ! -d "/etc/letsencrypt/live/${TURN_DOMAIN}" ]; then
  certbot certonly --standalone --preferred-challenges http -d "${TURN_DOMAIN}" \
    --non-interactive --agree-tos --register-unsafely-without-email
fi
mkdir -p /etc/coturn /etc/letsencrypt/renewal-hooks/deploy
cat > /etc/letsencrypt/renewal-hooks/deploy/coturn.sh <<HOOK
#!/bin/sh
install -m 644 /etc/letsencrypt/live/${TURN_DOMAIN}/fullchain.pem /etc/coturn/cert.pem
install -m 640 -g turnserver /etc/letsencrypt/live/${TURN_DOMAIN}/privkey.pem /etc/coturn/key.pem
systemctl restart coturn
HOOK
chmod 755 /etc/letsencrypt/renewal-hooks/deploy/coturn.sh
/etc/letsencrypt/renewal-hooks/deploy/coturn.sh
systemctl enable --now coturn
systemctl restart coturn && systemctl is-active coturn
echo "==> Done. Add to the app's TURN_URLS:"
echo "    turn:${TURN_DOMAIN}:3478?transport=udp,turn:${TURN_DOMAIN}:443?transport=udp,turns:${TURN_DOMAIN}:443?transport=tcp"
