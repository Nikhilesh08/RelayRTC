import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'

const origin = process.env.RELAY_TEST_ORIGIN ?? 'http://localhost:3000'
const headers = { Origin: origin }
const password = 'a reliable test password'
async function account(context: BrowserContext) {
  const email = randomUUID() + '@relayrtc.test'
  const response = await context.request.post('/api/register', {
    headers, data: { name: 'Sam Patel', email, password },
  })
  expect(response.status()).toBe(201)
  return email
}
async function create(context: BrowserContext, waiting: boolean, capacity = 10) {
  const result = await context.request.post('/api/meetings', {
    headers, data: { title: 'Project sync', waiting, capacity },
  })
  expect(result.status()).toBe(201)
  return (await result.json()).code as string
}
async function join(page: Page, code: string, name: string, camera = true) {
  await page.goto('/join/' + code)
  await page.getByLabel('Display name').fill(name)
  if (camera) {
    await page.getByRole('button', { name: 'Turn camera on' }).click()
    await expect(page.getByLabel('Camera preview').locator('video')).toBeVisible()
    await page.getByRole('button', { name: 'Turn microphone on' }).click()
  }
  await page.getByRole('button', { name: 'Join meeting' }).click()
}
function decoded(page: Page, name: string) {
  return decodedVideo(page.getByRole('article', { name, exact: true }).locator('video'))
}
async function decodedVideo(video: Locator) {
  await expect.poll(async () => video.evaluate(element => {
    const media = element as HTMLVideoElement
    return media.videoWidth > 0 && media.currentTime > 0 ? media.getVideoPlaybackQuality().totalVideoFrames : 0
  }).catch(() => 0)).toBeGreaterThan(0)
  return video.evaluate(element => (element as HTMLVideoElement).getVideoPlaybackQuality().totalVideoFrames)
}
async function audioFlows(page: Page, count: number) {
  await expect.poll(() => page.locator('audio[data-media]').evaluateAll(elements =>
    elements.filter(element => (element as HTMLAudioElement).currentTime > 0).length)).toBe(count)
}

test('account, meeting validation, isolated roster and logout', async ({ browser }) => {
  const context = await browser.newContext({ baseURL: origin })
  const outsider = await browser.newContext({ baseURL: origin })
  try {
    const email = await account(context)
    expect((await outsider.request.post('/api/login', { headers, data: { email, password: 'wrong password' } })).status()).toBe(401)
    expect((await outsider.request.post('/api/meetings', { headers, data: { title: 'Unauthorized' } })).status()).toBe(401)
    expect((await outsider.request.get('/api/meetings/ffffffffffff')).status()).toBe(404)
    const code = await create(context, false)
    const otherCode = await create(context, false)
    const first = await context.newPage()
    const second = await context.newPage()
    await join(first, code, 'First room', false)
    await join(second, otherCode, 'Second room', false)
    await expect(first.getByRole('article', { name: 'First room', exact: true })).toBeVisible()
    await expect(second.getByRole('article', { name: 'Second room', exact: true })).toBeVisible()
    await expect(first.getByRole('article', { name: 'Second room', exact: true })).toHaveCount(0)
    const cookie = (await context.cookies()).find(value => value.name === 'relay_session')!
    expect((await context.request.post('/api/logout', { headers, data: {} })).status()).toBe(204)
    await outsider.addCookies([cookie])
    expect((await outsider.request.get('/api/me')).status()).toBe(401)
  } finally { await Promise.all([context.close(), outsider.close()]) }
})

test('three browsers decode live media and host controls forwarding', async ({ browser }, info) => {
  const start = Date.now()
  const contexts = await Promise.all(Array.from({ length: 3 }, () => browser.newContext({ baseURL: origin })))
  const [host, guest, late] = await Promise.all(contexts.map(context => context.newPage()))
  try {
    await late.addInitScript(() => {
      const NativeWebSocket = window.WebSocket
      window.WebSocket = class extends NativeWebSocket {
        constructor(url: string | URL, protocols?: string | string[]) {
          super(url, protocols)
          if (new URL(url, window.location.href).pathname === '/socket.io/') {
            window.addEventListener('relay-test-drop-signaling', () => this.close(), { once: true })
          }
        }
      }
    })
    await guest.addInitScript(() => {
      navigator.mediaDevices.getDisplayMedia = async () => {
        const canvas = document.createElement('canvas')
        canvas.width = 640; canvas.height = 360
        const context = canvas.getContext('2d')!
        const stream = canvas.captureStream(12)
        function draw(time: number) {
          if (stream.getVideoTracks()[0]?.readyState === 'ended') return
          context.fillStyle = Math.floor(time / 250) % 2 ? '#315b48' : '#a7c4a0'
          context.fillRect(0, 0, canvas.width, canvas.height)
          requestAnimationFrame(draw)
        }
        requestAnimationFrame(draw)
        return stream
      }
    })
    await account(contexts[0])
    await host.goto('/meetings')
    await expect(host.getByRole('heading', { name: 'Meetings', exact: true })).toBeVisible()
    await host.screenshot({ path: info.outputPath('meetings-dashboard.png') })
    const code = await create(contexts[0], true)
    await join(host, code, 'Sam Patel')
    await expect(host.getByRole('article', { name: 'Sam Patel', exact: true })).toBeVisible()
    await guest.goto('/join/' + code)
    await expect(guest.getByLabel('Camera preview')).toBeVisible()
    await guest.screenshot({ path: info.outputPath('meeting-prejoin.png') })
    await join(guest, code, 'Jordan Lee')
    await expect(guest.getByRole('heading', { name: 'Waiting for the host' })).toBeVisible()
    await host.getByRole('button', { name: 'Participants', exact: true }).click()
    await host.getByRole('button', { name: 'Admit Jordan Lee' }).click()
    await Promise.all([
      decoded(host, 'Jordan Lee'), decoded(guest, 'Sam Patel'),
      audioFlows(host, 1), audioFlows(guest, 1),
    ])
    await join(late, code, 'Avery Shah')
    await host.getByRole('button', { name: 'Admit Avery Shah' }).click()
    const frames = await Promise.all([
      decoded(host, 'Jordan Lee'), decoded(host, 'Avery Shah'),
      decoded(guest, 'Sam Patel'), decoded(guest, 'Avery Shah'),
      decoded(late, 'Sam Patel'), decoded(late, 'Jordan Lee'),
    ])
    await Promise.all([audioFlows(host, 2), audioFlows(guest, 2), audioFlows(late, 2)])
    await info.attach('three-browser-media.json', {
      body: JSON.stringify({ participants: 3, frames, durationMs: Date.now() - start, directedAudioStreams: 6 }),
      contentType: 'application/json',
    })
    await guest.getByRole('button', { name: 'Share screen' }).click()
    await decodedVideo(host.locator('.screen-tile video'))
    await expect(host.locator('.screen-tile')).toContainText('Jordan Lee')
    await host.screenshot({ path: info.outputPath('meeting-screen-share.png') })
    await guest.getByRole('button', { name: 'Stop screen sharing' }).click()
    await expect(host.locator('.screen-tile')).toHaveCount(0)
    await host.getByRole('button', { name: 'Mute all participants' }).click()
    await expect(guest.getByRole('button', { name: 'Unmute microphone' })).toBeEnabled()
    await expect(host.locator('audio[data-media]')).toHaveCount(0)
    const restrictMic = host.getByLabel('Prevent self-unmute')
    await restrictMic.click()
    await expect(restrictMic).toBeChecked()
    await expect(guest.getByRole('button', { name: 'Unmute microphone' })).toBeDisabled()
    await restrictMic.click()
    await expect(restrictMic).not.toBeChecked()
    await guest.getByRole('button', { name: 'Unmute microphone' }).click()
    await audioFlows(host, 1)
    await host.getByRole('button', { name: 'Connection diagnostics', exact: true }).click()
    await expect(host.getByRole('heading', { name: 'Room totals' })).toBeVisible()
    await host.getByRole('button', { name: 'Close panel' }).click()
    await host.screenshot({ path: info.outputPath('meeting-desktop.png') })
    await guest.setViewportSize({ width: 390, height: 844 })
    await guest.screenshot({ path: info.outputPath('meeting-mobile.png') })
    expect(await guest.evaluate(() => document.body.scrollWidth)).toBeLessThanOrEqual(390)
    await host.getByRole('button', { name: 'Participants', exact: true }).click()
    await host.getByLabel('Moderate Jordan Lee').click()
    await host.getByRole('button', { name: 'Make co-host' }).click()
    await expect(host.getByText('Co-host', { exact: true })).toBeVisible()
    await host.getByRole('button', { name: 'Transfer host', exact: true }).click()
    await host.getByRole('dialog').getByRole('button', { name: 'Transfer host' }).click()
    await expect(guest.getByRole('button', { name: 'End meeting', exact: true })).toBeVisible()
    await late.context().setOffline(true)
    await late.evaluate(() => window.dispatchEvent(new Event('relay-test-drop-signaling')))
    await expect(late.getByRole('alert')).toContainText(/Connection lost|Unable to connect/)
    await late.context().setOffline(false)
    await decoded(late, 'Sam Patel')
    await guest.getByRole('button', { name: 'Participants', exact: true }).click()
    await guest.getByLabel('Moderate Avery Shah').click()
    await guest.getByRole('button', { name: 'Remove participant', exact: true }).click()
    await guest.getByRole('dialog').getByRole('button', { name: 'Remove participant', exact: true }).click()
    await expect(late.getByText('The host removed you from the meeting.')).toBeVisible()
    await guest.getByRole('button', { name: 'End meeting', exact: true }).click()
    await guest.getByRole('button', { name: 'End for everyone' }).click()
    await expect(host.getByText('The host ended the meeting.')).toBeVisible()
  } finally { await Promise.all(contexts.map(context => context.close())) }
})

const loadCount = Number(process.env.RELAY_LOAD_COUNT ?? '0')
const publisherCount = Number(process.env.RELAY_LOAD_PUBLISHERS ?? loadCount)
test('controlled media capacity run', async ({ browser }, info) => {
  test.skip(!loadCount, 'Set RELAY_LOAD_COUNT to run controlled browser load.')
  expect(publisherCount).toBeGreaterThan(0)
  expect(publisherCount).toBeLessThanOrEqual(loadCount)
  test.setTimeout(240000)
  const contexts: BrowserContext[] = []
  const pages: Page[] = []
  const start = Date.now()
  const joinTimesMs: number[] = []
  try {
    for (let index = 0; index < loadCount; index++) {
      const context = await browser.newContext({ baseURL: origin, viewport: { width: 960, height: 720 } })
      contexts.push(context)
      pages.push(await context.newPage())
    }
    await account(contexts[0])
    const code = await create(contexts[0], false, loadCount)
    await join(pages[0], code, 'Load host')
    await expect(pages[0].getByRole('article', { name: 'Load host', exact: true })).toBeVisible()
    for (let index = 1; index < loadCount; index++) {
      const beforeJoin = Date.now()
      await join(pages[index], code, 'Load guest ' + index, index < publisherCount)
      await decoded(pages[index], 'Load host')
      joinTimesMs.push(Date.now() - beforeJoin)
    }
    await pages[0].getByRole('button', { name: 'Connection diagnostics', exact: true }).click()
    await expect(pages[0].getByText('participants', { exact: true })).toBeVisible()
    await expect.poll(() => pages[0].locator('dt').filter({ hasText: /^participants$/ }).locator('..').locator('dd').textContent()).toBe(String(loadCount))
    const diagnostics = pages[0].locator('.diagnostics dl')
    await expect.poll(() => diagnostics.locator('dt').filter({ hasText: /^producers$/ }).locator('..').locator('dd').textContent()).toBe(String(2 * publisherCount))
    const receiveBitrate = diagnostics.locator('dt').filter({ hasText: /^Download$/ }).locator('..').locator('dd')
    await expect.poll(async () => Number.parseInt(await receiveBitrate.textContent() ?? '', 10)).toBeGreaterThan(0)
    const metrics = await diagnostics.locator('dt').evaluateAll(entries =>
      Object.fromEntries(entries.map(term => [term.textContent, term.nextElementSibling?.textContent])))
    const evidence = { browsers: loadCount, publishers: publisherCount, metrics, joinTimesMs, durationMs: Date.now() - start }
    console.info('RELAY_LOAD', JSON.stringify(evidence))
    await info.attach('capacity.json', { body: JSON.stringify(evidence), contentType: 'application/json' })
    await Promise.all(contexts.slice(1).map(context => context.close()))
    await expect.poll(() => diagnostics.locator('dt').filter({ hasText: /^participants$/ }).locator('..').locator('dd').textContent()).toBe('1')
    await expect.poll(() => diagnostics.locator('dt').filter({ hasText: /^consumers$/ }).locator('..').locator('dd').textContent()).toBe('0')
  } finally { await Promise.all(contexts.map(context => context.close())) }
})
