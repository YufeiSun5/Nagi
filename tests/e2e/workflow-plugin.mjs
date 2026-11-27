import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js'
import { operationHandler } from '../../scripts/nagi-operations.mjs'

const fixture = await mkdtemp(join(tmpdir(), 'nagi-hot-workflow-'))
const product = resolve('dist/nagi-codex-marketplace/plugins/nagi')
const appData = join(homedir(), 'Library', 'Application Support', 'Nagi')
const pluginFolder = join(fixture, 'workflow-plugins')
const shim = join(fixture, 'nagi-mcp-stdio.mjs')
const before = await readFile(join(appData, 'nagi-ready.json'), 'utf8')
let client

async function connect(data) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== 'NAGI_DATA_DIR'))
  const connection = new Client({ name: 'nagi-workflow-e2e', version: '1' })
  await connection.connect(new StdioClientTransport({ command: process.execPath, args: [shim],
    env: { ...env, NAGI_DATA_DIR: data } }))
  return connection
}
const dataOf = response => JSON.parse(response.content[0].text)
const info = async name => dataOf(await client.callTool({ name, arguments: {} }))
const tool = 'nagi_workflow_smoke_list_slots'
async function publish(version, filename = 'smoke.mjs', broken = false) {
  const temporary = join(pluginFolder, '.new')
  await writeFile(temporary, broken ? 'export const workflowApiVersion = 9000' : `
    export const workflowApiVersion = 1
    export const workflowName = '本机连通性测试'
    export const workflowNumber = 'NAGI-099'
    export const workflowVersion = ${JSON.stringify(version)}
    export const operationTools = [{name:${JSON.stringify(tool)},description:'Read live slots in revision ${version}',inputSchema:{type:'object'}}]
    export const operationHandler = (_directory, forward) => async (_params, signal) => {
      const data=await forward({name:'list_slots',arguments:{}}, signal)
      return {content:[{type:'text',text:JSON.stringify({version:workflowVersion,
        slot_count:JSON.parse(data.content[0].text).slots.length})}]}
    }
  `, { mode: 0o600 })
  await rename(temporary, join(pluginFolder, filename))
}

try {
  await mkdir(pluginFolder, { mode: 0o700 })
  await copyFile(join(product, 'nagi-mcp-stdio.mjs'), shim)
  await copyFile(join(product, 'nagi-operations.mjs'), join(fixture, 'nagi-operations.mjs'))
  client = await connect(appData)
  let notifications = 0
  client.setNotificationHandler(ToolListChangedNotificationSchema, () => { notifications++ })
  assert.ok((await client.listTools()).tools.some(item => item.name === 'run_nagi_operation'))
  assert.equal((await client.listTools()).tools.some(item => item.name === tool), false)
  await publish('1.0.0')
  const catalog = (await info('list_nagi_workflow_plugins')).plugins
  const smoke = catalog.find(item => item.id === 'smoke')
  assert.deepEqual([smoke.name, smoke.number, smoke.status], ['本机连通性测试', 'NAGI-099', 'ready'])
  assert.equal(catalog.find(item => item.id === 'operations').number, 'NAGI-001')
  assert.ok((await client.listTools()).tools.some(item => item.name === tool))
  assert.equal((await info(tool)).version, '1.0.0')
  for (let i = 0; notifications < 1 && i < 15; i++) await delay(100)
  assert.ok(notifications >= 1)
  await publish('1.1.0')
  assert.equal((await info(tool)).version, '1.1.0')
  assert.equal((await info('list_nagi_workflow_plugins')).plugins.find(item => item.id === 'smoke').number, smoke.number)
  await publish('broken', 'smoke.mjs', true)
  assert.equal((await info(tool)).version, '1.1.0')
  assert.equal((await info('list_nagi_workflow_plugins')).plugins.find(item => item.id === 'smoke')?.status, 'previous_version_active')
  await rm(join(pluginFolder, 'smoke.mjs'))
  assert.equal((await client.listTools()).tools.some(item => item.name === tool), false)
  await client.close()
  client = undefined

  const offlineData = join(fixture, 'offline')
  await mkdir(offlineData, { mode: 0o700 })
  const seed = operationHandler(offlineData, async () => ({ content: [{ type: 'text', text: '{"status":"ui_changed"}' }] }))
  const ids = { page_id: randomUUID(), slot_id: randomUUID() }
  const operation_id = randomUUID()
  const steps = ['开列表', '验结果'].map(title => ({ title, tool: 'click_and_observe',
    arguments: { ...ids, selector: 'button', ui: { selector: '#ok', text: 'done' } } }))
  await seed({ name: 'run_nagi_operation', arguments: { operation_id, target: '测试操作', steps, max_steps: 1 } })
  for (let index = 0; index < 2; index++) {
    client = await connect(offlineData)
    const record = dataOf(await client.callTool({ name: 'get_nagi_operation', arguments: { operation_id } }))
    assert.equal(record.last_verified_step, 1)
    assert.equal(record.next_step, 2)
    await client.close()
    client = undefined
  }
  assert.equal(await readFile(join(appData, 'nagi-ready.json'), 'utf8'), before)
  console.log('已在真实运行的 Nagi 上验证插件加入、热更新、失败回退、移除和通知。两次新桥进程均在上游离线时读回原操作检查点。')
} finally {
  await client?.close().catch(() => {})
  await rm(fixture, { recursive: true, force: true })
}
