import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'

const pluginId = 'nagi@nagi-local'
const server = 'nagi_browser'
const production = process.argv.includes('--installed')
const checkSettings = process.argv.includes('--settings')
const marketplace = resolve('dist/nagi-codex-marketplace')
const evidence = resolve(process.env.NAGI_TEST_EVIDENCE || 'test-results/codex-plugin')
const codex = process.env.NAGI_CODEX_BIN || 'codex'
const sandbox = await mkdtemp(join(tmpdir(), 'nagi-plugin-'))
const workspace = process.env.NAGI_TEST_CODEX_WORKSPACE ? resolve(process.env.NAGI_TEST_CODEX_WORKSPACE) : sandbox
const env = { ...process.env }
delete env.NAGI_DATA_DIR
if (!production) env.CODEX_HOME = join(sandbox, 'codex')
const defaultData = join(homedir(), 'Library', 'Application Support', 'Nagi')
const discoveryFile = join(defaultData, 'nagi-ready.json')
const checks = []
let appServer
const cli = (...args) => JSON.parse(execFileSync(codex, args, { cwd: sandbox, env, encoding: 'utf8', timeout: 25000 }))

function connect(child) {
  let sequence = 0
  const requests = new Map()
  const lines = createInterface({ input: child.stdout })
  lines.on('line', line => {
    let reply
    try { reply = JSON.parse(line) } catch { return }
    const waiter = requests.get(reply.id)
    if (!waiter) return
    requests.delete(reply.id)
    clearTimeout(waiter.timer)
    if (reply.error) waiter.reject(new Error(reply.error.message))
    else waiter.resolve(reply.result)
  })
  child.once('exit', () => {
    for (const request of requests.values()) {
      clearTimeout(request.timer)
      request.reject(new Error('Codex app-server exited.'))
    }
  })
  return (method, params) => new Promise((resolve, reject) => {
    const id = ++sequence
    const timer = setTimeout(() => { requests.delete(id); reject(new Error(method + ' timed out.')) }, 20000)
    requests.set(id, { resolve, reject, timer })
    child.stdin.write(JSON.stringify({ id, method, params }) + '\n')
  })
}

try {
  await mkdir(evidence, { recursive: true })
  const original = JSON.parse(await readFile(discoveryFile, 'utf8'))
  const executable = execFileSync('/bin/ps', ['-p', String(original.pid), '-o', 'comm='], { encoding: 'utf8' }).trim()
  assert.ok(executable.endsWith('/Nagi.app/Contents/MacOS/Nagi'))
  const bundle = resolve(executable, '../../..')
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle], { stdio: 'pipe' })
  if (!production) {
    await mkdir(env.CODEX_HOME, { mode: 0o700 })
    const added = cli('plugin', 'marketplace', 'add', marketplace, '--json')
    assert.equal(added.marketplaceName, 'nagi-local')
    const visible = cli('plugin', 'list', '--marketplace', 'nagi-local', '--available', '--json')
    assert.equal(visible.installed.length, 0)
    assert.ok(JSON.stringify(visible.available).includes('nagi'))
    const installed = cli('plugin', 'add', pluginId, '--json')
    assert.equal(installed.pluginId, pluginId)
    checks.push('全新 Codex 识别本机 marketplace，实际安装插件')
  }
  const listing = cli('plugin', 'list', '--marketplace', 'nagi-local', '--json')
  assert.equal(listing.installed.length, 1)
  assert.ok(JSON.stringify(listing.installed[0]).includes(pluginId))
  checks.push('已安装清单含唯一静航插件')

  appServer = spawn(codex, ['app-server', '--listen', 'stdio://'], { cwd: sandbox, env, stdio: ['pipe', 'pipe', 'pipe'] })
  let diagnostics = ''
  appServer.stderr.on('data', block => { diagnostics = (diagnostics + block).slice(-10000) })
  const rpc = connect(appServer)
  await rpc('initialize', { clientInfo: { name: 'nagi-plugin-verification', title: 'Nagi plugin', version: '1.0.0' },
    capabilities: { experimentalApi: true } })
  appServer.stdin.write(JSON.stringify({ method: 'initialized' }) + '\n')
  const available = await rpc('plugin/list', { cwds: [workspace], marketplaceKinds: ['local'] })
  const local = available.marketplaces.find(item => item.name === 'nagi-local')
  const desktop = local?.plugins.find(item => item.id === pluginId)
  assert.equal(desktop?.installed, true)
  assert.equal(desktop?.enabled, true)
  assert.equal(desktop?.interface?.displayName, '静航浏览器')
  checks.push('桌面插件列表接口返回已安装且启用的「静航浏览器」')
  const { thread } = await rpc('thread/start', { cwd: workspace, ephemeral: true })
  let status, tools = []
  for (let index = 0; index < 35; index++) {
    status = await rpc('mcpServerStatus/list', { threadId: thread.id })
    const candidate = status.data.find(entry => entry.name === server)
    tools = Array.isArray(candidate?.tools) ? candidate.tools : Object.values(candidate?.tools ?? {})
    if (tools.some(tool => tool.name === 'list_slots')) break
    await delay(150)
  }
  assert.ok(tools.some(tool => tool.name === 'list_slots'), JSON.stringify({
    reason: 'The plugin MCP server did not expose list_slots.',
    servers: status.data.map(entry => ({ name: entry.name, tools: Object.keys(entry.tools ?? {}).length })),
    moduleMissing: /MODULE_NOT_FOUND|ERR_MODULE_NOT_FOUND/.test(diagnostics),
    pluginRootUnexpanded: diagnostics.includes('${PLUGIN_ROOT}'),
    privateDiscoveryFailed: diagnostics.includes('private local discovery files')
  }))
  const result = await rpc('mcpServer/tool/call', { threadId: thread.id, server, tool: 'list_slots', arguments: {} })
  const reply = result.result ?? result
  assert.equal(Boolean(reply.isError), false)
  const snapshot = JSON.parse(reply.content[0].text)
  assert.ok(Array.isArray(snapshot.slots))
  for (const name of ['list_nagi_workflow_plugins', 'run_nagi_operation', 'get_nagi_operation']) {
    assert.ok(tools.some(tool => tool.name === name), name)
  }
  const modules = await rpc('mcpServer/tool/call',
    { threadId: thread.id, server, tool: 'list_nagi_workflow_plugins', arguments: {} })
  const moduleReply = modules.result ?? modules
  assert.equal(Boolean(moduleReply.isError), false)
  const workflows = JSON.parse(moduleReply.content[0].text).plugins
  assert.equal(workflows.find(plugin => plugin.id === 'operations')?.status, 'ready')
  checks.push('真实 Codex 发现操作记录工具和业务插件刷新入口')
  if (checkSettings) {
    for (const name of ['get_nagi_settings', 'set_nagi_preferences', 'list_workflow_tools', 'list_chrome_extensions',
      'install_browser_extension', 'update_browser_extension', 'remove_browser_extension', 'list_seat_browser_extensions']) {
      assert.ok(tools.some(tool => tool.name === name), name)
    }
    const call = async tool => {
      const response = await rpc('mcpServer/tool/call', { threadId: thread.id, server, tool, arguments: {} })
      const reply = response.result ?? response
      assert.equal(Boolean(reply.isError), false, reply.content?.[0]?.text)
      return JSON.parse(reply.content[0].text)
    }
    const settings = await call('get_nagi_settings')
    assert.equal(Object.hasOwn(settings.mcp, 'token'), false)
    if (production) {
      assert.equal(settings.startup_extension_active, true)
      assert.equal(settings.browser_extensions.find(item => item.id === settings.startup_extension_id)?.name, 'iTab新标签页')
    }
    const managed = await call('list_workflow_tools')
    assert.equal(managed.tools.find(item => item.id === 'operations')?.status, 'ready')
    checks.push('真实 Codex 发现全部静航设置工具，并读取起始页和工作流工具')
  }
  if (workspace !== sandbox) {
    assert.ok(status.data.some(entry => entry.name === 'nagi'))
    checks.push('同一工作区同时发现现有 nagi 及新增 nagi_browser 服务')
  }
  assert.deepEqual(JSON.parse(await readFile(discoveryFile, 'utf8')), original)
  checks.push('真实 Codex app-server 从插件发现 MCP 并只读调用 list_slots')
  checks.push('默认静航实例连接记录与进程在只读调用前后相同')
  const report = { status: 'passed', codex: execFileSync(codex, ['--version'], { encoding: 'utf8' }).trim(),
    pluginId, server, scope: production ? 'installed-default-codex' : 'isolated-codex-installed-plugin',
    application: 'running-default-nagi', defaultAppSignatureVerified: true,
    desktopDisplayName: desktop.interface.displayName, toolsDiscovered: tools.length, activeSlots: snapshot.slots.length,
    readySlots: snapshot.slots.filter(slot => slot.pages?.some(page => page.ready)).length,
    mutatingCalls: 0, stableNagiInstance: true, checks }
  await writeFile(join(evidence, workspace !== sandbox ? 'workspace.json' : production ? 'installed.json' : 'isolated.json'),
    JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify(report))
} finally {
  if (appServer && appServer.exitCode === null && appServer.signalCode === null) {
    const exited = once(appServer, 'exit')
    appServer.kill('SIGTERM')
    await Promise.race([exited, delay(2500, undefined, { ref: false })])
  }
  await rm(sandbox, { recursive: true, force: true })
}
