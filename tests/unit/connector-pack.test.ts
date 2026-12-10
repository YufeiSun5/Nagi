import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { digest, unpack } from '../../src/main/connector-pack.ts'
import { Connectors } from '../../src/main/connectors.ts'

test('connector install verifies publisher, target and exact executable bytes',()=>{
  const keys=generateKeyPairSync('ed25519'), publicKey=keys.publicKey.export({format:'pem',type:'spki'}).toString()
  const binary=Buffer.from('test worker')
  function pack(platform:string=process.platform,data=binary){
    const manifest=Buffer.from(JSON.stringify({format:1,id:'fixture',name:'Fixture',example:'dsn',version:'1.0.0',platform,arch:process.arch,sha256:digest(binary)}))
    return Buffer.from(JSON.stringify({manifest:manifest.toString('base64'),signature:sign(null,manifest,keys.privateKey).toString('base64'),data:data.toString('base64')}))
  }
  assert.deepEqual(unpack(pack(),publicKey).binary,binary)
  assert.throws(()=>unpack(pack()),/signature/)
  assert.throws(()=>unpack(pack(process.platform==='linux'?'win32':'linux'),publicKey),/platform/)
  assert.throws(()=>unpack(pack(process.platform,Buffer.from('edited')),publicKey),/digest/)
})

test('connector identities persist sealed tokens for reveal and migrate legacy schemas', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nagi-conn-reveal-'))
  try {
    // Seed a legacy database without the identities.secret column
    const legacyDb = new DatabaseSync(join(dir, 'connectors.sqlite'))
    legacyDb.exec(`
      CREATE TABLE plugins (id TEXT, version TEXT, name TEXT, example TEXT, binary TEXT NOT NULL, PRIMARY KEY(id,version));
      CREATE TABLE connections (id TEXT PRIMARY KEY, name TEXT, plugin TEXT, version TEXT, dsn BLOB NOT NULL, FOREIGN KEY(plugin,version) REFERENCES plugins(id,version));
      CREATE TABLE identities (id TEXT PRIMARY KEY, name TEXT, connection TEXT REFERENCES connections(id) ON DELETE CASCADE, hash TEXT UNIQUE);
      CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `)
    const connId = '11111111-1111-4111-8111-111111111111'
    const legacyId = '22222222-2222-4222-8222-222222222222'
    legacyDb.prepare('INSERT INTO plugins VALUES(?,?,?,?,?)').run('odbc', '1.0.0', 'ODBC', 'dsn', 'abc')
    legacyDb.prepare('INSERT INTO connections VALUES(?,?,?,?,?)').run(connId, 'Prod', 'odbc', '1.0.0', Buffer.from('enc:dsn'))
    legacyDb.prepare('INSERT INTO identities VALUES(?,?,?,?)').run(legacyId, 'Legacy Caller', connId, digest('legacy-token'))
    legacyDb.close()

    const vault = {
      seal: (s: string) => Buffer.from('enc:' + s),
      open: (b: Buffer) => b.toString('utf8').replace(/^enc:/, '')
    }
    const connectors = new Connectors(dir, vault)
    try {
      assert.deepEqual(connectors.listConnections(true).map(connection => connection.id), [connId])
      // Legacy row reports clean unavailable error
      await assert.rejects(
        () => connectors.admin({ op: 'reveal', id: connId, identity: legacyId }),
        /LEGACY_IDENTITY_SECRET_UNAVAILABLE/
      )
      // Newly issued identity can be revealed anytime and is never exposed in state()
      const issued = await connectors.admin({ op: 'issue', id: connId, name: 'Daily Report' }) as { id: string; token: string }
      const stateJson = JSON.stringify(connectors.state())
      assert.ok(!stateJson.includes(issued.token), 'state() must not leak identity tokens')
      const revealed = await connectors.admin({ op: 'reveal', id: connId, identity: issued.id }) as { token: string }
      assert.equal(revealed.token, issued.token)
      // Revoked identity can no longer be revealed
      await connectors.admin({ op: 'revoke', id: connId, identity: issued.id })
      await assert.rejects(() => connectors.admin({ op: 'reveal', id: connId, identity: issued.id }), /Identity not found/)
    } finally {
      connectors.close()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('MCP setup probes before saving, reuses the same connection, and excludes it from cloud access',
  { skip: process.platform === 'win32' }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nagi-connector-setup-'))
    const vault = { seal: (value: string) => Buffer.from('wrapped:' + value), open: (value: Buffer) => value.toString().slice(8) }
    const connectors = new Connectors(dir, vault)
    try {
      const worker = '#!/bin/sh\nread request\ncase "$request" in\n  *good-fixture*) printf \'{"result":{"connected":true}}\';;\n  *) printf \'{"error":"bad-fixture"}\';;\nesac\n'
      writeFileSync(join(dir, 'fixture'), worker, { mode: 0o700 })
      const db = new DatabaseSync(join(dir, 'connectors.sqlite'))
      try { db.prepare('INSERT INTO plugins VALUES(?,?,?,?,?)').run('postgresql', '1.1.0', 'PostgreSQL', '', 'fixture') }
      finally { db.close() }
      const details = { name: 'Fixture', plugin: 'postgresql', version: '1.1.0' }
      await assert.rejects(() => connectors.configure(details, 'bad-fixture'), (error: unknown) =>
        error instanceof Error && /Connection test failed/.test(error.message) && !error.message.includes('bad-fixture'))
      assert.equal(connectors.listConnections().length, 0)
      const saved = await connectors.configure(details, 'good-fixture')
      assert.equal((await connectors.configure(details, 'good-fixture')).id, saved.id)
      assert.equal((await connectors.configure({ ...details, id: saved.id, name: 'Renamed fixture' })).id, saved.id)
      assert.equal(connectors.listConnections().length, 1)
      assert.deepEqual(connectors.listConnections(true), [])
      await assert.rejects(() => connectors.run(saved.id, { operation: 'ping' }, true), /Connection not found/)
      assert.deepEqual(await connectors.run(saved.id, { operation: 'ping' }), { connected: true })
    } finally {
      connectors.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
