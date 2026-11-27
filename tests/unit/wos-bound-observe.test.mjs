import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { observeWosBound } from '../../scripts/wos-bound-observe.mjs'

function fixture() {
  const targets = Array.from({ length: 2 }, () => ({ slot_id: randomUUID(), page_id: randomUUID() }))
  const status = {
    status: 'ok', adapter: 'macos-v1', exists: true, pendingTransaction: false,
    sessions: Object.fromEntries(targets.map((target, index) => [`session-${index}`, {
      browser_provider: 'nagi', nagi_slot_id: target.slot_id, nagi_page_id: target.page_id, account: `key-${index}`,
      execution_context: { kind: 'main', state: 'active', owner: 'owner', context_id: randomUUID(), lease_id: randomUUID(), generation: 1 }
    }])),
    account_locks: Object.fromEntries(targets.map((_, index) => [`key-${index}`, {
      state: 'locked', session: `session-${index}`, owner: 'operator', task: `task-${index}`
    }]))
  }
  return { targets, status }
}

const result = { content: [{ type: 'text', text: 'page data' }] }
const denied = code => ({ isError: true, content: [{ type: 'text', text: JSON.stringify({ code }) }] })

test('validates both official bindings before one read, then releases the unmodified result', async () => {
  const { targets, status } = fixture()
  const order = []
  const output = await observeWosBound({ queries: targets }, async () => { order.push('status'); return status },
    async () => { order.push('observe'); return result })
  assert.equal(output, result)
  assert.deepEqual(order, ['status', 'observe', 'status'])
})

test('rejects the whole batch before observing unbound pages, cross-slot pairs, or supplied frames', async () => {
  const { targets, status } = fixture()
  for (const [query, code] of [
    [{ ...targets[1], page_id: randomUUID() }, 'wos_page_not_bound'],
    [{ ...targets[1], page_id: targets[0].page_id }, 'wos_page_not_bound'],
    [{ ...targets[1], frame_id: 'nested' }, 'wos_bound_root_required']
  ]) {
    const output = await observeWosBound({ queries: [targets[0], query] }, async () => status,
      async () => assert.fail('must not read any query from this batch'))
    assert.deepEqual(output, denied(code))
  }
  status.sessions['session-1'].nagi_slot_id = targets[0].slot_id
  assert.deepEqual(await observeWosBound({ queries: [targets[0]] }, async () => status,
    async () => assert.fail('ambiguous binding must not be read')), denied('wos_page_not_bound'))
})

test('discards results when lease, generation, root, account owner, or status changes during the read', async () => {
  for (const change of [
    status => { status.sessions['session-0'].execution_context.generation++ },
    status => { status.sessions['session-0'].execution_context.lease_id = randomUUID() },
    status => { status.sessions['session-0'].nagi_page_id = randomUUID() },
    status => { status.account_locks['key-0'].owner = 'new-operator' },
    status => { status.pendingTransaction = true }
  ]) {
    const { targets, status } = fixture()
    const output = await observeWosBound({ queries: targets }, async () => status, async () => {
      change(status)
      return result
    })
    assert.deepEqual(output, denied('wos_binding_changed'))
  }
})
