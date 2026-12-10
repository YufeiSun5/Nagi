import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { RecordingManager } from '../../src/main/recordings.ts'
import { saveScreenshot } from '../../src/main/media-files.ts'
import { FilePathSource, Input, MP4 } from 'mediabunny'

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

test('preserves requested names and reserves unique names for concurrent captures', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nagi-names-'))
  try {
    const manager = new RecordingManager(dir)
    const owner = fakeHost()
    const options = { name:'现场 v1.2.MP4', width:640, height:360 }
    const runs = await Promise.all([1, 2].map(() => manager.begin(owner, fakeSource(), options)))
    assert.deepEqual(runs.map(run => run.filename).sort(), ['现场 v1.2 (1).MP4', '现场 v1.2.MP4'])
    await Promise.all(runs.map(run => manager.cancel(owner, run.id)))
    const shots = await Promise.all(['first', 'second'].map(data => saveScreenshot(dir, Buffer.from(data).toString('base64'), '现场 v1.2.PNG')))
    assert.deepEqual(shots.map(shot => shot.filename).sort(), ['现场 v1.2 (1).PNG', '现场 v1.2.PNG'])
    assert.deepEqual(await Promise.all(shots.map(shot => readFile(shot.path, 'utf8'))), ['first', 'second'])
    for (const name of ['', '   ', '../outside', 'NUL.png']) await assert.rejects(saveScreenshot(dir, '', name))
  } finally { await rm(dir, {recursive:true, force:true}) }
})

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
    assert.match(started.filename, /^Nagi-WOS-4-5-席位-1-\d{8}-\d{6}-[0-9a-f]{8}\.mp4$/)
    const input = await readFile('docs/assets/project-overview.webm')
    await manager.append(owner, started.id, input.subarray(0, 24))
    await manager.append(owner, started.id, input.subarray(24))
    const saved = await manager.finish(owner, started.id)
    assert.equal(saved.bytes, (await stat(saved.path)).size)
    assert.equal(saved.path, started.path)
    const movie = new Input({formats:[MP4], source:new FilePathSource(saved.path)})
    try {
      assert.ok(saved.duration_ms > 0)
      assert.ok(Math.abs((await movie.getDurationFromMetadata())! * 1000 - saved.duration_ms) < 5)
    } finally { movie.dispose() }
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
    await assert.rejects(() => manager.finish(owner, started.id))
    await assert.rejects(() => stat(started.path))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
