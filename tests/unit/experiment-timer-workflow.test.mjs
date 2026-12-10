import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { ListToolsResultSchema } from '@modelcontextprotocol/sdk/types.js'
import { operationHandler as makeTimer, operationTools } from '../../scripts/workflow-plugins/experiment_timer.mjs'
import { operationHandler as makeEditor } from '../../scripts/workflow-plugins/wos_frontend_editor.mjs'

const timerName = 'nagi_workflow_experiment_timer_run'
const editorName = 'nagi_workflow_wos_frontend_editor_run'
const decode = response => JSON.parse(response.content[0].text)
const envelope = data => ({ content: [{ type: 'text', text: JSON.stringify(data) }] })

test('计时随本地工作流重载保留，停止后读数固定', async () => {
  ListToolsResultSchema.parse({ tools: operationTools })
  const directory = await mkdtemp(join(tmpdir(), 'nagi-experiment-timer-'))
  try {
    const from = makeTimer(directory)
    const started = decode(await from({ name: timerName, arguments: { action: 'start', label: '实站实验' } }))
    await delay(20)
    const current = makeTimer(directory)
    const call = async options => decode(await current({
      name: timerName, arguments: { timer_id: started.timer_id, ...options }
    }))
    assert.equal(started.status, 'running')
    const marked = await call({ action: 'mark', label: '首建' })
    assert.ok(marked.segments[0].elapsed_ms >= 10)
    const stopped = await call({ action: 'stop' })
    await delay(20)
    assert.deepEqual(await call({ action: 'stop' }), stopped)
    assert.equal((await call({ action: 'mark', label: '关闭后写入' })).code, 'timer_not_running')
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('前端工作流仅为显式有效的计时编号记录调用汇总', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'nagi-editor-timer-'))
  try {
    let requests = 0
    const editor = makeEditor(directory, async () => {
      requests++
      return envelope({ status: 'ready' })
    })
    const timer = makeTimer(directory)
    const start = decode(await timer({ name: timerName, arguments: { action: 'start', label: '改版' } }))
    const run = timerId => editor({ name: editorName, arguments: { action: 'inspect', timer_id: timerId } })
    assert.equal(decode(await run('../invalid')).code, 'frontend_timer_not_running')
    assert.equal(requests, 0)
    assert.equal(decode(await run(start.timer_id)).status, 'ready')
    assert.equal(decode(await run(undefined)).status, 'ready')
    assert.equal(requests, 2)
    const stopped = decode(await timer({ name: timerName, arguments: { action: 'stop', timer_id: start.timer_id } }))
    assert.equal(stopped.segments.length, 1)
    assert.equal(stopped.segments[0].label, 'NAGI-003 inspect')
    assert.equal(stopped.segments[0].nagi_requests, 1)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

const fixtureId = digit => digit.repeat(8) + '-0000-0000-0000-000000000000'

async function writeWindow(directory, timerId, start, finish) {
  const folder = join(directory, 'experiment-timers', timerId)
  await mkdir(folder, { mode: 0o700, recursive: true })
  await writeFile(join(folder, 'start.json'), JSON.stringify({ at: start, label: '比较夹具' }), { mode: 0o600 })
  if (finish !== undefined) {
    await writeFile(join(folder, 'stop.json'), JSON.stringify({ at: finish }), { mode: 0o600 })
  }
  return folder
}

test('并行比较只读累计并集、实际重叠和并发峰值', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'nagi-timer-compare-'))
  try {
    const parent = fixtureId('0')
    const branches = ['1', '2', '3', '4', '5'].map(fixtureId)
    const parentFolder = await writeWindow(directory, parent, 1000, 1200)
    await Promise.all([
      writeWindow(directory, branches[0], 1020, 1090),
      writeWindow(directory, branches[1], 1050, 1120),
      writeWindow(directory, branches[2], 1080, 1100),
      writeWindow(directory, branches[3], 1120, 1140),
      writeWindow(directory, branches[4], 1150, 1150)
    ])
    const timer = makeTimer(directory)
    const request = { name: timerName, arguments: { action: 'compare', timer_id: parent, branch_timer_ids: branches } }
    const before = await readdir(parentFolder)
    const reported = decode(await timer(request))
    assert.equal(reported.status, 'compared')
    assert.equal(reported.comparison_basis, 'observed_overlap_only')
    assert.equal(reported.parent_elapsed_ms, 200)
    assert.equal(reported.branch_sum_ms, 180)
    assert.equal(reported.branch_union_wall_ms, 120)
    assert.equal(reported.observed_overlap_wall_ms, 50)
    assert.equal(reported.overlap_accounting_ms, 60)
    assert.equal(reported.max_concurrency, 3)
    assert.equal(reported.untracked_parent_wall_ms, 80)
    assert.deepEqual(reported.branches.map(branch => [branch.timer_id, branch.elapsed_ms]),
      branches.map((id, slot) => [id, [70, 70, 20, 20, 0][slot]]))
    assert.deepEqual(await readdir(parentFolder), before)
    assert.deepEqual(decode(await timer(request)), reported)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('并行比较拒绝数量错误、重复编号与父窗外分支', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'nagi-timer-compare-invalid-'))
  try {
    const [parent, valid, outside, running, reversed, absent] = ['0', '1', '2', '3', '4', '5'].map(fixtureId)
    await Promise.all([
      writeWindow(directory, parent, 1000, 1200),
      writeWindow(directory, valid, 1020, 1090),
      writeWindow(directory, outside, 1010, 1201),
      writeWindow(directory, running, 1040),
      writeWindow(directory, reversed, 1100, 1090)
    ])
    const timer = makeTimer(directory)
    const cases = [
      [parent, [valid], 'timer_arguments_invalid'],
      [parent, Array(9).fill(valid), 'timer_arguments_invalid'],
      [parent, [valid, '../invalid'], 'timer_arguments_invalid'],
      [parent, [valid, valid], 'timer_compare_id_collision'],
      [parent, [valid, parent], 'timer_compare_id_collision'],
      [parent, [valid, outside], 'timer_compare_outside_parent'],
      [parent, [valid, running], 'timer_compare_not_stopped'],
      [running, [valid, outside], 'timer_compare_not_stopped'],
      [parent, [valid, reversed], 'timer_compare_invalid_window'],
      [parent, [valid, absent], 'timer_compare_missing_timer']
    ]
    for (const [parentId, branchIds, expected] of cases) {
      const reply = await timer({ name: timerName, arguments: {
        action: 'compare', timer_id: parentId, branch_timer_ids: branchIds
      } })
      assert.equal(reply.isError, true)
      assert.equal(decode(reply).code, expected)
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
