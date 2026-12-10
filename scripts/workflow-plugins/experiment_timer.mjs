import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { link, lstat, mkdir, open, readdir, rm } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { z } from 'zod'

export const workflowApiVersion = 1
export const workflowVersion = '1.1.0'
export const workflowName = '实验计时'
export const workflowNumber = 'NAGI-007'

const tool = 'nagi_workflow_experiment_timer_run'
export const timerIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const id = z.string().regex(timerIdPattern)
const label = z.string().trim().min(1).max(80).regex(/^[^\p{Cc}\p{Cf}]+$/u)
const input = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('start'), label }),
  z.strictObject({ action: z.literal('mark'), timer_id: id, label }),
  z.strictObject({ action: z.literal('status'), timer_id: id }),
  z.strictObject({ action: z.literal('stop'), timer_id: id }),
  z.strictObject({ action: z.literal('compare'), timer_id: id, branch_timer_ids: z.array(id).min(2).max(8) })
])
const now = () => Math.round(performance.timeOrigin + performance.now())
const iso = timestamp => new Date(timestamp).toISOString()
const result = (value, isError = false) => ({
  ...(isError && { isError: true }), content: [{ type: 'text', text: JSON.stringify(value) }]
})
const elapsed = (start, end) => Math.max(0, end - start)

export const operationTools = [{
  name: tool,
  description: '静航实验计时。start 创建持续计时并返回 timer_id，mark 标记一轮或一段，status 汇总，stop 冻结最终读数。compare 只读汇总一个已停止父计时内 2 至 8 个已停止分支的实际重叠时间，不推算串行基线。',
  inputSchema: { type: 'object', ...z.toJSONSchema(input) }
}]

async function checkDirectory(path, create) {
  if (create) await mkdir(path, { mode: 0o700 }).catch(error => {
    if (error.code !== 'EEXIST') throw error
  })
  const info = await lstat(path)
  if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077)) {
    throw new Error('timer_directory_invalid')
  }
}

async function read(directory, name) {
  const file = await open(join(directory, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    .catch(error => {
      if (error.code !== 'ENOENT') throw error
    })
  if (!file) return undefined
  try {
    const info = await file.stat()
    if (!info.isFile() || info.uid !== process.getuid() || (info.mode & 0o077) || info.size > 4096) {
      throw new Error('timer_record_invalid')
    }
    return JSON.parse(await file.readFile('utf8'))
  } finally {
    await file.close()
  }
}

// 原理：事件文件完整写出并同步后才建立可见链接。重复停止保留第一次停止时刻。
async function append(folder, name, value) {
  const temporary = join(folder, '.' + randomUUID())
  const file = await open(temporary, 'wx', 0o600)
  try {
    try {
      await file.writeFile(JSON.stringify(value) + '\n', 'utf8')
      await file.sync()
    } finally {
      await file.close()
    }
    await link(temporary, join(folder, name)).catch(error => {
      if (error.code !== 'EEXIST') throw error
    })
  } finally {
    await rm(temporary, { force: true })
  }
}

async function folderFor(directory, timerId, create = false) {
  if (!isAbsolute(directory) || !timerIdPattern.test(timerId)) throw new Error('timer_id_invalid')
  const base = join(directory, 'experiment-timers')
  const folder = join(base, timerId)
  await checkDirectory(base, create)
  await checkDirectory(folder, create)
  return folder
}

export async function runningTimer(directory, timerId) {
  const folder = await folderFor(directory, timerId)
  if (!(await read(folder, 'start.json')) || await read(folder, 'stop.json')) {
    throw new Error('timer_not_running')
  }
  return folder
}

export async function addMarker(folder, marker) {
  await append(folder, 'marker-' + randomUUID() + '.json', { at: now(), ...marker })
}

async function report(folder, timerId) {
  const start = await read(folder, 'start.json')
  if (!start) return { timer_id: timerId, status: 'not_found' }
  const finish = await read(folder, 'stop.json')
  const until = finish?.at ?? now()
  const files = (await readdir(folder)).filter(name => /^marker-[0-9a-f-]{36}\.json$/.test(name))
  const markers = (await Promise.all(files.map(name => read(folder, name))))
    .filter(marker => marker && marker.at <= until)
    .sort((left, right) => left.at - right.at)
  let previous = start.at
  const segments = markers.map(({ at, ...marker }) => {
    const segment = { ...marker, elapsed_ms: elapsed(start.at, at), since_previous_ms: elapsed(previous, at) }
    previous = at
    return segment
  })
  return {
    timer_id: timerId, label: start.label, status: finish ? 'stopped' : 'running',
    started_at: iso(start.at), ...(finish && { stopped_at: iso(finish.at) }),
    elapsed_ms: elapsed(start.at, until), since_last_mark_ms: elapsed(previous, until), segments
  }
}

async function timerWindow(directory, timerId) {
  const folder = await folderFor(directory, timerId).catch(error => {
    if (error.code === 'ENOENT') throw new Error('timer_compare_missing_timer')
    throw error
  })
  const start = await read(folder, 'start.json')
  const finish = await read(folder, 'stop.json')
  if (!start) throw new Error('timer_compare_missing_timer')
  if (!finish) throw new Error('timer_compare_not_stopped')
  if (!Number.isSafeInteger(start.at) || !Number.isSafeInteger(finish.at) || start.at < 0 ||
      finish.at < start.at || finish.at > 8.64e15) {
    throw new Error('timer_compare_invalid_window')
  }
  return { timerId, start: start.at, finish: finish.at }
}

async function compareTimers(directory, timerId, branchIds) {
  // [伪代码-3] 核对互异的已停止计时，按时间边界累计分支并集及重叠窗口。
  if (new Set(branchIds).size !== branchIds.length || branchIds.includes(timerId)) {
    throw new Error('timer_compare_id_collision')
  }
  const parent = await timerWindow(directory, timerId)
  const branches = await Promise.all(branchIds.map(branchId => timerWindow(directory, branchId)))
  if (branches.some(branch => branch.start < parent.start || branch.finish > parent.finish)) {
    throw new Error('timer_compare_outside_parent')
  }

  const boundaries = new Map()
  let sum = 0
  for (const branch of branches) {
    sum += branch.finish - branch.start
    boundaries.set(branch.start, (boundaries.get(branch.start) ?? 0) + 1)
    boundaries.set(branch.finish, (boundaries.get(branch.finish) ?? 0) - 1)
  }
  if (!Number.isSafeInteger(sum)) throw new Error('timer_compare_invalid_window')
  let previous = parent.start
  let active = 0
  let union = 0
  let overlap = 0
  let maxConcurrency = 0
  // 同一毫秒的开始和结束合并，端点相接不会制造重叠。
  for (const [at, change] of [...boundaries].sort(([first], [second]) => first - second)) {
    if (active > 0) union += at - previous
    if (active > 1) overlap += at - previous
    active += change
    maxConcurrency = Math.max(maxConcurrency, active)
    previous = at
  }

  const parentElapsed = parent.finish - parent.start
  return {
    status: 'compared', comparison_basis: 'observed_overlap_only', timer_id: timerId,
    parent_elapsed_ms: parentElapsed, branch_sum_ms: sum, branch_union_wall_ms: union,
    observed_overlap_wall_ms: overlap, overlap_accounting_ms: sum - union, max_concurrency: maxConcurrency,
    untracked_parent_wall_ms: parentElapsed - union,
    branches: branches.map(branch => ({
      timer_id: branch.timerId, started_at: iso(branch.start), stopped_at: iso(branch.finish),
      elapsed_ms: branch.finish - branch.start
    }))
  }
}

export function operationHandler(directory) {
  return async ({ name, arguments: raw }) => {
    if (name !== tool) return
    const parsed = input.safeParse(raw)
    if (!parsed.success) return result({ status: 'rejected', code: 'timer_arguments_invalid' }, true)
    const args = parsed.data
    const timerId = args.timer_id ?? randomUUID()
    try {
      if (args.action === 'start') {
        // [伪代码-1] 分配本地计时编号并持久化开始时间。
        const folder = await folderFor(directory, timerId, true)
        await append(folder, 'start.json', { at: now(), label: args.label })
        return result(await report(folder, timerId))
      }
      if (args.action === 'compare') return result(await compareTimers(directory, timerId, args.branch_timer_ids))
      const folder = args.action === 'mark' ? await runningTimer(directory, timerId) : await folderFor(directory, timerId)
      // [伪代码-2] 记录阶段边界或冻结停止时刻，返回总用时及分段用时。
      if (args.action === 'mark') await addMarker(folder, { label: args.label })
      if (args.action === 'stop' && await read(folder, 'start.json')) {
        await append(folder, 'stop.json', { at: now() })
      }
      return result(await report(folder, timerId))
    } catch (error) {
      if (error.code === 'ENOENT') return result({ timer_id: timerId, status: 'not_found' })
      const known = [
        'timer_not_running', 'timer_compare_missing_timer', 'timer_compare_not_stopped', 'timer_compare_id_collision',
        'timer_compare_outside_parent', 'timer_compare_invalid_window'
      ]
      const code = known.includes(error.message) ? error.message : 'timer_store_unavailable'
      return result({ timer_id: timerId, status: 'rejected', code }, true)
    }
  }
}
