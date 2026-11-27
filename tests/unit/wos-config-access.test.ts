import assert from 'node:assert/strict'
import { chmod, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import test from 'node:test'
import { WosConfigAccessError, WosConfigReader, wosConfigReader } from '../../src/sites/wos-config-access.ts'
import { WriteGate } from '../../src/slots/write-gate.ts'

const expectWaiting = (error: unknown) => error instanceof WosConfigAccessError &&
  error.code === 'wos_config_access_pending' && error.state === 'waiting' && !error.message.includes('/private/')

test('WOS 配置系统等待期间，底层只读取一次且席位门闩按时释放，迟到结果不触发平台动作', async () => {
  const pending = Promise.withResolvers<string>()
  const filename = '/private/wos-fixture/assignment.ini'
  const opens: string[] = []
  const states: (string | undefined)[] = []
  const reader = new WosConfigReader((path) => {
    opens.push(path)
    return opens.length === 1 ? pending.promise : Promise.resolve('new-read')
  }, 75)
  reader.watch(state => states.push(state))
  const a = new WriteGate()
  const b = new WriteGate()
  let submitted = false
  const blocked = a.write(async () => {
    await reader.read(filename)
    submitted = true
  })
  const checked = assert.rejects(blocked, expectWaiting)
  await setImmediate()
  const first = reader.read(filename)
  assert.equal(reader.read(filename), first)
  const repeated = Array.from({length: 20}, () => assert.rejects(reader.read(filename), expectWaiting))
  const different = assert.rejects(reader.read('/private/wos-fixture/identity.ini'), expectWaiting)
  assert.equal(await b.write(async () => 'other slot ready'), 'other slot ready')
  assert.deepEqual(opens, [filename])
  await Promise.all([checked, different, ...repeated])
  assert.deepEqual(states, [undefined, 'waiting'])
  assert.equal(await a.write(async () => 'gate available'), 'gate available')
  await assert.rejects(reader.read(filename), expectWaiting)
  assert.deepEqual(opens, [filename])
  pending.resolve('old-read')
  await setImmediate()
  assert.equal(submitted, false)
  assert.deepEqual(opens, [filename])
  assert.deepEqual(states, [undefined, 'waiting', undefined])
  assert.equal(await reader.read(filename), 'new-read')
  assert.deepEqual(states, [undefined, 'waiting', undefined])
})

test('迟到的拒绝会把等待提示更新为权限被拒，用户不用再次触发操作', async () => {
  const pending = Promise.withResolvers<string>()
  const states: (string | undefined)[] = []
  const reader = new WosConfigReader(() => pending.promise, 15)
  reader.watch(state => states.push(state))
  await assert.rejects(reader.read('/private/wos-fixture/identity.ini'), expectWaiting)
  pending.reject(new WosConfigAccessError('permission_required'))
  await setImmediate()
  assert.deepEqual(states, [undefined, 'waiting', 'permission_required'])
})

test('文稿访问被拒绝时返回明确状态，旁路配置读取成功不抹去拒绝', async () => {
  const denied = '/private/wos-fixture/identity.ini'
  const other = '/private/wos-fixture/login.json'
  let granted = false
  const states: (string | undefined)[] = []
  const reader = new WosConfigReader(async path => {
    if (path === denied && !granted) throw new WosConfigAccessError('permission_required')
    return 'fixture'
  })
  reader.watch(state => states.push(state))
  await assert.rejects(reader.read(denied), (error: unknown) => error instanceof WosConfigAccessError &&
    error.code === 'wos_config_access_denied' && error.state === 'permission_required')
  assert.equal(await reader.read(other), 'fixture')
  assert.deepEqual(states, [undefined, 'permission_required'])
  granted = true
  assert.equal(await reader.read(denied), 'fixture')
  assert.deepEqual(states, [undefined, 'permission_required', undefined])
})

test('专用线程读取真实的私有测试文件并拒绝宽松权限和符号链接', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'nagi-wos-config-test-'))
  const file = join(directory, 'fixture.json')
  const link = join(directory, 'link.json')
  try {
    await writeFile(file, '{"fixture":true}', {mode: 0o600})
    assert.equal(await wosConfigReader.read(file, true), '{"fixture":true}')
    await chmod(file, 0o644)
    await assert.rejects(wosConfigReader.read(file, true), /wos_config_read_failed/)
    await chmod(file, 0o600)
    await symlink(file, link)
    await assert.rejects(wosConfigReader.read(link), /wos_config_read_failed/)
  } finally {
    await rm(directory, {recursive: true, force: true})
  }
})
