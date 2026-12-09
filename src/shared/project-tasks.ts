export type ProjectTaskStep = {
  title: string
  slotIds: string[]
  status: 'passed' | 'failed'
  elapsedMs: number
  finishedAt: number
}

export type ProjectTask = {
  schemaVersion: 1
  id: string
  project: string
  taskId: string
  title: string
  status: 'running' | 'passed' | 'failed'
  startedAt: number
  updatedAt: number
  wallMs?: number
  total: number
  slotIds: string[]
  currentStep?: Pick<ProjectTaskStep, 'title' | 'slotIds'>
  steps: ProjectTaskStep[]
}

const completedTaskDisplayMs = 15 * 60_000

export function overviewProjectTasks(tasks: ProjectTask[], now: number): ProjectTask[] {
  const latestStart = new Map<string, number>()
  for (const task of tasks) {
    latestStart.set(task.project, Math.max(latestStart.get(task.project) ?? 0, task.startedAt))
  }
  return tasks.filter(task => task.status === 'running' ||
    (task.startedAt === latestStart.get(task.project) && now - task.updatedAt < completedTaskDisplayMs))
}
