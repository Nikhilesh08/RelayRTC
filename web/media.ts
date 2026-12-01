import { Device } from 'mediasoup-client'
import type { Consumer, ConsumerOptions, Producer, Transport, TransportOptions, RtpCapabilities, IceParameters } from 'mediasoup-client/types'
import type { Socket } from 'socket.io-client'
import type { Action, Restrictions, Role, Source } from '../server/rules.js'

export type Publication = { id: string; source: Source }
export type Person = { id: string; name: string; role: Role; connected: boolean; sources: Publication[] }
export type RoomState = {
  code: string; title: string; startedAt?: number; self: string; role: Role; admitted: boolean;
  waiting: boolean; locked: boolean; capacity: number; videoBudget: number; rules: Restrictions; speaker?: string;
  participants: Person[]; lobby: { id: string; name: string }[];
}
export type MediaView = { local: Partial<Record<Source, MediaStreamTrack>>; remote: Record<string, MediaStreamTrack>; status: string }
type Desired = Map<string, number>
type Packet = { ok: boolean; error?: string; data?: unknown }

export async function signal<T = void>(socket: Socket, event: string, body = {}) {
  const reply: Packet = await socket.timeout(10000).emitWithAck(event, body)
  if (!reply.ok) throw new Error(reply.error ?? 'Request failed.')
  return reply.data as T
}
export function moderate(socket: Socket, action: Action, target?: string, enabled?: boolean) {
  return signal(socket, 'room:moderate', { action, target, enabled })
}

export class Media {
  private readonly device = new Device()
  private readonly local = new Map<Source, Producer>()
  private readonly remote = new Map<string, Consumer>()
  private readonly preferred = new Map<string, number>()
  private readonly previous = new Map<string, { time: number; bytes: number }>()
  private readonly recovering = new Set<Transport>()
  private readonly timers = new Map<Transport, ReturnType<typeof setTimeout>>()
  private wanted: Desired = new Map()
  private syncTask = Promise.resolve()
  private send?: Transport
  private recv?: Transport
  private ended = false
  private status = 'Connecting media'

  constructor(private readonly socket: Socket, private readonly onView: (view: MediaView) => void,
    private readonly onRecover: () => void) {
    socket.on('media:stopped', this.forced)
    socket.on('media:ended', this.remoteEnded)
  }

  private forced = ({ source, id }: { source: Source; id: string }) => {
    const producer = this.local.get(source)
    if (producer?.id === id) {
      producer.close()
      this.local.delete(source)
      this.emit()
    }
  }
  private remoteEnded = (id: string) => {
    this.remote.get(id)?.close()
    this.remote.delete(id)
    this.preferred.delete(id)
    this.emit()
  }
  private emit() {
    if (!this.ended) this.onView({
      local: Object.fromEntries([...this.local].map(([source, producer]) => [source, producer.track])),
      remote: Object.fromEntries([...this.remote].map(([id, consumer]) => [id, consumer.track])),
      status: this.status,
    })
  }
  async open() {
    const request = this.socket
    const { rtpCapabilities, iceServers } = await signal<{ rtpCapabilities: RtpCapabilities; iceServers: RTCIceServer[] }>(request, 'media:capabilities')
    await this.device.load({ routerRtpCapabilities: rtpCapabilities })
    const create = async (direction: 'send' | 'recv') => {
      const options = await signal<TransportOptions>(request, 'media:transport', { direction })
      if (this.ended) throw new Error('Media session closed.')
      const transport = direction === 'send'
        ? this.device.createSendTransport({ ...options, iceServers })
        : this.device.createRecvTransport({ ...options, iceServers })
      transport.on('connect', ({ dtlsParameters }, done, fail) =>
        void signal(request, 'media:connect', { direction, dtlsParameters }).then(done, fail))
      transport.on('connectionstatechange', state => {
        this.status = state === 'connected' ? 'Media connected' : state === 'disconnected' || state === 'failed' ? 'Recovering media' : 'Connecting media'
        this.emit()
        const existing = this.timers.get(transport)
        if (state === 'connected' && existing) {
          clearTimeout(existing)
          this.timers.delete(transport)
          this.recovering.delete(transport)
        }
        if (this.recovering.has(transport) || !['disconnected', 'failed'].includes(state) || this.ended) return
        this.recovering.add(transport)
        void signal<IceParameters>(request, 'media:restart', { direction })
          .then(iceParameters => transport.restartIce({ iceParameters }))
          .catch(() => { if (!this.ended && request.connected) this.onRecover() })
        this.timers.set(transport, setTimeout(() => {
          if (!this.ended && request.connected && transport.connectionState !== 'connected') this.onRecover()
        }, 7000))
      })
      return transport
    }
    this.send = await create('send')
    this.send.on('produce', ({ rtpParameters, appData }, done, fail) =>
      void signal<{ id: string }>(request, 'media:produce', { source: appData.source, rtpParameters }).then(done, fail))
    this.recv = await create('recv')
    this.status = 'Ready'
    this.emit()
    this.select(this.wanted)
  }

  async start(source: Source, track: MediaStreamTrack) {
    if (!this.send || this.ended) { track.stop(); throw new Error('Media connection is still starting.') }
    const current = this.local.get(source)
    if (current) {
      try { await current.replaceTrack({ track }); this.emit() }
      catch (error) { track.stop(); throw error }
      return
    }
    const encodings = source === 'camera' ? [
      { scaleResolutionDownBy: 4, maxBitrate: 130000 },
      { scaleResolutionDownBy: 2, maxBitrate: 380000 },
      { scaleResolutionDownBy: 1, maxBitrate: 950000 },
    ] : source === 'screen' ? [{ maxBitrate: 1600000 }] : undefined
    try {
      const producer = await this.send.produce({ track, encodings, appData: { source } })
      if (this.ended) { producer.close(); return }
      this.local.set(source, producer)
      producer.on('trackended', () => { void this.stop(source).catch(() => {}) })
      this.emit()
    } catch (error) { track.stop(); throw error }
  }

  async stop(source: Source) {
    const producer = this.local.get(source)
    if (!producer) return
    // Stop capture immediately and ask the SFU to remove the forwarding state.
    producer.close()
    this.local.delete(source)
    this.emit()
    await signal(this.socket, 'media:stop', { source })
  }

  select(wanted: Desired) {
    this.wanted = wanted
    if (!this.recv || this.ended) return
    this.syncTask = this.syncTask.then(async () => {
      if (this.ended || !this.recv) return
      for (const [id, consumer] of this.remote) {
        if (!this.wanted.has(id)) {
          consumer.close()
          this.remote.delete(id)
          this.preferred.delete(id)
          await signal(this.socket, 'media:unsubscribe', { producerId: id }).catch(() => {})
        }
      }
      for (const [producerId, layer] of this.wanted) {
        if (this.ended || !this.wanted.has(producerId)) continue
        if (this.remote.has(producerId)) {
          if (this.preferred.get(producerId) !== layer) {
            this.preferred.set(producerId, layer)
            await signal(this.socket, 'media:quality', { producerId, layer }).catch(() => {})
          }
          continue
        }
        try {
          const options = await signal<ConsumerOptions>(this.socket, 'media:consume', {
            producerId, rtpCapabilities: this.device.recvRtpCapabilities, layer,
          })
          const consumer = await this.recv.consume(options)
          if (this.ended) { consumer.close(); break }
          this.remote.set(producerId, consumer)
          this.preferred.set(producerId, layer)
          await signal(this.socket, 'media:resume', { producerId })
          this.emit()
        } catch {
          this.remoteEnded(producerId)
          await signal(this.socket, 'media:unsubscribe', { producerId }).catch(() => {})
        }
      }
      this.emit()
    }).catch(() => {})
  }

  async stats() {
    const reports = await Promise.all([this.send?.getStats(), this.recv?.getStats()])
    const summary: Record<string, string | number> = {}
    const rates = { Upload: 0, Download: 0 }
    const observed = new Set<string>()
    let losses = 0
    let received = 0
    for (const report of reports) report?.forEach(stat => {
      if (stat.type === 'candidate-pair' && stat.state === 'succeeded') {
        if (stat.currentRoundTripTime !== undefined) summary.RTT = Math.round(stat.currentRoundTripTime * 1000) + ' ms'
      }
      if (stat.type === 'inbound-rtp') {
        losses += Math.max(0, stat.packetsLost ?? 0)
        received += stat.packetsReceived ?? 0
        if (stat.jitter !== undefined) summary.Jitter = (stat.jitter * 1000).toFixed(1) + ' ms'
        if (stat.frameWidth) summary.Resolution = stat.frameWidth + ' × ' + stat.frameHeight
        if (stat.framesPerSecond !== undefined) summary.FPS = stat.framesPerSecond
        if (stat.codecId && stat.kind === 'video') summary.Codec = report.get(stat.codecId)?.mimeType ?? 'Unavailable'
      }
      if (stat.type !== 'inbound-rtp' && stat.type !== 'outbound-rtp') return
      const name = stat.type === 'inbound-rtp' ? 'Download' : 'Upload'
      const bytes = stat.bytesReceived ?? stat.bytesSent
      if (bytes === undefined) return
      const key = name + ':' + stat.id
      observed.add(key)
      const last = this.previous.get(key)
      if (last && stat.timestamp > last.time && bytes >= last.bytes) {
        rates[name] += (bytes - last.bytes) * 8 / (stat.timestamp - last.time)
      }
      this.previous.set(key, { time: stat.timestamp, bytes })
    })
    for (const key of this.previous.keys()) if (!observed.has(key)) this.previous.delete(key)
    if (losses + received > 0) summary['Packet loss'] = (100 * losses / (losses + received)).toFixed(2) + '%'
    return { summary, rates }
  }

  close() {
    if (this.ended) return
    this.ended = true
    this.socket.off('media:stopped', this.forced)
    this.socket.off('media:ended', this.remoteEnded)
    for (const timer of this.timers.values()) clearTimeout(timer)
    for (const producer of this.local.values()) producer.close()
    for (const consumer of this.remote.values()) consumer.close()
    this.send?.close()
    this.recv?.close()
  }
}
