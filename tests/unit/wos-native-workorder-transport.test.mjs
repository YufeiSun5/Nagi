import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { nativeArtifacts, requestFields, samples } from '../fixtures/wos-native-workorders/native/generate.mjs'
import { createNativeTransport, validateBinding } from '../fixtures/wos-native-workorders/native/transport.mjs'
import { verifyObservations, verifyNativeDebugReceipt } from '../fixtures/wos-native-workorders/native/verify-receipts.mjs'
import { generateWorkOrders, getWorkOrder, queryWorkOrders, statuses } from '../fixtures/wos-native-workorders/workorders.mjs'
import { prepareNativeDispatch } from '../fixtures/wos-native-pages/prepare-native-dispatch.mjs'

const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const manifest = JSON.parse(await readFile(new URL('../fixtures/wos-native-workorders/native/manifest.json', import.meta.url)))
const packedSource = source => source.match(/records=\{\n([\s\S]+?)\n\};/)[1]
const rows = generateWorkOrders()

test('两份 WOS 元语言源码共享可无损还原的 480 条输入，候选不超过 64 KiB', async () => {
  const artifacts = await nativeArtifacts()
  assert.equal(artifacts.dataset, hash(JSON.stringify(rows)))
  assert.ok(Object.values(manifest.stages).every(stage => stage.bytes < 65536))
  assert.equal(packedSource(artifacts.baseline), packedSource(artifacts.candidate))
  assert.doesNotMatch(artifacts.baseline, /INVALID_DATE_RANGE|aggregates\["byarea"\]|if\(baseline\)/)
  for (const [stage, entry] of Object.entries(manifest.stages)) {
    assert.equal(hash(artifacts[stage]), entry.sha256)
    assert.equal(Buffer.byteLength(artifacts[stage]), entry.bytes)
  }
  const dictionaries = Object.fromEntries([...artifacts.candidate.matchAll(
    /^(plants|areas|types|issues|inspections|dates|requesters|technicians)=\{(.*)\};$/gm
  )].map(match => [match[1], JSON.parse('[' + match[2] + ']')]))
  const lookup = (name, index) => dictionaries[name][index - 1]
  const ids = ['P01','P02','P03']
  const records = JSON.parse('[' + packedSource(artifacts.candidate) + ']')
  const decoded = records.map((record, index) => {
    const [areaNumber, equipmentNumber, typeIndex, issue, inspection, reporter, assigned, status, priority,
      start, changed, downtimeMinutes, estimatedMinutes] = record.split('|').map(Number)
    const plantNumber = Math.ceil(areaNumber / 3)
    const area = 'A' + String(areaNumber).padStart(2, '0')
    const type = lookup('types', typeIndex)
    const equipment = area + '-' + String(equipmentNumber).padStart(2, '0') + ' ' + type
    const areaName = lookup('areas', areaNumber)
    return { id: 'WO-' + String(index + 1).padStart(4, '0'), plant: ids[plantNumber - 1],
      plantName: lookup('plants', plantNumber), area, areaName, equipment, title: type + lookup('issues', issue),
      description: areaName + ' ' + equipment + '，' + lookup('inspections', inspection) + '。',
      requestedBy: lookup('requesters', reporter), technician: assigned ? lookup('technicians', assigned) : null,
      status: statuses[status - 1], priority: 'P' + priority, createdAt: lookup('dates', start),
      updatedAt: lookup('dates', changed), downtimeMinutes, estimatedMinutes }
  })
  assert.deepEqual(decoded, rows)
  assert.equal(hash(artifacts.suite), manifest.suite.sha256)
  assert.equal(Buffer.byteLength(artifacts.suite), manifest.suite.bytes)
  assert.equal(artifacts.suite.split('\n')[manifest.suite.pause_line - 1], 'observationBoundary = 1;')
  assert.deepEqual(manifest.suite.cases, Object.fromEntries(samples.map(sample => [sample.key, requestFields(sample)])))
  for (const [name, entry] of Object.entries(manifest.samples)) {
    assert.equal(hash(artifacts.samples[name]), entry.sha256)
    assert.equal(artifacts.samples[name].split('\n')[entry.pause_line - 1], 'observationBoundary = 1;')
  }
})

const binding = { nonproduction: true, method: 'IQueryWorkOrders', spaceTime: '00000001-1000-4000-8000-000000000001',
  calculationGuid: '00000002-1000-4000-8000-000000000001', cloudId: 1, areaId: 0,
  objectName: 'FixtureNonproduction', runId: 'native-test-run', dataset: manifest.dataset_sha256,
  sourceSha256: manifest.stages.candidate.sha256, releaseProofSha256: 'a'.repeat(64), revision: 'native-v1' }
const map = value => ({ map: value })
const elements = value => ({ elements: value })
const row = value => map({
  id: value.id, plant: value.plant, plantname: value.plantName, area: value.area, areaname: value.areaName,
  equipment: value.equipment, title: value.title, description: value.description, requestedby: value.requestedBy,
  technician: value.technician ?? '', status: value.status, priority: value.priority, createdat: value.createdAt,
  updatedat: value.updatedAt, downtime: value.downtimeMinutes, estimated: value.estimatedMinutes
})

function boundaryStub(sample, mutate, runBinding = binding) {
  const calls = []
  class StringMap {
    constructor(fields) { this.fields = fields }
    _insert(key, value, type) {
      assert.equal(typeof value, type === 'int32' ? 'number' : 'string')
      this.fields[key] = value
    }
  }
  class Variant {
    constructor(value) { this.value = value }
  }
  const sdk = {
    SetRunInfo(value, callback) {
      calls.push('SetRunInfo')
      assert.deepEqual(value, { stType: 4, spaceTime: binding.spaceTime })
      callback({ ret: 0 })
    },
    isCurrent: () => true, StringMap, Variant,
    async Call(param, input) {
      calls.push('Call')
      assert.deepEqual(param.fields, { type: 21001, cloudID: binding.cloudId, timeout: 5000, areaID: binding.areaId })
      assert.equal(input.fields.name, binding.objectName)
      assert.equal(input.fields.funcname, binding.method)
      assert.equal(input.fields.identifierType, 2)
      const request = input.fields.params[0].value.fields
      assert.deepEqual(request, requestFields({ ...sample, requestid: runBinding.runId + '-1' }))
      const result = sample.operation === 'detail' ? getWorkOrder(rows, sample.id) : queryWorkOrders(rows, sample.request)
      const origin = { requestid: request.requestid, operation: request.operation, dataset: binding.dataset, revision: binding.revision }
      if (result.ok && sample.operation === 'query') {
        const data = result.data
        origin.data = map({
          items: elements(data.items.map(row)), total: data.total, page: data.page, pagesize: data.pageSize,
          aggregates: map({ bystatus: elements(data.aggregates.byStatus.map(map)),
            byarea: elements(data.aggregates.byArea.map(item => map({ ...item, downtime: item.totalDowntimeMinutes }))) })
        })
      } else if (result.ok) {
        origin.data = row(result.data)
      } else {
        origin.error = map(result.error)
      }
      origin.ok = result.ok ? 1 : 0
      const nativeReply = { ret: 0, errorcodes: [0], returndata: JSON.stringify(map(origin)) }
      mutate?.(nativeReply, origin)
      return nativeReply
    }
  }
  return { sdk, calls }
}

test('传输适配在静态 SDK 替身上校验原生封套和四个返回断言', async () => {
  const observed = []
  for (const [index, sample] of samples.entries()) {
    const runBinding = { ...binding, runId: binding.runId + '-' + index }
    const { sdk, calls } = boundaryStub(sample, undefined, runBinding)
    const transport = createNativeTransport(sdk, runBinding, 1)
    const result = sample.operation === 'detail' ? await transport.detail(sample.id) : await transport.query(sample.request)
    assert.deepEqual(calls, ['SetRunInfo', 'Call'])
    observed.push({ case: sample.key, receipt: result.receipt,
      request: requestFields({ ...sample, requestid: runBinding.runId + '-1' }) })
  }
  assert.equal(verifyObservations(observed).contract_match, true)
  observed[0].receipt.requestid = 'other-benchmark-run'
  assert.throws(() => verifyObservations(observed))
})

test('调试结果单独校验四个暂停返回值，不继承线上 SDK 受理回执', async () => {
  const observations = {}
  for (const sample of samples) {
    const { sdk } = boundaryStub(sample, (_reply, origin) => {
      observations[sample.key] = { ...origin, requestid: sample.requestid }
    })
    const transport = createNativeTransport(sdk, binding, 1)
    if (sample.operation === 'detail') await transport.detail(sample.id)
    else await transport.query(sample.request)
  }
  const scope = { status: 'runtime_observed', restored: true, start_dispatched: true, stop_dispatched: true,
    native_stop_confirmed: true, paused_line: manifest.suite.pause_line, source_sha256: manifest.suite.sha256, observations }
  assert.equal(verifyNativeDebugReceipt(scope).evidence, 'debugger-variables')
  assert.throws(() => verifyNativeDebugReceipt({ ...scope, native_stop_confirmed: false }))
  assert.throws(() => verifyNativeDebugReceipt({ ...scope, restored: false }))
  observations.normal.data.map.total = 480
  assert.throws(() => verifyNativeDebugReceipt(scope))
})

test('临时调试窗口过期时不派发 SDK 连接或业务 Call', async () => {
  const bound = { ...binding, expiresAt: Date.now() - 1 }
  let stub = boundaryStub(samples[0])
  await assert.rejects(createNativeTransport(stub.sdk, bound, 1).query(samples[0].request), /TEMPORARY_RUNTIME_EXPIRED/)
  assert.deepEqual(stub.calls, [])
  const current = { ...binding, expiresAt: Date.now() + 100_000 }
  stub = boundaryStub(samples[0])
  stub.sdk.SetRunInfo = (_, callback) => {
    current.expiresAt = Date.now() - 1
    callback({ ret: 0 })
  }
  await assert.rejects(createNativeTransport(stub.sdk, current, 1).query(samples[0].request), /TEMPORARY_RUNTIME_EXPIRED/)
  assert.deepEqual(stub.calls, [])
})

test('传输适配拒绝未核准绑定、授权上下文失败和串线响应', async () => {
  assert.throws(() => validateBinding({ ...binding, nonproduction: false }, binding.dataset), /BOUNDARY_CONTRACT_UNVERIFIED/)
  let stub = boundaryStub(samples[0])
  stub.sdk.SetRunInfo = (_, callback) => callback(false)
  await assert.rejects(createNativeTransport(stub.sdk, binding, 1).query(samples[0].request), /RUN_CONTEXT_FAILED/)
  assert.equal(stub.calls.includes('Call'), false)
  stub = boundaryStub(samples[0], (reply, origin) => {
    reply.returndata = JSON.stringify(map({ ...origin, requestid: 'unexpected' }))
  })
  await assert.rejects(createNativeTransport(stub.sdk, binding, 1).query(samples[0].request), /CALL_CORRELATION_FAILED/)
  stub = boundaryStub(samples[0], reply => { reply.errorcodes = [-1] })
  await assert.rejects(createNativeTransport(stub.sdk, binding, 1).query(samples[0].request), /CALL_PLATFORM_FAILED/)
})

test('前端发布输入要求提供绑定的源码与启动回执，生成物没有本地接管分支', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'nagi-native-bind-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const compiledSource = new URL('../fixtures/wos-native-workorders/native/candidate/IQueryWorkOrders.txt', import.meta.url)
  const deploymentRecord = join(directory, 'fixture-proof.json')
  const output = join(directory, 'native-page')
  const compile = JSON.stringify({ status: 'compile_passed', compilation_status: 'success',
    source_sha256: manifest.stages.candidate.sha256, network_receipt: 'receipt_confirmed',
    dispatched: true, runtime_executed: false })
  const runtime = JSON.stringify({ status: 'verified-running-nonproduction', source_sha256: manifest.stages.candidate.sha256,
    model_version: 'test-v1', calculation_guid: binding.calculationGuid, app_object: binding.objectName,
    space_time_guid: binding.spaceTime, method: binding.method })
  await writeFile(join(directory, 'compile.json'), compile)
  await writeFile(join(directory, 'runtime.json'), runtime)
  const proof = { status: 'verified-running-nonproduction', source_sha256: manifest.stages.candidate.sha256,
    model_version: 'test-v1', compile_receipt: { path: 'compile.json', sha256: hash(compile) },
    runtime_observation: { path: 'runtime.json', sha256: hash(runtime) }, binding }
  await writeFile(deploymentRecord, JSON.stringify({ ...proof, source_sha256: '0'.repeat(64) }))
  await assert.rejects(prepareNativeDispatch({ deploymentRecord, compiledSource, output }), /DEPLOYMENT_PROOF_UNVERIFIED/)
  await writeFile(deploymentRecord, JSON.stringify(proof))
  await writeFile(join(directory, 'runtime.json'), runtime + '\n')
  await assert.rejects(prepareNativeDispatch({ deploymentRecord, compiledSource, output }), /DEPLOYMENT_PROOF_UNVERIFIED/)
  await writeFile(join(directory, 'runtime.json'), runtime)
  const prepared = await prepareNativeDispatch({ deploymentRecord, compiledSource, output })
  const adapter = await readFile(join(output, 'frontend-sources/DispatchUpdate.js'), 'utf8')
  assert.equal(prepared.status, 'candidate-prepared')
  assert.equal(prepared.receipt.runtime_verified, false)
  assert.match(adapter, /await sdk.Call\(param, input\)/)
  assert.doesNotMatch(adapter, /generateWorkOrders|queryWorkOrders|fetch\(/)
})
