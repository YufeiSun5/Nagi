import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import electron from 'electron'
import { rolldown } from 'rolldown'
import { startFixture } from './fixture.mjs'

const repo = fileURLToPath(new URL('../../', import.meta.url))
const directory = await mkdtemp(join(tmpdir(), 'nagi-wos-takeover-'))
const site = await startFixture()
let child
try {
  const entry = join(directory, 'bootstrap.mjs'), binary = join(directory, 'fixture.cjs')
  await symlink(join(repo, 'node_modules'), join(directory, 'node_modules'), 'dir')
  await writeFile(entry, `
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { app, BaseWindow } from 'electron'
import { Slots } from ${JSON.stringify(join(repo, 'src/slots/service.ts'))}
import { Profiles } from ${JSON.stringify(join(repo, 'src/slots/profiles.ts'))}
import { Harness } from ${JSON.stringify(join(repo, 'src/browser/harness.ts'))}
import { WosConfigAccessError, WosConfigReader } from ${JSON.stringify(join(repo, 'src/sites/wos-config-access.ts'))}

const [directory, origin] = process.argv.slice(-2)
app.setName('NagiWosTakeoverFixture')
app.setPath('userData', directory)
app.setPath('sessionData', directory)
app.dock?.hide()

async function run() {
  await app.whenReady()
  const lease = 'fixture-lease'
  const area = { x: 0, y: 0, width: 900, height: 650 }
  const host = () => new BaseWindow({ width: area.width, height: area.height,
    show: false, focusable: false, skipTaskbar: true })
  const wosDesk = host(), personalDesk = host()
  const profiles = new Profiles(join(directory, 'profiles.json'))
  await profiles.load()
  const harness = new Harness()
  await harness.listen()
  const slots = new Slots(profiles, wosDesk, () => {}, harness, origin)
  const blocked = Promise.withResolvers(), readStarted = Promise.withResolvers()
  let access = 'available', identity = 'verified'
  const reader = new WosConfigReader(async () => {
    if (access === 'waiting') {
      readStarted.resolve()
      await blocked.promise
    }
    if (access === 'permission_required') throw new WosConfigAccessError('permission_required')
    return 'fixture configuration'
  })
  reader.watch(state => slots.setWosConfigAccess(state))
  let pending
  try {
    const wos = await slots.start({ profile_id: 'WOS fixture', platform: 'wos', ephemeral: true, url: origin + '/?wos' })
    const personal = await slots.startPersonal(origin + '/?personal')
    const wosPage = slots.page(wos.slot_id, wos.pages[0].page_id)
    const personalPage = slots.page(personal.slot_id, personal.pages[0].page_id)
    for (let i = 0; i < 60 && (!wosPage.ready || !personalPage.ready); i++) await delay(50)
    assert.ok(wosPage.ready && personalPage.ready)
    const assignment = { slotId: wos.slot_id, pageId: wosPage.id, origin, username: 'fixture-user',
      account: 'fixture-account', lease, knownUsernames: ['fixture-user'] }
    slots.watchWosAssignments({
      read: async () => { await reader.read(join(directory, 'private-config')); return [assignment] },
      verify: async (page, candidate) => {
        assert.equal(page, wosPage)
        assert.equal(candidate.lease, lease)
        return { status: identity }
      }
    })
    const view = id => slots.snapshot().slots.find(slot => slot.slot_id === id)
    assert.equal(await slots.verifyAssignedWosIdentity(wos.slot_id, wosPage, lease), 'verified')
    assert.equal(view(wos.slot_id).account_verified, true)
    await assert.rejects(slots.requireWosAccount(wos.slot_id, wosPage.id, assignment.account, true),
      { code: 'wos_write_authorization_required' })

    access = 'waiting'
    pending = assert.rejects(slots.takeover(wos.slot_id, wosPage.id, area, wosDesk), { code: 'wos_config_access_pending' })
    void pending.catch(() => undefined)
    await readStarted.promise
    assert.equal(view(wos.slot_id).controller, 'handover')
    await slots.takeover(personal.slot_id, personalPage.id, area, personalDesk)
    assert.equal(slots.snapshot(true, personalDesk).takeover?.page_id, personalPage.id)
    assert.equal(view(personal.slot_id).controller, 'human')
    await pending
    assert.equal(slots.snapshot().wos_config_access, 'waiting')
    assert.equal(view(wos.slot_id).controller, 'codex')
    assert.equal(view(wos.slot_id).account_verified, false)
    assert.equal(slots.snapshot(true, wosDesk).takeover, null)
    await assert.rejects(slots.verifyAssignedWosIdentity(wos.slot_id, wosPage, lease), { code: 'wos_config_access_pending' })
    console.log('PASS personal takeover in a second real window while WOS configuration is pending')

    blocked.resolve()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(slots.snapshot().wos_config_access, undefined)
    assert.equal(slots.snapshot(true, wosDesk).takeover, null)
    access = 'permission_required'
    await assert.rejects(slots.takeover(wos.slot_id, wosPage.id, area, wosDesk), { code: 'wos_config_access_denied' })
    assert.equal(slots.snapshot().wos_config_access, 'permission_required')
    assert.equal(view(wos.slot_id).account_verified, false)
    await slots.release(personalDesk)
    await slots.takeover(personal.slot_id, personalPage.id, area, personalDesk)
    assert.equal(view(personal.slot_id).controller, 'human')

    identity = 'mismatch'
    access = 'available'
    await slots.takeover(wos.slot_id, wosPage.id, area, wosDesk)
    assert.equal(slots.snapshot(true, wosDesk).takeover?.page_id, wosPage.id)
    await slots.release(wosDesk)
    assert.equal(view(wos.slot_id).wos_identity_status, 'mismatch')
    assert.equal(view(wos.slot_id).account_verified, false)
    await assert.rejects(slots.requireWosAccount(wos.slot_id, wosPage.id, assignment.account), { code: 'account_not_verified' })
    console.log('PASS WOS denial and identity gate still apply after release; personal control stays active')
  } finally {
    blocked.resolve()
    await pending?.catch(() => undefined)
    await slots.shutdown()
    await harness.close()
  }
}
run().then(() => app.exit(0), error => { console.error(error); app.exit(1) })
`)
  const bundle = await rolldown({ input: entry, platform: 'node', external: id => /^(electron$|node:|zod(?:\/|$)|ws$)/.test(id) })
  try { await bundle.write({ file: binary, format: 'cjs' }) } finally { await bundle.close() }
  child = spawn(electron, [binary, '--background', directory, site.origin], { stdio: 'inherit', signal: AbortSignal.timeout(15_000) })
  const [code, signal] = await once(child, 'exit')
  assert.equal(signal, null)
  assert.equal(code, 0)
} finally {
  if (child?.exitCode === null && child?.signalCode === null) child.kill('SIGTERM')
  site.close()
  await rm(directory, { recursive: true, force: true })
}
