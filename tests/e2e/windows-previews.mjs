import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const data = await mkdtemp(join(tmpdir(), 'nagi-preview-'))
const server = createServer((req, res) => {
  res.setHeader('Content-Type', 'text/html')
  res.end('<body style="background:' + (req.url === '/red' ? '#ff0000' : '#00ff00') + '">Preview test</body>')
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const origin = 'http://127.0.0.1:' + server.address().port
const executablePath = process.env.NAGI_TEST_EXECUTABLE
const client = new Client({ name: 'windows-preview-test', version: '1' })
let app
try {
  app = await _electron.launch({ executablePath, args: [...(executablePath ? [] : [resolve('.')]), '--background'],
    env: { ...process.env, NAGI_DATA_DIR: data, NAGI_MCP_PORT: '0' } })
  const manager = await app.firstWindow()
  await manager.locator('.overview').waitFor()
  const ready = JSON.parse(await readFile(join(data, 'nagi-ready.json')))
  await client.connect(new StreamableHTTPClientTransport(new URL(ready.url), {
    requestInit: { headers: { Authorization: 'Bearer ' + (await readFile(join(data, 'mcp.token'), 'utf8')).trim() } }
  }))
  for (const name of ['red', 'green']) {
    const result = await client.callTool({ name: 'start_slot', arguments: {
      ephemeral: true, platform: 'web', profile_id: name, url: origin + '/' + name
    } })
    assert.ok(!result.isError, result.content[0].text)
  }
  const host = await app.browserWindow(manager)
  await host.evaluate(win => win.showInactive())
  async function expectColor(name, channel) {
    await manager.waitForFunction(({ name, channel }) => {
      const img = document.querySelector('[data-slot="' + name + '"] .preview-content img')
      if (!img?.complete || img.naturalWidth !== 360) return false
      const ctx = document.createElement('canvas').getContext('2d')
      ctx.drawImage(img, -40, -40)
      const rgb = ctx.getImageData(0, 0, 1, 1).data
      return rgb[channel] > 220 && rgb[(channel + 1) % 3] < 30
    }, { name, channel }, { timeout: 16000 })
  }
  await Promise.all([expectColor('red', 0), expectColor('green', 1)])
  // Reproduce the Page.captureScreenshot failure observed on long-running parked
  // Windows seats. Still require a new frame of the actual page, not a cached thumbnail.
  await app.evaluate(({ webContents }, url) => {
    const contents = webContents.getAllWebContents().find(w => w.getURL() === url)
    const debuggerApi = contents.debugger
    const original = debuggerApi.sendCommand.bind(debuggerApi)
    debuggerApi.sendCommand = (method, ...args) => method === 'Page.captureScreenshot'
      ? Promise.reject(new Error('Page.captureScreenshot did not acknowledge.')) : original(method, ...args)
    return contents.executeJavaScript("document.body.style.background = '#0000ff'")
  }, origin + '/red')
  await expectColor('red', 2)
  // Take over the green seat (controller -> 'human') and verify the overview thumbnail
  // stays visible and continues updating live while the seat window is mounted.
  await manager.locator('[data-slot="green"] .action-takeover').click()
  await manager.getByRole('button', { name: '确认接管' }).click()
  await manager.waitForFunction(() => document.querySelector('[data-slot="green"]')?.getAttribute('data-controller') === 'human', null, { timeout: 12000 })
  await expectColor('green', 1)
  await app.evaluate(({ webContents }, url) => {
    const contents = webContents.getAllWebContents().find(w => w.getURL() === url)
    return contents.executeJavaScript("document.body.style.background = '#ff0000'")
  }, origin + '/green')
  await expectColor('green', 0)
  console.log('PASS both parked and taken-over seats display correct live pixels and repaint after a page change')
} finally {
  await client.close()
  if (app) await app.close()
  server.close()
  await rm(data, { recursive: true, force: true, maxRetries: 4 })
}
