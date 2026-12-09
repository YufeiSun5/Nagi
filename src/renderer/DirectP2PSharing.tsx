import { useEffect, useRef, useState } from 'react'
import {
  CHINA_STUN_SERVERS,
  INLINE_SHARE_MAX_BYTES,
  P2P_CHUNK_BYTES,
  P2P_MAX_BYTES,
  decodeInlineShare,
  decodeSignalToken,
  detectP2PTokenKind,
  encodeInlineShare,
  encodeSignalToken,
  type P2PBundleMeta
} from '../packs/p2p-codec'
import { useI18n } from './i18n'
import type { PendingPackImport } from './PackProductTransfer'

export type DirectP2PController = ReturnType<typeof useDirectP2P>

type BundleBuffer = P2PBundleMeta & { data: Uint8Array }

async function waitForIceGathering(pc: RTCPeerConnection, timeoutMs = 3500): Promise<void> {
  if (pc.iceGatheringState === 'complete') return
  await new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer)
      pc.removeEventListener('icegatheringstatechange', onChange)
      resolve()
    }
    const onChange = () => {
      if (pc.iceGatheringState === 'complete') finish()
    }
    const timer = setTimeout(finish, timeoutMs)
    pc.addEventListener('icegatheringstatechange', onChange)
  })
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

export function useDirectP2P() {
  const { t } = useI18n()
  const [mode, setMode] = useState<'off' | 'sending-inline' | 'sending-webrtc' | 'receiving'>('off')
  const [busy, setBusy] = useState(false)
  const [bundle, setBundle] = useState<BundleBuffer | null>(null)
  const [inlineToken, setInlineToken] = useState('')
  const [offerToken, setOfferToken] = useState('')
  const [answerToken, setAnswerToken] = useState('')
  const [progress, setProgress] = useState<number | null>(null)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')

  const pcRef = useRef<RTCPeerConnection | null>(null)
  const dcRef = useRef<RTCDataChannel | null>(null)

  function teardownPeer() {
    try { dcRef.current?.close() } catch { /* ignore */ }
    try { pcRef.current?.close() } catch { /* ignore */ }
    dcRef.current = null
    pcRef.current = null
  }

  function closeAll(keepStatus = false) {
    teardownPeer()
    setMode('off')
    setBusy(false)
    setBundle(null)
    setInlineToken('')
    setOfferToken('')
    setAnswerToken('')
    setProgress(null)
    setError('')
    if (!keepStatus) setStatus('')
  }

  useEffect(() => () => teardownPeer(), [])

  async function openWebRtcSender(target: BundleBuffer) {
    teardownPeer()
    setMode('sending-webrtc')
    setBusy(true)
    setError('')
    setStatus(t.p2pStatusGathering)
    setOfferToken('')
    setProgress(null)
    try {
      const pc = new RTCPeerConnection({ iceServers: CHINA_STUN_SERVERS })
      pcRef.current = pc
      const dc = pc.createDataChannel('nagi-pack', { ordered: true })
      dc.binaryType = 'arraybuffer'
      dcRef.current = dc

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
          setError('点对点连接已中断（可能受对称型 NAT 限制），小包可改用单口令秒传。')
          teardownPeer()
        }
      }

      dc.onopen = () => {
        void (async () => {
          try {
            const meta: P2PBundleMeta = {
              kind: target.kind,
              name: target.name,
              packId: target.packId,
              version: target.version,
              sha256: target.sha256,
              bytes: target.data.byteLength
            }
            dc.send(JSON.stringify({ type: 'meta', meta }))
            dc.bufferedAmountLowThreshold = P2P_CHUNK_BYTES * 2
            let offset = 0
            while (offset < target.data.byteLength) {
              if (dc.readyState !== 'open') throw new Error('传输通道已关闭。')
              if (dc.bufferedAmount > P2P_CHUNK_BYTES * 8) {
                await new Promise<void>((resolve) => {
                  const done = () => { dc.removeEventListener('bufferedamountlow', done); resolve() }
                  dc.addEventListener('bufferedamountlow', done)
                })
              }
              const end = Math.min(offset + P2P_CHUNK_BYTES, target.data.byteLength)
              const slice = target.data.subarray(offset, end)
              const copy = new Uint8Array(slice.byteLength)
              copy.set(slice)
              dc.send(copy.buffer)
              offset = end
              const pct = Math.min(100, Math.round((offset / target.data.byteLength) * 100))
              setProgress(pct)
              setStatus(t.p2pStatusSending(pct))
            }
            dc.send(JSON.stringify({ type: 'eof' }))
          } catch (err) {
            setError((err as Error).message || '直连发送失败。')
            teardownPeer()
          }
        })()
      }

      dc.onmessage = (event) => {
        if (typeof event.data !== 'string') return
        try {
          const msg = JSON.parse(event.data) as { type?: string }
          if (msg.type === 'ack') {
            setStatus(t.p2pStatusSent)
            closeAll(true)
          }
        } catch { /* ignore */ }
      }

      const offer = await pc.createOffer()
      await pc.setLocalDescription(offer)
      await waitForIceGathering(pc)
      const sdp = pc.localDescription?.sdp
      if (!sdp) throw new Error('未能生成 P2P 连接描述。')
      const token = await encodeSignalToken('offer', {
        sdp,
        meta: {
          kind: target.kind,
          name: target.name,
          packId: target.packId,
          version: target.version,
          sha256: target.sha256,
          bytes: target.data.byteLength
        }
      })
      setOfferToken(token)
      setStatus(t.p2pStatusWaitingAnswer)
    } catch (err) {
      setError((err as Error).message.replace(/^.*?Error: /, ''))
      teardownPeer()
    } finally {
      setBusy(false)
    }
  }

  async function startShare(productId: string, packIds: string[]) {
    teardownPeer()
    setBusy(true)
    setError('')
    setStatus('')
    setInlineToken('')
    setOfferToken('')
    setProgress(null)
    try {
      const exported = await window.nagi.p2pExportBundle(productId, packIds)
      const bytes = exported.bytes instanceof Uint8Array ? exported.bytes : new Uint8Array(exported.bytes)
      const nextBundle: BundleBuffer = {
        kind: exported.kind,
        name: exported.name,
        packId: exported.packId,
        version: exported.version,
        sha256: exported.sha256,
        bytes: bytes.byteLength,
        data: bytes
      }
      setBundle(nextBundle)
      if (bytes.byteLength <= INLINE_SHARE_MAX_BYTES) {
        const token = await encodeInlineShare(nextBundle)
        setInlineToken(token)
        setMode('sending-inline')
      } else {
        await openWebRtcSender(nextBundle)
      }
    } catch (err) {
      setError((err as Error).message.replace(/^.*?Error: /, ''))
      setMode('off')
    } finally {
      setBusy(false)
    }
  }

  async function switchToWebRtc() {
    if (!bundle) return
    await openWebRtcSender(bundle)
  }

  async function switchToInline() {
    if (!bundle || bundle.data.byteLength > INLINE_SHARE_MAX_BYTES) return
    teardownPeer()
    setBusy(true)
    setError('')
    try {
      setInlineToken(await encodeInlineShare(bundle))
      setMode('sending-inline')
      setStatus('')
    } catch (err) {
      setError((err as Error).message.replace(/^.*?Error: /, ''))
    } finally {
      setBusy(false)
    }
  }

  async function applyAnswer(rawAnswer: string) {
    const pc = pcRef.current
    if (!pc) {
      setError('当前没有活跃的 P2P 分享会话。')
      return
    }
    setBusy(true)
    setError('')
    setStatus(t.p2pStatusConnecting)
    try {
      const { sdp } = await decodeSignalToken('answer', rawAnswer)
      await pc.setRemoteDescription({ type: 'answer', sdp })
    } catch (err) {
      setError((err as Error).message.replace(/^.*?Error: /, ''))
    } finally {
      setBusy(false)
    }
  }

  function toggleReceive() {
    if (mode === 'receiving') {
      closeAll()
    } else {
      teardownPeer()
      setError('')
      setStatus('')
      setAnswerToken('')
      setProgress(null)
      setMode('receiving')
    }
  }

  async function handleReceiveInput(
    rawToken: string,
    onInstalled: () => void,
    onReview: (review: PendingPackImport) => void
  ) {
    const tokenKind = detectP2PTokenKind(rawToken)
    if (!tokenKind || tokenKind === 'answer') {
      setError('请粘贴有效的分享口令 (nagi-share-v1:...) 或 P2P 邀请码 (nagi-p2p-offer-v1:...)。')
      return
    }
    setBusy(true)
    setError('')
    setStatus('')
    setAnswerToken('')
    setProgress(null)

    if (tokenKind === 'inline') {
      try {
        const decoded = await decodeInlineShare(rawToken)
        const result = await window.nagi.p2pStageReceived({
          kind: decoded.kind,
          expectedSha256: decoded.sha256,
          bytes: decoded.data
        })
        if (result.kind === 'product') {
          closeAll()
          onReview(result.review)
        } else {
          setStatus(t.p2pStatusReceived(result.pack.name, result.pack.version))
          closeAll(true)
          onInstalled()
        }
      } catch (err) {
        setError((err as Error).message.replace(/^.*?Error: /, ''))
      } finally {
        setBusy(false)
      }
      return
    }

    // WebRTC Offer path
    teardownPeer()
    setStatus(t.p2pStatusGathering)
    try {
      const { sdp } = await decodeSignalToken('offer', rawToken)
      const pc = new RTCPeerConnection({ iceServers: CHINA_STUN_SERVERS })
      pcRef.current = pc

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
          setError('点对点连接已断开（可能受对称型 NAT 限制），请重试或改用单口令/本地导入。')
          teardownPeer()
        }
      }

      pc.ondatachannel = (event) => {
        const dc = event.channel
        dc.binaryType = 'arraybuffer'
        dcRef.current = dc
        let meta: P2PBundleMeta | null = null
        const chunks: Uint8Array[] = []
        let receivedBytes = 0

        dc.onmessage = (msgEvent) => {
          if (typeof msgEvent.data === 'string') {
            try {
              const msg = JSON.parse(msgEvent.data) as { type?: string; meta?: P2PBundleMeta }
              if (msg.type === 'meta' && msg.meta) {
                if (msg.meta.bytes <= 0 || msg.meta.bytes > P2P_MAX_BYTES) {
                  throw new Error('声明的文件体积超出安全上限。')
                }
                meta = msg.meta
                setProgress(0)
                setStatus(t.p2pStatusReceiving(0))
              } else if (msg.type === 'eof' && meta) {
                const expectedMeta = meta
                void (async () => {
                  try {
                    const combined = new Uint8Array(receivedBytes)
                    let offset = 0
                    for (const part of chunks) {
                      combined.set(part, offset)
                      offset += part.byteLength
                    }
                    const result = await window.nagi.p2pStageReceived({
                      kind: expectedMeta.kind,
                      expectedSha256: expectedMeta.sha256,
                      bytes: combined
                    })
                    try { dc.send(JSON.stringify({ type: 'ack' })) } catch { /* ignore */ }
                    if (result.kind === 'product') {
                      closeAll()
                      onReview(result.review)
                    } else {
                      setStatus(t.p2pStatusReceived(result.pack.name, result.pack.version))
                      closeAll(true)
                      onInstalled()
                    }
                  } catch (err) {
                    setError((err as Error).message.replace(/^.*?Error: /, ''))
                    teardownPeer()
                  }
                })()
              }
            } catch (err) {
              setError((err as Error).message || '直连接收数据异常。')
              teardownPeer()
            }
            return
          }
          if (msgEvent.data instanceof ArrayBuffer && meta) {
            const part = new Uint8Array(msgEvent.data)
            receivedBytes += part.byteLength
            if (receivedBytes > meta.bytes || receivedBytes > P2P_MAX_BYTES) {
              setError('接收数据超过声明大小，已中止。')
              teardownPeer()
              return
            }
            chunks.push(part)
            const pct = Math.min(100, Math.round((receivedBytes / meta.bytes) * 100))
            setProgress(pct)
            setStatus(t.p2pStatusReceiving(pct))
          }
        }
      }

      await pc.setRemoteDescription({ type: 'offer', sdp })
      const answer = await pc.createAnswer()
      await pc.setLocalDescription(answer)
      await waitForIceGathering(pc)
      const localSdp = pc.localDescription?.sdp
      if (!localSdp) throw new Error('未能生成 P2P 回执码。')
      const token = await encodeSignalToken('answer', { sdp: localSdp })
      setAnswerToken(token)
      setStatus(t.p2pStatusConnecting)
    } catch (err) {
      setError((err as Error).message.replace(/^.*?Error: /, ''))
      teardownPeer()
    } finally {
      setBusy(false)
    }
  }

  return {
    mode,
    isReceiving: mode === 'receiving',
    isSending: mode === 'sending-inline' || mode === 'sending-webrtc',
    busy,
    bundle,
    inlineToken,
    offerToken,
    answerToken,
    progress,
    status,
    error,
    startShare,
    switchToWebRtc,
    switchToInline,
    applyAnswer,
    toggleReceive,
    handleReceiveInput,
    closeAll
  }
}

export function P2PReceivePanel({ p2p, onInstalled, onReview }: {
  p2p: DirectP2PController
  onInstalled(): void
  onReview(review: PendingPackImport): void
}) {
  const { t } = useI18n()
  const [input, setInput] = useState('')
  const [copied, setCopied] = useState(false)

  if (!p2p.isReceiving) return null
  const detected = detectP2PTokenKind(input)

  return <div className="lan-receive-panel p2p-panel pref-group" role="region" aria-label={t.p2pReceiveTitle}>
    <div className="lan-receive-head">
      <div className="lan-receive-title-group">
        <div className="lan-receive-title-line">
          <span className="p2p-dot" aria-hidden="true" />
          <strong>{t.p2pReceiveTitle}</strong>
        </div>
        <span className="lan-receive-sub">{t.p2pOffDesc}</span>
      </div>
      <button type="button" className="text-btn" disabled={p2p.busy} onClick={() => { setInput(''); p2p.closeAll() }}>
        {t.p2pStopClose}
      </button>
    </div>

    <div className="p2p-body">
      <textarea
        className="p2p-textarea"
        rows={3}
        placeholder={t.p2pReceivePlaceholder}
        value={input}
        disabled={p2p.busy || Boolean(p2p.answerToken)}
        onChange={(e) => setInput(e.target.value)}
      />
      {!p2p.answerToken && <div className="p2p-actions">
        <button
          type="button"
          className="primary compact-primary"
          disabled={p2p.busy || !input.trim()}
          onClick={() => void p2p.handleReceiveInput(input, onInstalled, onReview)}
        >
          {detected === 'offer' ? t.p2pCreateAnswer : t.p2pVerifyInstall}
        </button>
      </div>}

      {p2p.answerToken && <div className="p2p-token-card">
        <p className="p2p-hint">{t.p2pAnswerReadyHint}</p>
        <code className="p2p-code-preview">{p2p.answerToken.slice(0, 88)}…</code>
        <div className="p2p-actions">
          <button type="button" className="primary compact-primary" onClick={() => {
            void copyText(p2p.answerToken).then((ok) => {
              if (ok) { setCopied(true); setTimeout(() => setCopied(false), 1800) }
            })
          }}>
            {copied ? t.p2pCopied : t.p2pCopyAnswer}
          </button>
        </div>
      </div>}

      {p2p.progress !== null && <div className="p2p-progress-track" role="progressbar" aria-valuenow={p2p.progress} aria-valuemin={0} aria-valuemax={100}>
        <div className="p2p-progress-fill" style={{ width: `${p2p.progress}%` }} />
      </div>}
      {p2p.status && <p className="lan-notice-msg" role="status">{p2p.status}</p>}
      {p2p.error && <p className="drawer-issue lan-status-msg" role="alert">{p2p.error}</p>}
    </div>
  </div>
}

export function P2PSharePanel({ p2p }: { p2p: DirectP2PController }) {
  const { t } = useI18n()
  const [answerInput, setAnswerInput] = useState('')
  const [copied, setCopied] = useState(false)

  if (!p2p.isSending && !p2p.status && !p2p.error) return null
  if (!p2p.isSending) {
    return <>
      {p2p.status && <p className="lan-notice-msg" role="status">{p2p.status}</p>}
      {p2p.error && <p className="drawer-issue lan-status-msg" role="alert">{p2p.error}</p>}
    </>
  }

  const canInline = Boolean(p2p.bundle && p2p.bundle.data.byteLength <= INLINE_SHARE_MAX_BYTES)

  return <div className="lan-code p2p-share-card">
    <div className="lan-code-top">
      <div className="lan-code-meta">
        <span className="status-dot pack-transfer-badge" data-state="sharing">
          {p2p.mode === 'sending-inline' ? t.p2pInlineBadge : t.p2pWebRtcBadge}
        </span>
        {p2p.bundle && <span className="lan-code-pack">{p2p.bundle.name} · {Math.max(1, Math.round(p2p.bundle.bytes / 1024))} KB</span>}
      </div>
      <div className="lan-code-actions">
        {p2p.mode === 'sending-inline' && <button type="button" className="text-btn" disabled={p2p.busy} onClick={() => void p2p.switchToWebRtc()}>
          {t.p2pSwitchWebRtc}
        </button>}
        {p2p.mode === 'sending-webrtc' && canInline && <button type="button" className="text-btn" disabled={p2p.busy} onClick={() => void p2p.switchToInline()}>
          {t.p2pSwitchInline}
        </button>}
        <button type="button" className="text-btn text-btn-danger" disabled={p2p.busy} onClick={() => { setAnswerInput(''); p2p.closeAll() }}>
          {t.p2pStopClose}
        </button>
      </div>
    </div>

    {p2p.mode === 'sending-inline' && p2p.inlineToken && <div className="p2p-token-card">
      <p className="p2p-hint">{t.p2pInlineHint}</p>
      <code className="p2p-code-preview">{p2p.inlineToken.slice(0, 88)}…</code>
      <div className="p2p-actions">
        <button type="button" className="primary compact-primary" onClick={() => {
          void copyText(p2p.inlineToken).then((ok) => {
            if (ok) { setCopied(true); setTimeout(() => setCopied(false), 1800) }
          })
        }}>
          {copied ? t.p2pCopied : t.p2pCopyShareCode}
        </button>
      </div>
    </div>}

    {p2p.mode === 'sending-webrtc' && <div className="p2p-token-card">
      {p2p.offerToken && <>
        <p className="p2p-hint">{t.p2pStepOfferHint}</p>
        <code className="p2p-code-preview">{p2p.offerToken.slice(0, 88)}…</code>
        <div className="p2p-actions">
          <button type="button" className="primary compact-primary" onClick={() => {
            void copyText(p2p.offerToken).then((ok) => {
              if (ok) { setCopied(true); setTimeout(() => setCopied(false), 1800) }
            })
          }}>
            {copied ? t.p2pCopied : t.p2pCopyOffer}
          </button>
        </div>
        <textarea
          className="p2p-textarea"
          rows={2}
          placeholder={t.p2pAnswerPlaceholder}
          value={answerInput}
          disabled={p2p.busy}
          onChange={(e) => setAnswerInput(e.target.value)}
        />
        <div className="p2p-actions">
          <button type="button" className="primary compact-primary" disabled={p2p.busy || !answerInput.trim()} onClick={() => void p2p.applyAnswer(answerInput)}>
            {t.p2pConnectSend}
          </button>
        </div>
      </>}
      {p2p.progress !== null && <div className="p2p-progress-track" role="progressbar" aria-valuenow={p2p.progress} aria-valuemin={0} aria-valuemax={100}>
        <div className="p2p-progress-fill" style={{ width: `${p2p.progress}%` }} />
      </div>}
    </div>}

    {p2p.status && <p className="lan-notice-msg" role="status">{p2p.status}</p>}
    {p2p.error && <p className="drawer-issue lan-status-msg" role="alert">{p2p.error}</p>}
  </div>
}
