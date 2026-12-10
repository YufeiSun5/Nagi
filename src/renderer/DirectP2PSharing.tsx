import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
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
import type { PackSummary } from '../packs/types'
import type { DirectShareAction } from '../shared/direct-share-settings'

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
          setError(t.p2pErrDisconnectedSend)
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
              if (dc.readyState !== 'open') throw new Error(t.p2pErrChannelClosed)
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
            setError((err as Error).message || t.p2pErrSendFailed)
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
      if (!sdp) throw new Error(t.p2pErrNoOffer)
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
      return { kind: 'offer', token }
    } catch (err) {
      const message = (err as Error).message.replace(/^.*?Error: /, '')
      setError(message)
      teardownPeer()
      return { error: message }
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
        return { kind: 'inline', token }
      }
      return await openWebRtcSender(nextBundle)
    } catch (err) {
      const message = (err as Error).message.replace(/^.*?Error: /, '')
      setError(message)
      setMode('off')
      return { error: message }
    } finally {
      setBusy(false)
    }
  }

  async function switchToWebRtc() {
    if (!bundle) return { error: t.p2pErrNoSession }
    return openWebRtcSender(bundle)
  }

  async function switchToInline() {
    if (!bundle || bundle.data.byteLength > INLINE_SHARE_MAX_BYTES) return { error: t.p2pErrNoSession }
    teardownPeer()
    setBusy(true)
    setError('')
    try {
      const token = await encodeInlineShare(bundle)
      setInlineToken(token)
      setMode('sending-inline')
      setStatus('')
      return { kind: 'inline', token }
    } catch (err) {
      const message = (err as Error).message.replace(/^.*?Error: /, '')
      setError(message)
      return { error: message }
    } finally {
      setBusy(false)
    }
  }

  async function applyAnswer(rawAnswer: string) {
    const pc = pcRef.current
    if (!pc) {
      setError(t.p2pErrNoSession)
      return { error: t.p2pErrNoSession }
    }
    setBusy(true)
    setError('')
    setStatus(t.p2pStatusConnecting)
    try {
      const { sdp } = await decodeSignalToken('answer', rawAnswer)
      await pc.setRemoteDescription({ type: 'answer', sdp })
      return { accepted: true }
    } catch (err) {
      const message = (err as Error).message.replace(/^.*?Error: /, '')
      setError(message)
      return { error: message }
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
    onInstalled: (pack: PackSummary) => void,
    onReview: (review: PendingPackImport) => void
  ) {
    const tokenKind = detectP2PTokenKind(rawToken)
    if (!tokenKind || tokenKind === 'answer') {
      setError(t.p2pErrInvalidToken)
      return { error: t.p2pErrInvalidToken }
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
          onInstalled(result.pack)
        }
        return result
      } catch (err) {
        const message = (err as Error).message.replace(/^.*?Error: /, '')
        setError(message)
        return { error: message }
      } finally {
        setBusy(false)
      }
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
          setError(t.p2pErrDisconnectedRecv)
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
                  throw new Error(t.p2pErrTooLarge)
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
                      onInstalled(result.pack)
                    }
                  } catch (err) {
                    setError((err as Error).message.replace(/^.*?Error: /, ''))
                    teardownPeer()
                  }
                })()
              }
            } catch (err) {
              setError((err as Error).message || t.p2pErrRecvData)
              teardownPeer()
            }
            return
          }
          if (msgEvent.data instanceof ArrayBuffer && meta) {
            const part = new Uint8Array(msgEvent.data)
            receivedBytes += part.byteLength
            if (receivedBytes > meta.bytes || receivedBytes > P2P_MAX_BYTES) {
              setError(t.p2pErrOverflow)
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
      if (!localSdp) throw new Error(t.p2pErrNoAnswer)
      const token = await encodeSignalToken('answer', { sdp: localSdp })
      setAnswerToken(token)
      setStatus(t.p2pStatusConnecting)
      return { kind: 'answer', token }
    } catch (err) {
      const message = (err as Error).message.replace(/^.*?Error: /, '')
      setError(message)
      teardownPeer()
      return { error: message }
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

const DirectShareContext = createContext<DirectP2PController | null>(null)

export function DirectShareProvider({ overview, children }: { overview: boolean; children: ReactNode }) {
  const controller = useDirectP2P()
  const current = useRef(controller)
  const received = useRef<{ pack: PackSummary } | { review: PendingPackImport } | null>(null)
  current.current = controller
  useEffect(() => {
    if (!overview || !window.nagi?.subscribeDirectShareCommand) return
    const run = async (action: DirectShareAction) => {
      const share = current.current
      switch (action.op) {
        case 'status': return { mode: share.mode, busy: share.busy, progress: share.progress, status: share.status, error: share.error, received: received.current }
        case 'start':
          received.current = null
          return share.startShare(action.product_id, action.pack_ids)
        case 'receive':
          received.current = null
          if (!share.isReceiving) share.toggleReceive()
          return share.handleReceiveInput(action.token, pack => { received.current = { pack } }, review => { received.current = { review } })
        case 'apply_answer': return share.applyAnswer(action.token)
        case 'use_webrtc': return share.switchToWebRtc()
        case 'use_inline': return share.switchToInline()
        case 'stop':
          share.closeAll()
          return { stopped: true }
      }
    }
    return window.nagi.subscribeDirectShareCommand(command => {
      void run(command.action).then(value => {
        if (value && 'error' in value && value.error) return window.nagi.reportDirectShareResult(command.id, { error: value.error })
        return window.nagi.reportDirectShareResult(command.id, { value })
      }, error => window.nagi.reportDirectShareResult(command.id, { error: String(error).slice(0, 1024) })).catch(() => undefined)
    })
  }, [overview])
  return <DirectShareContext.Provider value={controller}>{children}</DirectShareContext.Provider>
}

export function useDirectShareSettings() {
  const controller = useContext(DirectShareContext)
  if (!controller) throw Error('Direct sharing is unavailable')
  return controller
}

async function pasteText(): Promise<string> {
  try {
    return (await navigator.clipboard.readText()).trim()
  } catch {
    return ''
  }
}

function P2PGlobeIcon() {
  return <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" aria-hidden="true">
    <circle cx="12" cy="12" r="9" />
    <path d="M3.6 9h16.8M3.6 15h16.8M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
}

function P2PCopyIcon({ copied }: { copied: boolean }) {
  return <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {copied
      ? <path d="m5 12 4.5 4.5L19 7" />
      : <><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M15 9V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h3" /></>}
  </svg>
}

function P2PTokenPill({ token, label, copiedLabel, onCopied }: {
  token: string
  label: string
  copiedLabel: string
  onCopied?(): void
}) {
  const [copied, setCopied] = useState(false)
  const handleCopy = () => {
    void copyText(token).then((ok) => {
      if (ok) {
        setCopied(true)
        onCopied?.()
        setTimeout(() => setCopied(false), 1800)
      }
    })
  }
  return <div className="p2p-token-pill" data-copied={copied || undefined}>
    <button type="button" className="p2p-token-preview" title={label} onClick={handleCopy}>
      <svg className="p2p-token-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
        <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
      </svg>
      <code className="p2p-code-line">{token.slice(0, 64)}…</code>
    </button>
    <button type="button" className={copied ? 'p2p-copy-btn copied' : 'p2p-copy-btn'} onClick={handleCopy}>
      <P2PCopyIcon copied={copied} />
      <span>{copied ? copiedLabel : label}</span>
    </button>
  </div>
}

function P2PProgressCard({ progress, status }: { progress: number; status?: string }) {
  return <div className="p2p-progress-card">
    <div className="p2p-progress-head">
      <span className="p2p-progress-label">{status}</span>
      <span className="p2p-progress-pct">{progress}%</span>
    </div>
    <div className="p2p-progress-track" role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}>
      <div className="p2p-progress-fill" style={{ width: `${progress}%` }} />
    </div>
  </div>
}

export function P2PReceivePanel({ p2p, onInstalled, onReview }: {
  p2p: DirectP2PController
  onInstalled(): void
  onReview(review: PendingPackImport): void
}) {
  const { t } = useI18n()
  const [input, setInput] = useState('')

  if (!p2p.isReceiving) return null
  const trimmed = input.trim()
  const detected = trimmed ? detectP2PTokenKind(trimmed) : null
  const inputLocked = p2p.busy || Boolean(p2p.answerToken)

  return <div className="lan-receive-panel p2p-panel pref-group" role="region" aria-label={t.p2pReceiveTitle}>
    <div className="p2p-head">
      <div className="p2p-head-lead">
        <span className="p2p-icon-badge" aria-hidden="true"><P2PGlobeIcon /></span>
        <div className="lan-receive-title-group">
          <div className="lan-receive-title-line">
            <strong>{t.p2pReceiveTitle}</strong>
            <span className="p2p-live-pill">
              <span className="p2p-dot" aria-hidden="true" />P2P
            </span>
          </div>
          <span className="lan-receive-sub">{t.p2pOffDesc}</span>
        </div>
      </div>
      <button type="button" className="text-btn" disabled={p2p.busy} onClick={() => { setInput(''); p2p.closeAll() }}>
        {t.p2pStopClose}
      </button>
    </div>

    <div className="p2p-body">
      <div className="p2p-input-shell" data-locked={inputLocked || undefined} data-detected={detected ?? undefined}>
        <div className="p2p-input-bar">
          {detected === 'inline' ? <span className="p2p-detect-badge" data-kind="inline">{t.p2pDetectedInline}</span>
            : detected === 'offer' ? <span className="p2p-detect-badge" data-kind="offer">{t.p2pDetectedOffer}</span>
            : trimmed ? <span className="p2p-detect-badge" data-kind="invalid">{t.p2pDetectedUnknown}</span>
            : <span className="p2p-input-caption">{t.p2pStep1Receive}</span>}
          {!inputLocked && <div className="p2p-input-tools">
            {trimmed ? <button type="button" className="p2p-micro-btn" onClick={() => setInput('')}>{t.p2pClear}</button>
              : <button type="button" className="p2p-micro-btn" onClick={() => { void pasteText().then(val => { if (val) setInput(val) }) }}>{t.p2pPaste}</button>}
          </div>}
        </div>
        <textarea
          className="p2p-textarea"
          rows={3}
          placeholder={t.p2pReceivePlaceholder}
          value={input}
          disabled={inputLocked}
          onChange={(e) => setInput(e.target.value)}
        />
      </div>

      {!p2p.answerToken && <div className="p2p-actions">
        <button
          type="button"
          className="primary compact-primary p2p-cta-btn"
          disabled={p2p.busy || !trimmed}
          onClick={() => void p2p.handleReceiveInput(input, onInstalled, onReview)}
        >
          <span>{detected === 'offer' ? t.p2pCreateAnswer : t.p2pVerifyInstall}</span>
        </button>
      </div>}

      {p2p.answerToken && <div className="p2p-step-box">
        <div className="p2p-step-row">
          <span className="p2p-step-num" data-active="true">2</span>
          <p className="p2p-step-title">{t.p2pStep2Reply}</p>
        </div>
        <P2PTokenPill token={p2p.answerToken} label={t.p2pCopyAnswer} copiedLabel={t.p2pCopied} />
      </div>}

      {p2p.progress !== null && <P2PProgressCard progress={p2p.progress} status={p2p.status} />}
      {p2p.progress === null && p2p.status && <p className="lan-notice-msg p2p-status-inline" role="status">{p2p.status}</p>}
      {p2p.error && <p className="drawer-issue lan-status-msg" role="alert">{p2p.error}</p>}
    </div>
  </div>
}

export function P2PSharePanel({ p2p }: { p2p: DirectP2PController }) {
  const { t } = useI18n()
  const [answerInput, setAnswerInput] = useState('')
  const [offerCopied, setOfferCopied] = useState(false)

  useEffect(() => {
    setOfferCopied(false)
    setAnswerInput('')
  }, [p2p.offerToken, p2p.mode])

  if (!p2p.isSending && !p2p.status && !p2p.error) return null
  if (!p2p.isSending) {
    return <>
      {p2p.status && <p className="lan-notice-msg" role="status">{p2p.status}</p>}
      {p2p.error && <p className="drawer-issue lan-status-msg" role="alert">{p2p.error}</p>}
    </>
  }

  const canInline = Boolean(p2p.bundle && p2p.bundle.data.byteLength <= INLINE_SHARE_MAX_BYTES)
  const trimmedAnswer = answerInput.trim()
  const answerKind = trimmedAnswer ? detectP2PTokenKind(trimmedAnswer) : null

  return <div className="p2p-share-card">
    <div className="p2p-share-head">
      <div className="p2p-share-meta">
        <span className="status-dot pack-transfer-badge" data-state="sharing">
          {p2p.mode === 'sending-inline' ? t.p2pInlineBadge : t.p2pWebRtcBadge}
        </span>
        {p2p.bundle && <span className="p2p-bundle-chip">
          <strong>{p2p.bundle.name}</strong>
          <span>{Math.max(1, Math.round(p2p.bundle.bytes / 1024))} KB</span>
        </span>}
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

    {p2p.mode === 'sending-inline' && p2p.inlineToken && <div className="p2p-inline-box">
      <p className="p2p-hint">{t.p2pInlineHint}</p>
      <P2PTokenPill token={p2p.inlineToken} label={t.p2pCopyShareCode} copiedLabel={t.p2pCopied} />
    </div>}

    {p2p.mode === 'sending-webrtc' && <div className="p2p-stepper">
      {p2p.offerToken ? <>
        <div className="p2p-step-box">
          <div className="p2p-step-row">
            <span className="p2p-step-num" data-done={offerCopied || undefined} data-active={!offerCopied || undefined}>
              {offerCopied ? '✓' : '1'}
            </span>
            <p className="p2p-step-title">{t.p2pStep1Send}</p>
          </div>
          <P2PTokenPill token={p2p.offerToken} label={t.p2pCopyOffer} copiedLabel={t.p2pCopied} onCopied={() => setOfferCopied(true)} />
        </div>

        <div className="p2p-step-box">
          <div className="p2p-step-row">
            <span className="p2p-step-num" data-active={offerCopied || undefined}>2</span>
            <p className="p2p-step-title">{t.p2pStep2Answer}</p>
          </div>
          <div className="p2p-input-shell" data-detected={answerKind === 'answer' ? 'answer' : undefined}>
            <div className="p2p-input-bar">
              {answerKind === 'answer' ? <span className="p2p-detect-badge" data-kind="inline">{t.p2pDetectedAnswer}</span>
                : trimmedAnswer ? <span className="p2p-detect-badge" data-kind="invalid">{t.p2pDetectedUnknown}</span>
                : <span className="p2p-input-caption">nagi-p2p-answer-v1:…</span>}
              {!p2p.busy && <div className="p2p-input-tools">
                {trimmedAnswer ? <button type="button" className="p2p-micro-btn" onClick={() => setAnswerInput('')}>{t.p2pClear}</button>
                  : <button type="button" className="p2p-micro-btn" onClick={() => { void pasteText().then(val => { if (val) setAnswerInput(val) }) }}>{t.p2pPaste}</button>}
              </div>}
            </div>
            <textarea
              className="p2p-textarea p2p-textarea-compact"
              rows={2}
              placeholder={t.p2pAnswerPlaceholder}
              value={answerInput}
              disabled={p2p.busy}
              onChange={(e) => setAnswerInput(e.target.value)}
            />
          </div>
          <div className="p2p-actions">
            <button type="button" className="primary compact-primary p2p-cta-btn" disabled={p2p.busy || !trimmedAnswer} onClick={() => void p2p.applyAnswer(answerInput)}>
              {t.p2pConnectSend}
            </button>
          </div>
        </div>
      </> : <div className="lan-scanning" role="status">
        <span className="p2p-dot" aria-hidden="true" />
        <p>{p2p.status || t.p2pStatusGathering}</p>
      </div>}
      {p2p.progress !== null && <P2PProgressCard progress={p2p.progress} status={p2p.status} />}
    </div>}

    {p2p.progress === null && p2p.status && p2p.offerToken && <p className="lan-notice-msg p2p-status-inline" role="status">{p2p.status}</p>}
    {p2p.error && <p className="drawer-issue lan-status-msg" role="alert">{p2p.error}</p>}
  </div>
}
