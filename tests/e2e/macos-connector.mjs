import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:net'
import { chromium } from 'playwright'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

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
try {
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
