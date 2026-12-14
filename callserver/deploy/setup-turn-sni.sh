#!/usr/bin/env bash
# Shares port 443 of the app's OWN ip between the website and the TURN relay,
# splitting by TLS SNI with nginx (stream + ssl_preread, no decryption):
#   <app domain>  -> Caddy (moved to APP_PRIVATE_IP:8443)
#   <turn domain> -> coturn TLS listener (APP_PRIVATE_IP:5349)
# Useful when a censor blackholes dedicated relay IPs/ports but must leave the
# website's ip:443 alone. The turn domain's DNS should point at the SAME public
# IP as the app domain; its cert is then obtained by Caddy over :80 and copied
# to coturn by the weekly copy-turn-cert cron.
# Run as root: APP_DOMAIN=call.example.com TURN_DOMAIN=turn.example.com \
#              APP_PRIVATE_IP=172.31.x.y bash deploy/setup-turn-sni.sh
set -euo pipefail
APP_DOMAIN="${APP_DOMAIN:?}"; TURN_DOMAIN="${TURN_DOMAIN:?}"; APP_PRIVATE_IP="${APP_PRIVATE_IP:?}"

echo "==> nginx with the stream module"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq && apt-get install -y -qq nginx libnginx-mod-stream || true
rm -f /etc/nginx/sites-enabled/default   # nginx serves no HTTP itself; Caddy keeps :80

cat > /etc/nginx/turn-sni.conf <<NGX
stream {
    map \$ssl_preread_server_name \$sni_backend {
        ${TURN_DOMAIN}  ${APP_PRIVATE_IP}:5349;
        default         ${APP_PRIVATE_IP}:8443;
    }
    server {
        listen ${APP_PRIVATE_IP}:443;
        ssl_preread on;
        proxy_pass \$sni_backend;
        proxy_timeout 3600s;
        proxy_connect_timeout 5s;
    }
}
NGX
grep -q "include /etc/nginx/turn-sni.conf;" /etc/nginx/nginx.conf || \
  echo "include /etc/nginx/turn-sni.conf;" >> /etc/nginx/nginx.conf

echo "==> Caddy: https on ${APP_PRIVATE_IP}:8443 (behind nginx), cert site for ${TURN_DOMAIN}"
if ! grep -q "https_port 8443" /etc/caddy/Caddyfile; then
  sed -i "1i {\n\thttps_port 8443\n}" /etc/caddy/Caddyfile
fi
if ! grep -q "^${TURN_DOMAIN}" /etc/caddy/Caddyfile; then
  printf '\n%s {\n\tbind %s\n\trespond 404\n}\n' "${TURN_DOMAIN}" "${APP_PRIVATE_IP}" >> /etc/caddy/Caddyfile
fi
caddy validate --config /etc/caddy/Caddyfile >/dev/null
nginx -t >/dev/null

echo "==> Switching listeners (seconds of downtime)"
systemctl reload caddy
sleep 1
systemctl enable --now nginx
systemctl restart nginx

echo "==> Weekly cert copy ${TURN_DOMAIN} (Caddy storage) -> coturn"
cat > /etc/cron.weekly/copy-turn-cert <<CRON
#!/bin/sh
/usr/local/bin/copy-turn-cert.sh ${TURN_DOMAIN} >/dev/null 2>&1 || true
CRON
chmod 755 /etc/cron.weekly/copy-turn-cert
# coturn keeps its current valid cert until Caddy has obtained the new one
/usr/local/bin/copy-turn-cert.sh "${TURN_DOMAIN}" 2>/dev/null && systemctl restart coturn || \
  echo "    (Caddy has no ${TURN_DOMAIN} cert yet; will be picked up by the weekly cron)"
certbot delete --cert-name "${TURN_DOMAIN}" -n 2>/dev/null || true  # retire the old standalone renewal

echo "==> Done. ${APP_DOMAIN}:443 -> web, ${TURN_DOMAIN}:443 -> TURN, same IP."
