import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'
import { PNG } from 'pngjs'
import { BufferSource, EncodedPacketSink, Input, MP4 } from 'mediabunny'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { checkProjectTaskOverview } from './connectors.mjs'
import { startFixture } from './fixture.mjs'

const profile = join(homedir(),'Library/Application Support/Nagi')
const ready = JSON.parse(await readFile(join(profile,'nagi-ready.json'),'utf8'))
const bearer = (await readFile(join(profile,'mcp.token'),'utf8')).trim()
const mcp = new Client({ name: 'macos-release-test', version: '1.0.0' })
await mcp.connect(new StreamableHTTPClientTransport(new URL(ready.url), {
  requestInit: { headers: { Authorization: 'Bearer ' + bearer } }
}))
async function call(name, args = {}) {
  const result = await mcp.callTool({ name, arguments: args })
  assert.ok(!result.isError, `${name} failed: ${result.content[0]?.text}`)
  return JSON.parse(result.content[0].text)
}
const debugPort = (await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]
const browser = await chromium.connectOverCDP('http://127.0.0.1:'+debugPort)
const desk = browser.contexts()[0].pages().find(page=>page.url().startsWith('file:'))
assert.ok(desk)
const admin = action=>desk.evaluate(a=>window.nagi.connectorAdmin(a),action)

async function record(options, expectedFilename) {
  const started = await call('start_recording', options)
  assert.equal(started.capture_mode, 'canvas')
  assert.equal(started.filename, expectedFilename)
  await delay(850)
  const saved = await call('stop_recording', { recording_id: started.recording_id })
  assert.equal(saved.path, started.path)
  assert.ok(saved.duration_ms > 0)
  const bytes = await readFile(saved.path)
  assert.equal(bytes.length, saved.bytes)
  const input = new Input({ formats: [MP4], source: new BufferSource(bytes) })
  try {
    const track = await input.getPrimaryVideoTrack()
    assert.ok(track)
    const config = await track.getDecoderConfig()
    const keyframe = await new EncodedPacketSink(track).getFirstKeyPacket()
    assert.ok(config && keyframe)
    const { description, ...decoderConfig } = config
    const size = await desk.evaluate(async ({ decoderConfig, description, data, timestamp }) => {
      let size
      let failure
      const decoder = new VideoDecoder({
        output(frame) { size = [frame.displayWidth, frame.displayHeight]; frame.close() },
        error(error) { failure = error }
      })
      try {
        decoder.configure({ ...decoderConfig, description: description && Uint8Array.fromBase64(description) })
        decoder.decode(new EncodedVideoChunk({ type: 'key', timestamp, data: Uint8Array.fromBase64(data) }))
        await decoder.flush()
        if (failure) throw failure
        return size
      } finally { if (decoder.state !== 'closed') decoder.close() }
    }, { decoderConfig, description: description && Buffer.from(new Uint8Array(description)).toString('base64'),
      data: Buffer.from(keyframe.data).toString('base64'), timestamp: Math.round(keyframe.timestamp * 1e6) })
    assert.deepEqual(size, [started.width, started.height])
  } finally { input.dispose() }
}

async function checkFixedCapture(target) {
  await desk.evaluate(({ slot_id, page_id }) => window.nagi.takeover(slot_id, page_id,
    { x: 280, y: 90, width: 520, height: 400 }), target)
  const state = async () => (await call('inspect_page', { ...target, selector: '#state' })).document.text.trim()
  try {
    for (const scale of ['fit', 1.5]) {
      await desk.evaluate(scale => window.nagi.setViewport('fixed', scale, { width: 1600, height: 1000 }), scale)
      let before
      for (let attempt = 0; attempt < 30; attempt++) {
        before = await state()
        if (before === '1600,1000,480,0') break
        await delay(100)
      }
      assert.equal(before, '1600,1000,480,0')
      const saved = await desk.evaluate(({ slot_id, page_id }) => window.nagi.captureScreenshot(slot_id, page_id), target)
      const png = PNG.sync.read(await readFile(saved.path))
      assert.deepEqual([png.width, png.height], [1600, 1000])
      const offset = 4 * (960 * png.width + 1560)
      const pixel = [...png.data.subarray(offset, offset + 3)]
      assert.ok(pixel.every((value, channel) => Math.abs(value - [34, 204, 68][channel]) <= 12), JSON.stringify({ scale, pixel }))
      assert.equal(await state(), before)
    }
  } finally {
    await desk.evaluate(() => window.nagi.release())
  }
  const parked = await call('screenshot', { ...target, name: 'macOS 交还后台' })
  assert.deepEqual([parked.width, parked.height], [640, 480])
  console.log('PASS macOS fixed viewport PNG at fit and 150%, off-window pixels, stable scroll, and restored parked viewport')
}

async function checkWorkspace() {
  await call('set_nagi_window_layout', { layout_mode: 'multi' })
  await desk.locator('.overview:not(.workspace-sidebar)').waitFor()
  await record({ target: 'overview', name: 'macOS 验收', window_size: { width: 480, height: 550 } }, 'macOS 验收.mp4')
  const layout = await call('set_nagi_window_layout', { layout_mode: 'split' })
  assert.equal(layout.layout_mode, 'split')
  await desk.locator('.workspace-split').waitFor()
  const dimensions = await call('set_nagi_window_size', { target: 'nagi_window', width: 850, height: 550 })
  assert.ok(Math.abs(dimensions.width - 850) <= 1 && Math.abs(dimensions.height - 550) <= 1, JSON.stringify(dimensions))
  assert.deepEqual((await call('list_nagi_windows')).windows[0], dimensions)
  await checkProjectTaskOverview({ manager: desk, userData: profile, mark: name => console.log('PASS', name),
    evidence: process.env.RUNNER_TEMP ?? tmpdir() })

  const fixture = await startFixture()
  let slot_id
  try {
    const slot = await call('start_slot', { profile_id: 'Mac release media', url: fixture.origin + '/fixed-capture', platform: 'web',
      viewport: { width: 640, height: 480 }, ephemeral: true })
    slot_id = slot.slot_id
    let page
    for (let attempt = 0; attempt < 70; attempt++) {
      page = (await call('list_slots')).slots.find(item => item.slot_id === slot_id)?.pages[0]
      if (page?.ready) break
      await delay(150)
    }
    assert.ok(page?.ready, 'Media test page did not become ready')
    const target = { slot_id, page_id: page.page_id }
    for (const filename of ['macOS 验收.png', 'macOS 验收 (1).png']) {
      const shot = await mcp.callTool({ name: 'screenshot', arguments: { ...target, name: 'macOS 验收.png' } })
      assert.ok(!shot.isError, shot.content[0]?.text)
      const saved = JSON.parse(shot.content[0].text)
      assert.equal(saved.filename, filename)
      assert.deepEqual(await readFile(saved.path), Buffer.from(shot.content[1].data, 'base64'))
    }
    await record({ ...target, target: 'page', name: 'macOS 验收.mp4' }, 'macOS 验收 (1).mp4')
    await checkFixedCapture(target)
    console.log('PASS packaged macOS named PNG and MP4, playable overview and background page recording, and MCP window sizing')
  } finally {
    try { if (slot_id) await call('stop_slot', { slot_id }) }
    finally { fixture.close() }
  }
}

try {
  await checkWorkspace()
  const inventory = new Set((await mcp.listTools()).tools.map(tool => tool.name))
  for (const name of ['set_nagi_preferences', 'list_nagi_media_files', 'manage_nagi_toolsets', 'get_nagi_lan_share',
    'manage_nagi_direct_share', 'get_connector_settings', 'manage_connector_settings', 'get_nagi_update_status']) {
    assert.ok(inventory.has(name), name)
  }
  const { language } = await call('get_nagi_settings')
  const switched = language === 'en' ? 'zh' : 'en'
  await call('set_nagi_preferences', { language: switched })
  assert.equal((await call('get_nagi_settings')).language, switched)
  await call('set_nagi_preferences', { language })
  assert.equal((await call('manage_nagi_direct_share', { action: { op: 'status' } })).mode, 'off')

  const { platform, arch, catalog } = await call('list_connector_plugins', { include_catalog: true })
  assert.equal(platform,'darwin')
  assert.equal(arch,'arm64')
  assert.deepEqual(catalog.filter(p => p.version === '1.1.0').map(p => p.id).sort(), ['mysql','odbc','postgresql'])
  await call('install_connector_plugin', { plugin: 'postgresql', version: '1.1.0' })
  const dsn='postgresql://fixture@127.0.0.1:25432/postgres?sslmode=disable'
  const setup = { name: 'Fixture', plugin: 'postgresql', version: '1.1.0', dsn }
  const { id, cloud_access } = await call('configure_connector_connection', setup)
  assert.equal(cloud_access, false)
  assert.equal((await call('configure_connector_connection', setup)).id, id)
  assert.ok((await call('list_connector_connections')).some(connection => connection.id === id))
  const read = await call('run_connector_operation', { connection_id: id, operation: 'query', statement: 'select 42 as n' })
  assert.deepEqual(read.rows, [[42]])
  const {id:identity,token}=await admin({op:'issue',id,name:'Local test'})
  await desk.reload()
  const revealed = await admin({op:'reveal',id,identity})
  assert.ok(revealed.token === token, 'Stored identity can be read after the renderer reloads')
  const probe=createServer()
  await new Promise(ok=>probe.listen(0,'127.0.0.1',ok))
  const port=probe.address().port
  await new Promise(ok=>probe.close(ok))
  await call('manage_connector_settings', { action: { op: 'gateway', host: '127.0.0.1', enabled: true, port } })
  const query=()=>fetch('http://127.0.0.1:'+port+'/v1/connections/'+id+'/run',{method:'POST',
    headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
    body:JSON.stringify({operation:'query',statement:'select 42 as n'})})
  const result=await (await query()).json()
  assert.deepEqual(result.result?.rows,[[42]],JSON.stringify(result))
  await call('manage_connector_settings', { action: { op: 'revoke', id, identity } })
  assert.equal((await query()).status, 401)
  await call('manage_connector_settings', { action: { op: 'remove', id } })
  console.log('PASS packaged macOS settings MCP, connector install and retry, PostgreSQL query, encrypted identity readback and revocation')
} finally {
  await Promise.all([browser.close(), mcp.close()])
}
