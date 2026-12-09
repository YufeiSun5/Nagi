import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright'

const root = await mkdtemp(join(tmpdir(), 'nagi-windows-sharing-'))
const apps = []

async function instance(name) {
  const executablePath = (name === 'sender' && process.env.NAGI_TEST_SENDER_EXECUTABLE) || process.env.NAGI_TEST_EXECUTABLE
  const env = { ...process.env, NAGI_DATA_DIR: join(root, name), NAGI_MCP_PORT: '0' }
  delete env.NAGI_WOS_LOGIN_CONFIG
  const app = await _electron.launch({ executablePath, args: [...(executablePath ? [] : [resolve('.')]), '--show-inactive'], env })
  apps.push(app)
  const page = await app.firstWindow()
  page.setDefaultTimeout(15000)
  await page.getByRole('button', { name: '设置', exact: true }).waitFor()
  return { app, page }
}

try {
  const pack = join(root, 'sender', 'packs', 'lan-example', '1.0.0')
  await mkdir(pack, { recursive: true })
  await writeFile(join(pack, 'manifest.json'), JSON.stringify({ apiVersion: 1, id: 'lan-example', name: 'LAN test fixture', version: '1.0.0' }))
  const sender = await instance('sender')
  const receiver = await instance('receiver')
  // Default startup is split workspace mode with single top-right Windows controls.
  await sender.page.locator('.workspace-split').waitFor()
  assert.equal(await sender.page.locator('.window-controls').count(), 1)
  assert.equal(await sender.page.locator('.workspace-sidebar .window-controls').count(), 0)
  await sender.page.evaluate(() => window.nagi.savePreferences({ layout_mode: 'multi' }))
  await sender.page.waitForFunction(() => !document.querySelector('.workspace-split'))
  const original = await sender.app.evaluate(({ BrowserWindow, screen }) => {
    const win = BrowserWindow.getAllWindows()[0]
    const area = screen.getDisplayMatching(win.getBounds()).workArea
    win.setBounds({ x: area.x + area.width - 440, y: area.y, width: 440, height: Math.min(760, area.height) })
    return { bounds: win.getBounds(), right: area.x + area.width }
  })
  await sender.page.evaluate(() => {
    const el = document.querySelector('.overview')
    globalThis.__overviewWidths = [el.getBoundingClientRect().width]
    globalThis.__overviewObserver = new ResizeObserver(() => {
      globalThis.__overviewWidths.push(el.getBoundingClientRect().width)
    })
    globalThis.__overviewObserver.observe(el)
  })
  await sender.page.getByRole('button', { name: '设置', exact: true }).click()
  await sender.page.locator('.settings-drawer[data-beside="true"]').waitFor()
  const expanded = await sender.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds())
  assert.ok(expanded.width > original.bounds.width && expanded.x + expanded.width <= original.right + 2)
  await sender.page.getByRole('button', { name: '关闭设置' }).click()
  await sender.page.waitForFunction(() => !document.querySelector('.settings-drawer[open]'))
  const restored = await sender.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds())
  const observedWidths = await sender.page.evaluate(() => {
    globalThis.__overviewObserver?.disconnect()
    return globalThis.__overviewWidths
  })
  const minW = Math.min(...observedWidths), maxW = Math.max(...observedWidths)
  assert.ok(maxW - minW <= 4, `Overview width twitched during settings toggle: ${JSON.stringify(observedWidths)}`)
  // Moving between mixed-DPI display edges can round a native bound on each conversion.
  for (const key of ['x', 'y', 'width', 'height']) assert.ok(Math.abs(restored[key] - original.bounds[key]) <= 2, key)
  console.log('PASS settings expand at screen edge, zero overview width twitch, and restore')

  for (const { page } of [sender, receiver]) {
    await page.getByRole('button', { name: '设置', exact: true }).click()
    await page.locator('.settings-nav').getByRole('button', { name: 'MCP Tools', exact: true }).click()
  }
  const send = sender.page.locator('.pack-transfer')
  const receive = receiver.page.locator('.lan-receive-panel')
  await receiver.page.getByRole('button', { name: '局域网接收' }).click()
  await send.locator('summary').click()
  await send.getByRole('checkbox').check()
  await send.getByRole('button', { name: /局域网/ }).click()
  const pin = await send.locator('.lan-code strong').innerText()
  assert.match(pin, /^\d{4}$/)
  await receive.getByRole('radio', { name: /LAN test fixture/ }).waitFor()
  const installed = join(root, 'receiver', 'packs', 'lan-example', '1.0.0', 'manifest.json')
  const counter = join(root, 'sender', 'lan-share-count.json')
  await receiver.app.evaluate(({ dialog }) => {
    dialog.showSaveDialog = dialog.showOpenDialog = async () => { throw Error('Unexpected file dialog') }
  })
  await receive.getByRole('textbox').fill(pin === '0000' ? '0001' : '0000')
  await receive.getByRole('button', { name: '接收并安装' }).click()
  await receive.getByText(/配对失败/).waitFor()
  await assert.rejects(readFile(installed), { code: 'ENOENT' })
  await assert.rejects(readFile(counter), { code: 'ENOENT' })
  await receive.getByRole('textbox').fill(pin)
  await receive.getByRole('button', { name: '接收并安装' }).click()
  await receive.getByText('已安装 LAN test fixture v1.0.0。').waitFor()
  await receiver.page.locator('[data-pack-product="lan-example"] summary').click()
  await receiver.page.locator('.pack-list').getByText('LAN test fixture', { exact: true }).waitFor()
  assert.equal(await readFile(counter, 'utf8'), '1')
  const originalManifest = await readFile(installed, 'utf8')
  assert.ok(await receiver.page.evaluate(async () => (await window.nagi.capabilityPacks()).packs.some(p => p.id === 'lan-example' && p.status === 'ready')))
  await send.getByRole('button', { name: '停止分享', exact: true }).click()
  await receive.getByText(/正在扫描/).waitFor()
  // Export a valid replacement that fails to load specifically on the receiving fixture.
  const entry = "if (process.env.NAGI_DATA_DIR.endsWith('receiver')) throw Error('receiver fixture cannot load');\n" +
    "export function registerSitePack() {}\n"
  await writeFile(join(pack, 'replacement.mjs'), entry)
  await writeFile(join(pack, 'manifest.json'), JSON.stringify({ ...JSON.parse(originalManifest), entry: 'replacement.mjs',
    files: { 'replacement.mjs': createHash('sha256').update(entry).digest('hex') } }))
  await sender.page.getByRole('button', { name: '热重载' }).click()
  await send.getByRole('button', { name: /局域网/ }).click()
  await receive.getByRole('radio', { name: /LAN test fixture/ }).waitFor()
  await receive.getByRole('textbox').fill(await send.locator('.lan-code strong').innerText())
  await receive.getByRole('button', { name: '接收并安装' }).click()
  await receive.getByRole('status').filter({ hasText: /receiver fixture cannot load/ }).waitFor()
  assert.equal(await readFile(installed, 'utf8'), originalManifest)
  assert.equal(await readFile(counter, 'utf8'), '1')
  assert.ok(!(await readdir(join(root, 'receiver'))).some(name => name.startsWith('.lan-receive-')))
  await send.getByRole('button', { name: '停止分享', exact: true }).click()
  console.log('PASS direct install, live list refresh, wrong PIN, failed replacement rollback, receipt count and cleanup')

  await sender.page.getByRole('button', { name: '关闭设置' }).click()
  await sender.page.getByRole('button', { name: '最小化窗口' }).click()
  assert.equal(await sender.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()), false)
  await sender.app.evaluate(({ app }) => app.emit('second-instance', {}, [], '', { windowMode: 'active' }))
  assert.equal(await sender.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()), true)
  console.log('PASS minimize overview to tray and restore running instance')
} finally {
  for (const app of apps.reverse()) await app.close()
  await rm(root, { recursive: true, force: true, maxRetries: 4 })
}
