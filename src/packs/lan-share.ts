import { constants, createHash, randomInt, randomUUID, scryptSync } from 'node:crypto'
import { createSocket, type Socket as UdpSocket } from 'node:dgram'
import { mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { createServer, request, type Server } from 'node:https'
import type { IncomingMessage } from 'node:http'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'
import type { Socket } from 'node:net'
import { z } from 'zod'
import type { LanRole, LanShareState, LanOffer } from './types'
import { productForPack } from './product'
import type { PackRegistry } from './registry'

const port = 47139
const group = '239.255.71.39'
const maxBytes = 128 * 1024 * 1024
const tlsOptions = {
  minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2',
  ciphers: 'ECDHE-PSK-CHACHA20-POLY1305', secureOptions: constants.SSL_OP_NO_TICKET
} as const
const announcement = z.strictObject({
  protocol: z.enum(['nagi-pack/1', 'nagi-product/1']), id: z.uuid(), port: z.number().int().min(1).max(65535),
  packId: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/), name: z.string().min(1).max(80),
  version: z.string().regex(/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9._-]+)?$/).max(80),
  bytes: z.number().int().positive().max(maxBytes), sha256: z.string().regex(/^[a-f0-9]{64}$/)
})
type Peer = z.infer<typeof announcement> & { address: string; seen: number }
type LocalInterface = { address: string; netmask: string }
const ipv4 = (address: string) => address.split('.').reduce((bits, part) => (bits << 8) | Number(part), 0)
const local = (address: string, interfaces: LocalInterface[]) => interfaces.some(iface =>
  (ipv4(address) & ipv4(iface.netmask)) === (ipv4(iface.address) & ipv4(iface.netmask)))

async function body(response: IncomingMessage, limit: number) {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of response) {
    size += chunk.length
    if (size > limit) throw new Error('收到的数据超过Toolset声明大小。')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

export class LanPackShare {
  private role: LanRole = 'off'
  private sockets: UdpSocket[] = []
  private clients = new Set<Socket>()
  private server?: Server
  private interval?: NodeJS.Timeout
  private abort = new AbortController()
  private peers = new Map<string, Peer>()
  private pin?: string
  private productPackIds?: string[]
  private packId?: string
  private count = 0
  private counterError?: string
  private receiving = false
  private error?: string
  private changes: Promise<unknown> = Promise.resolve()
  private counterWrites: Promise<unknown> = Promise.resolve()

  constructor(private directory: string, private registry: PackRegistry) {}

  async initialize() {
    try {
      this.count = z.number().int().nonnegative().parse(JSON.parse(await readFile(join(this.directory, 'lan-share-count.json'), 'utf8')))
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') this.counterError = '无法读取已保存的分享次数，请检查 lan-share-count.json 后重启 Nagi。'
    }
  }

  state(): LanShareState {
    const offers: LanOffer[] = []
    for (const [id, peer] of this.peers) {
      if (Date.now() - peer.seen > 8000) this.peers.delete(id)
      else offers.push({ id, kind:peer.protocol === 'nagi-product/1' ? 'product' : 'pack', name: peer.name, packId: peer.packId, version: peer.version, address: peer.address })
    }
    return { role: this.role, productPackIds:this.productPackIds, packId: this.packId, code: this.pin, count: this.count, offers, error: this.error }
  }

  stop() {
    this.abort.abort()
    this.abort = new AbortController()
    clearInterval(this.interval)
    for (const socket of this.sockets.splice(0)) { try { socket.close() } catch { /* not bound */ } }
    this.server?.close()
    this.server = undefined
    for (const client of this.clients) client.destroy()
    this.clients.clear()
    this.peers.clear()
    this.productPackIds = undefined
    this.pin = this.packId = undefined
    this.role = 'off'
  }

  configure(role: LanRole, packId?: string, selectedProductPacks?: string[]) {
    const run = async () => {
      this.stop()
      this.error = undefined
      if (role === 'off') return this.state()
      if (role === 'sender' && this.counterError) throw new Error(this.counterError)
      const interfaces = Object.values(networkInterfaces()).flat().filter(i => i?.family === 'IPv4' && !i.internal)
        .map(i => ({ address: i!.address, netmask: i!.netmask }))
      if (!interfaces.length) throw new Error('没有可用的局域网 IPv4 接口。')
      try {
        if (role === 'sender') await this.send(packId, interfaces, selectedProductPacks)
        else await this.discover(interfaces)
        this.role = role
        return this.state()
      } catch (e) { this.stop(); throw e }
    }
    const next = this.changes.then(run, run)
    this.changes = next
    return next
  }

  private fault(message: string) {
    this.stop()
    this.error = message
  }

  private async udp(address: string, listenPort: number) {
    const sock = createSocket({ type: 'udp4', reuseAddr: true })
    this.sockets.push(sock)
    await new Promise<void>((resolve, reject) => {
      sock.once('error', reject)
      sock.bind(listenPort, address, () => { sock.off('error', reject); resolve() })
    })
    sock.on('error', () => this.fault('局域网连接已断开，请重新选择角色。'))
    return sock
  }

  private async discover(interfaces: LocalInterface[]) {
    const sock = await this.udp('0.0.0.0', port)
    let joined = false
    for (const iface of interfaces) {
      try { sock.addMembership(group, iface.address); joined = true } catch { /* adapters without multicast */ }
    }
    if (!joined) throw new Error('当前网卡无法加入局域网发现组。')
    sock.on('message', (data, from) => {
      if (data.length > 1400 || !local(from.address, interfaces)) return
      try {
        const peer = announcement.parse(JSON.parse(data.toString('utf8')))
        if (this.peers.size < 128 || this.peers.has(peer.id)) this.peers.set(peer.id, { ...peer, address: from.address, seen: Date.now() })
      } catch { /* unrelated or malformed datagram */ }
    })
  }

  private async send(id: string | undefined, interfaces: LocalInterface[], selectedProductPacks?: string[]) {
    const sites = this.registry.list().filter(p => p.kind === 'site' && p.status !== 'unavailable')
    const first = sites.find(p => p.id === (selectedProductPacks ? selectedProductPacks[0] : id))
    const product = first && productForPack(first)
    const pack = selectedProductPacks ? (product && product.id === id && first ? {id:product.id,name:product.name,version:first.version} : undefined) : first
    if (!pack) throw new Error('请选择已安装的可导出Toolset。')
    const tmp = await mkdtemp(join(this.directory, '.lan-export-'))
    let bytes: Buffer
    try {
      const file = selectedProductPacks
        ? await this.registry.exportProductArchive(pack.id, selectedProductPacks, join(tmp,'offer.nagi-product'))
        : await this.registry.exportPackArchive(pack.id, join(tmp, 'offer.nagi-pack'))
      if ((await stat(file.path)).size > maxBytes) throw new Error('局域网分享支持最大 128 MiB 的Toolset。')
      bytes = await readFile(file.path)
    } finally { await rm(tmp, { recursive: true, force: true }) }
    const offer = randomUUID()
    const tickets = new Map<string, { expires: number; counted: boolean }>()
    let expires = 0, attempts = 0, retryAt = 0
    let key: Buffer
    const rotate = () => {
      this.pin = randomInt(10000).toString().padStart(4, '0')
      key = scryptSync(this.pin, offer, 32)
      expires = Date.now() + 5 * 60_000
      attempts = 0
    }
    rotate()
    const server = this.server = createServer({ ...tlsOptions, handshakeTimeout: 5000,
      pskCallback: (_socket, identity) => {
        if (identity !== offer || Date.now() < retryAt) return null
        if (Date.now() >= expires) rotate()
        if (attempts >= 5) {
          retryAt = Date.now() + 60_000
          rotate()
          this.error = '验证码尝试过多，已换码，请在一分钟后配对。'
          return null
        }
        attempts++
        return key
      }
    }, (req, res) => {
      res.setHeader('Cache-Control', 'no-store')
      if (req.headers.origin || req.headers['transfer-encoding'] || Number(req.headers['content-length'] || 0) > 0) { res.writeHead(400).end(); return }
      if (req.method === 'GET' && req.url === '/pack' && tickets.size < 128) {
        const ticket = randomUUID()
        tickets.set(ticket, { expires: Date.now() + 180_000, counted: false })
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': bytes.length, 'X-Nagi-Receipt': ticket }).end(bytes)
      } else if (req.method === 'POST' && req.url === '/received') {
        const ticket = tickets.get(String(req.headers['x-nagi-receipt']))
        if (!ticket || ticket.expires < Date.now()) { res.writeHead(403).end(); return }
        const increment = async () => {
          if (ticket.counted) return
          const file = join(this.directory, 'lan-share-count.json')
          await writeFile(file + '.tmp', JSON.stringify(this.count + 1), { mode: 0o600 })
          await rename(file + '.tmp', file)
          ticket.counted = true
          this.count++
        }
        this.counterWrites = this.counterWrites.then(increment, increment)
        void this.counterWrites.then(() => res.writeHead(204).end(), () => res.writeHead(500).end())
      } else res.writeHead(404).end()
    })
    server.maxConnections = 8
    server.setTimeout(30_000, socket => socket.destroy())
    server.on('connection', socket => {
      if (!socket.remoteAddress || !local(socket.remoteAddress, interfaces)) { socket.destroy(); return }
      this.clients.add(socket)
      socket.once('close', () => this.clients.delete(socket))
    })
    server.on('secureConnection', () => { attempts = 0 })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '0.0.0.0', () => { server.off('error', reject); resolve() })
    })
    server.on('error', () => this.fault('Toolset分享服务已断开。'))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('无法打开分享端口。')
    const advert = Buffer.from(JSON.stringify(announcement.parse({ protocol: selectedProductPacks ? 'nagi-product/1' : 'nagi-pack/1', id: offer,
      port: address.port, packId: pack.id, name: pack.name, version: pack.version, bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex') })))
    const senders: UdpSocket[] = []
    for (const iface of interfaces) {
      try {
        const sock = await this.udp(iface.address, 0)
        sock.setMulticastInterface(iface.address)
        sock.setMulticastTTL(1)
        senders.push(sock)
      } catch { /* continue with the other interfaces */ }
    }
    if (!senders.length) throw new Error('没有支持局域网发现的网卡。')
    const announce = () => {
      if (Date.now() >= expires) rotate()
      if (retryAt && Date.now() >= retryAt) { this.error = undefined; retryAt = 0 }
      for (const [token, ticket] of tickets) if (ticket.expires < Date.now()) tickets.delete(token)
      for (const socket of senders) socket.send(advert, port, group, () => {})
    }
    this.productPackIds = selectedProductPacks && [...selectedProductPacks]
    this.packId = pack.id
    announce()
    this.interval = setInterval(announce, 1500)
  }

  receive(id: string, code: string) {
    return this.download(id,code,'nagi-pack/1',async (path,peer,acknowledge,signal) => {
      const pack = await this.registry.importPackArchive(path,{id:peer.packId,version:peer.version,name:peer.name},signal)
      return {pack,counted:await acknowledge()}
    })
  }

  previewProduct<T>(id: string, code: string, stage: (path:string, productId:string, acknowledge:()=>Promise<boolean>)=>Promise<T>) {
    return this.download(id,code,'nagi-product/1',(path,peer,acknowledge) => stage(path,peer.packId,acknowledge))
  }

  private async download<T>(id:string,code:string,protocol:Peer['protocol'],
    consume:(path:string,peer:Peer,acknowledge:()=>Promise<boolean>,signal:AbortSignal)=>Promise<T>) {
    const peer = this.peers.get(id)
    if (this.role !== 'receiver' || !peer || Date.now() - peer.seen > 8000) throw new Error('分享已结束，请重新选择。')
    if (peer.protocol !== protocol) throw new Error('分享类型已变化，请重新选择。')
    if (this.receiving) throw new Error('正在接收另一个Toolset。')
    const key = scryptSync(code, id, 32)
    const signal = this.abort.signal
    const send = (receipt?: string) => new Promise<IncomingMessage>((resolve, reject) => {
      const options = { ...tlsOptions, agent: false as const, host: peer.address, port: peer.port, signal,
        // The negotiated suite authenticates both endpoints with PSK, without X.509 certificates.
        rejectUnauthorized: false, pskCallback: () => ({ identity: id, psk: key }),
        path: receipt ? '/received' : '/pack', method: receipt ? 'POST' : 'GET',
        headers: receipt ? { 'X-Nagi-Receipt': receipt } : {}
      }
      const req = request(options, resolve)
      req.setTimeout(15_000, () => req.destroy(new Error('连接超时。')))
      req.once('error', reject)
      req.end()
    })
    this.receiving = true
    const tmp = join(this.directory, '.lan-receive-' + randomUUID() + '.nagi-pack')
    try {
      const response = await send().catch(() => { throw new Error('配对失败，请核对分享方当前的四位验证码和网络连接。') })
      const receipt = z.uuid().safeParse(response.headers['x-nagi-receipt'])
      if (response.statusCode !== 200 || !receipt.success) { response.destroy(); throw new Error('分享方未提供Toolset。') }
      const data = await body(response, peer.bytes)
      if (data.length !== peer.bytes || createHash('sha256').update(data).digest('hex') !== peer.sha256) throw new Error('Toolset完整性校验失败。')
      await writeFile(tmp, data, { flag: 'wx', mode: 0o600 })
      signal.throwIfAborted()
      const acknowledge = async () => {
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const ack = await send(receipt.data)
            ack.resume()
            if (ack.statusCode === 204) return true
          } catch { /* the receiver may already have closed the preview or switched roles */ }
        }
        return false
      }
      return await consume(tmp,peer,acknowledge,signal)
    } finally {
      this.receiving = false
      await rm(tmp, { force: true }).catch(() => {})
    }
  }
}
