import assert from 'node:assert/strict'
import test from 'node:test'
import { SlotError, WriteGate } from '../../src/slots/write-gate.ts'

test('handover drains one dispatched write, rejects during handover, and allows serialized writes in human takeover', async () => {
  const a = new WriteGate()
  const b = new WriteGate()
  let finish!: () => void
  const prior = a.write(() => new Promise<void>((resolve) => { finish = resolve }))
  await assert.rejects(a.write(async () => 0), (error) => error instanceof SlotError && error.code === 'slot_busy')
  a.controller = 'handover'
  let drained = false
  const barrier = a.drain().then(() => { drained = true })
  await assert.rejects(a.write(async () => 0),
    (error) => error instanceof SlotError && error.code === 'control_unavailable')
  assert.equal(await b.write(async () => 7), 7)
  assert.equal(drained, false)
  finish()
  await Promise.all([prior, barrier])
  a.controller = 'human'
  assert.equal(await a.write(async () => 9), 9)
  a.controller = 'codex'
  assert.equal(await a.write(async () => 8), 8)
})

test('a rejected browser operation releases the writer for explicit recovery', async () => {
  const gate = new WriteGate()
  await assert.rejects(gate.write(async () => { throw new Error('disconnected') }), /disconnected/)
  await gate.drain()
  assert.equal(await gate.write(async () => 'next write'), 'next write')
})
