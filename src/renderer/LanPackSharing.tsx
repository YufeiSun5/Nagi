import { useEffect, useState } from 'react'
import type { LanRole, LanShareState, PackSummary } from '../packs/types'

export function LanPackSharing({ packs, onInstalled }: { packs: PackSummary[]; onInstalled(): void }) {
  const [state, setState] = useState<LanShareState>()
  const [draftSender, setDraftSender] = useState(false)
  const [pack, setPack] = useState('')
  const [peer, setPeer] = useState('')
  const [pin, setPin] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  useEffect(() => {
    let alive = true
    const refresh = async () => {
      try {
        const value = await window.nagi.lanShare()
        if (alive) setState(value)
      } catch { if (alive) setNotice('无法读取局域网状态。') }
    }
    void refresh()
    const timer = setInterval(refresh, 1000)
    return () => { alive = false; clearInterval(timer) }
  }, [])

  const available = packs.filter(item => item.kind === 'site' && item.status !== 'unavailable')
  const role = draftSender ? 'sender' : state?.role ?? 'off'
  const selectedPack = available.find(item => item.id === (pack || state?.packId))?.id ?? available[0]?.id
  const offers = state?.offers ?? []
  const selectedPeer = offers.find(item => item.id === peer)?.id ?? offers[0]?.id
  useEffect(() => { setPin('') }, [selectedPeer])

  async function configure(next: LanRole, id?: string) {
    setBusy(true); setNotice(''); setPin(''); setPeer('')
    try {
      setState(await window.nagi.setLanShare(next, id))
      setDraftSender(false)
    } catch (e) { setNotice((e as Error).message.replace(/^.*?Error: /, '')) }
    finally { setBusy(false) }
  }

  async function receive() {
    if (!selectedPeer) return
    setBusy(true); setNotice('')
    try {
      const result = await window.nagi.receiveLanPack(selectedPeer, pin)
      setPin('')
      setNotice(`已安装 ${result.pack.name} v${result.pack.version}。` + (result.counted ? '' : '分享方未确认计数。'))
      onInstalled()
    } catch (e) { setNotice((e as Error).message.replace(/^.*?Error: /, '')) }
    finally { setBusy(false) }
  }
  return <section className="lan-share" aria-label="局域网分享">
    <div className="pref-heading"><span>局域网分享</span><span className="count-pill">已分享 {state?.count ?? 0} 次</span></div>
    <div className="pref-group lan-controls">
      <div className="lan-roles" role="group" aria-label="分享角色">
        {(['off', 'sender', 'receiver'] as const).map((value, i) =>
          <button type="button" key={value} className="pack-btn" aria-pressed={role === value} disabled={busy || !state}
            onClick={async () => {
              if (value === role) return
              if (value === 'sender') { await configure('off'); setDraftSender(true) }
              else await configure(value)
            }}>{['关闭', '分享方', '接收方'][i]}</button>)}
      </div>
      {role === 'sender' && <>
        {available.length > 0 ? <label>分享的能力包<select value={selectedPack} disabled={busy} onChange={e => setPack(e.target.value)}>
          {available.map(p => <option key={p.id} value={p.id}>{p.name} · {p.version}</option>)}</select></label>
          : <p>先导入要分享的 .nagi-pack 文件。</p>}
        {selectedPack && <button type="button" className="pack-btn" disabled={busy}
          onClick={() => void configure('sender', selectedPack)}>{state?.code ? (selectedPack === state.packId ? '更换验证码' : '分享所选能力包') : '开始分享'}</button>}
        {state?.code && <div className="lan-code">当前分享 · {state.packId}<span>四位验证码 <strong>{state.code}</strong></span></div>}
      </>}
      {role === 'receiver' && (offers.length ? <>
        <label>已发现的分享<select value={selectedPeer} disabled={busy} onChange={e => { setPeer(e.target.value); setPin('') }}>
          {offers.map(p => <option key={p.id} value={p.id}>{p.name} · {p.version} · {p.address}</option>)}</select></label>
        <label>分享方的四位验证码<input inputMode="numeric" autoComplete="off" maxLength={4} value={pin}
          onChange={e => setPin(e.target.value.replace(/\D/g, ''))} /></label>
        <button type="button" className="pack-btn" disabled={busy || pin.length !== 4} onClick={() => void receive()}>接收并安装</button>
      </> : <p role="status">正在扫描同一局域网中的分享方…</p>)}
      {(notice || state?.error) && <p role="status">{notice || state?.error}</p>}
    </div>
  </section>
}
