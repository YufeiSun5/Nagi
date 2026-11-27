import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { rolldown } from 'rolldown'

const input = fileURLToPath(new URL('../../src/slots/service.ts', import.meta.url))
const bundle = await rolldown({ input, platform: 'node', external: /^node:/, plugins: [{
  name: 'slot-test-doubles',
  resolveId(id) {
    if (id === 'electron' || id === '../browser/page') return '\0' + id
  },
  load(id) {
    if (id === '\0electron') return 'export const session = globalThis[Symbol.for("nagi.occupancy-test")].session'
    if (id === '\0../browser/page') return 'export const Page = globalThis[Symbol.for("nagi.occupancy-test")].Page'
  }
}] })
const { output } = await bundle.generate({ format: 'es' })
await bundle.close()

const origin = 'https://occupancy.invalid'
const sample = (account, username) => ({ account, username })
const first = sample('seatA', 'fixture-actual-user-A')
const sameUser = sample('seatAlias', first.username)
const second = sample('seatB', 'fixture-actual-user-B')
const runtime = { sessions: new Map(), nextBrowserSession: {} }

class Contents extends EventEmitter {
  constructor(session) { super(); this.session = session; this.debugger = new EventEmitter() }
  getURL() { return this.url }
  isDestroyed() { return this.destroyed === true }
  finish() { this.destroyed = true; this.emit('destroyed') }
}

let pageId = 0
class Page {
  constructor(session, openerId, _viewport, _journal, open, _changed, close, guest) {
    this.id = 'page-' + ++pageId
    this.openerId = openerId
    this.contents = guest ?? new Contents(session)
    this.open = () => open(this, new Contents(session))
    this.closed = close
    this.rootNavigationRevision = 0
    this.ready = false
  }
  async navigate(url) { this.contents.url = url; this.ready = true }
  state() { return { ready: this.ready, opener_id: this.openerId, page_id: this.id } }
  verifiedViewport() { return { width: 1920, height: 1080, dpr: 1, scale: 1 } }
  close() {
    if (this.closing) return
    this.closing = true
    this.ready = false
    this.closed(this)
    if (!this.contents.holdDestruction) this.contents.finish()
  }
}

globalThis[Symbol.for('nagi.occupancy-test')] = {
  Page,
  session: { fromPartition(partition) {
    const options = runtime.nextBrowserSession
    runtime.nextBrowserSession = {}
    if (!runtime.sessions.has(partition)) runtime.sessions.set(partition, {
      setPermissionCheckHandler() {}, setPermissionRequestHandler() {},
      async setProxy() { await options.setProxy?.() }, async clearData() { await options.clearData?.() }
    })
    return runtime.sessions.get(partition)
  } }
}
const { Slots } = await import('data:text/javascript;base64,' + Buffer.from(output[0].code).toString('base64'))
const fixture = () => new Slots({ get: () => undefined, list: () => [] }, null, () => {}, { prepare: () => {} })
const start = (slots, profile_id, candidates = [first], endpoint = origin) =>
  slots.start({ profile_id, platform: 'wos', url: `${endpoint}/root`, ephemeral: true }, { origin: endpoint, candidates })
const rootPage = (slots, slot) => slots.page(slot.slot_id, slot.pages[0].page_id)

test('同进程的并发启动原子占用实际用户名，未认证也挡住同账号别名', async () => {
  const slots = fixture()
  const [left, right] = await Promise.all([start(slots, 'left'), start(slots, 'right', [sameUser, second])])
  assert.equal(left.wos_account, first.account)
  assert.equal(right.wos_account, second.account)
  await assert.rejects(start(slots, 'taken', [sameUser]), { code: 'wos_no_available_account' })
  const observed = await slots.inspectWosSeat(left.slot_id, left.pages[0].page_id, origin)
  assert.equal(observed.wos_account, first.account)
  const exposed = JSON.stringify([left, right, observed, slots.snapshot(false)])
  assert.ok(!exposed.includes(first.username) && !exposed.includes(second.username))
  assert.equal(slots.snapshot(false).slots[0].account_verified, false)
  const anotherOrigin = await start(slots, 'separate', [sameUser], 'https://another-occupancy.invalid')
  assert.equal(anotherOrigin.wos_account, sameUser.account)
})

test('关闭根页和最后渲染进程都未释放账号，直到所有页销毁且隔离存储清理完成', async () => {
  const slots = fixture()
  let clearStorage
  runtime.nextBrowserSession = { clearData: () => new Promise(resolve => { clearStorage = resolve }) }
  const seat = await start(slots, 'old')
  const root = rootPage(slots, seat)
  const popup = root.open()
  root.close()
  await assert.rejects(start(slots, 'root-closed'), { code: 'wos_no_available_account' })
  popup.contents.holdDestruction = true
  const stopping = slots.stop(seat.slot_id)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(popup.closing, true)
  await assert.rejects(start(slots, 'pending-browser-close'), { code: 'wos_no_available_account' })
  popup.contents.finish()
  await assert.rejects(start(slots, 'pending-store-clear'), { code: 'wos_no_available_account' })
  clearStorage()
  await stopping
  const next = await start(slots, 'new', [sameUser])
  assert.equal(next.wos_account, sameUser.account)
})

test('更换根页时保留席位占用，浏览器接收的身份证明必须对应已选账号', async () => {
  const slots = fixture()
  const seat = await start(slots, 'reconnecting')
  const original = rootPage(slots, seat)
  original.ready = false
  const recovered = await slots.recoverRoot(seat.slot_id, original.id)
  await assert.rejects(start(slots, 'recovered-elsewhere', [sameUser]), { code: 'wos_no_available_account' })
  const current = slots.page(seat.slot_id, recovered.page_id)
  const proof = { page: current, revision: current.rootNavigationRevision, account: first.account, verify: async () => true }
  assert.throws(() => slots.recordWosIdentity(seat.slot_id, { ...proof, username: second.username }), { code: 'account_not_verified' })
  slots.recordWosIdentity(seat.slot_id, { ...proof, username: first.username })
  assert.equal(slots.snapshot(false).slots[0].account_verified, true)
  assert.equal(slots.snapshot(false).slots[0].actual_account, null)
  await slots.stop(seat.slot_id)
})

test('启动失败会回收占用，清理失败时保留占用直至显式完成关闭', async () => {
  const slots = fixture()
  runtime.nextBrowserSession = { setProxy: () => { throw new Error('fixture_proxy_failure') } }
  await assert.rejects(start(slots, 'failed-start'), /fixture_proxy_failure/)
  let cleans = 0
  runtime.nextBrowserSession = { clearData: () => { if (++cleans === 1) throw new Error('fixture_cleanup_failure') } }
  const seat = await start(slots, 'cleanup-failure')
  await assert.rejects(slots.stop(seat.slot_id), { code: 'wos_seat_cleanup_failed' })
  await assert.rejects(start(slots, 'still-occupied'), { code: 'wos_no_available_account' })
  await slots.stop(seat.slot_id)
  assert.equal((await start(slots, 'cleaned')).wos_account, first.account)
})
