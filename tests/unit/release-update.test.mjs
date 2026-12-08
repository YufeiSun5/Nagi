import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { ReleaseUpdate } from '../../src/main/release-update.ts'

const bytes = Buffer.from('Nagi release fixture')
const name = 'Nagi-Setup-0.1.7-x64.exe'
const url = 'https://github.com/YufeiSun5/Nagi/releases/download/v0.1.7/' + name
const asset = { name, browser_download_url: url, size: bytes.length, digest: 'sha256:' + createHash('sha256').update(bytes).digest('hex') }
const feed = { tag_name: 'v0.1.7', draft: false, prerelease: false, assets: [asset] }

test('only offers a newer official release with the exact x64 installer', async () => {
  for (const [current, release, expected] of [
    ['0.1.7', feed, 'current'], ['0.1.10', feed, 'current'], ['0.1.6', feed, 'available'],
    ['0.1.6', { ...feed, prerelease: true }, 'error'],
    ['0.1.6', { ...feed, assets: [{ ...asset, digest: null }] }, 'error'],
    ['0.1.6', { ...feed, assets: [{ ...asset, browser_download_url: 'https://example.org/setup.exe' }] }, 'error']
  ]) {
    const update = new ReleaseUpdate('', current, true, async () => Response.json(release))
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

test('hash mismatch leaves no installer and allows a clean retry', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'nagi-update-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  let payload = Buffer.alloc(bytes.length)
  const update = new ReleaseUpdate(directory, '0.1.6', true, async request =>
    request === url ? new Response(payload) : Response.json(feed))
  await update.check()
  await assert.rejects(update.prepare(), /SHA-256/)
  assert.deepEqual(await readdir(directory), [])
  payload = bytes
  const file = await update.prepare()
  assert.deepEqual(await readFile(file), bytes)
  assert.equal(update.state().phase, 'installing')
  await assert.rejects(update.prepare())
})
