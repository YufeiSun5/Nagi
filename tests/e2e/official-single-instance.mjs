import assert from 'node:assert/strict'
import { execFile as execFileCallback } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { userInfo } from 'node:os'
import { join, resolve } from 'node:path'
import { env } from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'

const execFile = promisify(execFileCallback)
assert.equal(process.platform, 'darwin')
const [phase, evidenceName, duplicateApp, developerElectron] = process.argv.slice(2)
assert.ok(['cold', 'running'].includes(phase))
const evidence = resolve(evidenceName)
const installed = '/Applications/Nagi.app/Contents/MacOS/Nagi'
const root = join(userInfo().homedir, 'Library', 'Application Support', 'Nagi')
const readyFile = join(root, 'nagi-ready.json')
const overrides = ['NAGI_DATA_DIR', 'NAGI_MCP_PORT', 'NAGI_FIXTURE_ORIGIN', 'NAGI_WOS_LOGIN_CONFIG']
const cleanEnv = Object.fromEntries(Object.entries(env).filter(([name]) => !overrides.includes(name)))
const altered = join(evidence, 'unexpected-profile')
const checked = []
const ready = async () => JSON.parse(await readFile(readyFile, 'utf8'))
const launch = (binary, argv, changes = {}) => execFile(binary, argv, {
  env: { ...cleanEnv, ...changes }, timeout: 12000
})
const sockets = async () => {
  try {
    const result = await execFile('/usr/sbin/lsof', ['-nP', '-iTCP:47136', '-sTCP:LISTEN', '-Fpn'])
    return result.stdout.trim().split('\n').filter(line => line.startsWith('p') || line.startsWith('n'))
  } catch (error) {
    if (error.code === 1 && !error.stdout) return []
    throw error
  }
}
async function checkNoAlteredProfile() {
  // Electron 在执行主进程脚本前可能创建参数目录。目录必须始终为空，正式资料和监听不得迁移。
  if (existsSync(altered)) assert.deepEqual(await readdir(altered), [], '不得初始化指定目录的资料')
}
const swift = String.raw`
import AppKit
import CoreGraphics
import Foundation
let pid = Int(CommandLine.arguments[1])!
let windows = (CGWindowListCopyWindowInfo(.optionAll, kCGNullWindowID) as? [[String: Any]] ?? [])
    .filter {
        return ($0[kCGWindowOwnerPID as String] as? Int == pid) &&
            ($0[kCGWindowLayer as String] as? Int == 0) &&
            ($0[kCGWindowName as String] as? String == "NAGI")
    }
let data: [String: Any] = [
    "front": NSWorkspace.shared.frontmostApplication?.processIdentifier ?? 0,
    "windows": windows.compactMap { $0[kCGWindowNumber as String] as? Int }.sorted(),
    "visible": windows.filter { $0[kCGWindowIsOnscreen as String] as? Bool == true }
        .compactMap { $0[kCGWindowNumber as String] as? Int }.sorted()
]
print(String(decoding: try JSONSerialization.data(withJSONObject: data), as: UTF8.self))
`
const windowState = async pid => JSON.parse((await execFile('/usr/bin/swift', ['-e', swift, String(pid)], { timeout: 12000 })).stdout)

if (phase === 'cold') {
  assert.equal(existsSync(readyFile), false, '需要先正常退出正式实例')
  assert.deepEqual(await sockets(), [])
  for (const [name, args, changes] of [
    ['拒绝首启资料覆盖', ['--background'], { NAGI_DATA_DIR: altered }],
    ['拒绝首启 Chromium 目录覆盖', ['--background', '--user-data-dir=' + altered], {}],
    ['拒绝首启监听覆盖', ['--background'], { NAGI_MCP_PORT: '0' }]
  ]) {
    await assert.rejects(launch(installed, args, changes), error => error.code === 1 &&
      String(error.stderr).includes('默认资料和监听配置'))
    assert.equal(existsSync(readyFile), false)
    assert.deepEqual(await sockets(), [])
    await checkNoAlteredProfile()
    checked.push(name)
  }
} else {
  const initial = await ready()
  assert.equal(initial.url, 'http://127.0.0.1:47136/mcp')
  assert.deepEqual(await sockets(), ['p' + initial.pid, 'n127.0.0.1:47136'])
  let baseline = await windowState(initial.pid)
  if (baseline.front === initial.pid) {
    await execFile('/usr/bin/swift', ['-e', 'import AppKit; import Foundation; _ = NSRunningApplication(processIdentifier: Int32(CommandLine.arguments[1])!)?.hide()', String(initial.pid)])
    const deadline = Date.now() + 3000
    do {
      await delay(100)
      baseline = await windowState(initial.pid)
    } while ((baseline.front === initial.pid || baseline.visible.length) && Date.now() < deadline)
  }
  assert.notEqual(baseline.front, initial.pid, '后台验收应从其他应用在前台开始')
  assert.equal(baseline.windows.length, 1, '只允许一个管理窗口')
  const window = baseline.windows[0]
  const cases = [
    ['安装版后台双启', installed, ['--background'], {}],
    ['自定义资料和端口启动', installed, ['--background'], { NAGI_DATA_DIR: altered, NAGI_MCP_PORT: '0' }],
    ['Chromium 目录参数启动', installed, ['--background', '--user-data-dir=' + altered], {}],
    ['未修改的正式包副本', join(duplicateApp, 'Contents/MacOS/Nagi'), ['--background'], {}]
  ]
  if (developerElectron) cases.push(['开发入口', developerElectron, [process.cwd(), '--background'], { NAGI_DATA_DIR: altered }])
  for (const [name, binary, argv, changes] of cases) {
    await launch(binary, argv, changes)
    const after = await windowState(initial.pid)
    assert.equal(after.front, baseline.front, name + '不得切换前台应用')
    assert.deepEqual(after.windows, [window])
    assert.deepEqual(after.visible, baseline.visible)
    assert.deepEqual(await ready(), initial)
    assert.deepEqual(await sockets(), ['p' + initial.pid, 'n127.0.0.1:47136'])
    await checkNoAlteredProfile()
    checked.push(name)
  }
  await launch(installed, [])
  let latest
  const deadline = Date.now() + 5000
  do {
    latest = await windowState(initial.pid)
    if (latest.front === initial.pid && latest.visible.includes(window)) break
    await delay(75)
  } while (Date.now() < deadline)
  assert.deepEqual(latest.windows, [window])
  assert.ok(latest.visible.includes(window))
  assert.equal(latest.front, initial.pid)
  assert.deepEqual(await ready(), initial)
  assert.deepEqual(await sockets(), ['p' + initial.pid, 'n127.0.0.1:47136'])
  checked.push('主动双启显示原管理窗口')
  await writeFile(join(evidence, 'single-instance-runtime.json'),
    JSON.stringify({ pid: initial.pid, version: initial.version, window, checked }, null, 2) + '\n', { flag: 'wx' })
}
if (phase === 'cold') await writeFile(join(evidence, 'single-instance-cold.json'),
  JSON.stringify({ checked }, null, 2) + '\n', { flag: 'wx' })
console.log(checked.join('\n'))
