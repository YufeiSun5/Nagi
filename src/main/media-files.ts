import { lstat, mkdir, open, unlink } from 'node:fs/promises'
import { join } from 'node:path'

export function formatTimestamp(now: Date) {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
}

export function mediaNameParts(name: string, extension: string) {
  const hasExtension = name.toLowerCase().endsWith('.' + extension)
  const ext = hasExtension ? name.slice(-extension.length - 1) : '.' + extension
  const stem = hasExtension ? name.slice(0, -ext.length) : name
  if (!stem.trim() || /[<>:"/\\|?*\x00-\x1f]/u.test(name) || /[. ]$/u.test(stem) ||
      /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(stem) || Buffer.byteLength(name) > 220) {
    throw new Error('请输入有效文件名。名称不能包含路径、系统保留字符或超过 220 字节。')
  }
  return { stem, ext }
}

// Reserve the working file before checking for a completed recording of the same name.
export async function openMediaFile(directory: string, requested: string | undefined, fallback: string, extension: string, partial = false) {
  const { stem, ext } = mediaNameParts(requested ?? fallback, extension)
  await mkdir(directory, { recursive: true })
  for (let index = 0; ; index++) {
    const filename = stem + (index ? ` (${index})` : '') + ext
    const path = join(directory, filename)
    const working = partial ? path + '.partial' : path
    const file = await open(working, 'wx').catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error
    })
    if (!file) continue
    if (partial) {
      try {
        await lstat(path)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { filename, path, file }
        await file.close()
        await unlink(working)
        throw error
      }
      await file.close()
      await unlink(working)
      continue
    }
    return { filename, path, file }
  }
}

export async function saveScreenshot(directory: string, data: string, name?: string, prefix = 'nagi') {
  const bytes = Buffer.from(data, 'base64')
  const { file, filename, path } = await openMediaFile(directory, name, prefix + '-' + formatTimestamp(new Date()), 'png')
  try {
    try { await file.writeFile(bytes) } finally { await file.close() }
  } catch (error) {
    await unlink(path)
    throw error
  }
  return { filename, path, bytes: bytes.length }
}
