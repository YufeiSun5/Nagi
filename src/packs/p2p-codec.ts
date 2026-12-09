export const INLINE_SHARE_MAX_BYTES = 256 * 1024
export const P2P_MAX_BYTES = 128 * 1024 * 1024
export const P2P_CHUNK_BYTES = 64 * 1024

export const INLINE_PREFIX = 'nagi-share-v1:'
export const OFFER_PREFIX = 'nagi-p2p-offer-v1:'
export const ANSWER_PREFIX = 'nagi-p2p-answer-v1:'

/** Mainland-China reachable STUN servers first, with Cloudflare as global fallback. */
export const CHINA_STUN_SERVERS: Array<{ urls: string }> = [
  { urls: 'stun:stun.miwifi.com:3478' },
  { urls: 'stun:stun.qq.com:3478' },
  { urls: 'stun:stun.chat.bilibili.com:3478' },
  { urls: 'stun:stun.hitv.com:3478' },
  { urls: 'stun:stun.cloudflare.com:3478' }
]

export type P2PBundleMeta = {
  kind: 'pack' | 'product'
  name: string
  packId: string
  version: string
  sha256: string
  bytes: number
}

export type InlineSharePayload = P2PBundleMeta & {
  data: Uint8Array
}

export type P2PSignalPayload = {
  sdp: string
  meta?: P2PBundleMeta
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = ''
  const step = 0x8000
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step))
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function fromBase64Url(encoded: string): Uint8Array {
  const clean = encoded.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/')
  const padded = clean + '='.repeat((4 - (clean.length % 4)) % 4)
  const binary = atob(padded)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

async function gzipBytes(input: Uint8Array): Promise<Uint8Array> {
  const copy = new Uint8Array(input.byteLength)
  copy.set(input)
  const stream = new Blob([copy]).stream().pipeThrough(new CompressionStream('gzip'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

async function gunzipBytes(input: Uint8Array): Promise<Uint8Array> {
  const copy = new Uint8Array(input.byteLength)
  copy.set(input)
  const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream('gzip'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

export function detectP2PTokenKind(raw: string): 'inline' | 'offer' | 'answer' | null {
  const trimmed = raw.trim()
  if (trimmed.startsWith(INLINE_PREFIX)) return 'inline'
  if (trimmed.startsWith(OFFER_PREFIX)) return 'offer'
  if (trimmed.startsWith(ANSWER_PREFIX)) return 'answer'
  return null
}

export async function encodeInlineShare(payload: InlineSharePayload): Promise<string> {
  if (payload.data.byteLength > INLINE_SHARE_MAX_BYTES) {
    throw new Error('Toolset 体积超过单口令上限，请使用 WebRTC P2P 直连。')
  }
  const envelope = JSON.stringify({
    k: payload.kind,
    n: payload.name,
    p: payload.packId,
    v: payload.version,
    h: payload.sha256,
    b: payload.data.byteLength,
    d: toBase64Url(payload.data)
  })
  const compressed = await gzipBytes(new TextEncoder().encode(envelope))
  return INLINE_PREFIX + toBase64Url(compressed)
}

export async function decodeInlineShare(token: string): Promise<InlineSharePayload> {
  const trimmed = token.trim()
  if (!trimmed.startsWith(INLINE_PREFIX)) throw new Error('无效的 Nagi 分享口令格式。')
  const compressed = fromBase64Url(trimmed.slice(INLINE_PREFIX.length))
  const rawJson = new TextDecoder().decode(await gunzipBytes(compressed))
  const parsed = JSON.parse(rawJson) as Record<string, unknown>
  if ((parsed.k !== 'pack' && parsed.k !== 'product') || typeof parsed.d !== 'string' || typeof parsed.h !== 'string') {
    throw new Error('分享口令内容已损坏。')
  }
  const data = fromBase64Url(parsed.d)
  if (data.byteLength > INLINE_SHARE_MAX_BYTES) throw new Error('分享口令数据超出大小限制。')
  return {
    kind: parsed.k,
    name: typeof parsed.n === 'string' ? parsed.n : 'Toolset',
    packId: typeof parsed.p === 'string' ? parsed.p : '',
    version: typeof parsed.v === 'string' ? parsed.v : '0.0.0',
    sha256: parsed.h,
    bytes: data.byteLength,
    data
  }
}

export async function encodeSignalToken(type: 'offer' | 'answer', payload: P2PSignalPayload): Promise<string> {
  const body = JSON.stringify(payload.meta ? { s: payload.sdp, m: payload.meta } : { s: payload.sdp })
  const compressed = await gzipBytes(new TextEncoder().encode(body))
  return (type === 'offer' ? OFFER_PREFIX : ANSWER_PREFIX) + toBase64Url(compressed)
}

export async function decodeSignalToken(type: 'offer' | 'answer', token: string): Promise<P2PSignalPayload> {
  const trimmed = token.trim()
  const prefix = type === 'offer' ? OFFER_PREFIX : ANSWER_PREFIX
  if (!trimmed.startsWith(prefix)) {
    throw new Error(type === 'offer' ? '请粘贴有效的 P2P 邀请码 (nagi-p2p-offer-v1:...)。' : '请粘贴有效的回执码 (nagi-p2p-answer-v1:...)。')
  }
  const compressed = fromBase64Url(trimmed.slice(prefix.length))
  const rawJson = new TextDecoder().decode(await gunzipBytes(compressed))
  const parsed = JSON.parse(rawJson) as { s?: unknown; m?: P2PBundleMeta }
  if (typeof parsed.s !== 'string' || !parsed.s.includes('v=0')) {
    throw new Error('P2P 信令内容无效或已截断。')
  }
  return { sdp: parsed.s, meta: parsed.m }
}
