import { join } from 'node:path/posix'

// Keep a stable endpoint across platforms. Separate the two candidates so
// one contiguous reservation (e.g. WSL mirrored networking) needn't take both.
export function defaultMcpPorts(packaged: boolean) {
  return packaged ? [15238, 26238, 0] : [15239, 26239, 0]
}

export function macStartupPolicy(home: string, env: NodeJS.ProcessEnv, userDataSwitch: boolean, packaged = true) {
  const directory = join(home, 'Library', 'Application Support', 'Nagi')
  const port = defaultMcpPorts(packaged)[0]
  const loginConfig = join(directory, 'wos-login.json')

  // 原理：所有启动都先使用系统账户的同一个 Chromium 单例锁。只有主实例才核对能否初始化正式数据。
  const allowPrimary = !userDataSwitch && !env.NAGI_FIXTURE_ORIGIN &&
    (env.NAGI_DATA_DIR === undefined || env.NAGI_DATA_DIR === directory) &&
    (env.NAGI_MCP_PORT === undefined || env.NAGI_MCP_PORT === String(port)) &&
    (env.NAGI_WOS_LOGIN_CONFIG === undefined || env.NAGI_WOS_LOGIN_CONFIG === loginConfig)
  return { directory, port, allowPrimary }
}
