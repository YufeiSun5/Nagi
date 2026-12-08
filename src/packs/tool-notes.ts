import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'

export const noteToolName = z.string().min(1).max(128).regex(/^[a-zA-Z0-9_.-]+$/)
export const noteText = z.string().trim().max(160).refine(text => !/[\x00-\x1f\x7f]/u.test(text))
const notes = z.record(noteToolName,noteText)
export const toolNoteCandidates = z.record(z.string(),notes)
export type ToolNoteCandidates = z.infer<typeof toolNoteCandidates>

// Presentation metadata stays outside MCP descriptors. Archive export requests a scoped copy explicitly.
export class ToolNotes {
  private queue:Promise<unknown> = Promise.resolve()
  private readonly path:string
  private readonly candidatesPath:string
  private candidates = new Map<string,Record<string,string>>()
  private readonly accepting = new Set<string>()
  constructor(path:string) { this.path = path; this.candidatesPath = path + '.pending' }
  async initialize() {
    try {
      const raw = JSON.parse(await readFile(this.candidatesPath,'utf8'))
      const pending = z.record(z.string().regex(/^[a-f0-9]{64}$/u),notes).parse(raw)
      this.candidates = new Map(Object.entries(pending))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.candidates.clear()
    }
  }
  private async read():Promise<Record<string,string>> {
    try { return notes.parse(JSON.parse(await readFile(this.path,'utf8'))) }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}; throw error }
  }
  async list() { await this.queue; return this.read() }
  set(rawName:string,rawNote:string) {
    const name = noteToolName.parse(rawName), value = noteText.parse(rawNote)
    return this.change(map => { if (value) map.set(name,value); else map.delete(name) })
  }
  mergeMissing(values:Record<string,string>) {
    const incoming = Object.entries(notes.parse(values))
    return this.change(map => {
      for (const [name,note] of incoming) if (note && !map.has(name)) map.set(name,note)
    })
  }
  rememberCandidates(key:string, values:Record<string,string>) {
    return this.enqueue(async () => {
      const next = new Map(this.candidates)
      next.set(key,{...values,...next.get(key)})
      await this.saveCandidates(next)
    })
  }
  verifyCandidates(key:string, registered:ReadonlySet<string>) {
    if (!this.candidates.has(key) || this.accepting.has(key)) return
    this.accepting.add(key)
    const operation = this.enqueue(async () => {
      const matching = Object.entries(this.candidates.get(key) ?? {}).filter(([name]) => registered.has(name))
      if (matching.length) await this.apply(map => {
        for (const [name,note] of matching) if (!map.has(name)) map.set(name,note)
      })
      const next = new Map(this.candidates)
      next.delete(key)
      await this.saveCandidates(next)
    })
    void operation.then(() => this.accepting.delete(key), () => this.accepting.delete(key))
    return operation
  }
  private async saveCandidates(next:Map<string,Record<string,string>>) {
    if (next.size) await this.atomicWrite(this.candidatesPath,Object.fromEntries(next))
    else await rm(this.candidatesPath,{force:true})
    this.candidates = next
  }
  private change(apply:(map:Map<string,string>)=>void) {
    return this.enqueue(() => this.apply(apply))
  }
  private enqueue<T>(operation:()=>Promise<T>) {
    const next = this.queue.then(operation)
    this.queue = next.catch(() => {})
    return next
  }
  private async apply(apply:(map:Map<string,string>)=>void) {
    const before = await this.read()
    const map = new Map(Object.entries(before))
    apply(map)
    const result = Object.fromEntries(map)
    if (JSON.stringify(before) !== JSON.stringify(result)) await this.atomicWrite(this.path,result)
    return result
  }
  private async atomicWrite(path:string,value:unknown) {
    const tmp = path + '.' + randomUUID() + '.tmp'
    try {
      await writeFile(tmp,JSON.stringify(value,null,2)+'\n',{mode:0o600,flag:'wx'})
      await rename(tmp,path)
    } finally { await rm(tmp,{force:true}) }
  }
}
