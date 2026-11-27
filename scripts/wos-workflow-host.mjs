import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'

export const leaseFields = ['task_path', 'session', 'owner', 'context_id', 'lease_id', 'generation', 'slot_id', 'page_id']
export const id = { type: 'string', minLength: 1, maxLength: 160 }
export const taskPath = /^wos4-artifacts\/tasks\/[^/\\\x00-\x1f\x7f]+$/u

export function validLease(args) {
  return args && typeof args === 'object' && Number.isSafeInteger(args.generation) && args.generation >= 1 &&
    leaseFields.every(key => key === 'generation' || (typeof args[key] === 'string' &&
      /^[^-\x00-\x20\x7f][^\x00-\x1f\x7f]{0,159}$/u.test(args[key]))) && taskPath.test(args.task_path) &&
    !['.', '..'].includes(args.task_path.split('/').at(-1))
}

export function leaseArguments(args) {
  return leaseFields.flatMap(key => {
    const name = ['slot_id', 'page_id'].includes(key) ? 'nagi_' + key : key
    return ['--' + name.replaceAll('_', '-'), String(args[key])]
  })
}

const exec = promisify(execFile)

async function workspace(directory) {
  const file = await open(join(directory, 'wos-login.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o7777) !== 0o600 || stat.size > 65536) throw new Error('invalid_wos_workspace_config')
    const { wos_root: root } = JSON.parse(await file.readFile('utf8'))
    if (typeof root !== 'string' || !isAbsolute(root) || await realpath(root) !== root) throw new Error('invalid_wos_workspace_root')
    return root
  } finally {
    await file.close()
  }
}

export function reply(value) {
  return { content: [{ type: 'text', text: JSON.stringify(value) }] }
}

function result(stdout) {
  try {
    const value = JSON.parse(stdout)
    return value && typeof value.status === 'string' && !Array.isArray(value) ? value : undefined
  } catch { return undefined }
}

export function managedHost(directory, { resolveWorkspace = workspace, run = exec } = {}) {
  return async (argv, signal, timeout = 175_000) => {
    let root
    try { root = await resolveWorkspace(directory) } catch {
      return reply({ status: 'blocked', reason: 'wos_workflow_workspace_unavailable', dispatchAttempted: false })
    }
    signal?.throwIfAborted()
    // 原理：已开始的动作由宿主保全账本，MCP 调用结束后仍允许宿主归并原票。
    const started = performance.now()
    let response
    try {
      response = result((await run(join(root, 'wos4-artifacts', 'scripts', 'wos4'), ['--repo-root', root, ...argv],
        { cwd: root, timeout, maxBuffer: 1024 * 1024 })).stdout)
    } catch (error) { response = result(error.stdout) }
    return reply({ ...(response ?? { status: 'host-outcome-unknown', reason: 'wos_workflow_host_reply_unconfirmed' }),
      hostElapsedMs: Math.round(performance.now() - started) })
  }
}
