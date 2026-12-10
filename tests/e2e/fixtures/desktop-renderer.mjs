import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { _electron } from 'playwright'
import { rolldown } from 'rolldown'
import { build } from 'vite'

const repo = fileURLToPath(new URL('../../../', import.meta.url))

async function electronBundle(input, file) {
  const bundle = await rolldown({ input, platform: 'node', external: ['electron'] })
  try {
    await bundle.write({ file, format: 'cjs' })
  } finally {
    await bundle.close()
  }
}

export function desktopFixtureSlot(cell, overrides = {}) {
  return {
    slot_id: `fixture-slot-${cell}`, cell, profile_id: `Fixture ${cell + 1}`, platform: 'web',
    actual_account: null, viewport: { width: 1280, height: 800 }, controller: 'codex',
    pages: [{ page_id: `fixture-page-${cell}`, opener_id: null, url: 'https://example.test/', title: 'Example', ready: true }],
    ...overrides
  }
}

export async function launchDesktopRenderer({ state = { slots: [], profiles: [], takeover: null }, replies = {}, windowOptions = {}, rendererDirectory, preferences = {} } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'nagi-desktop-renderer-'))
  const entry = join(directory, 'desktop-fixture.mjs')
  const binary = join(directory, 'desktop-fixture.cjs')
  let app
  try {
    await writeFile(entry, `
import { app, BrowserWindow, ipcMain, screen } from 'electron'
import { join } from 'node:path'
import { overviewSettingsLayout, overviewWindowOptions } from ${JSON.stringify(join(repo, 'src/main/overview-window.ts'))}

const directory = ${JSON.stringify(directory)}
const replies = ${JSON.stringify(replies)}
const calls = []
let state = ${JSON.stringify(state)}
let preferences = { temporary_start_url: '', theme: 'dark', ...${JSON.stringify(preferences)} }

app.setName('NagiDesktopRendererFixture')
app.setPath('userData', directory)
app.setPath('sessionData', directory)
app.dock?.hide()
app.whenReady().then(async () => {
  const host = new BrowserWindow({
    ...overviewWindowOptions(), ...${JSON.stringify(windowOptions)}, show: false,
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 18 } } : {}),
    webPreferences: { sandbox: true, contextIsolation: true, preload: join(directory, 'preload.cjs') }
  })
  const setOverviewSettingsOpen = overviewSettingsLayout(host)
  const handlers = {
    context: () => null,
    state: () => state,
    preferences: () => preferences,
    'save-preferences': (patch) => {
      preferences = { ...preferences, ...patch }
      host.webContents.send('desk:preferences-changed', preferences)
      host.webContents.send('desk:theme', preferences.theme)
      return preferences
    },
    'resolved-theme': () => preferences.theme,
    'settings-layout': setOverviewSettingsOpen,
    'view-frame': () => null,
    extensions: () => [],
    downloads: () => [],
    'installed-extensions': () => [],
    'workflow-plugins': () => [],
    connection: () => ({ url: 'http://127.0.0.1/' }),
    'open-seat': () => undefined
  }
  for (const name of new Set([...Object.keys(handlers), ...Object.keys(replies)])) {
    ipcMain.handle('desk:' + name, (_event, ...args) => {
      calls.push({ name, args })
      return Object.hasOwn(replies, name) ? replies[name] : handlers[name](...args)
    })
  }
  globalThis.desktopFixture = {
    host, calls,
    setReply: (name, value) => { replies[name] = value },
    workArea: () => screen.getDisplayMatching(host.getBounds()).workArea,
    setState: (value) => {
      state = value
      host.webContents.send('desk:change', state)
    }
  }
  await host.loadFile(${JSON.stringify(join(rendererDirectory ?? join(directory,'renderer'),'index.html'))})
}).catch((error) => { console.error(error); app.exit(1) })
`)
    await Promise.all([
      electronBundle(entry, binary),
      electronBundle(join(repo, 'src/preload/index.ts'), join(directory, 'preload.cjs')),
      rendererDirectory ? Promise.resolve() : build({ configFile: false, root: join(repo, 'src/renderer'), base: './', plugins: [react()],
        logLevel: 'warn', build: { outDir: join(directory, 'renderer'), emptyOutDir: true } })
    ])
    app = await _electron.launch({ args: [binary] })
    const page = await app.firstWindow()
    await page.locator('.overview, .browser-shell, .missing-window, .popover-card').waitFor()
    const setState = (value) => app.evaluate((_electron, state) => globalThis.desktopFixture.setState(state), value)
    return { app, page, setState, close: async () => {
      await app.close()
      await rm(directory, { recursive: true, force: true })
    } }
  } catch (error) {
    await app?.close()
    await rm(directory, { recursive: true, force: true })
    throw error
  }
}
