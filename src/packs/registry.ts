import { ToolNotes, type ToolNoteCandidates } from './tool-notes.ts'
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, rmdir, writeFile } from 'node:fs/promises'
import { basename, join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import type { PackManifest, PackSummary, PackToolPolicyView, SitePackContext, SitePackModule, ToolDisableRule } from './types'

import { createPackArchive, createProductArchive, digest, readInstalledPack, readPackArchive, writePackFiles, PACK_ARCHIVE_UNPACK_BYTES, type LoadedPackArchive } from './product-archive.ts'
import { CORE_API_VERSION, CORE_PACK_VERSION, compatibilityForProduct, productForPack,
  type PackArchiveEntry, type PackArchiveImport, type PackArchiveIssue, type PackArchivePreview } from './product.ts'

export const packIdSchema = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/)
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
  tools: z.array(z.string().min(1).max(80)).optional(),
  disabledGenericTools: z.array(z.string().min(1).max(80)).max(64).optional(),
  permissions: z.array(z.enum(['cdp_eval', 'websocket_observe', 'account_pool', 'network_read'])).max(16).optional(),
  entry: z.string().min(1).max(160).optional(),
  files: z.record(z.string().min(1).max(200), sha256Schema).optional(),
  dependencies: z.array(z.strictObject({id:packIdSchema,minVersion:versionSchema.optional(),
    maxVersionExclusive:versionSchema.optional()})).optional()
}).refine(pack => {
  const dependencies = pack.dependencies ?? []
  return new Set(dependencies.map(dependency => dependency.id)).size === dependencies.length &&
    dependencies.every(({id,minVersion,maxVersionExclusive}) => id !== pack.id &&
      (!minVersion || !maxVersionExclusive || compareSemverDesc(minVersion,maxVersionExclusive) > 0))
}, {path:['dependencies'],message:'依赖包必须唯一、不得依赖自身，且版本范围必须有效。'})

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
  registeredTools?: Set<string>
  noteIdentity?: string
  status: PackSummary['status']
  error?: string
}

/** Standard SemVer descending comparison (1.0.0 > 1.0.0-alpha). */
export function compareSemverDesc(a: string, b: string): number {
  const parts = (version: string) => {
    const dash = version.indexOf('-')
    return {core:(dash < 0 ? version : version.slice(0,dash)).split('.').map(BigInt),
      pre:dash < 0 ? null : version.slice(dash + 1).split('.')}
  }
  const first = parts(a), second = parts(b)
  for (let i = 0; i < 3; i++) {
    if (first.core[i] !== second.core[i]) return first.core[i] > second.core[i] ? -1 : 1
  }
  if (!first.pre || !second.pre) return first.pre ? 1 : second.pre ? -1 : 0
  for (let i = 0; i < Math.min(first.pre.length,second.pre.length); i++) {
    const left = first.pre[i], right = second.pre[i]
    if (left === right) continue
    const leftNumeric = /^\d+$/u.test(left), rightNumeric = /^\d+$/u.test(right)
    if (leftNumeric && rightNumeric) {
      if (BigInt(left) === BigInt(right)) continue
      return BigInt(left) > BigInt(right) ? -1 : 1
    }
    if (leftNumeric !== rightNumeric) return leftNumeric ? 1 : -1
    return left > right ? -1 : 1
  }
  return second.pre.length - first.pre.length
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

function parseArchiveManifest(raw: unknown): PackManifest {
  return packManifestSchema.parse(raw)
}

function optionalStat(path: string) {
  return lstat(path).catch(error => {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return null
  })
}

async function verifyPackDirectory(dir: string): Promise<PackManifest> {
  let raw: unknown
  try {
    raw = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'))
  } catch {
    throw new Error('Toolset缺少有效的 manifest.json 清单文件。')
  }
  const parsed = packManifestSchema.safeParse(raw)
  if (!parsed.success) {
    throw new Error(`Toolset清单格式无效：${parsed.error.issues[0]?.message ?? '字段不合法'}`)
  }
  const manifest = parsed.data
  if (manifest.files) {
    for (const [relPath, expectedHash] of Object.entries(manifest.files)) {
      if (relPath.includes('..') || relPath.startsWith('/')) {
        throw new Error(`Toolset清单包含非法路径：${relPath}`)
      }
      const fullPath = resolve(dir, relPath)
      if (!fullPath.startsWith(resolve(dir) + sep)) {
        throw new Error(`Toolset清单路径越界：${relPath}`)
      }
      const stat = await lstat(fullPath).catch(() => null)
      if (!stat?.isFile()) throw new Error(`Toolset缺少声明的文件：${relPath}`)
      const actual = await sha256File(fullPath)
      if (actual !== expectedHash) {
        throw new Error(`文件完整性校验失败（SHA-256 mismatch for ${relPath}）`)
      }
    }
  }
  return manifest
}

export class PackRegistry {
  readonly notes: ToolNotes
  readonly rootDirectory: string
  private readonly statePath: string
  private state: PersistedPackState = { disabled: [], activeVersion: {}, toolRules: {} }
  private loaded = new Map<string, LoadedPack>()
  private reloadQueue: Promise<void> = Promise.resolve()
  private reloadNonce = 0

  constructor(dataDirectory: string) {
    this.rootDirectory = join(dataDirectory, 'packs')
    this.statePath = join(this.rootDirectory, 'state.json')
    this.notes = new ToolNotes(join(dataDirectory,'tool-notes.json'))
  }

  async initialize(): Promise<void> {
    await mkdir(this.rootDirectory, { recursive: true, mode: 0o700 })
    await this.loadState()
    await this.notes.initialize()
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
    return this.queueChange(() => this.loadInstalledPacks())
  }

  private queueChange<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.reloadQueue.then(operation)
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
            throw new Error('Toolset目录名称与清单 id/version 不一致。')
          }
          let mod: SitePackModule | null = null
          if (!isDisabled && manifest.entry) {
            const entryPath = resolve(dir, manifest.entry)
            if (!entryPath.startsWith(resolve(dir) + sep)) throw new Error('Toolset入口路径无效。')
            const imported = await import(`${pathToFileURL(entryPath).href}?nagi_reload=${this.reloadNonce}`)
            if (typeof imported?.registerSitePack !== 'function') {
              throw new Error('Toolset入口未导出 registerSitePack(ctx)。')
            }
            mod = imported as SitePackModule
          }
          const status: PackSummary['status'] = isDisabled
            ? 'disabled'
            : i > 0
              ? 'previous_version_active'
              : 'ready'
          const noteIdentity = this.noteIdentity(manifest)
          const previous = this.loaded.get(packId)
          const registeredTools = previous?.noteIdentity === noteIdentity ? previous.registeredTools : undefined
          loaded.set(packId, {
            manifest,
            directory: dir,
            module: mod,
            tools: [...new Set([...(manifest.tools ?? []),...(registeredTools ?? [])])],
            noteIdentity,
            registeredTools,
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
          error: firstError ?? 'Toolset加载失败。'
        })
      }
    }
    this.loaded = loaded
    return this.list()
  }

  setToolNote(tool:string,note:string) {
    if (!this.list().some(pack => pack.tools.includes(tool))) throw new Error('当前能力目录中没有这个工具。')
    return this.notes.set(tool,note)
  }

  sitePackPlatforms(): Map<string,string> {
    return new Map([...this.loaded].map(([id,pack]) => [id,pack.manifest.platform ?? id]))
  }

  declaredSiteTools(id: string): readonly string[] | undefined {
    return this.loaded.get(id)?.manifest.tools
  }

  hasActiveSitePack(id: string): boolean {
    const pack = this.loaded.get(id)
    return Boolean(pack && pack.status !== 'disabled' && pack.status !== 'unavailable')
  }

  registerActiveSitePacks(ctx: SitePackContext, selected?: readonly string[]): void {
    const allowed = selected === undefined ? null : new Set(selected)
    for (const [id, pack] of this.loaded) {
      if (allowed && !allowed.has(id)) continue
      if (!pack.module || pack.status === 'disabled' || pack.status === 'unavailable') continue
      const names: string[] = []
      const scopedRegistrar: SitePackContext['registerTool'] = (name, description, input, handler, options) => {
        names.push(name)
        ctx.registerTool(name, description, input, handler, options)
      }
      const observe = () => {
        pack.registeredTools = new Set([...(pack.registeredTools ?? []),...names])
        pack.tools = [...new Set([...(pack.manifest.tools ?? []),...pack.registeredTools])]
        if (pack.noteIdentity) this.notes.verifyCandidates(pack.noteIdentity,pack.registeredTools)
      }
      const registration = pack.module.registerSitePack({ ...ctx, registerTool: scopedRegistrar })
      if (registration) void registration.then(observe,() => {})
      else observe()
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
    return this.queueChange(async () => {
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
    })
  }

  async setEnabled(packId: string, enabled: boolean): Promise<PackSummary[]> {
    return this.queueChange(async () => {
      if (packId === 'core') throw new Error('基础Toolset不可停用。')
      const set = new Set(this.state.disabled)
      if (enabled) set.delete(packId)
      else set.add(packId)
      this.state.disabled = [...set]
      await this.saveState()
      return this.loadInstalledPacks()
    })
  }

  async uninstallPack(packId: string): Promise<PackSummary[]> {
    return this.queueChange(async () => {
      if (packId === 'core') throw new Error('预装基础Toolset不可卸载。')
      if (!packIdSchema.safeParse(packId).success) throw new Error('无效的Toolset标识。')
      const target = resolve(this.rootDirectory, packId)
      if (!target.startsWith(resolve(this.rootDirectory) + sep)) throw new Error('非法的Toolset路径。')
      await rm(target, { recursive: true, force: true })
      this.state.disabled = this.state.disabled.filter((id) => id !== packId)
      delete this.state.activeVersion[packId]
      await this.saveState()
      return this.loadInstalledPacks()
    })
  }

  importPackArchive(archivePath: string, expected?: Pick<PackManifest, 'id' | 'version' | 'name'>, signal?: AbortSignal): Promise<PackSummary> {
    return this.queueChange(() => this.installArchive(archivePath, expected, signal))
  }

  private async installArchive(archivePath: string, expected?: Pick<PackManifest, 'id' | 'version' | 'name'>, signal?: AbortSignal): Promise<PackSummary> {
    signal?.throwIfAborted()
    await mkdir(this.rootDirectory, { recursive: true, mode: 0o700 })
    // 在 packs/ 同级建临时目录解压，彻底避免跨文件系统 rename 触发 EXDEV。
    const stage = await mkdtemp(join(this.rootDirectory, '.import-'))
    try {
      const archived = await readPackArchive(archivePath,parseArchiveManifest)
      if (archived.kind !== 'pack') throw Error('请选择单个Toolset的旧版归档。')
      this.requireArchiveCompatibility(await this.archiveDependencyIssues(archived))
      const {manifest,files} = archived.packs[0]
      await writePackFiles(stage,files)
      if (expected && (manifest.id !== expected.id || manifest.version !== expected.version || manifest.name !== expected.name)) {
        throw new Error('收到的Toolset与所选分享不一致。')
      }
      const targetParent = join(this.rootDirectory, manifest.id)
      const parentState = await optionalStat(targetParent)
      if (parentState && !parentState.isDirectory()) throw Error('Toolset的目标目录无效。')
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
        if (!summary) throw new Error('Toolset未出现在列表中。')
        if (expected && (summary.status !== 'ready' || summary.version !== expected.version)) {
          throw new Error(summary.error ?? '收到的Toolset未能加载。')
        }
        await this.saveState()
        if (backedUp) await rm(backup, { recursive: true, force: true }).catch(() => {})
        return {...summary,...await this.mergeArchiveNotes(archived)}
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

  exportPackArchive(packId: string, destinationPath: string): Promise<{ path: string; sha256: string; packId: string; version: string }> {
    return this.queueChange(async () => {
      const pack = this.loaded.get(packId)
      if (!pack || pack.status === 'unavailable') throw Error('未找到可导出的Toolset。')
      const member = await readInstalledPack(pack.directory,parseArchiveManifest)
      if (this.noteIdentity(member.manifest) !== pack.noteIdentity)
        throw Error('导出期间安装的Toolset发生变化。')
      const {notes,candidates} = await this.scopedArchiveNotes([pack])
      const bytes = await createPackArchive(member,notes,candidates)
      const path = destinationPath.endsWith('.nagi-pack') ? destinationPath :
        join(destinationPath,packArchiveFilename(pack.manifest.id,pack.manifest.version))
      await this.writeArchive(path,bytes)
      return {path,sha256:digest(bytes),packId:pack.manifest.id,version:pack.manifest.version}
    })
  }

  private async writeArchive(path: string, bytes: Buffer) {
    const tmp = path + '.' + randomUUID() + '.tmp'
    try {
      await writeFile(tmp,bytes,{flag:'wx',mode:0o600})
      await rename(tmp,path)
    } finally { await rm(tmp,{force:true}).catch(() => undefined) }
  }

  private noteIdentity(manifest:PackManifest) {
    return digest(Buffer.from(JSON.stringify(manifest)))
  }

  private async scopedArchiveNotes(packs: LoadedPack[]) {
    const saved = await this.notes.list()
    const notes = new Map<string,string>()
    const candidates:ToolNoteCandidates = {}
    for (const pack of packs) {
      const declared = new Set(pack.manifest.tools ?? [])
      for (const name of declared) if (Object.hasOwn(saved,name) && saved[name]) notes.set(name,saved[name])
      const dynamic = Object.fromEntries([...(pack.registeredTools ?? [])]
        .filter(name => !declared.has(name) && Object.hasOwn(saved,name) && saved[name])
        .map(name => [name,saved[name]]))
      if (Object.keys(dynamic).length) candidates[pack.manifest.id] = dynamic
    }
    return {notes:Object.fromEntries(notes),candidates}
  }

  private async mergeArchiveNotes(archive: LoadedPackArchive): Promise<Pick<PackArchiveImport,'toolNotesStatus'>> {
    if (!archive.toolNotes && !archive.toolNoteCandidates) return {}
    try {
      if (archive.toolNotes) await this.notes.mergeMissing(archive.toolNotes)
      let pending = false
      for (const {manifest} of archive.packs) {
        const candidates = archive.toolNoteCandidates
        if (!candidates || !Object.hasOwn(candidates,manifest.id)) continue
        const values = candidates[manifest.id]
        const identity = this.noteIdentity(manifest)
        await this.notes.rememberCandidates(identity,values)
        const current = this.loaded.get(manifest.id)
        if (current?.noteIdentity === identity && current.registeredTools) {
          await this.notes.verifyCandidates(identity,current.registeredTools)
        } else pending = true
      }
      return {toolNotesStatus:pending ? 'pending_registration' : 'merged'}
    } catch { return {toolNotesStatus:'retry_required'} }
  }

  exportProductArchive(productId: string, packIds: string[] | undefined, destinationPath: string) {
    return this.queueChange(async () => {
      const available = [...this.loaded.values()].filter(candidate =>
        candidate.status !== 'unavailable' && productForPack(candidate.manifest)?.id === productId)
      const requested = packIds === undefined ? available.map(candidate => candidate.manifest.id) : [...new Set(packIds)]
      if (!requested.length) throw Error('请选择需要导出的已安装产品Toolset。')
      const selection = requested.map(id => {
        const pack = available.find(candidate => candidate.manifest.id === id)
        if (!pack) throw Error('所选Toolset不属于该产品，或当前无法导出。')
        return pack
      })
      const product = productForPack(selection[0].manifest)!
      const members: LoadedPackArchive['packs'] = []
      let remaining = PACK_ARCHIVE_UNPACK_BYTES
      for (const pack of selection) {
        const member = await readInstalledPack(pack.directory, parseArchiveManifest, remaining)
        if (this.noteIdentity(member.manifest) !== pack.noteIdentity ||
            productForPack(member.manifest)?.id !== product.id) throw Error('导出期间安装的Toolset发生变化。')
        for (const file of member.files.values()) remaining -= file.length
        members.push(member)
      }
      const {notes,candidates} = await this.scopedArchiveNotes(selection)
      const bytes = await createProductArchive(product,members,notes,candidates)
      const outFile = /\.nagi-(?:pack|product)$/iu.test(destinationPath) ? destinationPath :
        join(destinationPath, product.id + '.nagi-product')
      await this.writeArchive(outFile,bytes)
      return {path:outFile,sha256:digest(bytes),product,
        packs:members.map(({manifest}) => ({id:manifest.id,name:manifest.name,version:manifest.version}))}
    })
  }

  previewPackArchive(archivePath: string): Promise<PackArchivePreview> {
    return this.queueChange(async () => this.describePackArchive(await readPackArchive(archivePath,parseArchiveManifest)))
  }

  importProductArchive(archivePath: string, options: {expectedSha256?:string; signal?:AbortSignal; activatePackIds?:readonly string[]} = {}): Promise<PackArchiveImport> {
    return this.queueChange(async () => {
      const {signal} = options
      signal?.throwIfAborted()
      const archive = await readPackArchive(archivePath,parseArchiveManifest,options.expectedSha256)
      const preview = await this.describePackArchive(archive)
      this.requireArchiveCompatibility(preview.issues)
      if (preview.packs.some(pack => pack.disposition === 'conflict')) throw Error('已有Toolset的同一版本存在冲突，导入未执行。')
      const pending = archive.packs.filter((_,index) => preview.packs[index].disposition !== 'existing')
      const skipped = preview.packs.filter(pack => pack.disposition === 'existing').map(pack => pack.id)
      const activate = new Set(options.activatePackIds ?? [])
      if ([...activate].some(id => !preview.packs.some(pack => pack.id === id))) {
        throw Error('只能切换本次归档中的Toolset版本。')
      }
      if (!pending.length && !activate.size) return {...preview,installed:[],skipped,...await this.mergeArchiveNotes(archive)}

      await mkdir(this.rootDirectory,{recursive:true,mode:0o700})
      const stage = await mkdtemp(join(this.rootDirectory,'.product-import-'))
      const paths: Array<{path:string; id:string}> = []
      const createdParents: string[] = []
      const activeBefore = {...this.state.activeVersion}
      const loadedBefore = this.loaded
      try {
        for (const {manifest,files} of pending) {
          signal?.throwIfAborted()
          await writePackFiles(join(stage,manifest.id),files)
        }
        for (const {manifest:{id,version}} of pending) {
          signal?.throwIfAborted()
          const parent = join(this.rootDirectory,id)
          const parentState = await optionalStat(parent)
          if (parentState && !parentState.isDirectory()) throw Error('产品Toolset的目标目录无效。')
          if (!parentState) {
            await mkdir(parent,{mode:0o700})
            createdParents.push(parent)
          }
          const path = join(parent,version)
          if (await optionalStat(path)) throw Error('确认导入时发现本机已出现相同版本，请重新预览。')
          await rename(join(stage,id),path)
          paths.push({path,id})
          const current = loadedBefore.get(id)
          this.state.activeVersion[id] = current && current.status !== 'unavailable' ? current.manifest.version : version
        }
        for (const {id,version} of preview.packs) {
          if (activate.has(id)) this.state.activeVersion[id] = version
        }
        const loaded = await this.loadInstalledPacks()
        const changed = new Set([...pending.map(member => member.manifest.id), ...activate])
        for (const id of changed) {
          const summary = loaded.find(item => item.id === id)
          if (!summary || summary.status === 'unavailable' || summary.version !== this.state.activeVersion[id])
            throw Error('产品归档中的Toolset未能加载，整批导入已取消。')
        }
        signal?.throwIfAborted()
        await this.saveState()
        return {...preview,installed:paths.map(item => item.id),skipped,...await this.mergeArchiveNotes(archive)}
      } catch (error) {
        this.state.activeVersion = activeBefore
        this.loaded = loadedBefore
        const rollback = await Promise.allSettled(paths.map(({path}) => rm(path,{recursive:true,force:true})))
        if (rollback.some(item => item.status === 'rejected')) throw Error('部分产品Toolset未能回滚，请检查安装目录。',{cause:error})
        for (const parent of createdParents) await rmdir(parent).catch(() => undefined)
        throw error
      } finally { await rm(stage,{recursive:true,force:true}).catch(() => undefined) }
    })
  }

  private async describePackArchive(archive: LoadedPackArchive): Promise<PackArchivePreview> {
    const packs: PackArchiveEntry[] = []
    for (const {manifest,files} of archive.packs) {
      const {id,version,name,description = '',platform = null} = manifest
      const previous = this.loaded.get(id)
      const parent = join(this.rootDirectory,id)
      const parentState = await optionalStat(parent)
      const status = parentState?.isDirectory() ? await optionalStat(join(parent,version)) : null
      let disposition: PackArchiveEntry['disposition'] = parentState || previous ? 'new_version' : 'new'
      if ((parentState && !parentState.isDirectory()) || (status && !status.isDirectory()) ||
          (previous && previous.status !== 'unavailable' && productForPack(previous.manifest)?.id !== productForPack(manifest)?.id)) {
        disposition = 'conflict'
      } else if (status) {
        try {
          const installed = await readInstalledPack(join(parent,version),parseArchiveManifest)
          disposition = installed.files.size === files.size && [...files].every(([path,contents]) => {
            const current = installed.files.get(path)
            return current !== undefined && contents.equals(current)
          }) ? 'existing' : 'conflict'
        } catch { disposition = 'conflict' }
      }
      const activeVersion = previous?.status !== 'unavailable' ? previous?.manifest.version : undefined
      packs.push({id,version,name,description,platform,disposition,...(activeVersion && {activeVersion}),
        ...(manifest.dependencies?.length && {dependencies:manifest.dependencies})})
    }
    const toolNoteCount = Object.keys(archive.toolNotes ?? {}).length + Object.values(archive.toolNoteCandidates ?? {})
      .reduce((sum,notes) => sum + Object.keys(notes).length,0)
    const product = archive.product ?? productForPack(archive.packs[0].manifest)
    const compatibility = archive.compatibility ?? (product && compatibilityForProduct(product))
    const issues = await this.archiveDependencyIssues(archive)
    return {kind:archive.kind,product:archive.product,packs,sha256:archive.sha256,compatibility,
      ...(toolNoteCount && {toolNoteCount}),...(issues.length && {issues})}
  }

  private async archiveDependencyIssues(archive: LoadedPackArchive): Promise<PackArchiveIssue[]> {
    const issues: PackArchiveIssue[] = []
    const archivePack = archive.packs[0].manifest
    const product = archive.product ?? productForPack(archivePack)
    const compatibility = archive.compatibility
    if (compatibility && product) {
      const canonical = compatibilityForProduct(product)
      if (compatibility.coreApiVersion !== CORE_API_VERSION)
        issues.push({packId:archivePack.id,code:'core_api_unsupported',actualVersion:String(CORE_API_VERSION)})
      if (compatibility.productId !== canonical.productId || compatibility.compatibleWith.length !== canonical.compatibleWith.length ||
          !canonical.compatibleWith.every(id => compatibility.compatibleWith.includes(id)))
        issues.push({packId:archivePack.id,code:'product_compatibility_invalid'})
    }

    const incoming = new Map(archive.packs.map(({manifest}) => [manifest.id,manifest]))
    const installed = new Map<string, Promise<Array<{version:string; productId:string}>>>()
    for (const {manifest} of archive.packs) {
      for (const dependency of manifest.dependencies ?? []) {
        const {id,minVersion,maxVersionExclusive} = dependency
        const expected = {packId:manifest.id,dependencyId:id,minVersion,maxVersionExclusive}
        const family = productForPack(manifest)?.id
        const selected = incoming.get(id)
        const candidates = selected ? [{version:selected.version,productId:productForPack(selected)?.id ?? ''}] : []
        const matches = (version: string) => (!minVersion || compareSemverDesc(version,minVersion) <= 0) &&
          (!maxVersionExclusive || compareSemverDesc(version,maxVersionExclusive) > 0)
        const accepted = ({version,productId}: {version:string; productId:string}) =>
          (productId === 'core' || productId === family) && matches(version)
        if (candidates.some(accepted)) continue
        if (!installed.has(id)) installed.set(id,this.verifiedDependencyVersions(id))
        candidates.push(...await installed.get(id)!)
        if (candidates.some(accepted)) continue
        const compatible = candidates.filter(candidate => candidate.productId === 'core' || candidate.productId === family)
        if (compatible.length) {
          const actualVersion = compatible.map(candidate => candidate.version).sort(compareSemverDesc)[0]
          issues.push({...expected,code:'dependency_version',actualVersion})
        } else issues.push({...expected,code:candidates.length ? 'incompatible_dependency' : 'missing_dependency'})
      }
    }
    return issues
  }

  private async verifiedDependencyVersions(id: string): Promise<Array<{version:string; productId:string}>> {
    if (id === 'core') return [{version:CORE_PACK_VERSION,productId:'core'}]
    const parent = join(this.rootDirectory,id)
    if (!(await optionalStat(parent))?.isDirectory()) return []
    const entries = await readdir(parent,{withFileTypes:true})
    const installed: Array<{version:string; productId:string}> = []
    for (const entry of entries) {
      if (!entry.isDirectory() || !versionSchema.safeParse(entry.name).success) continue
      try {
        const {manifest} = await readInstalledPack(join(parent,entry.name),parseArchiveManifest)
        const productId = productForPack(manifest)?.id
        if (productId && manifest.id === id && manifest.version === entry.name) installed.push({version:entry.name,productId})
      } catch { /* A damaged local version cannot satisfy an archive dependency. */ }
    }
    return installed
  }

  private requireArchiveCompatibility(issues: PackArchiveIssue[] | undefined) {
    if (!issues?.length) return
    const first = issues[0]
    if (first.code === 'core_api_unsupported' || first.code === 'product_compatibility_invalid')
      throw Error('Toolset归档的 Core API 或产品兼容声明与当前 Nagi 不匹配。')
    if (first.code === 'incompatible_dependency')
      throw Error('依赖包与当前产品不兼容：' + first.packId + ' → ' + first.dependencyId)
    const required = [first.minVersion && '≥ ' + first.minVersion,first.maxVersionExclusive && '< ' + first.maxVersionExclusive]
      .filter(Boolean).join('，')
    throw Error('导入缺少所需Toolset或版本：' + first.packId + ' → ' + first.dependencyId + (required ? '（' + required + '）' : ''))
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
      name: 'Core Toolset',
      version: CORE_PACK_VERSION,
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
