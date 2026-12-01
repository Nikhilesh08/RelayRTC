import { createRoot } from 'react-dom/client'
import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { Activity, ArrowDownRight, ArrowRight, CalendarClock, ChevronRight, CircleUserRound, Link2, LogOut, Radio, ShieldCheck, Video } from 'lucide-react'
import '@fontsource-variable/geist'
import '@fontsource-variable/geist-mono'
import './styles.css'
import { api, getCode, type History, type User } from './api.js'
import { Brand, Dialog, duration, LinkAction, message, Notice, Theme } from './ui.js'
import { Lobby } from './room.js'

function Header({ user }: { user: User | null }) {
  return <header className="site-header"><div className="frame header-inner"><Brand /><nav aria-label="Main">
    {user ? <a href="/meetings">Meetings</a> : <a href="/login">Sign in</a>}<Theme />
  </nav></div></header>
}
function JoinForm({ compact = false }: { compact?: boolean }) {
  const [value, setValue] = useState('')
  const [error, setError] = useState('')
  function submit(event: FormEvent) {
    event.preventDefault()
    const code = getCode(value)
    if (!code) { setError('Enter a 12-character meeting code or invitation link.'); return }
    window.location.assign('/join/' + code)
  }
  return <form onSubmit={submit} className="join-form">
    <label htmlFor={compact ? 'quick-code' : 'meeting-code'}>Meeting code or link</label>
    <div className="field-row"><span className="with-icon"><Link2 size={17} /><input id={compact ? 'quick-code' : 'meeting-code'} placeholder="Paste an invitation" value={value} onChange={event => setValue(event.target.value)} required /></span>
      <button className="button secondary">Join <ArrowRight size={16} /></button></div>
    <Notice error>{error}</Notice>
  </form>
}

function Landing({ user }: { user: User | null }) {
  return <><Header user={user} /><main className="frame landing">
    <div className="landing-grid">
      <div className="hero"><h1>Built for<br />conversations.<br /><span>Engineered for scale.</span></h1>
        <p>Start a video meeting and share one link. Guests can join from their browser.</p>
        <LinkAction href={user ? '/meetings' : '/register'}>{user ? 'Open meetings' : 'Create an account'}</LinkAction>
      </div>
      <section className="landing-join"><div className="feature-icon"><Video size={22} /></div><h2>Join a meeting</h2><p>Open the invite link or enter your meeting code.</p><JoinForm /></section>
    </div>
    <div className="landing-features">
      <div><ShieldCheck /><span><strong>Host controls</strong><small>Admit guests and delegate moderation.</small></span></div>
      <div><Radio /><span><strong>WebRTC media</strong><small>Audio and video routed through a self-hosted SFU.</small></span></div>
      <div><Activity /><span><strong>Connection diagnostics</strong><small>See live bitrate, jitter, and packet loss.</small></span></div>
    </div>
  </main><footer className="frame site-footer"><span>RelayRTC</span><a href="https://github.com/Nikhilesh08/RelayRTC">Source code <ArrowDownRight size={14} /></a></footer></>
}

function AuthPage({ register }: { register: boolean }) {
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    setPending(true)
    const body = Object.fromEntries(new FormData(event.currentTarget))
    try { await api(register ? '/register' : '/login', body); window.location.assign('/meetings') }
    catch (error) { setError(message(error)); setPending(false) }
  }
  return <><Header user={null} /><main className="auth-area"><section className="form-card">
    <h1>{register ? 'Create your account' : 'Sign in'}</h1>
    <form onSubmit={submit} className="stack">
      {register && <label>Display name<input name="name" autoComplete="name" required maxLength={60} /></label>}
      <label>Email<input name="email" autoComplete="email" type="email" required maxLength={254} /></label>
      <label>Password<input name="password" autoComplete={register ? 'new-password' : 'current-password'} type="password" required minLength={10} maxLength={128} />
        {register && <small>Use at least 10 characters.</small>}</label>
      <Notice error>{error}</Notice>
      <button className="button primary" disabled={pending}>{pending ? 'Please wait…' : register ? 'Create account' : 'Sign in'}</button>
    </form>
    <p className="form-footer">{register ? 'Already have an account?' : 'New to RelayRTC?'} <a href={register ? '/login' : '/register'}>{register ? 'Sign in' : 'Create an account'}</a></p>
  </section></main></>
}

function Dashboard({ user, page }: { user: User; page: string }) {
  const [history, setHistory] = useState<History[] | null>(null)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [pending, setPending] = useState(false)
  const [dialog, setDialog] = useState(false)
  useEffect(() => {
    if (page !== '/profile') void api<History[]>('/meetings').then(setHistory).catch(error => setError(message(error)))
  }, [page])
  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setPending(true)
    const fields = new FormData(event.currentTarget)
    try {
      const { code } = await api<{ code: string }>('/meetings', { title: fields.get('title'), waiting: fields.has('waiting') })
      window.location.assign('/join/' + code)
    } catch (error) { setError(message(error)); setPending(false) }
  }
  async function profile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setStatus('')
    setError('')
    try { await api('/me', { name: new FormData(event.currentTarget).get('name') }, 'PATCH'); setStatus('Profile saved.') }
    catch (error) { setError(message(error)) }
  }
  async function logout() {
    try { await api('/logout', {}); window.location.assign('/') }
    catch (error) { setError(message(error)) }
  }
  const full = page === '/history'
  return <><Header user={user} /><div className="frame workspace">
    <aside className="workspace-nav" aria-label="Workspace">
      <a href="/meetings" aria-current={page === '/meetings' ? 'page' : undefined}><Video size={17} /> Meetings</a>
      <a href="/history" aria-current={full ? 'page' : undefined}><CalendarClock size={17} /> History</a>
      <a href="/profile" aria-current={page === '/profile' ? 'page' : undefined}><CircleUserRound size={17} /> Profile</a>
      <button className="text-button" onClick={() => void logout()}><LogOut size={16} /> Sign out</button>
    </aside>
    <main className="workspace-main">
      <Notice error>{!dialog && error}</Notice>
      {page === '/profile' ? <>
        <h1>Profile</h1><form onSubmit={profile} className="stack profile-form">
          <label>Display name<input name="name" defaultValue={user.name} required maxLength={60} /></label>
          <label>Email<input value={user.email} readOnly /></label>
          <button className="button primary">Save changes</button><Notice>{status}</Notice>
        </form>
      </> : <>
        <div className="section-heading"><div><h1>{full ? 'Meeting history' : 'Meetings'}</h1>{!full && <p>Start a meeting or join with an invitation.</p>}</div>
          <button className="button primary" onClick={() => { setError(''); setDialog(true) }}><Video size={18} /> New meeting</button></div>
        {!full && <div className="join-strip"><JoinForm compact /></div>}
        <section className="history"><div className="section-heading"><h2>{full ? 'All meetings' : 'Recent meetings'}</h2>
          {!full && <a href="/history" className="text-button">View history <ChevronRight size={16} /></a>}</div>
          {!history ? <p className="empty">Loading meetings…</p> : !history.length ? <p className="empty">Your meetings will appear here.</p>
            : <div className="history-list">{(full ? history : history.slice(0, 5)).map(item => <article key={item._id}>
              <div className="feature-icon"><Video size={18} /></div><div><strong>{item.title}</strong>
                <small>{new Date(item.createdAt).toLocaleDateString(undefined, { dateStyle: 'medium' })} · {item.participantCount} participants{item.endedAt && item.startedAt ? ' · ' + duration(item.endedAt - item.startedAt) : ''}</small></div>
              {!item.endedAt ? <a className="text-button" href={'/join/' + item._id}>Open <ChevronRight size={16} /></a> : <small>Ended</small>}
            </article>)}</div>}
        </section>
      </>}
    </main>
  </div>{dialog && <Dialog title="New meeting" close={() => setDialog(false)}><form onSubmit={create} className="stack">
    <label>Meeting title<input name="title" placeholder="Project sync" required maxLength={100} autoFocus /></label>
    <label className="check"><input name="waiting" type="checkbox" defaultChecked /> Require host admission</label>
    <Notice error>{error}</Notice>
    <button className="button primary" disabled={pending}>{pending ? 'Creating…' : 'Create meeting'} <ArrowRight size={16} /></button>
  </form></Dialog>}</>
}

function App() {
  const path = window.location.pathname.replace(/\/$/, '') || '/'
  const [user, setUser] = useState<User | null | undefined>(undefined)
  useEffect(() => { void api<User>('/me').then(setUser).catch(() => setUser(null)) }, [])
  if (path === '/login' || path === '/register') return <AuthPage register={path === '/register'} />
  if (path.startsWith('/join/')) return <Lobby code={path.slice(6)} user={user ?? null} />
  if (path === '/') return <Landing user={user ?? null} />
  if (['/meetings', '/history', '/profile'].includes(path)) {
    if (user === undefined) return <><Header user={null} /><main className="frame empty">Loading your workspace…</main></>
    if (!user) return <AuthPage register={false} />
    return <Dashboard user={user} page={path} />
  }
  return <><Header user={user ?? null} /><main className="frame empty"><h1>Page unavailable</h1><LinkAction href="/">Go home</LinkAction></main></>
}

createRoot(document.getElementById('root')!).render(<App />)
