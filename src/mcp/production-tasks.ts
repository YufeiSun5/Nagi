import { DatabaseSync } from 'node:sqlite'
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, randomUUID } from 'node:crypto'
import { SlotError } from '../slots/write-gate.ts'

export type RemoteActor = {user:string; session:string; name:string}
export type ProductionTask = {id:string; resource:string; user:string; session:string; name:string}
type Receipt = {id:string; task:string; fingerprint:string; state:string; result:string | null}
export class ProductionTasks {
  private db: DatabaseSync
  private running = new Set<string>()
  private executing = new AsyncLocalStorage<string>()
  private localWrites = new Map<string,number>()
  constructor(path:string) {
    this.db = new DatabaseSync(path)
    this.db.exec(`PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS task(id TEXT PRIMARY KEY,resource TEXT UNIQUE,user TEXT,session TEXT,name TEXT);
      CREATE TABLE IF NOT EXISTS receipt(id TEXT PRIMARY KEY,task TEXT,user TEXT,session TEXT,fingerprint TEXT,state TEXT,result TEXT);
      UPDATE receipt SET state='unknown' WHERE state='running';`)
  }
  list() {
    return this.db.prepare('SELECT id,resource,user,session,name FROM task ORDER BY resource').all() as unknown as ProductionTask[]
  }
  claim(actor:RemoteActor,resource:string):ProductionTask {
    if (this.localWrites.has(resource)) throw new SlotError('resource_busy','Local write in progress')
    const owner = this.list().find(row => row.resource === resource)
    if (owner) {
      if (owner.user === actor.user && owner.session === actor.session) return owner
      throw new SlotError('resource_busy','Occupied by '+owner.name)
    }
    const task = {id:randomUUID(),resource,...actor}
    this.db.prepare('INSERT INTO task VALUES(?,?,?,?,?)').run(task.id,resource,actor.user,actor.session,actor.name)
    return task
  }
  local(resource:string) {
    const owner = this.list().find(row => row.resource === resource)
    if (owner && owner.id !== this.executing.getStore()) throw new SlotError('resource_busy','Occupied by '+owner.name)
  }
  async guard<T>(resource:string,operation:()=>T|Promise<T>) {
    this.local(resource)
    this.localWrites.set(resource,(this.localWrites.get(resource) ?? 0)+1)
    try {return await operation()} finally {
      const count=this.localWrites.get(resource)!-1
      if (count) this.localWrites.set(resource,count)
      else this.localWrites.delete(resource)
    }
  }
  private requireIdleOwner(id:string,actor?:RemoteActor) {
    const task = this.list().find(row => row.id === id)
    if (!task || (actor && (task.user !== actor.user || task.session !== actor.session)))
      throw new SlotError('task_unavailable','Task is no longer held by this session')
    if (this.running.has(id) || this.db.prepare("SELECT id FROM receipt WHERE task=? AND state IN ('running','unknown')").get(id))
      throw new SlotError('result_unknown','Reconcile the outstanding operation first')
    return task
  }
  handover(id:string,actor:RemoteActor|undefined,next:RemoteActor) {
    const task=this.requireIdleOwner(id,actor)
    const newId=randomUUID()
    this.db.prepare('UPDATE task SET id=?,user=?,session=?,name=? WHERE id=?').run(newId,next.user,next.session,next.name,id)
    return {id:newId,resource:task.resource,...next}
  }
  release(id:string,actor?:RemoteActor) {
    this.requireIdleOwner(id,actor)
    this.db.prepare('DELETE FROM task WHERE id=?').run(id)
    return {released:true}
  }
  receipt(id:string,actor?:RemoteActor) {
    const row=this.db.prepare('SELECT id,task,user,session,state,result FROM receipt WHERE id=?').get(id)
    if (!row || (actor && row.user!==actor.user)) throw new SlotError('receipt_unavailable','Operation unavailable')
    return {id:row.id,task:row.task,user:row.user,session:row.session,state:row.state,
      result:typeof row.result==='string' ? JSON.parse(row.result) : null}
  }
  reconcile(id:string) {
    if (!this.db.prepare("UPDATE receipt SET state='reconciled' WHERE id=? AND state='unknown'").run(id).changes)
      throw new SlotError('receipt_unavailable','Expected an unresolved operation')
  }
  unknown() {
    return this.db.prepare("SELECT id,task FROM receipt WHERE state='unknown'").all() as unknown as {id:string;task:string}[]
  }
  async write<T>(actor:RemoteActor,resource:string,taskId:string,id:string,fingerprint:string,operation:()=>Promise<T>) {
    const previous = this.db.prepare('SELECT * FROM receipt WHERE id=?').get(id) as unknown as Receipt & RemoteActor | undefined
    const hash = createHash('sha256').update(fingerprint).digest('hex')
    if (previous) {
      if(previous.user !== actor.user || previous.session !== actor.session || previous.task !== taskId || previous.fingerprint !== hash)
        throw new SlotError('operation_conflict','Operation ID already used')
      if(previous.state === 'complete') return JSON.parse(previous.result!) as T
      throw new SlotError('result_unknown','Check the original operation '+id)
    }
    const task = this.list().find(row => row.resource === resource && row.id === taskId && row.user === actor.user && row.session === actor.session)
    if (!task) throw new SlotError('task_required','Claim '+resource+' before writing')
    if (this.running.has(task.id) || this.unknown().some(row => row.task === task.id))
      throw new SlotError('task_busy','The previous write has not finished')
    this.db.prepare("INSERT INTO receipt VALUES(?,?,?,?,?,'running',NULL)").run(id,taskId,actor.user,actor.session,hash)
    this.running.add(taskId)
    try {
      const result = await this.executing.run(taskId,operation)
      const status = (result as {status?:string} | undefined)?.status
      if (status && /unknown|pending/i.test(status)) throw new SlotError('result_unknown','Verify the original operation '+id)
      this.db.prepare("UPDATE receipt SET state='complete',result=? WHERE id=?").run(JSON.stringify(result ?? null),id)
      return result
    } catch (error) {
      this.db.prepare("UPDATE receipt SET state='unknown' WHERE id=?").run(id)
      throw error
    } finally {this.running.delete(taskId)}
  }
  close() {this.db.close()}
}
