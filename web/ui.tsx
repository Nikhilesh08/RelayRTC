import { useEffect, useRef, useState } from 'react'
import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { ArrowUpRight, Moon, Sun } from 'lucide-react'

export function Brand() {
  return <a className="brand" href="/" aria-label="RelayRTC home"><span className="brand-mark" aria-hidden /><span>relayrtc.</span></a>
}
export function Theme() {
  const [dark, setDark] = useState(() => localStorage.getItem('relay-theme') === 'dark')
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    localStorage.setItem('relay-theme', dark ? 'dark' : 'light')
  }, [dark])
  return <IconButton label={dark ? 'Light theme' : 'Dark theme'} onClick={() => setDark(!dark)}>{dark ? <Sun /> : <Moon />}</IconButton>
}
export function IconButton({ label, children, className = '', ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return <button type="button" title={label} aria-label={label} className={'icon-button ' + className} {...props}>{children}</button>
}
export function MediaElement({ track, muted = false, audio = false }: { track: MediaStreamTrack; muted?: boolean; audio?: boolean }) {
  const element = useRef<HTMLMediaElement | null>(null)
  useEffect(() => {
    const node = element.current
    if (!node) return
    node.srcObject = new MediaStream([track])
    void node.play().catch(() => {})
    return () => { node.srcObject = null }
  }, [track])
  const ref = (node: HTMLMediaElement | null) => { element.current = node }
  return audio ? <audio ref={ref} autoPlay muted={muted} data-media="audio" />
    : <video ref={ref} autoPlay playsInline muted={muted} data-media="video" />
}
export function Dialog({ title, children, close }: { title: string; children: ReactNode; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { ref.current?.showModal() }, [])
  return <dialog ref={ref} onCancel={close} aria-labelledby="dialog-title"><div className="dialog-heading">
    <h2 id="dialog-title">{title}</h2><button className="text-button" onClick={close}>Close</button>
  </div>{children}</dialog>
}
export function Notice({ children, error = false }: { children?: ReactNode; error?: boolean }) {
  return children ? <p className={error ? 'notice error' : 'notice'} role={error ? 'alert' : 'status'}>{children}</p> : null
}
export function LinkAction({ href, children, primary = true }: { href: string; children: ReactNode; primary?: boolean }) {
  return <a href={href} className={'button ' + (primary ? 'primary' : 'secondary')}>{children}<ArrowUpRight size={16} /></a>
}
export function initials(name: string) { return name.trim().split(/\s+/).slice(0, 2).map(word => word[0]?.toUpperCase()).join('') }
export function duration(ms: number) {
  const total = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(total / 60)
  return [String(minutes).padStart(2, '0'), String(total % 60).padStart(2, '0')].join(':')
}
export function message(error: unknown) { return error instanceof Error ? error.message : 'Something went wrong.' }
