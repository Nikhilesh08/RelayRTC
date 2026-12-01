import { availableParallelism } from 'node:os'
import { createWorker } from 'mediasoup'
import type { Router, RouterOptions, WebRtcServer, Worker } from 'mediasoup/types'
import type { Config } from './config.js'
import { UserError } from './security.js'

const codecs: RouterOptions["mediaCodecs"] = [
  { kind: 'audio', mimeType: 'audio/opus', clockRate: 48000, channels: 2 },
  { kind: 'video', mimeType: 'video/VP8', clockRate: 90000, parameters: { 'x-google-start-bitrate': 450 } },
]
type Slot = { worker: Worker; web: WebRtcServer; routers: number; peers: number }

export async function startSfu(config: Config, failed: (workerPid: number) => void) {
  const slots = new Map<number, Slot>()
  let stopped = false
  const count = Math.min(availableParallelism(), config.MEDIA_WORKERS)
  async function spawn(index: number) {
    const worker = await createWorker({ logLevel: 'warn' })
    try {
      const port = config.MEDIA_PORT + index
      const ip = config.MEDIA_IP
      const announcedAddress = config.MEDIA_ANNOUNCED_ADDRESS
      const web = await worker.createWebRtcServer({ listenInfos: [
        { protocol: 'udp', ip, announcedAddress, port },
        { protocol: 'tcp', ip, announcedAddress, port },
      ] })
      if (stopped) { worker.close(); return }
      slots.set(index, { worker, web, routers: 0, peers: 0 })
      worker.once('died', error => {
        console.error('SFU worker exited', worker.pid, error.name)
        slots.delete(index)
        failed(worker.pid)
        setTimeout(() => { void restore(index) }, 500).unref()
      })
    } catch (error) {
      worker.close()
      throw error
    }
  }
  async function restore(index: number) {
    if (stopped) return
    try { await spawn(index) }
    catch { setTimeout(() => { void restore(index) }, 5000).unref() }
  }
  try { for (let index = 0; index < count; index++) await spawn(index) }
  catch (error) { for (const slot of slots.values()) slot.worker.close(); throw error }
  return {
    async allocate(): Promise<{ router: Router; slot: Slot }> {
      const slot = [...slots.values()].sort((a, b) => a.peers + a.routers * 2 - b.peers - b.routers * 2)[0]
      if (!slot) throw new UserError('No media worker available. Try again shortly.', 503)
      slot.routers++
      try {
        const router = await slot.worker.createRouter({ mediaCodecs: codecs })
        router.observer.once('close', () => slot.routers--)
        return { router, slot }
      } catch (error) { slot.routers--; throw error }
    },
    get size() { return slots.size },
    close() { stopped = true; for (const slot of slots.values()) slot.worker.close(); slots.clear() },
  }
}
export type Sfu = Awaited<ReturnType<typeof startSfu>>
