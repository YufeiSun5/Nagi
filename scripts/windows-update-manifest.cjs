const { createHash } = require('node:crypto')
const { createReadStream } = require('node:fs')
const { readFile, readdir, stat, writeFile } = require('node:fs/promises')
const { basename, dirname, join } = require('node:path')
const { version } = require('../package.json')

module.exports = async function writeUpdateManifest({ artifactPaths }) {
  const name = 'Nagi-Setup-' + version + '-x64.exe'
  const installer = artifactPaths.find(file => basename(file) === name)
  if (!installer) return []
  const hash = createHash('sha256')
  for await (const bytes of createReadStream(installer)) hash.update(bytes)
  const tag = 'v' + version
  const notesDir = join(__dirname, '../release-notes')
  const previous = (await readdir(notesDir)).filter(file => /^\d+\.\d+\.\d+\.md$/.test(file))
    .map(file => file.slice(0, -3)).filter(v => v.localeCompare(version, 'en', { numeric: true }) < 0)
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true })).slice(0, 100)
  const manifest = {
    tag_name: tag, draft: false, prerelease: false,
    body: (await readFile(join(notesDir, version + '.md'), 'utf8')).trim(),
    previous_tags: previous.map(v => 'v' + v),
    assets: [{ name, size: (await stat(installer)).size, digest: 'sha256:' + hash.digest('hex'),
      browser_download_url: 'https://github.com/YufeiSun5/Nagi/releases/download/' + tag + '/' + name }]
  }
  const output = join(dirname(installer), 'nagi-update.json')
  await writeFile(output, JSON.stringify(manifest, null, 2) + '\n')
  return [output]
}
