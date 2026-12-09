import { DatabaseSync } from 'node:sqlite'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

export function connectStore(directory) {
  mkdirSync(directory,{recursive:true,mode:0o700})
  const db = new DatabaseSync(join(directory,'relay.sqlite'))
  db.exec('CREATE TABLE IF NOT EXISTS device(id INTEGER PRIMARY KEY CHECK(id=1),code TEXT,expires INTEGER,credential TEXT)')
  db.exec('INSERT OR IGNORE INTO device(id) VALUES (1)')
  return db
}
const digest = text => createHash('sha256').update(text).digest('hex')
export function newPairCode(db) {
  const code = randomBytes(20).toString('base64url')
  db.prepare('UPDATE device SET code=?,expires=? WHERE id=1').run(digest(code),Date.now()+10*60_000)
  return code
}
export function pair(db,code) {
  if (typeof code !== 'string' || code.length > 128) return
  const credential = randomBytes(32).toString('hex')
  const result = db.prepare('UPDATE device SET code=NULL,expires=NULL,credential=? WHERE id=1 AND code=? AND expires>?')
    .run(digest(credential),digest(code),Date.now())
  if (result.changes === 1) return credential
}
export function isDevice(db,token) {
  if (!/^[a-f\d]{64}$/.test(token)) return false
  const {credential} = db.prepare('SELECT credential FROM device WHERE id=1').get()
  return !!credential && timingSafeEqual(Buffer.from(credential),Buffer.from(digest(token)))
}
