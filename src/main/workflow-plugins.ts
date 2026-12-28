import { lstat, readFile, readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { z } from 'zod'
import type { WorkflowPlugin } from '../shared/desktop'

const entryPath = z.string().refine(isAbsolute)
const launch = z.object({ command: entryPath, args: z.tuple([entryPath]) })
const entries = z.object({ plugins: z.array(z.object({
  id: z.string(), name: z.string(), number: z.string(), version: z.string().optional(),
  status: z.enum(['ready', 'previous_version_active', 'unavailable']), tools: z.array(z.string())
})) })

async function bridge() {
  // 从 Codex 已安装插件的启动配置定位同一份热更新目录，保留机器自己的 Node 路径。
  const root = join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'plugins/cache/nagi-local/nagi')
  const names = await readdir(root).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  const version = names.filter(name => /^\d+\.\d+\.\d+$/.test(name))
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))[0]
  if (!version) return undefined
  const config = JSON.parse(await readFile(join(root, version, '.mcp.json'), 'utf8'))
  const result = launch.parse(config.mcpServers?.nagi_browser)
  if (basename(result.command) !== 'node' || basename(result.args[0]) !== 'nagi-mcp-stdio.mjs')
    throw new Error('静航插件启动配置无效。')
  const file = await lstat(result.args[0])
  if (!file.isFile() || file.uid !== process.getuid?.() || (file.mode & 0o022) !== 0)
    throw new Error('静航插件文件不可用。')
  return result
}

export async function workflowDirectory() {
  const config = await bridge()
  if (!config) throw new Error('本机尚未安装静航工作流插件。')
  return join(dirname(config.args[0]), 'workflow-plugins')
}

export async function workflowInventory(dataDirectory: string) {
  const config = await bridge()
  if (!config) return { installed: false, directory: null, tools: [] }
  return {
    installed: true,
    directory: join(dirname(config.args[0]), 'workflow-plugins'),
    tools: await readPlugins(dataDirectory, config)
  }
}

export async function listWorkflowPlugins(dataDirectory: string): Promise<WorkflowPlugin[]> {
  const config = await bridge()
  if (!config) throw new Error('本机尚未安装静航工作流插件。')
  return readPlugins(dataDirectory, config)
}

async function readPlugins(dataDirectory: string, config: z.infer<typeof launch>): Promise<WorkflowPlugin[]> {
  const client = new Client({ name: 'nagi-plugin-settings', version: '1' })
  // 通过已有插件加载器读取清单，设置页和 Electron 主进程都不直接执行插件代码。
  const transport = new StdioClientTransport({ ...config, env: { NAGI_DATA_DIR: dataDirectory }, stderr: 'ignore' })
  const options = { timeout: 5000 }
  try {
    await client.connect(transport, options)
    const result = await client.callTool({ name: 'list_nagi_workflow_plugins', arguments: {} }, undefined, options)
    const item = z.array(z.object({ type: z.string(), text: z.string().optional() })).parse(result.content).find(block => block.type === 'text')
    if (result.isError || !item?.text) throw new Error('invalid_response')
    return entries.parse(JSON.parse(item.text)).plugins
  } catch {
    throw new Error('工作流工具列表读取失败。请检查静航插件接入后再刷新。')
  } finally {
    await client.close()
  }
}
