import assert from 'node:assert/strict'
import { test } from 'node:test'
import { deflateSync } from 'node:zlib'
import { sdkCompileSocketMatcher } from '../../src/sites/wos-sdk-compile.ts'

const modelId = '1441151880758560189'
const fields = (values: Record<string, unknown>) => ({ keyValueList: Object.entries(values).map(([key, value]) => ({ key, value })) })
const request = (id = modelId, objectType = 1005) => ({ header: { commandID: 769, requestID: '421' }, data: {
  param: fields({ type: { int32Value: 1062 } }), input: fields({ taskKind: { int32Value: 6 }, configs: {
    stringDictionaryArrayValue: { keyValueList: [fields({ objectType: { int32Value: objectType }, identifierType: { int32Value: 1 }, id: { uint64Value: id },
      version: { int32Value: 0 }, functionnames: { stringArrayValue: { stringArray: [] } } })] }
  } })
} })
const codes = { int32ArrayValue: { int32Array: [0] } }
const accepted = { header: { packetType: 2, commandID: 769, requestID: '421' }, data: {
  output: fields({ ret: { int32Value: 0 }, errorcodes: codes })
} }
const complete = { header: { packetType: 3, commandID: 770, requestID: '421' }, data: { callback: fields({
  taskid: { uint64Value: '1441151880758560200' }, errorcodes: codes, returninfo: { stringDictionaryArrayValue: { keyValueList: [] } }
}) } }
const frame = (sent: boolean, packet: unknown, connection = 'scope/socket', compressed = false) => ({ connection, sent,
  opcode: compressed ? 2 : 1, payload: compressed ? deflateSync(JSON.stringify(packet)).toString('base64') : JSON.stringify(packet) })

test('SDK compile waits for the exact model, connection, and terminal task response in addition to its ACK', () => {
  const matcher = sdkCompileSocketMatcher(modelId, '0')
  matcher.accept(frame(true, request('1441151880758560190')))
  matcher.accept(frame(true, request(modelId, 2006)))
  assert.equal(matcher.count, 0)
  matcher.accept(frame(true, request(), 'scope/socket', true))
  assert.equal(matcher.count, 1)
  matcher.accept(frame(false, accepted))
  assert.equal(matcher.status, undefined)
  matcher.accept(frame(false, complete, 'another/socket'))
  assert.equal(matcher.status, undefined)
  matcher.accept(frame(false, { ...complete, header: { ...complete.header, commandID: 769 } }))
  assert.equal(matcher.status, undefined)
  matcher.accept(frame(false, complete))
  assert.equal(matcher.status, 'receipt_confirmed')
})

test('SDK compile rejects ambiguity and failed ACKs, and permits matched out-of-order notifications', () => {
  const matcher = sdkCompileSocketMatcher(modelId, '0')
  matcher.accept(frame(true, request()))
  matcher.accept(frame(false, complete))
  assert.equal(matcher.status, undefined)
  matcher.accept(frame(false, accepted))
  assert.equal(matcher.status, 'receipt_confirmed')
  matcher.accept(frame(true, request()))
  assert.equal(matcher.status, 'ambiguous_receipt')
  const failed = sdkCompileSocketMatcher(modelId, '0')
  failed.accept(frame(true, request()))
  failed.accept(frame(false, { ...accepted, data: { output: fields({ ret: { int32Value: -1 }, errorcodes: codes }) } }))
  assert.equal(failed.status, 'failed')
})
