import { useEffect, useRef, useState } from 'react'
import type { UpdateState } from '../shared/desktop'
import { useI18n } from './i18n'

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
  const [progress, setProgress] = useState(0)
  const [error, setError] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => { dialog.current?.showModal() }, [])
  useEffect(() => {
    if (!pending) return
    let active = true
    const timer = setInterval(() => {
      void window.nagi.updateState().then(next => {
        if (active && next.total) setProgress(Math.min(100, Math.floor(next.received * 100 / next.total)))
      }).catch(() => {})
    }, 500)
    return () => { active = false; clearInterval(timer) }
  }, [pending])
  async function install(version: string) {
    setError('')
    setProgress(0)
    setPending(version)
    try { await window.nagi.installUpdate(version) }
    catch (e) { setError((e as Error).message.replace(/^.*?Error: /, '')); setPending('') }
  }
  if (!latest) return null
  const notes = (item: typeof latest, isHero = false) => <>
    <div className="release-notes">{item.notes || t.updateNoNotes}</div>
    {pending === item.version && <div className="update-progress" aria-hidden="true">
      <i style={{ width: `${progress}%` }} />
    </div>}
    {state.installable && <button type="button" className={isHero ? 'pack-btn btn-hero' : 'pack-btn'} disabled={!!pending}
      onClick={() => void install(item.version)}>{pending === item.version ? t.updateDownloading(progress) : t.updateInstallRestart(item.version)}</button>}
  </>
  return <dialog className="dialog" ref={dialog} aria-label={t.updateTitle} onCancel={e => { e.preventDefault(); if (!pending) close() }}>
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
        <button type="button" className="pack-btn btn-ghost" disabled={!!pending} onClick={close}>{t.close}</button>
      </div>
    </div>
  </dialog>
}
