import { UserError } from './security.js'
export const roles = ['host', 'cohost', 'participant'] as const
export type Role = typeof roles[number]
export const sources = ['mic', 'camera', 'screen'] as const
export type Source = typeof sources[number]
export type Restrictions = Record<Source, boolean>
export const actions = [
  'admit', 'reject', 'admitAll', 'waiting', 'mute', 'muteAll', 'stopCamera', 'stopScreen',
  'askMic', 'askCamera', 'restrictMic', 'restrictCamera', 'restrictScreen', 'remove', 'lock',
  'promote', 'revoke', 'transfer', 'end',
] as const
export type Action = typeof actions[number]

const hostOnly = new Set<Action>(['promote', 'revoke', 'transfer', 'end'])
export function authorize(action: Action, actor: Role, target?: Role) {
  if (actor === 'participant' || (actor === 'cohost' && (hostOnly.has(action) || (target && target !== 'participant')))) {
    throw new UserError('You do not have permission for this action.', 403)
  }
  if (target === 'host') throw new UserError('The current host is protected.', 403)
}

export function successor<T extends { role: Role; joinedAt: number; id: string; connected: boolean }>(peers: T[]) {
  return peers.filter(peer => peer.connected).sort((a, b) =>
    Number(b.role === 'cohost') - Number(a.role === 'cohost') || a.joinedAt - b.joinedAt || a.id.localeCompare(b.id))[0]
}
