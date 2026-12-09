#!/bin/sh
set -eu
state=/var/lib/nagi-relay-pki
image=$(cat "$state/certbot-image")
challenge=$(cat "$state/challenge-dir")
port=$(cat "$state/https-port")
docker run --rm --name nagi-relay-certbot --cap-drop ALL --security-opt no-new-privileges \
  -v "$state/config:/etc/letsencrypt" -v "$challenge:/acme/.well-known/acme-challenge" \
  "$image" renew --cert-name nagi-relay-ip --quiet
issued=$(openssl x509 -in "$state/config/live/nagi-relay-ip/fullchain.pem" -noout -fingerprint -sha256)
served=$(timeout 8 openssl s_client -connect "127.0.0.1:$port" </dev/null 2>/dev/null | openssl x509 -noout -fingerprint -sha256) || served=
if [ "$issued" != "$served" ]; then
  nginx -t && systemctl reload nginx
fi
