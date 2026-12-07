import assert from 'node:assert/strict'
import { uiScaleFor } from '../../src/main/ui-scale.ts'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright')
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const page = await browser.newPage({ locale: 'ru-RU', viewport: { width: 1280, height: 800 } })
const frames = () =>
  page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  )
const tap = async (id, button) => {
  for (const pressed of [true, false]) {
    await page.evaluate(
      ([name, index, down]) => {
        window.pad.id = name
        window.pad.buttons[index] = { pressed: down, value: Number(down) }
      },
      [id, button, pressed]
    )
    await frames()
  }
}
async function checkRow(header, shoulders, triggers) {
  const keys = page.locator('.hints .hint__key')
  assert.deepEqual(await page.locator(header + ' .hint__key:visible').allTextContents(), shoulders)
  const labels = await keys.allTextContents()
  assert.ok(shoulders.every((key) => !labels.includes(key)))
  const pair = page
    .locator('.hints > span')
    .filter({ has: page.locator('.hint__key', { hasText: triggers[0] }) })
  assert.deepEqual(await pair.locator('.hint__key').allTextContents(), triggers)
  const layout = await page.locator('.hints').evaluate((bar) => {
    const items = [...bar.children]
      .filter((item) => item.offsetWidth)
      .map((item) => item.getBoundingClientRect())
    return {
      rows: new Set(items.map((box) => box.top)).size,
      fits:
        items.every(
          (box, i) =>
            box.left >= 0 && box.right <= innerWidth && (!i || items[i - 1].right <= box.left)
        ) && [...bar.children].every((item) => item.scrollWidth <= item.clientWidth + 1)
    }
  })
  assert.deepEqual(
    layout,
    { rows: 1, fits: true },
    JSON.stringify({ header, labels, layout, viewport: page.viewportSize() })
  )
}
try {
  await page.addInitScript(() => {
    window.pad = {
      id: 'Steam Virtual Gamepad',
      index: 0,
      connected: true,
      mapping: 'standard',
      axes: [0, 0, 0, 0],
      buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 }))
    }
    Object.defineProperty(navigator, 'getGamepads', { value: () => [window.pad] })
    let bridge
    Object.defineProperty(window, 'rommix', {
      get: () => bridge,
      set: (value) => {
        bridge = value
        const status = value.updates.status
        value.updates.status = async () => ({ ...(await status()), buildCommit: 'abcdef0' })
      }
    })
  })
  await page.goto(process.env.PREVIEW_URL ?? 'http://127.0.0.1:5273/')
  await page.locator('[data-route=systems]').click()
  await page.locator('[data-system]').first().click()
  const game = page.locator('.library-screen [data-rom]').first()
  await game.waitFor()
  await page.evaluate(() => rommix.system.updateSettings({ uiScale: 1 }))
  await page.evaluate(() => document.fonts.ready)
  // Electron zoom changes the effective viewport. The demo's CSS zoom is disabled above.
  for (const [width, height] of [
    [1280, 800],
    [1920, 1080],
    [3840, 2160]
  ]) {
    for (const choice of [0, 1, 1.25, 1.5, 2]) {
      const factor = uiScaleFor(height, choice)
      const viewport = { width: Math.floor(width / factor), height: Math.floor(height / factor) }
      await page.setViewportSize(viewport)
      await page.keyboard.press('ArrowRight')
      await frames()
      await checkRow('.platform-carousel', ['Shift+Tab', 'Tab'], ['PgUp', 'PgDn'])
      await tap('DualSense Wireless Controller', 14)
      await checkRow('.platform-carousel', ['L1', 'R1'], ['L2', 'R2'])
      await tap('Steam Virtual Gamepad', 15)
      await checkRow('.platform-carousel', ['LB', 'RB'], ['LT', 'RT'])
      if (viewport.width >= 1280) assert.ok(await page.locator('.hints__version').isVisible())
    }
  }
  // A long focused action must not push Menu onto a second line at 200%.
  await page.setViewportSize({ width: 640, height: 400 })
  await page.locator('[data-platform-slot=previous]').hover()
  await frames()
  await checkRow('.platform-carousel', ['LB', 'RB'], ['LT', 'RT'])
  await page.setViewportSize({ width: 1280, height: 800 })
  await game.click()
  await page.locator('.game-screen .hints').waitFor()
  await tap('DualSense Wireless Controller', 15)
  await checkRow('.game-navigation', ['L1', 'R1'], ['L2', 'R2'])
  console.log('PASS one-line platform and game hints, paired triggers and visible header shortcuts')
} finally {
  await browser.close()
}
