#!/bin/sh
# Run from the release archive or a checked-out tag. Requires Docker Compose v2.
set -eu
die() { printf '%s\n' "$*" >&2; exit 1; }
usage() { printf 'Usage: sh setup.sh PUBLIC_IPV4 [HTTPS_PORT]\n       sudo sh setup.sh --nginx PUBLIC_IPV4 HTTP_WEBROOT [HTTPS_PORT]\n'; }
case ${1:-} in
  --help|-h) usage; exit 0 ;;
  --nginx) mode=nginx; shift; [ "$#" -ge 2 ] && [ "$#" -le 3 ] || { usage; exit 2; } ;;
  *) mode=standalone; [ "$#" -ge 1 ] && [ "$#" -le 2 ] || { usage; exit 2; } ;;
esac
ip=$1
# Reject malformed addresses before inserting the literal into configuration files.
printf '%s\n' "$ip" | awk -F. 'NF!=4 {exit 1} {for(i=1;i<=4;i++) if ($i !~ /^(0|[1-9][0-9]?[0-9]?)$/ || $i>255) exit 1}' || die 'Enter the public IPv4 address assigned to this server.'
case "$ip" in *[!0-9.]*|'') die 'Expected a public IPv4 address.' ;; esac
port=${2:-443}
if [ "$mode" = nginx ]; then
  [ "$(id -u)" = 0 ] || die 'Use sudo for the existing Nginx mode.'
  webroot=$(realpath "$2")
  [ -d "$webroot" ] || die 'HTTP webroot must be an existing directory.'
  port=${3:-8443}
fi
case "$port" in ''|*[!0-9]*|0*|??????*) die 'Enter a port between 1 and 65535.' ;; esac
[ "$port" -ge 1 ] && [ "$port" -le 65535 ] || die 'Enter a port between 1 and 65535.'
[ "$port" != 80 ] || die 'TCP 80 is reserved for public certificate validation. Choose another HTTPS port.'
origin=https://$ip
[ "$port" = 443 ] || origin=$origin:$port
cd "$(dirname "$0")"
dir=$(pwd -P)
docker compose version >/dev/null
docker info >/dev/null
command -v curl >/dev/null || die 'Install curl first.'
compose() { docker compose -p nagi-relay "$@"; }
existing=$(docker ps -a --filter label=com.docker.compose.project=nagi-relay --format '{{.Label "com.docker.compose.project.working_dir"}}' | sort -u)
[ -z "$existing" ] || [ "$existing" = "$dir" ] || die "An existing Nagi relay is managed in $existing. Run setup from that directory."
if [ -e .env ]; then
  grep -Fxq "NAGI_PUBLIC_ORIGIN=$origin" .env || die 'Existing .env uses a different public origin. Review it before reconfiguring.'
  if [ "$mode" = standalone ]; then
    grep -Fxq "NAGI_TLS_HOST=$ip" .env && grep -Fxq 'NAGI_CADDYFILE=./Caddyfile.ip' .env || die 'Existing TLS settings differ. Review .env before reconfiguring.'
  fi
else
  (umask 077; set -C; {
    printf 'NAGI_PUBLIC_ORIGIN=%s\nNAGI_TLS_HOST=%s\nNAGI_HTTPS_PORT=%s\n' "$origin" "$ip" "$port"
    if [ "$port" = 17846 ]; then printf 'NAGI_BACKEND_PORT=17847\n'; fi
    if [ "$mode" = standalone ]; then printf 'NAGI_CADDYFILE=./Caddyfile.ip\n'; fi
    if [ "$mode" = standalone ] && [ "$port" != 443 ]; then
      printf 'COMPOSE_FILE=compose.yaml:compose.http01.yaml\nNAGI_PROXY_PORT=443\n'
    fi
  } > .env)
fi
if [ "$mode" = standalone ]; then
  compose --profile standalone up -d --build
else
  compose up -d --build relay
  backend=$(compose port relay 8080)
  printf '%s\n' "$backend" | grep -Eq '^127\.0\.0\.1:[0-9]+$' || die 'Expected a loopback backend port.'
  sh "$dir/nginx/install.sh" "$ip" "$port" "$webroot" "$backend"
fi
# Check TLS against the public IP while connecting locally (cloud NAT may not support hairpinning).
printf 'Waiting for HTTPS at %s ...\n' "$origin"
attempt=0
until [ "$(curl --noproxy '*' --connect-to "$ip:$port:127.0.0.1:$port" -fsS --max-time 4 "$origin/health" 2>/dev/null)" = '{"status":"ready"}' ]; do
  attempt=$((attempt+1))
  [ "$attempt" -lt 60 ] || die "HTTPS is not ready. Check inbound ports and docker compose -p nagi-relay logs; then rerun setup."
  sleep 2
done
printf 'MCP URL: %s/mcp\nPairing code (valid for 10 minutes):\n' "$origin"
compose exec -T relay node server.mjs pair-code
printf 'Cloud administration: %s/admin\n' "$origin"
compose exec -T relay node server.mjs admin-init
