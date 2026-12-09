import { useEffect, useRef, useState } from 'react'
import type { UpdateState } from '../shared/desktop'
import { useI18n } from './i18n'

function formatSize(bytes: number) {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function formatSpeed(bytesPerSec: number) {
  if (bytesPerSec < 1024) return `${bytesPerSec} B/s`
  if (bytesPerSec < 1024 * 1024) return `${(bytesPerSec / 1024).toFixed(0)} KB/s`
  return `${(bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`
}

export function useSoftwareUpdate(enabled: boolean) {
  const [state, setState] = useState<UpdateState>()
  useEffect(() => {
    if (!enabled) return
    let active = true
    let notified = false
    const unsubscribe = window.nagi.subscribeUpdate(next => { notified = true; setState(next) })
    void window.nagi.updateState().then(next => { if (active && !notified) setState(next) }).catch(() => {})
    return () => { active = false; unsubscribe() }
  }, [enabled])
  return state
}

export function UpdateCheck({ onAvailable }: { onAvailable(): void }) {
  const { t } = useI18n()
  const [checking, setChecking] = useState(false)
  const [current, setCurrent] = useState(false)
  const label = checking ? t.updateChecking : current ? t.updateLatestShort : t.updateCheck
  const tooltip = checking ? t.updateChecking : current ? t.updateLatestTip : t.updateCheck
  return <button className="text-btn update-check" disabled={checking} type="button"
    aria-label={tooltip} title={tooltip} data-checking={checking || undefined} data-current={current || undefined}
    onClick={async () => {
      setChecking(true)
      setCurrent(false)
      try {
        const state = await window.nagi.checkUpdate()
        if (state.phase === 'available') onAvailable()
        setCurrent(state.phase === 'current')
      } catch { /* Offline checks stay quiet. */ }
      finally { setChecking(false) }
    }}>
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {current ? <path d="m5 12 4 4L19 6" /> : <path d="M20 5v5h-5m5 0a8 8 0 1 0 .1 4" />}
    </svg>
    <span>{label}</span>
  </button>
}

export function SoftwareUpdate({ state, close }: { state: UpdateState; close(): void }) {
  const { t } = useI18n()
  const versions = state.versions ?? []
  const [latest, ...other] = versions
  const [pending, setPending] = useState('')
  const [cancelling, setCancelling] = useState(false)
  const [progress, setProgress] = useState<{ pct: number; received: number; total: number; speed?: number; retrying?: number }>({
    pct: 0, received: 0, total: 0
  })
  const [error, setError] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => { dialog.current?.showModal() }, [])
  useEffect(() => {
    if (!pending) return
    let active = true
    const poll = () => {
      void window.nagi.updateState().then(next => {
        if (!active) return
        const total = next.total ?? 0
        const pct = total > 0 ? Math.min(100, Math.floor(next.received * 100 / total)) : 0
        setProgress({ pct, received: next.received, total, speed: next.speed, retrying: next.retrying })
      }).catch(() => {})
    }
    poll()
    const timer = setInterval(poll, 350)
    return () => { active = false; clearInterval(timer) }
  }, [pending])
  async function install(version: string) {
    setError('')
    setCancelling(false)
    setProgress({ pct: 0, received: 0, total: 0 })
    setPending(version)
    try {
      const started = await window.nagi.installUpdate(version)
      if (!started) setPending('')
    } catch (e) {
      setError((e as Error).message.replace(/^.*?Error: /, ''))
      setPending('')
    } finally {
      setCancelling(false)
    }
  }
  async function cancelDownload() {
    if (!pending || cancelling) return
    setCancelling(true)
    try { await window.nagi.cancelUpdate() }
    catch { /* Best-effort cancel. */ }
  }
  if (!latest) return null
  const notes = (item: typeof latest, isHero = false) => <>
    <div className="release-notes">{item.notes || t.updateNoNotes}</div>
    {pending === item.version && <>
      <div className="update-progress" aria-hidden="true">
        <i style={{ width: `${progress.pct}%` }} />
      </div>
      {(progress.total > 0 || progress.retrying) && <div className="update-progress-meta">
        <span>{progress.total > 0 ? `${formatSize(progress.received)} / ${formatSize(progress.total)}` : ''}</span>
        <span>
          {progress.retrying
            ? t.updateRetrying(progress.retrying)
            : progress.speed !== undefined && progress.speed > 0 ? formatSpeed(progress.speed) : ''}
        </span>
      </div>}
    </>}
    {state.installable && <button type="button" className={isHero ? 'pack-btn btn-hero' : 'pack-btn'} disabled={!!pending}
      onClick={() => void install(item.version)}>{pending === item.version ? t.updateDownloading(progress.pct) : t.updateInstallRestart(item.version)}</button>}
  </>
  return <dialog className="dialog" ref={dialog} aria-label={t.updateTitle} onCancel={e => {
    e.preventDefault()
    if (pending) void cancelDownload()
    else close()
  }}>
    <div className="dialog-header update-dialog-head">
      <div>
        <h2>{t.updateTitle}</h2>
        <p className="dialog-subtitle">{t.updateCurrent(state.current)}</p>
      </div>
      <span className="live-badge" data-ready="true">{t.updateAvailableBadge}</span>
    </div>
    <div className="update-panel">
      <section className="latest-release">
        <h3>Nagi {latest.version} <small className="release-latest-tag">{t.updateLatestTag}</small></h3>
        {notes(latest, true)}
      </section>
      {other.length > 0 && <details className="other-releases"><summary>{t.updateOtherVersions(other.length)}</summary>
        {other.map(item => <details key={item.version}><summary>Nagi {item.version}</summary>{notes(item)}</details>)}
      </details>}
      {error && <p role="alert" className="drawer-issue">{error}</p>}
      <div className="update-footer">
        {pending
          ? <button type="button" className="pack-btn btn-ghost" disabled={cancelling} onClick={() => void cancelDownload()}>{t.updateCancelDownload}</button>
          : <button type="button" className="pack-btn btn-ghost" onClick={close}>{t.close}</button>}
      </div>
    </div>
  </dialog>
}
