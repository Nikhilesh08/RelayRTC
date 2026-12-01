FROM node:24-bookworm-slim AS build
ARG MEDIASOUP_LINUX_X64_KERNEL6_SHA256=
RUN set -eu; \
    if [ -n "$MEDIASOUP_LINUX_X64_KERNEL6_SHA256" ]; then \
        set -- ca-certificates curl; \
    else \
        set -- ca-certificates python3 python3-pip python3-venv g++ make pkg-config; \
    fi; \
    apt-get update && apt-get install -y --no-install-recommends "$@" && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package*.json ./
RUN set -eu; \
    if [ -z "$MEDIASOUP_LINUX_X64_KERNEL6_SHA256" ]; then \
        npm ci; \
    else \
        test "$(dpkg --print-architecture)" = amd64; \
        version="$(node -p "require('./package-lock.json').packages['node_modules/mediasoup'].version")"; \
        archive="mediasoup-worker-$version-linux-x64-kernel6.tgz"; \
        work="$(mktemp -d)"; \
        curl --fail --silent --show-error --location --retry 3 --connect-timeout 10 --max-time 90 \
            --output "$work/$archive" "https://github.com/versatica/mediasoup/releases/download/$version/$archive"; \
        printf '%s  %s\n' "$MEDIASOUP_LINUX_X64_KERNEL6_SHA256" "$work/$archive" | sha256sum --check; \
        tar -xzf "$work/$archive" -C "$work" mediasoup-worker; \
        MEDIASOUP_WORKER_BIN="$work/mediasoup-worker" npm ci; \
        install -Dm0755 "$work/mediasoup-worker" node_modules/mediasoup/worker/out/Release/mediasoup-worker; \
        rm -rf "$work"; \
    fi
COPY . .
RUN npm run build && npm prune --omit=dev --ignore-scripts

FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libstdc++6 && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/package*.json ./
COPY --from=build /app/dist ./dist
COPY --from=build /app/node_modules ./node_modules
USER node
CMD ["npm", "start"]
