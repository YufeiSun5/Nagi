import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { rolldown } from 'rolldown'
import type { Slots } from '../../src/slots/service.ts'
import type { Harness } from '../../src/browser/harness.ts'

async function loadListenMcp() {
  const dir = await mkdtemp(join(tmpdir(), 'nagi-slot-leases-test-'))
  const bundle = await rolldown({
    input: fileURLToPath(new URL('../../src/mcp/server.ts', import.meta.url)),
    platform: 'node',
    external: (id) => !id.startsWith('.') && !isAbsolute(id) && !id.startsWith('\0')
  })
  const file = join(dir, 'server.mjs')
  await symlink(fileURLToPath(new URL('../../node_modules', import.meta.url)), join(dir, 'node_modules'), 'dir')
  await bundle.write({ file, format: 'es' })
  await bundle.close()
  const mod = await import(pathToFileURL(file).href) as { listenMcp: (...args: unknown[]) => Promise<{ url: string; close(): void }> }
  return { listenMcp: mod.listenMcp, cleanup: () => rm(dir, { recursive: true, force: true }) }
}

function fakeSettings() {
  return {
    snapshot: () => ({}),
    save: async () => ({}),
    workflows: async () => [],
    chromeExtensions: async () => [],
    installExtension: async () => ({}),
    updateExtension: async () => ({}),
    removeExtension: async () => ({})
  }
}

async function mcpCall(url: string, token: string, name: string, args: Record<string, unknown> = {}) {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream'
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args }
    })
  })
  if (response.status !== 200) return { httpStatus: response.status, isError: true, data: null }
  const payload = await response.json() as { result?: { isError?: boolean; content?: Array<{ text?: string }> } }
  const text = payload.result?.content?.[0]?.text ?? '{}'
  let data: Record<string, unknown> | null = null
  try { data = JSON.parse(text) as Record<string, unknown> } catch { data = { raw: text } }
  return {
    httpStatus: response.status,
    isError: Boolean(payload.result?.isError),
    data
  }
}

test('busy MCP ports fall back only when requested and preserve loopback authentication', async t => {
  const { listenMcp, cleanup } = await loadListenMcp()
  t.after(cleanup)
  const start = async (ports: number | number[]) => {
    const token = randomBytes(32).toString('hex')
    const listener = await listenMcp({ snapshot: () => ({ slots: [] }) }, {}, ports, token, fakeSettings())
    let closed = false
    const close = () => {
      if (!closed) listener.close()
      closed = true
    }
    t.after(close)
    return { token, url: listener.url, port: Number(new URL(listener.url).port), close }
  }
  const first = await start(0)
  const second = await start(0)
  await assert.rejects(start(first.port), { code: 'EADDRINUSE' })
  const candidates = [first.port, second.port, 0]
  const fallback = await start(candidates)
  assert.match(fallback.url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/)
  assert.ok(fallback.port !== first.port && fallback.port !== second.port)
  assert.equal((await mcpCall(fallback.url, first.token, 'list_slots')).httpStatus, 401)
  assert.equal((await mcpCall(fallback.url, fallback.token, 'list_slots')).isError, false)
  assert.equal((await mcpCall(first.url, first.token, 'list_slots')).isError, false)
  second.close()
  const alternate = await start(candidates)
  assert.equal(alternate.port, second.port)
  first.close()
  const restarted = await start(candidates)
  assert.equal(restarted.port, first.port)
})

test('slot-scoped leases isolate subagents to one slot and support atomic handover and master reclaim', async () => {
  const slotA = randomUUID()
  const slotB = randomUUID()
  const pageA = randomUUID()
  const pageB = randomUUID()
  const activeSlots = new Map<string, Record<string, unknown>>([
    [slotA, {
      slot_id: slotA, cell: 0, profile_id: 'seat-a', platform: 'wos', automatic_title: true,
      actual_account: 'sun_yufei', viewport: { width: 1920, height: 1080 }, controller: 'human',
      pages: [{ page_id: pageA, opener_id: null, url: 'http://20.20.10.1:8686/', title: 'A', ready: true }]
    }],
    [slotB, {
      slot_id: slotB, cell: 1, profile_id: 'seat-b', platform: 'wos', automatic_title: true,
      actual_account: 'sun_yufei_01', viewport: { width: 1920, height: 1080 }, controller: 'codex',
      pages: [{ page_id: pageB, opener_id: null, url: 'http://20.20.10.1:8686/', title: 'B', ready: true }]
    }]
  ])
  const fakeSlots = {
    snapshot: () => ({ slots: [...activeSlots.values()], profiles: [{ profile_id: 'saved-1', platform: 'web', viewport: { width: 1440, height: 900 } }], takeover: null }),
    diagnostics: () => ({ cursor: 0, query: () => ({ entries: [], cursor: 0 }) }),
    page: (slotId: string, pageId: string) => {
      if (!activeSlots.has(slotId)) throw new Error('missing slot')
      return {
        id: pageId,
        frameList: async () => [{ id: 'frame-' + slotId.slice(0, 6), url: 'http://20.20.10.1:8686/' }],
        observationStamp: () => ({ ready: false, navigation: 1 }),
        screenshot: async () => ({ data: '', geometry: { width: 1920, height: 1080 } }),
        rememberScreenshot: () => randomUUID()
      }
    },
    stop: async (slotId: string) => {
      activeSlots.delete(slotId)
      return { slot_id: slotId, status: 'stopped' }
    }
  } as unknown as Slots
  const fakeHarness = {} as Harness
  const masterToken = randomBytes(32).toString('hex')
  const { listenMcp, cleanup } = await loadListenMcp()
  const listener = await listenMcp(fakeSlots, fakeHarness, 0, masterToken, fakeSettings())
  try {
    // 1. Issue scoped lease for slotA to frontend-ai
    const issued = await mcpCall(listener.url, masterToken, 'issue_slot_lease', {
      slot_id: slotA, holder: 'S01_frontend-ai', ttl_seconds: 600
    })
    assert.equal(issued.isError, false)
    const tokenA = String(issued.data?.token)
    const leaseIdA = String(issued.data?.lease_id)
    assert.match(tokenA, /^[a-f0-9]{64}$/)
    assert.equal(issued.data?.generation, 1)

    // Duplicate issue without replace is rejected
    const dup = await mcpCall(listener.url, masterToken, 'issue_slot_lease', {
      slot_id: slotA, holder: 'someone-else'
    })
    assert.equal(dup.isError, true)
    assert.equal(dup.data?.code, 'slot_lease_active')

    // list_slot_leases exposes metadata but never leaks raw token
    const listed = await mcpCall(listener.url, masterToken, 'list_slot_leases', { slot_id: slotA })
    assert.equal(listed.isError, false)
    const entries = listed.data?.leases as Array<Record<string, unknown>>
    assert.equal(entries.length, 1)
    assert.equal(entries[0].holder, 'S01_frontend-ai')
    assert.equal('token' in entries[0], false)

    // 2. Scoped token sees ONLY slotA in list_slots and can read slotA
    const scopedSlots = await mcpCall(listener.url, tokenA, 'list_slots')
    assert.equal(scopedSlots.isError, false)
    assert.equal((scopedSlots.data?.slots as unknown[]).length, 1)
    const [sharedSeat] = scopedSlots.data?.slots as Array<{ slot_id: string; controller: string }>
    assert.equal(sharedSeat.slot_id, slotA)
    assert.equal(sharedSeat.controller, 'human')
    assert.deepEqual(scopedSlots.data?.profiles, [])

    const framesA = await mcpCall(listener.url, tokenA, 'list_frames', { slot_id: slotA, page_id: pageA })
    assert.equal(framesA.isError, false)

    const observeA = await mcpCall(listener.url, tokenA, 'observe_pages', {
      queries: [{ slot_id: slotA, page_id: pageA, dom: { selector: 'body' } }]
    })
    assert.equal(observeA.isError, false)

    // 3. Scoped token is blocked from touching slotB or calling admin/lifecycle tools
    const framesB = await mcpCall(listener.url, tokenA, 'list_frames', { slot_id: slotB, page_id: pageB })
    assert.equal(framesB.isError, true)
    assert.equal(framesB.data?.code, 'slot_scope_mismatch')

    const observeB = await mcpCall(listener.url, tokenA, 'observe_pages', {
      queries: [{ slot_id: slotB, page_id: pageB, dom: { selector: 'body' } }]
    })
    assert.equal(observeB.isError, true)
    assert.equal(observeB.data?.code, 'slot_scope_mismatch')

    const shotB = await mcpCall(listener.url, tokenA, 'screenshot', { slot_id: slotB, page_id: pageB })
    assert.equal(shotB.isError, true)
    assert.equal(shotB.data?.code, 'slot_scope_mismatch')

    const stopAttempt = await mcpCall(listener.url, tokenA, 'stop_slot', { slot_id: slotA })
    assert.equal(stopAttempt.isError, true)

    const escalateAttempt = await mcpCall(listener.url, tokenA, 'issue_slot_lease', { slot_id: slotB, holder: 'hacker' })
    assert.equal(escalateAttempt.isError, true)

    // 4. Atomic handover from frontend-ai -> review-ai
    const wrongExpected = await mcpCall(listener.url, masterToken, 'handover_slot_lease', {
      slot_id: slotA, next_holder: 'S01_review-ai', expected_lease_id: randomUUID()
    })
    assert.equal(wrongExpected.isError, true)
    assert.equal(wrongExpected.data?.code, 'slot_lease_mismatch')

    const handed = await mcpCall(listener.url, masterToken, 'handover_slot_lease', {
      slot_id: slotA, next_holder: 'S01_review-ai', expected_lease_id: leaseIdA
    })
    assert.equal(handed.isError, false)
    assert.equal(handed.data?.status, 'handed_over')
    assert.equal(handed.data?.generation, 2)
    assert.equal(handed.data?.previous_holder, 'S01_frontend-ai')
    const tokenReview = String(handed.data?.token)

    // Old frontend-ai token is immediately dead (HTTP 401)
    const oldRejected = await mcpCall(listener.url, tokenA, 'list_frames', { slot_id: slotA, page_id: pageA })
    assert.equal(oldRejected.httpStatus, 401)

    // New review-ai token works on slotA, still blocked on slotB
    const reviewOk = await mcpCall(listener.url, tokenReview, 'list_frames', { slot_id: slotA, page_id: pageA })
    assert.equal(reviewOk.isError, false)
    const reviewCross = await mcpCall(listener.url, tokenReview, 'list_frames', { slot_id: slotB, page_id: pageB })
    assert.equal(reviewCross.isError, true)
    assert.equal(reviewCross.data?.code, 'slot_scope_mismatch')

    // 5. Reclaim back to master (next_holder omitted)
    const reclaimed = await mcpCall(listener.url, masterToken, 'handover_slot_lease', { slot_id: slotA })
    assert.equal(reclaimed.isError, false)
    assert.equal(reclaimed.data?.status, 'reclaimed_by_master')
    assert.equal(reclaimed.data?.generation, 3)

    const reviewAfterReclaim = await mcpCall(listener.url, tokenReview, 'list_frames', { slot_id: slotA, page_id: pageA })
    assert.equal(reviewAfterReclaim.httpStatus, 401)

    // Master still controls slotA seamlessly
    const masterCheck = await mcpCall(listener.url, masterToken, 'list_frames', { slot_id: slotA, page_id: pageA })
    assert.equal(masterCheck.isError, false)

    // 6. stop_slot automatically revokes any active lease on that slot
    const reissued = await mcpCall(listener.url, masterToken, 'issue_slot_lease', { slot_id: slotB, holder: 'S01_code-ai' })
    const tokenB = String(reissued.data?.token)
    assert.equal((await mcpCall(listener.url, tokenB, 'list_frames', { slot_id: slotB, page_id: pageB })).isError, false)
    await mcpCall(listener.url, masterToken, 'stop_slot', { slot_id: slotB })
    const afterStop = await mcpCall(listener.url, tokenB, 'list_frames', { slot_id: slotB, page_id: pageB })
    assert.equal(afterStop.httpStatus, 401)
  } finally {
    listener.close()
    await cleanup()
  }
})
