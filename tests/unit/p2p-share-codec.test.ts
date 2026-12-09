import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  CHINA_STUN_SERVERS,
  INLINE_SHARE_MAX_BYTES,
  decodeInlineShare,
  decodeSignalToken,
  detectP2PTokenKind,
  encodeInlineShare,
  encodeSignalToken
} from '../../src/packs/p2p-codec.ts'

test('P2P inline share codec roundtrips compressed pack bytes and enforces size cap', async () => {
  const sample = new TextEncoder().encode('{"pack":"demo","tools":["a","b"]}'.repeat(20))
  const sha256 = createHash('sha256').update(sample).digest('hex')
  const token = await encodeInlineShare({
    kind: 'pack',
    name: 'Demo Toolset',
    packId: 'demo.pack',
    version: '1.2.3',
    sha256,
    bytes: sample.byteLength,
    data: sample
  })
  assert.equal(detectP2PTokenKind(token), 'inline')
  const decoded = await decodeInlineShare(token)
  assert.equal(decoded.kind, 'pack')
  assert.equal(decoded.packId, 'demo.pack')
  assert.equal(decoded.version, '1.2.3')
  assert.equal(decoded.sha256, sha256)
  assert.deepEqual(decoded.data, sample)

  const oversized = new Uint8Array(INLINE_SHARE_MAX_BYTES + 1)
  await assert.rejects(
    () => encodeInlineShare({ kind: 'pack', name: 'Big', packId: 'big', version: '1.0.0', sha256, bytes: oversized.byteLength, data: oversized }),
    /上限/
  )
})

test('P2P WebRTC signal codec roundtrips offer/answer tokens and prioritizes Mainland China STUN servers', async () => {
  assert.ok(CHINA_STUN_SERVERS.some((s) => s.urls.includes('miwifi.com')))
  assert.ok(CHINA_STUN_SERVERS.some((s) => s.urls.includes('qq.com')))
  assert.ok(!CHINA_STUN_SERVERS.some((s) => s.urls.includes('google.com')))

  const fakeSdp = 'v=0\r\no=- 12345 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n'
  const offer = await encodeSignalToken('offer', {
    sdp: fakeSdp,
    meta: { kind: 'product', name: 'WOS', packId: 'wos', version: '2 packs', sha256: 'a'.repeat(64), bytes: 4096 }
  })
  assert.equal(detectP2PTokenKind(offer), 'offer')
  const parsedOffer = await decodeSignalToken('offer', `  \n${offer}\n `)
  assert.equal(parsedOffer.sdp, fakeSdp)
  assert.equal(parsedOffer.meta?.packId, 'wos')

  const answer = await encodeSignalToken('answer', { sdp: fakeSdp })
  assert.equal(detectP2PTokenKind(answer), 'answer')
  const parsedAnswer = await decodeSignalToken('answer', answer)
  assert.equal(parsedAnswer.sdp, fakeSdp)
  await assert.rejects(() => decodeSignalToken('offer', answer), /邀请码/)
})
