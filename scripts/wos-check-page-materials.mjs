// 修改人：S01孙宇飞
// 任务包：wos4-artifacts/tasks/S01孙宇飞-20261122-异常报警私人蓝端/
// 目的：在申请写票前用同一装配解析器复核材料。
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash } from 'node:crypto'
import { readFile, realpath } from 'node:fs/promises'
import { basename, dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

async function check(directory, designFreeze) {
  const storage = await realpath(directory)
  let task = storage
  while (dirname(task) !== task && !(basename(dirname(task)) === 'tasks' &&
      basename(dirname(dirname(task))) === 'wos4-artifacts')) task = dirname(task)
  if (dirname(task) === task) throw Error('expected_WOS_task_assets_directory')
  const root = dirname(dirname(dirname(task)))
  // [伪代码-5] 以设计冻结哈希读取原始五份材料并复用装配解析器。
  // 原理：设计候选只做本地复核，独立于需要来源冷读的修订草稿。
  let manifest
  if (designFreeze) {
    const freeze = JSON.parse(await readFile(join(dirname(storage), 'design-freeze.json'), 'utf8'))
    const page = Object.hasOwn(freeze.pages ?? {}, basename(storage)) ? freeze.pages[basename(storage)] : undefined
    if (freeze.status !== 'prepared-not-platform-verified' || !page?.name || !page.files)
      throw Error('design_freeze_page_required')
    manifest = { files: page.files, subject: { name: page.name } }
  } else {
    manifest = await readFile(join(storage, 'assembly-plan.json'), 'utf8')
      .then(JSON.parse).catch(error => { if (error.code !== 'ENOENT') throw error })
  }
  const assets = { directory: relative(task, storage) }
  const sections = ['layout', 'static', 'variables', 'behavior', 'bindings']
  if (manifest?.files?.['bound-static.json']) sections.push('bound-static')
  for (const section of sections) {
    const filename = section + '.json'
    const bytes = await readFile(join(storage, filename))
    const digest = createHash('sha256').update(bytes).digest('hex')
    if (manifest && digest !== manifest.files?.[filename]) throw Error('frozen_hash_mismatch_' + section)
    assets[section.replace('-', '_') + '_sha256'] = digest
  }
  const name = manifest?.subject?.name ?? JSON.parse(await readFile(join(storage, 'layout.json'), 'utf8')).pageProperty?.name
  if (!name) throw Error('page_name_required')
  const repo = fileURLToPath(new URL('../', import.meta.url))
  const server = await createServer({ root: repo, configFile: false, server: { middlewareMode: true, watch: null, ws: false } })
  try {
    const { assemblyAssets, parseAssemblyDocuments } = await server.ssrLoadModule('/src/sites/wos-page-assembly-assets.ts')
    let parsed
    if (manifest) {
      parsed = await assemblyAssets(root, relative(root, task), { page_name: name, assets })
    } else {
      // The host also uses these sidecar sources and variable defaults when freezing the revision.
      const trustedRoot = await realpath(fileURLToPath(new URL('../../WOS4.5VSY/', import.meta.url)))
      if (root !== trustedRoot) throw Error('expected_trusted_WOS_revision_host')
      let projected
      try {
        const result = await promisify(execFile)(join(trustedRoot, 'wos4-artifacts/scripts/wos4'),
          ['page-assembly', 'read-revision-materials', '--task', relative(root, task), '--draft', relative(task, storage)],
          { cwd: trustedRoot, maxBuffer: 4 * 1024 * 1024 })
        projected = JSON.parse(result.stdout)
      } catch (error) {
        let reason = 'draft_projection_failed'
        try { reason = JSON.parse(error.stdout).reason || reason } catch {}
        throw Error(reason)
      }
      parsed = parseAssemblyDocuments(name, projected.layout, projected.static, projected.variables,
        projected.behavior, projected.bindings, projected['bound-static'])
    }
    const source = designFreeze ? 'design-freeze' : manifest ? 'frozen' : 'draft'
    return { status: 'valid', source, page: name, controls: parsed.controls.length,
      variables: parsed.variables.length, events: parsed.events.length, tables: parsed.configurations.length,
      boundControls: parsed.nativeBindings.size, inputs: parsed.inputs.length,
      tableColumns: parsed.configurations.reduce((n, item) => n + item.configuration.columns.length, 0),
      charts: parsed.controls.filter(control => control.prototypeName === 'ElementChart').length,
      ...(designFreeze && { pageSize: parsed.layout.pageProperty.pageSize }) }
  } finally {
    await server.close()
  }
}

try {
  const args = process.argv.slice(2)
  const designFreeze = args[0] === '--design-freeze'
  if (designFreeze) args.shift()
  if (args.length !== 1) throw Error('Usage: npm run wos:check-page -- [--design-freeze] /absolute/path/to/task/assets/assembly')
  console.log(JSON.stringify(await check(args[0], designFreeze)))
} catch (error) {
  console.error(JSON.stringify({ status: 'invalid', reason: error.code ?? error.message,
    ...(error.details?.field === 'KSCGUID' && { details: error.details }) }))
  process.exitCode = 1
}
