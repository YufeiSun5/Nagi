import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
import { copyFile, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { _electron } from 'playwright'
import { PNG } from 'pngjs'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { startFixture } from './fixture.mjs'
import { exercisePageState } from './page-state.mjs'

const desktopRefinements = process.argv.includes('--desktop-refinements')
const vertical = desktopRefinements || process.argv.includes('--vertical')
const pageStateOnly = process.argv.includes('--page-state')
const sharedControlOnly = process.argv.includes('--shared-control')
const hdViewOnly = process.argv.includes('--hd-view')
const legacy = process.argv.includes('--legacy-diagnostic')
const packaged = process.env.NAGI_TEST_EXECUTABLE
const userData = await mkdtemp(join(tmpdir(), 'nagi-e2e-'))
const loginConfig = join(userData, 'wos-login.json')
const evidence = resolve(process.env.NAGI_TEST_EVIDENCE || (legacy ? 'test-results/wos-diagnostic-legacy' :
  vertical ? 'test-results/vertical' : hdViewOnly ? 'test-results/hd-view-release' :
    sharedControlOnly ? 'test-results/shared-control' : 'test-results/app'))
await mkdir(evidence, { recursive: true })
await rm(join(evidence, 'failure.png'), { force: true })
await rm(join(evidence, 'nagi-errors.log'), { force: true })
const packagedResources = process.platform === 'darwin' ? '../../Resources' : '../resources'
const builtCode = packaged ? resolve(packaged, packagedResources, 'app.asar') : resolve('out/main/index.js')
const buildSha256 = createHash('sha256').update(await readFile(builtCode)).digest('hex')
const fixture = await startFixture()
let app, appProcess, manager, mcp
const checks = []
const mark = (name, data = {}) => {
  checks.push({ name, ...data })
  console.log('PASS', name)
}
const front = () => execFileSync('/usr/bin/lsappinfo', ['front'], { encoding: 'utf8' }).trim()
async function eventually(read, predicate, label) {
  let last
  for (let attempt = 0; attempt < 80; attempt++) {
    last = await read()
    if (predicate(last)) return last
    await delay(125)
  }
  throw new Error(label + ' did not become ready: ' + JSON.stringify(last)?.slice(0, 700))
}

async function takeOverFromOverview(card) {
  if (legacy) {
    await card.getByRole('button', { name: '人工接管', exact: true }).click()
    return manager
  }
  const before = app.windows().length
  await card.getByRole('button', { name: '接管', exact: true }).click()
  const confirmation = manager.getByRole('dialog', { name: '确认接管' })
  await confirmation.waitFor()
  assert.equal(app.windows().length, before)
  await confirmation.getByRole('button', { name: '取消', exact: true }).click()
  await confirmation.waitFor({ state: 'hidden' })
  await card.getByRole('button', { name: '接管', exact: true }).click()
  const opened = app.waitForEvent('window')
  await confirmation.getByRole('button', { name: '确认接管', exact: true }).click()
  return opened
}

async function invokeAddressMenu(view) {
  // Invoke the selected native item without moving the developer's mouse to a system menu.
  await app.evaluate(({ Menu }) => {
    const build = Menu.buildFromTemplate
    Menu.buildFromTemplate = (template) => {
      if (template[0]?.label !== '复制网址') return build.call(Menu, template)
      Menu.buildFromTemplate = build
      if (template.map(item => item.label).join('|') !== '复制网址|修改网址…') throw Error('Unexpected native address menu')
      return { popup: ({ callback }) => { template[1].click(); callback() } }
    }
  })
  await view.getByLabel('当前网址', { exact: true }).click({ button: 'right' })
}

async function launch() {
  const env = { ...process.env, NAGI_DATA_DIR: userData, NAGI_MCP_PORT: '0', NAGI_FIXTURE_ORIGIN: fixture.origin }
  if (process.argv.includes('--help-prompt')) env.CODEX_HOME = join(userData, 'empty-codex')
  if (process.argv.includes('--help-prompt') && process.argv.includes('--default-ports')) delete env.NAGI_MCP_PORT
  if (hdViewOnly && process.platform === 'darwin') {
    env.CFFIXED_USER_HOME = join(userData, 'home')
    await mkdir(env.CFFIXED_USER_HOME)
  }
  env.NAGI_DOWNLOADS_DIR = join(userData, 'downloads')
  delete env.NAGI_WOS_LOGIN_CONFIG
  app = await _electron.launch({
    args: [...(packaged ? [] : [resolve('.')]), '--background', ...(process.argv.includes('--seat-surface') ? ['--force-device-scale-factor=1.25'] : [])], executablePath: packaged || undefined,
    env
  })
  appProcess = app.process()
  manager = await app.firstWindow()
  manager.on('pageerror', (error) => console.error('Manager error:', error))
  const ready = await eventually(async () => readFile(join(userData, 'nagi-ready.json'), 'utf8').then(JSON.parse).catch(() => null),
    Boolean, 'Nagi')
  const token = await readFile(join(userData, 'mcp.token'), 'utf8')
  mcp = new Client({ name: 'nagi-blackbox-tests', version: '1.0.0' })
  await mcp.connect(new StreamableHTTPClientTransport(new URL(ready.url), {
    requestInit: { headers: { Authorization: 'Bearer ' + token } }
  }))
  assert.equal((await fetch(ready.url, { method: 'POST' })).status, 401)
  assert.equal((await fetch(ready.url, { method: 'POST', headers: { Origin: 'https://untrusted.invalid' } })).status, 403)
  return ready
}

async function call(name, args = {}, expected) {
  const value = await mcp.callTool({ name, arguments: args })
  const body = JSON.parse(value.content[0].text)
  if (expected) {
    assert.equal(value.isError, true, name + ' should be rejected')
    assert.equal(body.code, expected)
  } else assert.notEqual(value.isError, true, name + ': ' + JSON.stringify(body))
  return { body, value }
}

async function closeMcp() {
  if (!mcp) return
  await Promise.race([mcp.close(), delay(1000)])
}
async function closeApp() {
  if (!appProcess) return
  const child = appProcess
  const exited = new Promise((resolve) => child.once('exit', resolve))
  if (child.exitCode === null && child.signalCode === null) {
    void app.evaluate(({ app }) => { setTimeout(() => app.quit(), 0) }).catch(() => undefined)
    if (!await Promise.race([exited.then(() => true), delay(28000, null, { ref: false }).then(() => false)])) {
      child.kill('SIGKILL')
      await exited
      throw new Error('Nagi did not shut down gracefully.')
    }
  }
}

const waitData = (tool, args, predicate, name) =>
  eventually(async () => (await call(tool, args)).body, predicate, name)
const inspectText = async (where, selector) => (await call('inspect_page', { ...where, selector })).body.document?.text
const checkStorage = (where, account) => waitData('inspect_page', { ...where, selector: '#storage' },
  (result) => result.document?.text === 'display_account=' + account + ('|' + account).repeat(4), 'profile storage ' + account)
const rgb = (png, x, y) => {
  const index = (y * png.width + x) * 4
  return [...png.data.slice(index, index + 3)]
}
const state = async () => (await call('list_slots')).body
const target = (slot) => ({ slot_id: slot.slot_id, page_id: slot.pages[0].page_id })
const readySlot = (id, account) => eventually(async () => (await state()).slots.find((item) => item.slot_id === id),
  (item) => item?.pages[0]?.ready && (account === undefined || item.actual_account === account), 'slot')
const click = (where, selector) => call('click', { ...where, selector })
const type = (where, text) => call('type_text', { ...where, text })
const readPage = (expression, suffix = '/') => app.evaluate(async ({ webContents }, { origin, expression, suffix }) => {
  const contents = webContents.getAllWebContents().find((candidate) => candidate.getURL() === origin + suffix)
  if (!contents) return null
  return { id: contents.id, value: await contents.executeJavaScript(expression) }
}, { origin: fixture.origin, expression, suffix })
const start = async (profile_id, platform = 'wos', url = fixture.origin + '/') =>
  (await call('start_slot', { profile_id, platform, ...(url ? { url } : {}) })).body
const shot = async (where, file, width = 1920, height = 1080) => {
  const { body, value } = await call('screenshot', where)
  assert.deepEqual([body.width, body.height, body.dpr, body.scale], [width, height, 1, 1])
  const raw = Buffer.from(value.content[1].data, 'base64')
  assert.deepEqual([raw.readUInt32BE(16), raw.readUInt32BE(20)], [width, height])
  await writeFile(join(evidence, file), raw)
  return raw
}

try {
  if (hdViewOnly) {
    const foreground = front()
    await launch()
    const overviewHost = await app.browserWindow(manager)
    assert.equal(await overviewHost.evaluate(window => window.isVisible()), false)
    assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), userData)
    for (const { id, platform, width, height } of [
      { id: 'wos', platform: 'wos', width: 1920, height: 1080 },
      { id: 'web', platform: 'web', width: 1376, height: 864 }
    ]) {
      const profile_id = `HD ${id}`
      const suffix = `/?hd-view=${id}`
      const viewport = { width, height }
      const started = (await call('start_slot', {
        profile_id, platform, url: fixture.origin + suffix, viewport, ephemeral: true
      })).body
      const where = target(await readySlot(started.slot_id))
      await waitData('inspect_page', { ...where, selector: '#storage' },
        result => result.document?.text === '||||signed out', `${id} fixture content settled`)
      await overviewHost.evaluate(window => window.showInactive())
      const card = manager.locator(`[data-slot="${profile_id}"]`)
      const thumbnail = await eventually(() => card.locator('.slot-preview img').evaluateAll(([img]) => img && ({
        src: img.getAttribute('src'), width: img.naturalWidth, height: img.naturalHeight
      })), value => value?.width > 0, `${id} overview thumbnail`)
      assert.match(thumbnail.src, /^data:image\/jpeg;base64,/)
      assert.equal(thumbnail.width, 360)
      assert.ok(Math.abs(thumbnail.height - height * 360 / width) <= 1)
      await writeFile(join(evidence, `${id}-thumbnail.jpg`), Buffer.from(thumbnail.src.split(',')[1], 'base64'))

      const opened = app.waitForEvent('window')
      await card.getByRole('button', { name: '查看', exact: true }).click()
      const view = await opened
      const host = await app.browserWindow(view)
      await eventually(() => host.evaluate(window => window.isVisible()), Boolean, `${id} native view window shown`)
      await host.evaluate(window => window.setContentSize(800, 560))
      await overviewHost.evaluate(window => window.hide())
      const region = view.getByRole('region', { name: '只读页面画面' })
      const image = region.getByRole('img', { name: '当前页面实时画面' })
      await eventually(() => view.evaluate(() => ({
        frame: Boolean(document.querySelector('.frame-viewport img')?.naturalWidth),
        visibility: document.visibilityState,
        status: document.querySelector('[data-testid="read-only-frame"]')?.innerText
      })), value => value.frame, `${id} first live view frame`)
      const layout = () => region.evaluate(node => {
        const img = node.querySelector('img')
        return { natural: [img.naturalWidth, img.naturalHeight], image: [img.offsetWidth, img.offsetHeight],
          client: [node.clientWidth, node.clientHeight], extent: [node.scrollWidth, node.scrollHeight],
          scroll: [node.scrollLeft, node.scrollTop], fit: getComputedStyle(img).objectFit,
          documentScroll: [window.scrollX, window.scrollY] }
      })
      const fit = await eventually(layout, value => value.natural[0] > 0 && value.client[0] === 800, `${id} fit mode`)
      assert.deepEqual(fit.natural, [width, height])
      assert.deepEqual(fit.image, fit.client)
      assert.deepEqual(fit.extent, fit.client)
      assert.equal(fit.fit, 'scale-down')
      const source = await image.getAttribute('src')
      assert.match(source, /^data:image\/png;base64,/)
      const raw = Buffer.from(source.split(',')[1], 'base64')
      assert.deepEqual([raw.readUInt32BE(16), raw.readUInt32BE(20)], [width, height])
      const original = await shot(where, `${id}-original.png`, width, height)
      assert.ok(raw.equals(original), `${id} desktop view and MCP screenshot PNG bytes match`)
      await writeFile(join(evidence, `${id}-view.png`), raw)
      await view.screenshot({ path: join(evidence, `${id}-fit-window.png`) })

      const { id: contentsId } = await readPage(`(() => {
        window.hdInputs = []
        for (const type of ['pointerdown', 'click', 'keydown', 'input', 'wheel']) {
          addEventListener(type, event => { if (event.isTrusted) hdInputs.push(event.type) }, true)
        }
      })()`, suffix)
      const pageInput = () => readPage('({ width: innerWidth, height: innerHeight, scroll: [scrollX, scrollY], inputs: hdInputs })', suffix)
      const beforeInput = await pageInput()
      await view.getByRole('button', { name: '按 100% 原尺寸显示', exact: true }).click()
      const actual = await layout()
      assert.deepEqual(actual.image, [width, height])
      assert.deepEqual(actual.extent, [width, height])
      assert.deepEqual(actual.scroll, [0, 0])
      await region.click({ position: { x: 150, y: 120 } })
      await view.keyboard.press('KeyX')
      await view.mouse.wheel(287, 0)
      await eventually(layout, value => value.scroll[0] > 0, `${id} horizontal scroll`)
      await delay(250)
      await view.mouse.wheel(0, 64)
      const panned = await eventually(layout, value => value.scroll.every(axis => axis > 0), `${id} scrollable original size`)
      assert.deepEqual(panned.documentScroll, [0, 0])
      assert.deepEqual(await pageInput(), beforeInput)
      assert.equal((await state()).takeover, null)
      await click(where, '#paint-frame')
      const painted = await eventually(() => image.getAttribute('src'), next => next !== source, `${id} live refresh`)
      assert.deepEqual((await layout()).scroll, panned.scroll)
      await view.screenshot({ path: join(evidence, `${id}-actual-size-window.png`) })

      await app.evaluate(({ webContents }, id) => {
        const contents = webContents.fromId(id)
        const capture = contents.capturePage
        globalThis.hdCaptures = 0
        contents.capturePage = (...args) => { globalThis.hdCaptures++; return capture.apply(contents, args) }
      }, contentsId)
      await host.evaluate(window => window.hide())
      const hiddenCaptures = await app.evaluate(() => globalThis.hdCaptures)
      await readPage("document.body.style.background = '#26618c'", suffix)
      await delay(800)
      assert.equal(await app.evaluate(() => globalThis.hdCaptures), hiddenCaptures)
      assert.equal(await image.getAttribute('src'), painted)
      assert.equal(await view.evaluate(({ slot_id, page_id }) => window.nagi.viewFrame(slot_id, page_id), where), null)
      await host.evaluate(window => window.showInactive())
      await eventually(() => image.getAttribute('src'), next => next !== painted, `${id} resumed refresh`)
      assert.ok(await app.evaluate(() => globalThis.hdCaptures) > hiddenCaptures)
      assert.deepEqual((await layout()).scroll, panned.scroll)

      await view.getByRole('button', { name: '适配窗口', exact: true }).click()
      const restored = await layout()
      assert.deepEqual(restored.image, restored.client)
      assert.deepEqual(restored.extent, restored.client)
      assert.deepEqual(restored.scroll, [0, 0])
      const closed = view.waitForEvent('close')
      await view.getByRole('button', { name: '关闭查看', exact: true }).click()
      await closed
      assert.equal((await readySlot(where.slot_id)).controller, 'codex')
      await call('stop_slot', { slot_id: where.slot_id })
      mark(`${id} 原始 PNG 与 MCP 逐字节一致，查看缩放和键鼠隔离，隐藏停采与恢复`, {
        viewport, png_bytes: raw.length, png_sha256: createHash('sha256').update(raw).digest('hex'),
        thumbnail: [thumbnail.width, thumbnail.height], fit: fit.client, actual_size: actual.image, pan: panned.scroll,
        page_input_after_pan: beforeInput.value, captures_while_hidden: 0
      })
    }
    assert.equal(front(), foreground)
    mark('隔离应用通过真实窗口交互，前台应用保持不变')
  } else if (process.argv.includes('--seat-surface')) {
    await launch()
    const managerHost = await app.browserWindow(manager)
    await managerHost.evaluate(host => host.showInactive())
    const a = target(await readySlot((await call('start_slot', {
      profile_id: 'Surface', platform: 'web', url: fixture.origin + '/tab-paint-a', viewport: { width: 1920, height: 1080 }
    })).body.slot_id))
    await click(a, 'a')
    const slot = await eventually(() => readySlot(a.slot_id), s => s.pages[1]?.ready, 'popup')
    const opened = app.waitForEvent('window')
    await manager.evaluate(a => window.nagi.openSeat(a.slot_id, a.page_id, true), a)
    const seat = await opened
    const host = await app.browserWindow(seat)
    const id = await host.evaluate(win => win.id)
    await host.evaluate(win => win.setContentSize(1932, 1176))
    // Check native window pixels. A renderer-only screenshot misses WebContentsView.
    const check = async (label, tab) => {
      await delay(350)
      const frame = await app.evaluate(async ({ BrowserWindow, desktopCapturer }, id) => {
        const win = BrowserWindow.fromId(id)
        const key = win.getMediaSourceId().split(':')[1]
        const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 970, height: 600 } })
        const src = sources.find(s => s.id.split(':')[1] === key)
        return { png: src?.thumbnail.toPNG().toString('base64'), bounds: win.contentView.children[0].getBounds() }
      }, id)
      assert.ok(frame.png, 'seat window capture')
      const bytes = Buffer.from(frame.png, 'base64')
      await writeFile(join(evidence, label + '.png'), bytes)
      const image = PNG.sync.read(bytes)
      const matchesPage = (x, y) => rgb(image, Math.round(image.width*x), Math.round(image.height*y))
        .every((v, i) => Math.abs(v - (tab ? [145,100,61] : [84,120,150])[i]) < 10)
      assert.deepEqual(frame.bounds, { x: 6, y: 90, width: 1920, height: 1080 }, label)
      assert.ok(!matchesPage(.5, .02) && !matchesPage(.5, .055), 'toolbar visible')
      assert.ok(matchesPage(.05, .12) && matchesPage(.95, .93), 'both page corners visible')
    }
    await check('mounted', 0)
    // Inject the observed 80% native bounds reset without resizing the host.
    await host.evaluate(win => win.contentView.children[0].setBounds({ x: 0, y: 0, width: 1536, height: 864 }))
    await check('corrected', 0)
    mark('接管窗口自动纠正左上角偏移，工具栏及网页两角可见')
    const select = async i => {
      await seat.locator('.tab-label').nth(i).click()
      await eventually(() => seat.evaluate(() => window.nagi.state()),
        s => s.takeover?.page_id === slot.pages[i].page_id, 'active tab')
    }
    await select(1)
    await shot({ slot_id: a.slot_id, page_id: slot.pages[1].page_id }, 'popup.png')
    await check('popup-after-shot', 1)
    mark('125% 缩放时新标签截图保留 1920×1080 视口')
    // Stop automatic overview reads and delay one parked native read until after takeover.
    await managerHost.evaluate(win => win.hide())
    await app.evaluate(({ webContents }, url) => {
      const w = webContents.getAllWebContents().find(w => w.getURL() === url)
      const original = w.capturePage.bind(w)
      w.capturePage = () => new Promise(resolve => {
        w.capturePage = original
        globalThis.completeRead = () => resolve(null)
      })
    }, fixture.origin + '/tab-paint-a')
    const pending = manager.evaluate(a => window.nagi.captureScreenshot(a.slot_id, a.page_id), a)
    await eventually(() => app.evaluate(() => !!globalThis.completeRead), Boolean, 'pending read')
    await select(0)
    await app.evaluate(({ webContents }, url) => {
      const api = webContents.getAllWebContents().find(w => w.getURL() === url).debugger
      const send = api.sendCommand.bind(api)
      api.sendCommand = (method, ...args) => {
        if (method === 'Page.captureScreenshot') throw Error('Unexpected mounted CDP capture')
        return send(method, ...args)
      }
      globalThis.completeRead()
    }, fixture.origin + '/tab-paint-a')
    const saved = await pending
    assert.deepEqual([saved.width, saved.height], [1920, 1080])
    await check('after-late-read', 0)
    await managerHost.evaluate(win => win.showInactive())
    await seat.evaluate(() => window.nagi.release())
    mark('后台取图跨越接管时改为复制前台画面，不重置网页大小')
  } else if (process.argv.includes('--help-prompt')) {
    const ready = await launch()
    await (await app.browserWindow(manager)).evaluate(host => host.showInactive())
    // Observe the native write without replacing the user's clipboard.
    await app.evaluate(({ clipboard }) => {
      clipboard.writeText = text => { globalThis.copiedHelp = text }
    })
    await manager.locator('button.bar-settings[aria-expanded]').click()
    await manager.locator('.settings-nav button').filter({ hasText: '帮助' }).click()
    const help = manager.locator('.ai-help')
    await help.locator('button:enabled').waitFor()
    const text = await help.locator('p').innerText()
    assert.ok(text.includes(ready.url))
    assert.ok(text.includes(join(userData, 'mcp.token')))
    assert.ok(!text.includes((await readFile(join(userData, 'mcp.token'), 'utf8')).trim()))
    assert.ok(text.includes('tools/list') && text.includes('Bearer'))
    await manager.locator('.settings-drawer').screenshot({ path: join(evidence, 'help.png') })
    await help.locator('button').click()
    await help.getByText('已复制').waitFor()
    assert.equal(await app.evaluate(() => globalThis.copiedHelp), text)
    const { tools } = await mcp.listTools()
    for (const name of ['list_capability_packs', 'list_workflow_tools']) {
      assert.ok(text.includes(name) && tools.some(tool => tool.name === name))
      const { body } = await call(name)
      if (name === 'list_workflow_tools') assert.deepEqual(body, { installed: false, directory: null, tools: [] })
      else assert.ok(Array.isArray(body.packs))
    }
    await manager.locator('.settings-close').click()
    for (const [language, label] of [['en', 'Help'], ['ja', 'ヘルプ']]) {
      await manager.evaluate(language => window.nagi.savePreferences({ language }), language)
      await manager.locator('button.bar-settings[aria-expanded]').click()
      await manager.locator('.settings-nav button').filter({ hasText: label }).click()
      await help.locator('button:enabled').waitFor()
      const translated = await help.locator('p').innerText()
      assert.ok(translated !== text && translated.includes(ready.url) && translated.includes('tools/list'))
      await manager.locator('.settings-close').click()
    }
    mark('帮助文字与复制内容使用实例实际地址、不包含令牌，MCP 工具和能力清单可读取', {
      port: new URL(ready.url).port, tools: tools.length
    })
  } else if (process.argv.includes('--slow-personal')) {
    await launch()
    await (await app.browserWindow(manager)).evaluate(host => host.showInactive())
    const url = fixture.origin + '/slow-personal'
    await manager.evaluate(url => window.nagi.savePreferences({temporary_start_url: url, theme: 'light'}), url)
    const mirror = manager.locator('.home-mirror')
    const sidebar = manager.locator('.workspace-sidebar')
    await mirror.evaluate(img => img.decode())
    const initial = await mirror.boundingBox()
    const initialPaint = PNG.sync.read(await sidebar.screenshot())
    const field = sidebar.locator('.home-field input')
    const top = await field.boundingBox()
    await manager.locator('.home-quick button').first().click()
    const snapshot = () => manager.evaluate(() => window.nagi.state())
    const opening = await eventually(snapshot, state => state.takeover && state.slots[0]?.personal, 'personal shell')
    assert.equal(opening.slots[0].pages[0].ready, false)
    assert.deepEqual(await mirror.boundingBox(), initial)
    assert.deepEqual(await field.boundingBox(), top)
    const loading = manager.locator('.tab-label[aria-busy=true]')
    await loading.waitFor({timeout:2000})
    assert.equal(await loading.textContent(), new URL(url).host)
    const indicator = manager.locator('.page-surface [role=status]')
    assert.ok((await indicator.innerText()).includes(new URL(url).host))
    const host = await app.browserWindow(manager)
    const nativeVisible = () => host.evaluate(win =>
      win.contentView.children.some(view => view.webContents && view.getVisible()))
    assert.equal(await nativeVisible(), false)
    await manager.screenshot({path:join(evidence,'pending.png')})
    await field.fill(fixture.origin + '/tab-paint-a')
    await field.press('Enter')
    const next = manager.locator('.tab-label[aria-pressed=true]').filter({hasText:'Tab A'})
    await next.waitFor({timeout:3000})
    const second = await snapshot()
    assert.equal(second.slots.length, 1)
    assert.equal(second.slots[0].pages.length, 2)
    assert.equal(second.slots[0].pages[0].ready, false)
    await loading.click()
    await eventually(snapshot, state => state.takeover?.page_id === opening.takeover.page_id, 'pending tab')
    mark('慢页面显示目标站点，顶部搜索在同一席位打开新标签，可立即切回尚未加载的网页')
    const ready = await eventually(snapshot, state => state.slots[0]?.pages[0]?.ready && state.slots[0].pages[0].url === url, 'slow page')
    await loading.waitFor({state:'hidden'})
    assert.equal(await nativeVisible(), true)
    assert.equal(await indicator.count(), 0)
    assert.equal(ready.takeover?.page_id, opening.takeover.page_id)
    assert.deepEqual(await mirror.boundingBox(), initial)
    const paint = PNG.sync.read(await sidebar.screenshot({path:join(evidence,'active-sidebar.png')}))
    assert.deepEqual(rgb(paint, 10, paint.height-110),rgb(initialPaint, 10, initialPaint.height-110))
    await manager.screenshot({path:join(evidence,'active-window.png')})
    mark('接管前、加载中和接管后左栏模糊背景尺寸、位置和空白区域颜色不变')
    assert.equal(fixture.requests.get('slow-personal'), 1)
    assert.equal(await manager.getByText(/did not acknowledge/).count(), 0)
    await manager.evaluate(async id => { await window.nagi.release(); await window.nagi.stop(id) }, ready.slots[0].slot_id)
    mark('个人浏览先挂载窗口，慢起始页超过 5 秒后原页完成且只请求一次')

    const searchUrl = url + '?q=personal'
    const personal = await manager.evaluate(url => window.nagi.startPersonal(url), searchUrl)
    const opened = app.waitForEvent('window')
    await manager.evaluate(seat => window.nagi.openSeat(seat.slot_id, seat.pages[0].page_id, true), personal)
    const seatWindow = await opened
    const attached = await seatWindow.evaluate(() => window.nagi.state())
    assert.equal(attached.takeover?.page_id, personal.pages[0].page_id)
    assert.equal(attached.slots[0].pages[0].ready, false)
    await eventually(snapshot, state => state.slots[0]?.pages[0]?.ready, 'standalone slow page')
    assert.equal((await readPage('location.href', '/slow-personal?q=personal'))?.value, searchUrl)
    assert.equal(fixture.requests.get('slow-personal'), 2)
    await seatWindow.evaluate(() => window.nagi.release())
    await manager.evaluate(id => window.nagi.stop(id), personal.slot_id)
    mark('独立个人窗口也能在慢响应期间挂载，搜索参数完整且无重复请求')
  } else if (process.argv.includes('--workspace-launch')) {
    await launch()
    await (await app.browserWindow(manager)).evaluate(host => host.showInactive())
    const launchers = manager.locator('.home-quick button')
    const sidebar = manager.locator('.workspace-sidebar')
    await launchers.first().waitFor()
    await manager.getByRole('heading', { name: '暂无运行中的席位' }).waitFor()
    await manager.locator('.home-field input').waitFor()
    const resize = async width => {
      const divider = await manager.locator('.workspace-splitter').boundingBox()
      await manager.mouse.move(divider.x + 2, 200)
      await manager.mouse.down()
      await manager.mouse.move(width + 2, 200)
      await manager.mouse.up()
      await eventually(async () => (await sidebar.boundingBox()).width, size => size === width + 4, 'sidebar width')
    }
    for (const [language, width] of [['zh', 320], ['en', 290], ['ja', 290]]) {
      await resize(width)
      for (const theme of ['light', 'dark']) {
        await manager.evaluate(patch => window.nagi.savePreferences(patch), { theme, language })
        await manager.locator('html[data-theme="' + theme + '"][lang^="' + language + '"]').waitFor()
        await manager.locator('.workspace-stage-wallpaper').evaluate(img => img.decode())
        const [left, right] = await Promise.all(['.home-backdrop img', '.workspace-stage-wallpaper'].map(
          selector => manager.locator(selector).last().boundingBox()))
        assert.deepEqual(left, { ...right, x: right.x - right.width })
        assert.equal(await launchers.count(), 2)
        assert.ok(await launchers.evaluateAll(items => items.every(item => item.scrollWidth <= item.clientWidth)))
        assert.ok(await manager.locator('.desk').evaluate(el => el.scrollHeight <= el.clientHeight))
        await sidebar.screenshot({ path: join(evidence, language + '-' + theme + '.png') })
        if (language === 'zh') await manager.screenshot({ path: join(evidence, theme + '.png') })
      }
    }
    await launchers.last().click()
    await manager.locator('.create-dialog').waitFor()
    await manager.locator('.create-dialog .btn-ghost').last().click()
    await manager.evaluate(() => window.nagi.savePreferences({ theme: 'light', language: 'zh' }))
    const engine = manager.locator('.home-engine')
    assert.equal(await engine.textContent(), 'Bing')
    await engine.click()
    await manager.locator('.workspace-sidebar').screenshot({path:join(evidence,'engines.png')})
    await manager.locator('.home-options button').filter({hasText: 'Google'}).click()
    assert.equal(await engine.textContent(), 'Google')
    await engine.click()
    await manager.locator('.home-options > button').click()
    await manager.locator('input[name=name]').fill('Local')
    await manager.locator('input[name=template]').fill('javascript:alert("{query}")')
    await manager.locator('.home-options button[type=submit]').click()
    await manager.locator('.home-options [role=alert]').waitFor()
    await manager.locator('input[name=template]').fill(fixture.origin + '/?q={query}')
    await manager.locator('.home-options button[type=submit]').click()
    assert.equal(await engine.textContent(), 'Local')
    await closeMcp()
    await closeApp()
    await launch()
    await (await app.browserWindow(manager)).evaluate(host => host.showInactive())
    const restored = manager.locator('.home-engine')
    assert.equal(await restored.textContent(), 'Local')
    const input = manager.locator('.home-field input')
    const keywords = '静航 + 日历 & a#b'
    const verify = async (text, url) => {
      if (text !== null) await input.fill(text)
      await input.press('Enter')
      const desk = await eventually(() => manager.evaluate(() => window.nagi.state()),
        state => state.slots[0]?.personal && state.slots[0].pages[0]?.ready && state.takeover, 'personal search')
      // Public slot URLs intentionally omit queries. Verify the actual loaded page.
      assert.equal((await readPage('location.href', url.slice(fixture.origin.length)))?.value, url)
      assert.equal(desk.slots.length, 1)
      await manager.evaluate(async id => { await window.nagi.release(); await window.nagi.stop(id) }, desk.slots[0].slot_id)
      await input.waitFor()
    }
    await verify(keywords, fixture.origin + '/?q=' + encodeURIComponent(keywords))
    await verify(fixture.origin + '/tab-paint-a', fixture.origin + '/tab-paint-a')
    const history = manager.locator('#recent-searches')
    await input.click()
    assert.deepEqual(await history.getByRole('option').allTextContents(), [keywords])
    await input.press('Escape')
    await history.waitFor({state:'hidden'})
    for (const term of ['项目文档', '本地天气', '日历', '浏览器快捷键', '常用工具']) {
      await verify(term, fixture.origin + '/?q=' + encodeURIComponent(term))
    }
    await manager.reload()
    await manager.locator('.home-field input').waitFor()
    await manager.keyboard.press('Control+k')
    await history.waitFor()
    await input.press('ArrowDown')
    const active = history.locator('[aria-selected=true]')
    assert.equal(await active.textContent(), '常用工具')
    await input.press('ArrowDown')
    assert.equal(await active.textContent(), '浏览器快捷键')
    await manager.locator('.workspace-sidebar').screenshot({path:join(evidence,'recent.png')})
    const bounds = await history.boundingBox()
    const field = await input.boundingBox()
    assert.ok(bounds.y > field.y + field.height && bounds.y + bounds.height <= await manager.evaluate(() => innerHeight))
    await input.press('ArrowUp')
    assert.equal(await active.textContent(), '常用工具')
    await input.fill('日历')
    assert.deepEqual(await history.getByRole('option').allTextContents(), ['日历', keywords])
    await input.press('ArrowDown')
    await input.press('ArrowDown')
    await verify(null, fixture.origin + '/?q=' + encodeURIComponent(keywords))
    await input.click()
    assert.equal(await history.getByRole('option').count(), 6)
    assert.equal(await history.getByRole('option').first().textContent(), keywords)
    await manager.locator('.home-history-title button').click()
    await input.click()
    assert.equal(await history.count(), 0)
    mark('最近搜索跨刷新保留，网址不入库，方向键选取、过滤、回车重搜、去重、清空与位置正确')
    await restored.click()
    await manager.locator('.home-options button[aria-label]').click()
    assert.equal(await restored.textContent(), 'Bing')
    const pinned = await input.boundingBox()
    await manager.locator('.home-quick button').first().click()
    await manager.locator('.slot').first().waitFor()
    assert.equal(await manager.locator('.home-actions').count(), 0)
    const extras = []
    for (let i = 0; i < 3; i++) extras.push(await start('Scroll ' + i, 'web'))
    await manager.locator('.slot').nth(3).waitFor()
    const scrolled = await manager.locator('.desk').evaluate(element => {
      element.scrollTop = element.scrollHeight
      return element.scrollTop
    })
    assert.ok(scrolled > 0)
    assert.deepEqual(await input.boundingBox(), pinned)
    await restored.click()
    await manager.locator('.home-options button').filter({hasText:'Google'}).click()
    assert.equal(await restored.textContent(), 'Google')
    for (const extra of extras) await call('stop_slot', { slot_id: extra.slot_id })
    mark('滚动多个席位时顶部搜索位置不变，引擎菜单可正常操作')
    mark('自定义引擎跨重启保留，中文搜索和直接地址进入个人浏览器，删除后回退 Bing')
    mark('窄栏中英日启动入口、明暗主题、AI 席位弹窗和个人浏览启动')
  } else if (process.argv.includes('--wallpaper')) {
    const openSettings = async () => {
      await manager.locator('button.bar-settings[aria-expanded]').click()
      await manager.locator('.settings-nav button').filter({ hasText: /^UI$/ }).click()
      await manager.locator('.wallpaper-source button:enabled').first().waitFor()
    }
    const displayed = match => eventually(() => manager.locator('.workspace-stage-wallpaper').evaluate(
      img => img.complete && img.naturalWidth ? img.src : ''), match, 'workspace wallpaper')
    const theme = mode => manager.locator('.segmented-theme button').nth(mode === 'light' ? 1 : 2).click()
    const checkControls = async name => {
      if (process.platform !== 'win32') return
      const controls = manager.locator('.workspace-stage-win-controls')
      await manager.mouse.move(10, 100)
      assert.equal(await controls.locator('button').count(), 3)
      await eventually(() => controls.evaluate(group => [group, ...group.querySelectorAll('.window-controls, button')].every(el => {
        const style = getComputedStyle(el)
        return style.backgroundColor === 'rgba(0, 0, 0, 0)' && style.backdropFilter === 'none'
      })), Boolean, 'transparent idle controls')
      if (name === 'white' || name === 'black') {
        const expected = name === 'white' ? 'rgb(17, 18, 21)' : 'rgb(255, 255, 255)'
        await eventually(() => controls.locator('svg').evaluateAll(icons => icons.map(icon => getComputedStyle(icon).stroke)),
          colors => colors.length === 3 && colors.every(color => color === expected), 'caption contrast on ' + name)
      }
      await controls.screenshot({ path: join(evidence, name + '-controls.png') })
    }
    const orientation = () => manager.locator('.workspace-stage-wallpaper').evaluate(img => {
      const transform = getComputedStyle(img).transform
      return transform === 'none' ? 1 : new DOMMatrix(transform).a
    })
    const upload = (index, buffer) => manager.locator('.wallpaper-custom input').nth(index)
      .setInputFiles({ name: 'photo.png', mimeType: 'image/png', buffer })
    await launch()
    await (await app.browserWindow(manager)).evaluate(host => host.showInactive())
    await openSettings()
    await theme('light')
    await displayed(src => src.includes('coast-light'))
    assert.equal(await orientation(), 1)
    await manager.locator('.settings-close').click()
    await checkControls('light')
    await manager.screenshot({ path: join(evidence, 'coast-light.png') })
    await openSettings()
    await theme('dark')
    await displayed(src => src.includes('coast-dark'))
    assert.equal(await orientation(), 1)
    assert.deepEqual(await manager.locator('.wallpaper-pair img').evaluateAll(images =>
      images.map(img => [img.src.includes('coast-light'), getComputedStyle(img).transform])),
      [[true, 'none'], [false, 'none']])
    const checkLabels = async () => assert.ok(await manager.locator('.wallpaper-custom label').evaluateAll(
      labels => labels.length === 2 && labels.every(el => el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth)))
    await checkLabels()
    await manager.locator('.settings-drawer').screenshot({ path: join(evidence, 'settings.png') })
    await manager.locator('.settings-close').click()
    await checkControls('dark')
    await manager.screenshot({ path: join(evidence, 'coast.png') })
    if (process.platform === 'win32') {
      const close = manager.locator('.workspace-stage-win-controls button').last()
      await close.hover()
      await eventually(() => close.evaluate(el => getComputedStyle(el).backgroundColor),
        color => color === 'rgb(196, 43, 28)', 'close hover')
    }
    await openSettings()
    const photo = new PNG({ width: 32, height: 24 })
    photo.data.fill(255)
    await upload(0, PNG.sync.write(photo))
    const light = await displayed(src => src.startsWith('data:image/webp'))
    await manager.locator('.settings-close').click()
    await checkControls('white')
    await openSettings()
    for (let i = 0; i < photo.data.length; i += 4) photo.data.fill(0, i, i + 3)
    await upload(1, PNG.sync.write(photo))
    const dark = await displayed(src => src.startsWith('data:image/webp') && src !== light)
    await checkLabels()
    await upload(1, Buffer.from('invalid'))
    await manager.locator('.wallpaper-picker [role=alert]').waitFor()
    await displayed(src => src === dark)
    await closeMcp()
    await closeApp()
    await launch()
    await (await app.browserWindow(manager)).evaluate(host => host.showInactive())
    await displayed(src => src === dark)
    await checkControls('black')
    await openSettings()
    await theme('light')
    await displayed(src => src === light)
    assert.equal(await orientation(), 1)
    await manager.locator('.wallpaper-source button').first().click()
    await displayed(src => src.includes('coast-light'))
    await manager.locator('.wallpaper-source button').last().click()
    await displayed(src => src === light)
    await manager.locator('.wallpaper-custom > div button').first().click()
    await displayed(src => src === dark)
    await manager.locator('.wallpaper-custom > div button').click()
    await displayed(src => src.includes('coast-light'))
    await manager.locator('.settings-close').click()
    mark('分栏首屏背景预设、主题联动、自定义日夜图、无效文件保护、重启和移除')
  } else if (process.argv.includes('--fixed-screenshot')) {
    await launch()
    await (await app.browserWindow(manager)).evaluate(host => host.showInactive())
    const where = target(await readySlot((await start('Capture size', 'web')).slot_id))
    await manager.locator('[data-slot="Capture size"]').getByRole('button',{name:'接管',exact:true}).click()
    await manager.getByRole('dialog',{name:'确认接管'}).getByRole('button',{name:'确认接管',exact:true}).click()
    await eventually(() => manager.evaluate(() => window.nagi.state()), state => state.takeover?.page_id === where.page_id, 'mounted')
    const setup = await readPage(`document.body.style.height = '3000px'; document.body.style.background = '#171717';
      document.body.insertAdjacentHTML('beforeend','<div style="position:fixed;bottom:0;right:0;background:#22cc44;width:64px;height:64px;z-index:2147483647"></div>');
      scrollTo(0, 480)`)
    for (const scale of ['fit', 1.5]) {
      await manager.evaluate(scale => window.nagi.setViewport('fixed',scale,{width:1600,height:1000}),scale)
      await eventually(() => readPage('[innerWidth,innerHeight,scrollY]'), r => r.value.join() === '1600,1000,480','fixed viewport')
      await readPage("window.captureChanges = []; window.onresize = window.onscroll = () => { if(innerWidth!==1600 || innerHeight!==1000 || scrollY!==480) window.captureChanges.push([innerWidth,innerHeight,scrollY]) }; true")
      await manager.getByRole('button',{name:'截取页面',exact:true}).click()
      const toast = manager.locator('.recording-toast-info span[title]')
      await toast.waitFor()
      const file = await toast.getAttribute('title')
      await copyFile(file, join(evidence, 'fixed-' + scale + '.png'))
      const png = PNG.sync.read(await readFile(file))
      assert.deepEqual([png.width,png.height],[1600,1000])
      assert.ok(rgb(png,1560,960).every((v,i) => Math.abs(v-[34,204,68][i]) < 12),
        JSON.stringify({ scale, sample:rgb(png,1560,960), marker:(await readPage('document.body.lastElementChild.getBoundingClientRect().toJSON()')).value }))
      await manager.locator('.recording-toast .icon-button').click()
      assert.deepEqual(await readPage('[innerWidth,innerHeight,scrollY,window.captureChanges]'),{id:setup.id,value:[1600,1000,480,[]]})
      mark('手动截图保持固定分辨率、视口和滚动位置', {scale})
    }
    await manager.evaluate(() => window.nagi.release())
  } else if (process.argv.includes('--takeover-viewport')) {
    await launch()
    await (await app.browserWindow(manager)).evaluate(win => win.showInactive())
    const where = target(await readySlot((await start('Viewport recovery', 'web')).slot_id))
    const original = await readPage("window.viewportDraft = 'before takeover'")
    const bounds = () => app.evaluate(({BaseWindow}, id) => {
      for (const host of BaseWindow.getAllWindows()) {
        const view = host.contentView.children.find(view => view.webContents?.id === id)
        if (view) return view.getBounds()
      }
    }, original.id)
    const parked = await bounds()
    await app.evaluate(({webContents}, id) => {
      const api = webContents.fromId(id).debugger
      const send = api.sendCommand.bind(api)
      api.sendCommand = async (name, ...args) => {
        if (name === 'Emulation.setDeviceMetricsOverride') {
          api.sendCommand = send
          await send(name, ...args)
          return new Promise(() => {}) // Chromium applied the resize, but the acknowledgment was lost.
        }
        return send(name, ...args)
      }
    }, original.id)
    const takeover = () => manager.evaluate(({slot_id, page_id}) =>
      window.nagi.takeover(slot_id, page_id, {x:0,y:90,width:720,height:400}), where)
    await assert.rejects(takeover, /setDeviceMetricsOverride did not acknowledge/)
    assert.equal((await readySlot(where.slot_id)).controller, 'codex')
    assert.deepEqual(await bounds(), parked)
    await call('screenshot', where)
    await takeover()
    assert.equal((await readySlot(where.slot_id)).controller, 'human')
    assert.deepEqual(await readPage('window.viewportDraft'), { id: original.id, value:'before takeover' })
    await manager.evaluate(() => window.nagi.release())
    assert.deepEqual(await bounds(), parked)
    mark('接管尺寸回执超时后恢复后台视图，同一网页可再次接管并交还')
  } else if (process.argv.includes('--project-task-overview')) {
    await launch()
    const {checkProjectTaskOverview}=await import('./connectors.mjs')
    await checkProjectTaskOverview({app,manager,userData,mark,evidence})
  } else if (process.argv.includes('--connectors')) {
    await launch()
    const {checkConnectors}=await import('./connectors.mjs')
    await checkConnectors({app,manager,userData,call,mark,evidence})
  } else if (process.argv.includes('--named-media')) {
    await launch()
    await (await app.browserWindow(manager)).evaluate(win => win.showInactive())
    const { tools } = await mcp.listTools()
    const schema = name => tools.find(tool => tool.name === name).inputSchema.properties
    const targets = ['page', 'overview', 'nagi_window', 'seat_window']
    assert.deepEqual(new Set(schema('start_recording').target.enum), new Set(targets))
    assert.ok(schema('start_recording').name && schema('screenshot').name && schema('screenshot').region_ref)
    for (const layout_mode of ['multi', 'split']) {
      const layout = (await call('set_nagi_window_layout', { layout_mode })).body
      assert.equal(layout.layout_mode, layout_mode)
      await manager.locator(layout_mode === 'split' ? '.workspace-split' : '.overview:not(.workspace-sidebar)').waitFor()
    }
    const mainSize = { width: 916, height: 584 }
    const checkSize = (actual, requested) => {
      for (const key of ['width','height']) assert.ok(Math.abs(actual[key] - requested[key]) <= 1,
        `DPI rounding for ${key}: requested ${requested[key]}, actual ${actual[key]}`)
    }
    const mainResize = (await call('set_nagi_window_size', {target:'nagi_window', ...mainSize})).body
    checkSize(mainResize, mainSize)
    assert.deepEqual((await call('list_nagi_windows')).body.windows[0], mainResize)
    const seat = await start('Media', 'web', fixture.origin + '/state-component?kind=tabulator')
    const where = target(await readySlot(seat.slot_id))
    const regions = (await call('query_page_state', { ...where, query: { limit: 20 } })).body.regions
    assert.ok(regions.length)
    for (const [args, expected] of [
      [{ name: '步骤 1.png' }, '步骤 1.png'],
      [{ name: '步骤 1', region_ref: regions[0].ref }, '步骤 1 (1).png'],
      [{}, undefined]
    ]) {
      const { body, value } = await call('screenshot', { ...where, ...args })
      if (expected) assert.equal(body.filename, expected)
      else assert.match(body.filename, /^nagi-\d{8}-\d{6}.*\.png$/)
      const png = await readFile(body.path)
      assert.deepEqual(png, Buffer.from(value.content[1].data, 'base64'))
      if (args.region_ref) assert.equal(PNG.sync.read(png).width, body.region.width)
      mark('截图文件与 MCP 返回 PNG 一致', { filename: body.filename })
    }
    const playerWindow = app.waitForEvent('window')
    await app.evaluate(async ({BrowserWindow}) => {
      const host = new BrowserWindow({show:false})
      await host.loadURL('about:blank')
    })
    const player = await playerWindow
    for (const [index, mode] of targets.entries()) {
      const args = mode === 'page' || mode === 'seat_window' ? where : {}
      const name = index === 3 ? {} : index === 2 ? { label: '步骤 1' } : { name: '步骤 1.mp4' }
      const window_size = mode === 'page' ? undefined : mode === 'overview' ? {width:480,height:580} : mainSize
      if (mode === 'overview') await manager.evaluate(() => {
        const swatch = document.createElement('div')
        swatch.id = 'recording-colour-check'
        swatch.style.cssText = 'position:fixed;inset:0 auto auto 0;width:64px;height:64px;background:#28ce72;z-index:2147483647;pointer-events:none'
        document.body.append(swatch)
      })
      const { body: run } = await call('start_recording', { target: mode, ...args, ...name, window_size })
      const expectedLayout = mode === 'overview' || mode === 'seat_window' ? 'multi' : 'split'
      assert.equal(run.layout_mode, expectedLayout)
      await manager.locator(expectedLayout === 'split' ? '.workspace-split' : '.overview:not(.workspace-sidebar)').waitFor()
      if (window_size) {
        checkSize(run.window_size, window_size)
        let view = manager
        if (mode === 'seat_window') {
          const views = await Promise.all(app.windows().map(async page => ({
            page, context: await page.evaluate(() => window.nagi?.context()).catch(() => null)
          })))
          view = views.find(({context}) => context?.slotId === where.slot_id && !context.popover)?.page
        }
        assert.ok(view)
        const measured = await (await app.browserWindow(view)).evaluate(host => host.getContentBounds())
        assert.equal(run.window_size.width, measured?.width)
        assert.equal(run.window_size.height, measured?.height)
      } else assert.equal(run.window_size, undefined)
      assert.equal(run.capture_mode, {page:'canvas', overview:'canvas', nagi_window:'window', seat_window:'window'}[mode])
      if (index < 3) assert.equal(run.filename, index ? `步骤 1 (${index}).mp4` : '步骤 1.mp4')
      else assert.match(run.filename, /^Nagi-.*\.mp4$/)
      assert.ok((await call('list_recordings')).body.active.some(entry => entry.filename === run.filename))
      await delay(850)
      const { body: saved } = await call('stop_recording', { recording_id: run.recording_id })
      assert.equal(saved.filename, run.filename)
      assert.equal(saved.path, run.path)
      const mp4 = await readFile(saved.path)
      assert.equal(mp4.length, saved.bytes)
      assert.equal(mp4.toString('ascii', 4, 8), 'ftyp')
      assert.ok(saved.duration_ms > 0)
      const decoded = await player.evaluate(async base64 => {
        const video = document.createElement('video')
        const url = URL.createObjectURL(new Blob([Uint8Array.fromBase64(base64)], {type:'video/mp4'}))
        try {
          await new Promise((resolve, reject) => {
            video.onloadeddata = resolve
            video.onerror = () => reject(new Error(video.error?.message || 'Cannot decode MP4'))
            video.src = url
          })
          await new Promise((resolve, reject) => {
            video.onseeked = resolve
            video.onerror = () => reject(new Error(video.error?.message || 'Cannot seek MP4'))
            video.currentTime = Math.min(0.1, video.duration / 2)
          })
          const canvas = document.createElement('canvas')
          canvas.width = 32
          canvas.height = 32
          const ctx = canvas.getContext('2d')
          ctx.drawImage(video, 0, 0)
          return {width:video.videoWidth, height:video.videoHeight, pixel:[...ctx.getImageData(16,16,1,1).data]}
        } finally { video.removeAttribute('src'); video.load(); URL.revokeObjectURL(url) }
      }, mp4.toString('base64'))
      assert.deepEqual([decoded.width, decoded.height], [run.width, run.height])
      if (mode === 'overview') {
        assert.ok([40,206,114].every((value,i) => Math.abs(value-decoded.pixel[i]) < 20), JSON.stringify(decoded))
        await manager.evaluate(() => document.getElementById('recording-colour-check').remove())
      }
      mark('MCP 完成录制', { target: mode, filename: saved.filename, duration_ms: saved.duration_ms })
    }
    const seatSize = { width:820, height:560 }
    const resized = (await call('set_nagi_window_size', {target:'seat_window', slot_id:where.slot_id, ...seatSize})).body
    const actualSeat = (await call('list_nagi_windows')).body.windows.find(win => win.slot_id === where.slot_id)
    assert.deepEqual(actualSeat, resized)
    checkSize(resized, seatSize)
    mark('独立切换布局、调整主窗口和席位窗口，以及录制时自动准备窗口')
    for (const [kind, count] of [['recording', 4], ['screenshot', 3]]) {
      assert.equal((await call('list_nagi_media_files', { kind })).body.length, count)
    }
  } else if (process.argv.includes('--recording')) {
    await launch()
    const overview = await app.browserWindow(manager)
    await overview.evaluate(win => win.showInactive())
    await manager.evaluate(() => window.nagi.savePreferences({theme:'dark'}))
    await manager.locator('button.bar-settings[aria-expanded]').click()
    await manager.getByRole('button',{name:'MCP Tools',exact:true}).click()
    const reload = manager.locator('.pack-reload-button')
    const before = await reload.boundingBox()
    await reload.click()
    await manager.locator('.pack-reload-button[data-phase="done"]').waitFor()
    assert.deepEqual(await reload.boundingBox(),before)
    assert.equal(await manager.locator('.pack-action-notice').count(),0)
    assert.equal(await manager.getByRole('button',{name:'MCP 本机接入',exact:true}).count(),1)
    const layout=await manager.locator('.pack-heading').evaluate(el=>{
      const bounds=el.getBoundingClientRect(),title=el.firstElementChild.getBoundingClientRect()
      return {width:bounds.width,titleHeight:title.height,
        fits:[...el.querySelectorAll('button')].every(b=>b.getBoundingClientRect().right<=bounds.right+1)}
    })
    assert.ok(layout.fits && layout.titleHeight<28,JSON.stringify(layout))
    await manager.locator('.settings-drawer').screenshot({path:join(evidence,'toolset-reload.png')})
    await manager.locator('.pack-reload-button[data-phase="idle"]').waitFor()
    assert.deepEqual(await reload.boundingBox(),before)
    await manager.locator('.settings-close').click()
    mark('热重载提示、完整工具栏及 MCP 本机接入',layout)
    const a = target(await readySlot((await start('Recording', 'web', fixture.origin + '/tab-paint-a')).slot_id))
    await click(a,'a')
    await eventually(() => manager.evaluate(() => window.nagi.state()),
      desk => desk.slots.find(s => s.slot_id === a.slot_id)?.pages.some(p => p.title === 'Tab B' && p.ready), 'second tab')
    const pageRun = (await call('start_recording',{target:'page',...a})).body
    assert.ok(pageRun.recording_id, JSON.stringify(pageRun))
    await delay(850)
    await readPage("document.body.style.background = '#91643d'",'/tab-paint-a')
    await delay(1000)
    const pageMovie = (await call('stop_recording',{recording_id:pageRun.recording_id})).body
    await readPage("document.body.style.background = '#547896'",'/tab-paint-a')
    const opened = app.waitForEvent('window')
    await manager.locator('.bar-record-menu summary').click()
    await manager.getByRole('menuitem',{name:/录制整个席位窗口|Record seat window/}).click()
    const seat = await opened
    await manager.locator('.record-pill-bar').waitFor({timeout:15000})
    const tabs = seat.locator('.tab-label')
    await tabs.first().click()
    await delay(1000)
    const action = call('click_and_observe',{...a,selector:'button',ui:{selector:'output',text:'finished'}})
    await seat.locator('.tab-ai-flame').waitFor()
    await tabs.nth(1).click()
    await action
    await delay(900)
    await seat.getByRole('button',{name:'接管',exact:true}).click()
    await seat.getByRole('dialog',{name:'确认接管'}).getByRole('button',{name:'确认接管',exact:true}).click()
    await tabs.first().click()
    await delay(800)
    await manager.locator('.record-pill-bar').click()
    await manager.locator('.recording-toast-info').waitFor()
    const path = await manager.locator('.recording-toast-info [title]').getAttribute('title')
    const playerReady = app.waitForEvent('window')
    await app.evaluate(async ({BrowserWindow}) => {
      const player=new BrowserWindow({show:false, webPreferences:{backgroundThrottling:false}})
      await player.loadURL('about:blank')
    })
    const player = await playerReady
    for (const [label,file] of [['page',pageMovie.path],['window',path]]) {
      assert.ok(file)
      await copyFile(file,join(evidence,label+'.mp4'))
      const frames = await player.evaluate(async data => {
        const url = URL.createObjectURL(new Blob([Uint8Array.fromBase64(data)],{type:'video/mp4'}))
        const v = document.createElement('video')
        v.muted = true
        const event = name => new Promise((ok,fail) => { v.addEventListener(name,ok,{once:true});v.onerror=()=>fail(Error(v.error?.message)) })
        const loaded = event('loadedmetadata')
        v.src=url
        try {
          await loaded
          if(!Number.isFinite(v.duration) || v.duration<=0) throw Error('Invalid video duration')
          const canvas=document.createElement('canvas')
          canvas.width=320;canvas.height=180
          const ctx=canvas.getContext('2d')
          const samples=[]
          for(let i=1;i<18;i++){
            const sought=event('seeked')
            v.currentTime=v.duration*i/18; await sought
            ctx.drawImage(v,0,0,320,180)
            const center=[...ctx.getImageData(160,100,1,1).data].slice(0,3)
            const pixels=ctx.getImageData(0,0,320,180).data
            let flame=0
            for(let j=0;j<pixels.length;j+=4){
              if(pixels[j]>185 && pixels[j]>pixels[j+1]*1.3 && pixels[j+1]>pixels[j+2]*1.25)flame++
            }
            samples.push({center,flame})
          }
          v.currentTime=0; await v.play()
          await new Promise(ok=>setTimeout(ok,400))
          return {duration:v.duration,played:v.currentTime,samples}
        } finally { v.pause();v.removeAttribute('src');v.load();URL.revokeObjectURL(url) }
      },(await readFile(file)).toString('base64'))
      const hasColor=color=>frames.samples.some(({center})=>center.every((v,i)=>Math.abs(v-color[i])<18))
      assert.ok(hasColor([84,120,150]),JSON.stringify(frames))
      assert.ok(hasColor([145,100,61]),JSON.stringify(frames))
      assert.ok(frames.played>0.15)
      if(label==='window'){
        assert.ok(frames.samples.at(-1).center.every((v,i)=>Math.abs(v-[84,120,150][i])<18),JSON.stringify(frames))
        assert.ok(Math.max(...frames.samples.map(s=>s.flame))>Math.min(...frames.samples.map(s=>s.flame))+15,JSON.stringify(frames))
      } else assert.ok(Math.abs(frames.duration-pageMovie.duration_ms/1000)<0.05)
      mark(label+' recording loads, plays and seeks',{duration:frames.duration,played:frames.played})
    }
    await call('stop_slot',{slot_id:a.slot_id})
  } else if (process.argv.includes('--tab-paint')) {
    await launch()
    const overview = await app.browserWindow(manager)
    await overview.evaluate(win => win.showInactive())
    const seat = await readySlot((await start('Tab paint', 'web', fixture.origin + '/tab-paint-a')).slot_id)
    const a = target(seat)
    await click(a, 'a')
    await eventually(() => manager.evaluate(() => window.nagi.state()),
      desk => desk.slots.find(s => s.slot_id === a.slot_id)?.pages.some(p => p.title === 'Tab B' && p.ready), 'second page')
    const opened = app.waitForEvent('window')
    await manager.evaluate(where => window.nagi.openSeat(where.slot_id, where.page_id, false), a)
    const view = await opened
    const host = await app.browserWindow(view)
    await host.evaluate(win => { win.setContentSize(1000, 715); win.showInactive() })
    const tabs = view.locator('.tab-label')
    const toolbar = await view.locator('.browser-shell').elementHandle()
    const ring = view.locator('.tab-ai-flame')
    for (const index of [1, 0, 1, 0]) {
      await tabs.nth(index).click()
      assert.equal(await tabs.nth(index).getAttribute('aria-pressed'), 'true')
      assert.ok(await toolbar.evaluate(el => el === document.querySelector('.browser-shell')))
      await view.locator('.frame-viewport img').waitFor({timeout:12000})
      const image = PNG.sync.read(await view.screenshot({scale:'css',path:join(evidence, 'seat-tab-' + index + '.png')}))
      const color = index ? [145,100,61] : [84,120,150]
      for (const y of [96, 110, 180, 192]) {
        for (const fraction of [0.25, 0.5, 0.75]) {
          const actual = rgb(image, Math.floor(image.width * fraction), y)
          assert.ok(actual.every((channel, i) => Math.abs(channel-color[i]) < 8), JSON.stringify({index,y,actual,color}))
        }
      }
    }
    const action = call('click_and_observe', {...a,selector:'button',ui:{selector:'output',text:'finished'}})
    await view.locator('.control-lighting[data-lit="true"] + .browser-shell .tab-ai-flame').waitFor()
    await tabs.nth(1).click()
    assert.ok(await ring.evaluate(el => el.closest('.browser-tab').querySelector('.tab-label').textContent === 'Tab A'))
    assert.ok(await toolbar.evaluate(el => el.isConnected))
    await view.screenshot({path:join(evidence,'seat-active-other-tab.png')})
    assert.equal((await action).body.status,'ui_changed')
    await ring.waitFor({state:'hidden'})
    await view.locator('.control-lighting .light-top').waitFor({state:'hidden'})
    await view.getByRole('button',{name:'接管',exact:true}).click()
    await view.getByRole('dialog',{name:'确认接管'}).getByRole('button',{name:'确认接管',exact:true}).click()
    for (const index of [0, 1]) {
      await tabs.nth(index).click()
      await eventually(() => view.evaluate(() => window.nagi.state()), desk => desk.takeover?.page_id ===
        desk.slots.find(slot => slot.slot_id === a.slot_id)?.pages[index]?.page_id, 'mounted page')
      assert.ok(await toolbar.evaluate(el => el.isConnected))
      assert.equal(await host.evaluate(win => win.contentView.children.find(child => child.webContents !== win.webContents)?.webContents.getTitle()),
        index ? 'Tab B' : 'Tab A')
    }
    await call('stop_slot',{slot_id:a.slot_id})
    mark('真实席位双页签切换、内容区像素、自动化页签和整窗火焰同步')
  } else if (process.argv.includes('--tab-download')) {
    await launch()
    const answerTabPrompt = async (trigger, confirm) => {
      const opened = app.waitForEvent('window')
      await trigger()
      const promptWin = await opened
      const dialog = promptWin.getByRole('dialog', { name: '关闭 AI 标签页' })
      await dialog.waitFor()
      const cancelBtn = dialog.getByRole('button', { name: '取消', exact: true })
      const confirmBtn = dialog.getByRole('button', { name: '关闭标签页', exact: true })
      await cancelBtn.waitFor()
      await confirmBtn.waitFor()
      const detail = (await dialog.locator('.prompt-detail').textContent()) ?? ''
      const focused = await promptWin.evaluate(() => document.activeElement?.textContent?.trim())
      const closed = promptWin.waitForEvent('close')
      await (confirm ? confirmBtn : cancelBtn).click({ noWaitAfter: true }).catch(() => {})
      await closed
      return { detail, focused }
    }
    const openWindow = async (seat, takeover) => {
      const opened = app.waitForEvent('window')
      await manager.evaluate(({ seat, takeover }) => window.nagi.openSeat(seat.slot_id, seat.pages[0].page_id, takeover), { seat, takeover })
      return opened
    }
    const closeButton = (window, title) => window.getByRole('button', { name: `关闭标签页：${title}`, exact: true })
    const ai = await readySlot((await start('Tab Fixture AI', 'web')).slot_id)
    const aiTarget = target(ai)
    const aiTabs = () => state().then(desk => desk.slots.find(slot => slot.slot_id === ai.slot_id)?.pages)
    async function openPreview() {
      await click(aiTarget, '#preview')
      return (await eventually(aiTabs, pages => pages?.[1]?.ready && pages[1].title.includes('Preview'), 'AI preview tab'))[1]
    }
    const preview = await openPreview()
    const view = await openWindow(ai, false)
    const previewClose = closeButton(view, preview.title)
    const prompt = await answerTabPrompt(() => previewClose.click(), false)
    assert.equal(prompt.focused, '取消')
    assert.ok(prompt.detail.includes(preview.title))
    assert.equal((await aiTabs()).length, 2)
    await answerTabPrompt(() => previewClose.click(), true)
    await previewClose.waitFor({ state: 'detached' })
    assert.deepEqual((await aiTabs()).map(page => page.page_id), [aiTarget.page_id])
    const nextPreview = await openPreview()
    await view.getByRole('button', { name: nextPreview.title, exact: true }).click()
    await view.getByRole('button', { name: '接管', exact: true }).click()
    await view.getByRole('dialog', { name: '确认接管' }).getByRole('button', { name: '确认接管', exact: true }).click()
    await view.getByRole('button', { name: '交还', exact: true }).waitFor()
    await answerTabPrompt(() => closeButton(view, nextPreview.title).click(), true)
    await eventually(() => view.evaluate(() => window.nagi.state()),
      result => result.takeover?.page_id === aiTarget.page_id && result.slots.find(slot => slot.slot_id === ai.slot_id)?.pages.length === 1,
      'AI active tab closes and next tab remains under human control')
    const aiHost = await app.browserWindow(view)
    await aiHost.evaluate(window => window.setContentSize(900, 650))
    assert.deepEqual(await aiHost.evaluate(async window => {
      const page = window.contentView.children.find(view => view.webContents !== window.webContents).webContents
      return page.executeJavaScript('({ width: innerWidth, height: innerHeight })')
    }), ai.viewport)
    const aiClosed = view.waitForEvent('close')
    await answerTabPrompt(() => closeButton(view, ai.pages[0].title).click(), true)
    await aiClosed
    assert.equal(await aiTabs(), undefined)
    mark('AI 标签页查看和接管下均需确认，取消保留页面，关闭活动页切回相邻页，末页关闭窗口')

    const personalUrl = fixture.origin + '/?personal-downloads=1'
    const personal = await manager.evaluate(url => window.nagi.startPersonal(url), personalUrl)
    const personalPage = await readySlot(personal.slot_id)
    const browser = await openWindow(personalPage, true)
    const host = await app.browserWindow(browser)
    const personalLayout = () => host.evaluate(async window => {
      const view = window.contentView.children.find(view => view.webContents !== window.webContents)
      return { bounds: view.getBounds(), window: window.getContentBounds(),
        page: await view.webContents.executeJavaScript('({ width: innerWidth, height: innerHeight, narrow: matchMedia("(max-width: 1000px)").matches })') }
    })
    const wide = await eventually(personalLayout, layout => layout.page.width === layout.window.width - 8, 'personal viewport fills window')
    assert.equal(wide.page.narrow, false)
    await host.evaluate(window => window.setContentSize(900, 650))
    const small = await eventually(personalLayout, layout => layout.window.width === 900 && layout.page.width === 892 && layout.page.narrow,
      'personal viewport reflows at 900px')
    assert.deepEqual(small.bounds, { x: 4, y: 90, width: 892, height: 556 })
    assert.equal(small.page.height, 556)
    const screenshot = await call('screenshot', target(personalPage))
    const png = Buffer.from(screenshot.value.content[1].data, 'base64')
    assert.deepEqual([screenshot.body.width, screenshot.body.height, screenshot.body.scale], [892, 556, 1])
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [892, 556])
    await writeFile(join(evidence, 'personal-900.png'), png)
    mark('个人浏览填满工具栏下方区域，缩窗后网页断点生效，AI 标签仍使用固定视口')
    const zip = async (directory, filename, files) => {
      const output = join(userData, filename)
      await promisify(execFile)('/usr/bin/zip', ['-q', output, ...files], { cwd: directory })
      return readFile(output)
    }
    const extensionFiles = join(userData, 'archive-fixture')
    await mkdir(extensionFiles)
    await writeFile(join(extensionFiles, 'manifest.json'), JSON.stringify({
      name: 'Download fixture', version: '1.2', manifest_version: 3,
      chrome_url_overrides: { newtab: 'start.html' }
    }))
    await writeFile(join(extensionFiles, 'start.html'), '<title>Extension starting page</title><h1>Extension starting page</h1>')
    const crxHeader = Buffer.alloc(12)
    crxHeader.write('Cr24')
    crxHeader.writeUInt32LE(3, 4)
    await writeFile(join(extensionFiles, 'fixture.crx'), Buffer.concat([
      crxHeader, await zip(extensionFiles, 'inside.zip', ['manifest.json', 'start.html'])
    ]))
    await writeFile(join(extensionFiles, 'instructions.html'), '<p>Fixture instructions</p>')
    const wrapped = await zip(extensionFiles, 'wrapped.zip', ['fixture.crx', 'instructions.html'])
    await writeFile(join(extensionFiles, 'manifest.json'), '{"name":"ordinary metadata","version":"1.2"}')
    fixture.downloads.set('/ordinary.zip', await zip(extensionFiles, 'ordinary.zip', ['manifest.json']))
    fixture.downloads.set('/wrapped.zip', wrapped)
    await host.evaluate((window, { plain, extension }) => {
      const contents = window.contentView.children.find(view => view.webContents !== window.webContents).webContents
      contents.downloadURL(plain)
      return contents.executeJavaScript(`(() => {
        const link = document.createElement('a')
        link.href = ${JSON.stringify(extension)}
        link.target = '_blank'
        document.body.append(link)
        link.click()
        link.remove()
      })()`, true)
    }, { plain: fixture.origin + '/ordinary.zip', extension: fixture.origin + '/wrapped.zip' })
    const popoverOpened = app.waitForEvent('window')
    await browser.getByRole('button', { name: '下载', exact: true }).click()
    const popover = await popoverOpened
    const ordinaryRow = popover.getByRole('listitem').filter({ hasText: 'ordinary.zip' })
    await ordinaryRow.getByText(/普通压缩包/).waitFor()
    assert.equal(await ordinaryRow.getByRole('button', { name: '安装扩展' }).count(), 0)
    const extensionRow = popover.getByRole('listitem').filter({ hasText: 'wrapped.zip' })
    const install = extensionRow.getByRole('button', { name: '安装扩展', exact: true })
    await install.waitFor()
    const downloaded = join(userData, 'downloads', 'wrapped.zip')
    await rm(downloaded)
    await install.click()
    await extensionRow.getByRole('alert').waitFor()
    await writeFile(downloaded, wrapped)
    await install.click()
    await extensionRow.getByText('扩展已安装', { exact: true }).waitFor()
    assert.ok((await browser.evaluate(id => window.nagi.extensions(id), personal.slot_id))
      .some(ext => ext.name === 'Download fixture' && ext.version === '1.2'))
    await popover.screenshot({ path: join(evidence, 'downloads.png') })
    await popover.keyboard.press('Escape')
    mark('下载列表辨别普通 ZIP 和内含 CRX 的 ZIP，安装失败可见且可重试，成功后 Chromium 已载入扩展')

    await browser.getByRole('button', { name: '新建标签页' }).click()
    await browser.getByRole('button', { name: '空白页', exact: true }).waitFor()
    await closeButton(browser, personalPage.pages[0].title).click()
    await closeButton(browser, personalPage.pages[0].title).waitFor({ state: 'detached' })
    assert.equal((await browser.evaluate(() => window.nagi.state())).takeover?.slot_id, personal.slot_id)
    await browser.screenshot({ path: join(evidence, 'personal-tabs.png') })
    await closeButton(browser, '空白页').click({ timeout: 5000 })
    await eventually(async () => browser.isClosed() ? true : {
      error: await browser.getByRole('alert').allTextContents(),
      tabs: (await state()).slots.find(slot => slot.slot_id === personal.slot_id)?.pages
    }, result => result === true, 'last personal tab closes its window')
    assert.equal((await state()).slots.some(slot => slot.slot_id === personal.slot_id), false)
    assert.equal(await app.evaluate(() => globalThis.tabPrompts.length), 4)
    mark('个人浏览关闭后台标签保留活动页，关闭最后一页直接关窗，全程无确认')

    await manager.getByRole('button', { name: '设置', exact: true }).click()
    await manager.getByRole('button', { name: '常规与工作区', exact: true }).click()
    const extensionStart = manager.locator('#personal-start-extension')
    await extensionStart.selectOption({ label: 'Download fixture' })
    await manager.getByText('已保存', { exact: true }).waitFor()
    const installed = (await manager.evaluate(() => window.nagi.installedExtensions()))
      .find(item => item.name === 'Download fixture')
    assert.equal(JSON.parse(await readFile(join(userData, 'preferences.json'), 'utf8')).personal_start_extension, installed.id)
    const currentSettings = (await call('get_nagi_settings')).body
    assert.equal(currentSettings.startup_extension_id, installed.id)
    assert.equal(currentSettings.startup_extension_active, true)
    assert.ok(currentSettings.mcp.url.endsWith('/mcp'))
    assert.equal(Object.hasOwn(currentSettings.mcp, 'token'), false)
    const changed = (await call('set_nagi_preferences', { theme: 'dark', startup_url: fixture.origin })).body
    assert.equal(changed.startup_extension_id, installed.id)
    await manager.getByRole('radio', { name: '夜间' }).waitFor()
    await eventually(() => manager.getByRole('radio', { name: '夜间' }).getAttribute('aria-checked'),
      selected => selected === 'true', 'MCP theme update reflected in open settings')
    assert.equal((await call('update_browser_extension', { extension_id: installed.id, pinned: false })).body.extensions
      .find(item => item.id === installed.id).pinned, false)
    const fromExtension = await manager.evaluate(() => window.nagi.startPersonal())
    assert.match(fromExtension.pages[0].url, /^chrome-extension:\/\/[a-z]+\/start\.html$/)
    assert.ok((await call('list_seat_browser_extensions', { slot_id: fromExtension.slot_id })).body.extensions
      .some(item => item.name === 'Download fixture'))
    const withStart = await openWindow(fromExtension, true)
    await withStart.getByRole('button', { name: '新建标签页' }).click()
    await eventually(async () => (await state()).slots.find(slot => slot.slot_id === fromExtension.slot_id)?.pages,
      pages => pages?.length === 2 && pages.every(page => page.url === fromExtension.pages[0].url && page.ready), 'extension-backed new tab')
    await call('update_browser_extension', { extension_id: installed.id, enabled: false })
    await withStart.getByRole('button', { name: '新建标签页' }).click()
    await withStart.getByRole('button', { name: '空白页', exact: true }).waitFor()
    mark('个人浏览可保存扩展起始页，启动和新标签页使用扩展，停用时恢复空白新标签页')
    await call('set_nagi_preferences', { startup_extension_id: installed.id }, 'operation_failed')
    assert.equal((await call('set_nagi_preferences', { startup_extension_id: null })).body.startup_extension_id, null)
    assert.equal((await call('remove_browser_extension', { extension_id: installed.id })).body.extensions
      .some(item => item.id === installed.id), false)
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
    }, downloaded)
    const viaPicker = (await call('install_browser_extension')).body.extension
    assert.equal(viaPicker.name, 'Download fixture')
    assert.ok(Array.isArray((await call('list_chrome_extensions')).body.extensions))
    mark('MCP 读取和保存当前设置，实时更新桌面，控制扩展启用和固定，从文件选择器安装并移除扩展')
  } else if (process.argv.includes('--site-notices')) {
    await launch()
    const seat = target(await readySlot((await start('Notice WOS')).slot_id))
    const other = target(await readySlot((await start('Notice other', 'web', fixture.origin + '/cold-input')).slot_id))
    const active = async () => (await state()).slots.find(s => s.slot_id === seat.slot_id).pages[0].site_notice
    const journal = async () => (await call('read_diagnostics', { ...seat, kind: 'site_notice' })).body.events
    const foreground = front()
    await readPage("document.body.insertAdjacentHTML('beforeend','<div class=el-message-box hidden>会话失效或无法连接到云，是否退出登录页面？</div><div role=alert>已完成</div>')")
    await eventually(active, value => value?.code === 'notification' && !value.blocking, 'ordinary notification')
    const prior = (await journal()).at(-1).seq
    const delivery = call('read_diagnostics', { ...seat, kind: 'site_notice', after: prior, wait_ms: 2000 })
    const startTime = Date.now()
    await readPage("document.querySelector('.el-message-box').hidden=false")
    await eventually(active, value => value?.code === 'session_expired' && value.blocking, 'visible session expiry')
    assert.equal((await delivery).body.events[0]?.message, 'session_expired')
    const detectedMs = Date.now() - startTime
    await manager.getByText('会话失效，需重新登录', { exact: true }).waitFor()
    await click(other, '#increment')
    assert.equal(await inspectText(other, '#count'), '1')
    await call('click_point', { ...seat, x: 1, y: 1 }, 'session_expired')
    assert.equal((await call('query_page_state', seat)).body.site_notice.code, 'session_expired')
    assert.equal((await call('read_diagnostics', { ...other, kind: 'site_notice' })).body.events.length, 0)
    assert.equal((await journal()).filter(e => e.message === 'session_expired').length, 1)
    await readPage("document.querySelector('.el-message-box').remove();document.querySelector('[role=alert]').remove()")
    await eventually(active, value => !value, 'notice cleared')
    assert.equal((await journal()).at(-1).message, 'cleared')
    await readPage(`(() => {
      const frame = document.createElement('iframe')
      frame.id = 'notice-loading-test'
      frame.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;z-index:999999'
      frame.srcdoc = '<div class="el-loading-mask" style="position:fixed;inset:0">数据正在加载，请稍后</div>'
      document.body.append(frame)
    })()`)
    await eventually(active, value => value?.code === 'loading' && value.blocking, 'same-origin foreground loading mask')
    await readPage("document.getElementById('notice-loading-test').hidden=true;document.getElementById('notice-loading-test').style.display='none'")
    await eventually(active, value => !value, 'hidden frame no longer blocks')
    assert.equal(front(), foreground)
    mark('Background top-level notice, guarded writes, isolated seats, deduplicated journal and clear', { detected_ms: detectedMs, elapsed_ms: Date.now()-startTime })
  } else if (sharedControlOnly) {
    await launch()
    await manager.getByRole('heading', { name: '暂无运行中的席位' }).waitFor()
    const durations = {}
    const step = async (name, action) => {
      const started = performance.now()
      try {
        return await action()
      } finally {
        durations[name] = Math.round(performance.now() - started)
      }
    }
    const suffix = '/?shared=active'
    const active = await step('open_active_page', async () =>
      target(await readySlot((await start('Shared control', 'web', fixture.origin + suffix)).slot_id)))
    const other = await step('open_other_seat', async () =>
      target(await readySlot((await start('Background seat', 'web', fixture.origin + '/?shared=other')).slot_id)))
    const readActive = () => readPage("({ active: document.activeElement.id, draft: document.querySelector('#draft').value, " +
      "inputs: window.realInputs, marker: window.memoryMarker, hasFocus: document.hasFocus() })", suffix)
    const before = await readActive()
    const desktop = await step('takeover_from_overview', async () => {
      const result = await takeOverFromOverview(manager.locator('[data-slot="Shared control"]'))
      await result.getByText('协同操作', { exact: true }).waitFor()
      return result
    })
    const host = await app.browserWindow(desktop)
    const mountedId = () => host.evaluate(window =>
      window.contentView.children.find(view => view.webContents && view.webContents !== window.webContents)?.webContents.id)
    const mountedPage = async () => (await desktop.evaluate(() => window.nagi.state())).takeover?.page_id
    assert.equal(await mountedId(), before.id)
    assert.equal(await mountedPage(), active.page_id)
    await step('desktop_input_during_mcp_observation', async () => {
      await host.evaluate(window => {
        window.show()
        window.focus()
      })
      await eventually(() => host.evaluate(window => window.isFocused()), Boolean, 'selected desktop seat')
      const observation = call('click_and_observe', {
        ...active, selector: '#delay', receipt: { url: fixture.origin + '/delayed', method: 'GET', response_fields: { ok: true }, timeout_ms: 3500 }
      })
      try {
        await desktop.locator('.seat-mode-label[data-busy="true"]').filter({ hasText: /^协同操作$/ }).waitFor()
        await host.evaluate(async (window, id) => {
          const view = window.contentView.children.find(view => view.webContents?.id === id)
          const contents = view.webContents
          contents.focus()
          const point = await contents.executeJavaScript("(() => {" +
            "const bounds = document.getElementById('draft').getBoundingClientRect();" +
            "return { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 }" +
            "})()")
          const zoom = contents.getZoomFactor()
          const position = { x: Math.round(point.x * zoom), y: Math.round(point.y * zoom) }
          for (const type of ['mouseDown', 'mouseUp']) {
            contents.sendInputEvent({ type, ...position, button: 'left', clickCount: 1 })
          }
          contents.sendInputEvent({ type: 'char', keyCode: 'H' })
        }, before.id)
        await eventually(readActive, page => page?.value.draft === 'H' && page.value.inputs === 1, 'trusted desktop input')
      } finally {
        assert.equal((await observation).body.dispatched, true)
      }
    })
    await step('mcp_same_page', async () => {
      await type(active, 'AI')
      assert.equal((await readActive()).value.draft, 'HAI')
      assert.equal(await mountedPage(), active.page_id)
    })
    await step('mcp_background_tab', async () => {
      await click(active, '#preview')
      const tabs = () => state().then(result => result.slots.find(slot => slot.slot_id === active.slot_id).pages)
      const pages = await eventually(tabs, value => value.some(page => page.opener_id === active.page_id && page.ready),
        'same-seat background tab')
      assert.match(await inspectText({ ...active, page_id: pages.find(page => page.opener_id === active.page_id).page_id }, 'p'),
        /^Preview for/)
      assert.equal(await mountedPage(), active.page_id)
    })
    await step('mcp_other_seat', async () => {
      await click(active, '#draft')
      await click(other, '#increment')
      assert.equal(await inspectText(other, '#count'), '1')
      assert.equal(await inspectText(active, '#count'), '0')
      const page = await readActive()
      assert.equal(await mountedId(), before.id)
      assert.equal(await mountedPage(), active.page_id)
      assert.equal(page.value.active, 'draft')
      assert.equal(page.value.hasFocus, true)
      assert.equal(await host.evaluate(window => window.isFocused()), true)
    })
    await step('release_same_page', async () => {
      await desktop.getByRole('button', { name: '交还', exact: true }).click()
      await eventually(async () => (await state()).slots.find(slot => slot.slot_id === active.slot_id)?.controller,
        value => value === 'codex', 'background control restored')
      assert.equal(await mountedId(), undefined)
      const after = await readActive()
      assert.equal(after.id, before.id)
      assert.equal(after.value.marker, before.value.marker)
      assert.equal(after.value.draft, 'HAI')
      await click(active, '#increment')
      assert.equal(await inspectText(active, '#count'), '1')
    })
    mark('桌面接管、可信键鼠与同页 MCP 共享，后台标签与其他席位不抢焦点，交还后同页继续操作',
      { webContentsId: before.id, elapsed_ms: durations })
  } else if (pageStateOnly) {
    await launch()
    await manager.getByRole('heading', { name: '暂无运行中的席位' }).waitFor()
    await exercisePageState({ fixture, evidence, userData, call, readySlot, target, mark, front, click, type, manager, eventually, app,
      key: (where, key) => call('press_key', { ...where, key }) })
  } else {
  if (!legacy && !vertical) {
    const hasWosLogin = async () => (await mcp.listTools()).tools.some(tool => tool.name === 'wos_login')
    await launch()
    assert.equal(await hasWosLogin(), false)
    await closeMcp()
    await closeApp()
    const initialConfig = { wos_root: join(userData, 'wos-fixture'),
      username_selector: '#username', password_selector: '#password', submit_selector: '#submit',
      terminal: { hash: '#/main', selector: '.data-item.card-item', text: 'WellinFusion' } }
    await writeFile(loginConfig, JSON.stringify(initialConfig), { mode: 0o644 })
    await launch()
    assert.equal(await hasWosLogin(), false)
    await closeMcp()
    await closeApp()
    await rm(loginConfig)
    await writeFile(loginConfig, JSON.stringify(initialConfig), { mode: 0o600 })
  }
  const build = await launch()
  if (!legacy && !vertical) {
    assert.equal(build.pid, appProcess.pid)
    assert.deepEqual(await app.evaluate(({ app }) => ({
      data: app.getPath('userData'), override: process.env.NAGI_WOS_LOGIN_CONFIG ?? null
    })), { data: userData, override: null })
    assert.ok((await mcp.listTools()).tools.some(tool => tool.name === 'wos_login'))
    mark('无登录环境变量冷启，默认资料下仅受信任的 0600 配置启用同进程 MCP 受管工具')
  }
  assert.ok((await mcp.listTools()).tools.some((tool) => tool.name === 'screenshot'))
  await manager.getByRole('heading', { name: '暂无运行中的席位' }).waitFor()
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()), false)
  if (!legacy && process.platform === 'darwin') {
    const reopened = await app.evaluate(({ app, BrowserWindow }) => {
      const host = BrowserWindow.getAllWindows()[0]
      app.emit('activate', {}, false)
      const shown = host.isVisible()
      host.close()
      const hidden = !host.isVisible()
      app.emit('activate', {}, false)
      const reopened = host.isVisible()
      host.hide()
      return [shown, hidden, reopened]
    })
    assert.deepEqual(reopened, [true, true, true])
    mark('后台冷启后激活管理窗口，关闭窗口后再次激活同一窗口')
  }
  const before = front()
  if (!vertical) {
    if (!legacy) {
      const fixtureNames = ['Proxy WOS', 'Proxy Web']
      const partitions = fixtureNames.map(name => 'persist:nagi-' + createHash('sha256').update(name).digest('hex'))
      const proxyCheck = async () => app.evaluate(async ({ session }, partitions) => {
        const result = []
        for (const key of partitions) {
          const partition = session.fromPartition(key)
          result.push(await partition.resolveProxy('http://proxy-check.invalid/'))
        }
        return result
      }, partitions)
      const baseline = await proxyCheck()
      const proxyWos = await start(fixtureNames[0], 'wos')
      const proxyWeb = await start(fixtureNames[1], 'web')
      assert.deepEqual(await proxyCheck(), ['DIRECT', baseline[1]])
      await call('stop_slot', { slot_id: proxyWos.slot_id })
      await call('stop_slot', { slot_id: proxyWeb.slot_id })
      mark('WOS 分区启动前使用直连，普通网页分区的代理策略保持原样')
    }
    const coldSlots = await Promise.all(['Cold A', 'Cold B'].map(name => start(name, 'web', fixture.origin + '/cold-input')))
    const [coldA, coldB] = await Promise.all(coldSlots.map(async slot => target(await readySlot(slot.slot_id))))
    await click(coldA, '#increment')
    await eventually(() => inspectText(coldA, '#count'), value => value === '1', 'first hidden click A')
    assert.equal(await inspectText(coldB, '#count'), '0')
    await click(coldB, '#increment')
    await eventually(() => inspectText(coldB, '#count'), value => value === '1', 'first hidden click B')
    await click(coldA, '#draft')
    await click(coldB, '#draft')
    await type(coldA, 'A only')
    await type(coldB, 'B only')
    assert.equal(await inspectText(coldA, '#typed'), 'A only')
    assert.equal(await inspectText(coldB, '#typed'), 'B only')
    assert.equal(await inspectText(coldA, '#count'), '1')
    assert.equal(await inspectText(coldB, '#count'), '1')
    assert.equal(front(), before)
    for (const slot of coldSlots) await call('stop_slot', { slot_id: slot.slot_id })
    mark('两席隐藏冷启动首次可信点击无须截图，键盘焦点独立')
  }
  const slot = await start('Account A')
  const a = target(await readySlot(slot.slot_id))
  if (!vertical) {
    const root = join(userData, 'wos-fixture')
    const gateDir = join(root, 'wos4-artifacts', 'scripts')
    await mkdir(gateDir, { recursive: true })
    await writeFile(join(gateDir, 'wos4'), `#!/usr/bin/env python3
import argparse, json, sys
from pathlib import Path
if sys.argv[-2:] == ['lock', 'Status']:
    print(Path(sys.argv[2], 'lock-fixture.json').read_text())
    sys.exit(0)
if sys.argv[3:5] == ['browser', 'check-nagi-lease']:
    args = dict(zip(sys.argv[5::2], sys.argv[6::2]))
    accepted = json.loads(Path(sys.argv[2], 'native-binding.json').read_text())
    row = accepted.get(args['--session'])
    scope = args.pop('--wos-scope', None)
    intent = args.pop('--wos-intent', None)
    suffix = args.pop('--security-suffix', None)
    editor_target = args.pop('--editor-target', None)
    editor_operation = args.pop('--editor-operation-id', None)
    page_state_target = args.pop('--page-state-target', None)
    page_state_action = args.pop('--page-state-action', None)
    property_target = args.pop('--property-target', None)
    property_action = args.pop('--property-action', None)
    property_ticket = args.pop('--property-ticket', None)
    property_dispatch = sys.argv[-1] == '--property-dispatch'
    secondary = sys.argv[-1] == '--security-secondary-auth'
    allow = Path(sys.argv[2], 'navigation-permit.txt')
    security = Path(sys.argv[2], 'security-read-permit.txt')
    secondary_allowed = Path(sys.argv[2], 'security-secondary-permit.txt').exists()
    editor_file = Path(sys.argv[2], 'editor-probe-permit.json')
    declared_editor = json.loads(editor_file.read_text()).get(editor_target) if editor_file.exists() else None
    save_file = Path(sys.argv[2], 'worker-save-permit.json')
    if scope == 'editor-save':
        declared_editor = json.loads(save_file.read_text()).get(editor_operation) if save_file.exists() else None
    state_file = Path(sys.argv[2], 'page-state-permit.json')
    declared_state = json.loads(state_file.read_text()).get(page_state_action) if state_file.exists() else None
    property_file = Path(sys.argv[2], 'property-roundtrip-permit.json')
    declared_property = json.loads(property_file.read_text()).get(property_action) if property_file.exists() else None
    ticket_file = Path(sys.argv[2], 'used-property-ticket-' + (property_ticket or 'none'))
    property_allowed = (declared_property is not None and property_target == 'backend-function:fixture/INagiEditorProbe'
        and ((property_action == 'inspect' and not property_ticket and intent == 'Inspect') or
             (property_action != 'inspect' and property_ticket == 'ticket-' + property_action and intent == 'Operate'
              and not ticket_file.exists())))
    scope_allowed = ((scope == 'navigation' and allow.exists()) or
                     (scope == 'editor-probe' and declared_editor is not None) or
                     (scope == 'editor-save' and editor_target == 'backend-function:fixture/INagiEditorProbe' and declared_editor is not None) or
                     (scope == 'calculation-property-roundtrip' and property_allowed) or
                     (scope == 'page-state' and page_state_target == 'fixture-lock:monaco' and declared_state is not None
                      and intent == ('Inspect' if page_state_action == 'inspect-properties' else 'Operate')) or
                     (scope == 'security-read' and suffix in ('01', '02', '03') and security.exists()
                      and (not secondary or (intent == 'Operate' and secondary_allowed))))
    good = row == args and (scope is None or (intent in ('Inspect', 'Operate') and scope_allowed))
    if good and scope == 'calculation-property-roundtrip' and property_dispatch:
        ticket_file.touch(exist_ok=False)
    print(json.dumps({'status': 'pass' if good else 'fail', 'operator': 'codex', 'session': args['--session'],
                      'scope': scope, 'intent': intent, 'suffix': suffix, 'secondary_auth': secondary and secondary_allowed,
                      'editor_target': editor_target, 'editor_object_id': declared_editor['object_id'] if declared_editor else None,
                      'editor': declared_editor, 'page_state_target': page_state_target,
                      'page_state_action': page_state_action, 'page_state': declared_state,
                      'property_target': property_target, 'property_action': property_action, 'property_roundtrip': declared_property}))
    sys.exit(0 if good else 1)
p = argparse.ArgumentParser()
p.add_argument('--repo-root', required=True)
p.add_argument('command', choices=['preflight'])
p.add_argument('--wos4', action='store_true', required=True)
for flag in ('intent', 'scope', 'task-path', 'session', 'owner', 'context-id', 'lease-id', 'generation', 'expected-url'):
    p.add_argument('--' + flag, required=True)
a = p.parse_args()
assert a.scope == 'navigation' and (a.task_path, a.session, a.owner, a.context_id, a.generation) == ('fixture-task','fixture-slot','fixture-owner','fixture-context','1')
assert a.expected_url.startswith('http://127.0.0.1:')
passed = a.lease_id == 'fixture-lease' and not (a.intent == 'Operate' and a.expected_url.endswith('operate-denied'))
print(json.dumps({'intent': a.intent, 'wos4Mode': a.wos4, 'status': 'pass' if passed else 'fail', 'results': [
    {'name': 'wos4.stageGate', 'status': 'pass' if passed else 'fail', 'message': 'PRIVATE_FIXTURE_GATE'}]}))
sys.exit(0 if passed else 1)
`, { mode: 0o700 })
    const configPath = join(userData, 'wos-diagnostic.json')
    async function diagnose(entry, overrides = {}, keep = false, allowSaved = false) {
      await writeFile(configPath, JSON.stringify({ wosRoot: root, taskPath: 'fixture-task', session: 'fixture-slot',
        owner: 'fixture-owner', contextId: 'fixture-context', leaseId: 'fixture-lease', generation: 1,
        entryUrl: fixture.origin + entry, ...overrides }), { mode: 0o600 })
      const result = await promisify(execFile)(process.execPath, ['scripts/wos-login-diagnostic.mjs', configPath, ...(keep ? ['--keep-slot'] : []), ...(allowSaved ? ['--allow-saved-profile'] : [])], {
        env: { ...process.env, NAGI_DATA_DIR: userData }, timeout: 45000
      }).catch(error => error)
      assert.equal(result.stderr, '')
      assert.doesNotMatch(result.stdout, /PRIVATE_FIXTURE|127\.0\.0\.1|fixture-lease|diagnostic-response/)
      const report = JSON.parse(result.stdout)
      const active = (await state()).slots.filter(slot => slot.profile_id.startsWith('wos-diagnostic-'))
      assert.deepEqual(active.map(({ slot_id, profile_id, cell }) => ({ slotId: slot_id, name: profile_id, number: cell + 1 })),
        report.slot ? [report.slot] : [])
      if (!legacy) assert.equal((await state()).profiles.some(profile => profile.profile_id.startsWith('wos-diagnostic-')), false)
      assert.ok((await state()).slots.some(slot => slot.slot_id === a.slot_id))
      return { report, exitCode: result.code ?? 0 }
    }
    const denied = await diagnose('/diagnostic-login', { leaseId: 'invalid' })
    assert.deepEqual(denied, { report: { status: 'failed', cleanup: 'not_started', stage: 'preflight_inspect' }, exitCode: 1 })
    const operateDenied = await diagnose('/diagnostic-login?case=operate-denied')
    assert.deepEqual(operateDenied, { report: { status: 'failed', cleanup: 'not_started', stage: 'preflight_operate' }, exitCode: 1 })
    if (legacy) {
      const refused = await diagnose('/diagnostic-login')
      assert.deepEqual(refused, { report: { status: 'failed', cleanup: 'not_started', stage: 'mcp_temporary_slot_required' }, exitCode: 1 })
    }
    const success = await diagnose('/diagnostic-login?secret=PRIVATE_FIXTURE_ENTRY', { responsePath: '/diagnostic-response' }, false, legacy)
    assert.equal(success.exitCode, 0, JSON.stringify(success.report))
    assert.equal(success.report.login.observed, true)
    assert.deepEqual(success.report.viewport, { width: 1920, height: 1080, dpr: 1, scale: 1 })
    assert.deepEqual(success.report.response, { http: 200, state: 'available', bytes: 34, truncated: false, html: false, json: true })
    assert.ok(success.report.diagnostics.counts.console > 0 && success.report.diagnostics.counts.exception > 0)
    assert.equal(success.report.cleanup, 'confirmed')
    const noLogin = await diagnose('/diagnostic-not-login', {}, true)
    assert.equal(noLogin.exitCode, 1)
    assert.equal(noLogin.report.stage, 'login_evidence')
    assert.equal(noLogin.report.response.http, 200)
    assert.equal(noLogin.report.login.passwordField, false)
    assert.equal(noLogin.report.cleanup, 'confirmed')
    const lookalike = await diagnose('/diagnostic-lookalike', {}, true)
    assert.equal(lookalike.exitCode, 1)
    assert.equal(lookalike.report.stage, 'login_evidence')
    assert.deepEqual(lookalike.report.login, { passwordField: true, signInControl: true, platformTitle: false, observed: false })
    assert.equal(lookalike.report.cleanup, 'confirmed')
    const retained = await diagnose('/diagnostic-login', {}, true)
    assert.equal(retained.exitCode, 0)
    assert.equal(retained.report.response.html, true)
    assert.equal(retained.report.cleanup, 'retained')
    assert.equal(retained.report.slot.number, 2)
    const retainedTitle = legacy ? retained.report.slot.name : `WOS 4.5席位 ${retained.report.slot.number}`
    await manager.locator(`[data-slot="${retained.report.slot.name}"]`).getByRole('heading', { name: retainedTitle, exact: true }).waitFor()
    if (legacy) {
      assert.equal(retained.report.profileStorage, 'saved')
      assert.ok((await state()).profiles.some(profile => profile.profile_id === retained.report.slot.name))
    }
    if (!legacy) {
      const second = target(await readySlot(retained.report.slot.slotId))
      const proof = await call('inspect_wos_seat', { ...second, expected_origin: fixture.origin, selector: 'input[type=password]' })
      const existing = await call('inspect_wos_seat', { ...a, expected_origin: fixture.origin, selector: '#draft' })
      assert.equal(proof.body.hit, true)
      assert.equal(existing.body.hit, true)
      assert.equal(proof.body.pid, existing.body.pid)
      assert.equal(proof.body.instance_id, existing.body.instance_id)
      assert.notEqual(proof.body.storage_id, existing.body.storage_id)
      assert.notEqual(proof.body.page_id, existing.body.page_id)
      assert.equal((await call('inspect_wos_seat', { ...second, expected_origin: fixture.origin, selector: '#missing' })).body.hit, false)
      await call('inspect_wos_seat', { ...second, expected_origin: 'https://other.invalid' }, 'wos_seat_mismatch')
      await call('inspect_wos_seat', { ...second, page_id: a.page_id, expected_origin: fixture.origin }, 'page_not_found')
      const runtime = ({ pid, instance_id, storage_id, slot_id, page_id }) => ({ pid, instance_id, storage_id, slot_id, page_id })
      const bindings = [existing.body, proof.body].map((seat, index) => ({
        session: `session-${index}`, taskPath: `fixture-task-${index}`, operator: 'fixture-operator', owner: `owner-${index}`,
        contextId: `context-${index}`, leaseId: `PRIVATE_FIXTURE_LEASE_${index}`, generation: 1, runtime: runtime(seat)
      }))
      const lock = { status: 'ok', adapter: 'macos-v1', exists: true, pendingTransaction: false,
        sessions: {}, account_locks: {} }
      for (const binding of bindings) {
        const account = `PRIVATE_FIXTURE_${binding.session}`
        lock.sessions[binding.session] = { account, execution_context: { state: 'active', kind: 'main',
          context_id: binding.contextId, owner: binding.owner, lease_id: binding.leaseId, generation: binding.generation } }
        lock.account_locks[account] = { state: 'locked', owner: binding.operator, session: binding.session, task: binding.taskPath }
      }
      const lockFile = join(root, 'lock-fixture.json')
      await writeFile(lockFile, JSON.stringify(lock))
      function verify(index, overrides = {}) {
        const input = JSON.stringify({ wosRoot: root, session: bindings[index].session, bindings, expectedOrigin: fixture.origin,
          selector: index ? 'input[type=password]' : '#draft', groupSelector: '#wos-group', ...overrides })
        let stdout
        try {
          stdout = execFileSync(process.execPath, ['scripts/verify-wos-seat.mjs'], {
            encoding: 'utf8', input, env: { ...process.env, NAGI_DATA_DIR: userData }, timeout: 12000
          })
        } catch (error) {
          assert.equal(error.status, 1)
          assert.equal(error.stderr, '')
          stdout = error.stdout
        }
        assert.doesNotMatch(stdout, /PRIVATE_FIXTURE|127\.0\.0\.1/)
        return JSON.parse(stdout)
      }
      assert.deepEqual(verify(0), { status: 'verified' })
      assert.deepEqual(verify(1), { status: 'verified' })
      assert.deepEqual(verify(0, { groupSelector: '#wos-other-group' }), { status: 'rejected', reason: 'group_not_observed' })
      assert.deepEqual(verify(0, { groupSelector: '#account' }), { status: 'rejected', reason: 'group_not_observed' })
      assert.deepEqual(verify(1, { bindings: [bindings[0], { ...bindings[1], runtime: bindings[0].runtime }] }),
        { status: 'rejected', reason: 'binding_conflict' })
      assert.deepEqual(verify(1, { bindings: [bindings[0], { ...bindings[1], operator: 'incorrect' }] }),
        { status: 'rejected', reason: 'lease_changed' })
      lock.sessions[bindings[1].session].execution_context.generation++
      await writeFile(lockFile, JSON.stringify(lock))
      assert.deepEqual(verify(1), { status: 'rejected', reason: 'lease_changed' })
      assert.deepEqual(verify(0), { status: 'verified' })
      mark('同进程两席的存储与页面隔离、实际视口和命中验证')
      mark('WOS 两席租约验真、代次撤销、分区冲突与可见组名精确匹配')
      const autoProfile = 'wos-bootstrap-0123456789abcdef0123456789abcdef'
      const customProfile = 'wos-bootstrap-abcdef0123456789abcdef0123456789'
      const nativeSlots = await Promise.all([autoProfile, customProfile].map((profile_id, index) => call('start_slot', { profile_id,
        ...(index === 1 ? { automatic_title: false } : {}), platform: 'wos', ephemeral: index === 1,
        url: fixture.origin + '/native-login' }).then(result => result.body)))
      const nativeCards = nativeSlots.map(seat => manager.locator(`[data-slot="${seat.profile_id}"]`))
      assert.equal(await nativeCards[0].locator('h2').textContent(), `WOS 4.5席位 ${nativeSlots[0].cell + 1}`)
      assert.equal(await nativeCards[1].locator('h2').textContent(), customProfile)
      assert.ok((await state()).profiles.some(profile => profile.profile_id === autoProfile))
      const targets = await Promise.all(nativeSlots.map(async seat => target(await readySlot(seat.slot_id))))
      const configDir = join(root, 'wos4-artifacts', 'config')
      await mkdir(configDir)
      const loginContract = { wos_root: root, username_selector: '#username', password_selector: '#password', submit_selector: '#submit',
        sdk_origins: [fixture.origin.replace('127.0.0.1', 'localhost')] }
      const receiptConfig = { ...loginContract,
        receipt: { url: fixture.origin + '/api/v1/wellinos/loginsvcuserbyrole', method: 'POST', response_fields: { ok: true } } }
      await writeFile(loginConfig, JSON.stringify(receiptConfig), { mode: 0o600 })
      await writeFile(join(configDir, 'developer.local.ini'), '[developer]\ndisplay_name=fixture-operator\n', { mode: 0o600 })
      const ini = ['[wos4]', `url=${fixture.origin}/native-login`]
      const claims = []
      const officialArgs = {}
      for (const [index, seat] of targets.entries()) {
        const previous = bindings[index]
        const claim = { ...seat, task_path: previous.taskPath, session: previous.session, owner: previous.owner,
          context_id: previous.contextId, lease_id: previous.leaseId, generation: previous.generation }
        const proof = (await call('inspect_wos_seat', { ...seat, expected_origin: fixture.origin })).body
        claims.push(claim)
        officialArgs[claim.session] = Object.fromEntries(Object.entries({ ...claim, ...runtime(proof) })
          .map(([key, value]) => ['--' + key.replaceAll('_', '-'), String(value)]))
        const { account, execution_context } = lock.sessions[previous.session]
        execution_context.generation = previous.generation
        const suffix = index === 0 ? 'A' : 'B'
        ini.push(`[wos4.session.${previous.session}]`, `account=${account}`, `[wos4.account.${account}]`,
          `username=PRIVATE_USER_${suffix}`, `password=PRIVATE_PASS_${suffix}`)
      }
      await writeFile(join(configDir, 'wos4.local.ini'), ini.join('\n') + '\n', { mode: 0o600 })
      await writeFile(join(root, 'native-binding.json'), JSON.stringify(officialArgs))
      await writeFile(lockFile, JSON.stringify(lock))
      await call('wos_login', { ...claims[0], generation: 2 }, 'wos_login_rejected')
      assert.equal(await inspectText(targets[0], '#result'), '0')
      await writeFile(loginConfig, JSON.stringify({ ...loginContract,
        terminal: { hash: '#/main', selector: '.data-item.card-item', text: 'WellinFusion' } }))
      const wrongIni = ini.map(line => line.startsWith('url=') ? line.replace('127.0.0.1', 'localhost') : line)
      await writeFile(join(configDir, 'wos4.local.ini'), wrongIni.join('\n') + '\n')
      await call('wos_login', claims[0], 'wos_login_rejected')
      assert.equal(await inspectText(targets[0], '#result'), '0')
      await writeFile(join(configDir, 'wos4.local.ini'), ini.join('\n') + '\n')
      await writeFile(loginConfig, JSON.stringify(receiptConfig))
      const negatives = await app.evaluate(async ({ webContents }, url) => {
        const candidates = webContents.getAllWebContents().filter(wc => wc.getURL() === url)
        if (candidates.length !== 2) throw new Error('Expected the two local WOS targets.')
        const expression = events => `(() => {
          for (const id of ['username', 'password']) {
            const node = document.getElementById(id)
            Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node), 'value').set.call(node, 'fixture-negative')
            for (const type of ${JSON.stringify(events)}) node.dispatchEvent(new Event(type, { bubbles: true }))
          }
          const button = document.getElementById('submit')
          button.click()
          return button.disabled && document.getElementById('result').value === '0'
        })()`
        const first = candidates[0]
        const { frameTree } = await first.debugger.sendCommand('Page.getFrameTree')
        const { executionContextId } = await first.debugger.sendCommand('Page.createIsolatedWorld',
          { frameId: frameTree.frame.id, worldName: 'login-negative-fixture' })
        const wrongRealm = await first.debugger.sendCommand('Runtime.evaluate',
          { expression: expression(['input', 'change', 'blur']), contextId: executionContextId, returnByValue: true })
        const missingBlur = await candidates[1].executeJavaScript(expression(['input', 'change']))
        return [wrongRealm.result.value, missingBlur]
      }, fixture.origin + '/native-login')
      assert.deepEqual(negatives, [true, true])
      for (const [index, claim] of claims.entries()) {
        if (index === 1) await writeFile(loginConfig, JSON.stringify({ ...loginContract,
          terminal: { hash: '#/main', selector: '.data-item.card-item', text: 'WellinFusion' }, identity_selector: '#native-identity' }))
        const { body } = await call('wos_login', claim)
        assert.deepEqual(body, index === 0 ? { status: 'receipt_confirmed', dispatched: true, http_status: 200, evidence: {
          websocket: { opened: 0, closed: 0, sent: 0, received: 0 }, sdk_cross_origin_errors: [], script_errors: [] } } :
          { status: 'desktop_observed', dispatched: true, requests: 1, responses: 1, desktopObserved: true, identity_verified: true, evidence: {
            field_lengths_match: { username: true, password: true }, button_loading_observed: true, ui_feedback: [],
            api_path_categories: ['wellinos_role_login'], transport_errors: [], other_post_count: 0, http_statuses: [200],
            wellinos_responses: [{ status: 200, mime: 'application/json', decoded_bytes: Buffer.byteLength(JSON.stringify({ ok: true, private: 'PRIVATE_PASS_B' })),
              wire_bytes: body.evidence.wellinos_responses[0].wire_bytes, body_status: 'available',
              body_shape: 'object', field_shape: { ok: 'boolean' }, fields: { ok: true } }],
            websocket: { opened: 0, closed: 0, sent: 0, received: 0 }, sdk_cross_origin_errors: [], script_errors: [] } })
        await call('wos_login', claim, 'wos_login_already_attempted')
        assert.equal(await inspectText(targets[index], '#result'), 'ok:1')
        assert.equal(await app.evaluate(async ({ webContents }, name) => {
          const pages = webContents.getAllWebContents().filter(item => item.getURL().includes('/native-login#/main'))
          for (const page of pages) if (await page.executeJavaScript(`document.querySelector('#native-identity')?.innerText === ${JSON.stringify(name)}`)) {
            return page.executeJavaScript("document.querySelector('#desktop-login-remember-password input').checked")
          }
          return null
        }, index === 0 ? 'PRIVATE_USER_A' : 'PRIVATE_USER_B'), false)
        assert.deepEqual((await call('wos_verify_identity', claim)).body, index === 0
          ? { status: 'verified', identity_verified: true } : { status: 'pending', identity_verified: null })
        const desktopAccount = () => manager.evaluate(async slot => (await window.nagi.state()).slots
          .find(item => item.slot_id === slot)?.actual_account, claim.slot_id)
        const publicAccount = async () => (await state()).slots.find(item => item.slot_id === claim.slot_id)
        const expected_account = lock.sessions[claim.session].account
        const open = { ...targets[index], expected_account, object: { opener: '#absent-editor-open-button',
          frame_name: 'fixture', frame_url: fixture.origin + '/editor', object_id: 'fixture-function', identity_selector: '#identity' } }
        if (index === 0) {
          assert.equal(await desktopAccount(), 'PRIVATE_USER_A')
          assert.equal((await publicAccount()).actual_account, null)
          assert.equal((await publicAccount()).account_verified, true)
          await nativeCards[0].getByText('PRIVATE_USER_A', { exact: true }).waitFor()
          await call('wos_open_object', open, 'target_not_interactable')
          const forbiddenWrite = await call('wos_replace_monaco', { ...targets[index], expected_account,
            editor: { frame_id: 'placeholder', identity_selector: '#identity', object_id: 'fixture-function', editor_selector: '#editor', model_uri: 'inmemory://fixture' },
            baseline_sha256: '0'.repeat(64), text: 'blocked' }, 'wos_write_authorization_required')
          assert.doesNotMatch(JSON.stringify(forbiddenWrite.body), /PRIVATE_USER|PRIVATE_PASS|PRIVATE_FIXTURE/)
          lock.sessions[claim.session].execution_context.generation++
          await writeFile(lockFile, JSON.stringify(lock))
          await eventually(desktopAccount, value => value === null, 'active proof revoked on authoritative generation change')
          await call('wos_open_object', open, 'account_not_verified')
          lock.sessions[claim.session].execution_context.generation--
          await writeFile(lockFile, JSON.stringify(lock))
          await call('wos_verify_identity', claim)
          await manager.evaluate(async where => window.nagi.takeover(where.slot_id, where.page_id,
            { x: 80, y: 80, width: 850, height: 480 }), targets[0])
          assert.equal(await desktopAccount(), null)
          await manager.evaluate(() => window.nagi.release())
          assert.equal(await desktopAccount(), null)
          await call('wos_verify_identity', claim)
          await click(targets[0], '#native-root-nav')
          await eventually(desktopAccount, value => value === null, 'root navigation discards the proof')
          await call('wos_verify_identity', claim)
          await click(targets[0], '#native-logout')
          await call('wos_open_object', open, 'account_not_verified')
          assert.equal(await desktopAccount(), null)
        }
        if (index === 1) {
          assert.equal(await desktopAccount(), null)
          const guide = { ...claim, ui: { target: { role: 'heading', text: 'Fusion desktop' }, hash: '#/fusion' } }
          assert.deepEqual((await call('wos_guide_desktop', guide)).body,
            { status: 'ui_changed', dispatched: true, identity_status: 'verified', identity_verified: true })
          assert.equal(await desktopAccount(), 'PRIVATE_USER_B')
          assert.equal((await publicAccount()).account_verified, true)
          await call('wos_guide_desktop', guide, 'wos_guide_rejected')
          assert.equal((await call('click_and_observe', { ...targets[index], target: { role: 'button', text: 'Change identity' },
            ui: { target: { role: 'heading', text: 'Identity changed' } } })).body.status, 'ui_changed')
          assert.deepEqual((await call('wos_verify_identity', claim)).body, { status: 'mismatch', identity_verified: false })
          assert.equal(await desktopAccount(), null)
          assert.equal((await publicAccount()).account_verified, false)
          await call('wos_verify_identity', { ...claim, generation: claim.generation + 1 }, 'wos_identity_rejected')
        }
        const observed = (await call('observe_pages', { queries: [{ ...targets[index], dom: { selector: '#native-identity' },
          request: { url: fixture.origin + '/api/v1/wellinos/loginsvcuserbyrole' }, body: { mode: 'fields', fields: ['ok', 'private'] } }] })).body.pages[0]
        assert.equal(observed.request, null)
        assert.doesNotMatch(JSON.stringify(observed), /PRIVATE_USER|PRIVATE_PASS/)
        assert.doesNotMatch(await inspectText(targets[index], '#native-identity'), /PRIVATE_USER|PRIVATE_PASS/)
        const { body: diagnostics } = await call('read_diagnostics', targets[index])
        assert.doesNotMatch(JSON.stringify(diagnostics), /PRIVATE_USER|PRIVATE_PASS|loginsvcuserbyrole/)
      }
      for (const seat of nativeSlots) await call('stop_slot', { slot_id: seat.slot_id })
      for (const [index, mode] of ['sdk', 'auth', 'second', 'timeout', 'cloud'].entries()) {
        const seat = (await call('start_slot', { profile_id: `Native blocked ${mode}`, platform: 'wos', ephemeral: true,
          url: fixture.origin + '/native-login?test_mode=' + mode })).body
        const current = target(await readySlot(seat.slot_id))
        const claim = { ...claims[index % claims.length], ...current }
        const proof = (await call('inspect_wos_seat', { ...current, expected_origin: fixture.origin })).body
        officialArgs[claim.session] = Object.fromEntries(Object.entries({ ...claim, ...runtime(proof) })
          .map(([key, value]) => ['--' + key.replaceAll('_', '-'), String(value)]))
        await writeFile(join(root, 'native-binding.json'), JSON.stringify(officialArgs))
        const outcome = (await call('wos_login', claim)).body
        assert.equal(outcome.status, ['sdk_connection_failed', 'authentication_rejected', 'additional_action_required', 'login_timeout', 'cloud_error'][index])
        assert.equal(outcome.requests, 1)
        assert.equal(outcome.responses, 1)
        assert.equal(outcome.evidence.other_post_count, 1)
        const [metadata] = outcome.evidence.wellinos_responses
        assert.equal(metadata.mime, 'application/json')
        assert.ok(metadata.decoded_bytes > 0)
        assert.ok(metadata.wire_bytes > 0)
        assert.deepEqual(metadata.fields, { code: index === 0 ? 1201 : 1202, success: false, 'data.errorcode': 4 })
        assert.deepEqual(metadata.field_shape, { code: 'number', success: 'boolean', data: 'object',
          'data.errorcode': 'string', 'data.message': 'string' })
        assert.deepEqual(outcome.evidence.api_path_categories, ['other_same_origin', 'wellinos_role_login'])
        assert.deepEqual(outcome.evidence.websocket, index === 0
          ? { opened: 1, closed: 1, sent: 1, received: 1 } : { opened: 0, closed: 0, sent: 0, received: 0 })
        assert.deepEqual(outcome.evidence.sdk_cross_origin_errors, index === 0 ? ['cors'] : [])
        assert.deepEqual(outcome.evidence.script_errors, index === 0 ? ['TypeError', 'sdk_error'] : [])
        const { body: diagnostic } = await call('read_diagnostics', current)
        assert.doesNotMatch(JSON.stringify(diagnostic), /sdk-private|PRIVATE_USER|PRIVATE_PASS|websocket_received|websocket_sent|loginsvcuserbyrole/)
        assert.doesNotMatch(JSON.stringify(outcome), /PRIVATE_USER|PRIVATE_PASS|test_mode|loginsvcuserbyrole|private metadata|98765/)
        const observation = (await call('wos_observe_login', claim)).body
        assert.equal(observation.desktop_observed, false)
        assert.equal(observation.identity_status, 'pending')
        assert.ok(observation.ui_feedback.includes(['sdk_connection_failed', 'invalid_credentials', 'additional_action_required', 'timeout', 'cloud_error'][index]))
        assert.equal(await inspectText(current, '#result'), 'blocked:1')
        await call('wos_login', claim, 'wos_login_already_attempted')
        await call('stop_slot', { slot_id: seat.slot_id })
      }
      for (const [code, status] of [[-112008, 'password_expired'], [-112006, 'account_locked'], [-112004, 'account_disabled'],
        [-110018, 'invalid_credentials'], [-110013, 'invalid_credentials'], [-110027, 'duplicate_login']]) {
        const seat = (await call('start_slot', { profile_id: 'Business code ' + code, platform: 'wos', ephemeral: true,
          url: fixture.origin + '/native-login?test_mode=code_' + code })).body
        const current = target(await readySlot(seat.slot_id))
        const claim = { ...claims[0], ...current }
        const proof = (await call('inspect_wos_seat', { ...current, expected_origin: fixture.origin })).body
        officialArgs[claim.session] = Object.fromEntries(Object.entries({ ...claim, ...runtime(proof) })
          .map(([key, value]) => ['--' + key.replaceAll('_', '-'), String(value)]))
        await writeFile(join(root, 'native-binding.json'), JSON.stringify(officialArgs))
        const started = Date.now()
        const { body: result } = await call('wos_login', claim)
        assert.equal(result.status, status)
        assert.ok(Date.now() - started < 10000, 'known business response ends observation early')
        const { body: currentState } = await call('wos_observe_login', claim)
        assert.equal(currentState.last_authentication_issue, status)
        assert.doesNotMatch(JSON.stringify(currentState), /never output|PRIVATE_USER|PRIVATE_PASS/)
        if (status === 'password_expired') {
          assert.equal(result.next_action, 'update_local_credentials')
          assert.equal(currentState.next_action, 'update_local_credentials')
          const warning = manager.locator(`[data-slot="${seat.profile_id}"]`).getByRole('status', { name: /密码已过期/ })
          await warning.hover()
          await warning.locator('.slot-alert-text').filter({ hasText: '密码已过期，请由账号持有人更新本机凭据' }).waitFor()
        }
        await call('wos_login', claim, 'wos_login_already_attempted')
        await call('stop_slot', { slot_id: seat.slot_id })
      }
      const routeSeat = (await call('start_slot', { profile_id: 'Modeling navigation fixture', platform: 'wos', ephemeral: true,
        url: fixture.origin + '/native-login?test_mode=navigation' })).body
      const routePage = target(await readySlot(routeSeat.slot_id))
      const routeClaim = { ...claims[1], ...routePage }
      const routeProof = (await call('inspect_wos_seat', { ...routePage, expected_origin: fixture.origin })).body
      officialArgs[routeClaim.session] = Object.fromEntries(Object.entries({ ...routeClaim, ...runtime(routeProof) })
        .map(([key, value]) => ['--' + key.replaceAll('_', '-'), String(value)]))
      await writeFile(join(root, 'native-binding.json'), JSON.stringify(officialArgs))
      assert.equal((await call('wos_login', routeClaim)).body.status, 'desktop_observed')
      const route = { ...routeClaim, group: '孙宇飞', intent: 'Inspect' }
      await call('wos_navigate_modeling_group', route, 'wos_navigation_rejected')
      await writeFile(join(root, 'navigation-permit.txt'), 'navigation')
      assert.deepEqual((await call('wos_navigate_modeling_group', route)).body, { status: 'ready', phase: 'desktop',
        identity_verified: null, desktop_verified: true, modeling_selected: false, group_observed: false, group_selected: false })
      assert.equal(await inspectText(routePage, '.card-item'), 'WellinFusion')
      const finalRoute = { status: 'passed', phase: 'group', identity_verified: true,
        desktop_verified: false, modeling_selected: true, group_observed: true, group_selected: true }
      assert.deepEqual((await call('wos_navigate_modeling_group', { ...route, intent: 'Operate' })).body, finalRoute)
      assert.deepEqual((await call('wos_navigate_modeling_group', route)).body, finalRoute)
      const routeUrl = fixture.origin + '/native-login?test_mode=navigation#/main'
      const pageScript = expression => app.evaluate(async ({ webContents }, { url, expression }) => {
        const page = webContents.getAllWebContents().find(item => item.getURL() === url)
        await page.executeJavaScript(`(() => { ${expression} })()`)
      }, { url: routeUrl, expression })
      await pageScript(`document.body.insertAdjacentHTML('beforeend', '<div id="route-overlay" class="el-overlay" style="position:fixed;inset:0;z-index:99"></div>')`)
      await call('wos_navigate_modeling_group', { ...route, intent: 'Operate' }, 'wos_navigation_blocked')
      await pageScript(`document.querySelector('#route-overlay').remove()
        const [home, modeling] = document.querySelectorAll('[role=tab]')
        const pane = document.querySelector('main[page-name]')
        home.setAttribute('aria-selected', 'true')
        modeling.setAttribute('aria-selected', 'false')
        pane.hidden = true
        modeling.onclick = () => {
          home.setAttribute('aria-selected', 'false')
          modeling.setAttribute('aria-selected', 'true')
          pane.hidden = false
        }`)
      assert.equal((await call('wos_navigate_modeling_group', route)).body.phase, 'wellin_fusion')
      assert.deepEqual((await call('wos_navigate_modeling_group', { ...route, intent: 'Operate' })).body, finalRoute)
      await app.evaluate(async ({ webContents }, url) => {
        const page = webContents.getAllWebContents().find(item => item.getURL() === url)
        await page.executeJavaScript(`document.querySelector('iframe').contentDocument.querySelector('#group-child').click()`)
      }, fixture.origin + '/native-login?test_mode=navigation#/main')
      await call('wos_navigate_modeling_group', route, 'wos_navigation_blocked')
      await call('stop_slot', { slot_id: routeSeat.slot_id })
      const manualSeats = await Promise.all(['Manual correct', 'Manual mismatch'].map(profile_id =>
        call('start_slot', { profile_id, platform: 'wos', ephemeral: true,
          url: fixture.origin + '/manual-login?business=1&seat=' + encodeURIComponent(profile_id) }).then(result => result.body)))
      const manualTargets = await Promise.all(manualSeats.map(async seat => target(await readySlot(seat.slot_id))))
      const manualClaims = []
      for (const [index, targetPage] of manualTargets.entries()) {
        const claim = { ...claims[index], ...targetPage }
        manualClaims.push(claim)
        const row = lock.sessions[claim.session]
        Object.assign(row, { browser_provider: 'nagi', nagi_slot_id: targetPage.slot_id, nagi_page_id: targetPage.page_id })
        const runtimeProof = (await call('inspect_wos_seat', { ...targetPage, expected_origin: fixture.origin })).body
        officialArgs[claim.session] = Object.fromEntries(Object.entries({ ...claim, ...runtime(runtimeProof) })
          .map(([key, value]) => ['--' + key.replaceAll('_', '-'), String(value)]))
      }
      await writeFile(lockFile, JSON.stringify(lock))
      await writeFile(join(root, 'native-binding.json'), JSON.stringify(officialArgs))
      const manualCli = new Client({ name: 'nagi-manual-handoff-cli', version: '1.0.0' })
      try {
        await manualCli.connect(new StdioClientTransport({ command: process.execPath,
          args: [resolve('scripts/nagi-mcp-stdio.mjs')], env: { NAGI_DATA_DIR: userData } }))
        for (const [index, claim] of manualClaims.entries()) {
          const seat = manualSeats[index]
          const expected = index === 0 ? 'PRIVATE_USER_A' : 'PRIVATE_USER_B'
          const card = manager.locator(`[data-slot="${seat.profile_id}"]`)
          await card.getByText(expected, { exact: true }).waitFor()
          assert.equal(await card.evaluate(el =>
            el.querySelector('.card-actions').getBoundingClientRect().bottom <= el.getBoundingClientRect().bottom), true)
          assert.equal((await call('wos_verify_identity', claim)).body.status, 'pending')
          await call('wos_observe_login', claim, 'wos_login_observation_rejected')
          await manager.evaluate(async where => window.nagi.takeover(where.slot_id, where.page_id,
            { x: 80, y: 80, width: 850, height: 480 }), manualTargets[index])
          await manager.getByLabel('接管标签').getByText('分配账号 ' + expected, { exact: true }).waitFor()
          await app.evaluate(async ({ webContents }, url) => {
            const page = webContents.getAllWebContents().find(item => item.getURL() === url)
            await page.executeJavaScript("document.querySelector('#login-a').click()")
          }, fixture.origin + '/manual-login?business=1&seat=' + encodeURIComponent(seat.profile_id))
          await manager.evaluate(() => window.nagi.release())
          const label = index === 0 ? 'PRIVATE_USER_A' : 'PRIVATE_USER_A（账号不匹配）'
          await card.locator('[data-identity]').filter({ hasText: label }).waitFor()
          const noStoredIdentity = await app.evaluate(async ({ webContents }, url) =>
            webContents.getAllWebContents().find(page => page.getURL() === url).executeJavaScript("sessionStorage.getItem('username') === null"),
            fixture.origin + '/manual-login?business=1&seat=' + encodeURIComponent(seat.profile_id) + '#/main')
          assert.equal(noStoredIdentity, true)
          const cliResponse = await manualCli.callTool({ name: 'wos_verify_identity', arguments: claim })
          assert.deepEqual(JSON.parse(cliResponse.content[0].text), index === 0
            ? { status: 'verified', identity_verified: true } : { status: 'mismatch', identity_verified: false })
          assert.doesNotMatch(JSON.stringify((await manualCli.callTool({ name: 'list_slots' })).content), /PRIVATE_USER|PRIVATE_PASS/)
          const navigation = { ...claim, group: '孙宇飞', intent: 'Inspect' }
          if (index === 0) {
            const ready = (await call('wos_navigate_modeling_group', navigation)).body
            assert.equal(ready.phase, 'desktop')
            assert.equal(ready.identity_verified, true)
            const operated = await manualCli.callTool({ name: 'wos_navigate_modeling_group', arguments: { ...navigation, intent: 'Operate' } })
            if (operated.isError) {
              const cold = await manualCli.callTool({ name: 'wos_navigate_modeling_group', arguments: navigation })
              assert.fail(JSON.stringify({ dispatch: operated.content, cold: cold.content }))
            }
            assert.equal(JSON.parse(operated.content[0].text).status, 'passed')
          } else {
            await call('wos_navigate_modeling_group', { ...navigation, intent: 'Operate' }, 'wos_navigation_identity_required')
            assert.equal(await inspectText(manualTargets[index], '.card-item'), 'WellinFusion')
          }
        }
        lock.sessions[manualClaims[1].session].execution_context.generation++
        await writeFile(lockFile, JSON.stringify(lock))
        await eventually(async () => (await state()).slots.find(seat => seat.slot_id === manualTargets[1].slot_id)?.wos_identity_status,
          status => status === 'pending', 'updated lease discards mismatched identity')
        await call('wos_verify_identity', manualClaims[1], 'wos_identity_rejected')
      } finally { await manualCli.close() }
      for (const seat of manualSeats) await call('stop_slot', { slot_id: seat.slot_id })
      if (process.env.NAGI_TEST_SECURITY_READ === '1') {
        await writeFile(join(configDir, 'wos4.shared-accounts.local.ini'),
          '[security]\nusername=PRIVATE_SECURITY_ROLE\npassword=PRIVATE_SECURITY_PASS\n', { mode: 0o600 })
        for (const mode of ['desktop', 'business', 'challenge']) {
          const seat = (await call('start_slot', { profile_id: 'Security read ' + mode, platform: 'wos', ephemeral: true,
            url: fixture.origin + '/security-pool-fixture?mode=' + mode })).body
          const where = target(await readySlot(seat.slot_id))
          const claim = { ...claims[0], ...where }
          const row = lock.sessions[claim.session]
          Object.assign(row, { browser_provider: 'nagi', nagi_slot_id: where.slot_id, nagi_page_id: where.page_id })
          await writeFile(lockFile, JSON.stringify(lock))
          const runtimeProof = (await call('inspect_wos_seat', { ...where, expected_origin: fixture.origin })).body
          officialArgs[claim.session] = Object.fromEntries(Object.entries({ ...claim, ...runtime(runtimeProof) })
            .map(([key, value]) => ['--' + key.replaceAll('_', '-'), String(value)]))
          await writeFile(join(root, 'native-binding.json'), JSON.stringify(officialArgs))
          const request = { ...claim, suffix: '01', intent: 'Inspect' }
          if (mode === 'desktop') {
            await call('wos_inspect_security_pool', request, 'wos_security_read_rejected')
            await writeFile(join(root, 'security-read-permit.txt'), 'permit')
            assert.deepEqual((await call('wos_inspect_security_pool', request)).body,
              { status: 'ready', phase: 'desktop', identity_verified: true, secondary_auth_policy: 'separate' })
            assert.equal(await inspectText(where, '#unified'), '统一登录')
          } else if (mode === 'business') {
            assert.deepEqual((await call('wos_inspect_security_pool', request)).body,
              { status: 'secondary_auth_required', phase: 'security', identity_verified: true, secondary_auth_policy: 'separate' })
          }
          const operate = { ...request, intent: 'Operate' }
          assert.deepEqual((await call('wos_inspect_security_pool', operate)).body,
            { status: 'secondary_auth_required', phase: 'security', identity_verified: true })
          if (mode === 'desktop') {
            await call('wos_sign_in_security_role', operate, 'wos_security_signin_rejected')
            await writeFile(join(root, 'security-secondary-permit.txt'), 'separate')
          }
          assert.equal(await inspectText(where, '#role-submit'), '登录')
          const signIn = (await call('wos_sign_in_security_role', operate)).body
          if (mode === 'challenge') {
            assert.deepEqual(signIn, { status: 'secondary_auth_required', phase: 'security', suffix: '01',
              identity_verified: true, security_session_verified: false, human_confirmation_required: true })
            assert.deepEqual((await call('wos_sign_in_security_role', operate)).body, signIn)
          } else {
            assert.deepEqual(signIn, { status: 'passed', phase: 'security', suffix: '01', identity_verified: true,
              security_session_verified: true })
            const { body: read } = await call('wos_inspect_security_pool', operate)
            assert.deepEqual(read, { status: 'passed', phase: 'pool_account', suffix: '01', identity_verified: true,
              security_session_verified: true, ordinary_users_selected: true, filter_matches: true, list_settled: true,
              match_count: 1, password_status: 'expired', reset_available: true })
            assert.deepEqual((await call('wos_inspect_security_pool', request)).body, { ...read, secondary_auth_policy: 'separate' })
            assert.deepEqual((await call('wos_inspect_security_pool', { ...request, suffix: '02' })).body,
              { status: 'ready', phase: 'ordinary_users', identity_verified: true,
                security_session_verified: true, secondary_auth_policy: 'separate' })
            assert.deepEqual((await call('wos_inspect_security_pool', { ...operate, suffix: '02' })).body,
              { ...read, suffix: '02', password_status: 'not_expired' })
            assert.deepEqual((await call('wos_inspect_security_pool', { ...operate, suffix: '03' })).body,
              { ...read, status: 'not_found', suffix: '03', match_count: 0, password_status: 'unverified', reset_available: null })
            assert.equal(await readPage("document.querySelector('iframe').contentDocument.body.dataset.reset ?? 'unmodified'",
              '/security-pool-fixture?mode=' + mode + '#/main').then(result => result.value), 'unmodified')
            assert.doesNotMatch(JSON.stringify(read), /PRIVATE_|孙宇飞02|\/system-frame|2001-02-03|2099\/02\/03/)
          }
          assert.doesNotMatch(JSON.stringify(signIn), /PRIVATE_|孙宇飞02|\/system-frame|2001-02-03|2099\/02\/03/)
          await call('stop_slot', { slot_id: seat.slot_id })
        }
        if (process.env.NAGI_TEST_SECURITY_PENDING === '1') {
          const seat = (await call('start_slot', { profile_id: 'Security pending identity', platform: 'wos', ephemeral: true,
            url: fixture.origin + '/native-login?test_mode=securitypending' })).body
          const where = target(await readySlot(seat.slot_id))
          const claim = { ...claims[1], ...where, generation: lock.sessions[claims[1].session].execution_context.generation }
          const row = lock.sessions[claim.session]
          Object.assign(row, { browser_provider: 'nagi', nagi_slot_id: where.slot_id, nagi_page_id: where.page_id })
          await writeFile(lockFile, JSON.stringify(lock))
          const proof = (await call('inspect_wos_seat', { ...where, expected_origin: fixture.origin })).body
          officialArgs[claim.session] = Object.fromEntries(Object.entries({ ...claim, ...runtime(proof) })
            .map(([key, value]) => ['--' + key.replaceAll('_', '-'), String(value)]))
          await writeFile(join(root, 'native-binding.json'), JSON.stringify(officialArgs))
          assert.equal((await call('wos_login', claim)).body.status, 'desktop_observed')
          const request = { ...claim, suffix: '01', intent: 'Inspect' }
          const initial = { status: 'business_identity_pending', phase: 'desktop', identity_verified: null,
            desktop_verified: true, unified_login_available: true, secondary_auth_policy: 'separate' }
          assert.deepEqual((await call('wos_inspect_security_pool', request)).body, initial)
          assert.deepEqual((await call('wos_inspect_security_pool', { ...request, intent: 'Operate' })).body, initial)
          assert.equal(await inspectText(where, '#pending-panel'), undefined)
          const reveal = { ...request, intent: 'Operate', directive: 'reveal_unified_login' }
          assert.deepEqual((await call('wos_inspect_security_pool', reveal)).body, { ...initial, reveal_dispatched: true })
          const pendingPanel = { status: 'business_identity_pending', phase: 'unified_login', identity_verified: null,
            desktop_verified: true, secondary_auth_policy: 'separate' }
          assert.deepEqual((await call('wos_inspect_security_pool', request)).body, pendingPanel)
          assert.deepEqual((await call('wos_inspect_security_pool', reveal)).body, pendingPanel)
          await call('wos_sign_in_security_role', { ...claim, suffix: '01' }, 'wos_security_signin_rejected')
          await manager.evaluate(async target => window.nagi.takeover(target.slot_id, target.page_id,
            { x: 80, y: 80, width: 850, height: 480 }), where)
          await manager.evaluate(() => window.nagi.release())
          await call('wos_inspect_security_pool', request, 'wos_security_identity_pending')
          await call('stop_slot', { slot_id: seat.slot_id })
          mark('待核实身份仅凭同根页原租约发起一次显露统一登录，交接即撤销')
        }
        mark('安全只读授权单行查询，业务行身份回退、二次正常登录、MFA 交还及零重置动作')
      }
      if (process.env.NAGI_TEST_EDITOR_PROBE === '1') {
        const editorKinds = ['monaco', 'ace', 'ace-legacy']
        const editorSeats = await Promise.all(editorKinds.map(kind =>
          call('start_slot', { profile_id: 'Editor probe ' + kind, platform: 'wos', ephemeral: true,
            url: fixture.origin + '/editor-probe-root?kind=' + kind }).then(result => result.body)))
        const editorPages = await Promise.all(editorSeats.map(seat => readySlot(seat.slot_id).then(target)))
        const saveCounts = new Map(fixture.saves)
        const editorEvidence = []
        for (const [index, kind] of editorKinds.entries()) {
          const engine = kind === 'monaco' ? 'monaco' : 'ace'
          const where = editorPages[index]
          const ownerClaim = claims[engine === 'monaco' ? 0 : 1]
          const claim = { ...ownerClaim, ...where, generation: lock.sessions[ownerClaim.session].execution_context.generation }
          const row = lock.sessions[claim.session]
          Object.assign(row, { browser_provider: 'nagi', nagi_slot_id: where.slot_id, nagi_page_id: where.page_id })
          await writeFile(lockFile, JSON.stringify(lock))
          const proof = (await call('inspect_wos_seat', { ...where, expected_origin: fixture.origin })).body
          officialArgs[claim.session] = Object.fromEntries(Object.entries({ ...claim, ...runtime(proof) })
            .map(([key, value]) => ['--' + key.replaceAll('_', '-'), String(value)]))
          await writeFile(join(root, 'native-binding.json'), JSON.stringify(officialArgs))
          const expected = engine === 'monaco' ? '' : 'Ace 原始文本 已有未保存内容'
          const object_id = engine === 'monaco' ? 'onCreate' : 'fixture-ace'
          const editor_target = engine === 'monaco' ? 'fixture-lock:monaco' : 'page-sprite:fixture-group/fixture-model/fixture-ace'
          const args = { ...claim, editor_target }
          const authorization = { engine, object_id, operation: 'read-undo-no-save',
            baseline_sha256: createHash('sha256').update(expected).digest('hex'), baseline_bytes: Buffer.byteLength(expected),
            ...(engine === 'ace' ? { group: 'fixture-group', model: 'fixture-model', page: 'fixture-ace',
              page_guid: 'fixture-page-guid', page_id: 1005, component: 'fixture-tick', event: '数据改变', script: 'Query' } :
              { calculation_guid: '66fe377c-3d09-4f27-8818-6c52b13112f3' }) }
          const permit = contract => writeFile(join(root, 'editor-probe-permit.json'), JSON.stringify({ [editor_target]: contract }))
          await call('wos_inspect_editor', args, 'wos_editor_authorization_required')
          await permit(authorization)
          await call('wos_inspect_editor', { ...args, editor: { object_id: 'wrong-object' } },
            'editor_object_mismatch')
          if (engine === 'ace') {
            const frames = (await call('list_frames', where)).body.frames
            const native = frames.find(frame => new URL(frame.url).pathname === '/ace-probe-editor')
            assert.ok(native)
            const scoped = { ...args, editor: { frame_id: native.id } }
            await permit({ ...authorization, page_guid: 'wrong-guid' })
            const broad = (await call('wos_inspect_editor', args, 'editor_not_found')).body
            assert.equal(broad.details.matched_frames, 0)
            assert.ok(broad.details.failures.some(failure => failure.code === 'editor_page_guid_mismatch' && failure.stage === 'page_identity'))
            const wrongPage = (await call('wos_inspect_editor', scoped, 'editor_page_guid_mismatch')).body
            assert.equal(wrongPage.details.stage, 'page_identity')
            assert.equal(wrongPage.details.frames_checked, kind === 'ace-legacy' ? 4 : 2)
            assert.equal(wrongPage.details.facts.page_guid_matches, false)
            assert.equal(wrongPage.details.facts.ace_attached, true)
            assert.equal(wrongPage.details.facts.connection_record_matches, true)
            assert.equal(wrongPage.details.facts.baseline_matches, true)
            await permit({ ...authorization, component: 'wrong-connection' })
            const wrongRow = (await call('wos_inspect_editor', scoped, 'editor_connection_row_not_unique')).body
            assert.equal(wrongRow.details.matches, 0)
            assert.doesNotMatch(JSON.stringify(wrongRow), /wrong-connection|fixture-tick|Ace 原始文本/)
            await permit(authorization)
            const api = kind === 'ace-legacy' ? 'stack' : 'revision'
            assert.ok((await call('inspect_page', { ...where, frame_id: native.id,
              selector: `body[data-undo-api="${api}"]` })).body.document)
          } else {
            const frames = (await call('list_frames', where)).body.frames
            const worker = frames.find(frame => new URL(frame.url).pathname === '/worker-space/index.html')
            assert.ok(worker)
            const scoped = { ...args, editor: { frame_id: worker.id } }
            await permit({ ...authorization, calculation_guid: 'ca0d98e6-79fe-4b14-a093-0424729b942b' })
            await call('wos_inspect_editor', scoped, 'editor_calculation_guid_mismatch')
            await permit(authorization)
            await call('wos_inspect_editor', { ...scoped, editor: { ...scoped.editor, identity_selector: 'body' } },
              'editor_object_mismatch')
            await permit({ ...authorization, baseline_sha256: null, baseline_bytes: null })
          }
          let lastDiscoveryError
          const discovery = await eventually(async () => {
            const reply = await mcp.callTool({ name: 'wos_inspect_editor', arguments: args })
            const result = JSON.parse(reply.content[0].text)
            if (reply.isError) lastDiscoveryError = result.code
            return reply.isError ? null : result
          }, Boolean, 'discovered editor engine ' + engine).catch(error => {
            throw new Error(error.message + ' (' + lastDiscoveryError + ')', { cause: error })
          })
          assert.equal(discovery.engine, engine)
          assert.equal(discovery.sha256, createHash('sha256').update(expected).digest('hex'))
          assert.equal(discovery.redo_available, false)
          assert.equal(discovery.undo_supported, true)
          if (kind === 'ace') assert.equal(discovery.facts.aria_hidden_owners, 1)
          if (kind === 'ace-legacy') {
            assert.equal(discovery.facts.owners_checked, 3)
            assert.equal(discovery.facts.dom_frame_elements, 2)
          }
          assert.equal(discovery.utf8_bytes, authorization.baseline_bytes)
          assert.doesNotMatch(JSON.stringify(discovery), /已保存|未保存内容|初始内容|PRIVATE_USER/)
          const checked = { ...args, editor: { frame_id: discovery.frame_id, model_identity: discovery.model_identity } }
          if (engine === 'monaco') {
            assert.equal(discovery.facts.monaco_undo_available, false)
            assert.equal(discovery.facts.calculation_guid_matches, true)
            assert.match(discovery.model_uri, /^inmemory:/)
            await call('wos_probe_editor_undo', { ...checked, baseline_sha256: discovery.sha256 }, 'wos_editor_authorization_required')
            await permit(authorization)
            const frame = (await call('list_frames',where)).body.frames[0].id
            const base = { ...claim, frame_id: frame, page_state_target: editor_target }
            const common = { object_id: 'Fixture backend', frame_path: '/editor-probe-root' }
            const property = { ...common, anchor_selector: 'dialog', identity: { source: 'value', selector: '#object-name', expected: 'Fixture backend' } }
            const properties = {
              'open-properties': { ...common, anchor_selector: '.object-row', identity: { source: 'text', selector: '.object-name',
                expected: 'Fixture backend' }, control: { selector: 'button', name: '属性' } },
              'inspect-properties': { ...property, fields: [{ name: '描述', selector: '#object-description' }] },
              'cancel-properties': { ...property, control: { selector: 'button', name: '取消' } }
            }
            await call('wos_page_state',{ ...base, action:'open-properties' },'wos_page_state_authorization_required')
            await writeFile(join(root,'page-state-permit.json'),JSON.stringify(properties))
            const wrongFrame = { ...base, frame_id: discovery.frame_id }
            await call('wos_page_state',{ ...wrongFrame, action:'open-properties' },'wos_page_state_frame_mismatch')
            assert.equal((await call('wos_page_state',{ ...base, action:'open-properties' })).body.status,'dispatched')
            const info = await call('wos_page_state',{ ...base, action:'inspect-properties', query:{field:'描述',include_value:true} })
            assert.equal(info.body.items[0].value,'Fixture value')
            assert.equal(info.body.items[0].ref,undefined)
            const deniedRead = (await call('wos_page_state',{ ...base, action:'inspect-properties',
              query:{field:'未授权字段',include_value:true} },'wos_page_state_field_not_allowed')).body
            assert.doesNotMatch(JSON.stringify(deniedRead), /Fixture value/)
            assert.equal((await call('wos_page_state',{ ...base, action:'cancel-properties' })).body.status,'dispatched')
            await call('wos_page_state',{ ...base, action:'inspect-properties', query:{field:'描述'} },'wos_page_state_object_unverified')
            await rm(join(root,'page-state-permit.json'))
            mark('WOS 专项租约仅批准指定对象的打开属性、冷读及取消，拒绝错 frame 与未授权')
          }
          await call('wos_probe_editor_undo', { ...checked, baseline_sha256: '0'.repeat(64) }, 'editor_baseline_drift')
          const restored = (await call('wos_probe_editor_undo', { ...checked, baseline_sha256: discovery.sha256 })).body
          assert.equal(restored.status, 'restored')
          assert.equal(restored.engine, engine)
          assert.equal(restored.marker_observed, true)
          assert.equal(restored.baseline_sha256, restored.restored_sha256)
          assert.equal(restored.redo_available, true)
          assert.equal(restored.save_invoked, false)
          assert.equal(restored.compile_invoked, false)
          assert.doesNotMatch(JSON.stringify(restored), /__nagi_undo_probe|PRIVATE_USER/)
          const after = (await call('wos_inspect_editor', args)).body
          assert.equal(after.sha256, discovery.sha256)
          assert.equal(after.model_identity, discovery.model_identity)
          if (engine === 'monaco') assert.equal(after.facts.monaco_undo_available, false)
          if (engine === 'ace') {
            assert.equal((await call('inspect_page', { ...where, frame_id: discovery.frame_id,
              selector: 'body[data-unwanted]' })).body.document, null)
          }
          await call('wos_probe_editor_undo', { ...checked, baseline_sha256: discovery.sha256 }, 'editor_redo_present')
          if (engine === 'monaco' && process.env.NAGI_TEST_WORKER_SAVE === '1') {
            const resource = 'backend-function:fixture/INagiEditorProbe'
            const base = { ...claim, editor_target:resource }
            const saves = {}
            let editor = discovery
            const reopen = async old => {
              await click(where,'#worker-close')
              await waitData('list_frames',where,result=>!result.frames.some(frame=>frame.id===old),'old worker removed')
            }
            const candidate = '// Fixture comment only'
            for (const [index,[before,text]] of [['',candidate],[candidate,'']].entries()) {
              const operation_id='worker-fixture-'+index
              saves[operation_id]={engine:'monaco',object_id:'onCreate',fixture:'INagiEditorProbe',operation:'comment-save-verify',
                calculation_guid:authorization.calculation_guid,operation_id,baseline_sha256:createHash('sha256').update(before).digest('hex'),
                baseline_bytes:Buffer.byteLength(before),candidate_sha256:createHash('sha256').update(text).digest('hex'),
                candidate_bytes:Buffer.byteLength(text),save_selector:'.wos-editor-save',
                receipt:{url:fixture.origin+'/worker-save',method:'POST',request_fields:{guid:authorization.calculation_guid},
                  response_fields:{guid:authorization.calculation_guid,ok:true}}}
              await writeFile(join(root,'worker-save-permit.json'),JSON.stringify(saves))
              const scope={...base,operation_id}
              const apply={...scope,action:'apply-save',editor:{frame_id:editor.frame_id,model_identity:editor.model_identity},candidate_text:text}
              await call('wos_worker_save',{...apply,candidate_text:'runSomething()'},'worker_candidate_unverified')
              const dispatch=(await call('wos_worker_save',apply)).body
              assert.ok(['save_dispatched','save_receipt_confirmed'].includes(dispatch.status),JSON.stringify(dispatch))
              assert.equal((await call('wos_worker_save',apply)).body.status,'already_claimed')
              await eventually(async()=>{
                const result=(await call('wos_worker_save',{...scope,action:'observe'})).body
                return result.status
              },value=>value==='save_receipt_confirmed','independent save receipt')
              await call('wos_worker_save',{...scope,action:'verify-reopened',editor:{frame_id:editor.frame_id}},'worker_reopen_unverified')
              await reopen(editor.frame_id)
              assert.equal((await call('wos_worker_save',{...scope,action:'verify-closed'})).body.status,'closed')
              await click(where,'#worker-reopen')
              const inventory=await waitData('list_frames',where,result=>result.frames.some(frame=>frame.url.includes('/worker-space/index.html')),'new worker')
              const frame_id=inventory.frames.find(frame=>frame.url.includes('/worker-space/index.html')).id
              editor=await eventually(async()=>{
                const result=await mcp.callTool({name:'wos_worker_save',arguments:{...scope,action:'verify-reopened',editor:{frame_id}}})
                return result.isError ? null : JSON.parse(result.content[0].text)
              },result=>result?.status==='persisted','candidate persisted on new worker')
              assert.equal(editor.observed_sha256,saves[operation_id].candidate_sha256)
              assert.equal(fixture.workerSaves.count,index+1)
              editor.frame_id=editor.reopened_frame_id
            }
            assert.equal(fixture.workerSaves.source,'')
            mark('受管 Monaco 候选及反向恢复各保存一次，重复请求不写入，独立真关重开读回')
            const propertyFrame=(await call('list_frames',where)).body.frames.find(frame=>new URL(frame.url).pathname==='/property-roundtrip-fixture')
            assert.ok(propertyFrame)
            const propertyPage={...where,frame_id:propertyFrame.id}
            const propertyScope={...claim,frame_id:propertyFrame.id,property_target:resource}
            const fixtureName='INagiEditorProbe', temporary='INagiEditorProbe_Rt_aabbcc112233'
            const guard={object_id:fixtureName,calculation_guid:authorization.calculation_guid,calculation_id:'1441151880758560176',
              model_guid:'ca0d98e6-79fe-4b14-a093-0424729b942b',frame_path:'/property-roundtrip-fixture',list_selector:'#probe-list tr',
              row_name_selector:'#probe-row',dialog_selector:'#probe-properties',name_selector:'#probe-name',kind_selector:'#probe-kind',
              kind_value:'请求式计算',confirm_label:'确定',temporary_name:temporary}
            const permitProperty=(action,expected_name,requested_name,override={})=>writeFile(join(root,'property-roundtrip-permit.json'),JSON.stringify({
              [action]:{...guard,...override,expected_name,requested_name}}))
            const inspectProperty={...propertyScope,action:'inspect'}
            await permitProperty('inspect',fixtureName,fixtureName,{calculation_guid:'4a692155-c3ec-4040-9136-58b146693738'})
            const mismatch=(await call('wos_calculation_property_roundtrip',inspectProperty)).body
            assert.equal(mismatch.status,'not_found_in_range')
            assert.equal(mismatch.facts.different_guid_for_name,true)
            assert.equal(mismatch.facts.dialogs,0)
            await permitProperty('inspect',fixtureName,fixtureName)
            await click(propertyPage,'#probe-open')
            const dialog=(await call('wos_calculation_property_roundtrip',inspectProperty)).body
            assert.equal(dialog.status,'verified',JSON.stringify(dialog))
            for (const fact of ['dialog_manager','dialog_record','dialog_guid_matches','dialog_kind_matches',
              'dialog_repository_matches','dialog_name_matches_row','dialog_name_matches_input','confirm_clickable']) {
              assert.equal(dialog.facts[fact],true,fact)
            }
            await click(propertyPage,'#probe-cancel')
            await click(propertyPage,'#property-hide-manager')
            await click(propertyPage,'#probe-open')
            await eventually(async ()=>(await call('wos_calculation_property_roundtrip',inspectProperty)).body,
              result=>result.facts?.dialog_kind_field_matches,'asynchronous property dialog population')
            await permitProperty('validate',fixtureName,fixtureName+'-Invalid')
            const unlinked=(await call('wos_calculation_property_roundtrip',{...propertyScope,action:'validate',ticket:'ticket-validate'})).body
            assert.equal(unlinked.status,'property_native_page_unverified',JSON.stringify(unlinked))
            assert.equal(unlinked.dispatched,false)
            assert.equal(unlinked.facts.dialog_linked,false)
            await click(propertyPage,'#probe-cancel')
            for(const [action,expected,requested] of [['validate',fixtureName,fixtureName+'-Invalid'],['apply',fixtureName,temporary],['restore',temporary,fixtureName]]) {
              await permitProperty(action,expected,requested)
              const request={...propertyScope,action,ticket:'ticket-'+action}
              const result=(await call('wos_calculation_property_roundtrip',request)).body
              assert.equal(result.status,action==='validate'?'validation_rejected':'updated_readback_pending',JSON.stringify(result))
              await call('wos_calculation_property_roundtrip',request,'wos_property_authorization_required')
              if(action==='validate') assert.equal(result.cancelled,true)
              const expectedCold=action==='validate'?expected:requested
              assert.equal(await inspectText(propertyPage,'#probe-row'),expectedCold)
              await permitProperty('inspect',fixtureName,fixtureName)
              const properties=(await call('wos_calculation_property_roundtrip',inspectProperty)).body
              assert.equal(properties.calculation_guid,authorization.calculation_guid)
              assert.equal(properties.name,expectedCold)
              assert.equal(properties.id_source,'frozen-worker-properties')
            }
            assert.equal(await inspectText(propertyPage,'#property-saves'),'2')
            mark('属性绑定同源子帧原生行，等待弹窗异步字段，读取父帧校验通知，同 GUID 改名及恢复')
          }
          if (engine === 'ace') {
            await click(where, '#obscure-editor')
            const blocked = (await call('wos_inspect_editor', { ...args, editor: { frame_id: discovery.frame_id } },
              'editor_frame_obscured')).body
            assert.equal(blocked.details.facts.local_hit, true)
            assert.equal(blocked.details.facts.baseline_matches, true)
            assert.equal(blocked.details.facts.connection_record_matches, true)
          }
          editorEvidence.push({ engine, fixture: kind, baseline_sha256: discovery.sha256, restored_sha256: after.sha256,
            utf8_bytes: discovery.utf8_bytes, marker_observed: restored.marker_observed,
            redo_available: restored.redo_available, save_invoked: restored.save_invoked, compile_invoked: restored.compile_invoked })
          await rm(join(root, 'editor-probe-permit.json'))
          await call('stop_slot', { slot_id: where.slot_id })
        }
        assert.deepEqual(fixture.saves, saveCounts)
        mark('worker-space 真实 Monaco 空源码冷读及冻结后原生撤销，新旧 Ace 与脱敏失败回归', { editors: editorEvidence })
      }
      mark('隔离双席无 sessionStorage 账号时，管理卡与 stdio 从角色 2 业务行区分匹配、错号和待核实')
      mark('WOS 建模默认父根组可继续，唯一本人根组经冷读确认，子组仍阻断')
      mark('准确角色登录业务码提前结束，管理卡与同租约冷读保留安全状态')
      mark('原生登录按两席锁定账号在顶层页面同步模型，隔离 realm、漏 blur、错误 origin 与重复提交均被拒绝')
      mark('WOS 关闭记住密码，精确角色登录响应脱敏，SDK 与云、超时和二次操作可独立观测')
      mark('席位卡显示已验证平台身份和可读自动标题，撤权、接管、导航与退出使账号证明失效')
    }
    await call('stop_slot', { slot_id: retained.report.slot.slotId })
    mark('WOS 后台登录诊断门禁、视口、正文脱敏、HTTP 200 误判防护与临时席位清理和保留')
  }
  await click(a, '#draft')
  await type(a, '未保存文本 ✓')
  if (!legacy && (!vertical || desktopRefinements)) {
    const repeatExe = packaged || appProcess.spawnfile
    const repeatArgs = packaged ? ['--show-inactive'] : [resolve('.'), '--show-inactive']
    const foregroundBeforeView = front()
    await promisify(execFile)(repeatExe, repeatArgs, { env: { ...process.env, NAGI_DATA_DIR: userData }, timeout: 10000 })
    await eventually(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()), Boolean,
      'show inactive')
    assert.equal(front(), foregroundBeforeView)
    const openedView = app.waitForEvent('window')
    await manager.locator('[data-slot="Account A"]').getByRole('button', { name: '查看', exact: true }).click()
    const view = await openedView
    await view.getByText('只读查看', { exact: true }).waitFor()
    await manager.locator('.overview .desk').waitFor()
    const preview = view.getByTestId('read-only-frame')
    const image = preview.getByRole('img', { name: '当前页面实时画面' })
    await image.waitFor()
    await view.waitForFunction(() => document.querySelector('[data-testid=read-only-frame] img')?.naturalWidth > 0)
    const initial = await image.getAttribute('src')
    await click(a, '#paint-frame')
    await eventually(() => image.getAttribute('src'), source => source && source !== initial, 'read-only live frame')
    await click(a, '#increment')
    const count = await inspectText(a, '#count')
    const beforeViewInput = await readPage(`({ draft: document.querySelector('#draft').value, scroll: scrollY,
      inputs: window.realInputs, marker: window.memoryMarker })`)
    await preview.click({ position: { x: 150, y: 120 } })
    await view.keyboard.type('read-only input')
    await view.mouse.wheel(0, 500)
    assert.deepEqual(await readPage(`({ draft: document.querySelector('#draft').value, scroll: scrollY,
      inputs: window.realInputs, marker: window.memoryMarker })`), beforeViewInput)
    assert.equal(await inspectText(a, '#count'), count)
    assert.equal((await state()).takeover, null)
    assert.equal(await view.getByRole('textbox', { name: '修改网址' }).count(), 0)
    await view.getByRole('button', { name: '复制网址', exact: true }).click()
    const actualAddress = await app.evaluate(({ clipboard }) => clipboard.readText())
    assert.equal(actualAddress, fixture.origin + '/')
    await invokeAddressMenu(view)
    const viewConfirm = view.getByRole('dialog', { name: '确认接管' })
    await viewConfirm.waitFor()
    await viewConfirm.getByRole('button', { name: '取消', exact: true }).click()
    assert.equal((await state()).slots.find(slot => slot.slot_id === a.slot_id).controller, 'codex')
    await view.screenshot({ path: join(evidence, 'desktop-view.png') })
    const closedView = view.waitForEvent('close')
    await view.getByRole('button', { name: '关闭查看', exact: true }).click()
    await closedView
    await manager.locator('.overview .desk').waitFor()
    assert.equal((await readySlot(a.slot_id)).pages[0].page_id, a.page_id)
    assert.equal((await state()).slots.find(slot => slot.slot_id === a.slot_id).controller, 'codex')
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide())
    mark('桌面查看实时更新，键鼠留在管理窗口，关闭后页面与控制权连续')
  }
  const fixturePid = await app.evaluate(() => process.pid)
  const backgroundFront = await eventually(front, current => {
    if (!current || current.includes('0x0-0x0')) return false
    const info = execFileSync('/usr/bin/lsappinfo', ['info', '-only', 'pid', current], { encoding: 'utf8' })
    const activePid = info.match(/pid = (\d+)/)?.[1]
    return Boolean(activePid) && Number(activePid) !== fixturePid
  }, 'another application in front before background input')
  await call('scroll_page', { ...a, x: 130, y: 620, delta_x: 0, delta_y: 500 })
  await eventually(() => readPage('scrollY'), (x) => x?.value > 300, 'scroll')
  await click(a, '#modal')
  const original = await readPage(`({ draft: document.querySelector('#draft').value, open: document.querySelector('dialog').open,
    scroll: scrollY, marker: window.memoryMarker })`)
  assert.equal(original.value.draft, '未保存文本 ✓')
  assert.ok(original.value.open && original.value.scroll > 300 && original.value.marker)
  await shot(a, 'background-A.png')
  await delay(450)
  assert.equal(front(), backgroundFront)
  mark('后台输入、模态框、滚动和原尺寸 PNG，前台应用保持不变', { build: build.version })
  const takeover = await takeOverFromOverview(manager.locator('[data-slot="Account A"]'))
  await takeover.getByRole('button', { name: legacy ? '交还给 Codex' : '交还' }).waitFor()
  if (!legacy) await takeover.getByText('协同操作', { exact: true }).waitFor()
  assert.deepEqual(await readPage(`({ draft: document.querySelector('#draft').value, open: document.querySelector('dialog').open,
    scroll: scrollY, marker: window.memoryMarker })`), original)
  assert.equal((await takeover.evaluate(() => window.nagi.state())).takeover.page_id, a.page_id)
  await click(a, '#dismiss')
  assert.equal((await readPage('document.querySelector("dialog").open')).value, false)
  await click(a, '#open-modal')
  assert.equal((await readPage('document.querySelector("dialog").open')).value, true)
  const takeoverHost = await app.browserWindow(takeover)
  const viewMounted = await takeoverHost.evaluate((host, id) =>
    host.contentView.children.some(view => view.webContents?.id === id), original.id)
  assert.equal(viewMounted, true)
  const mountedGeometry = await readPage('({ width:innerWidth, height:innerHeight, dpr:devicePixelRatio, scale:visualViewport.scale })')
  assert.deepEqual(mountedGeometry.value, { width: 1920, height: 1080, dpr: 1, scale: 1 })
  assert.equal(await takeoverHost.evaluate(host => host.isVisible()), false)
  assert.equal(front(), backgroundFront)
  if (!legacy && (!vertical || desktopRefinements)) {
    const settings = manager.getByRole('dialog', { name: '设置' })
    assert.equal(await manager.getByRole('button', { name: 'MCP 接入', exact: true }).count(), 0)
    await manager.getByRole('button', { name: '设置', exact: true }).click()
    assert.equal(await settings.evaluate(node => node.getBoundingClientRect().right === innerWidth &&
      node.getBoundingClientRect().height === innerHeight), true)
    await settings.getByRole('heading', { name: '浏览器扩展' }).waitFor()
    const extensionDir = join(userData, 'fixture-extension')
    await mkdir(extensionDir)
    await writeFile(join(extensionDir, 'manifest.json'), JSON.stringify({
      manifest_version: 3, name: 'Nagi fixture extension', version: '1.0.0'
    }))
    await app.evaluate(({ webContents }, { id, path }) => webContents.fromId(id).session.extensions.loadExtension(path),
      { id: original.id, path: extensionDir })
    await settings.getByRole('button', { name: 'MCP 接入', exact: true }).click()
    await settings.getByRole('heading', { name: 'MCP 接入' }).waitFor()
    await settings.getByRole('button', { name: '复制配置' }).waitFor()
    await settings.getByRole('button', { name: '浏览器扩展', exact: true }).click()
    await settings.getByRole('combobox').selectOption(a.slot_id)
    await settings.getByText('Nagi fixture extension', { exact: true }).waitFor()
    await manager.screenshot({ path: join(evidence, 'settings-drawer.png') })
    await settings.getByRole('button', { name: '关闭设置', exact: true }).click()

    const urlSeat = target(await readySlot((await start('URL Window', 'web')).slot_id))
    const otherOpened = app.waitForEvent('window')
    await manager.locator('[data-slot="URL Window"]').getByRole('button', { name: '查看', exact: true }).click()
    const otherWindow = await otherOpened
    await otherWindow.getByLabel('当前网址', { exact: true }).waitFor()
    await otherWindow.getByRole('status').filter({ hasText: /^只读查看$/ }).waitFor()
    const activeOperation = call('click_and_observe', { ...urlSeat, selector: '#delay',
      receipt: { url: fixture.origin + '/delayed', method: 'GET', response_fields: { ok: true }, timeout_ms: 3500 } })
    await otherWindow.getByRole('status').filter({ hasText: /^自动操作$/ }).waitFor()
    await activeOperation
    await otherWindow.getByRole('status').filter({ hasText: /^只读查看$/ }).waitFor()
    const addressInput = otherWindow.getByRole('textbox', { name: '修改网址' })
    assert.equal(await addressInput.count(), 0)
    await assert.rejects(otherWindow.evaluate(({ slot_id, page_id, url }) => window.nagi.navigate(slot_id, page_id, url),
      { ...urlSeat, url: fixture.origin + '/?blocked=1' }), /not under human control/)
    await invokeAddressMenu(otherWindow)
    const confirmation = otherWindow.getByRole('dialog', { name: '确认接管' })
    await confirmation.getByRole('button', { name: '确认接管', exact: true }).click()
    await addressInput.waitFor()
    assert.equal(await addressInput.inputValue(), fixture.origin + '/')
    await addressInput.fill(fixture.origin + '/?desktop-right-click=1')
    await otherWindow.getByRole('button', { name: '前往', exact: true }).click()
    await addressInput.waitFor({ state: 'hidden' })
    await eventually(() => app.evaluate(({ webContents }, url) => webContents.getAllWebContents()
      .some(contents => contents.getURL() === url), fixture.origin + '/?desktop-right-click=1'),
    Boolean, 'native navigation to edited address')
    await otherWindow.getByRole('button', { name: '复制网址', exact: true }).click()
    assert.equal(await app.evaluate(({ clipboard }) => clipboard.readText()), fixture.origin + '/?desktop-right-click=1')
    await otherWindow.getByRole('button', { name: '后退', exact: true }).click()
    await eventually(() => otherWindow.getByRole('button', { name: '前进', exact: true }).isEnabled(), Boolean, 'browser back')
    await invokeAddressMenu(otherWindow)
    await addressInput.waitFor()
    assert.equal(await addressInput.inputValue(), fixture.origin + '/')
    await otherWindow.getByRole('button', { name: '取消修改网址', exact: true }).click()
    await addressInput.waitFor({ state: 'hidden' })
    assert.equal((await state()).slots.filter(slot => [a.slot_id, urlSeat.slot_id].includes(slot.slot_id) &&
      slot.controller === 'human').length, 2)
    const otherHost = await app.browserWindow(otherWindow)
    const nativeTabUrl = fixture.origin + '/preview?link=1'
    await app.evaluate(({ Menu }) => {
      globalThis.nagiMenuProbe = []
      const build = Menu.buildFromTemplate
      Menu.buildFromTemplate = (template) => {
        globalThis.nagiMenuProbe.push({ menu: template.map(item => item.label).filter(Boolean) })
        const open = template.find((item) => item.label === '在新标签页打开链接')
        if (open && !template.some((item) => item.label === '复制链接地址')) throw Error('Link context menu missing copy')
        return { popup: () => { if (open) { Menu.buildFromTemplate = build; open.click() } } }
      }
    })
    await otherHost.evaluate(async (host) => {
      host.showInactive()
      const view = host.contentView.children.find(view => view.webContents !== host.webContents)
      const contents = view.webContents
      contents.once('context-menu', (_event, detail) => {
        globalThis.nagiMenuProbe.push({ x: detail.x, y: detail.y, link: Boolean(detail.linkURL) })
      })
      const metrics = await contents.executeJavaScript(`(() => {
        const bounds = document.querySelector('#preview-link').getBoundingClientRect()
        return {x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2, width: innerWidth}
      })()`)
      const ratio = view.getBounds().width / metrics.width
      const point = { x: Math.round(metrics.x * ratio), y: Math.round(metrics.y * ratio) }
      for (const type of ['mouseDown', 'mouseUp']) {
        contents.sendInputEvent({type, ...point, button:'right', clickCount:1})
      }
    })
    try {
      await eventually(() => app.evaluate(({ webContents }, url) => webContents.getAllWebContents()
        .some(contents => contents.getURL() === url), nativeTabUrl), Boolean, 'link opened via page context menu')
    } catch (error) {
      console.error('Page context menu probe:', await app.evaluate(() => globalThis.nagiMenuProbe))
      throw error
    }
    const otherClosed = otherWindow.waitForEvent('close')
    await otherHost.evaluate(host => host.close())
    await otherClosed
    assert.equal((await state()).slots.find(slot => slot.slot_id === urlSeat.slot_id).controller, 'codex')
    assert.equal((await state()).slots.find(slot => slot.slot_id === a.slot_id).controller, 'human')
    const urlCard = manager.locator('[data-slot="URL Window"]')
    const menu = urlCard.getByLabel('席位更多操作')
    assert.equal(await urlCard.getByRole('button', { name: '停止席位…' }).count(), 0)
    await menu.click()
    await urlCard.getByRole('button', { name: '停止席位…' }).click()
    const stopDialog = manager.getByRole('dialog', { name: '停止席位' })
    await stopDialog.getByRole('button', { name: '取消', exact: true }).click()
    assert.ok((await state()).slots.some(slot => slot.slot_id === urlSeat.slot_id))
    await menu.click()
    await urlCard.getByRole('button', { name: '停止席位…' }).click()
    await stopDialog.getByRole('button', { name: '停止席位', exact: true }).click()
    await urlCard.waitFor({ state: 'detached' })
    mark('实际自动化状态、设置抽屉和扩展、双窗口独立控制、网页右键菜单与停止确认')
  }
  await takeover.getByRole('button', { name: legacy ? '交还给 Codex' : '交还' }).click()
  if (!legacy) {
    const childClose = takeover.waitForEvent('close')
    await takeover.getByRole('button', { name: '关闭查看', exact: true }).click()
    await childClose
  }
  await manager.locator('.overview .desk').waitFor()
  await click(a, '#dismiss')
  assert.equal((await readPage('document.querySelector("dialog").open')).value, false)
  mark('隐藏管理窗口接管和交还同一 WebContents，保留内存、输入、模态和滚动',
    { webContentsId: original.id })
  if (!vertical) {
    await click(a, '#login')
    await type(a, 'A')
    await click(a, '#sign-in')
    await readySlot(a.slot_id, 'A')
    const launched = await start('Account B')
    const b = target(await readySlot(launched.slot_id))
    await click(b, '#login')
    await type(b, 'B')
    await click(b, '#sign-in')
    await readySlot(b.slot_id, 'B')
    await checkStorage(a, 'A')
    await checkStorage(b, 'B')
    const background = front()
    const screenshotA = PNG.sync.read(await shot(a, 'signed-in-A.png'))
    const screenshotB = PNG.sync.read(await shot(b, 'background-B.png'))
    const closeColor = (actual, expected) => actual.every((channel, index) => Math.abs(channel - expected[index]) <= 8)
    assert.ok(closeColor(rgb(screenshotA, 1250, 330), [228, 239, 224]))
    assert.ok(closeColor(rgb(screenshotB, 1250, 330), [23, 47, 97]))
    for (let index = 2; index <= 4; index++) {
      await delay(200)
      const still = PNG.sync.read(await shot(a, 'static-A-' + index + '.png'))
      assert.ok(closeColor(rgb(still, 1250, 330), [228, 239, 224]))
      assert.equal(front(), background)
    }
    await click(a, '#paint-frame')
    const painted = PNG.sync.read(await shot(a, 'updated-A.png'))
    const [red, green, blue] = rgb(painted, 1250, 330)
    assert.ok(red > green + 75 && green > blue + 15, 'The new orange frame is captured on the same target')
    mark('隐藏静止页连续四张 PNG，页面改变后为当前画面，前台焦点保持不变')
    for (const opener of ['#preview', '#preview-link']) {
      await click(b, opener)
      const withPreview = await eventually(async () => (await state()).slots.find((s) => s.slot_id === b.slot_id),
      (s) => s?.pages.length === 2 && s.pages[1].ready, 'preview')
      assert.equal(withPreview.pages[1].opener_id, b.page_id)
      assert.ok(withPreview.pages[1].title.includes('B'))
      const preview = { slot_id: b.slot_id, page_id: withPreview.pages[1].page_id }
      await waitData('read_diagnostics', { ...preview, kind: 'request' },
        data => data.events.some(event => event.url === fixture.origin + '/preview'), 'popup first navigation diagnostics')
      assert.match(await inspectText(preview, 'p'), /Preview for B/)
      await call('close_page', preview)
      await eventually(async () => (await state()).slots.find((s) => s.slot_id === b.slot_id),
        (s) => s?.pages.length === 1, 'preview closure')
    }
    await call('navigate_page', { ...b, url: fixture.origin + '/?after-previews=1' })
    await readySlot(b.slot_id, 'B')
    await checkStorage(b, 'B')
    await call('inspect_page', { slot_id: a.slot_id, page_id: b.page_id }, 'page_not_found')
    assert.equal(front(), background)
    const harnessA = await waitData('harness_status', a, state => state.status !== 'connecting', 'A harness')
    const harnessB = await waitData('harness_status', b, state => state.status !== 'connecting', 'B harness')
    assert.equal(harnessA.status, 'ready', JSON.stringify(harnessA))
    assert.equal(harnessB.status, 'ready', JSON.stringify(harnessB))
    assert.notEqual(harnessA.name, harnessB.name)
    const discovery = (await call('harness_inspect', a)).body
    assert.deepEqual(discovery.targets.map(x => x.targetId), [a.page_id])
    assert.equal(discovery.page.w, 1920)
    assert.equal((await call('harness_inspect', b)).body.targets[0].targetId, b.page_id)
    await call('harness_click', { slot_id: a.slot_id, page_id: b.page_id, x: 0, y: 0 }, 'page_not_found')
    const buttonPoint = await readPage(`(() => {
      const bounds = document.querySelector('#increment').getBoundingClientRect()
      return { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 }
    })()`, '/?after-previews=1')
    const bPoint = buttonPoint.value
    const handover = await takeOverFromOverview(manager.locator('[data-slot="Account A"]'))
    await handover.getByRole('button', { name: legacy ? '交还给 Codex' : '交还' }).waitFor()
    await call('click', { ...a, selector: '#increment' })
    await call('harness_click', { ...a, ...bPoint })
    await call('harness_click', { ...b, ...bPoint })
    assert.equal(await inspectText(b, '#count'), '1')
    assert.equal(await inspectText(a, '#count'), '2')
    mark('真实 browser-harness 独立上下文发现、点击及接管协同操作')
    await handover.getByRole('button', { name: legacy ? '交还给 Codex' : '交还' }).click()
    if (!legacy) {
      const handoverClosed = handover.waitForEvent('close')
      await handover.getByRole('button', { name: '关闭查看', exact: true }).click()
      await handoverClosed
    }
    await manager.locator('.overview .desk').waitFor()
    const uiEffect = (await call('click_and_observe', { ...b, selector: '#increment',
      ui: { selector: '#count', text: '2' } })).body
    assert.equal(uiEffect.status, 'ui_changed')
    if (!legacy) {
      const rows = (await call('start_slot', { profile_id: 'Row target fixture', ephemeral: true,
        url: fixture.origin + '/row-target-host' })).body
      const rowPage = target(await readySlot(rows.slot_id))
      const rowFrame = await waitData('list_frames', rowPage, data => data.frames.some(frame =>
        frame.url === fixture.origin + '/row-target'), 'row target frame')
      const frame_id = rowFrame.frames.find(frame => frame.url === fixture.origin + '/row-target').id
      const screen = await call('screenshot',rowPage)
      const center = (await readPage(`(() => {
        const r=document.querySelector('#block').getBoundingClientRect()
        return {x:r.left+r.width/2,y:r.top+r.height/2}
      })()`,'/row-target-host')).value
      const hit = (await call('hit_test_page',{...rowPage,screenshot_id:screen.body.screenshot_id,...center})).body
      assert.ok(hit.context.some(node=>node.role==='button'&&node.name==='Block frame'))
      await call('hit_test_page',{...b,screenshot_id:screen.body.screenshot_id,...center},'screenshot_reference_stale')
      const systemArgs=text=>({...rowPage,frame_id,target:{role:'button',text:'进入',
        within:{fence_selector:'#systems',anchor:{selector:'.system-title',text}}},ui:{selector:'#system-result',text:'组态'}})
      await call('click_and_observe',systemArgs('歧义系统'),'target_not_interactable')
      assert.equal((await call('click_and_observe',systemArgs('组态'))).body.status,'ui_changed')
      const rowArgs = (cell_text, text = '可信 01') => ({ ...rowPage, frame_id,
        target: { role: 'button', text: '编辑', within: { row_selector: '.entry', cell_selector: '.name', cell_text } },
        ui: { selector: '#result', text } })
      for (const name of ['测试模型', '重复模型', '双按钮', '父行', '可滚动模型']) {
        await call('click_and_observe', rowArgs(name), 'target_not_interactable')
      }
      const frameText = async selector => (await call('inspect_page', { ...rowPage, frame_id, selector })).body.document.text
      await eventually(() => frameText('#recycled'), text => text === '已换行', 'virtual row recycled')
      assert.equal(await frameText('#result'), '待编辑')
      assert.equal((await call('click_and_observe', rowArgs('测试模型 01'))).body.status, 'ui_changed')
      assert.equal(await frameText('#result'), '可信 01')
      const guarded = { ...rowPage, frame_id, selector: '#guard-submit', ui: { selector: '#guard-result', text: '可信创建' } }
      for (const [selector, value] of [['#new-name', 'different'], ['.visible-guard', 'fixture-name'],
        ['#secret-name', 'fixture-name'], ['#hidden-name', 'fixture-name']]) {
        const denied = (await call('click_and_observe', { ...guarded, require_input: { selector, value } },
          'input_precondition_failed')).body
        assert.doesNotMatch(JSON.stringify(denied), /fixture-name|different|secret-name/)
      }
      assert.equal(await frameText('#guard-result'), '未创建')
      assert.equal((await call('click_and_observe', { ...guarded,
        require_input: { selector: '#new-name', value: 'fixture-name' } })).body.status, 'ui_changed')
      await click(rowPage, '#block')
      await call('click_and_observe', rowArgs('测试模型 010', '可信 010'), 'target_not_interactable')
      assert.equal(await frameText('#result'), '可信 01')
      await call('stop_slot', { slot_id: rowPage.slot_id })
      mark('在同一 iframe 按精确单元格点唯一行按钮，拒绝重复、子行、遮挡及滚动换行')
      mark('可信点击前同帧验证单一可见普通文本框，拒绝错值、重复、隐藏及密码框')
      mark('短期截图点命中返回控件语义，明确边界的最小祖先定位可排除相同进入按钮')
    }
    const old = (await call('read_diagnostics', b)).body.cursor
    await click(b, '#delay')
    const timed = (await call('click_and_observe', { ...b, selector: '#delay',
      receipt: { url: fixture.origin + '/delayed', method: 'GET', response_fields: { ok: true }, timeout_ms: 150 } })).body
    assert.equal(timed.status, 'timeout_unknown')
    const received = await waitData('read_diagnostics', { ...b, after: old, kind: 'response' },
      (data) => data.events.filter((event) => event.url.endsWith('/delayed')).length === 2, 'delayed network response')
    assert.equal(fixture.requests.get('B'), 2)
    const requestId = received.events.find((event) => event.url.endsWith('/delayed')).request_id
    const retained = await waitData('read_response', { ...b, request_id: requestId },
      (data) => data.status === 'available', 'response body')
    assert.equal(retained.body, 'B')
    assert.equal((await call('read_response', { ...a, request_id: requestId })).body.status, 'unknown_or_expired')
    if (!legacy) {
      const url = fixture.origin + '/delayed'
      const observations = (await call('observe_pages', { queries: [
        { ...a, dom: { selector: '#delay', max_text: 2 }, request: { url } },
        { ...b, after: old, dom: { selector: '#delay' }, request: { url, method: 'GET' },
          body: { mode: 'text', max_bytes: 1 } },
        { ...a, request: { request_id: requestId } },
        { ...b, frame_id: 'missing-frame', request: { url } }
      ] })).body.pages
      assert.equal(observations[0].page_id, a.page_id)
      assert.equal(observations[0].request, null)
      assert.equal(observations[0].pending, true)
      assert.equal(observations[0].truncated, true)
      assert.equal(observations[1].document.controls[0].id, 'delay')
      assert.equal(observations[1].request.state, 'finished')
      assert.equal(observations[1].request.body.text, 'B')
      assert.equal(observations[1].pending, false)
      assert.ok(observations[1].cursor > old)
      assert.equal(observations[2].request, null)
      assert.equal(observations[3].status, 'frame_not_found')
      const endpoint = fixture.origin + '/observe-fixture'
      const queries = [a, b].map(page => ({ ...page, dom: { selector: '#account' }, request: { url: endpoint },
        body: { mode: 'fields', fields: ['ok', 'fixtureAccount'] } }))
      const fields = (await call('observe_pages', { queries })).body.pages
      assert.deepEqual(fields.map(page => page.request.body.fields), [{ ok: true, fixtureAccount: 'A' }, { ok: true, fixtureAccount: 'B' }])
      const oldRead = async (page, index) => {
        await call('inspect_page', { ...page, selector: '#account' })
        await call('read_diagnostics', { ...page, kind: 'response' })
        await call('read_response', { ...page, request_id: fields[index].request.request_id })
      }
      const modes = {
        serial: async () => { await oldRead(a, 0); await oldRead(b, 1) },
        parallel: () => Promise.all([oldRead(a, 0), oldRead(b, 1)]),
        batch: () => call('observe_pages', { queries })
      }
      const samples = { serial: [], parallel: [], batch: [] }
      for (let round = 0; round < 18; round++) {
        for (const [name, measure] of Object.entries(modes)) {
          const started = performance.now()
          await measure()
          if (round >= 3) samples[name].push(performance.now() - started)
        }
      }
      const fixtureMedianMs = Object.fromEntries(Object.entries(samples).map(([name, values]) => [
        name, Number(values.sort((x, y) => x - y)[Math.floor(values.length / 2)].toFixed(2))
      ]))
      mark('批量只读观测支持分席游标、控件、最新请求和白名单正文，拒绝跨页请求和无效 frame', { fixtureMedianMs })
    }
    assert.ok(!(await call('read_diagnostics', { ...a, kind: 'response' })).body.events.some((event) => event.url.endsWith('/delayed')))
    assert.ok((await call('read_diagnostics', { ...b, kind: 'console' })).body.events.some((event) => event.page_id === b.page_id))
    await click(b, '#ws')
    await click(b, '#signaled-failure')
    await waitData('read_diagnostics', { ...b, kind: 'websocket_sent' },
      data => data.events.some(event => event.message === '测试请求'), 'WebSocket outbound')
    await waitData('read_diagnostics', { ...b, kind: 'websocket_received' },
      data => data.events.some(event => event.message === '测试响应'), 'WebSocket inbound')
    await waitData('read_diagnostics', { ...b, kind: 'exception' },
      data => data.events.some(event => event.message.includes('fixture exception')), 'renderer exception')
    mark('双席位、两种后台预览、截图像素、诊断、响应正文、WebSocket 和单次点击超时')
    const wos = { ...a, expected_account: 'A' }
    const object = { opener: '#open-model', frame_name: 'wos-function', frame_url: fixture.origin + '/editor',
      object_id: 'fixture-function', identity_selector: '#active-function' }
    const opened = (await call('wos_open_object', { ...wos, object })).body
    assert.equal(opened.status, 'object_opened')
    const editor = { frame_id: opened.frame_id, identity_selector: object.identity_selector, object_id: object.object_id,
      editor_selector: '#live-model', model_uri: 'inmemory://nagi/fixture-function' }
    let originalSource
    for (let index = 0; index < 60; index++) {
      const result = await mcp.callTool({ name: 'wos_read_monaco', arguments: { ...wos, editor } })
      if (!result.isError) { originalSource = JSON.parse(result.content[0].text); break }
      await delay(130)
    }
    assert.ok(originalSource, 'real Monaco editor ready in owning frame')
    assert.equal(originalSource.text, '初始内容\nline 2')
    const nextSource = '第一行\nfunction 静航() {\n  return "完整回读"\n}'
    await call('wos_replace_monaco', { ...b, expected_account: 'A', editor, baseline_sha256: originalSource.sha256,
      text: nextSource }, 'account_not_verified')
    const replaced = (await call('wos_replace_monaco', { ...wos, editor, baseline_sha256: originalSource.sha256,
      text: nextSource })).body
    assert.equal(replaced.text, nextSource)
    assert.equal(replaced.version, originalSource.version + 1)
    await call('wos_replace_monaco', { ...wos, editor, baseline_sha256: originalSource.sha256,
      text: 'incorrect' }, 'editor_baseline_drift')
    const saved = (await call('wos_save_verify', { ...wos, save: {
      editor, open: object, save_selector: '#save-model', close_selector: '#close-model',
      expected_sha256: replaced.sha256, receipt: { url: fixture.origin + '/save', method: 'POST',
        request_fields: { object_id: object.object_id }, response_fields: { ok: true, object_id: object.object_id } }
    } })).body
    assert.equal(saved.status, 'persisted', JSON.stringify(saved))
    assert.notEqual(saved.frame_id, opened.frame_id)
    assert.equal(fixture.sources.get('A'), nextSource)
    assert.equal(fixture.saves.get('A'), 1)
    assert.equal(fixture.saves.get('B'), undefined)
    mark('真实 Monaco 嵌套 frame，唯一模型全量替换、基线拒绝、保存一次和重开读回')
    const crashed = await app.evaluate(async ({ webContents }, origin) => {
      const targets = webContents.getAllWebContents().filter(wc => !wc.isDestroyed() && wc.getURL() === origin + '/')
      for (const candidate of targets) {
        const label = await candidate.executeJavaScript('document.querySelector("#account")?.textContent')
        if (label === 'Account: A') {
          candidate.forcefullyCrashRenderer()
          return true
        }
      }
      return false
    }, fixture.origin)
    assert.equal(crashed, true)
    await eventually(async () => (await state()).slots.find((s) => s.slot_id === a.slot_id),
      (slot) => slot?.pages[0]?.ready === false, 'crashed renderer state')
    await click(b, '#increment')
    const recovery = (await call('recover_page', a)).body
    assert.notEqual(recovery.page_id, a.page_id)
    await readySlot(a.slot_id, 'A')
    await call('inspect_page', a, 'page_not_found')
    mark('A 渲染器异常时 B 仍可操作，A 在原资料内重建并核验身份')
    const rescued = { slot_id: a.slot_id, page_id: recovery.page_id }
    await click(rescued, '#sign-out')
    await readySlot(a.slot_id, null)
    await checkStorage(b, 'B')
    assert.equal(await inspectText(rescued, '#account'), 'Account: signed out')
    await click(rescued, '#login')
    await type(rescued, 'A')
    await click(rescued, '#sign-in')
    await readySlot(a.slot_id, 'A')
    await call('stop_slot', { slot_id: a.slot_id })
    assert.equal((await readySlot(b.slot_id, 'B')).actual_account, 'B')
    await call('stop_slot', { slot_id: b.slot_id })
    await manager.getByRole('heading', { name: '暂无运行中的席位' }).waitFor()
    await closeMcp()
    await closeApp()
    await launch()
    for (const account of ['A', 'B']) {
      const restored = await start('Account ' + account, 'wos', null)
      const live = await readySlot(restored.slot_id, account)
      assert.equal(live.actual_account, account)
      await checkStorage(target(live), account)
      await call('stop_slot', { slot_id: restored.slot_id })
    }
    await manager.getByRole('heading', { name: '暂无运行中的席位' }).waitFor()
    mark('退出 A 后 B 正常，重启恢复 HttpOnly、Cookie、localStorage、IndexedDB、缓存和 worker')
    const alternate = (await call('start_slot', { profile_id: 'Web', url: fixture.origin + '/', viewport: { width: 1440, height: 900 } })).body
    await shot(target(await readySlot(alternate.slot_id)), '1440x900.png', 1440, 900)
    await call('stop_slot', { slot_id: alternate.slot_id })
    await manager.getByRole('heading', { name: '暂无运行中的席位' }).waitFor()
    mark('1440 × 900 通用视口与结束后空首页')
    const cards = async (count) => {
      await eventually(() => manager.locator('[data-cell]').count(), actual => actual === count, 'rendered card count')
      const rendered = await manager.locator('[data-cell]').evaluateAll((nodes) => nodes.map(node => {
        const rect = node.getBoundingClientRect()
        const actions = node.querySelector('.card-actions').getBoundingClientRect()
        const preview = node.querySelector('.slot-preview').getBoundingClientRect()
        return { id: node.dataset.slot, cell: Number(node.dataset.cell), rect: [rect.x, rect.y, rect.width, rect.height],
          actionsFit: actions.bottom < rect.bottom && actions.left >= preview.right }
      }))
      assert.ok(rendered.every(card => card.actionsFit), 'Horizontal cards fit their action buttons beside the preview')
      return rendered
    }
    const grid = []
    const one = await start('Grid 1', 'web')
    grid.push(one)
    const first = (await cards(1))[0]
    grid.push(await start('Grid 2', 'web'))
    const two = await cards(2)
    assert.deepEqual(two[0], first)
    for (let index = 3; index <= 6; index++) grid.push(await start('Grid ' + index, 'web'))
    const six = await cards(6)
    assert.deepEqual(six.slice(0, 2), two)
    assert.equal(new Set(six.map(card => card.rect[0])).size, 1)
    assert.equal(new Set(six.map(card => card.rect[1])).size, 6)
    await call('stop_slot', { slot_id: grid[1].slot_id })
    assert.deepEqual(await cards(5), six.filter(card => card.id !== 'Grid 2')
      .map((card, index) => ({ ...card, rect: six[index].rect })))
    grid[1] = await start('Replacement', 'web')
    const refilled = await cards(6)
    assert.deepEqual(refilled.find(card => card.id === 'Replacement').rect, six[1].rect)
    assert.deepEqual(refilled.filter(card => card.id !== 'Replacement'), six.filter(card => card.id !== 'Grid 2'))
    grid.push(await start('Grid 7', 'web'))
    const seven = await cards(7)
    assert.deepEqual(seven.slice(0, 6), refilled)
    assert.deepEqual(seven[6].rect.slice(2), first.rect.slice(2))
    const overviewHost = await app.browserWindow(manager)
    await overviewHost.evaluate(host => host.showInactive())
    await manager.locator('.slot-preview img').first().waitFor()
    const seatCard = manager.locator('[data-slot="Grid 3"]')
    const viewButton = seatCard.getByRole('button', { name: '查看', exact: true })
    const takeoverButton = seatCard.getByRole('button', { name: '接管', exact: true })
    const buttonPaint = (button) => button.evaluate((node) => {
      const { backgroundColor, backgroundImage, color } = getComputedStyle(node)
      return { backgroundColor, backgroundImage, color }
    })
    const heading = manager.locator('.overview .brand')
    await heading.hover()
    const idleView = await buttonPaint(viewButton)
    const idleTakeover = await buttonPaint(takeoverButton)
    const whiteHover = { backgroundColor: 'rgb(255, 255, 255)', backgroundImage: 'none', color: 'rgb(11, 15, 25)' }
    await seatCard.locator('.chrome-bar').hover()
    assert.deepEqual(await buttonPaint(viewButton), idleView)
    assert.deepEqual(await buttonPaint(takeoverButton), idleTakeover)
    for (const { button, other, idleOther, screenshot } of [
      { button: viewButton, other: takeoverButton, idleOther: idleTakeover, screenshot: 'seat-view-hover.png' },
      { button: takeoverButton, other: viewButton, idleOther: idleView, screenshot: 'seat-action-hover.png' }
    ]) {
      await button.hover()
      const hovered = await eventually(() => buttonPaint(button), paint => paint.backgroundColor === whiteHover.backgroundColor,
        'only the hovered seat action turns white')
      assert.deepEqual(hovered, whiteHover)
      assert.deepEqual(await buttonPaint(other), idleOther)
      await manager.evaluate(() => new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve))))
      const cardBounds = await seatCard.boundingBox()
      const buttonBounds = await button.boundingBox()
      const desktopImage = PNG.sync.read(Buffer.from(await overviewHost.evaluate(async (host) =>
        (await host.webContents.capturePage()).toPNG().toString('base64')), 'base64'))
      const scale = desktopImage.width / await manager.evaluate(() => innerWidth)
      const hoverImage = new PNG({ width: Math.floor(cardBounds.width * scale), height: Math.floor(cardBounds.height * scale) })
      PNG.bitblt(desktopImage, hoverImage, Math.round(cardBounds.x * scale), Math.round(cardBounds.y * scale),
        hoverImage.width, hoverImage.height, 0, 0)
      await writeFile(join(evidence, screenshot), PNG.sync.write(hoverImage))
      const x = Math.round((buttonBounds.x - cardBounds.x + buttonBounds.width / 2) * scale)
      const y = Math.round((buttonBounds.y - cardBounds.y + 6) * scale)
      const offset = (y * hoverImage.width + x) * 4
      assert.ok(hoverImage.data.subarray(offset, offset + 3).every((value) => value >= 245),
        'the rendered hovered button is white')
    }
    await heading.hover()
    assert.deepEqual(await buttonPaint(viewButton), idleView)
    assert.deepEqual(await buttonPaint(takeoverButton), idleTakeover)
    await manager.screenshot({ path: join(evidence, 'stable-grid.png') })
    await overviewHost.evaluate(host => host.hide())
    for (const slot of grid) await call('stop_slot', { slot_id: slot.slot_id })
    assert.equal(await manager.locator('[data-cell]').count(), 0)
    mark('单列横向席位卡，1/2/6/7 席固定尺寸，关闭和补位按席号紧凑排列')
  }
  }
  await manager.screenshot({ path: join(evidence, 'desk.png') })
  if (!legacy && !pageStateOnly && !sharedControlOnly) {
    const recoverySeat = target(await readySlot((await start('Desktop Recovery', 'web')).slot_id))
    await click(recoverySeat, '#increment')
    const host = await app.browserWindow(manager)
    await manager.locator('[data-slot="Desktop Recovery"]').waitFor()
    const oldRenderer = await host.evaluate((window) => window.webContents.getOSProcessId())
    await host.evaluate((window) => { setTimeout(() => window.webContents.forcefullyCrashRenderer(), 0) })
    await eventually(() => host.evaluate(async (window, previous) => {
      const contents = window.webContents
      if (contents.isCrashed() || contents.getOSProcessId() === previous) return false
      return contents.executeJavaScript('Boolean(document.querySelector(\'[data-slot="Desktop Recovery"]\'))')
    }, oldRenderer).catch(() => false), Boolean, 'overview renderer reload')
    assert.equal((await readySlot(recoverySeat.slot_id)).pages[0].page_id, recoverySeat.page_id)
    assert.equal(await inspectText(recoverySeat, '#count'), '1')
    await call('stop_slot', { slot_id: recoverySeat.slot_id })
    mark('管理窗口渲染进程崩溃后独立恢复，原网页席位和页面内状态连续')
  }
  const faults = await readFile(join(userData, 'nagi-errors.log'), 'utf8').catch((error) => error.code === 'ENOENT' ? '' : String(error))
  assert.equal(faults, '', 'No uncaught main process error in valid journeys')
  mark(sharedControlOnly ? '独立实例协作验收，无主进程异常' : '隐藏桌面无人值守验收，无主进程异常')
} catch (error) {
  await manager?.screenshot({ path: join(evidence, 'failure.png'), timeout: 1500 }).catch(() => undefined)
  console.error(error)
  process.exitCode = 1
} finally {
  await closeMcp().catch(() => undefined)
  await closeApp().catch((error) => { console.error(error); process.exitCode = 1 })
  fixture.close()
  await readFile(join(userData, 'nagi-errors.log')).then(data =>
    writeFile(join(evidence, 'nagi-errors.log'), data)
  ).catch(() => undefined)
  await rm(userData, { recursive: true, force: true })
  await writeFile(join(evidence, 'checks.json'), JSON.stringify({ packaged: packaged ?? null, buildSha256, checks, failed: Boolean(process.exitCode) }, null, 2))
}
