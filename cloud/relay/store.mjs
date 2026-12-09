import { DatabaseSync } from 'node:sqlite'
import { createHash, randomBytes } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

export const primary = 'default'
export const routePrefix = id => id === primary ? '' : '/nagi/' + id
const digest = text => createHash('sha256').update(text).digest('hex')

export function connectStore(directory) {
  mkdirSync(directory,{recursive:true,mode:0o700})
  const db = new DatabaseSync(join(directory,'relay.sqlite'))
  db.exec(`PRAGMA busy_timeout=5000;
    BEGIN IMMEDIATE;
    CREATE TABLE IF NOT EXISTS routes(id TEXT PRIMARY KEY, name TEXT NOT NULL, paused INTEGER NOT NULL DEFAULT 0,
      code TEXT UNIQUE, expires INTEGER, credential TEXT UNIQUE);
    INSERT OR IGNORE INTO routes(id,name) VALUES ('default','Nagi');
    CREATE TABLE IF NOT EXISTS settings(id INTEGER PRIMARY KEY CHECK(id=1), paused INTEGER DEFAULT 0, username TEXT, salt TEXT, verifier TEXT);
    INSERT OR IGNORE INTO settings(id) VALUES (1);`)
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='device'").get()) {
    db.exec(`UPDATE routes SET (code,expires,credential)=(SELECT code,expires,credential FROM device WHERE id=1) WHERE id='default';
      DROP TABLE device;`)
  }
  db.exec('COMMIT')
  return db
}
export function newPairCode(db,id=primary) {
  const code = randomBytes(20).toString('base64url')
  if (!db.prepare('UPDATE routes SET code=?,expires=? WHERE id=?').run(digest(code),Date.now()+600_000,id).changes) throw Error('Unknown device')
  return code
}
export function pair(db,code,namedSupported) {
  if (typeof code !== 'string' || code.length > 128) return
  const token = randomBytes(32).toString('hex')
  const row=db.prepare(`UPDATE routes SET code=NULL,expires=NULL,credential=? WHERE code=? AND expires>?
    AND (id=? OR ?=1) RETURNING id`).get(digest(token),digest(code),Date.now(),primary,namedSupported ? 1 : 0)
  if (row) return {id:row.id,token}
}
export function connectedRoute(db,token) {
  if (!/^[a-f\d]{64}$/.test(token)) return
  return db.prepare('SELECT routes.id FROM routes,settings WHERE credential=? AND NOT routes.paused AND NOT settings.paused').get(digest(token))?.id
}
export function routeState(db,id) {
  return db.prepare('SELECT (routes.paused OR settings.paused) AS paused FROM routes,settings WHERE routes.id=?').get(id)
}
