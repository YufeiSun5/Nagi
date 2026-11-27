import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { prepareComparison } from '../wos-native-workorders/prepare-comparison.mjs'
import { dispatchMaterials } from './generate.mjs'
import { nativeArtifacts } from '../wos-native-workorders/native/generate.mjs'

const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const json = value => Buffer.from(JSON.stringify(value, null, 2) + '\n')

export async function preparePageComparison(directory, nativeContext) {
  const prepared = await prepareComparison(directory)
  const materials = await dispatchMaterials({ reference: false })
  const task = await readFile(new URL('./dispatch-brief.md', import.meta.url))
  const native = await nativeArtifacts(nativeContext)
  const nativeBaseline = Buffer.from(native.baseline)
  const files = Object.entries(materials).map(([name, value]) => [name + '.json', json(value)])
  files.push(['TASK.md', task])
  const proof = Object.fromEntries(files.map(([name, bytes]) => [name, { sha256: hash(bytes), bytes: bytes.length }]))
  const manifest = json({ schema: 1, scenario: 'maintenance-workorder-dispatch-v1', initial_state: 'registered_empty_page',
    viewport: { width: 1920, height: 1080, dpr: 1 }, frontend: proof,
    native_backend_initial: { path: 'native-baseline/IQueryWorkOrders.txt', sha256: hash(nativeBaseline),
      dataset_sha256: native.dataset, bytes: nativeBaseline.length },
    backend_manifest_sha256: prepared.shared_manifest_sha256 })
  for (const arm of prepared.arms) {
    const root = join(prepared.directory, arm)
    const destination = join(root, 'frontend')
    await mkdir(destination, { mode: 0o700 })
    for (const [name, bytes] of files) await writeFile(join(destination, name), bytes, { flag: 'wx', mode: 0o600 })
    await mkdir(join(root, 'native-baseline'), { mode: 0o700 })
    await writeFile(join(root, 'native-baseline/IQueryWorkOrders.txt'), nativeBaseline, { flag: 'wx', mode: 0o600 })
    await writeFile(join(root, 'comparison-input.json'), manifest, { flag: 'wx', mode: 0o600 })
  }
  return { ...prepared, shared_manifest_sha256: hash(manifest), frontend_task_sha256: hash(task),
    native_baseline_sha256: hash(nativeBaseline), frontend: proof }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [, , output, taskPath, author, ...extras] = process.argv
  if (!output || extras.length) throw new Error('Usage: node prepare-comparison.mjs <new-output-directory> [task-path] [author]')
  console.log(JSON.stringify(await preparePageComparison(output, { taskPath, author }), null, 2))
}
