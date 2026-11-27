import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { generateWorkOrders } from './workorders.mjs'

const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const commonFiles = ['workorders.mjs', 'TASK.md', 'requests.json', 'run-request.mjs']

export async function prepareComparison(directory) {
  const root = resolve(directory)
  // Pack only explicit common inputs. The goldens and reference solution stay with the evaluator.
  const files = await Promise.all(commonFiles.map(async name => [name, await readFile(new URL('./baseline/' + name, import.meta.url))]))
  files.push(['workorders.json', Buffer.from(JSON.stringify(generateWorkOrders()), 'utf8')])
  const manifest = {
    fixture: 'maintenance-workorder-dispatch-v1',
    files: Object.fromEntries(files.map(([name, bytes]) => [name, { sha256: hash(bytes), bytes: bytes.length }]))
  }
  const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n')
  await mkdir(root, { mode: 0o700 })
  const arms = ['legacy', 'workflow']
  await Promise.all(arms.map(async arm => {
    const destination = join(root, arm)
    await mkdir(destination, { mode: 0o700 })
    await Promise.all([...files, ['manifest.json', manifestBytes]].map(([name, bytes]) =>
      writeFile(join(destination, name), bytes, { mode: 0o600, flag: 'wx' })))
  }))
  return { directory: root, arms, initial_source_sha256: manifest.files['workorders.mjs'].sha256,
    task_sha256: manifest.files['TASK.md'].sha256, dataset_sha256: manifest.files['workorders.json'].sha256,
    shared_manifest_sha256: hash(manifestBytes) }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length !== 3) throw new Error('Usage: node prepare-comparison.mjs <new-output-directory>')
  console.log(JSON.stringify(await prepareComparison(process.argv[2]), null, 2))
}
