import express from 'express'
import { createServer } from 'node:http'
import { Agent, get as httpsGet } from 'node:https'
import { randomBytes, randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import helmet from 'helmet'
import { rateLimit } from 'express-rate-limit'
import httpProxy from 'http-proxy'
import { z, ZodError } from 'zod'
import { loadConfig } from './config.js'
import { createStore, type User } from './store.js'
import { codeSchema, cookie, emailSchema, guestCookie, hashPassword, nameSchema, passwordSchema, sessionCookie, tokens, UserError, verifyPassword } from './security.js'

const config = loadConfig()
const auth = tokens(config.JWT_SECRET)
const store = await createStore(config.MONGODB_URI)
const app = express()
app.disable('x-powered-by')
app.set('trust proxy', config.TRUST_PROXY)
app.use(helmet({
  contentSecurityPolicy: { directives: {
    connectSrc: ["'self'", config.APP_ORIGIN.replace(/^http/, 'ws')],
    mediaSrc: ["'self'", 'blob:'],
    upgradeInsecureRequests: config.NODE_ENV === 'production' ? [] : null,
  } },
  strictTransportSecurity: config.NODE_ENV === 'production',
}))
app.use(express.json({ limit: '12kb' }))
const server = createServer(app)
const rooms = config.RELAY_MODE === 'api' ? undefined
  : await (await import('./rooms.js')).attachRooms(server, config, store, auth)

const sfuAgent = config.SFU_CA_BASE64 ? new Agent({ ca: Buffer.from(config.SFU_CA_BASE64, 'base64') }) : undefined

if (config.RELAY_MODE === 'api') {
  const proxy = httpProxy.createProxyServer({
    target: config.SFU_URL, changeOrigin: true, secure: true, ws: true,
    agent: sfuAgent,
    headers: { 'x-relay-proxy': config.SFU_PROXY_SECRET! },
  })
  proxy.on('error', (_error, _req, res) => {
    if ('writeHead' in res && !res.headersSent) res.writeHead(502).end()
    else res.destroy()
  })
  proxy.on('proxyReqWs', outgoing => {
    outgoing.removeHeader('cookie')
    outgoing.removeHeader('authorization')
  })
  server.on('upgrade', (req, socket, head) => {
    if (!req.url?.startsWith('/socket.io/?') || req.headers.origin !== config.APP_ORIGIN) {
      socket.end('HTTP/1.1 403 Forbidden\r\n\r\n')
      return
    }
    proxy.ws(req, socket, head)
  })
}
function checkSfu(url: URL) {
  return new Promise<boolean>(resolve => {
    const request = httpsGet(url, { agent: sfuAgent }, response => {
      response.resume()
      resolve(response.statusCode === 200)
    })
    const timeout = setTimeout(() => request.destroy(), 2500)
    request.once('close', () => clearTimeout(timeout))
    request.once('error', () => resolve(false))
  })
}

app.get('/api/health', async (_req, res) => {
  const ok = config.RELAY_MODE === 'api'
    ? await checkSfu(new URL('/api/health', config.SFU_URL!))
    : rooms?.healthy === true
  res.status(ok ? 200 : 503).json({ ok, mode: config.RELAY_MODE })
})

const configCookie = { httpOnly: true, secure: config.NODE_ENV === 'production', sameSite: 'strict' as const, path: '/' }
async function session(req: express.Request, optional = false) {
  const token = cookie(req.headers.cookie, sessionCookie)
  if (!token && optional) return undefined
  const account = await auth.verifyAccount(token)
  if (await store.revoked(account.jti)) throw new UserError('Session expired or invalid.', 401)
  return account
}
function userView(user: User) { return { id: user._id, name: user.name, email: user.email } }
const setupLimiter = (limit: number) => rateLimit({
  windowMs: 60_000, limit, standardHeaders: 'draft-8', legacyHeaders: false,
  message: { error: 'Too many requests. Try again in a minute.' },
})
const meetingLookups = setupLimiter(60)
const mediaTickets = setupLimiter(60)
const authLimiter = setupLimiter(15)
const registration = z.object({ email: emailSchema, password: passwordSchema, name: nameSchema })
const login = registration.omit({ name: true })

if (config.RELAY_MODE !== 'sfu') {
  app.use('/api', setupLimiter(180), (req, res, next) => {
    res.set('Cache-Control', 'no-store')
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers.origin !== config.APP_ORIGIN) {
      next(new UserError('Request origin rejected.', 403))
    } else next()
  })
  app.post('/api/register', authLimiter, async (req, res) => {
    const { password, ...data } = registration.parse(req.body)
    const hash = await hashPassword(password)
    let user
    try { user = await store.addUser({ ...data, hash }) }
    catch (error) {
      if (typeof error === 'object' && error && 'code' in error && error.code === 11000) throw new UserError('An account already uses that email.', 409)
      throw error
    }
    res.cookie(sessionCookie, await auth.account(user._id), { ...configCookie, maxAge: 8 * 3600000 })
    res.status(201).json(userView(user))
  })
  app.post('/api/login', authLimiter, async (req, res) => {
    const { email, password } = login.parse(req.body)
    const user = await store.getByEmail(email)
    if (!await verifyPassword(password, user?.hash) || !user) throw new UserError('Invalid email or password.', 401)
    res.cookie(sessionCookie, await auth.account(user._id), { ...configCookie, maxAge: 8 * 3600000 }).json(userView(user))
  })
  app.post('/api/logout', async (req, res) => {
    const account = await session(req, true).catch(() => undefined)
    if (account) await store.revoke(account.jti, account.exp * 1000)
    res.clearCookie(sessionCookie, configCookie).status(204).end()
  })
  app.get('/api/me', async (req, res) => {
    const account = await session(req)
    const user = account && await store.getUser(account.sub)
    if (!user) throw new UserError('Sign in required.', 401)
    res.json(userView(user))
  })
  app.patch('/api/me', async (req, res) => {
    const account = await session(req)
    const { name } = z.object({ name: nameSchema }).parse(req.body)
    await store.updateName(account!.sub, name)
    res.json({ name })
  })
  app.get('/api/meetings', async (req, res) => res.json(await store.history((await session(req))!.sub)))
  app.post('/api/meetings', async (req, res) => {
    const account = (await session(req))!
    const options = z.object({
      title: z.string().trim().min(1).max(100), waiting: z.boolean().default(true),
      capacity: z.number().int().min(2).max(config.ROOM_CAPACITY).default(config.ROOM_CAPACITY),
    }).parse(req.body)
    const code = randomBytes(6).toString('hex')
    await store.addMeeting({ ...options, _id: code, owner: account.sub, createdAt: Date.now(), locked: false })
    res.status(201).json({ code, invite: config.APP_ORIGIN + '/join/' + code })
  })
  app.get('/api/meetings/:code', meetingLookups, async (req, res) => {
    const code = codeSchema.parse(req.params.code)
    const meeting = await store.getMeeting(code)
    if (!meeting || meeting.endedAt) throw new UserError('Meeting has ended or does not exist.', 404)
    res.json({ code, title: meeting.title, waiting: meeting.waiting, locked: meeting.locked })
  })
  app.post('/api/meetings/:code/ticket', mediaTickets, async (req, res) => {
    const code = codeSchema.parse(req.params.code)
    const { name } = z.object({ name: nameSchema }).parse(req.body)
    const [meeting, account] = await Promise.all([store.getMeeting(code), session(req, true).catch(() => undefined)])
    if (!meeting || meeting.endedAt) throw new UserError('Meeting has ended or does not exist.', 404)
    let id: string
    if (account) id = auth.participantId(account.sub, code)
    else {
      let guestId = await auth.verifyGuest(cookie(req.headers.cookie, guestCookie)).catch(() => undefined)
      if (!guestId) {
        guestId = randomUUID()
        res.cookie(guestCookie, await auth.guest(guestId), { ...configCookie, maxAge: 30 * 86400000 })
      }
      id = auth.participantId(guestId, code)
    }
    res.json({ ticket: await auth.ticket(id, code, name, account?.sub) })
  })
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Endpoint unavailable.' }))
  const web = resolve('dist/web')
  app.use(express.static(web, { index: false, maxAge: '1h' }))
  app.get(/^\/(?!socket\.io\/)/, (_req, res) => res.sendFile(resolve(web, 'index.html')))
}
app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (error instanceof ZodError) {
    res.status(400).json({ error: 'Check the provided values and try again.' })
  } else if (error instanceof UserError) {
    res.status(error.status).json({ error: error.message })
  } else if (error instanceof SyntaxError && 'status' in error && error.status === 400) {
    res.status(400).json({ error: 'Invalid request body.' })
  } else {
    console.error('Request failed', error instanceof Error ? error.name : 'unknown')
    res.status(500).json({ error: 'Request failed. Please try again.' })
  }
})
server.listen(config.PORT, config.HTTP_BIND_ADDRESS, () => console.info('RelayRTC ready', config.RELAY_MODE, config.PORT))
function stop() {
  rooms?.close()
  server.close(() => { void store.close().finally(() => process.exit(0)) })
  setTimeout(() => process.exit(1), 5000).unref()
}
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
