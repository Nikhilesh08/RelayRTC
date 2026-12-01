# RelayRTC

RelayRTC is a self-hosted SFU video conferencing project. One-to-one and group calls use the same mediasoup topology. Participants can join from an invitation without creating an account.

## Architecture

```mermaid
flowchart LR
  Browser["Browser"]
  Render["Render web and API"]
  EC2["EC2 signaling and mediasoup"]
  DB["MongoDB Atlas"]
  Browser -->|HTTPS and WSS| Render
  Render -->|TLS WebSocket proxy| EC2
  Browser <-->|ICE and DTLS-SRTP| EC2
  Render -->|Accounts and meetings| DB
  EC2 -->|Attendance and moderation| DB
```

Render serves the React app and account/meeting API. The WebSocket proxy forwards signaling to EC2 over verified TLS. Media flows over WebRTC directly between each browser and the EC2 SFU. Each room owns a router. The server allocates new rooms to the worker with the lightest room and peer load and assigns each worker one UDP/TCP listener. Workers remain single-node. Existing rooms fit within a single router and worker.

```mermaid
sequenceDiagram
  participant B as Browser
  participant A as Render API
  participant S as EC2 SFU
  B->>A: Request scoped meeting ticket
  B->>S: Authenticate over proxied Socket.IO
  S-->>B: Wait for host admission, or return room state
  B->>S: Get capabilities and create transports
  B->>S: Send DTLS parameters and announce producer
  S-->>B: Announce room publications
  B->>S: Request a paused consumer
  S-->>B: Return consumer RTP parameters
  B->>S: Resume after receiver creation
```

Opus carries audio. VP8 cameras send simulcast layers. Clients receive room audio and request video for visible tiles, active speakers, pins, and the selected screen share. mediasoup applies congestion feedback within the preferred layers. Track stop closes producers server-side. Disconnect releases transport resources immediately and reserves membership during the reconnect grace period. Empty routers are reclaimed. A failed worker restarts and affected clients recreate media.

## Application and authorization

- Instant meetings, invite links, guest names, history, and profile editing.
- Camera-off pre-join, input devices, stage and pinned layouts, screen sharing, participant panel, and connection diagnostics.
- Waiting room, admission, restrictions, host transfer, delegated co-host moderation, and meeting termination.
- Scrypt password hashing with unique salts, expiring JWT sessions in HttpOnly cookies, logout revocation, same-origin writes, socket authentication, and room-scoped tickets.
- The SFU enforces producer creation restrictions and stops forwarding media when a moderator applies a forced stop. Activation prompts leave the decision to the participant.
- MongoDB stores users, meetings, attendance, and moderation events. Transport state and active roles are held on the current SFU process. A full SFU restart can reset runtime role delegation and restrictions. The original authenticated meeting creator can re-establish host control. Browser guests who clear their signed guest cookie get a new identity and can request readmission where guest joining is open.

## Run locally

Use Node.js 24, npm, and a browser with WebRTC support. Install Python 3, a C++ toolchain, and pkg-config if a mediasoup worker binary for the platform is unavailable.

```sh
npm ci
cp .env.example .env
npm run check
npm run build
npm start
```

Replace the example JWT secret with a random value. Open http://localhost:3000. By default local records are in memory. Set `MONGODB_URI` for persistent data. For separate Vite development, run `APP_ORIGIN=http://localhost:5173 npm run dev` and `npx vite` in two terminals.

| Variable | Purpose |
| --- | --- |
| `RELAY_MODE` | `all` runs locally, `api` serves Render, and `sfu` runs the EC2 media node |
| `APP_ORIGIN` | Exact browser origin, shared by API and SFU |
| `MONGODB_URI`, `JWT_SECRET` | Production database and JWT key shared by API and SFU |
| `SFU_URL`, `SFU_CA_BASE64` | HTTPS media signaling address and optional pinned private CA |
| `SFU_PROXY_SECRET` | Separate shared credential for Render-to-SFU upgrades |
| `MEDIA_IP`, `MEDIA_ANNOUNCED_ADDRESS` | Bind address and public ICE address |
| `MEDIA_PORT`, `MEDIA_WORKERS` | First UDP/TCP media port and worker count |
| `ROOM_CAPACITY`, `MAX_ROOMS`, `MAX_PEERS` | Limits on room size and total concurrent demand |
| `MAX_VIDEO_SUBSCRIPTIONS`, `HOST_GRACE_MS` | Per-browser video limit and reconnection/succession grace window |
| `TURN_URL`, `TURN_SECRET` | Optional coturn endpoint and shared time-limited credential secret |
| `TRUST_PROXY` | Number of explicitly trusted proxy hops |

## Deployment

Use a Sydney Ubuntu EC2 t3.small, 20 GiB gp3 storage, and a dedicated security group. Forward UDP/TCP 41000–41001 to the SFU and allow TLS port 443 for the signaling proxy. Keep port 3000 private at the security group. Use an authorized administrative session to configure the instance. If coturn is required, use `deploy/coturn.conf.example` as a template and authorize the configured TURN and relay ports.

Prepare an SFU environment file on EC2 with restrictive permissions. Set `RELAY_MODE=sfu`, `NODE_ENV=production`, `MEDIA_IP=0.0.0.0`, and `MEDIA_ANNOUNCED_ADDRESS` to the static public IPv4 address. Run `sudo PUBLIC_IP=<EC2 IPv4> ./deploy/install-ec2.sh /path/to/sfu.env` from the repository. The installer creates the signaling TLS key on EC2, starts Caddy and the SFU, and checks the HTTPS certificate and health endpoint. The signing CA key is discarded after issuing the server certificate. Read the public CA certificate from `/etc/relayrtc/tls/ca.pem` and base64-encode it for Render's `SFU_CA_BASE64`. Set `SFU_URL` to the HTTPS IP. When replacing the certificate and CA, update the Render pin as part of the change.

On Render use a free Node web service with `npm ci && npm run build` and `npm start`. Set `RELAY_MODE=api`, `NODE_ENV=production`, and `TRUST_PROXY=1`. Set `MEDIASOUP_WORKER_BIN=/nonexistent/disabled-on-render` to skip the media-worker installation on the API host. The API health endpoint returns 200 after it can reach the SFU over the verified TLS connection. The free service can cold start. Set MongoDB Atlas network access to the EC2 address and the Render service's published outbound CIDRs. Use an Atlas database user restricted to the RelayRTC database.

Indicative Sydney monthly AWS list-price estimate at 730 hours is $19.27 compute, $1.92 for 20 GiB gp3, and $3.65 for one public IPv4, about **$24.84 before data transfer**, credits, and applicable taxes. Standard CPU credit mode avoids surplus T3 CPU credit fees. Network use depends on room sizes, bitrate, and call duration. Check current credit balance, usage, and regional pricing separately.

To stop ongoing EC2 usage, stop or terminate the RelayRTC instance. A stopped instance can retain its root storage, and a reserved IPv4 can continue accruing fees. To fully remove RelayRTC, terminate its instance, release any RelayRTC Elastic IP, delete its security group and dedicated deployment configuration, then delete its Render service and its isolated Atlas resources if the data is no longer needed.

## Verification and scale

```sh
npm test
npx playwright install --with-deps chromium
npm run test:browser
RELAY_LOAD_COUNT=5 npm run test:browser -- --grep "controlled media capacity"
RELAY_LOAD_COUNT=25 RELAY_LOAD_PUBLISHERS=8 npm run test:browser -- --grep "controlled media capacity"
```

The media tests create independent browser contexts with Chromium-generated microphone and camera inputs. Media checks use decoded video frames and progressing remote audio. Browser tests run against the real single-node SFU. The controlled load test checks host video decoding on each guest and samples the live room diagnostics. Refer to `PROJECT_STATUS.md` for observed results and current deployment state.

The room maximum is configurable. CI verified rooms of 5 and 10 publishers and a room of 25 participants with 8 publishers. A 25-publisher run timed out on the shared runner. The 50-participant target remains unverified. Selective video limits bandwidth and decoders, while room-wide audio and worker throughput still need measurement. Capacity is specific to the environment, devices and media mix. Multi-router fan-out, cross-node placement, and durable live-role recovery are future scaling work.
