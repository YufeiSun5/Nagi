import { useEffect, useState } from 'react'
import { useI18n } from './i18n'
import coastLight from './assets/coast-light.webp'
import coastDark from './assets/coast-dark.webp'

const coast = { light: coastLight, dark: coastDark }
type Mode = 'light' | 'dark'
type Wallpaper = { selected: 'coast' | 'custom'; light?: string; dark?: string }
const initial: Wallpaper = { selected: 'coast' }
const formats = ['image/jpeg', 'image/png', 'image/webp']

// Keep private image data in the overview renderer, outside shared desk snapshots.
function localWallpaper(next?: Wallpaper): Promise<Wallpaper> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('nagi-wallpaper', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('workspace')
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      const tx = db.transaction('workspace', next ? 'readwrite' : 'readonly')
      const store = tx.objectStore('workspace')
      const read = next ? undefined : store.get('appearance')
      if (next) store.put(next, 'appearance')
      tx.oncomplete = () => resolve(next ?? read?.result ?? initial)
      tx.onabort = () => reject(tx.error)
      db.close()
    }
  })
}

async function importPhoto(file: File) {
  if (!formats.includes(file.type) || file.size > 20 * 1024 * 1024) throw new Error('format')
  const image = await createImageBitmap(file)
  try {
    if (image.width * image.height > 50_000_000) throw new Error('size')
    const scale = Math.min(1, 3840 / Math.max(image.width, image.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(image.width * scale))
    canvas.height = Math.max(1, Math.round(image.height * scale))
    const ctx = canvas.getContext('2d')!
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/webp', 0.94)
  } finally {
    image.close()
  }
}

export function useWallpaper(overview: boolean) {
  const [value, setValue] = useState(initial)
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState<'failed' | 'invalid'>()
  useEffect(() => {
    if (!overview) return
    let active = true
    localWallpaper().then(stored => {
      if (active) setValue(stored.selected === 'custom' && (stored.light || stored.dark)
        ? stored : { ...stored, selected: 'coast' })
    }, () => {
      if (active) setError('failed')
    }).finally(() => {
      if (active) {
        setBusy(false)
        setLoaded(true)
      }
    })
    return () => { active = false }
  }, [overview])

  async function save(next: Wallpaper) {
    setBusy(true)
    setError(undefined)
    try {
      setValue(await localWallpaper(next))
    } catch {
      setError('failed')
    } finally {
      setBusy(false)
    }
  }
  async function choose(mode: Mode, file: File) {
    setBusy(true)
    try {
      await save({ ...value, selected: 'custom', [mode]: await importPhoto(file) })
    } catch {
      setError('invalid')
      setBusy(false)
    }
  }
  function remove(mode: Mode) {
    const next = { ...value }
    delete next[mode]
    if (next.selected === 'custom' && !next.light && !next.dark) next.selected = initial.selected
    return save(next)
  }
  const pair = value.selected === 'custom'
    ? { light: value.light ?? value.dark, dark: value.dark ?? value.light }
    : coast
  return { value, pair: loaded ? pair : undefined, busy, error, choose, remove,
    select: (selected: Wallpaper['selected']) => save({ ...value, selected }) }
}

export function WallpaperPicker({ wallpaper }: { wallpaper: ReturnType<typeof useWallpaper> }) {
  const { t } = useI18n()
  const labels = t.wallpaper
  const { value, pair, busy, error, choose, remove, select } = wallpaper
  const hasPhoto = Boolean(value.light || value.dark)
  return <>
    <div className="pref-heading">
      <span>{labels.title}</span>
      <div className="segmented-control wallpaper-source" role="radiogroup" aria-label={labels.title}>
        <button disabled={busy} role="radio" aria-checked={value.selected === 'coast'}
          onClick={() => select('coast')}>{labels.coast}</button>
        <button disabled={!hasPhoto || busy} role="radio" aria-checked={value.selected === 'custom'}
          onClick={() => select('custom')}>{labels.custom}</button>
      </div>
    </div>
    <div className="wallpaper-picker" role="group" aria-label={labels.title}>
      {pair && <div className="wallpaper-pair">
        <img src={pair.light} alt={t.themeLight} />
        <img src={pair.dark} alt={t.themeDark} />
      </div>}
      <div className="wallpaper-custom">
        {(['light', 'dark'] as const).map(mode => {
          const label = mode === 'light' ? t.themeLight : t.themeDark
          return <div key={mode}>
            <label>
              {value[mode] ? <img src={value[mode]} alt="" /> : <span aria-hidden="true">＋</span>}
              {label}
              <input type="file" aria-label={label} disabled={busy} accept={formats.join(',')} onChange={event => {
                const file = event.target.files?.[0]
                event.target.value = ''
                if (file) void choose(mode, file)
              }} />
            </label>
            {value[mode] && <button disabled={busy} aria-label={t.remove + ' ' + label}
              onClick={() => remove(mode)}>×</button>}
          </div>
        })}
      </div>
      <p>{labels.hint}</p>
      {error && <p role="alert">{labels[error]}</p>}
    </div>
  </>
}
