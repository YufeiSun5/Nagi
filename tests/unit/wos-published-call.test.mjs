import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { rolldown } from 'rolldown'

const input = fileURLToPath(new URL('../../src/sites/wos-published-call.ts', import.meta.url))
const bundle = await rolldown({ input, platform: 'node', external: /^node:/ })
const { output } = await bundle.generate({ format: 'es' })
await bundle.close()
const { publishedCallMatcher, armPublishedCall, inspectPublishedCall, publishedCallAction, publishedCallAuthority,
  bluePublishedCallAuthority, completeBluePublishedCall } =
  await import('data:text/javascript;base64,' + Buffer.from(output[0].code).toString('base64'))

const uuid = i => `1a000000-0000-4000-8000-${String(i).padStart(12, '0')}`
const runtime = { name: 'WorkOrders@Isolated', id: '5911255985900487876', guid: uuid(1), cloudId: 1, areaId: 0,
  spacetimeGuid: uuid(2), repositoryGuid: uuid(3), modelGuid: uuid(4), copyGuid: uuid(5), modelVersion: 8, observedAt: 1 }
const authority = { release_sha256: 'a'.repeat(64), opener_page_id: uuid(6), preview_page_id: uuid(7), document_id: 'child-frame',
  page_name: 'Fixture', file_id: '1441151880758560191', file_guid: uuid(8), runtime,
  methods: { IQueryWorkOrders: ['page','pagesize','status'] } }
const arm = { action: 'arm', method: 'IQueryWorkOrders', request: { page: 1, pagesize: 10, status: 'OPEN' },
  source_fu_id: '6192730962611149387' }
const typed = item => typeof item === 'string' ? { stringValue: item } : { int32Value: item }
const map = row => ({ keyValueList: Object.entries(row).map(([key, value]) => ({ key, value })) })
const text = 'fixture-row-'.repeat(35)
const content = JSON.stringify({ map: { requestid: 'maintenance-1700123-1', ok: true, code: 'OK', data: { map: {
  page: 1, pagesize: 10, total: 11, rows: { elementType: '@stringVarMap', elements: Array.from({ length: 10 }, (_, index) =>
    ({ map: { recordId: String(288230376151775441n + BigInt(index)), title: text, orderNo: `MX-00${index}` } })) }
} } } })
const dto = { ...arm.request, requestid: 'maintenance-1700123-1', spacetimeguid: runtime.spacetimeGuid }
const sent = { header: { commandID: 28944, requestID: 401, srcFuID: arm.source_fu_id, clientNumber: 'should-not-be-emitted' },
  data: { param: map({ type: typed(21001), cloudid: typed(1), areaid: typed(0) }), input: map({
    identifiertype: typed(2), name: typed(runtime.name), funcname: typed(arm.method), appspacetimeguid: typed(runtime.spacetimeGuid),
    inherit: { stringValue: 'should-not-be-emitted' }, params: { valueArrayValue: { values: [
      { stringDictionaryValue: map(Object.fromEntries(Object.entries(dto).map(([key, value]) => [key, typed(value)]))) }
    ] } }
  }) } }
const errors = (...int32Array) => ({ int32ArrayValue: { int32Array } })
const ack = { header: { commandID: 28944, requestID: 401, packetType: 2 }, data: { output: map({ ret: typed(0), errorcodes: errors() }) } }
const reply = (body = content) => ({ header: { commandID: 28945, packetType: 3, requestID: 401 }, data: { input: map({
  ret: typed(0), errorcodes: errors(0), returndata: typed(body), taskid: typed('should-not-be-emitted')
}) } })
const frame = (sent, packet, connection = 'preview:94.17') => ({ sent, connection, opcode: 1, payload: JSON.stringify(packet) })

const sourceFile = { path: 'assets/script-source/frontend/P01/Query.txt', sha256: '1'.repeat(64) }
const packageEvidence = { path: 'snapshots/blue-package.json', sha256: '2'.repeat(64) }
const { opener_page_id, preview_page_id, ...common } = authority
const bluePermit = bluePublishedCallAuthority.parse({ ...common, desktop_page_id: opener_page_id,
  blue_runtime: { client: { resource: 'config-client:test', id: '33', guid: uuid(20), name: 'Test Blue' },
    leaf: { id: '44', guid: uuid(21) }, screen: { id: 'P01', name: authority.page_name, source_file_id: authority.file_id,
      source_file_guid: authority.file_guid, registered_source_version: 3 } },
  blue_release: { client_package_version: 4, deployment: { package_evidence: packageEvidence,
    client_cold_evidence: { ...packageEvidence, path: 'snapshots/client-cold.json' }, release_plan_sha256: '3'.repeat(64) },
    source: { page_version_evidence: { ...packageEvidence, path: 'snapshots/page-version.json' }, files: [sourceFile],
      sha256: [sourceFile.sha256], app_resource: { guid: uuid(22), version: 7 } } }
})
const mount = { mountId: '5'.repeat(64), desktopFrameId: 'desktop', publicShellFrameId: 'public',
  sourceFuId: arm.source_fu_id, appResource: bluePermit.blue_release.source.app_resource, sourceSha256: [sourceFile.sha256] }
const leaseBinding = { session: 'slot3', slotId: uuid(23), pageId: opener_page_id, generation: 2, sha256: '6'.repeat(64) }

function pageWithCapture() {
  const contents = new EventEmitter(), observers = new Set()
  return { contents, observers, observationStamp: () => ({ navigation: 1, privacy: 0, ready: true, url: 'https://fixture.test' }),
    observeSocketFrames(observer) { observers.add(observer); return () => observers.delete(observer) },
    emit(wire) { for (const observer of observers) observer(wire) } }
}

test('complete native 28945 preserves a result larger than the public 4K diagnostic limit without retaining credentials', () => {
  const watcher = publishedCallMatcher(authority, arm, () => 17)
  watcher.accept(frame(true, sent))
  watcher.accept(frame(false, ack))
  assert.equal(watcher.outcome, 'pending')
  watcher.accept(frame(false, reply(), 'unrelated:94.17'))
  assert.equal(watcher.outcome, 'pending')
  assert.ok(Buffer.byteLength(frame(false, reply()).payload) > 4096)
  watcher.accept(frame(false, reply()))
  const result = watcher.outcome
  assert.equal(result.status, 'native-call-observed')
  assert.equal(result.scope.page.fileGuid, authority.file_guid)
  assert.equal(result.scope.page.sourceFuId, arm.source_fu_id)
  assert.equal(result.request.packet.header.packetType, undefined)
  assert.equal(result.notification.packet.data.input.keyValueList.find(item => item.key === 'returndata').value.stringValue, content)
  assert.equal(JSON.stringify(result).includes('should-not-be-emitted'), false)
})

test('cross-spacetime reads keep the published app route and the table query target distinct', () => {
  const dataLeaf = uuid(21)
  const watch = (appLeaf, queryLeaf) => {
    const packet = structuredClone(sent)
    const input = packet.data.input.keyValueList
    input.find(item => item.key === 'appspacetimeguid').value = typed(appLeaf)
    const request = input.find(item => item.key === 'params').value.valueArrayValue.values[0].stringDictionaryValue.keyValueList
    request.find(item => item.key === 'spacetimeguid').value = typed(queryLeaf)
    const watcher = publishedCallMatcher({ ...authority, data_spacetime_guid: dataLeaf }, arm)
    watcher.accept(frame(true, packet))
    watcher.accept(frame(false, ack))
    watcher.accept(frame(false, reply()))
    return watcher.outcome
  }
  assert.equal(watch(runtime.spacetimeGuid, dataLeaf).status, 'native-call-observed')
  assert.equal(watch(runtime.spacetimeGuid, runtime.spacetimeGuid), 'pending')
  assert.equal(watch(dataLeaf, dataLeaf), 'pending')
})

test('wrong method, business correlation, oversized output or duplicate dispatch cannot be accepted', () => {
  assert.throws(() => publishedCallMatcher(authority, { ...arm, method: 'IWriteWorkOrders' }), /published method/)
  assert.throws(() => publishedCallMatcher(authority, { ...arm, request: { secret: 'no' } }), /published method/)
  const watcher = publishedCallMatcher(authority, arm)
  watcher.accept(frame(true, { ...sent, header: { ...sent.header, srcFuID: '987654321234567890' } }))
  watcher.accept(frame(false, ack))
  watcher.accept(frame(false, reply()))
  assert.equal(watcher.outcome, 'pending')
  watcher.accept(frame(true, sent))
  watcher.accept(frame(false, ack))
  watcher.accept(frame(false, reply(content.replace('maintenance-1700123-1', 'maintenance-1700123-2'))))
  watcher.accept(frame(false, reply(content + ' '.repeat(97 * 1024))))
  assert.equal(watcher.outcome, 'pending')
  watcher.accept(frame(true, sent))
  assert.equal(watcher.outcome, 'ambiguous')
})

function formalPacket(name, fields) {
  const packet = structuredClone(sent)
  const input = packet.data.input.keyValueList
  input.find(item => item.key === 'funcname').value = typed(name)
  input.find(item => item.key === 'params').value.valueArrayValue.values[0].stringDictionaryValue =
    map({ requestid: typed(dto.requestid), spacetimeguid: typed(dto.spacetimeguid), ...fields })
  return packet
}

function runFormal(name, fields, request, packet, body = content) {
  const permit = publishedCallAuthority.parse({ ...authority, methods: { [name]: fields } })
  const action = publishedCallAction.parse({ ...arm, method: name, request })
  const watcher = publishedCallMatcher(permit, action, () => 17)
  for (const wire of [frame(true, formalPacket(name, packet)), frame(false, ack), frame(false, reply(body))]) watcher.accept(wire)
  return watcher.outcome
}

test('正式合同允许完整18字段，测量值必须是原生 double，输出只保留证据摘要', () => {
  const textFields = Object.fromEntries(Array.from({length: 16}, (_, index) => [`filter${index}`, 'string']))
  const policy = { page: 'int32', minmeasurement: 'double', ...textFields }
  const values = Object.fromEntries(Object.keys(textFields).map(key => [key, 'private-filter-value']))
  const request = { page: 1, minmeasurement: 7, ...values }
  const packet = { page: typed(1), minmeasurement: { doubleValue: 7 }, ...Object.fromEntries(
    Object.entries(values).map(([key, value]) => [key, typed(value)])) }
  assert.equal(Object.keys(request).length, 18)
  assert.equal(publishedCallAuthority.safeParse({ ...authority, methods: { Query: Object.keys(policy) } }).success, false)
  assert.equal(publishedCallAuthority.safeParse({ ...authority, methods: { Query: {...policy, extra: 'string'} } }).success, false)
  const result = runFormal('Query', policy, request, packet)
  assert.equal(result.status, 'native-call-observed')
  assert.equal(result.evidence.releaseSha256, authority.release_sha256)
  assert.deepEqual(result.evidence.request.fields, policy)
  assert.match(result.evidence.request.sha256, /^[a-f0-9]{64}$/)
  assert.deepEqual(result.evidence.result, { ok: true, code: 'OK', sha256: createHash('sha256').update(content).digest('hex') })
  assert.doesNotMatch(JSON.stringify(result), /private-filter-value|fixture-row-|should-not-be-emitted|returndata/)
  assert.equal(runFormal('Query', policy, request, { ...packet, minmeasurement: typed(7) }), 'pending')
  assert.equal(runFormal('Query', policy, request, { ...packet, minmeasurement: { doubleValue: 7, int32Value: 7 } }), 'pending')
  assert.equal(runFormal('Query', policy, request, { ...packet, extra: typed('wrong field') }), 'pending')
  assert.throws(() => publishedCallMatcher(authority, {...arm, request: { page: 7.5 }}), /published method/)
})

test('正式写调用严格核对字符串ID数组、原生数值数组及顺序', () => {
  const id = '18446744073709551615'
  const policy = { ids: 'decimal-id-array', retests: 'number-array' }
  const request = { ids: [id], retests: [1, 2.625] }
  const packet = { ids: { stringArrayValue: { stringArray: [id] } },
    retests: { doubleArrayValue: { doubleArray: [1, 2.625] } } }
  const result = runFormal('Resolve', policy, request, packet)
  assert.equal(result.status, 'native-call-observed')
  assert.doesNotMatch(JSON.stringify(result), new RegExp(`${id}|2\\.625`))
  assert.equal(runFormal('Resolve', policy, request, { ...packet, ids: { uint64ArrayValue: { uint64Array: [id] } } }), 'pending')
  assert.equal(runFormal('Resolve', policy, request, { ...packet, ids: { stringArrayValue: { stringArray: [Number(id)] } } }), 'pending')
  assert.equal(runFormal('Resolve', policy, request, { ...packet, retests: { doubleArrayValue: { doubleArray: [2.625, 1] } } }), 'pending')
  assert.equal(runFormal('Resolve', policy, request, { ...packet, retests: { doubleArrayValue: { doubleArray: [1, '2.625'] } } }), 'pending')
  assert.equal(runFormal('Resolve', policy, request, { ...packet, retests: { valueArrayValue: {
    values: [{ int32Value: 1 }, { doubleValue: 2.625 }] } } }).status, 'native-call-observed')
  const ints = { ids: [id], retests: [1, 2] }
  assert.equal(runFormal('Resolve', policy, ints, { ...packet, retests: { int32ArrayValue: { int32Array: [1, 2] } } }).status,
    'native-call-observed')
  assert.throws(() => runFormal('Resolve', policy, { ...request, ids: ['18446744073709551616'] }, packet), /published method/)
  assert.throws(() => runFormal('Resolve', policy, { ...request, retests: ['2.625'] }, packet), /published method/)
})

test('cancel and document navigation discard the capture and detach the page observer', () => {
  const contents = new EventEmitter(), observers = new Set()
  let navigation = 1
  const page = { contents, observationStamp: () => ({ navigation, privacy: 0, ready: true, url: 'https://fixture.test' }),
    observeSocketFrames(observer) { observers.add(observer); return () => observers.delete(observer) } }
  const ticket = armPublishedCall(page, 'owner', authority, arm)
  assert.equal(observers.size, 1)
  assert.equal(inspectPublishedCall(page, 'different-owner', ticket.capture_id, true), undefined)
  assert.equal(observers.size, 1)
  inspectPublishedCall(page, 'owner', ticket.capture_id, true)
  assert.equal(observers.size, 0)
  const fresh = armPublishedCall(page, 'owner', authority, arm)
  navigation++
  assert.equal(inspectPublishedCall(page, 'owner', fresh.capture_id, false), undefined)
  assert.equal(observers.size, 0)
  armPublishedCall(page, 'owner', authority, arm)
  contents.emit('destroyed')
  assert.equal(observers.size, 0)
})

test('blue capture pins the natural dispatch to the mounted FU and preserves deployment and source references', () => {
  const page = pageWithCapture()
  assert.throws(() => armPublishedCall(page, 'blue-owner', bluePermit, { ...arm, source_fu_id: '31' }, mount),
    { code: 'published_call_source_fu_mismatch' })
  const { source_fu_id, ...request } = arm
  const ticket = armPublishedCall(page, 'blue-owner', bluePermit, request, mount)
  page.emit(frame(true, { ...sent, header: { ...sent.header, srcFuID: '31' } }))
  page.emit(frame(false, ack))
  page.emit(frame(false, reply()))
  assert.equal(inspectPublishedCall(page, 'blue-owner', ticket.capture_id, false).matcher.outcome, 'pending')
  page.emit(frame(true, sent))
  page.emit(frame(false, ack))
  page.emit(frame(false, reply(JSON.stringify({ requestid: dto.requestid, ok: true, code: 'OK', data: 'not an object' }))))
  assert.equal(inspectPublishedCall(page, 'blue-owner', ticket.capture_id, false).matcher.outcome, 'pending')
  page.emit(frame(false, reply()))
  assert.deepEqual(completeBluePublishedCall(page, 'different lease', ticket.capture_id, bluePermit, mount, leaseBinding),
    { status: 'closed' })
  const completed = completeBluePublishedCall(page, 'blue-owner', ticket.capture_id, bluePermit, mount, leaseBinding)
  assert.equal(completed.scope.surface, 'deployed-desktop-client')
  assert.equal(completed.scope.page.sourceFuId, mount.sourceFuId)
  assert.equal(completed.scope.runtime.modelVersion, runtime.modelVersion)
  const provenance = completed.scope.blueClient
  assert.deepEqual(provenance.deployment.packageEvidence, packageEvidence)
  assert.deepEqual(provenance.source.files, [sourceFile])
  assert.deepEqual(provenance.source.sha256, mount.sourceSha256)
  assert.deepEqual(provenance.desktopOpen, { status: 'already-selected', observedOpen: false })
  assert.deepEqual(provenance.leaseBinding, leaseBinding)
  assert.equal(provenance.observation.armedAt, ticket.armed_at)
  assert.ok(ticket.armed_at <= completed.request.observedAt && completed.notification.observedAt <= provenance.observation.takenAt)
  assert.equal(page.observers.size, 0)
})

test('blue terminal result is discarded after a remount or a release change', () => {
  for (const [checked, current] of [[bluePermit, { ...mount, mountId: '7'.repeat(64) }],
    [{ ...bluePermit, release_sha256: '8'.repeat(64) }, mount]]) {
    const page = pageWithCapture()
    const ticket = armPublishedCall(page, 'blue-owner', bluePermit, arm, mount)
    for (const wire of [frame(true, sent), frame(false, ack), frame(false, reply())]) page.emit(wire)
    assert.throws(() => completeBluePublishedCall(page, 'blue-owner', ticket.capture_id, checked, current, leaseBinding),
      { code: 'published_call_blue_mount_changed' })
    assert.equal(page.observers.size, 0)
  }
})
