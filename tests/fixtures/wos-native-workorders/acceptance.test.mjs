import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import * as reference from './workorders.mjs'

const golden = JSON.parse(await readFile(new URL('./acceptance.json', import.meta.url), 'utf8'))
const { defaultQuery, generateWorkOrders, plants, priorities, statuses, taskChange } = reference
const arm = process.env.NAGI_WORKORDERS_ARM_DIR
const rows = arm ? JSON.parse(await readFile(join(resolve(arm), 'workorders.json'), 'utf8')) : generateWorkOrders()
const { getWorkOrder, queryWorkOrders } = arm ? await import(pathToFileURL(join(resolve(arm), 'workorders.mjs'))) : reference
const digest = value => createHash('sha256').update(JSON.stringify(value), 'utf8').digest('hex')

function checked(result, expected) {
  assert.equal(result.ok, true, JSON.stringify(result))
  const { items, total, aggregates } = result.data
  assert.equal(total, expected.total)
  assert.deepEqual(items.map(row => row.id), expected.pageIds)
  assert.deepEqual(aggregates.byStatus, statuses.map((status, i) => ({ status, count: expected.statusCounts[i] })))
  assert.deepEqual(aggregates.byArea.map(row => [row.area, row.count, row.totalDowntimeMinutes]), expected.areaCountsAndDowntime)
  assert.equal(aggregates.byStatus.reduce((sum, row) => sum + row.count, 0), total)
  assert.equal(aggregates.byArea.reduce((sum, row) => sum + row.count, 0), total)
  return result.data
}

test('both arms have identical data, change input and nine populated plant/area pairs', () => {
  assert.equal(digest(rows), golden.fixtureSha256)
  assert.equal(digest(taskChange), golden.taskChangeSha256)
  assert.equal(rows.length, 480)
  assert.notEqual(rows, generateWorkOrders())
  assert.deepEqual(rows, generateWorkOrders())
  assert.equal(new Set(rows.map(row => row.id)).size, 480)
  assert.equal(new Set(rows.map(row => row.plant + '/' + row.area)).size, 9)
  for (const plant of plants) assert.equal(rows.filter(row => row.plant === plant.id).length, 160)
  for (const priority of priorities) assert.ok(rows.some(row => row.priority === priority))
  checked(queryWorkOrders(rows, defaultQuery), golden.initial)
})

test('fixed combined filters, sorting, paging and aggregate results match the independent golden', () => {
  const { request } = taskChange
  const current = checked(queryWorkOrders(rows, request), golden.mixed)
  assert.equal(current.page, 2)
  assert.equal(current.pageSize, 3)
  const collect = page => {
    const result = queryWorkOrders(rows, { ...request, page }).data
    assert.deepEqual(result.aggregates, current.aggregates)
    return result.items.map(row => row.id)
  }
  assert.deepEqual([1, 2, 3, 4].flatMap(collect), golden.mixed.orderedIds)
  assert.deepEqual(collect(5), [])
  assert.equal(digest(rows), golden.fixtureSha256)
})

test('aggregates span more than one area and case-insensitive ID search uses inclusive dates', () => {
  checked(queryWorkOrders(rows, golden.crossArea.request), golden.crossArea)
  const date = golden.detail.createdAt
  const result = queryWorkOrders(rows, { area: 'A05', from: date, to: date, keyword: '  wo-03 ' })
  assert.deepEqual(result.data.items.map(row => row.id), [golden.detail.id])
  assert.equal(result.data.total, 1)
})

test('empty results, invalid parameters and exceptions cross the API boundary as structured replies', () => {
  checked(queryWorkOrders(rows, golden.emptyRequest), { total: 0, statusCounts: [0, 0, 0, 0, 0], pageIds: [], areaCountsAndDowntime: [] })
  for (const { request, code, field } of golden.invalidCases) {
    const result = queryWorkOrders(rows, request)
    assert.equal(result.ok, false, JSON.stringify(request))
    assert.equal(result.error.code, code)
    assert.equal(result.error.field, field)
    assert.ok(result.error.message.length > 0)
  }
  const fault = queryWorkOrders({ filter() { throw new Error('internal exception payload') } }, {})
  assert.equal(fault.ok, false)
  assert.equal(fault.error.code, 'QUERY_FAILED')
  assert.equal(JSON.stringify(fault).includes('internal exception payload'), false)
})

test('detail resolves by exact ID independently of the open page and distinguishes invalid and missing IDs', () => {
  const result = getWorkOrder(rows, golden.detail.id)
  assert.equal(result.ok, true)
  for (const [field, value] of Object.entries(golden.detail)) assert.equal(result.data[field], value, field)
  assert.ok(result.data.description)
  assert.ok(result.data.requestedBy)
  assert.ok(result.data.technician)
  assert.equal(getWorkOrder(rows, 'WO-9999').error.code, 'NOT_FOUND')
  assert.equal(getWorkOrder(rows, 'invalid').error.code, 'INVALID_ID')
  assert.equal(getWorkOrder(null, 'WO-0329').error.code, 'QUERY_FAILED')
})
