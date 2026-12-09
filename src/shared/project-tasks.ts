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
