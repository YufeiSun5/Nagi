import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { link, lstat, mkdir, open, rm } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { z } from 'zod'

export const workflowApiVersion = 1
export const workflowVersion = '1.0.2'
export const workflowName = '操作记录与续办'
export const workflowNumber = 'NAGI-001'

const verified = {
  query_page_state: (data) => data.status === 'ready' && data.truncated === false && data.items?.length > 0,
  click_and_observe: (data, args) => args.receipt ? data.status === 'receipt_confirmed' :
    Boolean(args.ui) && ['ui_changed', 'effect_already_present'].includes(data.status),
  run_page_flow: (data) => data.status === 'success',
  wos_table_experiment: (data) => data.status === 'verified' && data.reopened === true,
  wos_page_create: (data) => data.status === 'created' && data.receipt_confirmed === true && data.list_verified === true,
  wos_save_verify: (data) => data.status === 'persisted'
}
const uuid = z.string().regex(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/)
const label = z.string().trim().min(1).max(180).regex(/^[^\u0000-\u001f\u007f]+$/u)
const identifier = z.object({ operation_id: uuid }).strict()
const step = z.object({
  title: label,
  tool: z.enum(Object.keys(verified)),
  arguments: z.object({ slot_id: uuid, page_id: uuid }).passthrough()
}).strict()
const recipe = identifier.extend({ target: label, steps: z.array(step).min(1).max(24) }).strict()
  .superRefine(({ steps }, ctx) => {
    for (const current of steps) {
      if (current.arguments.slot_id !== steps[0].arguments.slot_id ||
          current.arguments.page_id !== steps[0].arguments.page_id) {
        ctx.addIssue({ code: 'custom', message: 'All steps must use the same slot and page.' })
        break
      }
    }
  })
const run = recipe.safeExtend({ max_steps: z.number().int().min(1).max(24).default(24) })
const date = () => new Date().toISOString()
const getName = 'get_nagi_operation'
const runName = 'run_nagi_operation'

export const operationTools = [
  { name: getName, description: 'Read the local operation record by ID, even if the browser has restarted. Shows step timing, verified steps, the pending step and whether continuation is safe.',
    inputSchema: z.toJSONSchema(identifier), annotations: { readOnlyHint: true } },
  { name: runName, description: 'Run or continue a fixed series of verified Nagi page actions on one slot and page. Generate one UUID before starting. Repeat the same operation ID and plan to continue at the next verified boundary. A step with unknown outcome stays pending for independent verification.',
    inputSchema: z.toJSONSchema(run), annotations: { readOnlyHint: false, destructiveHint: true } }
]

function encode(value) {
  if (Array.isArray(value)) return '[' + value.map(encode).join(',') + ']'
  if (value !== null && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + encode(value[key])).join(',') + '}'
  }
  return JSON.stringify(value)
}

async function privateDirectory(path, create = false) {
  if (create) await mkdir(path, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error })
  const info = await lstat(path)
  if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077) !== 0) {
    throw new Error('operation_store_directory_invalid')
  }
}

async function read(path) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(error => {
    if (error.code !== 'ENOENT') throw error
  })
  if (!file) return
  try {
    const info = await file.stat()
    if (!info.isFile() || info.uid !== process.getuid() || (info.mode & 0o777) !== 0o600 || info.size > 65_536) {
      throw new Error('operation_record_invalid')
    }
    return JSON.parse(await file.readFile('utf8'))
  } finally {
    await file.close()
  }
}

async function syncDirectory(path) {
  const handle = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
  try { await handle.sync() } finally { await handle.close() }
}

async function append(directory, name, value) {
  // 原理：先同步完整内容，再用硬链接争抢唯一记录。同一操作即使被两个 Codex 会话调用，也只有一个能取得派发权。
  const temporary = join(directory, '.' + randomUUID())
  const file = await open(temporary, 'wx', 0o600)
  try {
    try {
      await file.writeFile(JSON.stringify(value) + '\n')
      await file.sync()
    } finally {
      await file.close()
    }
    try {
      await link(temporary, join(directory, name))
      await syncDirectory(directory)
    } catch (error) {
      if (error.code === 'EEXIST') return false
      throw error
    }
    return true
  } finally {
    await rm(temporary, { force: true })
  }
}

const shortCode = /^[a-zA-Z0-9_:.-]{1,150}$/
function summary(result) {
  const text = result?.content?.find(item => item.type === 'text')?.text
  let data = result?.structuredContent
  if (!data && typeof text === 'string') {
    try { data = JSON.parse(text) } catch {}
  }
  if (!data || typeof data !== 'object') return { data: {}, receipt: {} }
  const receipt = {}
  for (const key of ['status', 'code', 'stage', 'reason', 'action_id', 'object_id', 'request_id',
    'parent_guid', 'frame_id', 'expected_sha256', 'observed_sha256', 'cursor', 'after', 'step',
    'dispatched', 'reopened', 'receipt_confirmed', 'list_verified', 'receipt_only']) {
    const value = data[key]
    if (typeof value === 'string' && shortCode.test(value) || typeof value === 'boolean' ||
        Number.isSafeInteger(value) || value === null) receipt[key] = value
  }
  if (Array.isArray(data.rows)) receipt.rows_read = data.rows.length
  if (Array.isArray(data.items)) receipt.items_read = data.items.length
  if (Array.isArray(data.steps)) receipt.inner_steps = data.steps.slice(0, 24).map(item => ({
    status: typeof item?.status === 'string' && shortCode.test(item.status) ? item.status : 'unavailable',
    ...(uuid.safeParse(item?.action_id).success ? { action_id: item.action_id } : {})
  }))
  return { data, receipt }
}

function epochMs(value) {
  if (Number.isSafeInteger(value) && value > 0) return value
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return null
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) && parsed > 0 && new Date(parsed).toISOString() === value ? parsed : null
}

function correlatedWire(wire, method) {
  return wire?.function === method && typeof wire.requestId === 'string' && /^[1-9]\d{0,19}$/.test(wire.requestId) &&
    [wire.requestSeq, wire.ackSeq, wire.resultSeq].every(Number.isSafeInteger) &&
    wire.requestSeq > 0 && wire.requestSeq < wire.ackSeq && wire.ackSeq < wire.resultSeq
}

function nativeTiming(action, data, confirmed) {
  // 原理：下游按原请求关联业务通知，并在重开后比对成员。只登记回执自带的时点。
  if (action.tool !== 'wos_table_experiment') return
  const mode = action.arguments.mode
  const row = ['component-row-probe', 'component-row-observe'].includes(mode) && data.countWrites === 1
  const batch = ['batch', 'observe-batch'].includes(mode)
  const write = row && correlatedWire(data.writeReceipt, 'IModifyBusObjModelMember') &&
      data.writeReceipt.ret === 0 && data.writeReceipt.errorcode === '0' ? data.writeReceipt :
    batch && correlatedWire(data.nativeReceipt, 'IImportBusObjModelMember') ? data.nativeReceipt : undefined
  const read = data.readReceipt
  const dispatchedAtMs = epochMs(write?.requestAt)
  const terminal = epochMs(write?.resultAt)
  const businessTerminalAtMs = terminal !== null && dispatchedAtMs !== null && terminal < dispatchedAtMs ? null : terminal
  const cold = row && confirmed && correlatedWire(read, 'IQueryBusObjModelMember') && read.ret === 0 &&
    read.errorcode === '0' && (!write || read.requestSeq > write.resultSeq) ? epochMs(read.resultAt) : null
  const previous = businessTerminalAtMs ?? dispatchedAtMs
  const independentReadbackAtMs = cold !== null && previous !== null && cold < previous ? null : cold
  if (dispatchedAtMs !== null || businessTerminalAtMs !== null || independentReadbackAtMs !== null) {
    return { dispatchedAtMs, businessTerminalAtMs, independentReadbackAtMs }
  }
}

async function status(folder, manifest, includeTiming = false) {
  const steps = []
  for (const [index, step] of manifest.steps.entries()) {
    const started = await read(join(folder, index + '.started.json'))
    const recovery = started && await read(join(folder, index + '.verified.json'))
    const result = started && (!recovery || includeTiming) ? await read(join(folder, index + '.result.json')) : undefined
    const { native_timing, ...record } = recovery ?? result ?? {}
    const current = { ...step, index: index + 1, ...(started ?? {}), ...record,
      status: record.verified ? 'verified' : started ? 'needs_verification' : 'ready' }
    if (includeTiming) {
      const original = result?.native_timing ?? native_timing
      current.timing = {
        preparationStartedAtMs: epochMs(started?.started_at),
        dispatchedAtMs: epochMs(original?.dispatchedAtMs),
        businessTerminalAtMs: epochMs(original?.businessTerminalAtMs),
        independentReadbackAtMs: epochMs(original?.independentReadbackAtMs)
      }
    }
    steps.push(current)
  }
  const next = steps.find(step => step.status !== 'verified')
  return {
    operation_id: manifest.operation_id, target: manifest.target, slot_id: manifest.slot_id, page_id: manifest.page_id,
    created_at: manifest.created_at, status: next?.status ?? 'completed',
    last_verified_step: next ? next.index - 1 : steps.length, next_step: next?.index ?? null, steps
  }
}

function output(data) {
  return { content: [{ type: 'text', text: JSON.stringify(data) }] }
}

export function operationHandler(directory, forward) {
  async function recover(action, signal) {
    const original = action.arguments
    let args
    if (action.tool === 'wos_table_experiment' && original.mode === 'create') args = { ...original, mode: 'observe' }
    if (action.tool === 'wos_page_create' && original.action === 'create') args = { ...original, action: 'observe' }
    if (!args) return
    try {
      const result = await forward({ name: action.tool, arguments: args }, signal)
      const { data, receipt } = summary(result)
      return { finished_at: date(), verified: !result.isError && verified[action.tool](data, original), receipt }
    } catch {}
  }

  return async (params, signal) => {
    if (params.name !== runName && params.name !== getName) return
    const inputs = (params.name === runName ? run : identifier).safeParse(params.arguments)
    if (!inputs.success) return { ...output({ code: 'invalid_operation_plan' }), isError: true }
    const id = inputs.data.operation_id
    const base = join(directory, 'operations')
    const folder = join(base, id)
    try {
      if (!isAbsolute(directory)) throw new Error('invalid_directory')
      const isRun = params.name === runName
      try {
        await privateDirectory(base, isRun)
        await privateDirectory(folder, isRun)
      } catch (error) {
        if (!isRun && error.code === 'ENOENT') return output({ operation_id: id, status: 'not_found' })
        throw error
      }
      let manifest = await read(join(folder, 'plan.json'))
      if (!isRun) return output(manifest ? await status(folder, manifest, true) : { operation_id: id, status: 'not_found' })

      const { target, steps, max_steps } = inputs.data
      const canonical = encode({ target, steps })
      if (Buffer.byteLength(canonical) > 400_000) return { ...output({ code: 'operation_plan_too_large' }), isError: true }
      const hash = createHash('sha256').update(canonical).digest('hex')
      if (!manifest) {
        // 同步目录项，保证进程在派发前已保存操作标识和后续检查点。
        await syncDirectory(base)
        await syncDirectory(directory)
        await append(folder, 'plan.json', {
          operation_id: id, target, hash, created_at: date(),
          slot_id: steps[0].arguments.slot_id, page_id: steps[0].arguments.page_id,
          steps: steps.map(({ title, tool }) => ({ title, tool }))
        })
        manifest = await read(join(folder, 'plan.json'))
      }
      if (manifest?.hash !== hash) return { ...output({ operation_id: id, code: 'operation_plan_changed' }), isError: true }

      let current = await status(folder, manifest)
      if (current.status === 'needs_verification' && !signal?.aborted) {
        const index = current.next_step - 1
        const action = steps[index]
        // 只用原票据的只读观察入口查证。新席位、票据丢失或旧回执过期时保留待核状态。
        const observed = await recover(action, signal)
        if (observed?.verified) {
          await append(folder, index + '.verified.json', observed)
          current = await status(folder, manifest)
        }
      }
      if (current.status !== 'ready') return output(current)
      const from = current.next_step - 1
      for (let index = from; index < steps.length && index < from + max_steps; index++) {
        if (signal?.aborted) break
        const action = steps[index]
        if (!(await append(folder, index + '.started.json', { started_at: date() }))) break
        // 原理：派发前已经落盘。进程退出或回执丢失后，只读取这条待核记录，原动作保持单次派发。
        let result
        try {
          result = await forward({ name: action.tool, arguments: action.arguments }, signal)
        } catch {}
        const { data, receipt } = summary(result)
        const confirmed = Boolean(result && !result.isError && verified[action.tool](data, action.arguments))
        await append(folder, index + '.result.json', { finished_at: date(), verified: confirmed, receipt,
          native_timing: nativeTiming(action, data, confirmed) })
        if (!confirmed) break
      }
      return output(await status(folder, manifest))
    } catch {
      return { ...output({ operation_id: id, code: 'operation_record_unavailable' }), isError: true }
    }
  }
}
