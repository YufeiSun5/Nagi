import { constants } from 'node:fs'
import { copyFile, cp, lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { isBuiltin } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const source = join(root, 'integrations', 'codex')
const marketplace = join(root, 'dist', 'nagi-codex-marketplace')
const plugin = join(marketplace, 'plugins', 'nagi')
const workflowOnly = process.argv.includes('--workflows-only')
const mcpSource = join(source, 'plugins', 'nagi', '.mcp.json')
const runtime = process.platform === 'darwin'
  ? join(homedir(), 'Library', 'Application Support', 'Nagi', 'codex-plugin') : plugin
const workflows = join(plugin, 'workflow-plugins')
const runtimeWorkflows = join(runtime, 'workflow-plugins')

async function publish(from, destination) {
  const temporary = await mkdtemp(join(dirname(destination), '.publish-'))
  try {
    await copyFile(from, join(temporary, 'file'))
    await rename(join(temporary, 'file'), destination)
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
}

async function migrateLocalWorkflows() {
  if (runtime === plugin) return
  const marker = join(runtime, '.workflows-migrated')
  const migrated = await lstat(marker).catch(error => {
    if (error.code !== 'ENOENT') throw error
  })
  if (migrated) return
  // 已安装的自定义工作流首次迁入运行目录，保留运行目录后来发布的新版本。
  for (const entry of await readdir(workflows)) {
    if (!/^[a-z][a-z0-9_]{0,31}\.mjs$/.test(entry)) continue
    const source = join(workflows, entry)
    const info = await lstat(source)
    if (!info.isFile() || info.uid !== process.getuid() || (info.mode & 0o022) !== 0) continue
    await copyFile(source, join(runtimeWorkflows, entry), constants.COPYFILE_EXCL).catch(error => {
      if (error.code !== 'EEXIST') throw error
    })
  }
  await writeFile(marker, '', { mode: 0o600, flag: 'a' })
}
await mkdir(join(root, 'dist'), { recursive: true })
const staging = await mkdtemp(join(root, 'dist', '.nagi-plugin-'))
try {
  if (!workflowOnly) {
    await mkdir(marketplace, { recursive: true })
    await cp(source, marketplace, { recursive: true, filter: file => file !== mcpSource })
  }
  await mkdir(workflows, { mode: 0o700, recursive: true })
  await mkdir(runtimeWorkflows, { mode: 0o700, recursive: true })
  await migrateLocalWorkflows()
  const workflowSource = join(root, 'scripts', 'workflow-plugins')
  const selected = process.argv.find(arg => arg.startsWith('--module='))?.slice('--module='.length)
  const files = (await readdir(workflowSource)).filter(entry => /^[a-z][a-z0-9_]{0,31}\.mjs$/.test(entry))
  if (selected && (!workflowOnly || !files.includes(selected + '.mjs'))) throw new Error('Unknown workflow module or missing --workflows-only')
  const modules = selected ? [selected + '.mjs'] : files
  const shared = selected ? [] : workflowOnly ? ['nagi-operations.mjs'] : ['nagi-operations.mjs', 'nagi-mcp-stdio.mjs']
  for (const entry of [...modules, ...shared]) {
    const isModule = modules.includes(entry)
    await build({
      root, configFile: false, publicDir: false,
      build: {
        outDir: staging, emptyOutDir: false, target: 'node22',
        lib: { entry: join(isModule ? workflowSource : join(root, 'scripts'), entry), formats: ['es'], fileName: () => entry },
        rolldownOptions: { platform: 'node', external: isBuiltin }
      }
    })
    await publish(join(staging, entry), join(isModule ? workflows : plugin, entry))
    if (runtime !== plugin) await publish(join(staging, entry), join(isModule ? runtimeWorkflows : runtime, entry))
  }
  if (!workflowOnly) {
    // macOS 的桥与工作流均从应用数据目录运行，打开设置不访问源码目录。
    const mcpPath = join(plugin, '.mcp.json')
    const mcp = JSON.parse(await readFile(mcpSource, 'utf8'))
    mcp.mcpServers.nagi_browser.command = process.execPath
    mcp.mcpServers.nagi_browser.args = [join(runtime, 'nagi-mcp-stdio.mjs')]
    await writeFile(join(staging, '.mcp.json'), JSON.stringify(mcp, null, 2) + '\n')
    await rename(join(staging, '.mcp.json'), mcpPath)
  }
} finally {
  await rm(staging, { recursive: true, force: true })
}
console.log(marketplace)
