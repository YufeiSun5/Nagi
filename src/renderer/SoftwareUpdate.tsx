import { useEffect, useState } from 'react'
import type { UpdateState } from '../shared/desktop'

export function SoftwareUpdate() {
  const [state, setState] = useState<UpdateState>()
  const [issue, setIssue] = useState('')
  useEffect(() => {
    let active = true
    const refresh = () => window.nagi.updateState().then(next => { if (active) setState(next) })
      .catch(() => { if (active) setIssue('无法读取更新状态。') })
    void refresh()
    const timer = setInterval(refresh, 700)
    return () => { active = false; clearInterval(timer) }
  }, [])
  if (!state) return issue ? <p role="alert">{issue}</p> : null
  const busy = ['checking', 'downloading', 'installing'].includes(state.phase)
  const install = state.phase === 'available' && state.installable
  const status = {
    idle: '从 GitHub 检查正式发行版', checking: '正在检查 GitHub…', current: '当前已是最新版本',
    available: state.installable ? '下载完成后将关闭 Nagi，安装并重新打开。' : '请在 Windows x64 正式版中安装更新。',
    downloading: '正在下载 ' + Math.floor(state.received * 100 / (state.total || 1)) + '%',
    installing: '正在退出并安装更新…', error: '检查更新失败'
  }[state.phase]
  return <div className="pref-group pref-card" aria-label="软件更新">
    <div className="pref-info"><strong>Nagi {state.current}</strong>
      <span role="status">{state.phase === 'available' && '可用版本 ' + state.latest + '。'}{status}</span></div>
    <button type="button" className="pack-btn" disabled={busy} onClick={async () => {
      setIssue('')
      try {
        if (install) await window.nagi.installUpdate()
        else setState(await window.nagi.checkUpdate())
      } catch (error) { setIssue((error as Error).message.replace(/^.*?Error: /, '')) }
    }}>{install ? '安装更新并重启' : '检查更新'}</button>
    {(issue || state.error) && <p className="drawer-issue" role="alert">{issue || state.error}</p>}
  </div>
}
