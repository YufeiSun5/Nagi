import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { ReleaseUpdate, UpdateCancelledError } from '../../src/main/release-update.ts'

const bytes = Buffer.from('Nagi release fixture')
const name = 'Nagi-Setup-0.1.7-x64.exe'
const url = 'https://github.com/YufeiSun5/Nagi/releases/download/v0.1.7/' + name
const asset = { name, browser_download_url: url, size: bytes.length, digest: 'sha256:' + createHash('sha256').update(bytes).digest('hex') }
const feed = { tag_name: 'v0.1.7', draft: false, prerelease: false, assets: [asset] }

test('only offers a newer official release with the exact x64 installer', async () => {
  for (const [current, release, expected] of [
    ['0.1.7', feed, 'current'], ['0.1.10', feed, 'current'], ['0.1.6', feed, 'available'],
    ['0.1.6', { ...feed, prerelease: true }, 'current'],
    ['0.1.6', { ...feed, assets: [{ ...asset, digest: null }] }, 'error'],
    ['0.1.6', { ...feed, assets: [{ ...asset, browser_download_url: 'https://example.org/setup.exe' }] }, 'error']
  ]) {
    const update = new ReleaseUpdate('', current, true, async () => Response.json([release]))
    assert.equal((await update.check()).phase, expected)
  }
})

test('can check an official release when the anonymous API is rate limited', async () => {
  const urls = []
  const update = new ReleaseUpdate('', '0.1.6', true, async url => {
    urls.push(url)
    return urls.length === 1 ? new Response(null, { status: 403 }) : Response.json(feed)
  })
  assert.equal((await update.check()).phase, 'available')
  assert.equal(urls[1], 'https://github.com/YufeiSun5/Nagi/releases/latest/download/nagi-update.json')
})

test('rate-limited checks include only newer releases with a verifiable installer and preserve their notes', async () => {
  const olderUrl = url.replaceAll('0.1.7', '0.1.6')
  const prior = { ...feed, tag_name: 'v0.1.6', body: 'Notes for 0.1.6', assets: [
    { ...asset, name: name.replace('0.1.7', '0.1.6'), browser_download_url: olderUrl }
  ] }
  const requests = []
  const update = new ReleaseUpdate('', '0.1.5', true, async request => {
    requests.push(request)
    if (request.includes('api.github.com')) return new Response(null, { status: 429 })
    if (request.endsWith('/v0.1.6/nagi-update.json')) return Response.json(prior)
    return Response.json({ ...feed, body: 'Newest', previous_tags: ['v0.1.6', 'v0.1.5', 'v0.1.4'] })
  })
  assert.deepEqual((await update.check()).versions, [
    { version: '0.1.7', notes: 'Newest' }, { version: '0.1.6', notes: 'Notes for 0.1.6' }
  ])
  assert.equal(requests.length, 3)
  await assert.rejects(update.prepare('0.1.5'))
  await assert.rejects(update.prepare('0.2.0'))
  assert.equal(requests.length, 3)
})

test('macOS uses its release feed and validates the archive when the API is rate limited', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'nagi-mac-update-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const releasesUrl = 'https://github.com/YufeiSun5/Nagi/releases'
  const tag = 'mac-v0.1.35'
  const filename = 'Nagi-0.1.35-arm64-mac.zip'
  const archive = `${releasesUrl}/download/${tag}/${filename}`
  const manifestUrl = `${releasesUrl}/download/${tag}/nagi-mac-update.json`
  const atom = `<feed>${['v0.1.40', 'mac-v0.1.31', tag].map(entry =>
    `<entry><id>tag:github.com,2008:Repository/123/${entry}</id></entry>`).join('')}</feed>`
  let digest = null
  const update = new ReleaseUpdate(directory, '0.1.31', true, async request => {
    if (request.includes('api.github.com')) return new Response(null, { status: 403 })
    if (request === releasesUrl + '.atom') return new Response(atom)
    if (request === manifestUrl) return Response.json({ ...feed, tag_name: tag, body: 'Mac notes', assets: [
      { ...asset, name: filename, browser_download_url: archive, digest }
    ] })
    assert.equal(request, archive)
    return new Response(bytes)
  }, {}, 'darwin')
  assert.equal((await update.check()).phase, 'error')
  digest = asset.digest
  assert.deepEqual((await update.check()).versions, [{ version: '0.1.35', notes: 'Mac notes' }])
  const file = await update.prepare()
  assert.equal(file, join(directory, filename))
  assert.deepEqual(await readFile(file), bytes)
})

test('hash mismatch leaves no installer and allows a clean retry', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'nagi-update-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  let payload = Buffer.alloc(bytes.length)
  const update = new ReleaseUpdate(directory, '0.1.6', true, async request =>
    request === url ? new Response(payload) : Response.json([feed]))
  await update.check()
  await assert.rejects(update.prepare(), /SHA-256/)
  assert.deepEqual(await readdir(directory), [])
  payload = bytes
  const file = await update.prepare()
  assert.deepEqual(await readFile(file), bytes)
  assert.equal(update.state().phase, 'installing')
  await assert.rejects(update.prepare())
})

test('resumes via HTTP Range after mid-stream stall and cleans stale part files', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'nagi-update-resume-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  await writeFile(join(directory, 'stale-orphan.part'), 'leftover')
  const ranges = []
  let calls = 0
  const update = new ReleaseUpdate(directory, '0.1.6', true, async (request, options) => {
    if (request !== url) return Response.json([feed])
    calls++
    const range = options?.headers && typeof options.headers === 'object' ? options.headers.Range : undefined
    ranges.push(range ?? null)
    if (calls === 1) {
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(bytes.subarray(0, 10))
          // Simulate a hung connection until aborted by idleTimeoutMs.
          options?.signal?.addEventListener('abort', () => controller.error(new Error('aborted')), { once: true })
        }
      })
      return new Response(stream, { status: 200 })
    }
    const start = Number(/^bytes=(\d+)-$/.exec(range ?? '')?.[1] ?? 0)
    const slice = bytes.subarray(start)
    return new Response(slice, {
      status: 206,
      headers: { 'content-range': `bytes ${start}-${bytes.length - 1}/${bytes.length}` }
    })
  }, { idleTimeoutMs: 60, maxAttempts: 4, retryDelayMs: 10 })

  await update.check()
  const file = await update.prepare()
  assert.deepEqual(ranges, [null, 'bytes=10-'])
  assert.deepEqual(await readFile(file), bytes)
  assert.deepEqual(await readdir(directory), ['Nagi-Update-x64.exe'])
})

test('cancel aborts a stalled download cleanly without leaving part files or error state', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'nagi-update-cancel-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  let startedResolve
  const started = new Promise(resolve => { startedResolve = resolve })
  let cancelMode = true
  const update = new ReleaseUpdate(directory, '0.1.6', true, async (request, options) => {
    if (request !== url) return Response.json([feed])
    if (cancelMode) {
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(bytes.subarray(0, 5))
          startedResolve()
          options?.signal?.addEventListener('abort', () => controller.error(new Error('user-abort')), { once: true })
        }
      })
      return new Response(stream, { status: 200 })
    }
    return new Response(bytes, { status: 200 })
  }, { idleTimeoutMs: 5000, maxAttempts: 3, retryDelayMs: 10 })

  await update.check()
  const downloading = update.prepare()
  await started
  update.cancel()
  await assert.rejects(downloading, error => error instanceof UpdateCancelledError)
  assert.equal(update.state().phase, 'available')
  assert.equal(update.state().error, undefined)
  assert.equal(update.state().received, 0)
  assert.deepEqual(await readdir(directory), [])

  cancelMode = false
  const file = await update.prepare()
  assert.deepEqual(await readFile(file), bytes)
})
