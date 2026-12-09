import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright'

// Run the built Windows UI and main process against a controlled GitHub feed.
const dir = await mkdtemp(join(tmpdir(), 'nagi-update-ui-'))
const { version } = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'))
const resources = resolve(process.env.NAGI_TEST_RESOURCES || `dist/github-v${version}/win-unpacked/resources`)
await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'nagi-update-test', version: '0.1.7', main: 'main.cjs' }))
await writeFile(join(dir, 'main.cjs'), `
const { app, net } = require('electron')
Object.defineProperty(app, 'isPackaged', { value: true })
Object.defineProperty(process, 'resourcesPath', { value: process.env.NAGI_TEST_RESOURCES })
global.testChecks = 0
net.fetch = async (url, options) => {
  if (url.endsWith('.exe')) {
    global.testDownload = url
    if (global.testStallOnce) {
      global.testStallOnce = false
      const stream = new ReadableStream({
        start(controller) {
          options?.signal?.addEventListener('abort', () => controller.error(new Error('cancelled')), { once: true })
        }
      })
      return new Response(stream, { status: 200 })
    }
    return new Response('x')
  }
  global.testChecks++
  if (global.testFeed === 'offline') throw Error('offline fixture')
  const versions = global.testFeed === 'current' ? ['0.1.7'] : ['0.1.8','0.1.6','0.1.7','0.1.10']
  return Response.json(versions.map(v => {
    const name = 'Nagi-Setup-' + v + '-x64.exe'
    return { tag_name:'v'+v, body:'Notes for '+v, draft:false, prerelease:false,
      assets:[{ name, size:1, digest:'sha256:'+'0'.repeat(64),
        browser_download_url:'https://github.com/YufeiSun5/Nagi/releases/download/v'+v+'/'+name }] }
  }))
}
require(require('node:path').join(process.resourcesPath,'app.asar','out','main','index.js'))
`)
let app
try {
  app = await _electron.launch({ args: [dir, '--background'], env: { ...process.env, NAGI_MCP_PORT: '0',
    NAGI_DATA_DIR: join(dir, 'profile'), NAGI_TEST_RESOURCES: resources } })
  const page = await app.firstWindow()
  const host = await app.browserWindow(page)
  await host.evaluate(w => w.showInactive())
  const icon = page.getByRole('button', { name: '查看可用更新' })
  await icon.click()
  const panel = page.getByRole('dialog', { name: '版本更新' })
  assert.match(await panel.locator('.latest-release h3').innerText(), /^Nagi 0\.1\.10\s+最新版$/)
  assert.equal(await panel.getByText('Notes for 0.1.10').isVisible(), true)
  assert.equal(await panel.locator('.other-releases').getAttribute('open'), null)
  assert.equal(await panel.locator('.other-releases details').count(), 1)
  await app.evaluate(() => { global.testStallOnce = true })
  await panel.getByRole('button', { name: '安装 0.1.10 并重启' }).click()
  await panel.getByRole('button', { name: '取消下载' }).waitFor()
  await panel.getByRole('button', { name: '取消下载' }).click()
  await panel.getByRole('button', { name: '关闭' }).waitFor()
  assert.equal(await panel.getByRole('alert').count(), 0)
  await panel.locator('.other-releases > summary').click()
  await panel.getByText('Nagi 0.1.8', { exact: true }).click()
  await panel.getByRole('button', { name: '安装 0.1.8 并重启' }).click()
  await panel.getByRole('alert').waitFor()
  assert.ok((await app.evaluate(() => global.testDownload)).endsWith('v0.1.8/Nagi-Setup-0.1.8-x64.exe'))
  assert.equal(await app.evaluate(() => global.testChecks), 1)
  await panel.getByRole('button', { name: '关闭' }).click()
  await page.getByRole('button', { name: '设置', exact: true }).click()
  const settings = page.getByRole('dialog', { name: '设置', exact: true })
  assert.equal((await settings.locator('.settings-sidebar-foot').innerText()).trim(), 'NAGI')
  for (const section of ['浏览器扩展', '常规与工作区', 'UI', '截图与录制', 'MCP Tools', 'MCP 本机接入']) {
    await settings.locator('.settings-nav').getByRole('button', { name: section }).click()
    assert.equal(await settings.locator('.settings-sidebar > .settings-update .update-check').isVisible(), true)
    assert.equal(await settings.locator('.settings-main .update-check, .settings-nav .update-check').count(), 0)
  }
  for (const mode of ['current', 'offline']) {
    await app.evaluate((_, v) => { global.testFeed = v }, mode)
    await page.locator('.update-check').click()
    await icon.waitFor({ state: 'hidden' })
    await page.waitForFunction(() => !document.querySelector('.update-check').disabled)
    assert.equal(await panel.count(), 0)
  }
  assert.equal(await app.evaluate(() => global.testChecks), 3)
  console.log('PASS startup check, newer-only list, latest expanded, chosen installer, manual/current/offline states')
} finally {
  if (app) await app.close()
  await rm(dir, { recursive: true, force: true, maxRetries: 4 })
}
