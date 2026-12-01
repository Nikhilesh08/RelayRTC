import { describe, expect, it } from 'vitest'
import { authorize, successor } from '../server/rules.js'
import { hashPassword, tokens, verifyPassword } from '../server/security.js'
import { randomUUID } from 'node:crypto'

describe('meeting authorization', () => {
  it('allows co-host moderation of participants only', () => {
    expect(() => authorize('mute', 'cohost', 'participant')).not.toThrow()
    expect(() => authorize('mute', 'cohost', 'host')).toThrow()
    expect(() => authorize('mute', 'cohost', 'cohost')).toThrow()
    for (const action of ['transfer', 'promote', 'revoke', 'end'] as const) {
      expect(() => authorize(action, 'cohost')).toThrow()
      expect(() => authorize(action, 'participant')).toThrow()
    }
  })
  it('prioritizes connected co-hosts then the oldest participant', () => {
    const people = [
      { id: 'a', joinedAt: 1, role: 'participant', connected: true },
      { id: 'b', joinedAt: 2, role: 'cohost', connected: false },
      { id: 'c', joinedAt: 3, role: 'cohost', connected: true },
    ] as const
    expect(successor([...people])?.id).toBe('c')
    expect(successor(people.slice(0, 2))?.id).toBe('a')
  })
})

describe('credentials', () => {
  it('separates account and room credentials with room-scoped participant IDs', async () => {
    const auth = tokens('testing-secret-for-unit-tests-only-32')
    const user = randomUUID()
    const code = 'abcdef012345'
    const id = auth.participantId(user, code)
    expect(auth.participantId(user, code)).toBe(id)
    expect(auth.participantId(user, 'abcdef012346')).not.toBe(id)
    const login = await auth.account(user)
    const ticket = await auth.ticket(id, code, 'Lee', user)
    expect(await auth.verifyAccount(login)).toMatchObject({ sub: user })
    expect(await auth.verifyTicket(ticket)).toMatchObject({ userId: user, sub: id, code })
    await expect(auth.verifyAccount(ticket)).rejects.toThrow()
    await expect(auth.verifyTicket(login)).rejects.toThrow()
  })
  it('uses a unique salt and verifies only matching passwords', async () => {
    const one = await hashPassword('correct password')
    const two = await hashPassword('correct password')
    expect(one).not.toBe(two)
    expect(await verifyPassword('correct password', one)).toBe(true)
    expect(await verifyPassword('incorrect password', one)).toBe(false)
  })
})
