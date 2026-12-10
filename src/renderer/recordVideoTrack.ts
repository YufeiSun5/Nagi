import { AppendOnlyStreamTarget, getFirstEncodableVideoCodec, Mp4OutputFormat, Output, VideoSample, VideoSampleSource } from 'mediabunny'

// Keep the encoder alive through finalization so even a short capture drains its last frames.
export async function recordVideoTrack(track: MediaStreamVideoTrack, id: string, bitrate: number, startPump?: () => Promise<void>) {
  const reader = new MediaStreamTrackProcessor({ track }).readable.getReader()
  let output: Output | undefined
  let firstFrame: VideoFrame | undefined
  const timeout = setTimeout(() => { void reader.cancel() }, 10000)
  try {
    await startPump?.()
    firstFrame = (await reader.read()).value
    if (!firstFrame) throw new Error('未收到首帧，请检查录制窗口是否可见。')
    clearTimeout(timeout)
    const width = firstFrame.displayWidth
    const height = firstFrame.displayHeight
    const codec = await getFirstEncodableVideoCodec(['avc', 'vp9'], {
      width, height, bitrate
    })
    if (!codec) throw new Error('当前环境没有可用的视频录制编码器。')
    const source = new VideoSampleSource({ codec, bitrate, latencyMode: 'realtime', keyFrameInterval: 1, sizeChangeBehavior: 'contain' })
    output = new Output({
      format: new Mp4OutputFormat({ fastStart: 'fragmented', minimumFragmentDuration: 1 }),
      target: new AppendOnlyStreamTarget(new WritableStream({ write: bytes => window.nagi.writeRecordingChunk(id, bytes) }))
    })
    output.addVideoTrack(source)
    await output.start()
    const origin = firstFrame.timestamp
    async function encode(frame: VideoFrame) {
      try {
        const sample = new VideoSample(frame, { timestamp: (frame.timestamp - origin) / 1e6 })
        try { await source.add(sample) } finally { sample.close() }
      } finally { frame.close() }
    }
    await encode(firstFrame)
    firstFrame = undefined
    const capture = (async () => {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) return
        await encode(value)
      }
    })()
    const movie = output
    return {
      capture,
      width, height,
      async finish() {
        await reader.cancel()
        try {
          await capture
          await movie.finalize()
        } catch (error) {
          if (movie.state === 'started') await movie.cancel().catch(() => undefined)
          throw error
        } finally { reader.releaseLock() }
      }
    }
  } catch (error) {
    firstFrame?.close()
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
    if (output?.state === 'started') await output.cancel().catch(() => undefined)
    throw error
  } finally { clearTimeout(timeout) }
}
