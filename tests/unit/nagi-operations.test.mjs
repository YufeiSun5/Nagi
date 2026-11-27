import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { operationHandler } from '../../scripts/nagi-operations.mjs'

const identifiers = { slot_id: randomUUID(), page_id: randomUUID() }
const response = data => ({ content: [{ type: 'text', text: JSON.stringify(data) }] })
const result = value => JSON.parse(value.content[0].text)
const build = (...steps) => ({ operation_id: randomUUID(), target: '实验模型/验收表', steps })
const button = title => ({ title, tool: 'click_and_observe', arguments: { ...identifiers,
  selector: '#submit', ui: { selector: '#result', text: 'done' }, require_input: { selector: '#auth', value: 'private-fixture-value' } } })
const run = (handler, arguments_) => handler({ name: 'run_nagi_operation', arguments: arguments_ }).then(result)
const get = (handler, operation_id) => handler({ name: 'get_nagi_operation', arguments: { operation_id } }).then(result)

async function storage(t) {
  const directory = await mkdtemp(join(tmpdir(), 'nagi-operations-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  return directory
}

test('操作记录跨桥进程查回，从已确认的下一步继续，磁盘只保存摘要', async t => {
  const directory = await storage(t)
  const plan = build(button('打开列表'), button('核对详情'))
  let calls = 0
  const forward = async () => {
    calls++
    return response({ status: 'ui_changed', raw: 'private-fixture-response' })
  }
  assert.equal((await run(operationHandler(directory, forward), { ...plan, max_steps: 1 })).last_verified_step, 1)
  const afterReconnect = operationHandler(directory, forward)
  const archived = await get(afterReconnect, plan.operation_id)
  assert.equal(archived.next_step, 2)
  assert.deepEqual(archived.steps[0].timing, { preparationStartedAtMs: Date.parse(archived.steps[0].started_at),
    dispatchedAtMs: null, businessTerminalAtMs: null, independentReadbackAtMs: null })
  assert.equal(archived.steps[1].timing.preparationStartedAtMs, null)
  const oldResult = await readFile(join(directory, 'operations', plan.operation_id, '0.result.json'), 'utf8')
  assert.deepEqual(Object.keys(JSON.parse(oldResult)), ['finished_at', 'verified', 'receipt'])
  assert.equal((await run(afterReconnect, plan)).status, 'completed')
  assert.equal((await run(afterReconnect, plan)).status, 'completed')
  assert.equal(calls, 2)
  const folder = join(directory, 'operations', plan.operation_id)
  for (const name of await readdir(folder)) {
    const path = join(folder, name)
    assert.doesNotMatch(await readFile(path, 'utf8'), /private-fixture-/)
    assert.equal((await stat(path)).mode & 0o777, 0o600)
  }
  assert.equal((await run(afterReconnect, { ...plan, target: '另一个表' })).code, 'operation_plan_changed')
})

test('从关联的原生单行写入和冷读回执保存四个时点，运行回报保持原结构', async t => {
  const directory = await storage(t)
  const plan = build({ title: '修改成员', tool: 'wos_table_experiment',
    arguments: { ...identifiers, mode: 'component-row-probe' } })
  let calls = 0
  const forward = async () => {
    calls++
    return { structuredContent: { status: 'verified', reopened: true, countWrites: 1,
      writeReceipt: { function: 'IModifyBusObjModelMember', requestId: '11', requestSeq: 4, ackSeq: 6,
        resultSeq: 8, requestAt: '2026-11-22T13:00:01.100Z', resultAt: '2026-11-22T13:00:01.800Z', ret: 0, errorcode: '0' },
      readReceipt: { function: 'IQueryBusObjModelMember', requestId: '12', requestSeq: 9, ackSeq: 10,
        resultSeq: 11, requestAt: '2026-11-22T13:00:03.100Z', resultAt: '2026-11-22T13:00:03.400Z', ret: 0, errorcode: '0' }
    } }
  }
  const initial = await run(operationHandler(directory, forward), plan)
  assert.equal(initial.status, 'completed')
  assert.deepEqual(initial.steps[0].receipt, { status: 'verified', reopened: true })
  assert.equal('timing' in initial.steps[0], false)
  assert.equal('native_timing' in initial.steps[0], false)
  const restarted = operationHandler(directory, forward)
  assert.deepEqual((await get(restarted, plan.operation_id)).steps[0].timing, {
    preparationStartedAtMs: Date.parse(initial.steps[0].started_at),
    dispatchedAtMs: Date.parse('2026-11-22T13:00:01.100Z'),
    businessTerminalAtMs: Date.parse('2026-11-22T13:00:01.800Z'),
    independentReadbackAtMs: Date.parse('2026-11-22T13:00:03.400Z')
  })
  assert.deepEqual(await run(restarted, plan), initial)
  assert.equal(calls, 1)
  const stored = await readFile(join(directory, 'operations', plan.operation_id, '0.result.json'), 'utf8')
  assert.doesNotMatch(stored, /requestId|writeReceipt|readReceipt/)
})

test('批量原生终态独立于冷读，缺失或不关联的时点留空', async t => {
  const directory = await storage(t)
  const plan = build({ title: '导入成员', tool: 'wos_table_experiment',
    arguments: { ...identifiers, mode: 'batch', dispatchedAtMs: 5 } })
  const handler = operationHandler(directory, async () => response({ status: 'verified', reopened: true,
    dispatchedAtMs: 10, independentReadbackAtMs: 11, finished_at: '2026-11-22T13:00:03.400Z',
    nativeReceipt: { function: 'IImportBusObjModelMember', requestId: '13', requestSeq: 4, ackSeq: 5, resultSeq: 6,
      requestAt: '2026-02-30T13:00:00.000Z', resultAt: '2026-11-22T13:00:01.800Z' }
  }))
  assert.equal((await run(handler, plan)).status, 'completed')
  const record = (await get(handler, plan.operation_id)).steps[0]
  assert.deepEqual(record.timing, { preparationStartedAtMs: Date.parse(record.started_at),
    dispatchedAtMs: null, businessTerminalAtMs: Date.parse('2026-11-22T13:00:01.800Z'), independentReadbackAtMs: null })
})

test('未知结果停止，重连后不重派原点击', async t => {
  const directory = await storage(t)
  const plan = build(button('确认'), button('重开'))
  let calls = 0
  const forward = async () => { calls++; throw new Error('transport disconnected') }
  assert.equal((await run(operationHandler(directory, forward), plan)).status, 'needs_verification')
  const next = await run(operationHandler(directory, forward), plan)
  assert.equal(next.next_step, 1)
  assert.equal(calls, 1)
})

test('同一操作并发时只有一个桥进程取得派发权', async t => {
  const directory = await storage(t)
  const plan = build(button('确认'))
  let calls = 0
  let unblock, entered
  const started = new Promise(resolve => { entered = resolve })
  const waiting = new Promise(resolve => { unblock = resolve })
  const forward = async () => {
    calls++
    entered()
    await waiting
    return response({ status: 'ui_changed' })
  }
  const first = run(operationHandler(directory, forward), plan)
  await started
  const second = await run(operationHandler(directory, forward), plan)
  unblock()
  assert.equal(second.status, 'needs_verification')
  assert.equal((await first).status, 'completed')
  assert.equal(calls, 1)
})

test('业务创建中断后只读原票，验证成功后接着跑下一步', async t => {
  const directory = await storage(t)
  const ticket = 'f'.repeat(32)
  const create = { title: '创建表', tool: 'wos_table_experiment',
    arguments: { ...identifiers, mode: 'create', authorization: { ticket } } }
  const plan = build(create, button('核对详情'))
  const actions = []
  const forward = async ({ name, arguments: args }) => {
    actions.push([name, args.mode])
    if (name !== create.tool) return response({ status: 'ui_changed' })
    assert.equal(args.authorization.ticket, ticket)
    if (args.mode === 'create') return response({ status: 'outcome_unknown', stage: 'reopen' })
    return response({ status: 'verified', reopened: true, rows: [{ value: 'private-fixture-table-data' }] })
  }
  const pending = await run(operationHandler(directory, forward), plan)
  assert.equal(pending.steps[0].receipt.stage, 'reopen')
  const complete = await run(operationHandler(directory, forward), plan)
  assert.equal(complete.last_verified_step, 2)
  assert.equal(complete.steps[0].receipt.rows_read, 1)
  assert.deepEqual(actions, [[create.tool, 'create'], [create.tool, 'observe'], ['click_and_observe', undefined]])
})

test('目标变更和只证实派发的点击无法推进下一步', async t => {
  const directory = await storage(t)
  const first = button('确认')
  const second = button('重开')
  second.arguments.slot_id = randomUUID()
  let calls = 0
  const handler = operationHandler(directory, async () => { calls++; return response({ status: 'dispatched' }) })
  assert.equal((await run(handler, build(first, second))).code, 'invalid_operation_plan')
  assert.equal((await run(handler, build(first, button('重开')))).status, 'needs_verification')
  assert.equal(calls, 1)
})
