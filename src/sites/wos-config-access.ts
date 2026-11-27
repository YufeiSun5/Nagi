import { isAbsolute } from 'node:path'
import { Worker } from 'node:worker_threads'
import type { WosConfigAccess } from '../shared/contracts.ts'
import { SlotError } from '../slots/write-gate.ts'

const messages = {
  waiting: {code: 'wos_config_access_pending',
    message: 'WOS configuration access is waiting. Respond to the macOS file access prompt if shown, then retry the WOS operation.'},
  permission_required: {code: 'wos_config_access_denied',
    message: 'macOS denied access to WOS configuration. Review Nagi file access in System Settings, then retry the WOS operation.'}
} as const

export class WosConfigAccessError extends SlotError {
  readonly state: WosConfigAccess

  constructor(state: WosConfigAccess) {
    super(messages[state].code, messages[state].message)
    this.state = state
  }
}

type Read = (path: string, exactMode: boolean) => Promise<string>
type Job = { path: string; exactMode: boolean; promise: Promise<string>;
  resolve(value: string): void; reject(error: unknown): void; timer: ReturnType<typeof setTimeout>; expired: boolean }

export class WosConfigReader {
  private readonly pending = new Map<string, Job>()
  private readonly issues = new Map<string, WosConfigAccess>()
  private active?: Job
  private listener?: (state: WosConfigAccess | undefined) => void
  private state?: WosConfigAccess
  private readonly isolatedRead: Read
  private readonly waitMs: number

  constructor(isolatedRead: Read, waitMs = 1200) {
    this.isolatedRead = isolatedRead
    this.waitMs = waitMs
  }

  watch(listener: (state: WosConfigAccess | undefined) => void) {
    this.listener = listener
    listener(this.state)
  }

  private issue(path: string, state?: WosConfigAccess) {
    if (state) this.issues.set(path, state)
    else this.issues.delete(path)
    const all = [...this.issues.values()]
    const next = all.includes('waiting') ? 'waiting' : all[0]
    if (next === this.state) return
    this.state = next
    this.listener?.(next)
  }

  read(path: string, exactMode = false): Promise<string> {
    if (!isAbsolute(path)) return Promise.reject(new Error('absolute_path_required'))
    if (this.active?.expired) return Promise.reject(new WosConfigAccessError('waiting'))
    const key = JSON.stringify([path, exactMode])
    const current = this.pending.get(key)
    if (current) return current.promise
    if (this.pending.size >= 8) return Promise.reject(new WosConfigAccessError('waiting'))

    let resolve!: Job['resolve']
    let reject!: Job['reject']
    const promise = new Promise<string>((yes, no) => { resolve = yes; reject = no })
    const timer = setTimeout(() => {
      job.expired = true
      if (this.active === job) this.issue(path, 'waiting')
      else this.pending.delete(key)
      reject(new WosConfigAccessError('waiting'))
    }, this.waitMs)
    const job = {path, exactMode, promise, resolve, reject, timer, expired: false}
    this.pending.set(key, job)
    this.start()
    return promise
  }

  private start() {
    const first = this.pending.entries().next().value
    if (this.active || !first) return
    const [key, job] = first
    this.active = job
    // 原理：等待超时只结束调用方，保留底层单飞，直到真实 open 返回。迟到内容不进入业务续程。
    void Promise.resolve().then(() => this.isolatedRead(job.path, job.exactMode)).then(value => {
      this.issue(job.path)
      if (!job.expired) job.resolve(value)
    }, error => {
      this.issue(job.path, error instanceof WosConfigAccessError ? error.state : undefined)
      if (!job.expired) job.reject(error)
    }).finally(() => {
      clearTimeout(job.timer)
      this.pending.delete(key)
      this.active = undefined
      this.start()
    })
  }
}

// 原理：同步私有配置读取发生在同一进程的独立 JS 线程，不占 libuv 通用 worker，也不改变 macOS 权限归属。
const workerCode = String.raw`
const {parentPort}=require('node:worker_threads');
const fs=require('node:fs');
parentPort.on('message',({path,exactMode})=>{
  let descriptor;
  let reply;
  try {
    descriptor=fs.openSync(path,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
    const stat=fs.fstatSync(descriptor);
    if (!stat.isFile() || (exactMode ? (stat.mode&0o7777)!==0o600 : (stat.mode&0o077)!==0) ||
        stat.uid!==process.getuid?.() || stat.size>131072) throw new Error('invalid_private_file');
    const buffer=Buffer.alloc(131073);
    let offset=0, length;
    while (offset<buffer.length && (length=fs.readSync(descriptor,buffer,offset,buffer.length-offset,null))) offset+=length;
    if (offset>131072) throw new Error('invalid_private_file');
    reply={text:buffer.toString('utf8',0,offset)};
  } catch(error) {
    reply={denied:error?.code==='EACCES'||error?.code==='EPERM'};
  } finally {
    if (descriptor!==undefined) { try { fs.closeSync(descriptor) } catch {} }
  }
  parentPort.postMessage(reply);
});
`

async function readOnDedicatedThread(path: string, exactMode: boolean) {
  if (!configWorker) {
    const worker = new Worker(workerCode, {eval: true})
    configWorker = worker
    worker.on('error', () => { if (configWorker === worker) configWorker = undefined })
    worker.once('exit', () => { if (configWorker === worker) configWorker = undefined })
    worker.unref()
  }
  const worker = configWorker
  return new Promise<string>((resolve, reject) => {
    const clear = () => {
      worker.off('message', message)
      worker.off('error', failed)
      worker.off('exit', failed)
    }
    const failed = () => { clear(); reject(new Error('wos_config_read_failed')) }
    const message = (reply: {text?: unknown; denied?: unknown}) => {
      clear()
      if (typeof reply.text === 'string') resolve(reply.text)
      else reject(reply.denied ? new WosConfigAccessError('permission_required') : new Error('wos_config_read_failed'))
    }
    worker.once('message', message)
    worker.once('error', failed)
    worker.once('exit', failed)
    try { worker.postMessage({path, exactMode}) } catch { failed() }
    worker.unref()
  })
}

let configWorker: Worker | undefined
export const wosConfigReader = new WosConfigReader(readOnDedicatedThread)
export function rethrowWosConfigAccess(error: unknown) {
  if (error instanceof WosConfigAccessError) throw error
}
