import assert from 'node:assert/strict'
import { test } from 'node:test'
import { defaultMcpPorts, macStartupPolicy } from '../../src/main/startup-policy.ts'

const home = '/Users/nagi-test'
const directory = home + '/Library/Application Support/Nagi'

test('all desktop builds try distinct default and fallback MCP ports before OS allocation', () => {
  assert.deepEqual(defaultMcpPorts(true), [15238, 26238, 0])
  assert.deepEqual(defaultMcpPorts(false), [15239, 26239, 0])
})

test('macOS 使用系统账户的正式目录并限制指定端口', () => {
  assert.deepEqual(macStartupPolicy(home, { HOME: '/private/tmp/fake-home' }, false),
    { directory, port: 15238, allowPrimary: true })
  assert.equal(macStartupPolicy(home, {
    NAGI_DATA_DIR: directory, NAGI_MCP_PORT: '15238',
    NAGI_WOS_LOGIN_CONFIG: directory + '/wos-login.json'
  }, false).allowPrimary, true)
  assert.equal(macStartupPolicy(home, { NAGI_MCP_PORT: '15239' }, false, false).allowPrimary, true)
  assert.equal(macStartupPolicy(home, { NAGI_MCP_PORT: '15239' }, false).allowPrimary, false)
})

test('隔离资料、Chromium 目录开关和夹具覆盖均不能初始化主实例', () => {
  for (const env of [
    { NAGI_DATA_DIR: '/private/tmp/profile' },
    { NAGI_MCP_PORT: '0' },
    { NAGI_FIXTURE_ORIGIN: 'http://127.0.0.1:3000' },
    { NAGI_WOS_LOGIN_CONFIG: '/private/tmp/login.json' }
  ]) {
    assert.deepEqual(macStartupPolicy(home, env, false), { directory, port: 15238, allowPrimary: false })
  }
  assert.equal(macStartupPolicy(home, {}, true).allowPrimary, false)
})
