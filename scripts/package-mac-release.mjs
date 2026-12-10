import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const output = join(root, 'dist')
const app = resolve(process.argv[2] ?? join(output, 'mac-arm64/Nagi.app'))
const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const tag = `mac-v${version}`
const name = `Nagi-${version}-arm64-mac.zip`
const archive = join(output, name)
const notesPath = join(root, 'release-notes', `mac-${version}.md`)
const body = (await readFile(notesPath, 'utf8').catch(error => {
  if (error.code !== 'ENOENT') throw error
  return readFile(join(root, 'release-notes', `${version}.md`), 'utf8')
})).trim()

const run = (program, ...args) => execFileSync(program, args, { encoding: 'utf8' }).trim()
const packagedVersion = run('/usr/libexec/PlistBuddy', '-c', 'Print :CFBundleShortVersionString', join(app, 'Contents/Info.plist'))
const architecture = run('/usr/bin/lipo', '-archs', join(app, 'Contents/MacOS/Nagi'))
if (packagedVersion !== version || architecture !== 'arm64') {
  throw new Error(`Unexpected macOS package ${packagedVersion} (${architecture})`)
}
run('/usr/bin/codesign', '--verify', '--deep', '--strict', app)
run('/usr/bin/ditto', '-c', '-k', '--sequesterRsrc', '--keepParent', app, archive)

const hash = createHash('sha256')
for await (const bytes of createReadStream(archive)) hash.update(bytes)
const manifest = {
  tag_name: tag,
  draft: false,
  prerelease: false,
  body,
  assets: [{
    name,
    size: (await stat(archive)).size,
    digest: `sha256:${hash.digest('hex')}`,
    browser_download_url: `https://github.com/YufeiSun5/Nagi/releases/download/${tag}/${name}`
  }]
}
await writeFile(join(output, 'nagi-mac-update.json'), JSON.stringify(manifest, null, 2) + '\n')
console.log(archive)
console.log(manifest.assets[0].digest)
