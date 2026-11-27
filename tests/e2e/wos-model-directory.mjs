import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { once } from 'node:events'
import { WebSocketServer } from 'ws'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { launchFrontendFixture } from './fixtures/frontend-workflow.mjs'
import { ack, authority, guid, id, reply, request, row, unrelated } from '../fixtures/wos-model-directory.mjs'

const directory = await mkdtemp(join(tmpdir(), 'nagi-model-directory-'))
const root = join(directory, 'host'), config = join(root, 'wos4-artifacts/config'), scripts = join(root, 'wos4-artifacts/scripts')
const task = 'wos4-artifacts/tasks/fixture'
const context = { kind: 'main', state: 'active', owner: 'fixture-owner', context_id: 'fixture-context', lease_id: 'fixture-lease', generation: 1 }
const lease = { task_path: task, session: 'slot1', owner: context.owner, context_id: context.context_id, lease_id: context.lease_id, generation: 1 }
const server = createServer((req, res) => {
  res.setHeader('content-type', 'text/html; charset=utf-8')
  if (req.url === '/modeling') {
    res.end(`<style>body{margin:16px}.el-tree-node__content{width:300px;height:36px}</style>
      <main page-name="建模系统_框架页面"><div class="is-active" role="tab">管控单元建模</div>
      <div class="el-tree-node is-current"><div class="el-tree-node__content">${authority.group}</div></div>
      <button id="query">Query native directory</button></main><script>
      const wire = new WebSocket(location.origin.replace(/^http/, 'ws') + '/native');
      const button = document.querySelector('#query'); button.disabled = true;
      wire.onopen = () => button.disabled = false;
      button.onclick = () => wire.send(${JSON.stringify(JSON.stringify(request(500)))});
      </script>`)
  } else {
    res.end('<script>sessionStorage.setItem("username", "fixture-user")</script>' +
      '<iframe src="/modeling" style="width:900px;height:550px"></iframe>')
  }
})
const socket = new WebSocketServer({ server, path: '/native' })
socket.on('connection', peer => peer.on('message', wire => {
  assert.deepEqual(JSON.parse(wire.toString()), request(500))
  peer.send(JSON.stringify(ack(500)))
  peer.send(JSON.stringify(reply(500, [...unrelated, row(authority.name)])))
}))

let client, fixture
const wait = async sample => {
  for (let retry = 0; retry < 160; retry++) {
    const found = await sample()
    if (found) return found
    await delay(50)
  }
  throw new Error('The offline model directory did not settle')
}
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  await Promise.all([mkdir(config, { recursive: true }), mkdir(scripts, { recursive: true })])
  await writeFile(join(directory, 'wos-login.json'), JSON.stringify({ wos_root: root, username_selector: '#username',
    password_selector: '#password', submit_selector: '#submit',
    terminal: { hash: '#/main', selector: '#fixture', text: 'WellinFusion' } }), { mode: 0o600 })
  await writeFile(join(config, 'developer.local.ini'), '[developer]\ndisplay_name=fixture-dev\n', { mode: 0o600 })
  await writeFile(join(config, 'wos4.local.ini'), `[wos4]\nurl=${origin}\n[wos4.session.slot1]\naccount=seat\n` +
    '[wos4.account.seat]\nusername=fixture-user\npassword=fixture-secret\n', { mode: 0o600 })
  await writeFile(join(root, 'locks.json'), JSON.stringify({ status: 'ok', pendingTransaction: false, adapter: 'macos-v1',
    sessions: { slot1: { account: 'seat', execution_context: context } },
    account_locks: { seat: { state: 'locked', session: 'slot1', task, owner: 'fixture-dev' } } }))
  await writeFile(join(scripts, 'wos4'), `#!/usr/bin/env python3
from pathlib import Path
import json,sys
root=Path(sys.argv[2]); cmd=sys.argv[3]
if cmd=='lock': print((root/'locks.json').read_text()); sys.exit()
values=sys.argv[5:] if cmd=='browser' else sys.argv[4:]
args=dict(zip(values[::2],values[1::2]))
claim=json.loads((root/'claim.json').read_text())
for key,value in claim.items():
 if cmd=='browser' and key in ('frame_id','model_target'):continue
 if args.get('--'+key.replace('_','-'))!=str(value):sys.exit(1)
if cmd=='browser' and sys.argv[4]=='check-nagi-lease' and (args.get('--wos-scope'),args.get('--wos-intent'))==('navigation','Inspect'):
 print(json.dumps(dict(status='pass',operator='codex',session='slot1',scope='navigation',intent='Inspect')))
elif cmd=='model-directory-capture':
 authority=json.loads(${JSON.stringify(JSON.stringify(authority))})
 authority.update(page_id=claim['page_id'],frame_id=claim['frame_id'])
 print(json.dumps(dict(status='pass',authority=authority)))
else: sys.exit(1)
`, { mode: 0o700 })
  fixture = await launchFrontendFixture(directory, origin)
  const ready = await wait(() => readFile(join(directory, 'nagi-ready.json'), 'utf8').then(JSON.parse).catch(() => null))
  const token = await readFile(join(directory, 'mcp.token'), 'utf8')
  client = new Client({ name: 'Scoped model directory fixture', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL(ready.url), { requestInit: { headers: { Authorization: 'Bearer ' + token } } }))
  const call = async (name, args, code) => {
    const response = await client.callTool({ name, arguments: args })
    const data = JSON.parse(response.content[0].text)
    if (code) assert.equal(data.code, code, JSON.stringify(data))
    else assert.ok(!response.isError, JSON.stringify(data))
    return data
  }
  const seat = await call('start_slot', { platform: 'wos', ephemeral: true, profile_id: 'Scoped catalog test', url: origin })
  const page = await wait(async () => (await call('list_slots', {})).slots.find(entry => entry.slot_id === seat.slot_id)?.pages.find(entry => entry.ready))
  const target = { slot_id: seat.slot_id, page_id: page.page_id }
  const frame = await wait(async () => (await call('list_frames', target)).frames.find(entry => entry.url.endsWith('/modeling')))
  const claim = { ...target, ...lease, frame_id: frame.id, model_target: authority.target }
  await writeFile(join(root, 'claim.json'), JSON.stringify(claim))
  const capture = (action, capture_id, fields = {}, code) => call('wos_model_directory_capture',
    { ...claim, ...fields, capture: { action, ...(capture_id ? { capture_id } : {}) } }, code)
  await capture('arm', undefined, { model_target: authority.target + 'Wrong' }, 'model_directory_authorization_required')
  const armed = await capture('arm')
  assert.equal((await capture('take', armed.capture_id)).status, 'pending')
  await call('click', { ...target, frame_id: frame.id, selector: '#query' })
  const observed = await wait(async () => {
    const result = await capture('take', armed.capture_id)
    return result.status === 'pending' ? undefined : result
  })
  assert.equal(observed.status, 'model-directory-observed')
  assert.equal(observed.rowCount, 14)
  assert.deepEqual(observed.model, { id, guid, name: authority.name, type: '普通' })
  assert.doesNotMatch(JSON.stringify(observed), /unrelated-model|test-private/)
  const journal = await call('read_diagnostics', { ...target, after: observed.requestSeq - 1 })
  const record = journal.events.find(event => event.seq === observed.resultSeq)
  assert.equal(record.request_id, observed.connectionId)
  assert.equal(record.at, observed.resultAt)
  assert.equal(record.truncated, true)
  assert.equal(record.message.length, 4096)
  assert.equal((await capture('take', armed.capture_id)).status, 'closed')
  await call('stop_slot', { slot_id: seat.slot_id })
  console.log(JSON.stringify({ status: 'passed', projectedRows: observed.rowCount, nativeReplyBytes: record.bytes,
    publicDiagnosticCharacters: record.message.length }))
} finally {
  await client?.close()
  if (fixture?.child && fixture.child.exitCode === null) {
    const exited = once(fixture.child, 'exit')
    fixture.child.kill()
    await exited
  }
  for (const peer of socket.clients) peer.terminate()
  socket.close()
  server.close()
  await rm(directory, { recursive: true, force: true })
}
