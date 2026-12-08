import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright'

const root = await mkdtemp(join(tmpdir(), 'nagi-windows-sharing-'))
const executablePath = process.env.NAGI_TEST_EXECUTABLE
const apps = []

async function instance(name) {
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
  const original = await sender.app.evaluate(({ BrowserWindow, screen }) => {
    const win = BrowserWindow.getAllWindows()[0]
    const area = screen.getDisplayMatching(win.getBounds()).workArea
    win.setBounds({ x: area.x + area.width - 440, y: area.y, width: 440, height: Math.min(760, area.height) })
    return { bounds: win.getBounds(), right: area.x + area.width }
  })
  await sender.page.getByRole('button', { name: '设置', exact: true }).click()
  await sender.page.locator('.settings-drawer[data-beside="true"]').waitFor()
  const expanded = await sender.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds())
  assert.ok(expanded.width > original.bounds.width && expanded.x + expanded.width <= original.right + 2)
  await sender.page.getByRole('button', { name: '关闭设置' }).click()
  await sender.page.waitForFunction(() => !document.querySelector('.settings-drawer[open]'))
  const restored = await sender.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds())
  // Moving between mixed-DPI display edges can round a native bound on each conversion.
  for (const key of ['x', 'y', 'width', 'height']) assert.ok(Math.abs(restored[key] - original.bounds[key]) <= 2, key)
  console.log('PASS settings expand at screen edge and restore')

  for (const { page } of [sender, receiver]) {
    await page.getByRole('button', { name: '设置', exact: true }).click()
    await page.locator('.settings-nav').getByRole('button', { name: '能力包', exact: true }).click()
  }
  const send = sender.page.locator('.lan-share')
  const receive = receiver.page.locator('.lan-share')
  await receive.getByRole('button', { name: '接收方' }).click()
  await send.getByRole('button', { name: '分享方' }).click()
  await send.getByRole('button', { name: '开始分享' }).click()
  const pin = await send.locator('.lan-code strong').innerText()
  assert.match(pin, /^\d{4}$/)
  await receive.getByLabel('已发现的分享').waitFor()
  const destination = join(root, 'received.nagi-pack')
  await receiver.app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }) }, destination)
  await receive.getByRole('textbox').fill(pin === '0000' ? '0001' : '0000')
  await receive.getByRole('button', { name: '接收并保存' }).click()
  await receive.getByText(/配对失败/).waitFor()
  await assert.rejects(readFile(destination), { code: 'ENOENT' })
  await receive.getByRole('textbox').fill(pin)
  await receive.getByRole('button', { name: '接收并保存' }).click()
  await receive.getByText(/能力包已保存，可从/).waitFor()
  assert.equal(await readFile(join(root, 'sender', 'lan-share-count.json'), 'utf8'), '1')
  await receiver.app.evaluate(({ dialog }, file) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] }) }, destination)
  await receiver.page.evaluate(() => window.nagi.importCapabilityPack())
  assert.ok(await receiver.page.evaluate(async () => (await window.nagi.capabilityPacks()).packs.some(p => p.id === 'lan-example' && p.status !== 'unavailable')))
  await send.getByRole('button', { name: '关闭', exact: true }).click()
  await receive.getByText(/正在扫描/).waitFor()
  console.log('PASS multicast discovery, wrong and correct PIN, single count, package import and peer expiry')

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
