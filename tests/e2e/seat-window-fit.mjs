import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'electron-vite'
import { _electron } from 'playwright'
import { PNG } from 'pngjs'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const root = fileURLToPath(new URL('../../', import.meta.url))
const personalOnly = process.argv.includes('--personal-only')
const directory = await mkdtemp(join(tmpdir(), 'nagi-seat-window-fit-'))
const userData = join(directory, 'profile')
const bottom = 'position:absolute;bottom:0;'
const top = 'position:absolute;top:0;'
const fixture = createServer((_request, response) => {
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(`<!doctype html>
    <title>Seat window fixture</title><style>
    body{margin:0;background:#516871}
    b{display:block;width:64px;height:64px}
    #round{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);border-radius:50%;background:#fff}
    </style>
    <b style="${top}left:0;background:#dc2525"></b><b style="${top}right:0;background:#20a64b"></b>
    <b style="${bottom}left:0;background:#255bdc"></b><b style="${bottom}right:0;background:#f4bc1a"></b>
    <b id="round"></b>`)
})
let app, mcp
try {
  const policy = join(root, 'src/main/startup-policy.ts')
  const config = join(directory, 'electron.vite.config.mjs')
  await symlink(join(root, 'node_modules'), join(directory, 'node_modules'), 'dir')
  await writeFile(config, `
    import config from ${JSON.stringify(join(root, 'electron.vite.config.ts'))}
    config.main.plugins = [...(config.main.plugins ?? []), {
      name: 'seat-window-fixture-isolation',
      enforce: 'pre',
      transform(_source, id) {
        if (id !== ${JSON.stringify(policy)}) return
        return ${JSON.stringify(`export function macStartupPolicy() {
          return {directory: ${JSON.stringify(userData)}, port: 0, allowPrimary: true}
        }`)}
      }
    }]
    export default config
  `)
  await build({ root, configFile: config, build: { outDir: join(directory, 'out'), emptyOutDir: true }, logLevel: 'warn' })
  assert.ok((await readFile(join(directory, 'out/main/index.js'), 'utf8')).includes(JSON.stringify(userData)),
    'Fixture-only startup policy must be built before launching Electron')
  await writeFile(join(directory, 'package.json'), JSON.stringify({ name: 'nagi-seat-window-fit-fixture', main: 'out/main/index.js' }))
  await new Promise(resolve => fixture.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${fixture.address().port}`
  const env = { ...process.env, NAGI_DATA_DIR: userData, NAGI_MCP_PORT: '0', NAGI_DOWNLOADS_DIR: join(directory, 'downloads') }
  delete env.ELECTRON_RENDERER_URL
  delete env.NAGI_WOS_LOGIN_CONFIG
  app = await _electron.launch({
    args: [directory, '--background'],
    env
  })
  const manager = await app.firstWindow()
  for (let attempts = 0; ; attempts++) {
    try {
      const { url, pid } = JSON.parse(await readFile(join(userData, 'nagi-ready.json'), 'utf8'))
      assert.equal(pid, app.process().pid)
      const token = await readFile(join(userData, 'mcp.token'), 'utf8')
      mcp = new Client({ name: 'seat-window-fit-fixture', version: '1.0.0' })
      await mcp.connect(new StreamableHTTPClientTransport(new URL(url), {
        requestInit: { headers: { Authorization: 'Bearer ' + token } }
      }))
      break
    } catch (error) {
      if (error.code !== 'ENOENT' || attempts >= 80) throw error
      await delay(125)
    }
  }
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), userData)
  const managerHost = await app.browserWindow(manager)
  await managerHost.evaluate(window => window.showInactive())
  const call = async (name, args) => {
    const result = await mcp.callTool({ name, arguments: args })
    assert.equal(Boolean(result.isError), false, JSON.stringify(result.content))
    return JSON.parse(result.content[0].text)
  }
  for (const { id, viewport, constrained, side, platform = 'web' } of personalOnly ? [] : [
    { id: 'landscape', viewport: { width: 1920, height: 1080 }, side: 'right', platform: 'wos' },
    { id: 'portrait', viewport: { width: 720, height: 1280 }, side: 'left' },
    { id: 'small', viewport: { width: 1920, height: 1080 }, constrained: { width: 400, height: 360 }, side: 'center' }
  ]) {
    const reference = await managerHost.evaluate(window => window.getBounds())
    const { workArea, scaleFactor } = await app.evaluate(({ screen }, { constrained, reference }) => {
      globalThis.realMatch ??= screen.getDisplayMatching.bind(screen)
      screen.getDisplayMatching = rect => {
        const display = globalThis.realMatch(rect)
        return constrained ? { ...display, workArea: { ...display.workArea, ...constrained } } : display
      }
      const display = screen.getDisplayMatching(reference)
      return { workArea: display.workArea, scaleFactor: display.scaleFactor }
    }, { constrained, reference })
    await managerHost.evaluate((window, { workArea, side }) => {
      const current = window.getBounds()
      window.setPosition(side === 'left' ? workArea.x + workArea.width - current.width - 90 : workArea.x, workArea.y)
    }, { workArea, side })
    const overview = await managerHost.evaluate(window => window.getBounds())
    const available = availableSpace(workArea, overview, side)
    const slot = await call('start_slot', { profile_id: id, platform, viewport,
      ephemeral: true, url: origin + '/' + id })
    const open = async (name = id, slotId = slot.slot_id) => {
      const ready = manager.locator(`[data-slot="${name}"]`).getByRole('button', { name: '查看', exact: true })
      await ready.click()
      return waitSeatWindow(slotId)
    }
    const original = await open()
    const host = await app.browserWindow(original)
    const first = await checkPreview(original, host, viewport, available, side)
    assert.equal(await original.evaluate(() => window.devicePixelRatio), scaleFactor)
    await original.getByRole('button', { name: '按 100% 原尺寸显示', exact: true }).click()
    assert.deepEqual(await original.getByRole('region', { name: '只读页面画面' }).evaluate(node => ({
      width: node.scrollWidth, height: node.scrollHeight
    })), { width: Math.max(first.body.width, viewport.width), height: Math.max(first.body.height, viewport.height) })
    const takeover = original.getByRole('button', { name: '接管', exact: true })
    await takeover.click()
    await original.getByRole('dialog', { name: '确认接管' }).getByRole('button', { name: '确认接管', exact: true }).click()
    const returnControl = original.getByRole('button', { name: '交还', exact: true })
    await returnControl.waitFor()
    const mounted = await host.evaluate(async window => {
      const view = window.contentView.children.find(view => view.webContents !== window.webContents)
      return { bounds: view.getBounds(), viewport: await view.webContents.executeJavaScript('({width: innerWidth, height: innerHeight})') }
    })
    assert.deepEqual(mounted.viewport, viewport, `${id}: original web viewport remains unchanged`)
    assert.deepEqual(mounted.bounds, first.image, `${id}: native takeover keeps the same centered image`)
    const activeBorder = await original.locator('.browser-toolbar').evaluate(node => getComputedStyle(node).borderBottomColor)
    assert.equal(activeBorder, first.border)
    if (side === 'right') await managerHost.evaluate(window => window.hide())
    await returnControl.click()
    assert.deepEqual(await checkPreview(original, host, viewport, available, side), first)
    if (side === 'right') await managerHost.evaluate(window => window.showInactive())
    const closed = original.waitForEvent('close')
    await original.getByRole('button', { name: '关闭查看', exact: true }).click()
    await closed
    const reopened = await open()
    const reopenedHost = await app.browserWindow(reopened)
    const second = await checkPreview(reopened, reopenedHost, viewport, available, side)
    assert.deepEqual(second, first)
    if (side === 'right') {
      await reopenedHost.evaluate(window => window.setPosition(12, 52))
      await manager.evaluate(({ slot_id, page_id }) => window.nagi.openSeat(slot_id, page_id, false),
        { slot_id: slot.slot_id, page_id: slot.pages[0].page_id })
      assert.deepEqual(await checkPreview(reopened, reopenedHost, viewport, available, side), first)
      const other = await call('start_slot', { profile_id: 'parallel', platform: 'web', viewport,
        ephemeral: true, url: origin + '/parallel' })
      const third = await open('parallel', other.slot_id)
      assert.deepEqual(await checkPreview(third, await app.browserWindow(third), viewport, available, side), first)
      assert.equal(await reopenedHost.evaluate(window => window.isDestroyed()), false)
      await call('stop_slot', { slot_id: other.slot_id })
    }
    await call('stop_slot', { slot_id: slot.slot_id })
    console.log(JSON.stringify({ id, side, scaleFactor, workArea, overview, outer: first.bounds, viewport, page: first.body, native: first.native }))
  }
  const reference = await managerHost.evaluate(window => window.getBounds())
  const personalWorkArea = await app.evaluate(({ screen }, bounds) => {
    if (globalThis.realMatch) screen.getDisplayMatching = globalThis.realMatch
    return screen.getDisplayMatching(bounds).workArea
  }, reference)
  await managerHost.evaluate((window, area) => window.setPosition(area.x, area.y), personalWorkArea)
  const personalOverview = await managerHost.evaluate(window => window.getBounds())
  const personal = await manager.evaluate(origin => window.nagi.startPersonal(origin + '/personal'), origin)
  const personalTarget = { slot_id: personal.slot_id, page_id: personal.pages[0].page_id }
  await manager.waitForFunction(async ({ slot_id, page_id }) =>
    (await window.nagi.state()).slots.find(slot => slot.slot_id === slot_id)?.pages.find(page => page.page_id === page_id)?.ready,
    personalTarget, { polling: 100 })
  const openPersonal = () => manager.evaluate(({ slot_id, page_id }) => window.nagi.openSeat(slot_id, page_id, true), personalTarget)
  await openPersonal()
  const personalView = await waitSeatWindow(personal.slot_id)
  await personalView.getByRole('button', { name: '交还', exact: true }).waitFor()
  const personalHost = await app.browserWindow(personalView)
  await personalHost.evaluate(window => window.setBounds({ x: 110, y: 145, width: 950, height: 700 }))
  const personalBounds = await personalHost.evaluate(window => window.getBounds())
  await openPersonal()
  assert.deepEqual(await personalHost.evaluate(window => window.getBounds()), personalBounds)
  assert.equal(await personalView.evaluate(async () => (await window.nagi.state()).takeover.viewport_mode), 'adaptive')
  await personalView.getByRole('button', { name: '交还', exact: true }).click()
  await personalView.getByRole('button', { name: '接管', exact: true }).waitFor()
  await manager.evaluate(({ slot_id, page_id }) => window.nagi.openSeat(slot_id, page_id, false), personalTarget)
  const area = availableSpace(personalWorkArea, personalOverview, 'right')
  assert.deepEqual(await personalHost.evaluate(window => window.getBounds()), area)
  await personalView.getByRole('button', { name: '接管', exact: true }).click()
  await personalView.getByRole('dialog', { name: '确认接管' }).getByRole('button', { name: '确认接管', exact: true }).click()
  await personalView.getByRole('button', { name: '交还', exact: true }).waitFor()
  const personalLayout = await personalHost.evaluate(async window => {
    const view = window.contentView.children.find(view => view.webContents !== window.webContents)
    const bounds = view.getBounds()
    let viewport
    for (let attempt = 0; attempt < 40; attempt++) {
      viewport = await view.webContents.executeJavaScript('({width: innerWidth, height: innerHeight})')
      if (viewport.width === bounds.width && viewport.height === bounds.height) break
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    return { bounds, content: window.getContentBounds(), viewport }
  })
  const adaptive = { width: personalLayout.content.width - 8, height: personalLayout.content.height - 94 }
  assert.deepEqual(personalLayout.bounds, { x: 4, y: 90, ...adaptive })
  const domReflow = personalLayout.viewport.width === adaptive.width && personalLayout.viewport.height === adaptive.height
  await personalView.getByRole('button', { name: '交还', exact: true }).click()
  await personalView.getByRole('button', { name: '接管', exact: true }).waitFor()
  assert.deepEqual(await personalHost.evaluate(window => window.getBounds()), area)
  const closed = personalView.waitForEvent('close')
  await personalView.getByRole('button', { name: '关闭查看', exact: true }).click()
  await closed
  console.log(JSON.stringify({ id: 'personal', mode: 'adaptive', retained: personalBounds, attached: area,
    nativeContentSize: adaptive, domViewport: personalLayout.viewport, domReflow: domReflow ? 'observed' : 'unverified' }))
  if (personalOnly) assert.deepEqual(personalLayout.viewport, adaptive, 'independent personal DOM reflow diagnostic')
} finally {
  try {
    try { await mcp?.close() } finally { await app?.close() }
  } finally {
    fixture.closeAllConnections()
    await new Promise(resolve => fixture.close(resolve))
    await rm(directory, { recursive: true, force: true })
  }
}

function availableSpace(workArea, overview, side) {
  if (side === 'center') return workArea
  if (side === 'right') {
    const x = overview.x + overview.width
    return { ...workArea, x, width: workArea.x + workArea.width - x }
  }
  return { ...workArea, width: overview.x - workArea.x }
}

async function checkPreview(view, host, viewport, workArea, side) {
  const picture = view.getByRole('region', { name: '只读页面画面' })
  try {
    await picture.getByRole('img').waitFor({ timeout: 15_000 })
  } catch (cause) {
    const desktop = await host.evaluate(window => ({ visible: window.isVisible(), bounds: window.getBounds() }))
    const renderer = await view.evaluate(async () => ({ context: await window.nagi?.context(), text: document.body.innerText }))
    throw new Error(`Viewing frame was unavailable: ${JSON.stringify({ desktop, renderer })}`, { cause })
  }
  const { bounds, content } = await host.evaluate(window => ({ bounds: window.getBounds(), content: window.getContentBounds() }))
  const native = { width: bounds.width - content.width, height: bounds.height - content.height }
  const layout = await picture.evaluate(node => {
    const image = node.querySelector('img')
    const { x, y, width, height } = node.getBoundingClientRect()
    return {
      body: { x, y, width, height },
      scroll: [node.scrollWidth, node.scrollHeight],
      source: { width: image.naturalWidth, height: image.naturalHeight },
      border: getComputedStyle(document.querySelector('.browser-toolbar')).borderBottomColor,
      background: getComputedStyle(node.parentElement).backgroundColor,
      chromeBackground: getComputedStyle(document.querySelector('.browser-toolbar')).backgroundColor,
      fit: getComputedStyle(image).objectFit
    }
  })
  const { body, scroll, source, border, background, chromeBackground, fit } = layout
  const scale = Math.min(1, body.width / viewport.width, body.height / viewport.height)
  const width = Math.round(viewport.width * scale)
  const height = Math.round(viewport.height * scale)
  const marginX = Math.floor((body.width - width) / 2)
  const marginY = Math.floor((body.height - height) / 2)
  const image = { x: body.x + marginX, y: body.y + marginY, width, height }
  assert.deepEqual(source, viewport)
  assert.deepEqual(body, { x: 4, y: 90, width: content.width - 8, height: content.height - 94 })
  assert.equal(background, chromeBackground)
  assert.deepEqual(scroll, [body.width, body.height])
  const placement = JSON.stringify({ side, bounds, workArea })
  assert.ok(bounds.x >= workArea.x && bounds.x + bounds.width <= workArea.x + workArea.width, placement)
  assert.ok(bounds.y >= workArea.y && bounds.y + bounds.height <= workArea.y + workArea.height, placement)
  if (side !== 'center') {
    assert.deepEqual(bounds, workArea, 'the side window reaches both macOS work-area edges')
    assert.equal(fit, 'scale-down')
  } else {
    assert.equal(body.width, width)
    assert.equal(body.height, height)
  }
  const png = PNG.sync.read(await picture.screenshot({ scale: 'css' }))
  const rgb = (x, y) => [...png.data.subarray((y * png.width + x) * 4, (y * png.width + x) * 4 + 3)]
  const sameColor = (first, second) => first.every((channel, axis) => Math.abs(channel - second[axis]) <= 3)
  const left = marginX + 2
  const right = marginX + width - 3
  const top = marginY + 2
  const bottom = marginY + height - 3
  const corners = [[left, top, 2, 2], [right, top, -2, 2],
    [left, bottom, 2, -2], [right, bottom, -2, -2]]
  const expectedColors = [
    ([r, g, b]) => r > g + 35 && r > b + 35,
    ([r, g, b]) => g > r + 35 && g > b + 35,
    ([r, g, b]) => b > r + 35 && b > g + 35,
    ([r, g, b]) => r > b + 40 && g > b + 40
  ]
  for (const [index, [x, y, dx, dy]] of corners.entries()) {
    const edge = rgb(x, y)
    assert.ok(sameColor(edge, rgb(x + dx, y + dy)), 'corner marker reaches the frame edge')
    assert.ok(expectedColors[index](edge), `corner has the expected fixture color after display conversion: ${edge}`)
  }
  const center = [Math.floor(png.width / 2), Math.floor(png.height / 2)]
  const whiteCenter = rgb(...center)
  const white = color => color.every((channel, axis) => channel >= whiteCenter[axis] - 12)
  const diameter = [Array.from({ length: width }, (_, x) => rgb(marginX + x, center[1])),
    Array.from({ length: height }, (_, y) => rgb(center[0], marginY + y))].map(line => line.filter(white).length)
  assert.ok(diameter.every(size => Math.abs(size - 64 * scale) <= 2) && Math.abs(diameter[0] - diameter[1]) <= 1,
    `circle remains round at scale ${scale}: ${diameter}`)
  if (marginX > 4) assert.ok(sameColor(rgb(1, center[1]), rgb(png.width - 2, center[1])), 'equal background at both sides')
  if (marginY > 4) assert.ok(sameColor(rgb(center[0], 1), rgb(center[0], png.height - 2)), 'equal background above and below')
  return { body, image, native, border, bounds }
}

async function waitSeatWindow(slotId) {
  for (let attempt = 0; attempt < 150; attempt++) {
    for (const candidate of app.windows()) {
      const context = await candidate.evaluate(() => window.nagi?.context()).catch(() => null)
      if (context?.slotId === slotId && !context.popover) return candidate
    }
    await delay(100)
  }
  throw new Error(`No native seat window appeared for ${slotId}`)
}
