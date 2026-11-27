import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { verifyWosSeatBinding } from './wos-seat-binding.mjs'

const run = promisify(execFile)
let client
let result = { status: 'rejected', reason: 'verification_unavailable' }
try {
  const input = JSON.parse(readFileSync(0, 'utf8'))
  if (typeof input.wosRoot !== 'string' || !input.wosRoot.trim()) throw new Error('missing_wos_root')
  const root = resolve(input.wosRoot)
  const dataDir = process.env.NAGI_DATA_DIR || join(homedir(), 'Library', 'Application Support', 'Nagi')
  const { pid, url } = JSON.parse(await readFile(join(dataDir, 'nagi-ready.json'), 'utf8'))
  const endpoint = new URL(url)
  if (endpoint.protocol !== 'http:' || endpoint.hostname !== '127.0.0.1' || endpoint.pathname !== '/mcp' ||
      endpoint.username || endpoint.password || endpoint.search || endpoint.hash || !Number.isSafeInteger(pid) || pid < 1) {
    throw new Error('invalid_endpoint')
  }
  process.kill(pid, 0)
  const token = (await readFile(join(dataDir, 'mcp.token'), 'utf8')).trim()
  client = new Client({ name: 'nagi-wos-seat-verifier', version: '1.0.0' })
  await client.connect(new StreamableHTTPClientTransport(endpoint, {
    requestInit: { headers: { Authorization: `Bearer ${token}` } }
  }), { timeout: 8000 })
  result = await verifyWosSeatBinding(input, {
    async readLockStatus() {
      const { stdout } = await run(join(root, 'wos4-artifacts', 'scripts', 'wos4'),
        ['--repo-root', root, 'lock', 'Status'], { cwd: root, timeout: 20_000 })
      return JSON.parse(stdout)
    },
    async inspectSeat(args) {
      const response = await client.callTool({ name: 'inspect_wos_seat', arguments: args }, undefined, { timeout: 8000 })
      if (response.isError) throw new Error('seat_tool_failed')
      const seat = JSON.parse(response.content.find(block => block.type === 'text').text)
      return seat.pid === pid ? seat : {}
    }
  })
} catch {
  // Leave local WOS lock details, URLs and MCP authentication out of stdout and stderr.
} finally {
  await client?.close().catch(() => {})
}
console.log(JSON.stringify(result))
process.exitCode = result.status === 'verified' ? 0 : 1
