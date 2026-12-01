# RelayRTC

RelayRTC is a self-hosted SFU video conferencing project. One-to-one and group calls use the same mediasoup topology. Participants can join from an invitation without creating an account.

## Architecture

```mermaid
flowchart LR
  Browser["Browser"]
  EC2["EC2 web app, API, signaling, and mediasoup"]
  DB["MongoDB Atlas"]
  Browser -->|HTTPS and WSS| EC2
  Browser <-->|ICE and DTLS-SRTP| EC2
  EC2 -->|Accounts, meetings, and moderation| DB
```

In the single-host deployment, Caddy terminates HTTPS and proxies requests and WebSocket signaling to the app on the loopback interface. Media flows over WebRTC directly between each browser and mediasoup. Each room owns a router. The server allocates new rooms to the worker with the lightest room and peer load and assigns each worker one UDP/TCP listener.

```mermaid
sequenceDiagram
  participant B as Browser
  participant A as RelayRTC API
  participant S as RelayRTC SFU
  B->>A: Request scoped meeting ticket
  B->>S: Authenticate over Socket.IO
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
| `RELAY_MODE` | `all` serves the web app, API, and SFU together. `api` and `sfu` support split installations |
| `HTTP_BIND_ADDRESS` | Address for the Node HTTP and WebSocket listener |
| `APP_ORIGIN` | Exact browser origin, shared by API and SFU |
| `MONGODB_URI`, `JWT_SECRET` | Production Atlas connection URI and server signing key |
| `SFU_URL`, `SFU_CA_BASE64` | HTTPS media signaling address and optional pinned private CA |
| `SFU_PROXY_SECRET` | Shared credential for API-to-SFU upgrades in split installations |
| `MEDIA_IP`, `MEDIA_ANNOUNCED_ADDRESS` | Bind address and public ICE address |
| `MEDIA_PORT`, `MEDIA_WORKERS` | First UDP/TCP media port and worker count |
| `ROOM_CAPACITY`, `MAX_ROOMS`, `MAX_PEERS` | Limits on room size and total concurrent demand |
| `MAX_VIDEO_SUBSCRIPTIONS`, `HOST_GRACE_MS` | Per-browser video limit and reconnection/succession grace window |
| `TURN_URL`, `TURN_SECRET` | Optional coturn endpoint and shared time-limited credential secret |
| `TRUST_PROXY` | Number of explicitly trusted proxy hops |

## Deploy on one AWS EC2 instance

1. Use an Ubuntu 24.04 EC2 t3.small in Sydney, standard CPU credits, and an encrypted 20 GiB gp3 root volume. Enable IMDSv2 and associate the RelayRTC Elastic IP.
2. Allow TCP 443 for the web app and WebSocket signaling. Allow UDP/TCP 41000–41001 for WebRTC. Use an authorized admin connection, and limit administrative ingress separately from the public service ports.
3. In Atlas, allow only the EC2 Elastic IP for this deployment. Use the existing database user scoped to the `relayrtc` database.
4. Check out the `deploy/aws-ec2` branch and run the installer on the instance.

```sh
git clone --branch deploy/aws-ec2 https://github.com/Nikhilesh08/RelayRTC.git
cd RelayRTC
sudo PUBLIC_IP=<elastic-ip> ./deploy/install-aws.sh
```

The installer accepts the Atlas SRV connection URI through a hidden prompt and generates the JWT secret on the instance. It keeps both in the root-only `/etc/relayrtc/aws.env` file. Reruns reuse that file and signing key. If you need to rotate the database password, update that private file and rerun the installer.

The AWS build verifies the prebuilt mediasoup worker against its upstream SHA-256 digest. Update the digest in `deploy/compose.aws.yml` when upgrading the locked mediasoup version.

Caddy obtains and renews a public certificate for the Elastic IP with the Let's Encrypt short-lived profile and TLS-ALPN on TCP 443. Certificate data stays in its Docker volume. The installer checks the trusted HTTPS health endpoint before printing the app link. Verify a browser meeting across separate networks before treating the deployment as live. Use `deploy/coturn.conf.example` if TURN relay is required.

Indicative Sydney monthly AWS list-price estimate at 730 hours is $19.27 compute, $1.92 for 20 GiB gp3, and $3.65 for one public IPv4, about **$24.84 before data transfer**, credits, and applicable taxes. Standard CPU credit mode avoids surplus T3 CPU credit fees. Network use depends on room sizes, bitrate, and call duration. Check current credit balance, usage, and regional pricing separately.

Stopping an instance can leave root storage and its reserved IPv4 accruing charges. When retiring the deployment, terminate the instance, release the Elastic IP, and remove the dedicated security group if you no longer need it.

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
