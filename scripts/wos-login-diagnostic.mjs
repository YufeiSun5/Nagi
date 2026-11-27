import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const run = promisify(execFile)
const kinds = ['request', 'response', 'finished', 'failed', 'console', 'exception']
const deadline = 10_000
const profile = `wos-diagnostic-${randomUUID()}`
let stage = 'configuration'
let interrupted = false
const interrupt = () => { interrupted = true }
process.on('SIGINT', interrupt)
process.on('SIGTERM', interrupt)

function checkInterrupted() {
  if (interrupted) throw new Error('interrupted')
}

function httpUrl(value) {
  const url = new URL(value)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('invalid_url')
  return url
}

function comparableUrl(url) {
  return url.origin + url.pathname
}

async function preflight(config, intent) {
  const root = resolve(config.wosRoot)
  const { stdout } = await run(join(root, 'wos4-artifacts', 'scripts', 'wos4'), ['--repo-root', root,
    'preflight', '--wos4', '--scope', 'navigation', '--intent', intent, '--task-path', config.taskPath,
    '--session', config.session, '--owner', config.owner, '--context-id', config.contextId,
    '--lease-id', config.leaseId, '--generation', String(config.generation), '--expected-url', config.entryUrl], {
    cwd: root, timeout: 20_000
  })
  const receipt = JSON.parse(stdout)
  if (receipt.status !== 'pass' || receipt.intent !== intent || receipt.wos4Mode !== true ||
      !receipt.results?.some(row => row.name === 'wos4.stageGate' && row.status === 'pass')) {
    throw new Error('preflight_rejected')
  }
}

function loginEvidence(document) {
  const controls = document?.controls ?? []
  const passwordField = controls.some(control => control.tag === 'input' && control.type?.toLowerCase() === 'password')
  const signInControl = controls.some(control =>
    (['button', 'a'].includes(control.tag) || ['button', 'submit'].includes(control.type)) &&
    /登\s*[录入]|\blog\s*in\b|\bsign\s*in\b/i.test(control.label))
  const title = document?.title?.trim() ?? ''
  const platformTitle = /^(?:WellinOS(?:\s*\d+(?:\.\d+)*)?|WellinFusion|力控|WOS\s*4(?:\.5)?)(?:\s*[-–—:|]\s*.+)?$/i.test(title)
  return { passwordField, signInControl, platformTitle, observed: passwordField && signInControl && platformTitle }
}

const report = { status: 'failed', cleanup: 'not_started' }
let client
let startAttempted = false
let slotId
let connected = false
async function call(name, args = {}) {
  const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 8000 })
  if (result.isError) throw new Error('mcp_tool_failed')
  const text = result.content.find(block => block.type === 'text')
  return JSON.parse(text.text)
}

try {
  const [configPath, ...flags] = process.argv.slice(2)
  if (!configPath || flags.some(flag => !['--keep-slot', '--allow-saved-profile'].includes(flag))) {
    throw new Error('config_path_required')
  }
  const config = JSON.parse(await readFile(configPath, 'utf8'))
  for (const key of ['wosRoot', 'taskPath', 'session', 'owner', 'contextId', 'leaseId', 'entryUrl']) {
    if (typeof config[key] !== 'string' || !config[key].trim()) throw new Error('missing_config_field')
  }
  if (!Number.isSafeInteger(config.generation) || config.generation < 1) throw new Error('invalid_generation')
  const entry = httpUrl(config.entryUrl)
  if (config.responsePath !== undefined &&
      (typeof config.responsePath !== 'string' || !config.responsePath.startsWith('/'))) {
    throw new Error('invalid_response_path')
  }
  const responseUrl = config.responsePath === undefined ? null : httpUrl(new URL(config.responsePath, entry))
  if (responseUrl && (responseUrl.origin !== entry.origin || responseUrl.search || responseUrl.hash)) {
    throw new Error('invalid_response_path')
  }
  for (const intent of ['Inspect', 'Operate']) {
    checkInterrupted()
    stage = `preflight_${intent.toLowerCase()}`
    await preflight(config, intent)
  }

  checkInterrupted()
  stage = 'mcp_connection'
  const dataDir = process.env.NAGI_DATA_DIR || join(homedir(), 'Library', 'Application Support', 'Nagi')
  const { url, pid } = JSON.parse(await readFile(join(dataDir, 'nagi-ready.json'), 'utf8'))
  const endpoint = httpUrl(url)
  if (endpoint.protocol !== 'http:' || endpoint.hostname !== '127.0.0.1' || endpoint.pathname !== '/mcp' ||
      endpoint.search || endpoint.hash || !Number.isSafeInteger(pid) || pid < 1) throw new Error('invalid_endpoint')
  process.kill(pid, 0)
  const token = (await readFile(join(dataDir, 'mcp.token'), 'utf8')).trim()
  client = new Client({ name: 'nagi-wos-login-diagnostic', version: '1.0.0' })
  await client.connect(new StreamableHTTPClientTransport(endpoint, {
    requestInit: { headers: { Authorization: `Bearer ${token}` } }
  }), { timeout: 8000 })
  connected = true
  const { tools } = await client.listTools(undefined, { timeout: 8000 })
  const startTool = tools.find(tool => tool.name === 'start_slot')
  const ephemeral = startTool?.inputSchema?.properties?.ephemeral?.type === 'boolean'
  const keepSlot = flags.includes('--keep-slot')
  if (!startTool || (!ephemeral && !keepSlot && !flags.includes('--allow-saved-profile'))) {
    stage = 'mcp_temporary_slot_required'
    throw new Error('temporary_slot_not_supported')
  }
  checkInterrupted()
  stage = 'slot_start'
  startAttempted = true
  if (!ephemeral) report.profileStorage = 'saved'
  const slot = await call('start_slot', { profile_id: profile, platform: 'wos', url: entry.href,
    ...(ephemeral ? { ephemeral: true } : {}) })
  slotId = slot.slot_id
  const where = { slot_id: slotId, page_id: slot.pages.find(page => page.opener_id === null).page_id }

  stage = 'page_observation'
  const until = performance.now() + deadline
  const finished = new Set()
  const requests = new Set()
  const counts = Object.fromEntries(kinds.map(kind => [kind, 0]))
  const documentResponses = new Map()
  let response, cursor = 0, truncated = false, quietSince = performance.now()
  let page
  do {
    checkInterrupted()
    const batch = await call('read_diagnostics', { ...where, after: cursor, limit: 200 })
    truncated ||= batch.truncated
    cursor = batch.next_cursor
    for (const event of batch.events) {
      if (kinds.includes(event.kind)) counts[event.kind]++
      if (event.kind === 'request') requests.add(event.request_id)
      if (event.kind === 'finished' || event.kind === 'failed') finished.add(event.request_id)
      if (event.kind === 'response') {
        if (responseUrl && event.url === comparableUrl(responseUrl)) response = event
        if (event.resource_type === 'Document') documentResponses.set(event.url, event)
      }
    }
    if (batch.events.length) quietSince = performance.now()
    page = (await call('list_slots')).slots.find(active => active.slot_id === slotId)?.pages
      .find(candidate => candidate.page_id === where.page_id)
    if (page?.ready && requests.size && [...requests].every(id => finished.has(id)) &&
        performance.now() - quietSince >= 500 && (!responseUrl || response)) break
    await delay(125)
  } while (performance.now() < until)
  checkInterrupted()
  report.diagnostics = { counts, truncated, pendingRequests: [...requests].filter(id => !finished.has(id)).length }
  if (!page?.ready || httpUrl(page.url).origin !== entry.origin) throw new Error('page_unavailable')

  if (!responseUrl) response = documentResponses.get(comparableUrl(httpUrl(page.url)))
  const { document } = await call('inspect_page', where)
  report.login = loginEvidence(document)
  const { width, height, dpr, scale } = await call('screenshot', where)
  report.viewport = { width, height, dpr, scale }
  stage = 'response_observation'
  if (!response) {
    report.response = { state: 'not_observed' }
    throw new Error('response_missing')
  }
  const body = await call('read_response', { ...where, request_id: response.request_id, max_bytes: 8192 })
  report.response = {
    http: response.status, state: body.status, bytes: body.bytes, truncated: body.truncated,
    html: response.mime_type === 'text/html', json: /^(application\/json|[^/]+\/[^;]+\+json)$/i.test(response.mime_type ?? '')
  }
  if (body.status !== 'available') throw new Error('body_unavailable')
  stage = 'login_evidence'
  if (!report.login.observed) throw new Error('login_not_observed')
  if (truncated || report.diagnostics.pendingRequests) {
    stage = 'diagnostics_incomplete'
    throw new Error('diagnostics_incomplete')
  }
  checkInterrupted()
  if (keepSlot) {
    const current = (await call('list_slots')).slots.find(active => active.slot_id === slotId)
    if (!current || current.profile_id !== profile) throw new Error('slot_not_available')
    checkInterrupted()
    report.slot = { slotId, name: profile, number: current.cell + 1 }
    report.cleanup = 'retained'
  }
  report.status = 'passed'
} catch {
  report.stage = interrupted ? 'interrupted' : stage
} finally {
  if (connected && startAttempted && report.cleanup !== 'retained') {
    report.cleanup = 'unconfirmed'
    try {
      const ownSlot = async () => (await call('list_slots')).slots.find(slot => slot.profile_id === profile)
      for (let attempt = 0; attempt < 5; attempt++) {
        const active = await ownSlot()
        if (!active) {
          report.cleanup = 'confirmed'
          break
        }
        if (slotId && active.slot_id !== slotId) break
        slotId = active.slot_id
        try {
          await call('stop_slot', { slot_id: slotId })
        } catch {
          // A timed-out start may still hold the slot's write gate.
        }
        if (!await ownSlot()) {
          report.cleanup = 'confirmed'
          break
        }
        await delay(200)
      }
    } catch {
      // Preserve the failure status and suppress raw errors from the server.
    }
  }
  await client?.close().catch(() => {})
  if (startAttempted && !['confirmed', 'retained'].includes(report.cleanup)) report.status = 'failed'
  process.off('SIGINT', interrupt)
  process.off('SIGTERM', interrupt)
}
console.log(JSON.stringify(report, null, 2))
process.exitCode = report.status === 'passed' ? 0 : 1
