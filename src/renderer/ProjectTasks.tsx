import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import type { SlotState } from '../shared/contracts'
import type { ProjectTask } from '../shared/project-tasks'
import { useI18n } from './i18n'

const labels = {
  zh: { heading: '项目任务', running: '运行中', passed: '已通过', failed: '失败', local: '本机脚本',
    seats: '席位', inactiveSeat: '已结束', more: '展开全部', less: '收起', updated: '最后更新', stale: '进度长时间未更新',
    start: '开始时间', receipt: '步骤回执', current: '当前步骤', seconds: '秒', upcoming: '等待步骤结果', unavailable: '任务记录已移出近期列表',
    progress: '步骤进度', duration: '整批耗时', carrier: '执行载体', details: '详情' },
  en: { heading: 'Project tasks', running: 'Running', passed: 'Passed', failed: 'Failed', local: 'Local script',
    seats: 'Seats', inactiveSeat: 'Ended', more: 'Show all', less: 'Show fewer', updated: 'Last update', stale: 'No recent progress update',
    start: 'Started', receipt: 'Step results', current: 'Current step', seconds: 's', upcoming: 'Waiting for step results', unavailable: 'This run is no longer in the recent list',
    progress: 'Progress', duration: 'Duration', carrier: 'Runner', details: 'Details' },
  ja: { heading: 'プロジェクトタスク', running: '実行中', passed: '成功', failed: '失敗', local: 'ローカルスクリプト',
    seats: 'シート', inactiveSeat: '終了', more: 'すべて表示', less: '折りたたむ', updated: '最終更新', stale: '進捗の更新がありません',
    start: '開始時刻', receipt: 'ステップの結果', current: '現在のステップ', seconds: '秒', upcoming: 'ステップの結果待ち', unavailable: '最近の一覧から外れました',
    progress: '進捗', duration: '所要時間', carrier: '実行環境', details: '詳細' }
}

export type SlotTaskActivity = {
  taskId: string
  taskTitle: string
  state: 'running' | 'passed' | 'failed'
  text: string
  detailsLabel: string
}

export function activityForSlot(tasks: ProjectTask[], slotId: string, lang: 'zh' | 'en' | 'ja'): SlotTaskActivity | undefined {
  const running = tasks.find(task =>
    task.status === 'running' && (task.currentStep?.slotIds.includes(slotId) || task.slotIds.includes(slotId)))
  const matched = running ?? tasks.find(task => task.slotIds.includes(slotId))
  if (!matched) return undefined
  const activeOnSeat = matched.status === 'running' && matched.currentStep?.slotIds.includes(slotId)
  const seatSteps = matched.steps.filter(step => step.slotIds.includes(slotId))
  const latestSeatStep = seatSteps[seatSteps.length - 1]
  const state: 'running' | 'passed' | 'failed' = activeOnSeat
    ? 'running'
    : latestSeatStep?.status ?? matched.status
  const text = activeOnSeat
    ? matched.currentStep!.title
    : latestSeatStep
      ? latestSeatStep.title
      : matched.currentStep?.title ?? matched.title
  return {
    taskId: matched.id,
    taskTitle: matched.title,
    state,
    text,
    detailsLabel: labels[lang].details
  }
}

function elapsed(ms: number | undefined, seconds: string) {
  if (ms === undefined) return ''
  return ms < 1000 ? `${Math.round(ms * 10) / 10} ms` : `${(ms / 1000).toFixed(1)} ${seconds}`
}

function StepProgressBar({ task }: { task: ProjectTask }) {
  if (task.total > 20) {
    const ratio = Math.min(100, Math.round((task.steps.length / task.total) * 100))
    return <span className="project-task-meter" aria-hidden="true">
      <span className="project-task-meter-fill" data-state={task.status} style={{ width: `${ratio}%` }} />
    </span>
  }
  return <span className="project-task-segments" aria-hidden="true">
    {Array.from({ length: task.total }, (_, index) => {
      const done = task.steps[index]
      const state = done ? done.status : (task.status === 'running' && index === task.steps.length ? 'running' : 'pending')
      return <span key={index} className="project-task-seg" data-state={state} />
    })}
  </span>
}

export function useProjectTasks(enabled: boolean) {
  const [tasks, setTasks] = useState<ProjectTask[]>([])
  useEffect(() => {
    if (!enabled) return
    let stopped = false
    let timer: ReturnType<typeof setTimeout>
    async function poll() {
      if (!document.hidden) {
        try {
          const snapshots = await window.nagi.projectTasks()
          if (!stopped) setTasks(snapshots)
        } catch {
          // An unavailable reader must not interrupt the seat overview.
        }
      }
      if (!stopped) timer = setTimeout(poll, 1000)
    }
    void poll()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [enabled])
  return tasks
}

export function ProjectTaskList({ tasks, slots, slotTitle, activeId, open, onFocusSeat }: {
  tasks: ProjectTask[]
  slots: SlotState[]
  slotTitle(slot: SlotState): string
  activeId?: string
  open(id: string): void
  onFocusSeat(slotId: string): void
}) {
  const { lang } = useI18n()
  const copy = labels[lang]
  const [expanded, setExpanded] = useState(false)
  if (!tasks.length) return null
  const now = Date.now()
  const seatLabels = new Map(slots.map(slot => [slot.slot_id, slotTitle(slot)]))
  const ordered = tasks.toSorted((a, b) => Number(b.status === 'running') - Number(a.status === 'running'))
  return <section className="project-tasks" aria-label={copy.heading}>
    <div className="project-tasks-heading">
      <h2>{copy.heading} <span className="project-tasks-count">{tasks.length}</span></h2>
      {tasks.length > 2 && <button type="button" className="text-btn project-tasks-toggle" aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}>{expanded ? copy.less : copy.more}</button>}
    </div>
    <div className="project-tasks-list">
      {(expanded ? ordered : ordered.slice(0, 2)).map(task => {
        const stale = task.status === 'running' && now - task.updatedAt >= 120_000
        const wallMs = task.wallMs ?? Math.max(0, (stale ? task.updatedAt : now) - task.startedAt)
        const lastStep = task.steps[task.steps.length - 1]
        const summaryText = task.currentStep?.title ?? lastStep?.title
        const visibleSeats = task.slotIds.slice(0, 2)
        const extraSeats = task.slotIds.length - visibleSeats.length
        return <div key={task.id}
          role="button"
          tabIndex={0}
          className="project-task-row"
          data-state={task.status}
          data-active={activeId === task.id || undefined}
          onClick={() => open(task.id)}
          onKeyDown={event => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              open(task.id)
            }
          }}>
          <span className="project-task-row-top">
            <span className="project-task-title-wrap">
              <span className="project-task-dot" data-state={task.status} aria-hidden="true" />
              <strong title={task.title}>{task.title}</strong>
            </span>
            <span className="project-task-numbers">
              <b>{task.steps.length}/{task.total}</b>
              <span aria-hidden="true">·</span>
              <span>{elapsed(wallMs, copy.seconds)}</span>
            </span>
          </span>
          <StepProgressBar task={task} />
          {summaryText && <span className="project-task-summary" data-state={task.status}>
            <span title={summaryText}>{summaryText}</span>
            {stale && <span className="project-task-stale">{copy.stale}</span>}
          </span>}
          <span className="project-task-row-foot">
            <span className="project-task-chip-group">
              {task.slotIds.length > 0 ? <>
                {visibleSeats.map(id => {
                  const live = seatLabels.get(id)
                  return live
                    ? <button type="button" key={id} className="project-task-chip is-seat is-clickable"
                        onClick={event => { event.stopPropagation(); onFocusSeat(id) }}>{live}</button>
                    : <span key={id} className="project-task-chip is-ended">{id} · {copy.inactiveSeat}</span>
                })}
                {extraSeats > 0 && <span className="project-task-chip is-ended">+{extraSeats}</span>}
              </> : <span className="project-task-chip is-local">{copy.local}</span>}
            </span>
            <span className="project-task-foot-right">
              <span className="project-task-status" data-state={task.status}>{copy[task.status]}</span>
              <svg className="project-task-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
                <path d="m9 6 6 6-6 6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </span>
          </span>
        </div>
      })}
    </div>
  </section>
}

export function ProjectTaskDrawer({ task, slots, slotTitle, beside, width, close, onFocusSeat }: {
  task?: ProjectTask; slots: SlotState[]; slotTitle(slot: SlotState): string;
  beside: boolean; width: number; close(): void; onFocusSeat(slotId: string): void
}) {
  const { lang, t } = useI18n()
  const copy = labels[lang]
  const drawer = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const panel = drawer.current
    if (!panel) return
    if (beside) panel.show()
    else panel.showModal()
    return () => panel.close()
  }, [beside])
  const format = new Intl.DateTimeFormat(lang, { dateStyle: 'short', timeStyle: 'medium' })
  const seatLabels = new Map(slots.map(slot => [slot.slot_id, slotTitle(slot)]))
  const renderSeatChip = (id: string) => {
    const live = seatLabels.get(id)
    if (live) {
      return <button type="button" key={id} className="project-task-chip is-seat is-clickable"
        onClick={() => onFocusSeat(id)}>{live}</button>
    }
    return <span key={id} className="project-task-chip is-ended">{id} · {copy.inactiveSeat}</span>
  }
  const now = Date.now()
  const wallMs = task ? (task.wallMs ?? Math.max(0, now - task.startedAt)) : undefined

  return <dialog ref={drawer} className="dialog settings-drawer project-task-drawer" aria-label={copy.heading}
    data-beside={beside} style={{ '--settings-width': `${width}px` } as CSSProperties}
    onCancel={event => { event.preventDefault(); close() }}
    onClick={event => { if (!beside && event.target === event.currentTarget) close() }}>
    <header className="project-task-drawer-head">
      <div className="project-task-head-copy">
        <div className="project-task-eyebrow">
          <span>{task ? `${task.project} · ${task.taskId}` : copy.heading}</span>
        </div>
        <div className="project-task-title-line">
          <h2>{task?.title ?? copy.unavailable}</h2>
          {task && <span className="project-task-status-pill" data-state={task.status}>
            <span className="project-task-dot" data-state={task.status} aria-hidden="true" />
            {copy[task.status]}
          </span>}
        </div>
      </div>
      <button type="button" autoFocus className="icon-button settings-close" aria-label={t.close} title={t.close} onClick={close}>
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
          <path d="m6 6 12 12M6 18 18 6" strokeLinecap="round" />
        </svg>
      </button>
    </header>
    {task && <div className="project-task-body">
      <div className="pref-group project-task-summary-card">
        <div className="project-task-stats">
          <div className="project-task-stat">
            <span>{copy.progress}</span>
            <strong>{task.steps.length} / {task.total}</strong>
          </div>
          <div className="project-task-stat">
            <span>{copy.duration}</span>
            <strong>{elapsed(wallMs, copy.seconds) || '—'}</strong>
          </div>
          <div className="project-task-stat">
            <span>{copy.carrier}</span>
            <strong>{task.slotIds.length ? `${copy.seats} ${task.slotIds.length}` : copy.local}</strong>
          </div>
        </div>
        <div className="project-task-summary-bar">
          <StepProgressBar task={task} />
        </div>
        <div className="project-task-meta-band">
          <div className="project-task-seats">
            {task.slotIds.length
              ? task.slotIds.map(renderSeatChip)
              : <span className="project-task-chip is-local">{copy.local}</span>}
          </div>
          <dl className="project-task-times">
            <div><dt>{copy.start}</dt><dd>{format.format(task.startedAt)}</dd></div>
            <div><dt>{copy.updated}</dt><dd>{format.format(task.updatedAt)}</dd></div>
          </dl>
        </div>
      </div>

      {task.status === 'running' && <div className="project-task-current" role="status">
        <div className="project-task-current-top">
          <span className="project-task-dot" data-state="running" aria-hidden="true" />
          <strong>{copy.current}</strong>
        </div>
        <p>{task.currentStep ? task.currentStep.title : copy.upcoming}</p>
        {!!task.currentStep?.slotIds.length && <div className="project-task-seats">
          {task.currentStep.slotIds.map(renderSeatChip)}
        </div>}
      </div>}

      <div className="pref-heading project-task-steps-head">
        <span>{copy.receipt}</span>
        <span className="pref-meta-text">{task.steps.length} / {task.total}</span>
      </div>
      <div className="pref-group">
        {task.steps.length ? <ol className="project-task-steps">
          {task.steps.map((step, index) => <li key={index} data-state={step.status}>
            <span className="project-task-step-mark" data-state={step.status} aria-hidden="true">
              {step.status === 'passed' ? '✓' : '✕'}
            </span>
            <div className="project-task-step-main">
              <strong>{step.title}</strong>
              {!!step.slotIds.length && <div className="project-task-step-seats">
                {step.slotIds.map(renderSeatChip)}
              </div>}
            </div>
            <div className="project-task-step-meta">
              <span className="project-task-step-ms" title={format.format(step.finishedAt)}>{elapsed(step.elapsedMs, copy.seconds)}</span>
              <span className="project-task-status" data-state={step.status}>{copy[step.status]}</span>
            </div>
          </li>)}
        </ol> : <p className="project-task-empty">{copy.upcoming}</p>}
      </div>
    </div>}
  </dialog>
}
