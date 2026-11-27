import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { RecordingManager } from '../../src/main/recordings.ts'

function fakeHost() {
  return {
    isDestroyed: () => false,
    webContents: { isDestroyed: () => false }
  } as unknown as Electron.BrowserWindow
}

function fakeSource(sourceId = 'tab-source-1') {
  return {
    isDestroyed: () => false,
    getMediaSourceId: () => sourceId
  } as unknown as Electron.WebContents
}

test('streams chunks to a timestamped mp4 file and finishes cleanly', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nagi-rec-test-'))
  try {
    const manager = new RecordingManager(dir)
    const owner = fakeHost()
    const started = await manager.begin(owner, fakeSource('src-abc'), {
      label: 'WOS 4.5 / 席位 1',
      width: 1920,
      height: 1080,
      extension: 'mp4'
    })
    assert.equal(started.capture_mode, 'tab')
    assert.equal(started.source_id, 'src-abc')
    assert.match(started.filename, /^Nagi-WOS-4-5-席位-1-\d{8}-\d{6}-[0-9a-f]{4}\.mp4$/)
    await manager.append(owner, started.id, new Uint8Array([0x00, 0x00, 0x00, 0x18]))
    await manager.append(owner, started.id, new Uint8Array([0x66, 0x74, 0x79, 0x70]))
    const saved = await manager.finish(owner, started.id)
    assert.equal(saved.bytes, 8)
    assert.equal(saved.path, started.path)
    const content = await readFile(saved.path)
    assert.deepEqual([...content], [0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('rejects foreign window writes, cleans up empty recordings, and blocks path traversal', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nagi-rec-test-'))
  try {
    const manager = new RecordingManager(dir)
    const owner = fakeHost()
    const other = fakeHost()
    const started = await manager.begin(owner, fakeSource(), { width: 1280, height: 720 })
    await assert.rejects(() => manager.append(other, started.id, new Uint8Array([1, 2, 3])))
    await assert.rejects(() => manager.finish(owner, started.id), /未捕获到有效视频帧/)
    await assert.rejects(() => stat(started.path))
    await assert.rejects(() => manager.action('open', join(dir, '..', 'outside.mp4')), /无效的录制文件路径/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('supports canvas capture mode without requiring cross-partition media source ids', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nagi-rec-test-'))
  try {
    const manager = new RecordingManager(dir)
    const owner = fakeHost()
    const source = {
      isDestroyed: () => false,
      getMediaSourceId: () => { throw new Error('should not be called in canvas mode') }
    } as unknown as Electron.WebContents
    const started = await manager.begin(owner, source, {
      label: '纯净页',
      width: 1920,
      height: 1080,
      captureMode: 'canvas'
    })
    assert.equal(started.capture_mode, 'canvas')
    assert.equal(started.source_id, '')
    await manager.append(owner, started.id, new Uint8Array([1, 2, 3, 4]))
    const saved = await manager.finish(owner, started.id)
    assert.equal(saved.bytes, 4)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
