# RelayRTC status

## Implementation

- The standalone app is on `build/relayrtc`. It includes registration, invitations, guest admission, screen sharing, host and co-host controls, and a diagnostics panel backed by browser and mediasoup statistics.
- TypeScript checks, the production build, and four unit tests passed. A local TLS smoke test confirmed that the API reports 200 with the pinned SFU endpoint available and 503 when it stops.
- [GitHub Actions run 10](https://github.com/Nikhilesh08/RelayRTC/actions/runs/46764880740) passed 4 unit tests and 5 browser test cases. The browser suite verified account and room isolation, two- and three-way audio and video, simulated screen sharing, waiting-room admission, forced mute, self-unmute restrictions, host transfer, reconnection with media recovery, participant removal, and mobile layout.

## Capacity measurements

The controlled runs used one mediasoup worker on a GitHub-hosted runner. Each guest decoded the host's VP8 video on entry. The host's diagnostics sampled bitrate, room totals, and worker memory. The tests also checked that guest consumers were cleaned up after departure.

| Browser contexts | Audio/video publishers | Producers | Consumers | Host download | Worker CPU time | Worker peak RSS | Median guest join to video |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 5 | 5 | 10 | 40 | 369 kbps | 256 ms | 14 MiB | 1.61 s |
| 10 | 10 | 20 | 144 | 461 kbps | 1,431 ms | 17 MiB | 2.78 s |
| 25 | 8 | 16 | 336 | 242 kbps | 6,805 ms | 22 MiB | 3.09 s |

The 25-person run passed with 17 receive-only guests. The host reported 2 FPS on its sampled incoming video stream. The 25-publisher run timed out waiting for a guest to decode the host's video. The default room capacity remains 10. The 50-person target requires a separate capacity run. These measurements use simulated media and loopback networking. Public WebRTC and TURN performance remain unverified.

## Deployment

- The free Render service builds after skipping the native media worker. The update could not bring the service live. The isolated Atlas cluster, Sydney security group, and reserved Elastic IP are in place. There is no running RelayRTC EC2 instance.
- Deployment needs access to the scoped Atlas runtime credential and the Render outbound CIDRs. Automatic review declined creation of a second Atlas read/write user. The EC2 installer generates its TLS private key on the instance and supplies the public certificate for Render to pin.
- Once the deployment configuration is available, verify database connectivity, confirm HTTPS and WSS health, then call across independent networks and validate TURN where needed.
