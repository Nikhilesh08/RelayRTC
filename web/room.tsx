import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Activity, ArrowLeft, ArrowRight, Check, Clock, Link2, Lock, Mic, MicOff, MonitorUp, PhoneOff, Pin, Settings2, Users, Video, VideoOff, X } from 'lucide-react'
import { io, type Socket } from 'socket.io-client'
import { api, capture, type User } from './api.js'
import { Media, moderate, signal, type MediaView, type Person, type RoomState } from './media.js'
import type { Action, Source } from '../server/rules.js'
import { Brand, Dialog, duration, IconButton, initials, MediaElement, message, Notice, Theme } from './ui.js'

type Devices = { mic?: string; camera?: string }
type Intent = Record<Source, boolean>
const blankMedia: MediaView = { local: {}, remote: {}, status: 'Connecting media' }
const noIntent: Intent = { mic: false, camera: false, screen: false }
const labels: Record<Source, string> = { mic: 'microphone', camera: 'camera', screen: 'screen share' }

function DeviceFields({ devices, change }: { devices: Devices; change: (source: 'mic' | 'camera', value: string) => void }) {
  const [available, setAvailable] = useState<MediaDeviceInfo[]>([])
  useEffect(() => {
    const media = navigator.mediaDevices
    if (!media) return
    const read = () => { void media.enumerateDevices().then(setAvailable).catch(() => {}) }
    read()
    media.addEventListener('devicechange', read)
    return () => media.removeEventListener('devicechange', read)
  }, [])
  return <div className="stack">
    {(['mic', 'camera'] as const).map(source => <label key={source}>{source === 'mic' ? 'Microphone' : 'Camera'}
      <select value={devices[source] ?? ''} onChange={event => change(source, event.target.value)}>
        <option value="">System default</option>
        {available.filter(device => device.kind === (source === 'mic' ? 'audioinput' : 'videoinput') && device.deviceId && device.deviceId !== 'default')
          .map((device, index) => <option key={device.deviceId} value={device.deviceId}>{device.label || (source === 'mic' ? 'Microphone ' : 'Camera ') + (index + 1)}</option>)}
      </select>
    </label>)}
  </div>
}

export function Lobby({ code, user }: { code: string; user: User | null }) {
  const [meeting, setMeeting] = useState<{ title: string; waiting: boolean }>()
  const [error, setError] = useState('')
  const [name, setName] = useState('')
  const [settings, setSettings] = useState(false)
  const [devices, setDevices] = useState<Devices>({})
  const [mic, setMic] = useState(false)
  const [preview, setPreview] = useState<MediaStreamTrack | null>(null)
  const [busy, setBusy] = useState(false)
  const [session, setSession] = useState<{ ticket: string; intent: Intent }>()
  const [copied, setCopied] = useState(false)
  const trackRef = useRef<MediaStreamTrack | null>(null)
  const previewVersion = useRef(0)
  useEffect(() => { if (user) setName(value => value || user.name) }, [user])
  useEffect(() => { void api<{ title: string; waiting: boolean }>('/meetings/' + code).then(setMeeting).catch(error => setError(message(error))) }, [code])
  useEffect(() => () => { previewVersion.current++; trackRef.current?.stop() }, [])
  async function camera(enabled: boolean, device = devices.camera) {
    const version = ++previewVersion.current
    trackRef.current?.stop()
    trackRef.current = null
    setPreview(null)
    if (!enabled) return
    try {
      const track = await capture('camera', device)
      if (version !== previewVersion.current) { track.stop(); return }
      trackRef.current = track
      setPreview(track)
    } catch (error) { if (version === previewVersion.current) setError('Camera unavailable. ' + message(error)) }
  }
  async function join(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      const response = await api<{ ticket: string }>('/meetings/' + code + '/ticket', { name })
      setSession({ ticket: response.ticket, intent: { mic, camera: Boolean(preview), screen: false } })
      void camera(false)
    } catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }
  if (session) return <MeetingRoom code={code} ticket={session.ticket} intent={session.intent} defaults={devices}
    home={user ? '/meetings' : '/'} back={() => setSession(undefined)} />

  return <><header className="site-header"><div className="frame header-inner"><Brand /><Theme /></div></header>
    <main className="frame prejoin">
      <a className="text-button back" href={user ? '/meetings' : '/'}><ArrowLeft size={16} /> {user ? 'Meetings' : 'Home'}</a>
      {!meeting ? <Notice error={Boolean(error)}>{error || 'Loading invitation…'}</Notice> :
        <><div className="prejoin-title"><span className="meeting-code">{code}</span><h1>{meeting.title}</h1></div>
          <div className="prejoin-grid">
            <section aria-label="Camera preview" className="preview">
              {preview ? <MediaElement track={preview} muted /> : <div className="avatar-preview"><div className="avatar">{initials(name) || <VideoOff size={30} />}</div><span>Camera off</span></div>}
              <div className="preview-controls">
                <IconButton label={mic ? 'Turn microphone off' : 'Turn microphone on'} className={!mic ? 'inactive' : ''} onClick={() => setMic(!mic)}>{mic ? <Mic /> : <MicOff />}</IconButton>
                <IconButton label={preview ? 'Turn camera off' : 'Turn camera on'} className={!preview ? 'inactive' : ''} onClick={() => { setError(''); void camera(!preview) }}>{preview ? <Video /> : <VideoOff />}</IconButton>
                <IconButton label="Select devices" onClick={() => setSettings(true)}><Settings2 /></IconButton>
              </div>
            </section>
            <form onSubmit={join} className="prejoin-form stack"><h2>Ready to join?</h2>
              <label>Display name<input value={name} onChange={event => setName(event.target.value)} placeholder="Your name" required maxLength={60} autoComplete="name" /></label>
              {meeting.waiting && <p className="hint">Guests enter a waiting room until the host admits them.</p>}
              <button className="button primary" disabled={busy}>{busy ? 'Joining…' : 'Join meeting'} <ArrowRight size={17} /></button>
              <button type="button" className="button secondary" onClick={() => {
                void navigator.clipboard.writeText(window.location.href).then(() => setCopied(true)).catch(() => setError('Copy the invitation from your address bar.'))
              }}>{copied ? <Check size={16} /> : <Link2 size={16} />}{copied ? 'Link copied' : 'Copy invite link'}</button>
              <Notice error>{error}</Notice>
            </form>
          </div></>}
    </main>
    {settings && <Dialog title="Devices" close={() => setSettings(false)}><DeviceFields devices={devices} change={(source, value) => {
      setDevices(current => ({ ...current, [source]: value }))
      if (source === 'camera' && preview) void camera(true, value)
    }} /></Dialog>}</>
}

function ParticipantTile({ person, remote, local, self, active, pinned, pin, source = 'camera' }: {
  person: Person; remote: MediaView['remote']; local: MediaView['local']; self: boolean; active: boolean;
  pinned: boolean; pin?: () => void; source?: 'camera' | 'screen'
}) {
  const publication = person.sources.find(item => item.source === source)
  const track = self ? local[source] : publication ? remote[publication.id] : undefined
  const mic = person.sources.some(item => item.source === 'mic')
  return <article className={'tile ' + (active ? 'speaking ' : '') + (source === 'screen' ? 'screen-tile' : '')} aria-label={person.name}>
    {track ? <MediaElement track={track} muted /> : <div className="avatar">{initials(person.name)}</div>}
    <div className="tile-label"><span>{person.name}{self ? ' (you)' : ''}{source === 'screen' ? ' · presenting' : ''}</span>
      {!mic && <MicOff size={14} aria-label="Muted" />}{!person.connected && <span>Reconnecting</span>}</div>
    {pin && <IconButton label={pinned ? 'Unpin ' + person.name : 'Pin ' + person.name} className="pin" onClick={pin}><Pin size={15} /></IconButton>}
  </article>
}

function Members({ state, action }: { state: RoomState; action: (action: Action, id?: string, enabled?: boolean) => void }) {
  const admin = state.role !== 'participant'
  const host = state.role === 'host'
  const commands: { name: string; action: Action }[] = [
    { name: 'Mute microphone', action: 'mute' }, { name: 'Stop camera', action: 'stopCamera' },
    { name: 'Stop screen share', action: 'stopScreen' }, { name: 'Ask to unmute', action: 'askMic' },
    { name: 'Ask to start camera', action: 'askCamera' }, { name: 'Remove participant', action: 'remove' },
  ]
  return <div className="member-panel">
    {admin && state.lobby.length > 0 && <section className="panel-section"><div className="panel-heading"><h3>Waiting room</h3><button className="text-button" onClick={() => action('admitAll')}>Admit all</button></div>
      {state.lobby.map(person => <div className="member-row" key={person.id}><span>{person.name}</span>
        <IconButton label={'Admit ' + person.name} onClick={() => action('admit', person.id)}><Check size={17} /></IconButton>
        <IconButton label={'Decline ' + person.name} onClick={() => action('reject', person.id)}><X size={17} /></IconButton></div>)}</section>}
    <section className="panel-section"><h3>In the meeting · {state.participants.length}</h3>
      {state.participants.map(person => {
        const allowed = admin && person.id !== state.self && person.role !== 'host' && (host || person.role === 'participant')
        return <div className="member-row" key={person.id}><div className="avatar small">{initials(person.name)}</div>
          <div className="member-name"><span>{person.name}{person.id === state.self ? ' (you)' : ''}</span><small>{person.role === 'cohost' ? 'Co-host' : person.role === 'host' ? 'Host' : person.connected ? 'Participant' : 'Reconnecting'}</small></div>
          {allowed && <details className="member-menu"><summary aria-label={'Moderate ' + person.name}>···</summary><div>
            {commands.map(command => <button key={command.action} onClick={() => action(command.action, person.id)}>{command.name}</button>)}
            {host && <><button onClick={() => action(person.role === 'cohost' ? 'revoke' : 'promote', person.id)}>{person.role === 'cohost' ? 'Revoke co-host' : 'Make co-host'}</button>
              <button onClick={() => action('transfer', person.id)}>Transfer host</button></>}
          </div></details>}
        </div>
      })}
    </section>
    {admin && <section className="panel-section restriction-list"><h3>Meeting controls</h3>
      <button className="button secondary" onClick={() => action('muteAll')}>Mute all participants</button>
      <label className="check"><input type="checkbox" checked={state.waiting} onChange={event => action('waiting', undefined, event.target.checked)} /> Waiting room</label>
      <label className="check"><input type="checkbox" checked={state.locked} onChange={event => action('lock', undefined, event.target.checked)} /> Lock meeting</label>
      {(['mic', 'camera', 'screen'] as const).map(source => <label className="check" key={source}>
        <input type="checkbox" checked={state.rules[source]} onChange={event => action(({ mic: 'restrictMic', camera: 'restrictCamera', screen: 'restrictScreen' } as const)[source], undefined, event.target.checked)} />
        {source === 'mic' ? 'Prevent self-unmute' : source === 'camera' ? 'Restrict cameras' : 'Restrict screen sharing'}</label>)}
    </section>}
  </div>
}

type DiagnosticsData = {
  client: { name: string; ice: string; dtls: string }[]
  summary: { participants: number; producers: number; consumers: number }
  server?: { workers: number; workerCpuMs: number; workerMaxRssKiB: number; nodeRssBytes: number }
}
function Diagnostics({ engine, socket }: { engine: Media | null; socket: Socket | null }) {
  const [stats, setStats] = useState<Awaited<ReturnType<Media['stats']>>>()
  const [sfu, setSfu] = useState<DiagnosticsData>()
  const [samples, setSamples] = useState<number[]>([])
  useEffect(() => {
    let running = false
    let canceled = false
    async function sample() {
      if (running || !engine || !socket?.connected) return
      running = true
      try {
        const [result, server] = await Promise.all([engine.stats(), signal<DiagnosticsData>(socket, 'media:diagnostics')])
        if (canceled) return
        setStats(result); setSfu(server)
        setSamples(values => [...values.slice(-23), result.rates.Download])
      } catch { if (!canceled) { setStats(undefined); setSfu(undefined) } }
      finally { running = false }
    }
    void sample()
    const timer = setInterval(() => void sample(), 2000)
    return () => { canceled = true; clearInterval(timer) }
  }, [engine, socket])
  const peak = Math.max(1, ...samples)
  return <div className="member-panel diagnostics">
    <section className="panel-section"><h3>Browser media</h3><dl>
      {['RTT', 'Packet loss', 'Jitter', 'Resolution', 'FPS', 'Codec'].map(metric => <div key={metric}><dt>{metric}</dt><dd>{stats?.summary[metric] ?? 'Unavailable'}</dd></div>)}
      {(['Upload', 'Download'] as const).map(metric => <div key={metric}><dt>{metric}</dt><dd>{stats ? Math.round(stats.rates[metric]) + ' kbps' : 'Unavailable'}</dd></div>)}
    </dl>{samples.length > 0 && <div className="throughput" aria-label="Recent download bitrate"><span>Download · last {samples.length * 2} s</span>
      <div>{samples.map((rate, index) => <i key={index} style={{ height: Math.max(3, rate / peak * 100) + '%' }} />)}</div></div>}</section>
    <section className="panel-section"><h3>Room totals</h3><dl>
      {(['participants', 'producers', 'consumers'] as const).map(metric => <div key={metric}><dt>{metric}</dt><dd>{sfu?.summary[metric] ?? 'Unavailable'}</dd></div>)}
      {sfu?.client.map(item => <div key={item.name}><dt>{item.name} ICE / DTLS</dt><dd>{item.ice} / {item.dtls}</dd></div>)}
    </dl></section>
    {sfu?.server && <section className="panel-section"><h3>SFU host</h3><dl>
      <div><dt>Workers</dt><dd>{sfu.server.workers}</dd></div>
      <div><dt>Worker CPU time</dt><dd>{Math.round(sfu.server.workerCpuMs)} ms</dd></div>
      <div><dt>Worker peak RSS</dt><dd>{Math.round(sfu.server.workerMaxRssKiB / 1024)} MiB</dd></div>
      <div><dt>Node RSS</dt><dd>{Math.round(sfu.server.nodeRssBytes / 1048576)} MiB</dd></div>
    </dl></section>}
  </div>
}

function MeetingRoom({ code, ticket, intent, defaults, home, back }: {
  code: string; ticket: string; intent: Intent; defaults: Devices; home: string; back: () => void
}) {
  const [state, setState] = useState<RoomState>()
  const [mediaView, setMediaView] = useState<MediaView>(blankMedia)
  const [engine, setEngine] = useState<Media | null>(null)
  const [socket, setSocket] = useState<Socket | null>(null)
  const [closed, setClosed] = useState('')
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [devices, setDevices] = useState(defaults)
  const [panel, setPanel] = useState<'members' | 'diagnostics'>()
  const [settings, setSettings] = useState(false)
  const [confirm, setConfirm] = useState<{ action: Action; target?: string }>()
  const [pin, setPin] = useState<string>()
  const [page, setPage] = useState(0)
  const [now, setNow] = useState(Date.now())
  const [speaker, setSpeaker] = useState<string>()
  const desired = useRef({ ...intent })
  const options = useRef(devices)
  const busy = useRef(new Set<Source>())
  const activeEngine = useRef<Media | null>(null)
  options.current = devices

  useEffect(() => {
    let stopped = false
    let retry: ReturnType<typeof setTimeout> | undefined
    let terminal = false
    let attempts = 0
    const connection = io({ transports: ['websocket'], auth: { ticket }, autoConnect: false })
    setSocket(connection)
    function reset() {
      activeEngine.current?.close()
      desired.current.screen = false
      activeEngine.current = null
      setEngine(null)
      setMediaView(blankMedia)
      for (const source of busy.current) busy.current.delete(source)
    }
    function recreate() {
      if (terminal || stopped || retry) return
      if (++attempts > 4) { terminal = true; setClosed('The media connection could not recover.'); reset(); connection.disconnect(); return }
      reset()
      connection.disconnect()
      retry = setTimeout(() => { retry = undefined; if (!stopped) connection.connect() }, Math.min(8000, 500 * 2 ** attempts))
    }
    connection.on('room:state', (update: RoomState) => {
      setState(update)
      setSpeaker(update.speaker)
      setError('')
      if (!update.admitted || activeEngine.current) return
      const media = new Media(connection, view => {
        if (!stopped) setMediaView(view)
        if (view.status === 'Media connected') attempts = 0
      }, recreate)
      activeEngine.current = media
      void media.open().then(async () => {
        if (stopped || activeEngine.current !== media) return
        setEngine(media)
        const tasks = (['mic', 'camera'] as const).filter(source => desired.current[source]).map(async source => {
          try { await media.start(source, await capture(source, options.current[source])) }
          catch (error) { desired.current[source] = false; setError(message(error)) }
        })
        await Promise.all(tasks)
      }).catch(() => { if (activeEngine.current === media) recreate() })
    })
    connection.on('room:speaker', (id: string | null) => setSpeaker(id ?? undefined))
    connection.on('room:request', (source: Source) => setNotice('A moderator asked you to enable your ' + labels[source] + '.'))
    connection.on('media:stopped', ({ source }: { source: Source }) => { desired.current[source] = false })
    connection.on('room:closed', ({ reason, retry: allowed }: { reason: string; retry?: boolean }) => {
      if (allowed) { recreate(); return }
      terminal = true
      setClosed(reason)
      reset()
    })
    connection.on('disconnect', reason => {
      if (stopped) return
      reset()
      if (!terminal && !retry) {
        setError('Connection lost. Reconnecting…')
        if (reason === 'io server disconnect') recreate()
      }
    })
    connection.on('connect_error', error => {
      setError(error.message === 'websocket error' ? 'Unable to connect to the meeting. Retrying…' : error.message)
    })
    connection.connect()
    return () => {
      stopped = true
      clearTimeout(retry)
      activeEngine.current?.close()
      activeEngine.current = null
      connection.disconnect()
    }
  }, [ticket])
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])

  const people = state?.participants ?? []
  const screens = people.filter(person => person.sources.some(publication => publication.source === 'screen'))
  const selectedScreen = screens.find(person => person.id === pin) ?? screens[0]
  const focus = people.find(person => person.id === pin)
  const pageSize = 6
  const lastPage = Math.max(0, Math.ceil(people.length / pageSize) - 1)
  const currentPage = Math.min(page, lastPage)
  const visiblePeople = people.slice(currentPage * pageSize, (currentPage + 1) * pageSize)
  const visibleIds = visiblePeople.map(person => person.id).join(',')
  useEffect(() => {
    if (!engine || !state) return
    const selected = new Map<string, number>()
    for (const person of state.participants) if (person.id !== state.self) {
      for (const publication of person.sources) if (publication.source === 'mic') selected.set(publication.id, 0)
    }
    const screen = selectedScreen?.id === state.self ? undefined : selectedScreen?.sources.find(publication => publication.source === 'screen')
    if (screen) selected.set(screen.id, 2)
    let remainingVideo = state.videoBudget - Number(Boolean(screen))
    const prioritized = [...new Set([pin, speaker, ...visibleIds.split(',')])]
    for (const id of prioritized) {
      if (!id || id === state.self) continue
      const track = state.participants.find(person => person.id === id)?.sources.find(publication => publication.source === 'camera')
      if (track && remainingVideo > 0) {
        selected.set(track.id, id === pin ? 2 : id === speaker ? 1 : 0)
        remainingVideo--
      }
    }
    engine.select(selected)
  }, [engine, state, pin, speaker, visibleIds, selectedScreen])

  async function changeMedia(source: Source, replace = false, device = options.current[source as keyof Devices]) {
    if (!engine || busy.current.has(source)) return
    busy.current.add(source)
    setError('')
    setNotice('')
    try {
      if (!replace && mediaView.local[source]) { desired.current[source] = false; await engine.stop(source) }
      else {
        await engine.start(source, await capture(source, device))
        desired.current[source] = true
      }
    } catch (error) { setError(message(error)) }
    finally { busy.current.delete(source) }
  }
  async function share() {
    try { await navigator.clipboard.writeText(location.origin + '/join/' + code); setNotice('Invitation link copied.') }
    catch { setError('Copy the invitation from your address bar.') }
  }
  async function action(command: Action, target?: string, enabled?: boolean, verified = false) {
    if (!socket) return
    if (!verified && ['remove', 'end', 'transfer'].includes(command)) { setConfirm({ action: command, target }); return }
    setError('')
    try { await moderate(socket, command, target, enabled) }
    catch (error) { setError(message(error)) }
  }
  async function leave() {
    if (socket?.connected) await signal(socket, 'room:leave').catch(() => {})
    window.location.assign(home)
  }
  function tile(person: Person) {
    return <ParticipantTile key={person.id} person={person} remote={mediaView.remote} local={mediaView.local} self={state?.self === person.id}
      active={speaker === person.id} pinned={pin === person.id} pin={() => setPin(pin === person.id ? undefined : person.id)} />
  }

  if (closed || !state?.admitted) return <div className="waiting-screen"><header className="frame header-inner"><Brand /></header><main className="waiting-card">
    <div className="feature-icon">{closed ? <PhoneOff size={21} /> : <Clock size={21} />}</div>
    <h1>{closed ? 'Meeting unavailable' : state ? 'Waiting for the host' : 'Connecting to meeting'}</h1>
    <p>{closed || (state ? 'Your request is in the waiting room.' : 'Opening a secure connection…')}</p>
    <Notice error>{error}</Notice>
    <button className="button secondary" onClick={closed ? back : () => void leave()}><ArrowLeft size={16} /> {closed ? 'Back to preview' : 'Leave meeting'}</button>
  </main></div>
  return <main className="call">
    <header className="call-top"><Brand /><div className="call-title"><strong>{state.title}</strong><span className="meeting-code">{state.code}</span></div>
      <div className="call-status"><span className="signal-status"><i className={mediaView.status === 'Media connected' ? 'online' : ''} />{mediaView.status}</span>
        {state.locked && <Lock size={15} aria-label="Meeting locked" />}<span className="meeting-code">{state.startedAt ? duration(now - state.startedAt) : '00:00'}</span></div>
    </header>
    <div className={'call-body ' + (panel ? 'with-panel' : '')}>
      <section className="stage" aria-label="Meeting video">
        {selectedScreen ? <ParticipantTile person={selectedScreen} source="screen" self={selectedScreen.id === state.self} remote={mediaView.remote}
          local={mediaView.local} active={false} pinned={false} /> : focus ? <div className="focus-tile">{tile(focus)}</div> : null}
        <div className={'video-grid ' + (selectedScreen || focus ? 'filmstrip' : '')} data-count={visiblePeople.length}>
          {visiblePeople.filter(person => !focus || selectedScreen || person.id !== focus.id).map(tile)}
        </div>
        {lastPage > 0 && <div className="pagination">
          <IconButton label="Previous participants" disabled={!currentPage} onClick={() => setPage(currentPage - 1)}><ArrowLeft size={17} /></IconButton>
          <span>{currentPage + 1} / {lastPage + 1}</span>
          <IconButton label="Next participants" disabled={currentPage === lastPage} onClick={() => setPage(currentPage + 1)}><ArrowRight size={17} /></IconButton>
        </div>}
        {people.flatMap(person => person.id === state.self ? [] : person.sources.filter(publication => publication.source === 'mic' && mediaView.remote[publication.id])
          .map(publication => <MediaElement key={publication.id} track={mediaView.remote[publication.id]} audio />))}
      </section>
      {panel && <aside className="call-panel"><div className="panel-heading"><h2>{panel === 'members' ? 'Participants' : 'Connection diagnostics'}</h2>
        <IconButton label="Close panel" onClick={() => setPanel(undefined)}><X size={17} /></IconButton></div>
        {panel === 'members' ? <Members state={state} action={(command, id, enabled) => void action(command, id, enabled)} /> : <Diagnostics engine={engine} socket={socket} />}
      </aside>}
    </div>
    {(notice || error) && <div className="call-notice"><Notice error={Boolean(error)}>{error || notice}</Notice></div>}
    <footer className="call-controls">
      <div className="control-group">
        <IconButton label="Copy invite link" onClick={() => void share()}><Link2 /></IconButton>
        <IconButton label="Device settings" onClick={() => setSettings(true)}><Settings2 /></IconButton>
      </div>
      <div className="control-group center-controls">
        <IconButton label={mediaView.local.mic ? 'Mute microphone' : 'Unmute microphone'} disabled={!engine || (!mediaView.local.mic && state.role === 'participant' && state.rules.mic)}
          className={!mediaView.local.mic ? 'inactive' : ''} onClick={() => void changeMedia('mic')}>{mediaView.local.mic ? <Mic /> : <MicOff />}</IconButton>
        <IconButton label={mediaView.local.camera ? 'Turn camera off' : 'Turn camera on'} disabled={!engine || (!mediaView.local.camera && state.role === 'participant' && state.rules.camera)}
          className={!mediaView.local.camera ? 'inactive' : ''} onClick={() => void changeMedia('camera')}>{mediaView.local.camera ? <Video /> : <VideoOff />}</IconButton>
        <IconButton label={mediaView.local.screen ? 'Stop screen sharing' : 'Share screen'} className={mediaView.local.screen ? 'selected' : ''}
          disabled={!engine || !navigator.mediaDevices?.getDisplayMedia || (!mediaView.local.screen && state.role === 'participant' && state.rules.screen)} onClick={() => void changeMedia('screen')}><MonitorUp /></IconButton>
        <IconButton label="Leave meeting" className="hangup" onClick={() => void leave()}><PhoneOff /></IconButton>
      </div>
      <div className="control-group">
        <IconButton label="Participants" className={panel === 'members' ? 'selected' : ''} onClick={() => setPanel(panel === 'members' ? undefined : 'members')}><Users />{state.lobby.length > 0 && <span className="pending-dot" />}</IconButton>
        <IconButton label="Connection diagnostics" className={panel === 'diagnostics' ? 'selected' : ''} onClick={() => setPanel(panel === 'diagnostics' ? undefined : 'diagnostics')}><Activity /></IconButton>
        {state.role === 'host' && <button className="text-button end-button" onClick={() => void action('end')}>End meeting</button>}
      </div>
    </footer>
    {settings && <Dialog title="Devices" close={() => setSettings(false)}><DeviceFields devices={devices} change={(source, value) => {
      setDevices(current => ({ ...current, [source]: value }))
      if (mediaView.local[source]) void changeMedia(source, true, value)
    }} /></Dialog>}
    {confirm && <Dialog title={confirm.action === 'end' ? 'End this meeting?' : confirm.action === 'remove' ? 'Remove participant?' : 'Transfer host permissions?'} close={() => setConfirm(undefined)}>
      <button className={'button ' + (confirm.action === 'transfer' ? 'primary' : 'danger')} onClick={() => {
        void action(confirm.action, confirm.target, undefined, true)
        setConfirm(undefined)
      }}>{confirm.action === 'end' ? 'End for everyone' : confirm.action === 'remove' ? 'Remove participant' : 'Transfer host'}</button>
    </Dialog>}
  </main>
}
