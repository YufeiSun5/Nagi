import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const bridge = resolve('dist/nagi-codex-marketplace/plugins/nagi/nagi-mcp-stdio.mjs')
const client = new Client({ name: 'nagi-paged-members-test', version: '1' })
const call = async (name, args) => {
  const r = await client.callTool({ name, arguments: args })
  assert.ok(!r.isError, r.content[0]?.text)
  return JSON.parse(r.content[0].text)
}
const columns = ['名称', '类型', '值', '描述', '操作']
const rows = Array.from({ length: 50 }, (_, i) => `<tr>
  <td><input value="field${i}"></td><td><input value="String"></td>
  <td><input value="value${i}"></td><td><input value="描述${i}"></td>
  <td>${'<button>操作</button>'.repeat(8)}</td></tr>`).join('')
const server = createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  res.end(`<html><body><table aria-label="成员"><thead><tr>${columns.map(h => '<th>'+h+'</th>').join('')}</tr></thead><tbody>${rows}</tbody></table></body></html>`)
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
let slot
try {
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [bridge] }))
  slot = await call('start_slot', { platform: 'web', ephemeral: true, profile_id: 'paged-read-'+randomUUID(),
    url: 'http://127.0.0.1:'+server.address().port })
  const seat = { slot_id: slot.slot_id, page_id: slot.pages[0].page_id }
  const frame_id = (await call('list_frames', seat)).frames[0].id
  let state
  for (let i = 0; i < 40; i++) {
    state = await call('query_page_state', { ...seat, frame_id, query: { field: '名称', region:'成员', limit:120, include_value:true } })
    if (state.status === 'ready' && state.items.length) break
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  assert.equal(state.items.length, 50)
  assert.equal(state.truncated, false)
  const region = state.regions.find(r => r.name === '成员').ref
  const data = await call('nagi_workflow_table_members_read_page', { ...seat, frame_id, region })
  assert.equal(data.rows.length, 50)
  assert.deepEqual(data.rows[49], { name:'field49', type:'String', value:'value49', description:'描述49' })
  console.log('本机夹具通过：索引超过 600 项时，安装版插件读全 50 行及末行四列。')
} finally {
  if (slot) await call('stop_slot', {slot_id:slot.slot_id})
  await client.close()
  server.close()
}
