import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { workflowLoader } from './nagi-workflow-loader.mjs'
import { observeWosBound } from './wos-bound-observe.mjs'
import { CallToolRequestSchema, CallToolResultSchema, ErrorCode, ListToolsRequestSchema, McpError } from '@modelcontextprotocol/sdk/types.js'

const exec = promisify(execFile)
const directory = process.env.NAGI_DATA_DIR || join(homedir(), 'Library', 'Application Support', 'Nagi')

async function privateFile(name) {
  if (!isAbsolute(directory)) throw new Error('invalid_directory')
  const file = await open(join(directory, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o7777) !== 0o600 || stat.size > 4096) {
      throw new Error('invalid_discovery_file')
    }
    return await file.readFile('utf8')
  } finally {
    await file.close()
  }
}

async function discover() {
  const raw = await privateFile('nagi-ready.json')
  const ready = JSON.parse(raw)
  const port = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})\/mcp$/.exec(ready?.url)?.[1]
  if (!port || Number(port) > 65535 || !Number.isSafeInteger(ready.pid) || ready.pid <= 1) throw new Error('invalid_endpoint')
  const [{ stdout: owner }, { stdout: listener }] = await Promise.all([
    exec('/bin/ps', ['-p', String(ready.pid), '-o', 'uid=', '-o', 'comm='], { timeout: 2500 }),
    exec('/usr/sbin/lsof', ['-nP', '-a', '-p', String(ready.pid), '-iTCP@127.0.0.1:' + port, '-sTCP:LISTEN', '-Fpn'],
      { timeout: 2500 })
  ])
  const match = /^\s*(\d+)\s+(.+?)\s*$/.exec(owner)
  const socket = listener.split('\n')
  if (Number(match?.[1]) !== process.getuid() || !match?.[2].endsWith('/Nagi.app/Contents/MacOS/Nagi') ||
      !socket.includes('p' + ready.pid) || !socket.includes('n127.0.0.1:' + port)) throw new Error('endpoint_owner_mismatch')
  const token = (await privateFile('mcp.token')).trim()
  if (!/^[a-f0-9]{64}$/.test(token) || await privateFile('nagi-ready.json') !== raw) throw new Error('discovery_changed')
  return { ...ready, token, raw }
}

function boundRoot(args) {
  if (!args.length) return undefined
  if (args.length !== 2 || args[0] !== '--wos-bound-observe' || !isAbsolute(args[1])) {
    throw new Error('invalid_bridge_arguments')
  }
  return args[1]
}

async function readWosStatus(root, signal) {
  const { stdout } = await exec(join(root, 'wos4-artifacts', 'scripts', 'wos4'),
    ['--repo-root', root, 'lock', 'Status'], { cwd: root, signal, timeout: 5000, maxBuffer: 256 * 1024 })
  return JSON.parse(stdout)
}

let connection
let connecting

async function openUpstream() {
  const { url, token, pid, raw } = await discover()
  const client = new Client({ name: 'nagi-stdio', version: '0.1.0' })
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { redirect: 'error', headers: { Authorization: 'Bearer ' + token } }
    }), { timeout: 5000 })
    if (await privateFile('nagi-ready.json') !== raw) throw new Error('instance_changed')
  } catch (error) {
    await client.close().catch(() => {})
    throw error
  }
  const previous = connection
  connection = { client, pid, raw }
  await previous?.client.close().catch(() => {})
  return connection
}

async function currentUpstream() {
  const raw = await privateFile('nagi-ready.json')
  if (connection?.raw === raw) {
    process.kill(connection.pid, 0)
    return connection.client
  }
  // 同一批并发读取共用一次重新握手；所有工具只在握手成功后派发一次。
  connecting ??= openUpstream().finally(() => { connecting = undefined })
  return (await connecting).client
}

try {
  const root = boundRoot(process.argv.slice(2))
  const upstream = await currentUpstream().catch(() => undefined)
  const bridge = new Server({ name: 'Nagi', version: upstream?.getServerVersion()?.version ?? '0.1.0' },
    { capabilities: { tools: { listChanged: true } } })
  const forward = async (run, signal, timeout = 75_000) => {
    try {
      const client = await currentUpstream()
      signal?.throwIfAborted()
      return await run(client, { signal, timeout })
    } catch (error) {
      if (error instanceof McpError && error.code === ErrorCode.RequestTimeout) {
        throw new McpError(ErrorCode.RequestTimeout, 'The Nagi tool request timed out. Check the current page before retrying.')
      }
      throw new McpError(ErrorCode.InternalError, 'Nagi did not complete the tool request. Check the current app and page before retrying.')
    }
  }
  // Leave time for the native host to return its final save or debug receipt.
  const longToolTimeouts = new Map([
    ['wos_frontend_editor_stage', 185_000],
    ['wos_backend_editor_persist', 180_000],
    ['wos_backend_debug', 250_000]
  ])
  const forwardTool = (params, signal) => {
    const timeout = longToolTimeouts.get(params.name) ?? 75_000
    return forward((client, options) => client.callTool(params, CallToolResultSchema, options),
      signal, timeout)
  }
  const filename = join(dirname(fileURLToPath(import.meta.url)), 'nagi-operations.mjs')
  const workflows = workflowLoader(filename, directory, forwardTool)
  bridge.setRequestHandler(ListToolsRequestSchema, async (request, { signal }) => {
    // 静航暂未启动时，仍可读取插件已经落盘的操作记录。
    const list = await forward((client, options) => client.listTools(request.params, options), signal)
      .catch(error => { if (request.params?.cursor || signal?.aborted) throw error; return { tools: [] } })
    if (request.params?.cursor) return list
    const workflow = await workflows.load()
    return { ...list, tools: [...list.tools, ...workflow.tools] }
  })
  bridge.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => {
    const workflow = await workflows.load()
    const tracked = await workflow.handle(params, signal)
    if (tracked) return tracked
    const call = () => forwardTool(params, signal)
    return root && params.name === 'observe_pages'
      ? observeWosBound(params.arguments, () => readWosStatus(root, signal), call)
      : call()
  })
  await workflows.load()
  const unwatch = workflows.watch(() => bridge.sendToolListChanged())
  bridge.onclose = () => { unwatch(); void connection?.client.close().catch(() => {}) }
  await bridge.connect(new StdioServerTransport())
} catch {
  await connection?.client.close().catch(() => {})
  process.stderr.write('Cannot connect to the running Nagi app using its private local discovery files.\n')
  process.exitCode = 1
}
