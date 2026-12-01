#!/usr/bin/env bash
set -euo pipefail

: "${PUBLIC_IP:?Supply the host IPv4 address}"
configuration="${1:?Supply a local JSON deployment bundle}"
umask 077
install -d -m 0700 /etc/relayrtc /etc/relayrtc/tls
python3 - "$configuration" <<'PY'
import json
from pathlib import Path
from sys import argv

bundle = json.loads(Path(argv[1]).read_text())
for field, target in (
    ("env", "/etc/relayrtc/sfu.env"),
    ("cert", "/etc/relayrtc/tls/leaf.pem"),
    ("key", "/etc/relayrtc/tls/leaf.key"),
    ("ca", "/etc/relayrtc/tls/ca.pem"),
):
    file = Path(target)
    file.write_text(bundle[field])
    file.chmod(0o600)
PY
rm -f -- "$configuration"

export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq docker.io docker-compose-v2
systemctl enable --now docker

project_dir="$(cd "$(dirname "$0")/.." && pwd)"
cd "$project_dir"
docker compose -f deploy/compose.sfu.yml -f deploy/compose.pinned.yml up -d --build

for attempt in $(seq 1 30); do
  if curl --fail --silent http://127.0.0.1:3000/api/health >/dev/null; then
    printf 'RelayRTC SFU healthy at commit %s\n' "$(git rev-parse --short HEAD)" >/dev/console
    exit 0
  fi
  sleep 2
done
printf 'RelayRTC installation completed but health verification failed\n' >/dev/console
exit 1
