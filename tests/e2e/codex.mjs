import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { startFixture } from './fixture.mjs'

const executable = process.env.NAGI_TEST_EXECUTABLE || resolve('dist/mac-arm64/Nagi.app/Contents/MacOS/Nagi')
const sandbox = await mkdtemp(join(tmpdir(), 'nagi-codex-'))
const userData = join(sandbox, 'data')
const fixture = await startFixture()
const evidence = resolve(process.env.NAGI_TEST_EVIDENCE ?? 'test-results/codex')
await mkdir(evidence, { recursive: true })
let desktop, repeated, conflicting, codex
const checks = []

async function stop(child, timeout = 25000) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  const exited = once(child, 'exit')
  child.kill('SIGTERM')
  if (await Promise.race([exited.then(() => true), delay(timeout, false, { ref: false })])) return
  child.kill('SIGKILL')
  await exited
  throw new Error('An isolated test process required a forced shutdown.')
}

function rpcServer(process) {
  let next = 0
  const requests = new Map()
  createInterface({ input: process.stdout }).on('line', (line) => {
    let response
    try { response = JSON.parse(line) } catch { return }
    const complete = requests.get(response.id)
    if (!complete) return
    requests.delete(response.id)
    clearTimeout(complete.timer)
    if (response.error) complete.reject(new Error(JSON.stringify(response.error)))
    else complete.resolve(response.result)
  })
  return {
    rpc(method, params = {}) {
      const id = ++next
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { requests.delete(id); reject(new Error(method + ' timed out')) }, 20000)
        requests.set(id, { timer, resolve, reject })
        process.stdin.write(JSON.stringify({ id, method, params }) + '\n')
      })
    },
    notify(method) { process.stdin.write(JSON.stringify({ method }) + '\n') }
  }
}

try {
  const appEnvironment = { ...process.env, NAGI_DATA_DIR: userData, NAGI_MCP_PORT: '0', NAGI_FIXTURE_ORIGIN: fixture.origin }
  const front = () => execFileSync('/usr/bin/lsappinfo', ['front'], { encoding: 'utf8' }).trim()
  const before = front()
  // 使用普通监听器制造端口冲突，以单实例方式覆盖真实启动失败。
  const occupied = createServer()
  occupied.listen(0, '127.0.0.1')
  await once(occupied, 'listening')
  const failureDirectory = join(sandbox, 'failed-start')
  try {
    conflicting = spawn(executable, ['--background'], { stdio: 'ignore', env: {
      ...appEnvironment, NAGI_DATA_DIR: failureDirectory, NAGI_MCP_PORT: String(occupied.address().port)
    } })
    const failed = await Promise.race([once(conflicting, 'exit'), delay(8000, null, { ref: false })])
    assert.deepEqual(failed, [1, null])
    assert.match(await readFile(join(failureDirectory, 'nagi-errors.log'), 'utf8'), /EADDRINUSE/)
  } finally {
    occupied.close()
  }
  checks.push('占用端口时首次启动写入失败日志，进程自行退出')
  desktop = spawn(executable, ['--background'], { stdio: ['ignore', 'ignore', 'pipe'], env: appEnvironment })
  desktop.on('error', (error) => console.error(error.message))
  desktop.stderr.resume()
  let ready
  for (let i = 0; i < 120 && !ready; i++) {
    ready = await readFile(join(userData, 'nagi-ready.json'), 'utf8').then(JSON.parse).catch(() => null)
    if (!ready) await delay(100)
  }
  assert.ok(ready, 'The packaged app cold-started without a UI driver')
  checks.push('打包应用 --background 冷启动，未接入 Playwright 或调试窗口')
  repeated = spawn(executable, ['--background'], { stdio: 'ignore', env: appEnvironment })
  const repeatedExit = await Promise.race([once(repeated, 'exit'), delay(8000, null, { ref: false })])
  assert.deepEqual(repeatedExit, [0, null], 'The duplicate background launch exits without another App')
  assert.equal(before, front())
  assert.deepEqual(JSON.parse(await readFile(join(userData, 'nagi-ready.json'), 'utf8')), ready)
  checks.push('重复后台启动保留原 PID、端口和前台焦点')
  const conflictingDirectory = join(sandbox, 'conflicting-data')
  conflicting = spawn(executable, ['--background'], { stdio: 'ignore',
    env: { ...appEnvironment, NAGI_DATA_DIR: conflictingDirectory, NAGI_MCP_PORT: new URL(ready.url).port } })
  const forwarded = await Promise.race([once(conflicting, 'exit'), delay(8000, null, { ref: false })])
  assert.deepEqual(forwarded, [0, null])
  await assert.rejects(readFile(join(conflictingDirectory, 'nagi-ready.json')), { code: 'ENOENT' })
  assert.deepEqual(JSON.parse(await readFile(join(userData, 'nagi-ready.json'), 'utf8')), ready)
  assert.equal(before, front())
  checks.push('不同资料目录启动仍复用原实例，保留端口与前台焦点')
  const launchArgs = [resolve('scripts/nagi-mcp-stdio.mjs')]
  const forgedData = join(sandbox, 'forged-ready')
  await mkdir(forgedData, { mode: 0o700 })
  await writeFile(join(forgedData, 'nagi-ready.json'), JSON.stringify({ ...ready, pid: process.pid }), { mode: 0o600 })
  await writeFile(join(forgedData, 'mcp.token'), 'a'.repeat(64), { mode: 0o600 })
  assert.throws(() => execFileSync(process.execPath, launchArgs, { timeout: 6000,
    env: { ...process.env, NAGI_DATA_DIR: forgedData }, stdio: 'pipe' }), error => {
    assert.equal(error.status, 1)
    assert.equal(String(error.stdout), '')
    assert.doesNotMatch(String(error.stderr), /a{64}/)
    return true
  })
  checks.push('stdio 拒绝不拥有 loopback 监听的发现记录，stdout 与错误无密钥')
  const stdioClient = new Client({ name: 'nagi-stdio-annotations', version: '1.0.0' })
  const stdioTransport = new StdioClientTransport({ command: process.execPath, args: launchArgs, env: { NAGI_DATA_DIR: userData } })
  try {
    await stdioClient.connect(stdioTransport)
    const { tools } = await stdioClient.listTools()
    const annotations = name => tools.find(tool => tool.name === name)?.annotations
    for (const name of ['list_slots', 'inspect_page', 'observe_pages', 'read_diagnostics', 'screenshot',
      'query_page_state', 'observe_page_action', 'page_state_metrics']) {
      assert.deepEqual(annotations(name), { readOnlyHint: true, destructiveHint: false })
    }
    assert.deepEqual(annotations('start_slot'), { readOnlyHint: false, destructiveHint: false })
    assert.deepEqual(annotations('stop_slot'), { readOnlyHint: false, destructiveHint: true })
    for (const name of ['act_on_page_state', 'run_page_flow']) {
      assert.deepEqual(annotations(name), { readOnlyHint: false, destructiveHint: true })
    }
  } finally { await stdioClient.close() }
  checks.push('SDK stdio 工具列表保留实际只读和写入提示')
  const override = 'mcp_servers.nagi={command=' + JSON.stringify(process.execPath) +
    ',args=' + JSON.stringify(launchArgs) + ',env={NAGI_DATA_DIR=' + JSON.stringify(userData) +
    '},startup_timeout_sec=10,tool_timeout_sec=90}'
  codex = spawn(process.env.NAGI_CODEX_BIN ?? 'codex', ['app-server', '--listen', 'stdio://', '-c', override],
    { cwd: sandbox, stdio: ['pipe', 'pipe', 'pipe'] })
  codex.stderr.resume()
  const client = rpcServer(codex)
  const init = await client.rpc('initialize', {
    clientInfo: { name: 'nagi-acceptance', title: 'Nagi Acceptance', version: '1.0.0' },
    capabilities: { experimentalApi: true }
  })
  client.notify('initialized')
  const ephemeral = await client.rpc('thread/start', { cwd: sandbox, ephemeral: true })
  const threadId = ephemeral.thread.id
  const status = await client.rpc('mcpServerStatus/list', { threadId })
  const discovered = status.data.find((entry) => entry.name === 'nagi')
  assert.ok(discovered?.tools?.list_slots || discovered?.tools?.some?.((tool) => tool.name === 'list_slots'))
  async function tool(name, args = {}) {
    const reply = await client.rpc('mcpServer/tool/call', { threadId, server: 'nagi', tool: name, arguments: args })
    const result = reply.result ?? reply
    assert.equal(Boolean(result.isError), false, JSON.stringify(result.content?.[0]))
    return { result, data: JSON.parse(result.content[0].text) }
  }
  assert.deepEqual((await tool('list_slots')).data.slots, [])
  const rejected = await client.rpc('mcpServer/tool/call', { threadId, server: 'nagi', tool: 'stop_slot',
    arguments: { slot_id: 'e1b0c2ac-7c56-4163-af86-3f284dee9879' } })
  assert.equal((rejected.result ?? rejected).isError, true)
  assert.equal(JSON.parse((rejected.result ?? rejected).content[0].text).code, 'slot_not_found')
  const { data: started } = await tool('start_slot', { profile_id: 'Codex proof', platform: 'wos', url: fixture.origin + '/' })
  const target = { slot_id: started.slot_id, page_id: started.pages[0].page_id }
  let live
  for (let index = 0; index < 40; index++) {
    live = (await tool('list_slots')).data.slots.find((slot) => slot.slot_id === target.slot_id)
    if (live?.pages[0]?.ready) break
    await delay(100)
  }
  assert.equal(live?.pages[0]?.ready, true)
  const state = await tool('query_page_state', { ...target,query:{role:'button',name:'Increment'} })
  assert.equal(state.data.items[0].name,'Increment')
  assert.ok(state.data.items[0].ref)
  checks.push('真实 Codex app-server 通过 stdio 发现并调用文档状态 MCP')
  const wosFixture = join(sandbox, 'wos-authority')
  const cli = join(wosFixture, 'wos4-artifacts', 'scripts', 'wos4')
  await mkdir(join(wosFixture, 'wos4-artifacts', 'scripts'), { recursive: true })
  await writeFile(cli, '#!/bin/sh\n[ "$1" = --repo-root ] && [ "$3" = lock ] && [ "$4" = Status ] || exit 1\nexec /bin/cat "$2/status.json"\n', { mode: 0o700 })
  await writeFile(join(wosFixture, 'status.json'), JSON.stringify({ status: 'ok', adapter: 'macos-v1', exists: true,
    pendingTransaction: false, account_locks: { fixture: { state: 'locked', owner: 'operator', session: 'seat', task: 'task' } },
    sessions: { seat: { browser_provider: 'nagi', nagi_slot_id: target.slot_id, nagi_page_id: target.page_id, account: 'fixture',
      execution_context: { kind: 'main', state: 'active', owner: 'owner', context_id: randomUUID(), lease_id: randomUUID(), generation: 1 } } }
  }), { mode: 0o600 })
  const scoped = new Client({ name: 'nagi-wos-bound-fixture', version: '1.0.0' })
  try {
    await scoped.connect(new StdioClientTransport({ command: process.execPath,
      args: [...launchArgs, '--wos-bound-observe', wosFixture], env: { NAGI_DATA_DIR: userData } }))
    const query = { ...target, dom: { selector: '#account' } }
    const observed = await scoped.callTool({ name: 'observe_pages', arguments: { queries: [query] } })
    assert.equal(Boolean(observed.isError), false)
    assert.equal(JSON.parse(observed.content[0].text).pages[0].document.text, 'Account: signed out')
    const invalid = await scoped.callTool({ name: 'observe_pages',
      arguments: { queries: [query, { ...query, page_id: randomUUID() }] } })
    assert.equal(invalid.isError, true)
    assert.deepEqual(JSON.parse(invalid.content[0].text), { code: 'wos_page_not_bound' })
    const listing = await scoped.callTool({ name: 'list_slots' })
    assert.equal(JSON.parse(listing.content[0].text).slots[0].slot_id, target.slot_id)
  } finally { await scoped.close() }
  checks.push('隔离应用的绑定 stdio 接受官方根页，整批拒绝未绑定页，list_slots 正常')
  const { result, data } = await tool('screenshot', target)
  assert.deepEqual([data.width, data.height, data.dpr, data.scale], [1920, 1080, 1, 1])
  const png = Buffer.from(result.content.find((item) => item.type === 'image').data, 'base64')
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1920, 1080])
  await writeFile(join(evidence, 'screenshot.png'), png)
  await tool('stop_slot', { slot_id: started.slot_id })
  assert.deepEqual((await tool('list_slots')).data.slots, [])
  checks.push('真实 Codex app-server 通过无令牌配置的 stdio 发现、启停、转发工具错误和原始图片')
  // 同一 Codex 会话保留 stdio，应用完全退出后再启动，确认工具只读重连。
  await stop(desktop)
  await assert.rejects(readFile(join(userData, 'nagi-ready.json')), { code: 'ENOENT' })
  desktop = spawn(executable, ['--background'], { stdio: 'ignore', env: appEnvironment })
  let restarted
  for (let i = 0; i < 120 && !restarted; i++) {
    restarted = await readFile(join(userData, 'nagi-ready.json'), 'utf8').then(JSON.parse).catch(() => null)
    if (!restarted) await delay(100)
  }
  assert.equal(restarted?.pid, desktop.pid)
  assert.notEqual(restarted.pid, ready.pid)
  const listings = await Promise.all([tool('list_slots'), tool('list_slots')])
  assert.ok(listings.every(({ data }) => Array.isArray(data.slots) && data.slots.length === 0))
  checks.push('静航重启换 PID 后，同一 Codex 会话并发列席位成功')

  console.log('PASS', checks.join('\nPASS '))
  await writeFile(join(evidence, 'checks.json'), JSON.stringify({ executable, build: ready.version,
    client: init.userAgent ?? 'codex app-server', checks }, null, 2))
} catch (error) {
  console.error(error)
  process.exitCode = 1
} finally {
  codex?.stdin.end()
  for (const child of [codex, conflicting, repeated, desktop]) {
    await stop(child).catch((error) => { console.error(error); process.exitCode = 1 })
  }
  fixture.close()
  await rm(sandbox, { recursive: true, force: true })
}
