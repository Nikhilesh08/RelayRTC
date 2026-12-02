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

collapse_atlas_paste() {
  local uri="$1" remainder first
  [[ "$uri" == mongodb+srv://*mongodb+srv://* ]] || return 1
  remainder="${uri#mongodb+srv://}"
  first="mongodb+srv://${remainder%%mongodb+srv://*}"
  [[ "$uri" == "$first$first" ]] || return 1
  printf '%s' "$first"
}

atlas_uri_is_malformed() {
  local uri="$1" image=relayrtc-aws-relayrtc:latest
  if [[ "$uri" != mongodb+srv://* || "$uri" == *"'"* || "$uri" == *[$'\r\t\n ']* || "$uri" == *'<db_password>'* ]]; then
    return 0
  fi

  # On a rerun, use the app image's MongoDB driver to validate syntax without connecting.
  docker image inspect "$image" >/dev/null 2>&1 || return 1
  if printf '%s' "$uri" | docker run --rm --network none -i --entrypoint node "$image" -e '
    const { MongoClient } = require("mongodb")
    const uri = require("node:fs").readFileSync(0, "utf8")
    try { new MongoClient(uri) } catch { process.exit(42) }
  ' >/dev/null 2>&1; then
    return 1
  else
    [[ "$?" -eq 42 ]]
  fi
}

atlas_uri=
replace_atlas_uri=false
if [[ -f "$env_file" ]]; then
  if ! grep -Fxq "APP_ORIGIN=https://$PUBLIC_IP" "$env_file" ||
     ! grep -Fxq "MEDIA_ANNOUNCED_ADDRESS=$PUBLIC_IP" "$env_file"; then
    printf 'Update APP_ORIGIN and MEDIA_ANNOUNCED_ADDRESS in %s for this Elastic IP.\n' "$env_file" >&2
    exit 1
  fi
  saved_uri="$(sed -n '/^MONGODB_URI=/{s/^MONGODB_URI=//;p;q;}' "$env_file")"
  saved_uri="${saved_uri#\'}"
  saved_uri="${saved_uri%\'}"
  if [[ "$saved_uri" == mongodb+srv://*mongodb+srv://* ]]; then
    replace_atlas_uri=true
    if atlas_uri="$(collapse_atlas_paste "$saved_uri")" && ! atlas_uri_is_malformed "$atlas_uri"; then
      printf 'Recovered one copy of the saved Atlas URI.\n'
    else
      atlas_uri=
      printf 'The saved Atlas URI is malformed. Enter one URI to replace it.\n'
    fi
  elif atlas_uri_is_malformed "$saved_uri"; then
    replace_atlas_uri=true
    printf 'The saved Atlas URI is malformed. Enter one URI to replace it.\n'
  fi
  unset saved_uri
fi

if [[ ! -f "$env_file" ]] || "$replace_atlas_uri"; then
  if [[ -z "$atlas_uri" ]]; then
    if ! IFS= read -rs -p 'Atlas connection URI: ' atlas_uri; then
      printf '\nAn Atlas connection URI is required.\n' >&2
      exit 1
    fi
    printf '\n'
    if [[ "$atlas_uri" == mongodb+srv://*mongodb+srv://* ]]; then
      if ! atlas_uri="$(collapse_atlas_paste "$atlas_uri")"; then
        printf 'The paste contains different URIs. Run the installer again and use one URI.\n' >&2
        exit 1
      fi
      printf 'Detected two identical copies and used one.\n'
    fi
  fi
  if atlas_uri_is_malformed "$atlas_uri"; then
    printf 'The Atlas URI is malformed. Use the Drivers URI with the database password URL-encoded.\n' >&2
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
docker compose -f deploy/compose.aws.yml up -d --build relayrtc
# Replace the proxy container so it mounts the current Caddyfile on reruns.
docker compose -f deploy/compose.aws.yml up -d --force-recreate caddy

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
