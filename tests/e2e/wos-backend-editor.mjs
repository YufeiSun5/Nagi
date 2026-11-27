import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import electron from 'electron'
import { rolldown } from 'rolldown'
import { WebSocketServer } from 'ws'
import { workflowLoader } from '../../scripts/nagi-workflow-loader.mjs'
import { prepareWorkorderVariant, recordWorkorderVariant } from './wos-backend-workorders-variant.mjs'

const repo = fileURLToPath(new URL('../../', import.meta.url))
const root = await mkdtemp(join(tmpdir(), 'nagi-backend-editor-test-'))
const fixtureDir = join(root, 'host')
const calculation = '00000004-1000-4000-8000-000000000001'
const businessMode = process.argv.includes('--business')
const calculationName = businessMode ? 'INagiWorkOrderBusinessFixture' : 'INagiEditorProbe'
const method = businessMode ? 'IQueryWorkOrders' : 'onCreate'
const modelId = '1441151880758560189'
const editorTarget = 'backend-function:fixture/' + calculationName
const username = 'fixture-editor'
const workerPath = '/worker-space/index.html'
const gui = workerPath + '?guid=' + calculation + '&version=0'
const workordersMode = process.argv.includes('--workorders')
const digest = text => ({ sha256: createHash('sha256').update(text).digest('hex'), utf8_bytes: Buffer.byteLength(text) })
const token = randomBytes(32).toString('hex')
const privateFile = (path, data) => writeFile(path, data, { mode: 0o600 })
const html = contents => '<!doctype html><meta charset="utf-8"><title>WOS backend fixture</title>' + contents

let savedText = '', saveRequests = 0, compileRequests = 0, closeRequests = 0, compileStale = false, defineRequests = 0, methodDefined = false
const server = createServer(async (request, response) => {
  const path = new URL(request.url, 'http://127.0.0.1').pathname
  const send = (body, mime = 'text/html; charset=utf-8', status = 200) => response.writeHead(status, { 'Content-Type': mime }).end(body)
  if (path === '/') return send(html(`
    <button id="open-worker">打开脚本</button><button id="close-worker">关闭脚本</button>
    <button id="cover-worker">遮挡脚本</button><section id="worker"></section>
    <script>
      sessionStorage.setItem('username', ${JSON.stringify(username)});
      const worker = document.querySelector('#worker');
      const open = () => {worker.innerHTML = '<iframe src="${gui}" width="1050" height="580"></iframe>'};
      document.querySelector('#open-worker').onclick = open;
      document.querySelector('#close-worker').onclick = () => {
        worker.replaceChildren(); fetch('/fixture/close', {method:'POST'});
      };
      document.querySelector('#cover-worker').onclick = () => {
        const frame = worker.querySelector('iframe');
        const existing = worker.querySelector('div');
        if (existing) {existing.remove();return;}
        const cover = document.createElement('div');
        cover.style = 'position:fixed;background:black;z-index:99;inset:' + frame.getBoundingClientRect().top + 'px 0 0 0';
        worker.append(cover);
      };
      open();
    </script>`))
  if (path === workerPath) return send(html(`
    <span class="wos-editor-edit-model" title="${calculationName}">当前模型: ${calculationName}</span>
    ${businessMode ? '<button class="function-add">添加函数</button><div id="method-dialog"></div>' : ''}
    <div class="model-function-list">
      <button class="model-function-list-item active"><span class="model-function-list-item-text">${methodDefined ? method : 'onCreate'}</span></button>
      <button id="other-method" class="model-function-list-item"><span class="model-function-list-item-text">onClose</span></button>
    </div>
    <div class="monaco-editor-view">
      <nav><button class="wos-editor-save">保存</button><button class="wos-editor-complie">编译</button></nav>
      <div role="tab" aria-selected="true"><span id="method-tab">${methodDefined ? method : 'onCreate'}</span><span class="tab-un-save" hidden>未保存</span></div>
      <div class="code-editor-body"><div id="live" style="width:760px;height:205px"></div></div>
    </div>
    <script src="/vs/loader.js"></script><link rel="modulepreload" href="/worker-space/CodeEditor-fixture.js">
    <script>
      window.fixtureSource = ${JSON.stringify(savedText)};
      if (${businessMode}) {
        document.querySelector('.function-add').onclick = () => {
          const parent = document.querySelector('#method-dialog');
          parent.innerHTML = '<div class="dialog-add-function" role="dialog"><div class="dialog-add-function-name"><input></div><div class="dialog-add-function-paramList"><input></div><div class="dialog-add-function-returnType"><input></div><button class="dialog-add-function-confirm">确定</button></div>';
          parent.querySelector('button').onclick = async () => {
            const values = [...parent.querySelectorAll('input')].map(input=>input.value);
            const response = await fetch('/fixture/define',{method:'POST',body:JSON.stringify(values)});
            if (!response.ok) return;
            document.querySelector('.model-function-list-item.active .model-function-list-item-text').textContent = values[0];
            document.querySelector('#method-tab').textContent = values[0];
            parent.replaceChildren();
          };
        };
      }
      document.querySelector('#other-method').onclick = event => {
        document.querySelector('.model-function-list-item.active').classList.remove('active');
        event.currentTarget.classList.add('active');
      };
      require.config({paths:{vs:'/vs'}});
      require(['vs/editor/editor.main'],()=>import('/worker-space/CodeEditor-fixture.js').then(({e})=>e.mount()));
    </script>`))
  if (path === '/worker-space/CodeEditor-fixture.js') return send(`
    const editorMap = new Map();
    export const e = { editorMap, mount() {
      const model = monaco.editor.createModel(window.fixtureSource,'plaintext');
      editorMap.set(monaco.editor.create(document.querySelector('#live'),{model}),{});
      const dirty = document.querySelector('.tab-un-save');
      model.onDidChangeContent(()=>{dirty.hidden = false;});
      const guid = new URL(location.href).searchParams.get('guid');
      const post = (action, data) => fetch('/api/v1/backend/' + action, {
        method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({guid,...data})
      }).then(response=>response.json());
      document.querySelector('.wos-editor-save').onclick = async () => {
        const result = await post('save',{text:model.getValue()});
        if (result.ret===0) dirty.hidden = true;
      };
      document.querySelector('.wos-editor-complie').onclick = async () => {
        const result = ${businessMode} ? await new Promise(resolve=>{
          const fields = values => ({keyValueList:Object.entries(values).map(([key,value])=>({key,value}))});
          const url = new URL('/fixture/compiler-sdk', location.href); url.protocol = 'ws:';
          const socket = new WebSocket(url);
          socket.onopen = () => socket.send(JSON.stringify({header:{commandID:769,requestID:42},data:{
            param:fields({type:{int32Value:1062}}), input:fields({taskKind:{int32Value:6},configs:{stringDictionaryArrayValue:{keyValueList:[
              fields({objectType:{int32Value:1005},identifierType:{int32Value:1},id:{uint64Value:${JSON.stringify(modelId)}},version:{int32Value:0},functionnames:{stringArrayValue:{stringArray:[]}}})
            ]}}})}}));
          socket.onmessage = event => { if (JSON.parse(event.data).header.packetType === 3) {socket.close();resolve({ret:0,fingerprint:'1:abcde001'});} };
        }) : await post('compile',{});
        if (result.ret!==0 || !result.fingerprint) return;
        const status = document.createElement('aside');
        status.id = 'compiler-status'; status.dataset.state = 'success'; status.dataset.fingerprint = result.fingerprint;
        if (document.querySelector('#compiler-status')) document.querySelector('#compiler-status').replaceWith(status);
        else document.body.append(status);
      };
    }};`, 'text/javascript')
  if (request.method === 'POST') {
    if (path === '/fixture/close') { closeRequests++; return send('{}', 'application/json') }
    let body = ''
    for await (const chunk of request) body += chunk
    const data = JSON.parse(body)
    if (path === '/fixture/define' && businessMode) {
      assert.deepEqual(data, [method, 'stringMap<var> request', 'string'])
      defineRequests++
      methodDefined = true
      return send('{}', 'application/json')
    }
    if (data.guid !== calculation) return send('{"ret":-1}', 'application/json', 400)
    if (path === '/api/v1/backend/save') {
      saveRequests++
      savedText = data.text
      return send('{"ret":0}', 'application/json')
    }
    if (path === '/api/v1/backend/compile') {
      compileRequests++
      return send(JSON.stringify({ ret:0, fingerprint: compileStale ? undefined : compileRequests + ':abcde001' }), 'application/json')
    }
  }
  if (/^\/vs\/[A-Za-z0-9_./-]+$/.test(path) && !path.includes('..')) {
    const asset = await readFile(join(repo, 'node_modules/monaco-editor/min', path)).catch(() => undefined)
    if (asset) return send(asset, path.endsWith('.css') ? 'text/css' : path.endsWith('.ttf') ? 'font/ttf' : 'text/javascript')
  }
  return send('', 'text/plain', 404)
})
const socketServer = new WebSocketServer({ noServer: true })
server.on('upgrade', (request, socket, head) => {
  if (!businessMode || request.url !== '/fixture/compiler-sdk') return socket.destroy()
  socketServer.handleUpgrade(request, socket, head, wire => {
    wire.once('message', message => {
      const input = JSON.parse(message.toString())
      assert.deepEqual(input.header, { commandID: 769, requestID: 42 })
      compileRequests++
      const errors = {key:'errorcodes',value:{int32ArrayValue:{int32Array:[0]}}}
      wire.send(JSON.stringify({ header: { ...input.header, packetType: 2 }, data: { output: { keyValueList: [
        errors, {key:'ret',value:{int32Value:0}}
      ] } } }))
      wire.send(JSON.stringify({ header: { ...input.header, packetType: 3, commandID: 770 }, data: { callback: { keyValueList: [
        errors, {key:'taskid',value:{uint64Value:'1441151880758560200'}}, {key:'returninfo',value:{stringDictionaryArrayValue:{keyValueList:[]}}}
      ] } } }))
    })
  })
})

async function eventually(read, label) {
  let failure
  for (let attempt = 0; attempt < 100; attempt++) {
    try { const value = await read(); if (value) return value } catch (error) { failure = error }
    await delay(70)
  }
  throw Error(label + ' did not become ready', { cause: failure })
}

async function setupHost(origin) {
  const config = join(fixtureDir, 'wos4-artifacts/config')
  const scripts = join(fixtureDir, 'wos4-artifacts/scripts')
  const module = join(scripts, 'wos4_automation')
  await Promise.all([mkdir(config, { recursive: true }), mkdir(module, { recursive: true })])
  const script = join(scripts, 'wos4')
  const hostModule = pathToFileURL(join(repo, 'tests/e2e/wos-backend-editor-host.mjs')).href
  await Promise.all([
    privateFile(join(root, 'wos-login.json'), JSON.stringify({ wos_root: fixtureDir, username_selector: '#username',
      password_selector: '#password', submit_selector: '#submit', terminal: { hash: '#/main', selector: '#fixture', text: 'WellinFusion' } })),
    privateFile(join(config, 'developer.local.ini'), '[developer]\ndisplay_name=fixture-dev\n'),
    privateFile(join(config, 'wos4.local.ini'), `[wos4]\nurl=${origin}\n[wos4.session.back]\naccount=fixture\n[wos4.account.fixture]\nusername=${username}\n`),
    writeFile(script, `#!${process.execPath}\nimport(${JSON.stringify(hostModule)}).then(({runFixtureHost})=>runFixtureHost(process.argv.slice(2))).catch(error=>{\n` +
      `require('node:fs').appendFileSync(${JSON.stringify(join(fixtureDir, 'host-errors.log'))},String(error.stack || error)+'\\n');\n` +
      `console.log(JSON.stringify({status:'blocked',reason:'fixture_host_refused'})); process.exitCode=1; });\n`, { mode: 0o700 }),
    privateFile(join(module, 'host_nagi_backend_persist.py'), `import subprocess\nimport sys\nargs = sys.argv[1:]\n` +
      `raise SystemExit(subprocess.run([${JSON.stringify(script)}, *args[:2], 'fixture-observe', *args[2:]]).returncode)\n`)
  ])
}

async function buildElectron() {
  const input = join(root, 'app.mjs'), bundled = join(root, 'app.cjs')
  await symlink(join(repo, 'node_modules'), join(root, 'node_modules'), 'dir')
  await writeFile(input, `
    import { writeFile } from 'node:fs/promises';
    import { join } from 'node:path';
    import { app, BaseWindow } from 'electron';
    import { Slots } from ${JSON.stringify(join(repo, 'src/slots/service.ts'))};
    import { Profiles } from ${JSON.stringify(join(repo, 'src/slots/profiles.ts'))};
    import { Harness } from ${JSON.stringify(join(repo, 'src/browser/harness.ts'))};
    import { listenMcp } from ${JSON.stringify(join(repo, 'src/mcp/server.ts'))};
    import { trustedWosLoginPath } from ${JSON.stringify(join(repo, 'src/sites/wos-login.ts'))};
    const directory = process.env.NAGI_BACKEND_FIXTURE_DIR;
    app.setName('NagiBackendFixture'); app.setPath('userData',directory); app.setPath('sessionData',directory); app.dock?.hide();
    async function launch() {
      await app.whenReady();
      const host = new BaseWindow({show:false,focusable:false,skipTaskbar:true});
      const profiles = new Profiles(join(directory,'profiles.json'));
      await profiles.load();
      const harness = new Harness(); await harness.listen();
      const slots = new Slots(profiles,host,()=>{},harness,process.env.NAGI_BACKEND_FIXTURE_ORIGIN);
      const config = await trustedWosLoginPath(directory);
      if (!config || host.isVisible() || app.getPath('userData') !== directory) throw Error('Fixture isolation failed');
      const mcp = await listenMcp(slots,harness,0,process.env.NAGI_BACKEND_FIXTURE_TOKEN,{},config);
      process.once('SIGTERM', async ()=>{mcp.close();await slots.shutdown();await harness.close();app.exit(0);});
      await writeFile(join(directory,'ready.json'), JSON.stringify({url:mcp.url}), {mode:0o600});
    }
    launch().catch(error=>{console.error(error);app.exit(1);});`)
  const bundle = await rolldown({ input, platform: 'node', external: id => /^(?:electron$|node:|zod(?:\/|$)|ws$|@modelcontextprotocol\/)/.test(id) })
  try { await bundle.write({ file: bundled, format: 'cjs' }) } finally { await bundle.close() }
  return bundled
}

let child, client, exited, passed = false
async function exercise() {
  const fixtureStart = performance.now()
  const variant = workordersMode ? await prepareWorkorderVariant(root) : undefined
  const baseText = variant?.baseText ?? (businessMode ? 'return "旧";\n' : '')
  const candidateText = variant?.candidateText ?? (businessMode ? 'return "' + '检修'.repeat(1800) + '";\n' : '// WOS 测试候选\n')
  savedText = baseText
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  await setupHost(origin)
  child = spawn(electron, [await buildElectron()], { env: { ...process.env, NAGI_BACKEND_FIXTURE_DIR: root,
    NAGI_BACKEND_FIXTURE_ORIGIN: origin, NAGI_BACKEND_FIXTURE_TOKEN: token }, stdio: ['ignore', 'ignore', 'pipe'] })
  child.stderr.on('data', chunk => { if (process.env.NAGI_BACKEND_FIXTURE_DEBUG === '1') process.stderr.write(chunk) })
  exited = once(child, 'exit')
  const { url } = await Promise.race([eventually(() => readFile(join(root, 'ready.json'), 'utf8').then(JSON.parse), 'isolated Electron'),
    exited.then(([code]) => { throw Error('Fixture Electron exited early: ' + code) })])
  assert.equal(new URL(url).hostname, '127.0.0.1')
  client = new Client({ name: 'wos-backend-editor-fixture', version: '1.0.0' })
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: 'Bearer ' + token } } }))
  const tools = (await client.listTools()).tools.map(tool => tool.name)
  for (const name of ['wos_backend_editor_state', 'wos_backend_editor_persist', 'wos_backend_compile', 'wos_worker_save']) assert.ok(tools.includes(name))
  const forward = (params, signal) => client.callTool(params, undefined, { signal, timeout: 25_000 })
  function unwrap(reply, name, expectedError) {
    const body = JSON.parse(reply.content[0].text)
    if (expectedError) { assert.equal(reply.isError, true, JSON.stringify(body)); assert.equal(body.code, expectedError) }
    else assert.ok(!reply.isError, name + ': ' + JSON.stringify(body))
    return body
  }
  const call = async (name, args, error) => unwrap(await forward({ name, arguments: args }), name, error)
  const active = await workflowLoader(join(repo, 'scripts/nagi-operations.mjs'), root, forward).load()
  const inspectName = 'nagi_workflow_wos_backend_editor_inspect'
  const runName = 'nagi_workflow_wos_backend_editor_run'
  assert.ok(active.tools.some(tool => tool.name === inspectName))
  assert.ok(active.tools.some(tool => tool.name === runName))
  const workflow = async (name, args, error) => unwrap(await active.handle({ name, arguments: args }), name, error)
  const { slot_id } = await call('start_slot', { platform: 'wos', profile_id: 'WOS Backend Fixture', ephemeral: true, url: origin })
  const page = await eventually(async () => (await call('list_slots', {})).slots.find(s => s.slot_id === slot_id)?.pages.find(p => p.ready), 'WOS root')
  const pageArgs = { slot_id, page_id: page.page_id }
  const runtime = await call('inspect_wos_seat', { ...pageArgs, expected_origin: origin })
  const binding = { ...pageArgs, task_path: variant ? 'wos4-artifacts/tasks/backend-workorders-fixture' : 'wos4-artifacts/tasks/backend-fixture',
    session: 'back', owner: 'fixture-owner',
    context_id: 'fixture-context', lease_id: 'fixture-lease', generation: 1 }
  const target = { ...binding, editor_target: editorTarget }
  const compileIds = Array.from({ length: 3 }, () => randomUUID())
  const fixture = { binding, runtime, endpoint: url, token, origin, calculation, editorTarget, candidateText,
    variant: businessMode ? 'business' : variant ? 'workorders' : 'probe', base: digest(baseText), candidate: digest(candidateText),
    ...(businessMode ? { method, calculationName, modelId, defineOperationId: randomUUID() } : {}),
    compileIds, saveIds: { forward: randomUUID(), restore: randomUUID() }, holdRestore: true }
  await privateFile(join(fixtureDir, 'host.json'), JSON.stringify(fixture))
  const scope = businessMode ? { business: true } : {}
  const inspect = () => workflow(inspectName, { ...target, ...scope, query: { method } })
  const baseline = ({ document, version, frame_id, calculation_guid, worker_version }) => ({ document, version, frame_id, calculation_guid, worker_version, method })
  const compilePin = state => ({ method, calculation_guid: state.calculation_guid, worker_version: state.worker_version,
    frame_id: state.frame_id, document: state.document, sha256: state.source.sha256, utf8_bytes: state.source.utf8_bytes,
    revision: state.source.revision, model_identity: state.source.model_identity })
  const run = args => workflow(runName, { ...target, ...args })
  if (businessMode) {
    assert.ok(tools.includes('wos_business_define_method'))
    const nativeFrame = await eventually(async () => (await call('list_frames', pageArgs)).frames.find(frame => frame.url.includes(workerPath)), 'fixture worker frame')
    const setup = { ...target, ...scope, business_setup: true, query: { method: 'onCreate' } }
    const setupState = await eventually(async () => { const state = await call('wos_backend_editor_state', setup); return state.source && state }, 'setup summary')
    assert.equal(setupState.source.sha256, fixture.base.sha256)
    assert.equal(setupState.text, undefined)
    const setupSource = await forward({ name: 'wos_backend_editor_state', arguments: { ...setup, query: { ...setup.query,
      include_source: true, expected_document: setupState.document, expected_version: setupState.version } } })
    assert.equal(setupSource.isError, true)
    const define = { ...target, worker_frame_id: nativeFrame.id, operation_id: fixture.defineOperationId }
    await call('wos_business_define_method', { ...define, operation_id: randomUUID() }, 'business_method_definition_not_authorized')
    assert.equal(defineRequests, 0)
    assert.equal((await call('wos_business_define_method', define)).status, 'method_visible')
    assert.equal((await call('wos_business_define_method', define)).status, 'method_visible')
    assert.equal(defineRequests, 1)
    const original = await eventually(async () => { const state = await inspect(); return state.source && state }, 'mounted business method')
    assert.equal(original.source.sha256, fixture.base.sha256)
    const change = { ...scope, action: 'persist', baseline: baseline(original), save_operation_id: fixture.saveIds.forward,
      candidate_sha256: fixture.candidate.sha256, candidate_bytes: fixture.candidate.utf8_bytes, compile_operation_id: compileIds[0] }
    const result = await run(change)
    assert.equal(result.persistence?.status, 'persisted', JSON.stringify(result))
    assert.equal(result.compilation.status, 'compile_passed', JSON.stringify(result))
    const cold = await inspect()
    assert.notEqual(cold.frame_id, original.frame_id)
    assert.equal(cold.source.sha256, fixture.candidate.sha256)
    assert.equal(cold.source.utf8_bytes, fixture.candidate.utf8_bytes)
    assert.equal((await workflow(inspectName, { ...target, ...scope, query: { method, include_source: true,
      expected_document: cold.document, expected_version: cold.version } })).text, candidateText)
    const observed = await run({ ...scope, action: 'observe-compile', operation_id: compileIds[0] })
    assert.equal(observed.receipt.status, 'compile_passed')
    assert.equal(observed.receipt.network_receipt, 'receipt_confirmed')
    const repeat = await run({ ...scope, action: 'compile', operation_id: compileIds[0], expected: compilePin(cold) })
    assert.equal(repeat.status, 'compile_outcome_unknown')
    assert.deepEqual({ defineRequests, saveRequests, closeRequests, compileRequests }, { defineRequests: 1, saveRequests: 1, closeRequests: 1, compileRequests: 1 })
    const evidence = join(repo, 'test-results/wos-backend-editor')
    await mkdir(evidence, { recursive: true })
    await writeFile(join(evidence, 'business-integration.json'), JSON.stringify({ status: 'passed', measured_at: new Date().toISOString(),
      fixture: 'Isolated Electron, native Monaco, registered MCP handlers, simulated WOS host and SDK WebSocket peer',
      method, baseline: fixture.base, candidate: fixture.candidate, source_sent_in_workflow: false,
      checks: ['setup summary works and denies source access', 'wrong define ticket rejected', 'definition dispatched once', 'executable candidate above legacy size saved',
        'distinct cold frame with exact UTF-8 SHA and source', 'matched SDK ACK and callback with fresh compiler status', 'compile replay rejected'],
      requests: { define: defineRequests, save: saveRequests, close: closeRequests, compile: compileRequests }, live_site: 'not_exercised' }, null, 2) + '\n')
    console.log('PASS business fixture: scoped native definition, frozen-source persist, cold read, SDK compile, original-ticket observation')
    passed = true
    return
  }
  const initial = await eventually(async () => { const state = await inspect(); return state.source && state }, 'mounted native Monaco')
  const draft = { action:'persist', baseline:baseline(initial), candidate_text:candidateText, compile_operation_id:compileIds[0] }
  if (variant) {
    const readSource = async state => (await workflow(inspectName, { ...target, query: { method: 'onCreate', include_source: true,
      expected_document: state.document, expected_version: state.version } })).text
    const originalText = await readSource(initial)
    const reopen = async () => {
      await call('click', { ...pageArgs, selector: '#close-worker' })
      assert.ok(!(await call('list_frames', pageArgs)).frames.some(frame => frame.id === initial.frame_id))
      await call('click', { ...pageArgs, selector: '#open-worker' })
      return eventually(async () => { const state = await inspect(); return state.source && state }, 'cold workorder baseline')
    }
    await recordWorkorderVariant({ directory: root, variant, document: initial.document, original: initial, originalText, readSource, inspect,
      workflow: run, request: draft, observeCompile: () => workflow(runName, { ...binding, action: 'observe-compile', operation_id: compileIds[0] }),
      counts: () => ({ save: saveRequests, compile: compileRequests, close: closeRequests }), reopen,
      evidence: join(repo, 'test-results/wos-backend-editor'), fixtureReadyMs: Math.round((performance.now() - fixtureStart) * 1000) / 1000 })
    console.log('PASS workorder fixture: real native workflow blocked before mutation, cold baseline unchanged, local candidate cases passed')
    passed = true
    return
  }
  const frozen = { calculation_guid: calculation, method:'onCreate', worker_version:'0',
    baseline_sha256: fixture.base.sha256, baseline_bytes: fixture.base.utf8_bytes,
    candidate_sha256: fixture.candidate.sha256, candidate_bytes: fixture.candidate.utf8_bytes,
    revision: initial.source.revision, document: initial.document }
  await call('wos_backend_editor_persist', { ...target, mode:'persist', expected:frozen, candidate_text:'// 其他候选' },
    'worker_save_candidate_mismatch')
  const rejectedRawTarget = await call('wos_backend_editor_persist', { ...target, mode:'persist', expected:frozen,
    candidate_text:candidateText, editor_target:'backend-function:wrong/INagiEditorProbe' }, 'worker_save_authorization_required')
  assert.equal(rejectedRawTarget.message.includes('--lease-id'), false)
  await workflow(runName, { ...target, ...draft, editor_target:'backend-function:wrong/INagiEditorProbe' }, 'wos_editor_authorization_required')
  await call('click', { ...pageArgs, selector:'#cover-worker' })
  await workflow(inspectName, target, 'backend_editor_target_unverified')
  await call('click', { ...pageArgs, selector:'#cover-worker' })
  await call('click', { ...pageArgs, frame_id:initial.frame_id, selector:'#other-method' })
  assert.equal((await inspect()).active_method, 'onClose')
  await workflow(runName, { ...target, ...draft }, 'backend_editor_baseline_drift')
  assert.equal(saveRequests, 0)
  assert.equal(compileRequests, 0)
  await call('click', { ...pageArgs, selector:'#close-worker' })
  await call('click', { ...pageArgs, selector:'#open-worker' })
  const mounted = await eventually(async () => { const state = await inspect(); return state.source && state }, 'fresh authorized method')
  const result = await run({ ...draft, baseline:baseline(mounted) })
  assert.equal(result.persistence.status, 'persisted', JSON.stringify(result))
  assert.equal(result.compilation.status, 'compile_passed', JSON.stringify(result))
  const cold = await inspect()
  assert.notEqual(cold.frame_id, mounted.frame_id)
  assert.equal(cold.source.sha256, digest(candidateText).sha256)
  assert.equal((await workflow(inspectName, { ...target, query:{ method:'onCreate', include_source:true,
    expected_document:cold.document, expected_version:cold.version } })).text, candidateText)
  const wrongPersistedIdentity = { ...result.persistence.expected, calculation_guid: randomUUID() }
  await call('wos_backend_editor_persist', { ...target, mode:'persist', expected:wrongPersistedIdentity, candidate_text:candidateText },
    'worker_save_target_mismatch')
  await call('wos_backend_editor_persist', { ...target, mode:'observe', expected:wrongPersistedIdentity },
    'worker_save_target_mismatch')
  assert.equal(saveRequests, 1)
  assert.equal(compileRequests, 1)
  const compile = args => workflow(runName, { ...binding, ...args })
  const repeated = await compile({ action:'compile', operation_id:compileIds[0], expected:compilePin(cold) })
  assert.equal(repeated.status, 'compile_outcome_unknown')
  assert.equal((await compile({ action:'observe-compile', operation_id:compileIds[0] })).receipt.status, 'compile_passed')
  const wrong = await compile({ action:'compile', operation_id:compileIds[1], expected:{ ...compilePin(cold), calculation_guid:randomUUID() } })
  assert.equal(wrong.code, 'backend_compile_target_mismatch')
  assert.equal((await compile({ action:'observe-compile', operation_id:compileIds[1] })).status, 'unclaimed')
  assert.equal(compileRequests, 1)

  compileStale = true
  const oldPanel = await compile({ action:'compile', operation_id:compileIds[2], expected:compilePin(cold) })
  assert.equal(oldPanel.status, 'compile_outcome_unknown')
  assert.equal(oldPanel.receipt.before_fingerprint, oldPanel.receipt.fingerprint)
  assert.equal((await compile({ action:'observe-compile', operation_id:compileIds[2] })).receipt.status, 'protocol_compile_inconclusive')
  const repeatedUnknown = await compile({ action:'compile', operation_id:compileIds[2], expected:compilePin(cold) })
  assert.equal(repeatedUnknown.status, 'compile_outcome_unknown')
  assert.equal(compileRequests, 2)

  const closesBefore = closeRequests
  const held = await run({ action:'restore', baseline:baseline(cold), candidate_text:'' })
  assert.equal(held.status, 'save_outcome_unknown', JSON.stringify(held))
  assert.equal(saveRequests, 2)
  assert.equal(closeRequests, closesBefore)
  const observed = await run({ action:'observe-persist', expected:held.expected })
  assert.equal(observed.journal_stage, 'awaiting_close', JSON.stringify(observed))
  assert.equal(observed.close_permitted_by_dispatch, true)
  assert.equal(saveRequests, 2)
  const restored = await run({ action:'continue-restore', expected:held.expected, candidate_text:'' })
  assert.equal(restored.status, 'persisted', JSON.stringify(restored))
  assert.equal((await inspect()).source.utf8_bytes, 0)
  assert.equal(saveRequests, 2)
  assert.equal(closeRequests, closesBefore + 1)
  const evidence = join(repo, 'test-results/wos-backend-editor')
  await mkdir(evidence, { recursive: true })
  await writeFile(join(evidence, 'integration.json'), JSON.stringify({
    status: 'passed', measured_at: new Date().toISOString(),
    fixture: 'Isolated Electron, native Monaco, registered authenticated MCP handlers, local browser endpoints and simulated WOS authorization host',
    checks: [ 'wrong candidate and target rejected', 'covered editor and changed method rejected before writes',
      'native save, true closure, new worker and matching cold text', 'same source compilation with new panel and correlated network receipt',
      'completed save receipt refused under incorrect calculation GUID', 'wrong compile GUID leaves ticket unclaimed',
      'unchanged compiler panel is inconclusive and the same ticket cannot dispatch again',
      'interrupted restore awaits original observation and continues without re-saving' ],
    requests: { save:saveRequests, compile:compileRequests }, observed_candidate: digest(candidateText),
    reloaded_document: cold.document !== mounted.document,
    compile_receipt: { status:result.compilation.receipt.status, network:result.compilation.receipt.network_receipt },
    live_site: 'not_exercised'
  }, null, 2) + '\n')
  console.log('PASS isolated WOS backend fixture: persist/reopen/compile, stale/wrong targets, old compile panel, original-ticket resume')
  passed = true
}

try {
  await exercise()
} finally {
  await client?.close().catch(() => undefined)
  if (child && child.exitCode === null && child.signalCode === null) {
    child.kill('SIGTERM')
    if (!await Promise.race([exited.then(() => true), delay(5000, false, { ref: false })])) { child.kill('SIGKILL'); await exited }
  }
  for (const connection of socketServer.clients) connection.terminate()
  socketServer.close()
  server.close(); server.closeAllConnections()
  if (!passed && process.env.NAGI_BACKEND_FIXTURE_DEBUG === '1') console.error(await readFile(join(fixtureDir, 'host-errors.log'), 'utf8').catch(() => ''))
  await rm(root, { recursive:true, force:true })
}
