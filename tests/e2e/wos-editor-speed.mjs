import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { arch, cpus, platform, release, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import electron from 'electron'
import { getEncoding } from 'js-tiktoken'
import { rolldown } from 'rolldown'

const repo = fileURLToPath(new URL('../../', import.meta.url))
const output = join(repo, 'test-results/wos-editor-speed/results.json')
const smoke = process.argv.includes('--legacy-smoke')
const leaseSmoke = process.argv.includes('--lease-binding-smoke')
const runs = Number(process.env.NAGI_EDITOR_BENCH_RUNS ?? 30)
assert.ok(Number.isInteger(runs) && runs >= 20 && runs <= 200, 'Use 20–200 measured runs')
const warmups = 4
const task = 'wos4-artifacts/tasks/' + (leaseSmoke ? '账号租约兼容回归' : 'editor-benchmark')
const username = 'fixture-editor'
const guid = n => n.toString(16).padStart(8, '0') + '-1000-4000-8000-000000000001'
const nativeGuid = n => 'k' + n.toString(16).padStart(31, '0')
const digest = text => createHash('sha256').update(text).digest('hex')
const frontObject = {
  page_name: 'FixturePage', platform_id: '1005', page_guid: guid(1), page_model_id: '2005',
  page_model_guid: guid(2), parent_guid: guid(3)
}
const calculation = guid(4)
const button = { linkList: [], uiInputLinkList: [], uiOutputLinkList: [], UIName: 'FixtureButton', KSCGUID: nativeGuid(5), prototypeName: 'ElementButton', text: 'Fixture caption' }
const link = { linkId: 1001, KSCGUID: nativeGuid(6), linkName: 'FixtureTick', enable: true, script: '// 编辑器对照样本' }
const backendText = '// 后端对照样本\n'
const modelPath = '/worker-space/index.html'
const frontTarget = 'page-sprite:fixture/Model/' + frontObject.page_name
const backTarget = 'backend-function:fixture/INagiEditorProbe'
const baseline = (text) => ({ baseline_sha256: digest(text), baseline_bytes: Buffer.byteLength(text) })
const permits = {
  front: { engine: 'ace', object_id: frontObject.page_name, operation: 'read-undo-no-save', group: 'fixture', model: 'Model',
    page: frontObject.page_name, page_guid: frontObject.page_guid, page_id: frontObject.platform_id,
    component: link.linkName, event: '数据改变', script: 'FixtureScript', ...baseline(link.script) },
  back: { engine: 'monaco', object_id: 'onCreate', operation: 'read-undo-no-save', calculation_guid: calculation,
    ...baseline(backendText) }
}

const fixturePage = contents => '<!doctype html><meta charset="utf-8"><title>WOS editor benchmark</title>' + contents
const rootPage = (path) => fixturePage(`
  <iframe src="/aux" width="280" height="48"></iframe>
  <div><iframe src="${path}" width="1240" height="860"></iframe></div>
  <script>sessionStorage.setItem('username',${JSON.stringify(username)})</script>`)
const frontPage = fixturePage(`
  <nav id="front-controls"><button id="front-save"><i class="custom-icon-save"></i>保存</button>
    <button id="front-preview">预览</button></nav>
  <aside id="palette"><div id="palette-button" class="toolkit_group_item">按钮</div></aside>
  <main id="page_edit_view_area" style="width:620px;height:90px">
    <div id="node-tree"><div role="treeitem" aria-selected="true">${button.UIName}</div></div>
    <button id="fixture-button">${button.text}</button>
  </main>
  <section id="propery_container"><div id="selected-property">名称 ${button.UIName}</div>
    <div class="upDateLink" id="${link.linkName}">数据改变</div></section>
  <div class="el-dialog__wrapper"><div class="el-dialog" role="dialog" style="margin:12px;width:760px">
    <button id="SCRIPTEDITOR_COMFIRM">确认</button><div id="ace-live" style="width:720px;height:180px"></div>
  </div></div>
  <script src="/ace.js"></script><script>
    const el = id => document.getElementById(id);
    const item = ${JSON.stringify(button)}, link = ${JSON.stringify(link)};
    const identity = {
      guidVersion:{id:${JSON.stringify(frontObject.platform_id)},guid:${JSON.stringify(frontObject.page_guid)},version:0},
      modeldbrepository:{id:${JSON.stringify(frontObject.page_model_id)},guid:${JSON.stringify(frontObject.page_model_guid)}},
      runModelName:${JSON.stringify(frontObject.page_name)},type:1005,FUType:'21'
    };
    const layer = { UIName:'FixtureLayer',KSCGUID:${JSON.stringify(nativeGuid(7))},prototypeName:'layer',object:item };
    const pageData = { objects:[layer],currentLayer:layer.KSCGUID,variable:[],dataLink:[],
       linkMng:{linkList:[link]},pageProperty:{name:identity.runModelName,pageSize:{width:1920,height:1080}} };
    const linkMng = { objectToJson:()=>pageData.linkMng, getLinks:()=>new Map([[link.linkId,link]]),
      getLinkById:id=>id===link.linkId ? link : undefined };
    const panel={data:pageData,linkMng,variableMng:{getAll:()=>[]}};
    const widget={propData:item,$el:el('fixture-button'),getName:()=>item.UIName,linkToPropertyJson:()=>[]};
    el('page_edit_view_area').__vue__ = { _uid:1, $store:{state:{obj:{achievements:identity},view:{pageData}}},
      storeName:{dataStore:'obj',viewStore:'view'},$refs:{PageView:panel},
      comMap:{ $Children:{PageView:panel,currentSelectItem:widget,FixtureButton:widget},
        compMap:new Map([['PageView',panel],[item.UIName,widget]]) } };
    document.querySelector('.toolkit_group_item').__vue__={ $props:{ toolkit:{name:'按钮',prototypeName:'ElementButton'} } };
    document.querySelector('.el-dialog').__vue__={$parent:{$options:{_componentTag:'ScriptEditor'},currentLinkObj:link}};
    const aceEditor = ace.edit(el('ace-live'));
    aceEditor.session.setValue(link.script);
    for (const id of ['front-save','front-preview','SCRIPTEDITOR_COMFIRM']) el(id).onclick=()=>fetch('/unexpected-write',{method:'POST'});
  </script>`)
const backPage = fixturePage(`
  <div class="model-function-list">
    <div class="model-function-list-item active"><span class="model-function-list-item-text">onCreate</span></div>
    <div class="model-function-list-item"><span class="model-function-list-item-text">onClose</span></div>
  </div>
  <div class="monaco-editor-view">
    <nav id="worker-controls">
      <button id="worker-save" class="wos-editor-save" title="保存">保存</button>
      <button id="worker-compile" class="wos-editor-complie" title="编译">编译</button>
    </nav>
    <div class="el-tabs__item is-active" role="tab" aria-selected="true">onCreate<span class="tab-un-save" hidden>未保存</span></div>
    <div class="code-editor-body"><div id="monaco-live" style="width:720px;height:180px"></div></div>
  </div>
  <script src="/vs/loader.js"></script><link rel="modulepreload" href="/worker-space/CodeEditor-fixture.js">
  <script>
    require.config({paths:{vs:'/vs'}});
    require(['vs/editor/editor.main'],()=>import('/worker-space/CodeEditor-fixture.js').then(({e})=>e.mount()));
    for (const id of ['worker-save','worker-compile']) document.getElementById(id).onclick=()=>fetch('/unexpected-write',{method:'POST'});
  </script>`)
const monacoModule = `
  const editorMap = new Map();
  export const e = { editorMap, mount() {
    const el = document.getElementById('monaco-live');
    const model = monaco.editor.createModel(${JSON.stringify(backendText)},'plaintext');
    editorMap.set(monaco.editor.create(el,{model}),{functionList:[]});
  }};
`

async function fixture() {
  let writes = 0
  const pages = new Map([
    ['/front', rootPage('/front-bridge')], ['/front-bridge', fixturePage('<iframe src="/front-editor" width="1150" height="790"></iframe>')],
    ['/front-editor', frontPage], ['/back', rootPage(modelPath + '?guid=' + calculation + '&version=0')],
    [modelPath, backPage], ['/aux', fixturePage('Idle frame')]
  ])
  const server = createServer(async (request, response) => {
    const path = new URL(request.url, 'http://127.0.0.1').pathname
    const send = (body, type, status = 200) => response.writeHead(status, { 'Content-Type': type }).end(body)
    if (request.method !== 'GET') {
      writes++
      return send('', 'text/plain', 405)
    }
    if (pages.has(path)) return send(pages.get(path), 'text/html; charset=utf-8')
    if (path === '/worker-space/CodeEditor-fixture.js') return send(monacoModule, 'text/javascript')
    let asset
    if (path === '/ace.js') asset = 'ace-builds-legacy/src-noconflict/ace.js'
    else if (/^\/vs\/[A-Za-z0-9_./-]+$/.test(path) && !path.includes('..')) asset = 'monaco-editor/min' + path
    if (!asset) return send('', 'text/plain', 404)
    const body = await readFile(join(repo, 'node_modules', asset)).catch(() => null)
    if (!body) return send('', 'text/plain', 404)
    return send(body, path.endsWith('.css') ? 'text/css' : path.endsWith('.ttf') ? 'font/ttf' : 'text/javascript')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return { origin: 'http://127.0.0.1:' + server.address().port, writes: () => writes,
    close: () => { server.close(); server.closeAllConnections() } }
}

async function setupHost(directory, origin) {
  const root = join(directory, 'fixture-host')
  const config = join(root, 'wos4-artifacts/config')
  const scripts = join(root, 'wos4-artifacts/scripts')
  await Promise.all([mkdir(config, { recursive: true }), mkdir(scripts, { recursive: true })])
  const login = join(directory, 'wos-login.json')
  const privateFile = (file, data) => writeFile(file, data, { mode: 0o600 })
  await Promise.all([
    privateFile(login, JSON.stringify({ wos_root: root, username_selector: '#username', password_selector: '#password',
      submit_selector: '#submit', terminal: { hash: '#/main', selector: '#fixture', text: 'WellinFusion' } })),
    privateFile(join(config, 'developer.local.ini'), '[developer]\ndisplay_name=fixture-dev\n'),
    privateFile(join(config, 'wos4.local.ini'), `[wos4]\nurl=${origin}\n` + ['front', 'back'].map(side =>
      `[wos4.session.${side}]\naccount=${side}\n[wos4.account.${side}]\nusername=${username}\n`).join(''))
  ])
  await writeFile(join(scripts, 'wos4'), `#!${process.execPath}
const fs = require('node:fs');
const {createHash} = require('node:crypto');
const {isDeepStrictEqual} = require('node:util');
const args = process.argv.slice(2), root = args[1];
const load = name => JSON.parse(fs.readFileSync(root + '/' + name + '.json', 'utf8'));
const leaseTest = fs.existsSync(root+'/lease-test.json') ? load('lease-test') : null;
const leaseCalls = root+'/lease-test.log';
if (args[2] === 'lock' && args[3] === 'Status') {
  if (leaseTest) fs.appendFileSync(leaseCalls,'lock\\n');
  console.log(JSON.stringify(load('locks')));
} else if (args[2] === 'browser' && args[3] === 'check-nagi-lease' && args.length % 2 === 0) {
  const flags = Object.fromEntries(args.slice(4).flatMap((flag, index, all) => index % 2 === 0 ? [[flag, all[index+1]]] : []));
  const session = flags['--session'];
  const take = key => { const value = flags[key]; delete flags[key]; return value; };
  const scope = take('--wos-scope'), intent = take('--wos-intent');
  const editor_target = take('--editor-target'), page_assembly_target = take('--page-assembly-target');
  const page_assembly_action = take('--page-assembly-action');
  const row = load('bindings')[session];
  let extra;
  if (scope === 'editor-probe' && editor_target === row?.editor_target && !page_assembly_target && !page_assembly_action) {
    extra = {editor_target, editor_object_id:row.editor.object_id, editor:row.editor};
  } else if (scope === 'page-assembly' && session === 'front' && page_assembly_target === row?.assembly_target &&
      page_assembly_action === 'snapshot-blank' && !editor_target) {
    extra = {page_assembly_target, page_assembly_action, page_assembly:row.assembly};
  }
  if (!row || !extra || intent !== 'Inspect' || !isDeepStrictEqual(flags, row.flags)) process.exit(1);
  if (leaseTest) {
    const second = fs.readFileSync(leaseCalls,'utf8').includes('lease\\n');
    fs.appendFileSync(leaseCalls,'lease\\n');
    const selected = second ? leaseTest.after : leaseTest.before;
    if (selected !== 'legacy') {
      const keys = ['task-path','session','owner','context-id','lease-id','generation',
                   'instance-id','storage-id','slot-id','page-id','pid'];
      const values = keys.map(key => ['generation','pid'].includes(key) ? Number(flags['--'+key]) : flags['--'+key]);
      if (selected === 'other-role') values[2] = 'other-role';
      if (selected === 'other-lease') values[4] = 'other-lease';
      values.push(selected === 'other-account' ? 'other-account' : session,'fixture-dev');
      extra.account_binding = selected === 'malformed' ? null
        : {version:1,sha256:createHash('sha256').update(JSON.stringify(values)).digest('hex')};
    }
  }
  console.log(JSON.stringify({status:'pass',operator:'codex',scope,intent,session,...extra}));
} else process.exit(1);
`, { mode: 0o700 })
  return { root, login }
}

async function buildTestApp(directory) {
  const bootstrap = join(directory, 'bootstrap.mjs')
  const built = join(directory, 'fixture.cjs')
  await symlink(join(repo, 'node_modules'), join(directory, 'node_modules'), 'dir')
  await writeFile(bootstrap, `
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { app, BaseWindow } from 'electron';
import { Slots } from ${JSON.stringify(join(repo, 'src/slots/service.ts'))};
import { Profiles } from ${JSON.stringify(join(repo, 'src/slots/profiles.ts'))};
import { Harness } from ${JSON.stringify(join(repo, 'src/browser/harness.ts'))};
import { listenMcp } from ${JSON.stringify(join(repo, 'src/mcp/server.ts'))};
import { trustedWosLoginPath } from ${JSON.stringify(join(repo, 'src/sites/wos-login.ts'))};

const directory = process.env.WOS_EDITOR_BENCH_DIR;
app.setName('NagiEditorBenchmark');
app.setPath('userData', directory);
app.setPath('sessionData', directory);
app.dock?.hide();
const unavailable = () => { throw new Error('Fixture does not expose desktop settings'); };
const settings = { snapshot:unavailable,save:unavailable,workflows:unavailable,chromeExtensions:unavailable,
  installExtension:unavailable,updateExtension:unavailable,removeExtension:unavailable };
async function launch() {
  await app.whenReady();
  const host = new BaseWindow({show:false,focusable:false,skipTaskbar:true});
  const profiles = new Profiles(join(directory,'profiles.json'));
  await profiles.load();
  const harness = new Harness();
  await harness.listen();
  const slots = new Slots(profiles,host,()=>{},harness,process.env.WOS_EDITOR_BENCH_ORIGIN);
  const wosLogin = await trustedWosLoginPath(directory);
  if (!wosLogin) throw new Error('Unable to load fixture login configuration');
  const mcp = await listenMcp(slots,harness,0,process.env.WOS_EDITOR_BENCH_TOKEN,settings,wosLogin);
  process.once('SIGTERM', async ()=>{
    mcp.close();
    await slots.shutdown();
    await harness.close();
    app.exit(0);
  });
  await writeFile(join(directory,'ready.json'),JSON.stringify({url:mcp.url,versions:process.versions,
    isolated:app.getPath('userData')===directory && app.getPath('sessionData')===directory && !host.isVisible()}),{mode:0o600});
}
launch().catch(error=>{console.error(error);app.exit(1)});
`)
  const bundle = await rolldown({ input: bootstrap, platform: 'node',
    external: id => /^(?:electron$|node:|zod(?:\/|$)|ws$|@modelcontextprotocol\/)/.test(id) })
  try { await bundle.write({ file: built, format: 'cjs' }) }
  finally { await bundle.close() }
  return built
}

async function waitFor(read, label) {
  let error
  for (let i = 0; i < 120; i++) {
    try {
      const result = await read()
      if (result) return result
    } catch (cause) { error = cause }
    await delay(75)
  }
  throw new Error(label + ' did not become ready', { cause: error })
}

async function setupClaims(client, site, root) {
  const locks = { status: 'ok', adapter: 'macos-v1', pendingTransaction: false, sessions: {}, account_locks: {} }
  const bindings = {}
  const claims = {}
  for (const side of ['front', 'back']) {
    const { slot_id } = await client('start_slot', { platform: 'wos', profile_id: 'Fixture ' + side,
      ephemeral: true, url: site.origin + '/' + side })
    const page = await waitFor(async () => (await client('list_slots', {})).slots.find(s => s.slot_id === slot_id)?.pages.find(p => p.ready), side)
    const pageArgs = { slot_id, page_id: page.page_id }
    const runtime = await client('inspect_wos_seat', { ...pageArgs, expected_origin: site.origin })
    const context = { kind: 'main', state: 'active', owner: 'fixture-owner', context_id: 'fixture-context-' + side,
      lease_id: 'fixture-lease-' + side, generation: 1 }
    const claim = { ...pageArgs, task_path: task, session: side, owner: context.owner,
      context_id: context.context_id, lease_id: context.lease_id, generation: context.generation }
    const target = side === 'front' ? frontTarget : backTarget
    claims[side] = { pageArgs, ...claim, editor_target: target }
    locks.sessions[side] = { account: side, execution_context: context }
    locks.account_locks[side] = { state: 'locked', session: side, owner: 'fixture-dev', task }
    bindings[side] = { editor_target: target, editor: permits[side],
      flags: Object.fromEntries(Object.entries({ ...claim, storage_id: runtime.storage_id, instance_id: runtime.instance_id, pid: runtime.pid })
        .map(([key, value]) => ['--' + key.replaceAll('_', '-'), String(value)])),
      ...(side === 'front' ? { assembly_target: frontTarget, assembly: frontObject } : {}) }
  }
  await Promise.all([['locks', locks], ['bindings', bindings]].map(([name, data]) =>
    writeFile(join(root, name + '.json'), JSON.stringify(data), { mode: 0o600 })))
  return claims
}

const commonDigest = answer => ({ sha256: answer.sha256, utf8_bytes: answer.utf8_bytes })
const expectedFront = { component: button.UIName, selection: button.UIName, caption: button.text,
  palette_name: '按钮', event_state: 'source_present', sha256: digest(link.script), utf8_bytes: Buffer.byteLength(link.script) }
const expectedBack = { methods: ['onCreate', 'onClose'], active_method: 'onCreate',
  sha256: digest(backendText), utf8_bytes: Buffer.byteLength(backendText), read_only: false, dirty: 'clean' }
const expectedCalls = { front: { legacy_serial: 8, legacy_batched: 3, grouped: 1 },
  back: { legacy_serial: 6, legacy_batched: 3, grouped: 1 } }

const probes = {
  front: ['#node-tree', '#node-tree [aria-selected=true]', '#fixture-button', '#palette', '.el-dialog',
    '#front-controls'],
  back: ['.model-function-list', '.model-function-list-item.active .model-function-list-item-text',
    '[role=tab][aria-selected=true]', '#worker-controls']
}
const nonEmptyLines = text => text.split('\n').map(line => line.trim()).filter(Boolean)
const hasId = (record, id) => record.controls.some(control => control.id === id)

async function legacy(call, side, claim, mode) {
  const { pageArgs, ...leased } = claim
  const frames = (await call('list_frames', pageArgs)).frames
  const owningPath = side === 'front' ? '/front-editor' : modelPath
  const [frame, ...duplicates] = frames.filter(frame => new URL(frame.url).pathname === owningPath)
  assert.ok(frame && !duplicates.length)
  const target = { ...pageArgs, frame_id: frame.id }
  const model = await call('wos_inspect_editor', { ...leased, editor: { frame_id: frame.id } })
  assert.equal(model.frame_id, frame.id)
  assert.equal(model.status, 'verified')
  let docs
  if (mode === 'legacy_serial') {
    docs = []
    for (const selector of probes[side]) docs.push((await call('inspect_page', { ...target, selector })).document)
  } else {
    const result = await call('observe_pages', { queries: probes[side].map(selector => ({
      ...target, dom: { selector, max_text: 600, max_controls: 12 }
    })) })
    assert.ok(result.pages.every(page => page.status === 'observed' && !page.truncated))
    docs = result.pages.map(page => page.document)
  }
  assert.ok(docs.every(Boolean))
  if (side === 'front') {
    const [tree, selected, caption, palette, dialog, controls] = docs
    assert.equal(palette.text.trim(), '按钮')
    assert.ok(hasId(dialog, 'SCRIPTEDITOR_COMFIRM') && hasId(controls, 'front-save') && hasId(controls, 'front-preview'))
    return { frame_id: frame.id, component: tree.text.trim(), selection: selected.text.trim(), caption: caption.text.trim(),
      palette_name: palette.text.trim(), event_state: model.utf8_bytes > 0 ? 'source_present' : 'source_empty',
      ...commonDigest(model) }
  }
  const [menu, active, tabs, controls] = docs
  assert.ok(hasId(controls, 'worker-save') && hasId(controls, 'worker-compile'))
  assert.equal(model.facts.calculation_guid_matches, true)
  return { frame_id: frame.id, methods: nonEmptyLines(menu.text), active_method: active.text.trim(), ...commonDigest(model), read_only: model.read_only,
    dirty: tabs.text.includes('未保存') ? 'dirty' : 'clean' }
}

async function grouped(call, side, claim) {
  const { pageArgs, editor_target, ...leased } = claim
  if (side === 'front') {
    const result = await call('wos_frontend_editor_inspect', {
      ...leased, assembly_target: editor_target, query: { component_guid: button.KSCGUID, event: { link_guid: link.KSCGUID } }
    })
    assert.equal(result.status, 'ready')
    assert.deepEqual(result.object, { ...frontObject, model_version: 0 })
    assert.equal(result.selection.state, 'component')
    assert.equal(result.component_state, 'verified')
    assert.equal(result.event.state, 'verified')
    assert.equal(result.event.link_guid, link.KSCGUID)
    assert.equal(result.event.source, undefined)
    assert.equal(result.available_types.state, 'visible')
    assert.equal(result.available_types.items[0].type, 'ElementButton')
    assert.equal(result.components.length, 1)
    assert.equal(result.components[0].registered, true)
    assert.equal(result.component.guid, button.KSCGUID)
    assert.deepEqual(result.controls, { save: 'blocked', preview: 'blocked' })
    assert.match(result.document, /^[0-9a-f]{64}$/)
    assert.match(result.version, /^[0-9a-f]{64}$/)
    return { frame_id: result.frame_id, component: result.components[0].name,
      selection: result.selection.component.name, caption: result.component.properties.text,
      palette_name: result.available_types.items[0].name,
      event_state: result.event.source_present ? 'source_present' : 'source_empty',
      sha256: result.event.source_sha256, utf8_bytes: result.event.source_bytes }
  }
  const result = await call('wos_backend_editor_state', { ...leased, editor_target, query: { method: 'onCreate' } })
  assert.equal(result.status, 'verified')
  assert.equal(result.method.status, 'active')
  assert.equal(result.calculation_guid, calculation)
  assert.equal(result.worker_version, '0')
  assert.equal(result.baseline_matches, true)
  assert.deepEqual(result.controls, { save: 'ready', compile: 'ready' })
  assert.equal(result.text, undefined)
  assert.match(result.document, /^[0-9a-f]{64}$/)
  assert.match(result.version, /^[0-9a-f]{64}$/)
  return { frame_id: result.frame_id, methods: result.methods.map(method => method.name), active_method: result.active_method,
    ...commonDigest(result.source), read_only: result.source.read_only, dirty: result.dirty }
}

async function verifyAccountLeaseChecks(call, root, claim) {
  for (const [before, after, expectedCalls] of [
    ['current', 'current', ['lease', 'lease']],
    ['legacy', 'legacy', ['lease', 'lock', 'lease']],
    ['other-role', 'current', ['lease']],
    ['other-account', 'current', ['lease']],
    ['malformed', 'current', ['lease']],
    ['current', 'other-lease', ['lease', 'lease']],
    ['current', 'legacy', ['lease', 'lease']]
  ]) {
    await writeFile(join(root, 'lease-test.json'), JSON.stringify({ before, after }))
    const log = join(root, 'lease-test.log')
    await writeFile(log, '')
    const inspection = grouped(call, 'front', claim)
    if (before === after) {
      const { frame_id, ...observed } = await inspection
      assert.ok(frame_id)
      assert.deepEqual(observed, expectedFront)
    } else {
      await assert.rejects(inspection, /page_assembly_authorization_required/)
    }
    assert.deepEqual(nonEmptyLines((await readFile(log, 'utf8')).trim()), expectedCalls)
  }
  console.log('PASS scoped host account binding, legacy fallback and changed identity refusal')
}

function summarize(samples) {
  const stats = field => {
    const ordered = samples.map(row => row[field]).sort((a, b) => a - b)
    const round = value => Number(value.toFixed(3))
    const mid = Math.floor(ordered.length / 2)
    return { min: round(ordered[0]), median: round(ordered.length % 2 ? ordered[mid] : (ordered[mid - 1] + ordered[mid]) / 2),
      p95: round(ordered[Math.ceil(ordered.length * .95) - 1]), max: round(ordered.at(-1)) }
  }
  return { runs: samples.length, parity_passed: samples.length, mcp_calls: stats('mcp_calls'), elapsed_ms: stats('elapsed_ms'),
    request_bytes: stats('request_bytes'), response_bytes: stats('response_bytes'),
    request_tokens: stats('request_tokens'), response_tokens: stats('response_tokens'), combined_tokens: stats('combined_tokens') }
}

async function launch(directory, site) {
  const built = await buildTestApp(directory)
  const build_sha256 = digest(await readFile(built))
  const token = randomBytes(32).toString('hex')
  const child = spawn(electron, [built], { env: { ...process.env, WOS_EDITOR_BENCH_DIR: directory,
    WOS_EDITOR_BENCH_ORIGIN: site.origin, WOS_EDITOR_BENCH_TOKEN: token }, stdio: ['ignore', 'ignore', 'pipe'] })
  child.stderr.on('data', data => {
    if (process.env.NAGI_EDITOR_BENCH_DEBUG === '1') process.stderr.write(data)
  })
  const exit = once(child, 'exit')
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return
    child.kill('SIGTERM')
    if (!await Promise.race([exit.then(() => true), delay(5000, false, { ref: false })])) {
      child.kill('SIGKILL')
      await exit
      throw Error('Benchmark Chromium failed to shut down cleanly')
    }
  }
  try {
    const ready = await Promise.race([
      waitFor(() => readFile(join(directory, 'ready.json'), 'utf8').then(JSON.parse), 'Isolated Electron harness'),
      exit.then(([code, signal]) => { throw Error('Isolated Electron harness exited: ' + (signal ?? code)) })
    ])
    assert.equal(ready.isolated, true)
    assert.equal(new URL(ready.url).hostname, '127.0.0.1')
    const client = new Client({ name: 'wos-editor-speed', version: '1.0.0' })
    await client.connect(new StreamableHTTPClientTransport(new URL(ready.url),
      { requestInit: { headers: { Authorization: 'Bearer ' + token } } }))
    return { client, stop, versions: ready.versions, build_sha256 }
  } catch (error) {
    await stop()
    throw error
  }
}

const directory = await mkdtemp(join(tmpdir(), 'nagi-editor-bench-'))
let site, app
try {
  site = await fixture()
  const { root } = await setupHost(directory, site.origin)
  app = await launch(directory, site)
  const encoding = getEncoding('o200k_base')
  const call = async (name, args, records) => {
    const request = { name, arguments: args }
    const response = await app.client.callTool(request)
    const responseText = response.content[0].text
    if (records) records.push({ name, request, responseText })
    const parsed = JSON.parse(responseText)
    if (response.isError) throw Error(name + ': ' + (parsed.code ?? 'invalid tool reply'))
    return parsed
  }
  const toolNames = new Set((await app.client.listTools()).tools.map(tool => tool.name))
  if (!smoke) for (const name of ['wos_frontend_editor_inspect', 'wos_backend_editor_state']) {
    assert.ok(toolNames.has(name), 'Current build does not register ' + name)
  }
  const claims = await setupClaims(call, site, root)
  if (leaseSmoke) await verifyAccountLeaseChecks(call, root, claims.front)
  const modes = smoke ? ['legacy_serial', 'legacy_batched'] : ['legacy_serial', 'legacy_batched', 'grouped']
  const samples = { front: [], back: [] }
  for (const side of leaseSmoke ? [] : ['front', 'back']) {
    const expected = side === 'front' ? expectedFront : expectedBack
    let owningFrame
    const measure = async (mode, index, timed) => {
      const records = []
      const run = (name, args) => call(name, args, timed ? records : undefined)
      const start = performance.now()
      const outcome = mode === 'grouped' ? await grouped(run, side, claims[side]) : await legacy(run, side, claims[side], mode)
      const elapsed_ms = performance.now() - start
      const { frame_id, ...outcomeFields } = outcome
      owningFrame ??= frame_id
      assert.equal(frame_id, owningFrame)
      assert.deepEqual(outcomeFields, expected)
      if (!timed) return
      assert.equal(records.length, expectedCalls[side][mode])
      const count = (list, fn) => list.reduce((total, row) => total + fn(row), 0)
      const requests = records.map(row => JSON.stringify(row.request))
      const replies = records.map(row => row.responseText)
      const request_tokens = count(requests, text => encoding.encode(text).length)
      const response_tokens = count(replies, text => encoding.encode(text).length)
      samples[side].push({ mode, run: index + 1, elapsed_ms: Number(elapsed_ms.toFixed(6)),
        mcp_calls: records.length, tools: records.map(row => row.name),
        request_bytes: count(requests, text => Buffer.byteLength(text)), response_bytes: count(replies, text => Buffer.byteLength(text)),
        request_tokens, response_tokens, combined_tokens: request_tokens + response_tokens })
    }
    await waitFor(() => measure('legacy_serial', 0, false).then(() => true), side + ' legacy model')
    if (!smoke) await measure('grouped', 0, false)
    for (let index = 0; index < (smoke ? 1 : warmups + runs); index++) {
      for (let offset = 0; offset < modes.length; offset++) {
        const mode = modes[(index + offset) % modes.length]
        await measure(mode, index - warmups, index >= warmups)
      }
    }
    console.log('PASS', side, smoke ? 'legacy fixture smoke' : 'same-frame field parity')
  }
  assert.equal(site.writes(), 0)
  if (!smoke && !leaseSmoke) {
    const results = { status: 'passed', measured_at: new Date().toISOString(), build_sha256: app.build_sha256,
      environment: { system: platform(), arch: arch(), release: release(), cpu: cpus()[0]?.model,
        electron: app.versions.electron, chromium: app.versions.chrome, node_client: process.versions.node },
      design: {
        fixture: 'Separate local Electron test app with production Slots, Page, MCP registration, and editor handlers; native Ace and Monaco with loopback fixtures and a deterministic mock WOS authorization host.',
        order: 'Same WOS slot and editor frame per engine. Round-robin rotation of the three modes. No frame ID or tool result is carried between workflows.',
        legacy_serial: 'list_frames, authorized wos_inspect_editor, then separate selector reads through inspect_page.',
        legacy_batched: 'list_frames, authorized wos_inspect_editor, then the same selector reads through one observe_pages call.',
        grouped: 'One state read using the new editor-specific native MCP tool.',
        latency: 'Client wall-clock around complete tool flows via authenticated loopback Streamable HTTP. Excludes fixture startup/setup, readiness reads, warmups, parity assertions after normalization, and token counting.',
        tokens: 'o200k_base estimates across JSON tool names/arguments and returned text. Excludes protocol framing, tool definitions, model prompts/thinking, and agent/browser plugin overhead.',
        correctness: 'Full equality of the listed normalized values and verified same-frame ID on every measured run. Grouped-only checks verify object identity, native registration, revision metadata, and no raw source returned.',
        limitation: 'Single local fixture per engine with visible canned controls. Legacy control readiness is inferred from the displayed controls and modal rather than equivalent native authorization checks. No workflow stdio bridge, installed Nagi, CI run, live WOS or Codex model is measured.',
        warmups_per_mode: warmups, measured_per_mode: runs, unexpected_fixture_writes: site.writes()
      }, expected_invariants: { front: expectedFront, back: expectedBack },
      summary: Object.fromEntries(Object.entries(samples).map(([side, rows]) =>
        [side, Object.fromEntries(modes.map(mode => [mode, summarize(rows.filter(row => row.mode === mode))]))])),
      samples }
    await mkdir(dirname(output), { recursive: true })
    await writeFile(output, JSON.stringify(results, null, 2) + '\n')
    console.log(JSON.stringify(results.summary, null, 2))
  }
} finally {
  try {
    await app?.client.close()
  } finally {
    try { await app?.stop() }
    finally {
      site?.close()
      await rm(directory, { recursive: true, force: true })
    }
  }
}
