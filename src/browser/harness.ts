import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import WebSocket, { WebSocketServer } from 'ws'
import type { Page } from './page'
import type { Slots } from '../slots/service'
import { SlotError } from '../slots/write-gate'

const readCommands = new Set([
  'DOM.getDocument', 'DOM.querySelector', 'DOM.querySelectorAll', 'DOM.describeNode', 'DOM.getOuterHTML',
  'Page.getLayoutMetrics', 'Page.getFrameTree', 'Network.getResponseBody'
])
const domainEnables = new Set(['Page.enable', 'DOM.enable', 'Runtime.enable', 'Network.enable'])
const infoExpression = 'JSON.stringify({url:location.href,title:document.title,w:innerWidth,h:innerHeight,sx:scrollX,sy:scrollY,pw:document.documentElement.scrollWidth,ph:document.documentElement.scrollHeight})'
const emit = (socket: WebSocket, message: unknown) => {
  if (socket.readyState === WebSocket.OPEN && socket.bufferedAmount < 2_000_000) socket.send(JSON.stringify(message))
}

type Command = {
  id: number
  method: string
  params?: Record<string, unknown>
  sessionId?: string
}

class Binding {
  readonly path = '/' + randomUUID()
  readonly name: string
  private readonly sockets = new Set<WebSocket>()
  private readonly environment: NodeJS.ProcessEnv
  private bootstrap = false
  private canClick = false
  private closing = false
  private state: 'connecting' | 'ready' | 'unavailable' = 'connecting'
  private error?: string
  private readonly prepared: Promise<void>

  constructor(private readonly page: Page, private readonly executable: string, directory: string, address: string) {
    this.name = 'nagi-' + page.id.replaceAll('-', '').slice(0, 18)
    const { PATH, HOME, LANG, LC_ALL, TMPDIR, USER } = process.env
    const windowsEnv = process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot, TEMP: tmpdir(), TMP: tmpdir(),
      USERPROFILE: homedir(), LOCALAPPDATA: process.env.LOCALAPPDATA, APPDATA: process.env.APPDATA } : {}
    this.environment = { ...windowsEnv, PATH, HOME, LANG, LC_ALL, TMPDIR, USER,
      BH_HOME: directory, BH_TELEMETRY: 'off', BH_TAB_MARKER: 'off',
      BU_NAME: this.name, BU_CDP_WS: address + this.path }
    this.prepared = this.run('print(json.dumps(page_info()))').then(() => {
      this.state = 'ready'
    }, (error: Error) => {
      this.state = 'unavailable'
      this.error = error.message
    })
  }

  status() { return { name: this.name, status: this.state, reason: this.error } }

  private run(source?: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = execFile(this.executable, source ? [] : ['--reload'], {
        env: this.environment, windowsHide: true, timeout: 12_000, maxBuffer: 300_000
      }, (error, stdout, stderr) => {
        if (error) reject(new Error(error.code === 'ENOENT' ? 'browser-harness is unavailable on this computer.' :
          (stderr.trim().split('\n').at(-1) || 'browser-harness failed.').slice(0, 350)))
        else resolve(stdout.trim())
      })
      child.stdin?.end(source ? 'import json\n' + source + '\n' : undefined)
    })
  }

  private async ensure() {
    await this.prepared
    if (this.state !== 'ready' || this.closing) {
      throw new SlotError('harness_unavailable', this.error ?? 'The browser-harness connection is unavailable.')
    }
  }

  async inspect() {
    await this.ensure()
    const output = await this.run('print(json.dumps({"page": page_info(), "targets": list_tabs()}))')
    return JSON.parse(output.split('\n').at(-1)!)
  }

  async click(x: number, y: number) {
    await this.ensure()
    if (x < 0 || y < 0 || x >= this.page.viewport.width || y >= this.page.viewport.height) {
      throw new SlotError('point_outside_viewport', 'The coordinates fall outside the content viewport.')
    }
    this.canClick = true
    try {
      await this.run('click_at_xy(' + x + ', ' + y + ')')
    } catch {
      throw new SlotError('result_unknown', 'browser-harness did not confirm a click. Inspect the page before retrying.')
    } finally {
      this.canClick = false
    }
  }

  private target() {
    const state = this.page.state()
    return { targetId: this.page.id, type: 'page', title: state.title, url: state.url || 'about:blank',
      attached: true, canAccessOpener: false }
  }

  connect(socket: WebSocket) {
    this.sockets.add(socket)
    this.bootstrap = false
    const sessions = new Set<string>()
    const handler = (_event: Electron.Event, method: string, params: unknown, originalSession?: string) => {
      if (originalSession || !/^(Network|Page|Runtime|DOM)\./.test(method) || !this.page.permitsHarnessEvent(params)) return
      for (const sessionId of sessions) emit(socket, { sessionId, method, params })
    }
    const debuggerSession = this.page.contents.debugger
    debuggerSession.on('message', handler)
    socket.on('error', () => undefined)
    socket.on('close', () => {
      this.sockets.delete(socket)
      debuggerSession.removeListener('message', handler)
    })
    socket.on('message', (message) => {
      let command: Command
      try {
        command = JSON.parse(message.toString()) as Command
        if (!command || !Number.isSafeInteger(command.id) || typeof command.method !== 'string') return
      } catch { return }
      void this.dispatch(command, sessions).then(
        (result) => emit(socket, { id: command.id, sessionId: command.sessionId, result }),
        (error: Error) => emit(socket, { id: command.id, sessionId: command.sessionId,
          error: { code: -32000, message: error.message } }))
    })
  }

  private async dispatch({ method, params = {}, sessionId }: Command, sessions: Set<string>) {
    if (this.closing || this.page.contents.isDestroyed()) throw new Error('This Nagi page ended.')
    this.page.rejectPrivateObservation()
    switch (method) {
      case 'Target.getTargets': return { targetInfos: [this.target()] }
      case 'Target.getTargetInfo':
        if (params.targetId === this.page.id) return { targetInfo: this.target() }
        break
      case 'Target.createTarget':
        // A named daemon asks for an initial blank target. Its dedicated target is already
        // reserved by Nagi. Satisfy the bootstrap once without creating or changing a page.
        if (!this.bootstrap && params.url === 'about:blank' && params.background === true) {
          this.bootstrap = true
          return { targetId: this.page.id }
        }
        break
      case 'Target.attachToTarget':
        if (params.targetId === this.page.id && params.flatten === true) {
          const sessionId = randomUUID()
          sessions.add(sessionId)
          return { sessionId }
        }
        break
      case 'Target.detachFromTarget':
        if (typeof params.sessionId === 'string' && sessions.delete(params.sessionId)) return {}
        break
      default:
        if (!sessionId || !sessions.has(sessionId)) break
        if (domainEnables.has(method)) return {}
        if (method === 'Runtime.evaluate' && params.expression === infoExpression) {
          return this.page.command(method, { expression: infoExpression, returnByValue: true })
        }
        if (readCommands.has(method)) return this.page.command(method, params)
        if (this.canClick && method === 'Input.dispatchMouseEvent' &&
          (params.type === 'mousePressed' || params.type === 'mouseReleased' || params.type === 'mouseMoved')) {
          return this.page.command(method, params)
        }
    }
    throw new Error('Command or target is outside this Nagi browser-harness binding: ' + method)
  }

  async close() {
    this.closing = true
    for (const socket of this.sockets) socket.terminate()
    await this.prepared
    await this.run().catch(() => undefined)
  }
}

export class Harness {
  private readonly bindings = new Map<string, Binding>()
  private closing: Promise<void>[] = []
  private readonly server = createServer((_req, res) => res.writeHead(404).end())
  private readonly sockets = new WebSocketServer({ noServer: true, maxPayload: 262_144 })
  private directory?: string
  private address?: string
  private readonly executable = process.env.NAGI_BROWSER_HARNESS ??
    join(homedir(), '.local', 'bin', process.platform === 'win32' ? 'browser-harness.exe' : 'browser-harness')

  async listen() {
    this.directory = await mkdtemp(join(tmpdir(), 'nagi-bh-'))
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject)
      this.server.listen(0, '127.0.0.1', resolve)
    })
    const address = this.server.address()
    if (!address || typeof address === 'string') throw new Error('Harness did not bind on loopback.')
    const host = '127.0.0.1:' + address.port
    this.address = 'ws://' + host
    this.server.on('upgrade', (request, socket, head) => {
      const binding = [...this.bindings.values()].find((item) => request.url === item.path)
      if (request.headers.host !== host || request.headers.origin || !binding) {
        socket.destroy()
        return
      }
      this.sockets.handleUpgrade(request, socket, head, (ws) => binding.connect(ws))
    })
  }

  prepare(page: Page): Binding {
    if (!this.address || !this.directory) throw new SlotError('harness_unavailable', 'Harness bridge is not running.')
    let binding = this.bindings.get(page.id)
    if (!binding) {
      const created = new Binding(page, this.executable, this.directory, this.address)
      binding = created
      this.bindings.set(page.id, created)
      page.contents.once('destroyed', () => {
        this.bindings.delete(page.id)
        const pending = created.close()
        this.closing.push(pending)
        void pending.finally(() => { this.closing = this.closing.filter((entry) => entry !== pending) })
      })
    }
    return binding
  }

  status(page: Page) { return this.prepare(page).status() }

  async inspect(page: Page) {
    page.rejectPrivateObservation()
    return this.prepare(page).inspect()
  }

  async click(slots: Slots, slotId: string, pageId: string, x: number, y: number) {
    await slots.mutate(slotId, pageId, async (page) => {
      await page.ensureInputSurface()
      return this.prepare(page).click(x, y)
    })
    return { slot_id: slotId, page_id: pageId, status: 'dispatched' }
  }

  async close() {
    this.server.close()
    await Promise.allSettled([...this.bindings.values()].map((binding) => binding.close()).concat(this.closing))
    this.bindings.clear()
    this.sockets.close()
    if (this.directory) await rm(this.directory, { recursive: true, force: true })
  }
}
