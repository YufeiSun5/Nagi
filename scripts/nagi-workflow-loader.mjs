import { watchFile, unwatchFile } from 'node:fs'
import { lstat, readdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const listPluginTool = {
  name: 'list_nagi_workflow_plugins',
  description: 'Refresh and list the workflow modules in this running Nagi connection. Shows each module version and the tools currently available.',
  inputSchema: { type: 'object', additionalProperties: false }, annotations: { readOnlyHint: true }
}

function owned(info) {
  return info.uid === BigInt(process.getuid()) && (info.mode & 0o022n) === 0n
}

export function workflowLoader(main, directory, forward) {
  const plugins = join(dirname(main), 'workflow-plugins')
  const modules = new Map()
  let loading

  async function loadModule(id, path) {
    const file = await lstat(path, { bigint: true })
    if (!file.isFile() || !owned(file)) throw new Error('invalid_workflow_module')
    const revision = [file.dev, file.ino, file.mtimeNs, file.size].join('-')
    const previous = modules.get(id)
    if (revision === previous?.revision) return previous
    const url = pathToFileURL(path)
    url.searchParams.set('revision', revision)
    // 原理：发布时原子替换本机插件模块。一次请求捕获一份模块，执行途中保留该版本。
    const plugin = await import(/* @vite-ignore */ url.href)
    if (plugin.workflowApiVersion !== 1 || typeof plugin.workflowVersion !== 'string' ||
        !Array.isArray(plugin.operationTools) || typeof plugin.operationHandler !== 'function') {
      throw new Error('incompatible_workflow_module')
    }
    const names = plugin.operationTools.map(tool => tool?.name)
    const prefix = 'nagi_workflow_' + id + '_'
    if (new Set(names).size !== names.length || names.some(name =>
      typeof name !== 'string' || (id !== 'operations' && !name.startsWith(prefix)))) {
      throw new Error('invalid_workflow_tool_names')
    }
    const handle = plugin.operationHandler(directory, forward)
    if (typeof handle !== 'function') throw new Error('invalid_workflow_handler')
    // 旧插件缺少展示元数据时使用稳定的文件标识，新增或删除其他插件不会改变其编号。
    const name = typeof plugin.workflowName === 'string' && /\p{Script=Han}/u.test(plugin.workflowName)
      ? plugin.workflowName.trim().slice(0, 80) : '本地插件 · ' + id
    const number = typeof plugin.workflowNumber === 'string' && /^NAGI-[0-9]{3,12}$/.test(plugin.workflowNumber)
      ? plugin.workflowNumber : 'LOCAL-' + id
    const loaded = { id, name, number, revision, version: plugin.workflowVersion, tools: plugin.operationTools, handle }
    modules.set(id, loaded)
    return loaded
  }

  async function listFiles() {
    const files = [['operations', main]]
    const info = await lstat(plugins, { bigint: true }).catch(error => {
      if (error.code !== 'ENOENT') throw error
    })
    if (!info) return files
    if (!info.isDirectory() || !owned(info)) throw new Error('invalid_workflow_directory')
    for (const name of (await readdir(plugins)).sort()) {
      if (!/^[a-z][a-z0-9_]{0,31}\.mjs$/.test(name) || name === 'operations.mjs') continue
      files.push([name.slice(0, -4), join(plugins, name)])
    }
    return files
  }

  async function refresh() {
    const files = await listFiles().catch(() => [['operations', main]])
    const active = []
    const entries = []
    for (const [id, path] of files) {
      try {
        const loaded = await loadModule(id, path)
        active.push(loaded)
        entries.push({ id, name: loaded.name, number: loaded.number, version: loaded.version, status: 'ready', tools: loaded.tools.map(tool => tool.name) })
      } catch (error) {
        const previous = error.code === 'ENOENT' ? undefined : modules.get(id)
        if (previous) active.push(previous)
        entries.push({ id, name: previous?.name ?? '本地插件 · ' + id, number: previous?.number ?? 'LOCAL-' + id, version: previous?.version, status: previous ? 'previous_version_active' : 'unavailable', tools: previous?.tools.map(tool => tool.name) ?? [] })
      }
    }
    const ids = new Set(files.map(([id]) => id))
    for (const id of modules.keys()) if (!ids.has(id)) modules.delete(id)
    const tools = [listPluginTool, ...active.flatMap(module => module.tools)]
    return { tools, async handle(params, signal) {
      if (params.name === listPluginTool.name) {
        return { content: [{ type: 'text', text: JSON.stringify({ plugins: entries }) }] }
      }
      const owner = active.find(module => module.tools.some(tool => tool.name === params.name))
      return owner?.handle(params, signal)
    } }
  }

  const load = () => loading ??= refresh().finally(() => { loading = undefined })

  function watch(notify) {
    let advertised
    const emit = async () => {
      const next = JSON.stringify((await load()).tools)
      if (advertised !== undefined && next !== advertised) await notify()
      advertised = next
    }
    const changed = () => { void emit().catch(() => {}) }
    changed()
    for (const path of [main, plugins]) watchFile(path, { persistent: false, interval: 1000 }, changed)
    return () => { for (const path of [main, plugins]) unwatchFile(path, changed) }
  }

  return { load, watch }
}
