import { createHmac, randomBytes, scrypt, timingSafeEqual, randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import { jwtVerify, SignJWT } from 'jose'
import { z } from 'zod'

const derive = promisify(scrypt)
export class UserError extends Error {
  constructor(message: string, readonly status = 400) { super(message) }
}
export const codeSchema = z.string().regex(/^[a-f0-9]{12}$/)
export const nameSchema = z.string().trim().min(1).max(60)
export const emailSchema = z.email().max(254).transform(value => value.toLowerCase())
export const passwordSchema = z.string().min(10).max(128)

export async function hashPassword(password: string, salt = randomBytes(16).toString('hex')) {
  const digest = await derive(password, salt, 64) as Buffer
  return salt + ':' + digest.toString('hex')
}

export async function verifyPassword(password: string, hash?: string) {
  const expected = hash ?? '00000000000000000000000000000000:' + '00'.repeat(64)
  const actual = await hashPassword(password, expected.split(':')[0])
  return timingSafeEqual(Buffer.from(actual), Buffer.from(expected)) && Boolean(hash)
}

const account = z.object({ sub: z.uuid(), jti: z.uuid(), exp: z.number() })
const ticket = z.object({
  sub: z.uuid(), code: codeSchema, name: nameSchema, userId: z.uuid().optional(), iat: z.number(), exp: z.number(),
})
export type Ticket = z.infer<typeof ticket>

export function tokens(secret: string) {
  if (Buffer.byteLength(secret) < 32) throw new Error('JWT_SECRET requires at least 32 bytes')
  const key = new TextEncoder().encode(secret)
  const issuer = 'relayrtc'
  function sign(audience: string, subject: string, claims = {}, expires = '8h') {
    return new SignJWT(claims).setIssuer(issuer).setAudience(audience).setSubject(subject)
      .setJti(randomUUID()).setIssuedAt().setExpirationTime(expires)
      .setProtectedHeader({ alg: 'HS256' }).sign(key)
  }
  async function verify(value: unknown, audience: string) {
    if (typeof value !== 'string' || value.length > 4096) throw new UserError('Sign-in or invitation required.', 401)
    try { return (await jwtVerify(value, key, { issuer, audience, algorithms: ['HS256'] })).payload }
    catch { throw new UserError('Session expired or invalid.', 401) }
  }
  return {
    account: (id: string) => sign('account', id),
    guest: (id: string) => sign('guest', id, {}, '30d'),
    verifyGuest: async (value: unknown) => z.uuid().parse((await verify(value, 'guest')).sub),
    participantId: (identity: string, code: string) => {
      const bytes = createHmac('sha256', key).update('participant:' + code + ':' + identity).digest().subarray(0, 16)
      bytes[6] = (bytes[6] & 15) | 64
      bytes[8] = (bytes[8] & 63) | 128
      const hex = bytes.toString('hex')
      return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
    },
    ticket: (id: string, code: string, name: string, userId?: string) =>
      sign('meeting', id, { code, name, userId }, '4h'),
    verifyAccount: async (value: unknown) => account.parse(await verify(value, 'account')),
    verifyTicket: async (value: unknown) => ticket.parse(await verify(value, 'meeting')),
  }
}

export const sessionCookie = 'relay_session'
export const guestCookie = 'relay_guest'
export function cookie(header: string | undefined, name: string) {
  return header?.split(/;\s*/).find(item => item.startsWith(name + '='))?.slice(name.length + 1)
}
