import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { samples, requestFields } from './generate.mjs'
import { generateWorkOrders, getWorkOrder, taskChange } from '../workorders.mjs'

const golden = JSON.parse(await readFile(new URL('../acceptance.json', import.meta.url)))
const array = value => {
  assert.ok(Array.isArray(value))
  return value
}

const correlated = (row, sample, request, channel) => {
  assert.equal(row.dataset, golden.fixtureSha256)
  assert.equal(row.revision, 'native-v1')
  assert.equal(row.requestid, request.requestid)
  assert.equal(row.operation, sample.operation)
  if (channel === 'app-sdk-call') {
    assert.equal(row.platform_ret, 0)
    assert.ok(array(row.platform_errorcodes).every(code => code === 0))
  }
}

function verify(entries, channel) {
  assert.ok(Array.isArray(entries))
  assert.equal(entries.length, samples.length)
  const unique = new Set()
  const checked = []
  for (const sample of samples) {
    const matching = entries.filter(record => record.case === sample.key)
    assert.equal(matching.length, 1)
    const { receipt, request } = matching[0]
    assert.ok(receipt && request)
    assert.match(request.requestid, /^[a-zA-Z0-9_-]{10,96}$/)
    assert.ok(!unique.has(request.requestid), 'Request identifiers must be unique')
    unique.add(request.requestid)
    assert.deepEqual(request, requestFields({ ...sample, requestid: request.requestid }))
    correlated(receipt, sample, request, channel)
    if (sample.key === 'normal') {
      assert.equal(receipt.outcome, 'OK')
      assert.equal(receipt.page, taskChange.request.page)
      assert.equal(receipt.pageSize, taskChange.request.pageSize)
      assert.equal(receipt.total, golden.mixed.total)
      assert.deepEqual(receipt.ids, golden.mixed.pageIds)
      assert.deepEqual(receipt.byStatus.map(part => part.count), golden.mixed.statusCounts)
      assert.deepEqual(receipt.byArea.map(part => [part.area, part.count, part.totalDowntimeMinutes]),
        golden.mixed.areaCountsAndDowntime)
    } else if (sample.key === 'empty') {
      assert.equal(receipt.outcome, 'OK')
      assert.equal(receipt.total, 0)
      assert.deepEqual(receipt.ids, [])
      assert.deepEqual(receipt.byArea, [])
      assert.equal(array(receipt.byStatus).length, 5)
      assert.ok(receipt.byStatus.every(part => part.count === 0))
    } else if (sample.key === 'invalid') {
      assert.equal(receipt.outcome, 'INVALID_FILTER')
      assert.equal(receipt.field, 'keyword')
      assert.equal(receipt.total, undefined)
    } else {
      const expected = getWorkOrder(generateWorkOrders(), golden.detail.id).data
      assert.equal(receipt.outcome, 'OK')
      for (const field of ['id', 'title', 'equipment', 'technician', 'priority', 'status', 'createdAt', 'downtimeMinutes']) {
        assert.equal(receipt[field], expected[field])
      }
    }
    checked.push({ case: sample.key, matched: true })
  }
  return { contract_match: true, checked }
}

export function verifyObservations(entries) {
  return verify(entries, 'app-sdk-call')
}

export function verifyNativeDebugReceipt(observed) {
  const result = observed?.status === 'observed' ? observed.result : observed
  assert.equal(result?.status, 'runtime_observed')
  assert.equal(result.restored, true)
  assert.equal(result.start_dispatched, true)
  assert.equal(result.stop_dispatched, true)
  assert.equal(result.native_stop_confirmed, true)
  assert.ok(Number.isSafeInteger(result.paused_line) && result.paused_line > 0)
  assert.match(result.source_sha256, /^[a-f0-9]{64}$/)
  assert.equal(Object.keys(result.observations).length, samples.length)
  const entries = samples.map(sample => {
    const request = requestFields(sample)
    const raw = result.observations[sample.key]
    const common = { requestid: raw.requestid, operation: raw.operation, dataset: raw.dataset, revision: raw.revision }
    if (raw.ok === false || raw.ok === 0) {
      return { case: sample.key, request, receipt: { ...common, outcome: raw.error.map.code, field: raw.error.map.field } }
    }
    assert.ok(raw.ok === true || raw.ok === 1)
    const data = raw.data.map
    if (sample.operation === 'detail') {
      return { case: sample.key, request, receipt: { ...common, outcome: 'OK', id: data.id, title: data.title,
        equipment: data.equipment, technician: data.technician || null, priority: data.priority,
        status: data.status, createdAt: data.createdat, downtimeMinutes: data.downtime } }
    }
    const aggregates = data.aggregates.map
    return { case: sample.key, request, receipt: { ...common, outcome: 'OK', total: data.total,
      page: data.page, pageSize: data.pagesize, ids: array(data.items.elements).map(row => row.map.id),
      byStatus: array(aggregates.bystatus.elements).map(row => ({ status: row.map.status, count: row.map.count })),
      byArea: array(aggregates.byarea.elements).map(row => ({ plant: row.map.plant, area: row.map.area,
        count: row.map.count, totalDowntimeMinutes: row.map.downtime })) } }
  })
  return { ...verify(entries, 'debugger-variables'), evidence: 'debugger-variables' }
}

export function verifyJointObservations(observed) {
  assert.equal(observed?.status, 'observed')
  assert.equal(observed.result?.joint_window_entered, true)
  const backend = verifyNativeDebugReceipt(observed)
  const window = observed.window
  assert.ok(Number.isFinite(window?.closed_at) && window.closed_at >= window.opened_at)
  assert.equal(window.runtime?.status, 'runtime-visible')
  assert.equal(window.preview?.status, 'passed')
  assert.equal(window.preview?.phase, 'previewed')
  const entries = Object.values(window.frontend_cases)
  for (const entry of entries) {
    assert.ok(entry.receipt.requestid.startsWith(window.run_id + '-'))
    assert.match(entry.receipt.release_proof_sha256, /^[a-f0-9]{64}$/)
  }
  return { backend, frontend: verifyObservations(entries), evidence: 'native-debugger-and-page-preview' }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [input, mode] = process.argv.slice(2)
  if (!input || process.argv.length > 4 || mode && mode !== '--joint') {
    throw new Error('Usage: node verify-receipts.mjs <observed-native-calls-or-debug.json> [--joint]')
  }
  const entries = JSON.parse(await readFile(input))
  try {
    const checked = mode ? verifyJointObservations(entries) :
      Array.isArray(entries) ? verifyObservations(entries) : verifyNativeDebugReceipt(entries)
    console.log(JSON.stringify(checked, null, 2))
  } catch {
    // Raw page or runtime data should never be logged by this evidence check.
    console.error('Native observations do not match the frozen request and result contract.')
    process.exitCode = 1
  }
}
