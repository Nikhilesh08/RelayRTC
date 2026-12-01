import { defineConfig } from '@playwright/test'
import { existsSync } from 'node:fs'

const localOrigin = 'http://localhost:3000'
const origin = process.env.RELAY_TEST_ORIGIN ?? localOrigin
export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.pw.ts',
  fullyParallel: false,
  workers: 1,
  timeout: 150000,
  expect: { timeout: 15000 },
  use: {
    baseURL: origin,
    trace: 'retain-on-failure',
    launchOptions: {
      executablePath: process.env.CHROMIUM_PATH || (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined),
      args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
    },
  },
  webServer: origin === localOrigin ? {
    command: 'npm start',
    url: origin + '/api/health',
    env: {
      PORT: '3000', APP_ORIGIN: origin, NODE_ENV: 'test',
      JWT_SECRET: 'browser-tests-only-7b0a55f5ac0e4e86',
      MEDIA_WORKERS: '1', ROOM_CAPACITY: '50', HOST_GRACE_MS: '3000',
    },
    timeout: 30000,
  } : undefined,
})
