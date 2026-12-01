export type User = { id: string; name: string; email: string }
export type History = {
  _id: string; title: string; createdAt: number; startedAt?: number; endedAt?: number;
  host: boolean; participantCount: number
}
export async function api<T>(route: string, body?: unknown, method = body === undefined ? 'GET' : 'POST'): Promise<T> {
  const response = await fetch('/api' + route, {
    method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}))
    throw new Error(payload.error ?? 'RelayRTC could not complete the request.')
  }
  return response.status === 204 ? undefined as T : response.json()
}
export function getCode(value: string) {
  const code = value.trim().replace(/\/$/, '').split('/').pop()?.toLowerCase()
  return code && /^[a-f0-9]{12}$/.test(code) ? code : undefined
}
export async function capture(source: 'mic' | 'camera' | 'screen', device?: string) {
  if (!navigator.mediaDevices) throw new Error('Media devices require a secure browser connection.')
  const constraint = device ? { deviceId: { exact: device } } : true
  const stream = source === 'screen' ? await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false })
    : await navigator.mediaDevices.getUserMedia({
      audio: source === 'mic' ? constraint : false,
      video: source === 'camera' ? { ...(device ? { deviceId: { exact: device } } : {}), width: { ideal: 1280 }, height: { ideal: 720 } } : false,
    })
  const track = stream.getTracks()[0]
  if (!track) throw new Error('Media device did not return a track.')
  return track
}
