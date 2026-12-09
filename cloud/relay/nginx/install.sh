#!/bin/sh
# Invoked by setup.sh after validating the public address, port and webroot.
set -eu
ip=$1
port=$2
webroot=$3
backend=$4
dir=$(dirname "$0")
state=/var/lib/nagi-relay-pki
config=/etc/nginx/conf.d/nagi-relay-ip.conf
name=nagi-relay-ip
# The digest is the official certbot/certbot 5.11.0 multi-architecture image.
image=certbot/certbot@sha256:4f127fb6dd85678252f90895a50ff724508d0623f159c8c846fb4203a012b430
for cmd in nginx systemctl openssl ss; do command -v "$cmd" >/dev/null; done
systemctl is-active --quiet nginx
nginx -T 2>/dev/null | grep -Fq '/etc/nginx/conf.d/*.conf;' || { echo 'Enable the /etc/nginx/conf.d/*.conf include first.' >&2; exit 1; }
case "$webroot" in *','*|*':'*) echo 'Unsupported webroot path.' >&2; exit 1;; esac
work=$(mktemp -d)
probe=
cleanup() {
  [ -z "$probe" ] || rm -f -- "$probe"
  rm -f -- "$work/nginx.conf"
  rmdir "$work"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
sed -e "s/@IP@/$ip/g" -e "s/@PORT@/$port/g" -e "s/@BACKEND@/$backend/g" "$dir/relay.conf.in" > "$work/nginx.conf"
if [ -e "$config" ]; then
  cmp -s "$work/nginx.conf" "$config" || { echo "Existing $config differs. Review it before continuing." >&2; exit 1; }
elif [ -n "$(ss -H -lnt "sport = :$port")" ]; then
  echo "Port $port is in use. Choose a free port." >&2; exit 1
fi
challenge=$webroot/.well-known/acme-challenge
(umask 022; mkdir -p "$challenge")
probe=$(mktemp "$challenge/nagi-check-XXXXXXXX")
printf '%s' "${probe##*/}" > "$probe"
chmod 0644 "$probe"
[ "$(curl --noproxy '*' --connect-to "$ip:80:127.0.0.1:80" -fsS --max-time 6 "http://$ip/.well-known/acme-challenge/${probe##*/}")" = "${probe##*/}" ] || {
  echo 'The IP HTTP virtual host must serve /.well-known/acme-challenge/ from the supplied webroot.' >&2; exit 1
}
install -d -m 0700 "$state" "$state/config"
docker pull "$image" >/dev/null
docker run --rm --name nagi-relay-certbot --cap-drop ALL --security-opt no-new-privileges \
  -v "$state/config:/etc/letsencrypt" -v "$challenge:/acme/.well-known/acme-challenge" \
  "$image" certonly --webroot -w /acme --ip-address "$ip" --cert-name "$name" --required-profile shortlived \
  --non-interactive --agree-tos --register-unsafely-without-email --keep-until-expiring
if [ ! -e "$config" ]; then
  install -m 0644 "$work/nginx.conf" "$config"
  if ! nginx -t || ! systemctl reload nginx; then
    rm -f -- "$config"
    nginx -t && systemctl reload nginx
    exit 1
  fi
fi
printf '%s\n' "$image" > "$state/certbot-image"
printf '%s\n' "$challenge" > "$state/challenge-dir"
printf '%s\n' "$port" > "$state/https-port"
install -m 0755 "$dir/renew.sh" /usr/local/sbin/nagi-relay-cert-renew
install -m 0644 "$dir/nagi-relay-cert-renew.service" "$dir/nagi-relay-cert-renew.timer" /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now nagi-relay-cert-renew.timer
systemctl start nagi-relay-cert-renew.service
