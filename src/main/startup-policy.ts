import { join } from 'node:path'

export function macStartupPolicy(home: string, env: NodeJS.ProcessEnv, userDataSwitch: boolean) {
  const directory = join(home, 'Library', 'Application Support', 'Nagi')
  const port = 47136
  const loginConfig = join(directory, 'wos-login.json')

  // 原理：所有启动都先使用系统账户的同一个 Chromium 单例锁。只有主实例才核对能否初始化正式数据。
  const allowPrimary = !userDataSwitch && !env.NAGI_FIXTURE_ORIGIN &&
    (env.NAGI_DATA_DIR === undefined || env.NAGI_DATA_DIR === directory) &&
    (env.NAGI_MCP_PORT === undefined || env.NAGI_MCP_PORT === String(port)) &&
    (env.NAGI_WOS_LOGIN_CONFIG === undefined || env.NAGI_WOS_LOGIN_CONFIG === loginConfig)
  return { directory, port, allowPrimary }
}
