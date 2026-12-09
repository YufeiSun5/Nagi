import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, readFile, rm, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron } from 'playwright'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const repo = resolve(import.meta.dirname, '../..')
const shotsArg = process.argv.indexOf('--shots-dir')
const outDir = shotsArg !== -1 ? resolve(process.argv[shotsArg + 1]) : null
if (outDir) await mkdir(outDir, { recursive: true })

const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>Client Runtime System</title></head>
<body style="font-family:sans-serif;padding:24px;">
  <h1>Dialog Fixture</h1>
  <iframe id="sub" src="/sub"></iframe>
</body></html>`

const subHtml = `<!doctype html>
<html><head><meta charset="utf-8"></head><body><p>Subframe</p></body></html>`

const server = createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  res.end(req.url === '/sub' ? subHtml : html)
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const origin = `http://127.0.0.1:${server.address().port}`

const userData = await mkdtemp(join(tmpdir(), 'nagi-dialogs-e2e-'))
const readyFile = join(userData, 'nagi-ready.json')

const app = await electron.launch({
  args: [repo],
  env: {
    ...process.env,
    NAGI_DATA_DIR: userData,
    NAGI_MCP_PORT: '0',
    NAGI_FIXTURE_ORIGIN: origin
  }
})

let mcp
try {
  const manager = await app.firstWindow()
  await manager.waitForLoadState('domcontentloaded')

  let ready
  for (let i = 0; i < 60; i++) {
    try { ready = JSON.parse(await readFile(readyFile, 'utf8')); break } catch { await new Promise(r => setTimeout(r, 150)) }
  }
  assert.ok(ready?.url, 'MCP ready file')
  const token = (await readFile(join(userData, 'mcp.token'), 'utf8')).trim()
  mcp = new Client({ name: 'verify-dialogs', version: '1.0.0' })
  await mcp.connect(new StreamableHTTPClientTransport(new URL(ready.url), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } }
  }))
  const call = async (name, args = {}) => {
    const res = await mcp.callTool({ name, arguments: args })
    if (res.isError) throw new Error(res.content.map(c => c.text).join('\n'))
    const text = res.content.find(c => c.type === 'text')?.text ?? '{}'
    return JSON.parse(text)
  }

  const started = await call('start_slot', { profile_id: 'KF36-DialogTest', platform: 'web', url: origin + '/', ephemeral: true })
  const slotId = started.slot_id
  const pageId = started.pages[0].page_id
  for (let i = 0; i < 40; i++) {
    const s = await call('list_slots')
    const p = s.slots.find(x => x.slot_id === slotId)?.pages[0]
    if (p?.ready) break
    await new Promise(r => setTimeout(r, 150))
  }

  // 1. Background seat alert floating over Overview (Dark mode)
  await manager.evaluate(() => window.nagi.savePreferences({ theme: 'dark' }))
  await new Promise(r => setTimeout(r, 200))

  const runInPage = (code) => app.evaluate(async ({ webContents }, { url, code }) => {
    const target = webContents.getAllWebContents().find(wc => !wc.isDestroyed() && wc.getURL() === url)
    if (!target) throw new Error('Target page WebContents not found')
    return target.executeJavaScript(code)
  }, { url: origin + '/', code })

  const bgAlertWinPromise = app.waitForEvent('window')
  const bgAlertEval = runInPage("window.alert('当前未授权，请使用初始用户进行登录！'); 'bg-ok'")
  const bgAlertWin = await bgAlertWinPromise
  const bgDialog = bgAlertWin.getByRole('dialog', { name: '网页提示' })
  await bgDialog.waitFor()
  await new Promise(r => setTimeout(r, 180))
  if (outDir) await bgAlertWin.screenshot({ path: join(outDir, '01-web-alert-dark.png') })
  assert.ok((await bgDialog.textContent()).includes('当前未授权，请使用初始用户进行登录！'))
  const clickAndClose = async (win, locator) => {
    const closed = win.waitForEvent('close')
    await locator.click({ noWaitAfter: true }).catch(() => {})
    await closed
  }
  await clickAndClose(bgAlertWin, bgDialog.getByRole('button', { name: '确定', exact: true }))
  assert.equal(await bgAlertEval, 'bg-ok')
  console.log('PASS 1: Background web alert (Dark) over Overview')

  // 2. MCP read_dialog + resolve_dialog resolves pending web alert & closes custom prompt automatically
  const mcpAlertWinPromise = app.waitForEvent('window')
  const mcpAlertEval = runInPage("window.alert('由 MCP 自动关闭的提示'); 'mcp-ok'")
  const mcpAlertWin = await mcpAlertWinPromise
  await mcpAlertWin.getByRole('dialog', { name: '网页提示' }).waitFor()
  const readDlg = await call('read_dialog', { slot_id: slotId, page_id: pageId })
  assert.equal(readDlg.dialog?.kind, 'alert')
  assert.equal(readDlg.dialog?.message, '由 MCP 自动关闭的提示')
  const mcpClosed = mcpAlertWin.waitForEvent('close')
  await call('resolve_dialog', { slot_id: slotId, page_id: pageId, accept: true })
  await mcpClosed
  assert.equal(await mcpAlertEval, 'mcp-ok')
  console.log('PASS 2: MCP read_dialog + resolve_dialog resolves managed web alert and closes custom prompt')

  // 3. Open Seat Window, test web confirm + web prompt + iframe alert + Close AI Tab
  const seatWinPromise = app.waitForEvent('window')
  await manager.evaluate(({ slotId, pageId }) => window.nagi.openSeat(slotId, pageId, true), { slotId, pageId })
  const seatWin = await seatWinPromise
  await seatWin.waitForLoadState('domcontentloaded')
  await new Promise(r => setTimeout(r, 300))

  // 3a. Web confirm -> Cancel returns false
  const confirmWin1P = app.waitForEvent('window')
  const confirmEval1 = runInPage("window.confirm('确定删除当前站点授权吗？')")
  const confirmWin1 = await confirmWin1P
  const confirmDlg1 = confirmWin1.getByRole('dialog', { name: '网页确认' })
  await confirmDlg1.waitFor()
  await new Promise(r => setTimeout(r, 150))
  if (outDir) await confirmWin1.screenshot({ path: join(outDir, '02-web-confirm-dark.png') })
  await clickAndClose(confirmWin1, confirmDlg1.getByRole('button', { name: '取消', exact: true }))
  assert.equal(await confirmEval1, false)
  console.log('PASS 3a: Web confirm Cancel returns false')

  // 3b. Web prompt -> input value + Enter returns typed string
  const promptWinP = app.waitForEvent('window')
  const promptEval = runInPage("window.prompt('请输入站点名称', '沈阳站')")
  const promptWin = await promptWinP
  const promptDlg = promptWin.getByRole('dialog', { name: '网页输入' })
  await promptDlg.waitFor()
  await new Promise(r => setTimeout(r, 150))
  if (outDir) await promptWin.screenshot({ path: join(outDir, '03-web-prompt-dark.png') })
  const input = promptDlg.locator('input.prompt-input')
  assert.equal(await input.inputValue(), '沈阳站')
  await input.fill('北京站')
  const promptClosed = promptWin.waitForEvent('close')
  await input.press('Enter').catch(() => {})
  await promptClosed
  assert.equal(await promptEval, '北京站')
  console.log('PASS 3b: Web prompt returns typed string on Enter')

  // 3c. Iframe alert
  const iframeAlertP = app.waitForEvent('window')
  const iframeEval = runInPage("document.getElementById('sub').contentWindow.alert('来自子框架的未授权提示！'); 'iframe-ok'")
  const iframeAlertWin = await iframeAlertP
  const iframeDlg = iframeAlertWin.getByRole('dialog', { name: '网页提示' })
  await iframeDlg.waitFor()
  assert.ok((await iframeDlg.textContent()).includes('来自子框架的未授权提示！'))
  await clickAndClose(iframeAlertWin, iframeDlg.getByRole('button', { name: '确定', exact: true }))
  assert.equal(await iframeEval, 'iframe-ok')
  console.log('PASS 3c: Iframe alert intercepted cleanly')

  // 3d. Close AI Tab (Dark) -> Cancel
  const closeTabBtn = seatWin.getByRole('button', { name: '关闭标签页：Client Runtime System', exact: true })
  const closePromptDarkP = app.waitForEvent('window')
  await closeTabBtn.click()
  const closePromptDark = await closePromptDarkP
  const closeDlgDark = closePromptDark.getByRole('dialog', { name: '关闭 AI 标签页' })
  await closeDlgDark.waitFor()
  await new Promise(r => setTimeout(r, 180))
  if (outDir) await closePromptDark.screenshot({ path: join(outDir, '04-close-ai-tab-dark.png') })
  const focusedDark = await closePromptDark.evaluate(() => document.activeElement?.textContent?.trim())
  assert.equal(focusedDark, '取消')
  await clickAndClose(closePromptDark, closeDlgDark.getByRole('button', { name: '取消', exact: true }))
  console.log('PASS 3d: Close AI Tab (Dark) Cancel keeps tab')

  // 4. Switch to Light theme -> capture Light screenshots of Web Alert & Close AI Tab
  await manager.evaluate(() => window.nagi.savePreferences({ theme: 'light' }))
  await new Promise(r => setTimeout(r, 250))

  const lightAlertP = app.waitForEvent('window')
  const lightAlertEval = runInPage("window.alert('当前未授权，请使用初始用户进行登录！'); 'light-ok'")
  const lightAlertWin = await lightAlertP
  const lightAlertDlg = lightAlertWin.getByRole('dialog', { name: '网页提示' })
  await lightAlertDlg.waitFor()
  await new Promise(r => setTimeout(r, 180))
  if (outDir) await lightAlertWin.screenshot({ path: join(outDir, '05-web-alert-light.png') })
  await clickAndClose(lightAlertWin, lightAlertDlg.getByRole('button', { name: '确定', exact: true }))
  assert.equal(await lightAlertEval, 'light-ok')
  console.log('PASS 4a: Web alert (Light) screenshot & dismiss')

  const closePromptLightP = app.waitForEvent('window')
  await closeTabBtn.click()
  const closePromptLight = await closePromptLightP
  const closeDlgLight = closePromptLight.getByRole('dialog', { name: '关闭 AI 标签页' })
  await closeDlgLight.waitFor()
  await new Promise(r => setTimeout(r, 180))
  if (outDir) await closePromptLight.screenshot({ path: join(outDir, '06-close-ai-tab-light.png') })
  const seatClosed = seatWin.waitForEvent('close')
  await clickAndClose(closePromptLight, closeDlgLight.getByRole('button', { name: '关闭标签页', exact: true }))
  await seatClosed
  console.log('PASS 4b: Close AI Tab (Light) Confirm closes tab & seat window')

  console.log('ALL DIALOG E2E CHECKS PASSED!')
} finally {
  await mcp?.close().catch(() => {})
  await app.close().catch(() => {})
  server.close()
  await rm(userData, { recursive: true, force: true }).catch(() => {})
}
