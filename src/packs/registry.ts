import { createHash, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { basename, join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { z } from 'zod'
import type { PackManifest, PackSummary, PackToolPolicyView, SitePackContext, SitePackModule, ToolDisableRule } from './types'

const execFileAsync = promisify(execFile)

const packIdSchema = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/)
const versionSchema = z.string().regex(/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9._-]+)?$/)
const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/)

export const toolDisableRuleSchema = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('allow') }),
  z.strictObject({ mode: z.literal('disable_all') }),
  z.strictObject({
    mode: z.literal('disable_on_platforms'),
    platforms: z.array(z.string().regex(/^[a-z0-9._-]{1,32}$/)).min(1).max(32)
  })
])

export const packManifestSchema = z.strictObject({
  apiVersion: z.literal(1),
  id: packIdSchema,
  name: z.string().trim().min(1).max(80),
  version: versionSchema,
  description: z.string().max(400).optional(),
  platform: z.string().regex(/^[a-z0-9._-]{1,32}$/).optional(),
  urlMatchers: z.array(z.string().min(1).max(200)).max(32).optional(),
  tools: z.array(z.string().min(1).max(80)).max(128).optional(),
  disabledGenericTools: z.array(z.string().min(1).max(80)).max(64).optional(),
  permissions: z.array(z.enum(['cdp_eval', 'websocket_observe', 'account_pool', 'network_read'])).max(16).optional(),
  entry: z.string().min(1).max(160).optional(),
  files: z.record(z.string().min(1).max(200), sha256Schema).optional()
})

export const CORE_UNIVERSAL_TOOLS = [
  'list_slots', 'start_slot', 'stop_slot', 'recover_page', 'navigate_page', 'list_frames',
  'inspect_page', 'observe_pages', 'query_page_state', 'act_on_page_state', 'observe_page_action',
  'run_page_flow', 'page_state_metrics', 'click', 'click_point', 'type_text', 'press_key',
  'scroll_page', 'close_page', 'read_diagnostics', 'read_request', 'read_response',
  'read_dialog', 'resolve_dialog', 'click_and_observe', 'screenshot', 'hit_test_page',
  'issue_slot_lease', 'handover_slot_lease', 'revoke_slot_lease', 'list_slot_leases'
]

type PersistedPackState = {
  disabled: string[]
  activeVersion: Record<string, string>
  toolRules: Record<string, ToolDisableRule>
}

type LoadedPack = {
  manifest: PackManifest
  directory: string
  module: SitePackModule | null
  tools: string[]
  status: PackSummary['status']
  error?: string
}

/** Standard SemVer descending comparison (1.0.0 > 1.0.0-alpha). */
export function compareSemverDesc(a: string, b: string): number {
  const parse = (v: string) => {
    const [core, pre] = v.split('-', 2)
    const [maj, min, pat] = core.split('.').map(Number)
    return { maj, min, pat, pre: pre ?? null }
  }
  const pa = parse(a)
  const pb = parse(b)
  if (pa.maj !== pb.maj) return pb.maj - pa.maj
  if (pa.min !== pb.min) return pb.min - pa.min
  if (pa.pat !== pb.pat) return pb.pat - pa.pat
  if (pa.pre === pb.pre) return 0
  if (pa.pre === null) return -1
  if (pb.pre === null) return 1
  return pb.pre.localeCompare(pa.pre, 'en', { numeric: true })
}

function normalizeRule(rule: ToolDisableRule): ToolDisableRule {
  if (rule.mode === 'disable_on_platforms') {
    const unique = [...new Set(rule.platforms)].sort()
    return unique.length ? { mode: 'disable_on_platforms', platforms: unique } : { mode: 'allow' }
  }
  return rule
}

function rulesEqual(a: ToolDisableRule, b: ToolDisableRule): boolean {
  if (a.mode !== b.mode) return false
  if (a.mode === 'disable_on_platforms' && b.mode === 'disable_on_platforms') {
    return a.platforms.length === b.platforms.length && a.platforms.every((p, i) => p === b.platforms[i])
  }
  return true
}

async function sha256File(filePath: string): Promise<string> {
  const bytes = await readFile(filePath)
  return createHash('sha256').update(bytes).digest('hex')
}

async function verifyPackDirectory(dir: string): Promise<PackManifest> {
  let raw: unknown
  try {
    raw = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'))
  } catch {
    throw new Error('能力包缺少有效的 manifest.json 清单文件。')
  }
  const parsed = packManifestSchema.safeParse(raw)
  if (!parsed.success) {
    throw new Error(`能力包清单格式无效：${parsed.error.issues[0]?.message ?? '字段不合法'}`)
  }
  const manifest = parsed.data
  if (manifest.files) {
    for (const [relPath, expectedHash] of Object.entries(manifest.files)) {
      if (relPath.includes('..') || relPath.startsWith('/')) {
        throw new Error(`能力包清单包含非法路径：${relPath}`)
      }
      const fullPath = resolve(dir, relPath)
      if (!fullPath.startsWith(resolve(dir) + sep)) {
        throw new Error(`能力包清单路径越界：${relPath}`)
      }
      const stat = await lstat(fullPath).catch(() => null)
      if (!stat?.isFile()) throw new Error(`能力包缺少声明的文件：${relPath}`)
      const actual = await sha256File(fullPath)
      if (actual !== expectedHash) {
        throw new Error(`文件完整性校验失败（SHA-256 mismatch for ${relPath}）`)
      }
    }
  }
  return manifest
}

export class PackRegistry {
  readonly rootDirectory: string
  private readonly statePath: string
  private state: PersistedPackState = { disabled: [], activeVersion: {}, toolRules: {} }
  private loaded = new Map<string, LoadedPack>()
  private reloadQueue: Promise<void> = Promise.resolve()
  private reloadNonce = 0

  constructor(dataDirectory: string) {
    this.rootDirectory = join(dataDirectory, 'packs')
    this.statePath = join(this.rootDirectory, 'state.json')
  }

  async initialize(): Promise<void> {
    await mkdir(this.rootDirectory, { recursive: true, mode: 0o700 })
    await this.loadState()
    await this.reload()
  }

  private async loadState(): Promise<void> {
    try {
      const raw = JSON.parse(await readFile(this.statePath, 'utf8'))
      const parsedRules: Record<string, ToolDisableRule> = {}
      if (raw?.toolRules && typeof raw.toolRules === 'object') {
        for (const [tool, value] of Object.entries(raw.toolRules)) {
          const check = toolDisableRuleSchema.safeParse(value)
          if (check.success) parsedRules[tool] = normalizeRule(check.data)
        }
      }
      this.state = {
        disabled: Array.isArray(raw?.disabled) ? raw.disabled.filter((item: unknown): item is string => typeof item === 'string') : [],
        activeVersion: raw?.activeVersion && typeof raw.activeVersion === 'object' ? raw.activeVersion : {},
        toolRules: parsedRules
      }
    } catch {
      this.state = { disabled: [], activeVersion: {}, toolRules: {} }
    }
  }

  private async saveState(): Promise<void> {
    await mkdir(this.rootDirectory, { recursive: true, mode: 0o700 })
    const tmp = join(this.rootDirectory, `.state.${randomUUID()}.tmp`)
    await writeFile(tmp, JSON.stringify(this.state, null, 2) + '\n', { mode: 0o600 })
    await rename(tmp, this.statePath)
  }

  reload(): Promise<PackSummary[]> {
    const next = this.reloadQueue.then(() => this.loadInstalledPacks())
    this.reloadQueue = next.then(() => {}, () => {})
    return next
  }

  private async loadInstalledPacks(): Promise<PackSummary[]> {
    this.reloadNonce++
    const loaded = new Map<string, LoadedPack>()
    let packDirs: string[] = []
    try {
      const entries = await readdir(this.rootDirectory, { withFileTypes: true })
      packDirs = entries.filter((entry) => entry.isDirectory() && !entry.name.startsWith('.')).map((entry) => entry.name)
    } catch {
      return this.list()
    }
    for (const packId of packDirs) {
      if (!packIdSchema.safeParse(packId).success) continue
      const packRoot = join(this.rootDirectory, packId)
      const versionEntries = await readdir(packRoot, { withFileTypes: true }).catch(() => [])
      const versions = versionEntries
        .filter((entry) => entry.isDirectory() && versionSchema.safeParse(entry.name).success)
        .map((entry) => entry.name)
        .sort(compareSemverDesc)
      if (!versions.length) continue
      const preferred = this.state.activeVersion[packId]
      const ordered = preferred && versions.includes(preferred)
        ? [preferred, ...versions.filter((v) => v !== preferred)]
        : versions
      const isDisabled = this.state.disabled.includes(packId)
      let activated = false
      let firstError: string | undefined
      for (let i = 0; i < ordered.length; i++) {
        const version = ordered[i]
        const dir = join(packRoot, version)
        try {
          const manifest = await verifyPackDirectory(dir)
          if (manifest.id !== packId || manifest.version !== version) {
            throw new Error('能力包目录名称与清单 id/version 不一致。')
          }
          let mod: SitePackModule | null = null
          if (!isDisabled && manifest.entry) {
            const entryPath = resolve(dir, manifest.entry)
            if (!entryPath.startsWith(resolve(dir) + sep)) throw new Error('能力包入口路径无效。')
            const imported = await import(`${pathToFileURL(entryPath).href}?nagi_reload=${this.reloadNonce}`)
            if (typeof imported?.registerSitePack !== 'function') {
              throw new Error('能力包入口未导出 registerSitePack(ctx)。')
            }
            mod = imported as SitePackModule
          }
          const status: PackSummary['status'] = isDisabled
            ? 'disabled'
            : i > 0
              ? 'previous_version_active'
              : 'ready'
          loaded.set(packId, {
            manifest,
            directory: dir,
            module: mod,
            tools: [...(manifest.tools ?? [])],
            status,
            error: i > 0 ? firstError : undefined
          })
          activated = true
          break
        } catch (error) {
          if (!firstError) firstError = error instanceof Error ? error.message : String(error)
        }
      }
      if (!activated) {
        loaded.set(packId, {
          manifest: { apiVersion: 1, id: packId, name: packId, version: ordered[0] },
          directory: join(packRoot, ordered[0]),
          module: null,
          tools: [],
          status: 'unavailable',
          error: firstError ?? '能力包加载失败。'
        })
      }
    }
    this.loaded = loaded
    return this.list()
  }

  registerActiveSitePacks(ctx: SitePackContext): void {
    for (const pack of this.loaded.values()) {
      if (!pack.module || pack.status === 'disabled' || pack.status === 'unavailable') continue
      const names: string[] = []
      const scopedRegistrar: SitePackContext['registerTool'] = (name, description, input, handler, options) => {
        names.push(name)
        ctx.registerTool(name, description, input, handler, options)
      }
      pack.module.registerSitePack({ ...ctx, registerTool: scopedRegistrar })
      pack.tools = [...new Set([...(pack.manifest.tools ?? []), ...names])]
    }
  }

  isPlatformPackEnabled(platform: string): boolean {
    const matching = [...this.loaded.values()].filter(
      (pack) => (pack.manifest.platform ?? pack.manifest.id) === platform
    )
    if (!matching.length) return true
    return matching.some((pack) => pack.status !== 'disabled' && pack.status !== 'unavailable')
  }

  availablePlatforms(): string[] {
    const set = new Set<string>(['web', 'wos'])
    for (const pack of this.loaded.values()) {
      if (pack.manifest.platform) set.add(pack.manifest.platform)
      else set.add(pack.manifest.id)
    }
    return [...set]
  }

  defaultRuleForTool(toolName: string): ToolDisableRule {
    const platforms = new Set<string>()
    for (const pack of this.loaded.values()) {
      if (pack.status === 'disabled' || pack.status === 'unavailable') continue
      if (pack.manifest.disabledGenericTools?.includes(toolName)) {
        platforms.add(pack.manifest.platform ?? pack.manifest.id)
      }
    }
    if (toolName === 'read_request') {
      platforms.add('wos')
    }
    if (platforms.size) {
      return { mode: 'disable_on_platforms', platforms: [...platforms].sort() }
    }
    return { mode: 'allow' }
  }

  effectiveRuleForTool(toolName: string): ToolDisableRule {
    return this.state.toolRules[toolName] ?? this.defaultRuleForTool(toolName)
  }

  isToolDisabledForPlatform(platform: string | null | undefined, toolName: string): boolean {
    const rule = this.effectiveRuleForTool(toolName)
    if (rule.mode === 'disable_all') return true
    if (rule.mode === 'disable_on_platforms') {
      return Boolean(platform && rule.platforms.includes(platform))
    }
    return false
  }

  disabledToolsForPlatform(platform: string | null | undefined): Set<string> {
    const blocked = new Set<string>()
    const allTools = new Set<string>(CORE_UNIVERSAL_TOOLS)
    for (const pack of this.loaded.values()) {
      for (const tool of pack.tools) allTools.add(tool)
    }
    for (const tool of Object.keys(this.state.toolRules)) allTools.add(tool)
    for (const tool of allTools) {
      if (this.isToolDisabledForPlatform(platform, tool)) blocked.add(tool)
    }
    return blocked
  }

  /** Backwards-compatible alias used by server/tests. */
  disabledGenericToolsForPlatform(platform: string | null | undefined): Set<string> {
    return this.disabledToolsForPlatform(platform)
  }

  isGenericToolDisabled(platform: string | null | undefined, toolName: string): boolean {
    return this.isToolDisabledForPlatform(platform, toolName)
  }

  async setToolRule(toolName: string, rule: ToolDisableRule | null): Promise<PackSummary[]> {
    if (!/^[a-zA-Z0-9_.-]{1,80}$/.test(toolName)) throw new Error('无效的工具名称。')
    if (rule === null) {
      delete this.state.toolRules[toolName]
    } else {
      const normalized = normalizeRule(toolDisableRuleSchema.parse(rule))
      const fallback = this.defaultRuleForTool(toolName)
      if (rulesEqual(normalized, fallback)) {
        delete this.state.toolRules[toolName]
      } else {
        this.state.toolRules[toolName] = normalized
      }
    }
    await this.saveState()
    return this.list()
  }

  async setEnabled(packId: string, enabled: boolean): Promise<PackSummary[]> {
    if (packId === 'core') throw new Error('基础能力包不可停用。')
    const set = new Set(this.state.disabled)
    if (enabled) set.delete(packId)
    else set.add(packId)
    this.state.disabled = [...set]
    await this.saveState()
    return this.reload()
  }

  async uninstallPack(packId: string): Promise<PackSummary[]> {
    if (packId === 'core') throw new Error('预装基础能力包不可卸载。')
    if (!packIdSchema.safeParse(packId).success) throw new Error('无效的能力包标识。')
    const target = resolve(this.rootDirectory, packId)
    if (!target.startsWith(resolve(this.rootDirectory) + sep)) throw new Error('非法的能力包路径。')
    await rm(target, { recursive: true, force: true })
    this.state.disabled = this.state.disabled.filter((id) => id !== packId)
    delete this.state.activeVersion[packId]
    await this.saveState()
    return this.reload()
  }

  importPackArchive(archivePath: string, expected?: Pick<PackManifest, 'id' | 'version' | 'name'>, signal?: AbortSignal): Promise<PackSummary> {
    const next = this.reloadQueue.then(() => this.installArchive(archivePath, expected, signal))
    this.reloadQueue = next.then(() => {}, () => {})
    return next
  }

  private async installArchive(archivePath: string, expected?: Pick<PackManifest, 'id' | 'version' | 'name'>, signal?: AbortSignal): Promise<PackSummary> {
    signal?.throwIfAborted()
    await mkdir(this.rootDirectory, { recursive: true, mode: 0o700 })
    // 在 packs/ 同级建临时目录解压，彻底避免跨文件系统 rename 触发 EXDEV。
    const stage = await mkdtemp(join(this.rootDirectory, '.import-'))
    try {
      try {
        await execFileAsync('tar', ['-xzf', archivePath, '-C', stage])
      } catch {
        throw new Error('无法解压能力包，请确认选择的是有效的 .nagi-pack 归档文件。')
      }
      if (expected) {
        const entries = await readdir(stage, { recursive: true, withFileTypes: true })
        if (entries.some(entry => !entry.isFile() && !entry.isDirectory())) {
          throw new Error('局域网能力包只能包含普通文件和目录。')
        }
      }
      const manifest = await verifyPackDirectory(stage)
      if (manifest.id === 'core') throw new Error('无法替换预装的基础能力包。')
      if (expected && (manifest.id !== expected.id || manifest.version !== expected.version || manifest.name !== expected.name)) {
        throw new Error('收到的能力包与所选分享不一致。')
      }
      const targetParent = join(this.rootDirectory, manifest.id)
      const targetDir = join(targetParent, manifest.version)
      await mkdir(targetParent, { recursive: true, mode: 0o700 })
      signal?.throwIfAborted()
      const backup = join(targetParent, '.' + randomUUID() + '.backup')
      let backedUp = false
      try {
        await rename(targetDir, backup)
        backedUp = true
      } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e }
      const previous = this.state.activeVersion[manifest.id]
      const wasDisabled = this.state.disabled.includes(manifest.id)
      let placed = false
      try {
        await rename(stage, targetDir)
        placed = true
        this.state.activeVersion[manifest.id] = manifest.version
        this.state.disabled = this.state.disabled.filter(id => id !== manifest.id)
        const summary = (await this.loadInstalledPacks()).find(item => item.id === manifest.id)
        if (!summary) throw new Error('能力包未出现在列表中。')
        if (expected && (summary.status !== 'ready' || summary.version !== expected.version)) {
          throw new Error(summary.error ?? '收到的能力包未能加载。')
        }
        await this.saveState()
        if (backedUp) await rm(backup, { recursive: true, force: true }).catch(() => {})
        return summary
      } catch (e) {
        if (placed) await rm(targetDir, { recursive: true, force: true })
        if (backedUp) await rename(backup, targetDir)
        if (previous === undefined) delete this.state.activeVersion[manifest.id]
        else this.state.activeVersion[manifest.id] = previous
        if (wasDisabled && !this.state.disabled.includes(manifest.id)) this.state.disabled.push(manifest.id)
        await this.loadInstalledPacks()
        throw e
      }
    } finally {
      await rm(stage, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  async exportPackArchive(packId: string, destinationPath: string): Promise<{ path: string; sha256: string; packId: string; version: string }> {
    const pack = this.loaded.get(packId)
    if (!pack) throw new Error(`未找到能力包：${packId}`)
    const outFile = destinationPath.endsWith('.nagi-pack')
      ? destinationPath
      : join(destinationPath, `${pack.manifest.id}-${pack.manifest.version}.nagi-pack`)
    try {
      await execFileAsync('tar', ['-czf', outFile, '-C', pack.directory, '.'])
    } catch {
      throw new Error('导出能力包归档失败，请检查目标目录写入权限。')
    }
    const sha256 = await sha256File(outFile)
    return { path: outFile, sha256, packId: pack.manifest.id, version: pack.manifest.version }
  }

  private buildPolicies(tools: string[]): PackToolPolicyView[] {
    return tools.map((name) => {
      const defaultRule = this.defaultRuleForTool(name)
      const rule = this.effectiveRuleForTool(name)
      return { name, rule, defaultRule, customized: !rulesEqual(rule, defaultRule) }
    })
  }

  list(): PackSummary[] {
    const core: PackSummary = {
      id: 'core',
      name: '基础能力包 (Core)',
      version: '1.0.0',
      description: '预装通用 Web 自动化底座：多席位隔离、语义读写、门禁交互、截图录屏、脱敏明文网络观测与子代理热交接。',
      kind: 'core',
      platform: null,
      status: 'ready',
      enabled: true,
      tools: [...CORE_UNIVERSAL_TOOLS],
      toolPolicies: this.buildPolicies(CORE_UNIVERSAL_TOOLS),
      disabledGenericTools: [],
      urlMatchers: ['http://*', 'https://*'],
      source: 'builtin',
      directory: 'builtin://core'
    }
    const external: PackSummary[] = [...this.loaded.values()].map((pack) => {
      const plat = pack.manifest.platform ?? pack.manifest.id
      const effectiveBlocked = CORE_UNIVERSAL_TOOLS.filter((tool) => this.isToolDisabledForPlatform(plat, tool))
      return {
        id: pack.manifest.id,
        name: pack.manifest.name,
        version: pack.manifest.version,
        description: pack.manifest.description ?? '',
        kind: 'site',
        platform: plat,
        status: pack.status,
        enabled: pack.status !== 'disabled',
        tools: [...pack.tools],
        toolPolicies: this.buildPolicies(pack.tools),
        disabledGenericTools: effectiveBlocked,
        urlMatchers: [...(pack.manifest.urlMatchers ?? [])],
        source: 'local-file',
        directory: pack.directory,
        ...(pack.error ? { error: pack.error } : {})
      }
    })
    return [core, ...external]
  }
}

export async function buildPackManifestHashes(dir: string): Promise<Record<string, string>> {
  const result: Record<string, string> = {}
  async function walk(current: string, prefix: string) {
    const entries = await readdir(current, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      const full = join(current, entry.name)
      if (entry.isDirectory()) {
        await walk(full, rel)
      } else if (entry.isFile() && rel !== 'manifest.json') {
        result[rel] = await sha256File(full)
      }
    }
  }
  await walk(dir, '')
  return result
}

export function packArchiveFilename(id: string, version: string) {
  return `${basename(id)}-${basename(version)}.nagi-pack`
}
