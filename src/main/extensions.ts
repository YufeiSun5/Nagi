import { randomUUID } from 'node:crypto'
import { cp, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, extname, join, resolve, sep } from 'node:path'
import { z } from 'zod'
import { isExtensionArchive, parseExtensionManifest, unpackExtensionArchive } from './extension-archive.ts'
import { extensionNewTabPath } from '../shared/extension-pages.ts'
import type { ExtensionSettingsPatch } from '../shared/desktop'

export type InstalledExtension = {
  id: string
  name: string
  version: string
  dir: string
  enabled: boolean
  pinned: boolean
  popup?: string
  options?: string
  new_tab?: string
  icon_data_url?: string
}

export type ChromeExtensionCandidate = {
  chrome_id: string
  name: string
  version: string
  path: string
  icon_data_url?: string
}

const installedSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  version: z.string().min(1),
  dir: z.string().min(1),
  enabled: z.boolean(),
  pinned: z.boolean().default(true),
  popup: z.string().optional(),
  options: z.string().optional(),
  new_tab: z.string().optional(),
  icon_data_url: z.string().optional()
})

type IconMap = string | Record<string, string>
type RawManifest = {
  name?: string
  short_name?: string
  version?: string
  default_locale?: string
  icons?: Record<string, string>
  action?: { default_popup?: string; default_icon?: IconMap }
  browser_action?: { default_popup?: string; default_icon?: IconMap }
  options_page?: string
  options_ui?: { page?: string }
}

async function resolveLocalized(root: string, value: string, defaultLocale?: string): Promise<string> {
  const match = /^__MSG_([A-Za-z0-9_@]+)__$/.exec(value.trim())
  if (!match) return value.trim()
  const key = match[1]
  const locales = ['zh_CN', 'zh', 'zh_TW',
    ...(typeof defaultLocale === 'string' && /^[a-zA-Z0-9_]+$/.test(defaultLocale) ? [defaultLocale] : []),
    'en', 'en_US']
  for (const locale of locales) {
    try {
      const raw = await readFile(join(root, '_locales', locale, 'messages.json'), 'utf8')
      const messages = JSON.parse(raw) as Record<string, { message?: string }>
      const direct = messages[key]?.message
      if (direct) return direct.trim()
      const lower = Object.entries(messages).find(([k]) => k.toLowerCase() === key.toLowerCase())?.[1]?.message
      if (lower) return lower.trim()
    } catch {
      // Try next locale fallback.
    }
  }
  return value.trim()
}

function cleanRelativePath(raw?: string): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined
  const trimmed = raw.trim().replace(/^\/+/, '')
  if (!trimmed || trimmed.includes('..') || /^[a-z]+:/i.test(trimmed)) return undefined
  return trimmed
}

function pickIconRelative(source?: IconMap): string | undefined {
  if (!source) return undefined
  if (typeof source === 'string') return cleanRelativePath(source)
  for (const preferred of ['48', '64', '128', '32', '96', '16', '256']) {
    const candidate = cleanRelativePath(source[preferred])
    if (candidate) return candidate
  }
  for (const value of Object.values(source)) {
    const candidate = cleanRelativePath(value)
    if (candidate) return candidate
  }
  return undefined
}

async function readIconDataUrl(dir: string, manifest: RawManifest): Promise<string | undefined> {
  const candidates = [
    pickIconRelative(manifest.action?.default_icon),
    pickIconRelative(manifest.browser_action?.default_icon),
    pickIconRelative(manifest.icons)
  ].filter((value): value is string => Boolean(value))
  for (const rel of candidates) {
    try {
      const full = resolve(dir, rel)
      if (!full.startsWith(resolve(dir) + sep)) continue
      const bytes = await readFile(full)
      if (bytes.length === 0 || bytes.length > 262_144) continue
      const ext = extname(full).toLowerCase()
      const mime = ext === '.png' ? 'image/png'
        : ext === '.svg' ? 'image/svg+xml'
          : ext === '.webp' ? 'image/webp'
            : ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ''
      if (!mime) continue
      return `data:${mime};base64,${bytes.toString('base64')}`
    } catch {
      // Try next icon candidate.
    }
  }
  return undefined
}

function conciseExtensionName(fullName: string, shortName?: string): string {
  const cleanShort = shortName?.trim()
  if (cleanShort && !/^__MSG_/.test(cleanShort) && fullName.length > 20) return cleanShort
  if (fullName.length > 24) {
    const trimmed = fullName.split(/\s+[-–—|:]\s+|\s*[|｜：]\s*/)[0]?.trim()
    if (trimmed && trimmed.length >= 2) return trimmed
  }
  return fullName
}

export async function readManifestMeta(dir: string) {
  const raw = parseExtensionManifest(await readFile(join(dir, 'manifest.json'), 'utf8')) as RawManifest
  const fullName = await resolveLocalized(dir, String(raw.name), raw.default_locale)
  const shortName = raw.short_name ? await resolveLocalized(dir, String(raw.short_name), raw.default_locale) : undefined
  const name = conciseExtensionName(fullName, shortName)
  const popup = cleanRelativePath(raw.action?.default_popup ?? raw.browser_action?.default_popup)
  const options = cleanRelativePath(raw.options_ui?.page ?? raw.options_page)
  const icon_data_url = await readIconDataUrl(dir, raw)
  return { name: name || basename(dir), version: String(raw.version), popup, options,
    new_tab: extensionNewTabPath(raw), icon_data_url }
}

async function findManifestRoot(dir: string): Promise<string> {
  try {
    await stat(join(dir, 'manifest.json'))
    return dir
  } catch {
    const entries = await readdir(dir, { withFileTypes: true })
    const dirs = entries.filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== '__MACOSX')
    if (dirs.length === 1) {
      const nested = join(dir, dirs[0].name)
      await stat(join(nested, 'manifest.json'))
      return nested
    }
    throw new Error('未在所选文件或目录中找到 manifest.json。')
  }
}

export async function discoverChromeExtensions(): Promise<ChromeExtensionCandidate[]> {
  const chromeRoot = process.platform === 'win32'
    ? join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'Google', 'Chrome', 'User Data')
    : join(homedir(), 'Library', 'Application Support', 'Google', 'Chrome')
  let profileDirs: string[] = []
  try {
    const entries = await readdir(chromeRoot, { withFileTypes: true })
    profileDirs = entries
      .filter((entry) => entry.isDirectory() && (entry.name === 'Default' || entry.name.startsWith('Profile ')))
      .map((entry) => join(chromeRoot, entry.name, 'Extensions'))
  } catch {
    return []
  }
  const seen = new Map<string, ChromeExtensionCandidate>()
  for (const extRoot of profileDirs) {
    let ids: string[] = []
    try {
      ids = (await readdir(extRoot, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory() && /^[a-p]{32}$/.test(entry.name))
        .map((entry) => entry.name)
    } catch {
      continue
    }
    for (const chromeId of ids) {
      if (seen.has(chromeId)) continue
      try {
        const versions = (await readdir(join(extRoot, chromeId), { withFileTypes: true }))
          .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
          .map((entry) => entry.name)
          .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
        for (const version of versions) {
          const dir = join(extRoot, chromeId, version)
          try {
            const meta = await readManifestMeta(dir)
            seen.set(chromeId, {
              chrome_id: chromeId, name: meta.name, version: meta.version, path: dir,
              ...(meta.icon_data_url ? { icon_data_url: meta.icon_data_url } : {})
            })
            break
          } catch {
            // Try older version folder if needed.
          }
        }
      } catch {
        // Ignore unreadable folder.
      }
    }
  }
  return Array.from(seen.values()).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
}

export class ExtensionStore {
  private readonly root: string
  private readonly registryFile: string
  private items: InstalledExtension[] = []
  private writeQueue = Promise.resolve()

  constructor(userDataDir: string) {
    this.root = join(userDataDir, 'chrome-extensions')
    this.registryFile = join(this.root, 'registry.json')
  }

  async load() {
    await mkdir(this.root, { recursive: true, mode: 0o700 })
    try {
      const parsed = z.array(installedSchema).parse(JSON.parse(await readFile(this.registryFile, 'utf8')))
      const valid: InstalledExtension[] = []
      for (const item of parsed) {
        try {
          await stat(join(item.dir, 'manifest.json'))
          const raw = await readFile(join(item.dir, 'manifest.json'), 'utf8')
          item.new_tab = extensionNewTabPath(parseExtensionManifest(raw))
          if (!item.icon_data_url || item.name.length > 24) {
            const meta = await readManifestMeta(item.dir).catch(() => null)
            if (meta?.icon_data_url) item.icon_data_url = meta.icon_data_url
            if (meta?.name) item.name = meta.name
          }
          valid.push(item)
        } catch {
          // Drop missing extension directory.
        }
      }
      this.items = valid
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      this.items = []
    }
  }

  list(): InstalledExtension[] {
    return this.items.map((item) => ({ ...item }))
  }

  enabled(): InstalledExtension[] {
    return this.items.filter((item) => item.enabled).map((item) => ({ ...item }))
  }

  findByDir(dir: string): InstalledExtension | undefined {
    const resolved = resolve(dir)
    return this.items.find((item) => resolve(item.dir) === resolved)
  }

  private persist(update: (items: InstalledExtension[]) => InstalledExtension[]): Promise<InstalledExtension[]> {
    const writing = this.writeQueue.catch(() => undefined).then(async () => {
      await mkdir(this.root, { recursive: true, mode: 0o700 })
      const next = update(this.items)
      const temp = this.registryFile + '.' + randomUUID()
      try {
        await writeFile(temp, JSON.stringify(next, null, 2), { mode: 0o600 })
        await rename(temp, this.registryFile)
      } finally {
        await unlink(temp).catch(() => undefined)
      }
      this.items = next
      return this.list()
    })
    this.writeQueue = writing.then(() => undefined, () => undefined)
    return writing
  }

  async installFromPath(sourcePath: string): Promise<InstalledExtension> {
    const resolved = resolve(sourcePath)
    const info = await stat(resolved)
    const stage = await mkdtemp(join(tmpdir(), 'nagi-ext-stage-'))
    try {
      let manifestDir: string
      if (info.isDirectory()) {
        manifestDir = await findManifestRoot(resolved)
      } else {
        if (!isExtensionArchive(resolved)) throw new Error('仅支持 Chrome 扩展文件夹、.crx 或 .zip 安装包。')
        manifestDir = join(stage, 'unpacked')
        await mkdir(manifestDir)
        await unpackExtensionArchive(resolved, manifestDir)
      }

      const meta = await readManifestMeta(manifestDir)
      const id = randomUUID()
      const targetDir = join(this.root, id)
      await mkdir(this.root, { recursive: true, mode: 0o700 })
      const installed: InstalledExtension = {
        id, name: meta.name, version: meta.version, dir: targetDir, enabled: true, pinned: true,
        ...(meta.popup ? { popup: meta.popup } : {}),
        ...(meta.options ? { options: meta.options } : {}),
        ...(meta.new_tab ? { new_tab: meta.new_tab } : {}),
        ...(meta.icon_data_url ? { icon_data_url: meta.icon_data_url } : {})
      }
      // Replace any previous install with the exact same display name to avoid duplicate entries.
      let previous: InstalledExtension[] = []
      try {
        await cp(manifestDir, targetDir, { recursive: true })
        await this.persist((items) => {
          previous = items.filter((item) => item.name === installed.name)
          if (previous[0]) installed.id = previous[0].id
          return [...items.filter((item) => item.name !== installed.name), installed]
        })
      } catch (error) {
        await rm(targetDir, { recursive: true, force: true }).catch(() => undefined)
        throw error
      }
      for (const old of previous) await rm(old.dir, { recursive: true, force: true }).catch(() => undefined)
      return installed
    } finally {
      await rm(stage, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  async update(id: string, changes: ExtensionSettingsPatch): Promise<InstalledExtension[]> {
    return this.persist((items) => {
      if (!items.some(item => item.id === id)) throw new Error('扩展不存在。')
      return items.map(item => item.id === id ? {
        ...item, enabled: changes.enabled ?? item.enabled, pinned: changes.pinned ?? item.pinned
      } : item)
    })
  }

  async remove(id: string): Promise<InstalledExtension[]> {
    const target = this.items.find((item) => item.id === id)
    if (!target) return this.list()
    const next = await this.persist((items) => items.filter((item) => item.id !== id))
    await rm(target.dir, { recursive: true, force: true }).catch(() => undefined)
    return next
  }
}
