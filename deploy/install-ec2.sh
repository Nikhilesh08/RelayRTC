#!/usr/bin/env bash
set -euo pipefail

: "${PUBLIC_IP:?Supply the static public IPv4 address}"
configuration="${1:?Supply a local file containing the SFU runtime environment}"
umask 077
tls_dir=/etc/relayrtc/tls
install -d -m 0700 /etc/relayrtc "$tls_dir"
if [[ "$(realpath "$configuration")" != /etc/relayrtc/sfu.env ]]; then
  install -m 0600 "$configuration" /etc/relayrtc/sfu.env
fi

if [[ ! -s "$tls_dir/ca.pem" || ! -s "$tls_dir/leaf.key" ]] || ! openssl x509 -in "$tls_dir/leaf.pem" -noout -checkip "$PUBLIC_IP" 2>/dev/null | grep -q 'does match'; then
  temp_dir="$(mktemp -d "$tls_dir/.generate.XXXXXX")"
  trap 'rm -rf -- "$temp_dir"' EXIT
  openssl req -x509 -newkey rsa:3072 -noenc -days 825 -sha256 \
    -addext 'basicConstraints=critical,CA:TRUE' -addext 'keyUsage=critical,keyCertSign,cRLSign' \
    -subj '/CN=RelayRTC signaling CA' -keyout "$temp_dir/ca.key" -out "$temp_dir/ca.pem"
  openssl req -new -newkey rsa:2048 -noenc -subj "/CN=$PUBLIC_IP" \
    -keyout "$temp_dir/leaf.key" -out "$temp_dir/leaf.csr"
  cat > "$temp_dir/leaf.ext" <<EXT
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=IP:$PUBLIC_IP
EXT
  openssl x509 -req -in "$temp_dir/leaf.csr" -CA "$temp_dir/ca.pem" -CAkey "$temp_dir/ca.key" \
    -CAcreateserial -extfile "$temp_dir/leaf.ext" -days 365 -sha256 -out "$temp_dir/leaf.pem"
  for name in ca.pem leaf.pem leaf.key; do
    install -m 0600 "$temp_dir/$name" "$tls_dir/$name"
  done
  rm -rf -- "$temp_dir"
  trap - EXIT
fi

export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq docker.io docker-compose-v2
systemctl enable --now docker

project_dir="$(cd "$(dirname "$0")/.." && pwd)"
cd "$project_dir"
docker compose -f deploy/compose.sfu.yml -f deploy/compose.pinned.yml up -d --build

for attempt in $(seq 1 30); do
  if curl --fail --silent --show-error --cacert "$tls_dir/ca.pem" \
    --connect-to "$PUBLIC_IP:443:127.0.0.1:443" --connect-timeout 2 --max-time 4 \
    "https://$PUBLIC_IP/api/health" >/dev/null 2>&1; then
    printf 'RelayRTC SFU healthy at commit %s\n' "$(git rev-parse --short HEAD)"
    exit 0
  fi
  sleep 2
done
printf 'RelayRTC SFU failed its TLS health check\n' >&2
exit 1
