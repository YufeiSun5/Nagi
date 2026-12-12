import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const requireDeps = createRequire(process.env.NAGI_TEST_DEPS
  ? resolve(process.env.NAGI_TEST_DEPS, 'package.json') : import.meta.url)
const { rolldown } = await import(pathToFileURL(requireDeps.resolve('rolldown')).href)
const pageFile = fileURLToPath(new URL('../../src/browser/page.ts', import.meta.url))
const bundle = await rolldown({
  input: 'nagi-input-surface-fixture',
  platform: 'node',
  resolve: { alias: { zod: requireDeps.resolve('zod') } },
  plugins: [{
    name: 'nagi-input-surface-fixture',
    resolveId(id) {
      if (id === 'nagi-input-surface-fixture' || id === 'electron') return '\0' + id
    },
    load(id) {
      if (id === '\0nagi-input-surface-fixture') return 'export { Page } from ' + JSON.stringify(pageFile)
      if (id === '\0electron') return 'export const BaseWindow = {}, View = {}, WebContentsView = {}, nativeImage = {}'
    },
  }],
})
let source
try {
  const { output } = await bundle.generate({ format: 'esm' })
  source = output[0].code
} finally { await bundle.close() }
const { Page } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'))

const windows = { skip: process.platform !== 'win32' }
function fixture({ effect, mounted = false, initiallyVisible = false } = {}) {
  const calls = []
  let opacity = 0.85
  let visible = initiallyVisible
  let destroyed = false
  const presentationView = {}
  const page = {
    ready: true,
    inputSurfaceRevision: -1,
    parkingUsers: 0,
    surfaceRevision: 7,
    rootNavigationRevision: 11,
    privateRevision: 0,
    lastArea: mounted ? {} : null,
    presentationView,
    parking: {
      contentView: { children: mounted ? [] : [presentationView] },
      isVisible: () => visible,
      getOpacity: () => opacity,
      isDestroyed: () => destroyed,
      setOpacity(value) { calls.push('opacity:' + value); opacity = value },
      showInactive() { calls.push('showInactive'); visible = true },
      hide() { calls.push('hide'); visible = false },
    },
    rejectPrivateObservation: Page.prototype.rejectPrivateObservation,
    screenshot: Page.prototype.screenshot,
    withDrawableParking: Page.prototype.withDrawableParking,
    async captureFrame() {
      calls.push('screenshot')
      await effect?.(this, () => { destroyed = true })
    },
  }
  return { page, calls, ensure: () => Page.prototype.ensureInputSurface.call(page) }
}

const warm = ['opacity:0', 'showInactive', 'screenshot', 'hide', 'opacity:0.85']

test('overlapping Windows preview reads keep the host drawable until both finish', windows, async () => {
  const pending = []
  const f = fixture({ effect: () => new Promise(resolve => pending.push(resolve)) })
  const first = f.page.screenshot()
  const next = f.page.screenshot()
  pending[0]()
  await first
  assert.equal(f.page.parking.isVisible(), true)
  pending[1]()
  await next
  assert.deepEqual(f.calls, ['opacity:0', 'showInactive', 'screenshot', 'screenshot', 'hide', 'opacity:0.85'])
})

test('Windows parked pages use one transparent inactive frame, then restore and cache', windows, async () => {
  const f = fixture({ effect: ({ parking }) => {
    assert.equal(parking.isVisible(), true)
    assert.equal(parking.getOpacity(), 0)
  } })
  await f.ensure()
  await f.ensure()
  assert.equal(f.page.inputSurfaceRevision, 7)
  assert.equal(f.page.parking.isVisible(), false)
  assert.deepEqual(f.calls, warm)
})

test('mounted or already-visible pages keep the original screenshot path', async () => {
  for (const state of [{ mounted: true }, { initiallyVisible: true }]) {
    const f = fixture(state)
    await f.ensure()
    await f.ensure()
    assert.equal(f.page.inputSurfaceRevision, 7)
    assert.equal(f.page.parking.isVisible(), Boolean(state.initiallyVisible))
    assert.deepEqual(f.calls, ['screenshot'])
  }
})

test('screenshot failure restores the parking window and keeps input unready', windows, async () => {
  const error = new Error('capture failed')
  const f = fixture({ effect: () => { throw error } })
  await assert.rejects(f.ensure(), caught => caught === error)
  assert.deepEqual(f.calls, warm)
  assert.equal(f.page.inputSurfaceRevision, -1)
  assert.equal(f.page.parking.isVisible(), false)
})

test('navigation, surface and privacy changes invalidate the warmed input', windows, async () => {
  for (const [property, code] of [
    ['rootNavigationRevision', 'input_surface_unavailable'],
    ['surfaceRevision', 'input_surface_unavailable'],
    ['privateRevision', 'private_login_in_progress'],
  ]) {
    const f = fixture({ effect: page => page[property]++ })
    await assert.rejects(f.ensure(), { code })
    assert.deepEqual(f.calls, warm)
    assert.equal(f.page.inputSurfaceRevision, -1)
  }
})

test('a private login cannot show, capture or mark the surface ready', async () => {
  const f = fixture()
  f.page.privateJournal = {}
  await assert.rejects(f.ensure(), { code: 'private_login_in_progress' })
  assert.deepEqual(f.calls, [])
  assert.equal(f.page.inputSurfaceRevision, -1)
})

test('closing during capture does not attempt to restore a destroyed window', windows, async () => {
  const f = fixture({ effect: (page, destroy) => { page.ready = false; destroy() } })
  await assert.rejects(f.ensure(), { code: 'input_surface_unavailable' })
  assert.deepEqual(f.calls, warm.slice(0, 3))
  assert.equal(f.page.inputSurfaceRevision, -1)
})
