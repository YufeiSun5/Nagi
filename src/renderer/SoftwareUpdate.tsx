import { useEffect, useRef, useState } from 'react'
import type { UpdateState } from '../shared/desktop'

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
  const [checking, setChecking] = useState(false)
  const [current, setCurrent] = useState(false)
  return <button className="pack-btn update-check" disabled={checking} type="button" onClick={async () => {
    setChecking(true)
    setCurrent(false)
    try {
      const state = await window.nagi.checkUpdate()
      if (state.phase === 'available') onAvailable()
      setCurrent(state.phase === 'current')
    } catch { /* Offline checks stay quiet. */ }
    finally { setChecking(false) }
  }}>{checking ? '正在检查…' : current ? '已是最新版 · 再次检查' : '检查更新'}</button>
}

export function SoftwareUpdate({ state, close }: { state: UpdateState; close(): void }) {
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
  const notes = (item: typeof latest) => <>
    <div className="release-notes">{item.notes || '此发行版未提供更新说明。'}</div>
    {state.installable && <button type="button" className="pack-btn" disabled={!!pending}
      onClick={() => void install(item.version)}>{pending === item.version ? '下载中 ' + progress + '%' : '安装 ' + item.version + ' 并重启'}</button>}
  </>
  return <dialog className="dialog" ref={dialog} aria-label="版本更新" onCancel={e => { e.preventDefault(); if (!pending) close() }}>
    <h2>版本更新</h2><div className="update-panel">
    <small>当前版本 {state.current}</small>
    <section className="latest-release"><h3>Nagi {latest.version} <small>最新版</small></h3>{notes(latest)}</section>
    {other.length > 0 && <details className="other-releases"><summary>其他可更新版本（{other.length}）</summary>
      {other.map(item => <details key={item.version}><summary>Nagi {item.version}</summary>{notes(item)}</details>)}
    </details>}
    {error && <p role="alert" className="drawer-issue">{error}</p>}
    <button type="button" className="pack-btn" disabled={!!pending} onClick={close}>关闭</button>
  </div></dialog>
}
