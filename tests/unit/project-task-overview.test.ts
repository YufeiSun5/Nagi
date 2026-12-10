import assert from 'node:assert/strict'
import test from 'node:test'
import { overviewProjectTasks, type ProjectTask } from '../../src/shared/project-tasks.ts'

const receipt: ProjectTask = {
  schemaVersion: 1, project: 'scope', taskId: 'checks', id: 'first', title: 'Checks',
  status: 'passed', startedAt: 100, updatedAt: 200, wallMs: 100, total: 1, slotIds: [],
  steps: [{ title: 'Check', status: 'passed', finishedAt: 200, elapsedMs: 100, slotIds: [] }]
}

test('the last completed card disappears 15 minutes after completion, including after reopening', () => {
  for (const status of ['passed', 'failed'] as const) {
    const task = { ...receipt, status }
    const expiresAt = task.updatedAt + 15 * 60_000
    assert.deepEqual(overviewProjectTasks([task], expiresAt - 1), [task])
    assert.deepEqual(overviewProjectTasks([task], expiresAt), [])
  }
})

test('a new run displaces finished cards from its project and preserves parallel activity', () => {
  const running: ProjectTask = { ...receipt, id: 'live', status: 'running', wallMs: undefined, steps: [] }
  const next = { ...running, id: 'next', startedAt: 250, updatedAt: 250 }
  const other = { ...receipt, project: 'other' }
  const records = [receipt, running, other, next]
  assert.deepEqual(overviewProjectTasks(records, 300), [running, other, next])
  assert.deepEqual(overviewProjectTasks(records, 900_300), [])
  const resumed = { ...running, updatedAt: 900_310 }
  assert.deepEqual(overviewProjectTasks([other, resumed, next], 900_310), [resumed])
})
