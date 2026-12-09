import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import type { SlotState } from '../shared/contracts'
import type { ProjectTask } from '../shared/project-tasks'
import { useI18n } from './i18n'

const labels = {
  zh: { heading: '项目任务', running: '运行中', passed: '已通过', failed: '失败', local: '本机脚本',
    seats: '席位', inactiveSeat: '已结束', more: '更多', less: '收起', updated: '最后更新', stale: '进度长时间未更新',
    start: '开始时间', receipt: '步骤回执', current: '当前步骤', seconds: '秒', upcoming: '等待步骤结果', unavailable: '任务记录已移出近期列表' },
  en: { heading: 'Project tasks', running: 'Running', passed: 'Passed', failed: 'Failed', local: 'Local script',
    seats: 'Seats', inactiveSeat: 'Ended', more: 'More', less: 'Show fewer', updated: 'Last update', stale: 'No recent progress update',
    start: 'Started', receipt: 'Step results', current: 'Current step', seconds: 's', upcoming: 'Waiting for step results', unavailable: 'This run is no longer in the recent list' },
  ja: { heading: 'プロジェクトタスク', running: '実行中', passed: '成功', failed: '失敗', local: 'ローカルスクリプト',
    seats: 'シート', inactiveSeat: '終了', more: 'さらに表示', less: '折りたたむ', updated: '最終更新', stale: '進捗の更新がありません',
    start: '開始時刻', receipt: 'ステップの結果', current: '現在のステップ', seconds: '秒', upcoming: 'ステップの結果待ち', unavailable: '最近の一覧から外れました' }
}

function elapsed(ms: number | undefined, seconds: string) {
  if (ms === undefined) return ''
  return ms < 1000 ? `${Math.round(ms * 10) / 10} ms` : `${(ms / 1000).toFixed(1)} ${seconds}`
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

export function ProjectTaskList({ tasks, open }: { tasks: ProjectTask[]; open(id: string): void }) {
  const { lang } = useI18n()
  const copy = labels[lang]
  const [expanded, setExpanded] = useState(false)
  if (!tasks.length) return null
  const now = Date.now()
  const ordered = tasks.toSorted((a, b) => Number(b.status === 'running') - Number(a.status === 'running'))
  return <section className="project-tasks" aria-label={copy.heading}>
    <div className="project-tasks-heading">
      <h2>{copy.heading} <span>{tasks.length}</span></h2>
      {tasks.length > 2 && <button className="btn-ghost" aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}>{expanded ? copy.less : copy.more}</button>}
    </div>
    {(expanded ? ordered : ordered.slice(0, 2)).map(task => {
      const stale = task.status === 'running' && now - task.updatedAt >= 120_000
      const wallMs = task.wallMs ?? Math.max(0, (stale ? task.updatedAt : now) - task.startedAt)
      return <button type="button" key={task.id}
        className="project-task-row" onClick={() => open(task.id)}>
        <strong title={task.title}>{task.title}</strong>
        <span className="project-task-status" data-state={task.status}>{copy[task.status]}</span>
        <span className="project-task-summary">
          <span title={task.currentStep?.title}>{task.currentStep?.title ??
            (task.slotIds.length ? `${copy.seats} ${task.slotIds.length}` : copy.local)}</span>
          {stale && <span>{copy.stale}</span>}
        </span>
        <span className="project-task-numbers">
          {task.steps.length}/{task.total} · {elapsed(wallMs, copy.seconds)}
          {task.currentStep && task.slotIds.length > 0 && ` · ${copy.seats} ${task.slotIds.length}`}
        </span>
      </button>
    })}
  </section>
}

export function ProjectTaskDrawer({ task, slots, slotTitle, beside, width, close }: {
  task?: ProjectTask; slots: SlotState[]; slotTitle(slot: SlotState): string;
  beside: boolean; width: number; close(): void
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
  const seat = (id: string) => seatLabels.get(id) ?? `${id} · ${copy.inactiveSeat}`
  return <dialog ref={drawer} className="dialog settings-drawer project-task-drawer" aria-label={copy.heading}
    data-beside={beside} style={{ '--settings-width': `${width}px` } as CSSProperties}
    onCancel={event => { event.preventDefault(); close() }}
    onClick={event => { if (!beside && event.target === event.currentTarget) close() }}>
    <header>
      <div>
        <small>{task ? `${task.project} · ${task.taskId}` : copy.heading}</small>
        <h2>{task?.title ?? copy.unavailable}</h2>
      </div>
      <button type="button" autoFocus className="icon-button" aria-label={t.close} title={t.close} onClick={close}>
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          <path d="m6 6 12 12M6 18 18 6" strokeLinecap="round" />
        </svg>
      </button>
    </header>
    {task && <div className="project-task-body">
      <div className="project-task-overview">
        <span className="project-task-status" data-state={task.status}>{copy[task.status]}</span>
        <span>{task.steps.length}/{task.total}</span>
        {task.wallMs !== undefined && <strong>{elapsed(task.wallMs, copy.seconds)}</strong>}
      </div>
      <div className="project-task-seats">
        {task.slotIds.length ? task.slotIds.map(id => <span key={id}>{seat(id)}</span>) : <span>{copy.local}</span>}
      </div>
      <dl className="project-task-times">
        <div><dt>{copy.start}</dt><dd>{format.format(task.startedAt)}</dd></div>
        <div><dt>{copy.updated}</dt><dd>{format.format(task.updatedAt)}</dd></div>
      </dl>
      {task.status === 'running' && <p className="project-task-current">
        {task.currentStep ? `${copy.current} · ${task.currentStep.title}` : copy.upcoming}
        {task.currentStep?.slotIds.map(id => <span key={id}>{seat(id)}</span>)}
      </p>}
      <h3>{copy.receipt}</h3>
      <ol className="project-task-steps">
        {task.steps.map((step, index) => <li key={index}>
          <div><strong>{step.title}</strong>
            {!!step.slotIds.length && <small>{step.slotIds.map(seat).join(' · ')}</small>}
          </div>
          <span className="project-task-status" data-state={step.status}>{copy[step.status]}</span>
          <span title={format.format(step.finishedAt)}>{elapsed(step.elapsedMs, copy.seconds)}</span>
        </li>)}
      </ol>
    </div>}
  </dialog>
}
