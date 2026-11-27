import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { rolldown } from 'rolldown'
import { ack, authority, guid, id, reply, request, row, unrelated } from '../fixtures/wos-model-directory.mjs'

const input = fileURLToPath(new URL('../../src/sites/wos-model-directory.ts', import.meta.url))
const bundle = await rolldown({ input, platform: 'node', external: /^node:/ })
const { output } = await bundle.generate({ format: 'es' })
await bundle.close()
const { modelDirectoryMatcher, armModelDirectory, inspectModelDirectory, verifyModelDirectory } =
  await import('data:text/javascript;base64,' + Buffer.from(output[0].code).toString('base64'))
const at = '2026-11-22T01:55:00.000Z'
const frame = (sent, packet, seq, requestId = '99.11') => ({ sent, connection: ':' + requestId, opcode: 1,
  diagnostic: { requestId, seq, at }, payload: JSON.stringify(packet) })

test('complete large native directory publishes only exact target fields and unchanged diagnostic pointers', () => {
  const observer = modelDirectoryMatcher(authority)
  observer.accept(frame(true, request(409), 1))
  observer.accept(frame(false, ack(409), 2))
  const packet = frame(false, reply(409, [...unrelated, row(authority.name)]), 7)
  assert.ok(Buffer.byteLength(packet.payload) > 4096)
  assert.ok(!packet.payload.slice(0, 4096).includes(authority.name))
  observer.accept(packet)
  assert.deepEqual(observer.outcome, { status: 'model-directory-observed', provider: 'nagi', group: authority.group,
    groupGuid: authority.groupGuid, target: authority.target, frameId: authority.frame_id, rowCount: 14,
    model: { id, guid, name: authority.name, type: '普通' }, function: 'IQueryModelByGroup',
    connectionId: '99.11', requestId: 409, requestSeq: 1, requestAt: at, ackSeq: 2, ackAt: at,
    resultSeq: 7, resultAt: at, ret: 0, errorcode: '0' })
  assert.doesNotMatch(JSON.stringify(observer.outcome), /unrelated|test-private/)
})

test('absence requires complete matching ACK and directory; foreign requests and replies are ignored', () => {
  const observer = modelDirectoryMatcher(authority)
  for (const [index, change] of [{ group: '' }, { repository: 'wrong' }, { cloud: 2 }, { fn: 'ICreateModel' }].entries()) {
    observer.accept(frame(true, request(409, change), index + 1))
  }
  observer.accept(frame(false, ack(409), 6))
  observer.accept(frame(false, reply(409, []), 7))
  assert.equal(observer.outcome, 'pending')
  observer.accept({ ...frame(true, request(409), 8), diagnostic: undefined })
  observer.accept(frame(false, ack(409), 9))
  observer.accept(frame(false, reply(409, []), 10))
  assert.equal(observer.outcome, 'pending')
  observer.accept(frame(true, request(409), 11))
  observer.accept(frame(false, ack(410), 12))
  observer.accept(frame(false, reply(409, []), 13, 'unrelated'))
  assert.equal(observer.outcome, 'pending')
  observer.accept(frame(false, ack(409), 14))
  const valid = frame(false, reply(409, unrelated), 15)
  observer.accept({ ...valid, payload: valid.payload.slice(0, 4096) })
  assert.equal(observer.outcome, 'pending')
  observer.accept(valid)
  assert.equal(observer.outcome.model, null)
  assert.equal(observer.outcome.rowCount, unrelated.length)
})

test('duplicates, invalid identity and unacknowledged final replies fail closed', () => {
  for (const rows of [[row(authority.name), row(authority.name)],
    [row(authority.name, { id: { uint64Value: '4' } })],
    [row(authority.name, { modelname: { stringValue: 'different' } })], [row('')]]) {
    const observer = modelDirectoryMatcher(authority)
    observer.accept(frame(true, request(409), 1))
    observer.accept(frame(false, ack(409), 2))
    observer.accept(frame(false, reply(409, rows), 3))
    assert.equal(observer.outcome, 'invalid')
  }
  const observer = modelDirectoryMatcher(authority)
  observer.accept(frame(true, request(409), 1))
  observer.accept(frame(true, request(410), 2))
  assert.equal(observer.outcome, 'ambiguous')
  const noAck = modelDirectoryMatcher(authority)
  noAck.accept(frame(true, request(409), 1))
  noAck.accept(frame(false, reply(409, []), 2))
  assert.equal(noAck.outcome, 'invalid')
})

test('wrong native frame and mismatched observer ownership fail closed and navigation drops the capture', async () => {
  const contents = new EventEmitter(), observers = new Set(), origin = 'https://fixture.test'
  let navigation = 1
  const page = { id: authority.page_id, contents,
    observationStamp: () => ({ navigation, privacy: 0, ready: true, url: origin }), dialog: () => null,
    frameList: async () => [{ id: 'root', url: origin }, { id: authority.frame_id, parentId: 'root', url: origin }],
    frameOwnerHit: async () => ({}), evaluateInFrame: async () => ({ x: 1, y: 1 }),
    observeSocketFrames(observer) { observers.add(observer); return () => observers.delete(observer) } }
  await verifyModelDirectory(page, authority, origin)
  await assert.rejects(verifyModelDirectory(page, { ...authority, frame_id: 'different' }, origin), { code: 'model_directory_document_changed' })
  const ticket = armModelDirectory(page, 'owner', authority)
  assert.throws(() => inspectModelDirectory(page, 'other', ticket.capture_id, true), { code: 'model_directory_ticket_mismatch' })
  assert.equal(observers.size, 1)
  navigation++
  assert.equal(inspectModelDirectory(page, 'owner', ticket.capture_id, false), undefined)
  assert.equal(observers.size, 0)
  armModelDirectory(page, 'owner', authority)
  contents.emit('destroyed')
  assert.equal(observers.size, 0)
})
