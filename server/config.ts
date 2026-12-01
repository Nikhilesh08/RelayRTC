import { z } from 'zod'
const integer = (min: number, max: number, fallback: number) => z.coerce.number().int().min(min).max(max).default(fallback)
const schema = z.object({
  PORT: integer(1, 65535, 3000),
  HTTP_BIND_ADDRESS: z.string().min(1).default('0.0.0.0'),
  APP_ORIGIN: z.url().default('http://localhost:3000'),
  JWT_SECRET: z.string().min(32),
  MONGODB_URI: z.string().optional(),
  RELAY_MODE: z.enum(['all', 'api', 'sfu']).default('all'),
  SFU_URL: z.url().optional(),
  SFU_CA_BASE64: z.string().optional(),
  SFU_PROXY_SECRET: z.string().min(32).optional(),
  MEDIA_IP: z.string().default('127.0.0.1'),
  MEDIA_ANNOUNCED_ADDRESS: z.string().optional(),
  MEDIA_PORT: integer(1024, 65530, 41000),
  MEDIA_WORKERS: integer(1, 8, 2),
  ROOM_CAPACITY: integer(2, 50, 10),
  MAX_ROOMS: integer(1, 100, 20),
  MAX_PEERS: integer(2, 500, 60),
  MAX_VIDEO_SUBSCRIPTIONS: integer(2, 12, 9),
  TURN_URL: z.string().optional(),
  TURN_SECRET: z.string().min(24).optional(),
  TRUST_PROXY: integer(0, 3, 0),
  HOST_GRACE_MS: integer(1000, 300000, 30000),
  NODE_ENV: z.string().optional(),
})
export type Config = z.infer<typeof schema>
export function loadConfig(env = process.env) {
  const config = schema.parse(env)
  if (config.NODE_ENV === 'production' && !config.MONGODB_URI) throw new Error('MONGODB_URI required in production')
  if (config.NODE_ENV === 'production' && new URL(config.APP_ORIGIN).protocol !== 'https:') throw new Error('APP_ORIGIN requires HTTPS in production')
  if (config.RELAY_MODE === 'api' && (!config.SFU_URL?.startsWith('https:') || !config.SFU_PROXY_SECRET)) {
    throw new Error('API mode needs an HTTPS SFU_URL and SFU_PROXY_SECRET')
  }
  if (config.RELAY_MODE === 'sfu' && !config.SFU_PROXY_SECRET) throw new Error('SFU mode needs SFU_PROXY_SECRET')
  if (Boolean(config.TURN_URL) !== Boolean(config.TURN_SECRET)) throw new Error('Set TURN_URL and TURN_SECRET together')
  return config
}
