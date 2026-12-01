import { createHmac, randomUUID } from 'node:crypto'
import type { Server as HttpServer } from 'node:http'
import { Server, type Socket } from 'socket.io'
import type { AudioLevelObserver, Consumer, Producer, RtpCapabilities, RtpParameters, DtlsParameters, WebRtcTransport } from 'mediasoup/types'
import { z, ZodError } from 'zod'
import type { Config } from './config.js'
import { actions, authorize, sources, successor, type Restrictions, type Role, type Source } from './rules.js'
import { UserError, type Ticket, type tokens } from './security.js'
import { startSfu, type Sfu } from './sfu.js'
import type { Meeting, Store } from './store.js'

const direction = z.enum(['send', 'recv'])
const idSchema = z.uuid()
const empty = z.object({})
const complex = z.record(z.string(), z.unknown())
const sourceSchema = z.enum(sources)
const layer = z.number().int().min(0).max(2)
type Peer = {
  id: string; ticket: Ticket; role: Role; socket?: Socket
  admitted: boolean; joinedAt: number; timer?: NodeJS.Timeout
  transports: Map<'send' | 'recv', WebRtcTransport>; producers: Map<Source, Producer>
  consumers: Map<string, Consumer>; videoLayer: Map<string, number>
}
type Room = Awaited<ReturnType<Sfu['allocate']>> & {
  meeting: Meeting; peers: Map<string, Peer>; bans: Set<string>; rules: Restrictions
  speaker?: string; audio: AudioLevelObserver; queue: Promise<unknown>; closed: boolean
}
const initials = (): Restrictions => ({ mic: false, camera: false, screen: false })
const kind = (source: Source) => source === 'mic' ? 'audio' : 'video'
const targetSources = { mute: 'mic', stopCamera: 'camera', stopScreen: 'screen' } as const
const restrictedSources = { restrictMic: 'mic', restrictCamera: 'camera', restrictScreen: 'screen' } as const
const identity = (ticket: Ticket) => ticket.userId ?? ticket.sub

export async function attachRooms(http: HttpServer, config: Config, store: Store, auth: ReturnType<typeof tokens>) {
  const rooms = new Map<string, Promise<Room>>()
  let activePeers = 0
  const io = new Server(http, {
    transports: ['websocket'],
    maxHttpBufferSize: 48 * 1024,
    allowRequest: (req, callback) => callback(null,
      req.headers.origin === config.APP_ORIGIN &&
      (config.RELAY_MODE !== 'sfu' || req.headers['x-relay-proxy'] === config.SFU_PROXY_SECRET)),
  })
  const sfu = await startSfu(config, pid => {
    for (const pending of rooms.values()) void pending.then(room => {
      if (room.slot.worker.pid !== pid) return
      dispose(room, 'Media worker restarted. Reconnecting…', true)
    }).catch(() => {})
  })

  function publishState(room: Room) {
    for (const peer of room.peers.values()) {
      if (!peer.socket) continue
      const base = {
        code: room.meeting._id, title: room.meeting.title, startedAt: room.meeting.startedAt,
        self: peer.id, role: peer.role, admitted: peer.admitted, locked: room.meeting.locked,
        waiting: room.meeting.waiting, rules: room.rules, capacity: room.meeting.capacity, videoBudget: config.MAX_VIDEO_SUBSCRIPTIONS, speaker: room.speaker,
      }
      peer.socket.emit('room:state', peer.admitted ? {
        ...base,
        participants: [...room.peers.values()].filter(item => item.admitted).map(item => ({
          id: item.id, name: item.ticket.name, role: item.role, connected: Boolean(item.socket),
          sources: [...item.producers].map(([source, producer]) => ({ source, id: producer.id })),
        })),
        lobby: peer.role === 'participant' ? [] : [...room.peers.values()]
          .filter(item => !item.admitted && item.socket).map(item => ({ id: item.id, name: item.ticket.name })),
      } : { ...base, participants: [], lobby: [] })
    }
  }
  function serialize<T>(room: Room, operation: () => Promise<T> | T) {
    const task = room.queue.then(() => {
      if (room.closed) throw new UserError('Meeting session closed.', 409)
      return operation()
    })
    room.queue = task.catch(() => {})
    return task
  }
  async function roomFor(code: string) {
    const existing = rooms.get(code)
    if (existing) return existing
    if (rooms.size >= config.MAX_ROOMS) throw new UserError('The media server is at capacity.', 503)
    const pending = (async (): Promise<Room> => {
      const meeting = await store.getMeeting(code)
      if (!meeting || meeting.endedAt) throw new UserError('This meeting has ended or does not exist.', 404)
      const resource = await sfu.allocate()
      try {
        const audio = await resource.router.createAudioLevelObserver({ maxEntries: 1, threshold: -70, interval: 500 })
        const room: Room = { ...resource, audio, meeting, peers: new Map(), bans: new Set(meeting.banned), rules: initials(), queue: Promise.resolve(), closed: false }
        function setSpeaker(id?: string) {
          if (room.speaker === id) return
          room.speaker = id
          for (const peer of room.peers.values()) if (peer.admitted) peer.socket?.emit('room:speaker', id ?? null)
        }
        audio.on('volumes', ([first]) => setSpeaker(first?.producer.appData.peer as string | undefined))
        audio.on('silence', () => setSpeaker())
        const reap = setTimeout(() => {
          if (!room.peers.size) dispose(room)
        }, 30000)
        reap.unref()
        return room
      } catch (error) { resource.router.close(); throw error }
    })()
    rooms.set(code, pending)
    void pending.catch(() => { if (rooms.get(code) === pending) rooms.delete(code) })
    return pending
  }
  function clearMedia(peer: Peer) {
    for (const transport of peer.transports.values()) transport.close()
    peer.transports.clear()
    peer.producers.clear()
    peer.consumers.clear()
    peer.videoLayer.clear()
  }
  function drop(room: Room, peer: Peer) {
    if (!room.peers.delete(peer.id)) return
    --room.slot.peers
    --activePeers
    clearTimeout(peer.timer)
    clearMedia(peer)
  }
  function dispose(room: Room, reason?: string, retry = false) {
    if (room.closed) return
    room.closed = true
    rooms.delete(room.meeting._id)
    for (const peer of room.peers.values()) {
      if (reason) peer.socket?.emit('room:closed', { reason, retry })
      peer.socket?.disconnect(true)
      drop(room, peer)
    }
    room.router.close()
  }
  async function admit(room: Room, peer: Peer) {
    if (peer.admitted) return
    const joinedAt = Date.now()
    await store.joined({ _id: peer.id, code: room.meeting._id, name: peer.ticket.name, userId: peer.ticket.userId, joinedAt })
    if (!room.meeting.startedAt) {
      room.meeting.startedAt = joinedAt
      await store.saveMeeting(room.meeting)
    }
    peer.joinedAt = joinedAt
    peer.admitted = true
  }
  async function depart(room: Room, peer: Peer) {
    if (peer.admitted) await store.left(peer.id)
    drop(room, peer)
    if (peer.role === 'host') {
      const next = successor([...room.peers.values()].filter(item => item.admitted).map(item => ({
        id: item.id, role: item.role, joinedAt: item.joinedAt, connected: Boolean(item.socket),
      })))
      if (next) {
        const selected = room.peers.get(next.id)!
        selected.role = 'host'
        await store.log({ code: room.meeting._id, actor: peer.id, target: selected.id, time: Date.now(), action: 'succession' })
      } else if (room.meeting.startedAt) {
        room.meeting.endedAt = Date.now()
        await store.saveMeeting(room.meeting)
        dispose(room, 'The meeting has ended.')
      }
    }
    if (room.peers.size === 0) dispose(room)
    else publishState(room)
  }
  function removeProducer(room: Room, owner: Peer, source: Source) {
    const producer = owner.producers.get(source)
    if (!producer) return
    owner.producers.delete(source)
    producer.close()
    owner.socket?.emit('media:stopped', { source, id: producer.id })
  }
  function enforce(room: Room, peer: Peer, source: Source) {
    if (peer.role === 'participant' && room.rules[source]) throw new UserError('This media source is restricted by the host.', 403)
  }
  function getTransport(peer: Peer, dir: 'send' | 'recv') {
    const transport = peer.transports.get(dir)
    if (!transport || transport.closed) throw new UserError('Create a transport first.', 409)
    return transport
  }
  function turnServers() {
    if (!config.TURN_URL || !config.TURN_SECRET) return []
    const username = Math.floor(Date.now() / 1000 + 8 * 60 * 60) + ':' + randomUUID()
    return [{ urls: config.TURN_URL, username, credential: createHmac('sha1', config.TURN_SECRET).update(username).digest('base64') }]
  }
  function bind(socket: Socket, room: Room, peer: Peer) {
    let budget = 100
    let last = Date.now()
    function handle<T, R>(event: string, schema: z.ZodType<T>, fn: (value: T) => R | Promise<R>, needsAdmission = true) {
      socket.on(event, (body: unknown, ack: (reply: unknown) => void) => {
        if (typeof ack !== 'function') return
        const now = Date.now()
        budget = Math.min(100, budget + (now - last) / 50)
        last = now
        if (budget < 1) { ack({ ok: false, error: 'Too many requests.' }); return }
        budget--
        void serialize(room, async () => {
          if (peer.socket !== socket || !socket.connected) throw new UserError('Session replaced.', 409)
          if (needsAdmission && !peer.admitted) throw new UserError('Host admission required.', 403)
          return fn(schema.parse(body))
        }).then(data => ack({ ok: true, data })).catch((error: unknown) => {
          if (!(error instanceof UserError || error instanceof ZodError)) console.warn('Signaling operation failed', event, error instanceof Error ? error.name : 'unknown')
          ack({ ok: false, error: error instanceof UserError ? error.message : 'Invalid or failed signaling operation.' })
        })
      })
    }
    handle('media:capabilities', empty, () => ({ rtpCapabilities: room.router.rtpCapabilities, iceServers: turnServers() }))
    handle('media:transport', z.object({ direction }), async ({ direction: dir }) => {
      peer.transports.get(dir)?.close()
      const transport = await room.router.createWebRtcTransport({
        webRtcServer: room.slot.web, enableUdp: true, enableTcp: true, preferUdp: true, initialAvailableOutgoingBitrate: 800000,
      })
      peer.transports.set(dir, transport)
      transport.on('dtlsstatechange', state => { if (state === 'closed') transport.close() })
      transport.observer.once('close', () => {
        if (peer.transports.get(dir) === transport) peer.transports.delete(dir)
      })
      await transport.setMaxIncomingBitrate(3_500_000)
      return { id: transport.id, iceParameters: transport.iceParameters, iceCandidates: transport.iceCandidates, dtlsParameters: transport.dtlsParameters }
    })
    handle('media:connect', z.object({ direction, dtlsParameters: complex }), async ({ direction: dir, dtlsParameters }) => {
      await getTransport(peer, dir).connect({ dtlsParameters: dtlsParameters as unknown as DtlsParameters })
    })
    handle('media:restart', z.object({ direction }), async ({ direction: dir }) => getTransport(peer, dir).restartIce())
    handle('media:produce', z.object({ source: sourceSchema, rtpParameters: complex }), async ({ source, rtpParameters }) => {
      enforce(room, peer, source)
      if (peer.producers.has(source)) throw new UserError('This media source is already active.', 409)
      const producer = await getTransport(peer, 'send').produce({
        kind: kind(source), rtpParameters: rtpParameters as unknown as RtpParameters, appData: { peer: peer.id, source },
      })
      peer.producers.set(source, producer)
      producer.observer.once('close', () => {
        if (peer.producers.get(source) !== producer) return
        peer.producers.delete(source)
        publishState(room)
      })
      if (source === 'mic') {
        try { await room.audio.addProducer({ producerId: producer.id }) }
        catch (error) { producer.close(); throw error }
      }
      publishState(room)
      return { id: producer.id }
    })
    handle('media:stop', z.object({ source: sourceSchema }), ({ source }) => {
      removeProducer(room, peer, source)
      publishState(room)
    })
    handle('media:consume', z.object({ producerId: idSchema, rtpCapabilities: complex, layer: layer.optional() }),
      async ({ producerId, rtpCapabilities, layer: preferred = 0 }) => {
        const source = [...room.peers.values()].filter(other => other !== peer && other.admitted)
          .flatMap(other => [...other.producers.values()]).find(producer => producer.id === producerId)
        const capabilities = rtpCapabilities as unknown as RtpCapabilities
        if (!source || !room.router.canConsume({ producerId, rtpCapabilities: capabilities })) throw new UserError('Track is unavailable.', 404)
        if (peer.consumers.has(producerId)) throw new UserError('Track already subscribed.', 409)
        const videoCount = [...peer.consumers.values()].filter(consumer => consumer.kind === 'video').length
        if (source.kind === 'video' && videoCount >= config.MAX_VIDEO_SUBSCRIPTIONS) throw new UserError('Video subscription limit reached.', 409)
        const consumer = await getTransport(peer, 'recv').consume({ producerId, rtpCapabilities: capabilities, paused: true })
        peer.consumers.set(producerId, consumer)
        consumer.observer.once('close', () => {
          peer.consumers.delete(producerId)
          peer.videoLayer.delete(producerId)
          peer.socket?.emit('media:ended', producerId)
        })
        try {
          if (consumer.type === 'simulcast') await consumer.setPreferredLayers({ spatialLayer: preferred })
        } catch (error) { consumer.close(); throw error }
        return { id: consumer.id, producerId, kind: consumer.kind, rtpParameters: consumer.rtpParameters }
      })
    handle('media:resume', z.object({ producerId: idSchema }), async ({ producerId }) => {
      const consumer = peer.consumers.get(producerId)
      if (!consumer) throw new UserError('Subscription closed.', 404)
      await consumer.resume()
    })
    handle('media:quality', z.object({ producerId: idSchema, layer }), async ({ producerId, layer: spatialLayer }) => {
      const consumer = peer.consumers.get(producerId)
      if (consumer?.type === 'simulcast' && peer.videoLayer.get(producerId) !== spatialLayer) {
        await consumer.setPreferredLayers({ spatialLayer })
        peer.videoLayer.set(producerId, spatialLayer)
      }
    })
    handle('media:unsubscribe', z.object({ producerId: idSchema }), ({ producerId }) => peer.consumers.get(producerId)?.close())
    handle('media:diagnostics', empty, async () => {
      const participants = [...room.peers.values()].filter(item => item.admitted)
      const client = await Promise.all([...peer.transports].map(async ([name, transport]) => {
        const [stats] = await transport.getStats()
        return { name, ice: transport.iceState, dtls: transport.dtlsState, receiveBps: stats?.recvBitrate, sendBps: stats?.sendBitrate }
      }))
      const summary = {
        participants: participants.length,
        producers: participants.reduce((value, item) => value + item.producers.size, 0),
        consumers: participants.reduce((value, item) => value + item.consumers.size, 0),
      }
      if (peer.role === 'participant') return { client, summary }
      const usage = await room.slot.worker.getResourceUsage()
      const memory = process.memoryUsage().rss
      return { client, summary, server: { workerCpuMs: usage.ru_utime + usage.ru_stime, workerMaxRssKiB: usage.ru_maxrss, nodeRssBytes: memory, workers: sfu.size } }
    })
    handle('room:moderate', z.object({ action: z.enum(actions), target: idSchema.optional(), enabled: z.boolean().optional() }),
      async ({ action, target, enabled }) => {
        const other = target ? room.peers.get(target) : undefined
        if (target && !other) throw new UserError('Participant is no longer in the room.', 404)
        authorize(action, peer.role, other?.role)
        if (['admit', 'reject', 'mute', 'stopCamera', 'stopScreen', 'askMic', 'askCamera', 'remove', 'promote', 'revoke', 'transfer'].includes(action) && !other) {
          throw new UserError('Participant required.')
        }
        if (['waiting', 'lock', 'restrictMic', 'restrictCamera', 'restrictScreen'].includes(action) && enabled === undefined) {
          throw new UserError('Enabled state required.')
        }
        if (other && ['promote', 'revoke', 'transfer'].includes(action) && (!other.admitted || !other.socket)) {
          throw new UserError('Choose an admitted and connected participant.')
        }
        if (action === 'end') {
          room.meeting.endedAt = Date.now()
          await store.saveMeeting(room.meeting)
        }
        if (action === 'waiting' || action === 'lock') {
          if (action === 'waiting') room.meeting.waiting = enabled!
          else room.meeting.locked = enabled!
          await store.saveMeeting(room.meeting)
        }
        await store.log({ code: room.meeting._id, actor: peer.id, action: enabled === undefined ? action : action + ':' + enabled, target, time: Date.now() })
        if (action === 'admit' && other) await admit(room, other)
        if (action === 'admitAll' || (action === 'waiting' && !enabled)) {
          for (const candidate of room.peers.values()) if (candidate.socket) await admit(room, candidate)
        }
        if ((action === 'reject' || action === 'remove') && other) {
          if (action === 'reject' && other.admitted) throw new UserError('This participant has already been admitted.')
          room.bans.add(identity(other.ticket))
          room.meeting.banned = [...room.bans]
          await store.saveMeeting(room.meeting)
          other.socket?.emit('room:closed', { reason: action === 'reject' ? 'The host declined your request.' : 'The host removed you from the meeting.' })
          other.socket?.disconnect(true)
          await depart(room, other)
        }
        if (action === 'muteAll') {
          for (const candidate of room.peers.values()) if (candidate.role === 'participant' ||
            (peer.role === 'host' && candidate.role === 'cohost')) removeProducer(room, candidate, 'mic')
        }
        if (other && action in targetSources) removeProducer(room, other, targetSources[action as keyof typeof targetSources])
        if (action in restrictedSources) {
          const source = restrictedSources[action as keyof typeof restrictedSources]
          room.rules[source] = enabled!
          if (enabled) for (const candidate of room.peers.values()) if (candidate.role === 'participant') removeProducer(room, candidate, source)
        }
        if (action === 'askMic' || action === 'askCamera') other?.socket?.emit('room:request', action === 'askMic' ? 'mic' : 'camera')
        if (action === 'promote' && other) other.role = 'cohost'
        if (action === 'revoke' && other) {
          other.role = 'participant'
          for (const source of sources) if (room.rules[source]) removeProducer(room, other, source)
        }
        if (action === 'transfer' && other) {
          other.role = 'host'
          peer.role = 'cohost'
        }
        if (action === 'end') {
          await Promise.all([...room.peers.values()].filter(item => item.admitted).map(item => store.left(item.id)))
          setImmediate(() => dispose(room, 'The host ended the meeting.'))
        }
        publishState(room)
      })
    handle('room:leave', empty, async () => {
      peer.socket = undefined
      await depart(room, peer)
    }, false)
    socket.once('disconnect', () => {
      void serialize(room, () => {
        if (peer.socket !== socket) return
        peer.socket = undefined
        clearMedia(peer)
        publishState(room)
        peer.timer = setTimeout(() => { void serialize(room, () => depart(room, peer)).catch(console.error) }, config.HOST_GRACE_MS)
        peer.timer.unref()
      }).catch(() => {})
    })
  }
  io.use((socket, next) => { void auth.verifyTicket(socket.handshake.auth.ticket).then(ticket => {
    socket.data.ticket = ticket
    next()
  }).catch(() => next(new Error('Meeting invitation expired or invalid.'))) })
  io.on('connection', socket => {
    const ticket: Ticket = socket.data.ticket
    void roomFor(ticket.code).then(room => serialize(room, async () => {
      if (!socket.connected) return
      if (room.meeting.endedAt || room.bans.has(identity(ticket))) throw new UserError('Your invitation is no longer valid.', 403)
      let peer = room.peers.get(ticket.sub)
      if (!peer) {
        const isOwner = Boolean(ticket.userId && ticket.userId === room.meeting.owner)
        const hasHost = [...room.peers.values()].some(item => item.role === 'host')
        const startAsHost = isOwner && !hasHost
        if (!startAsHost && room.meeting.locked) throw new UserError('The host locked this meeting.', 403)
        const availableSeats = room.meeting.capacity - Number(!hasHost && !startAsHost)
        if (room.peers.size >= availableSeats || activePeers >= config.MAX_PEERS) throw new UserError('The meeting or server is full.', 409)
        if (ticket.userId && [...room.peers.values()].some(item => item.ticket.userId === ticket.userId)) {
          throw new UserError('This account already has a session in the meeting.', 409)
        }
        peer = { id: ticket.sub, ticket, role: startAsHost ? 'host' : 'participant', admitted: false, joinedAt: 0,
          transports: new Map(), producers: new Map(), consumers: new Map(), videoLayer: new Map() }
        room.peers.set(peer.id, peer)
        ++room.slot.peers
        ++activePeers
        try {
          if (startAsHost || (!room.meeting.waiting && [...room.peers.values()].some(item => item.role === 'host'))) await admit(room, peer)
          if (startAsHost && !room.meeting.waiting) {
            for (const pending of room.peers.values()) if (pending.socket && !pending.admitted) await admit(room, pending)
          }
        } catch (error) { drop(room, peer); throw error }
      } else {
        peer.socket?.emit('room:closed', { reason: 'This meeting is open in another connection.' })
        peer.socket?.disconnect(true)
        clearMedia(peer)
      }
      clearTimeout(peer.timer)
      peer.socket = socket
      bind(socket, room, peer)
      if (!socket.connected) {
        peer.socket = undefined
        await depart(room, peer)
        return
      }
      publishState(room)
    })).catch((error: unknown) => {
      socket.emit('room:closed', { reason: error instanceof UserError ? error.message : 'Unable to enter the meeting.' })
      socket.disconnect(true)
    })
  })
  return {
    get healthy() { return sfu.size > 0 },
    close() { for (const pending of rooms.values()) void pending.then(room => dispose(room)).catch(() => {}); io.disconnectSockets(true); sfu.close() },
  }
}
