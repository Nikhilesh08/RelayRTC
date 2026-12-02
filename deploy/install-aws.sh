#!/usr/bin/env bash
set -euo pipefail

if (( EUID != 0 )); then
  printf 'Run this installer as root on the RelayRTC EC2 instance.\n' >&2
  exit 1
fi

export PUBLIC_IP="${PUBLIC_IP:?Supply the RelayRTC Elastic IP}"
python3 - "$PUBLIC_IP" <<'PY'
from ipaddress import IPv4Address
from sys import argv

if not IPv4Address(argv[1]).is_global:
    raise SystemExit("PUBLIC_IP must be a public IPv4 address.")
PY

umask 077
env_dir=/etc/relayrtc
env_file="$env_dir/aws.env"
install -d -m 0700 "$env_dir"

replace_atlas_uri=false
if [[ -f "$env_file" ]]; then
  if ! grep -Fxq "APP_ORIGIN=https://$PUBLIC_IP" "$env_file" ||
     ! grep -Fxq "MEDIA_ANNOUNCED_ADDRESS=$PUBLIC_IP" "$env_file"; then
    printf 'Update APP_ORIGIN and MEDIA_ANNOUNCED_ADDRESS in %s for this Elastic IP.\n' "$env_file" >&2
    exit 1
  fi
  if grep -Eq '^MONGODB_URI=.*mongodb[+]srv://.*mongodb[+]srv://' "$env_file"; then
    replace_atlas_uri=true
    printf 'The saved Atlas URI contains two copies. Paste one URI to replace it.\n'
  fi
fi

if [[ ! -f "$env_file" ]] || "$replace_atlas_uri"; then
  if ! IFS= read -rs -p 'Atlas connection URI: ' atlas_uri; then
    printf '\nAn Atlas connection URI is required.\n' >&2
    exit 1
  fi
  printf '\n'
  if [[ "$atlas_uri" == mongodb+srv://*mongodb+srv://* ]]; then
    printf 'The Atlas URI was pasted twice. Run the installer again and paste it once.\n' >&2
    exit 1
  fi
  if [[ "$atlas_uri" != mongodb+srv://* || "$atlas_uri" == *"'"* || "$atlas_uri" == *[$'\r\t\n ']* ]]; then
    printf 'Use an Atlas SRV connection URI with URL-encoded credentials.\n' >&2
    exit 1
  fi

  env_temp="$(mktemp "$env_dir/.aws.env.XXXXXX")"
  trap 'rm -f -- "$env_temp"' EXIT
  {
    if "$replace_atlas_uri"; then
      sed '/^MONGODB_URI=/d' "$env_file"
    else
      jwt_secret="$(openssl rand -hex 32)"
      printf 'JWT_SECRET=%s\n' "$jwt_secret"
      printf 'APP_ORIGIN=https://%s\n' "$PUBLIC_IP"
      printf 'MEDIA_ANNOUNCED_ADDRESS=%s\n' "$PUBLIC_IP"
      cat <<'ENV'
RELAY_MODE=all
NODE_ENV=production
HTTP_BIND_ADDRESS=127.0.0.1
PORT=3000
MEDIA_IP=0.0.0.0
MEDIA_PORT=41000
MEDIA_WORKERS=2
ROOM_CAPACITY=10
TRUST_PROXY=1
ENV
    fi
    printf "MONGODB_URI='%s'\n" "$atlas_uri"
  } >"$env_temp"
  mv -- "$env_temp" "$env_file"
  unset atlas_uri jwt_secret
  trap - EXIT
fi
chmod 0600 "$env_file"

if ! docker compose version >/dev/null 2>&1; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y -qq docker.io docker-compose-v2
fi
systemctl enable --now docker

project_dir="$(cd "$(dirname "$0")/.." && pwd)"
cd "$project_dir"
docker compose -f deploy/compose.aws.yml up -d --build

for attempt in $(seq 1 30); do
  if curl --fail --silent --noproxy '*' --connect-timeout 2 --max-time 4 \
    --connect-to "$PUBLIC_IP:443:127.0.0.1:443" "https://$PUBLIC_IP/api/health" >/dev/null; then
    printf 'RelayRTC is ready at https://%s\n' "$PUBLIC_IP"
    exit 0
  fi
  sleep 3
done
printf 'RelayRTC failed its trusted HTTPS health check. Check the relayrtc and caddy container logs.\n' >&2
exit 1
