import { open, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { ProjectTask } from '../shared/project-tasks'

const slotIds = z.array(z.string().min(1).max(128)).max(32)
const label = z.string().min(1).max(200)
const time = z.number().int().nonnegative().max(8_640_000_000_000_000)
const duration = z.number().nonnegative()
const currentStep = z.object({ title: label, slotIds })
const schema = z.object({
  schemaVersion: z.literal(1),
  id: z.uuid(),
  project: label,
  taskId: label,
  title: label,
  status: z.enum(['running', 'passed', 'failed']),
  startedAt: time,
  updatedAt: time,
  wallMs: duration.optional(),
  total: z.number().int().positive().max(200),
  slotIds,
  currentStep: currentStep.optional(),
  steps: z.array(currentStep.extend({
    status: z.enum(['passed', 'failed']),
    elapsedMs: duration,
    finishedAt: time
  })).max(200)
}).refine(task => task.steps.length <= task.total &&
  (task.status === 'running'
    ? task.wallMs === undefined
    : task.wallMs !== undefined && !task.currentStep) &&
  (task.status !== 'passed' ||
    (task.steps.length === task.total && task.steps.every(step => step.status === 'passed'))))

const filename = /^\d{13}-([\da-f-]{36})\.json$/
const maxBytes = 256 * 1024
const recentRuns = 40

async function readTask(path: string, id: string): Promise<ProjectTask | undefined> {
  try {
    const file = await open(path, 'r')
    try {
      const stat = await file.stat()
      if (!stat.isFile() || stat.size > maxBytes) return
      const buffer = Buffer.alloc(stat.size)
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0)
      const task = schema.safeParse(JSON.parse(buffer.toString('utf8', 0, bytesRead)))
      if (task.success && task.data.id === id) return task.data
    } finally {
      await file.close()
    }
  } catch {
    // A broken or disappearing snapshot leaves the other tasks readable.
  }
}

export async function listProjectTasks(userData: string): Promise<ProjectTask[]> {
  const directory = join(userData, 'project-tasks')
  const entries = await readdir(directory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  const snapshots = entries.flatMap(entry => {
    const match = entry.isFile() && filename.exec(entry.name)
    return match ? [{ name: entry.name, id: match[1] }] : []
  })
  // A writer may resume an older run after newer runs have filled the history window.
  const recent = snapshots.length <= recentRuns ? snapshots : (await Promise.all(snapshots.map(async entry => ({
    ...entry, modified: (await stat(join(directory, entry.name)).catch(() => null))?.mtimeMs ?? 0
  })))).sort((a,b) => b.modified - a.modified).slice(0, recentRuns)
  const tasks = await Promise.all(recent.map(({ name, id }) => readTask(join(directory, name), id)))
  return tasks.filter(task => task !== undefined).sort((a,b) => b.updatedAt - a.updatedAt)
}
