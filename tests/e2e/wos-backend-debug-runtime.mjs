import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import electron from 'electron'
import { rolldown } from 'rolldown'

const root = fileURLToPath(new URL('../../', import.meta.url))
const directory = await mkdtemp(join(tmpdir(), 'nagi-debug-runtime-'))
const appGuid = 'bf000000-0000-4000-8000-000000000001'
const spaceGuid = 'bf000000-0000-4000-8000-000000000002'
const scope = { app_object: 'INagiWorkOrderAB_Test_A_Debug_bf000000', calculation_guid: appGuid,
  model_version: '0', space_time_guid: spaceGuid }
const authority = { calculation_guid: appGuid, worker_version: '0', frame_id: 'synthetic-worker',
  sandbox_guid: spaceGuid, sandbox_name: 'FixtureSpace', sandbox_id: '72', sandbox_project: 'FixtureProject',
  sandbox_project_id: '71', app_instance: scope.app_object, pause_line: 49, cases: {} }

const worker = `<!doctype html><meta charset="utf-8">
<style>
body { font: 16px sans-serif; margin: 0; }
.model-function-list-item { position: absolute; top: 20px; left: 20px; }
.el-dialog { border: 1px solid #666; background: white; padding: 18px; position: absolute; width: 460px; }
#config { top: 210px; left: 430px; } #access { top: 190px; left: 400px; z-index: 2; }
#config label,#access label { display: block; margin: 12px; } button { padding: 6px 12px; }
.code-editor-body { margin-top: 100px; } .monaco-editor { height: 250px; }
</style>
<div id="app" class="root">
<div class="model-function-list-item active"><span class="model-function-list-item-text">onCreate</span></div>
<div class="code-editor-body"><div class="monaco-editor">Fixture</div></div>
<div class="el-overlay-dialog" role="dialog" aria-modal="true" aria-hidden="true" aria-label="调试配置"><div id="config" class="el-dialog">
 <div class="el-dialog__title">调试配置</div>
 <label class="el-input--suffix">运行时空配置<input type="text" readonly></label>
 <label>APP实例名称<input type="text" placeholder="不填默认为模型名称" value="${scope.app_object}"></label>
 <button id="dialog-cancel" onclick="this.closest('[role=dialog]').remove()">取消</button>
 <button id="dialog-confirm">确定</button>
</div></div>
<div class="el-overlay-dialog" role="dialog" aria-modal="true" aria-label="访问信息"><div id="access" class="el-dialog">
 <div class="el-dialog__title">访问信息</div>
 <div class="el-tabs el-tabs--card user-tabs"><div class="el-tabs__header" role="tablist">
 <div role="tab" class="el-tabs__item is-active" aria-selected="true">本云</div>
 <div role="tab" class="el-tabs__item" aria-selected="false">其他云</div></div></div>
 <div class="el-tabs child-tabs"><div class="el-tabs__header" role="tablist">
 <div role="tab" class="el-tabs__item is-active" aria-selected="true">业务</div>
 <div role="tab" class="el-tabs__item" aria-selected="false">运维</div></div></div>
 <label>用户名:<input type="text"></label><label>密码:<input type="password"></label>
 <footer class="el-dialog__footer"><button onclick="this.closest('[role=dialog]').remove()">取消</button><button>确定</button></footer>
</div></div>
</div>
<script>
const form = { appName: ${JSON.stringify(scope.app_object)}, accessConfig: '', userList: [] }
const native = { type: { __name: 'CloudSelectWin' }, props: { appName: '', spaceTimeList: [], userList: [] },
  subTree: { children: [{ component: { props: { model: form } } }] } }
const appRoot = document.querySelector('#app')
appRoot.__vue_app__ = true
appRoot._vnode = { component: native }
</script>`
const runtime = `<!doctype html><meta charset="utf-8">
<div id="root"><div id="objects" style="min-height:90px"></div></div>
<script>
const root = document.querySelector('#root'), objects = document.querySelector('#objects')
root.__vue_app__ = true
window.refreshFixture = rows => {
 const input = document.createElement('input')
 input.type = 'text'
 const pager = document.createElement('div')
 pager.textContent = '1'
 objects.replaceChildren(input, pager)
 const children = rows.map(data => {
  const card = document.createElement('article')
  card.textContent = data.name
  card.style.cssText = 'width:260px;height:70px;display:block;margin:14px'
  objects.append(card)
  return { component: { type: { __name: 'DataItem' }, props: { data, isLoading: false }, vnode: { el: card } } }
 })
 children.push({ component: { type: { name: 'ElPagination' }, props: {total:rows.length}, vnode: {el:pager} } })
 root._vnode = { component: { type: { __name: 'AppView' }, vnode: { el: objects },
   props: { cloudid: 1, spacetime: { guid: ${JSON.stringify(spaceGuid)}, areaid: 0 } },
   subTree: { children } } }
}
</script>`
const server = createServer((request, response) => {
  response.setHeader('content-type', 'text/html; charset=utf-8')
  if (request.url?.startsWith('/worker-space/index.html')) response.end(worker)
  else if (request.url === '/runtime-fixture') response.end(runtime)
  else { response.statusCode = 404; response.end() }
})
let child
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  const entry = join(directory, 'main.mjs')
  const bundlePath = join(directory, 'fixture.cjs')
  const output = join(directory, 'result.json')
  await writeFile(entry, `
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { app, BrowserWindow } from 'electron';
import { nativeDebugProbe } from ${JSON.stringify(join(root, 'src/sites/wos-backend-debug.ts'))};
import { runtimeSnapshot } from ${JSON.stringify(join(root, 'src/sites/wos-workorder-runtime.ts'))};
app.setPath('userData', ${JSON.stringify(directory)});
app.setPath('sessionData', ${JSON.stringify(directory)});
app.setName('NagiWorkOrderDebugFixture'); app.dock?.hide();
const scope = ${JSON.stringify(scope)}, authority = ${JSON.stringify(authority)}, origin = ${JSON.stringify(origin)};
async function exercise() {
 await app.whenReady();
 const window = new BrowserWindow({show:false,width:1280,height:900});
 const page = window.webContents;
 const run = js => page.executeJavaScript(js);
 const checks = [];
 await window.loadURL(origin + '/worker-space/index.html?version=0&guid=' + authority.calculation_guid);
 const observe = (write) => run(nativeDebugProbe(origin, authority, 'fixture-user', false, write));
 const initial = await observe();
 assert.equal(initial.dialog, 'access');
 assert.equal(initial.cloudBusiness, true);
 assert.equal(initial.userMissing, true);
 assert.ok(initial.points.cancel);
 const filled = await observe({field:'credentials',password:'fixture-password'});
 assert.equal(filled.fieldSet, true);
 assert.equal(await run("document.querySelector('#access input[type=text]').value === 'fixture-user'"), true);
 assert.equal(JSON.stringify(filled).includes('fixture-password'), false);
 checks.push('live-shape-cloud-tab-and-business-tab');
 await run("const extra = document.createElement('div');extra.id='unrelated';extra.setAttribute('role','alertdialog');extra.textContent='unrelated modal';document.body.append(extra)");
 const blocked = await observe({field:'credentials',password:'unrelated-dialog-password'});
 assert.equal(blocked.blocked, true);
 assert.equal(blocked.fieldSet, false);
 await run("document.querySelector('#unrelated').remove()");
 checks.push('owned-aria-modal-ancestor-accepted-unrelated-dialog-rejected');

 await run("document.querySelector('#access .child-tabs .el-tabs__item.is-active').classList.remove('is-active');document.querySelector('#access .child-tabs [role=tab]').setAttribute('aria-selected','false')");
 const wrongRole = await observe({field:'credentials',password:'wrong-role-password'});
 assert.equal(wrongRole.cloudBusiness, false);
 assert.equal(wrongRole.fieldSet, false);
 assert.equal(await run("document.querySelector('#access input[type=password]').value === 'fixture-password'"), true);
 checks.push('wrong-role-does-not-receive-credentials');
 await run("const alert = document.createElement('div');alert.setAttribute('role','alert');alert.textContent='会话失效';document.body.append(alert)");
 const expired = await observe({field:'credentials',password:'expired-session-password'});
 assert.equal(expired.blocked, true);
 assert.equal(expired.fieldSet, false);
 checks.push('expired-session-rejected');
 const cancel = await observe();
 assert.ok(cancel.points.cancel);
 await run("document.querySelector('#access footer button').click();document.querySelector('#config').closest('[role=dialog]').removeAttribute('aria-hidden')");
 assert.equal((await observe()).dialog, 'config');
 await run("document.querySelector('[role=alert]').remove()");
 const readyUsers = JSON.stringify([{username:'fixture-user',usertype:2}]);
 await run('form.userList = ' + readyUsers + '; native.props.userList = ' + readyUsers);
 const picker = '<div id="space" class="el-dialog" style="top:80px;left:40px;z-index:5"><h2 class="el-dialog__title">时空选择</h2>' +
   '<div class="space-select-container"><div class="el-tree-node is-expanded"><div class="el-tree-node__content"><span class="tree-node">FixtureProject</span></div>' +
   '<div class="el-tree-node__children"><div class="el-tree-node is-current" data-key="' + authority.sandbox_guid +
   '"><div class="el-tree-node__content"><span class="tree-node">FixtureSpace</span></div></div></div></div></div><button>确定</button><button>取消</button></div>';
 await run('document.body.insertAdjacentHTML("beforeend", ' + JSON.stringify(picker) + ')');
 const tree = await observe();
 assert.equal(tree.selectedSpace, true);
 assert.ok(tree.points.confirm);
 await run("const list = document.querySelector('#space .space-select-container'); list.style.cssText='height:70px;overflow:auto';list.insertAdjacentHTML('afterbegin','<div style=height:350px></div>')");
 assert.equal((await observe()).points.space, undefined);
 assert.equal(await run("document.querySelector('#space .space-select-container').scrollTop"), 0);
 assert.ok((await observe({field:'reveal-space-node'})).points.space);
 assert.ok(await run("document.querySelector('#space .space-select-container').scrollTop > 0"));
 checks.push('scoped-tree-reveal-reaches-offscreen-leaf-without-clicking');
 await run("document.querySelector('#space [data-key]').dataset.key = 'wrong-device-guid'");
 assert.equal((await observe()).selectedSpace, false);
 checks.push('native-tree-leaf-guid-required');
 await run("document.querySelector('#space').remove()");
 const initialize = 'native.props.appName = ' + JSON.stringify(authority.app_instance) +
   '; document.querySelector("#config .el-input--suffix input").value = ' + JSON.stringify(authority.sandbox_name) + ';';
 const savedSpace = [{guid:authority.sandbox_guid,id:authority.sandbox_id,name:authority.sandbox_name}];
 await run(initialize + 'native.props.spaceTimeList = ' + JSON.stringify(savedSpace));
 assert.equal((await observe()).configuration, true);
 await run("native.props.spaceTimeList[0].guid = 'wrong-but-same-visible-name'");
 assert.equal((await observe()).configuration, false);
 checks.push('native-cold-read-rejects-wrong-guid-even-with-same-visible-name');
 await run("document.querySelector('#dialog-cancel').click()");
 assert.equal((await observe()).dialog, null);
 checks.push('owned-access-and-config-cancel-in-order');
 await window.loadURL(origin + '/runtime-fixture');
 const live = { guid: 'bf000000-0000-4000-8000-000000000003', id:'123', name:scope.app_object,
   modelVersion:0, modelguid:scope.calculation_guid, spaceTimeGUID:scope.space_time_guid, runstatus:2, runStatus:2, objtype:21001 };
 const probe = runtimeSnapshot(origin, scope);
 async function show(rows) {
   await run('window.refreshFixture(' + JSON.stringify(rows) + ')');
   return run(probe);
 }
 assert.equal(await show([]), null);
 checks.push('absent-runtime-no-binding');
 assert.deepEqual(await show([live,{...live,id:'124'}]), {ambiguity:true});
 checks.push('same-name-duplicate-refused');
 assert.equal(await show([{...live,modelVersion:1}]), null);
 assert.equal(await show([{...live,runstatus:1,runStatus:1}]), null);
 assert.equal(await show([{...live,spaceTimeGUID:live.guid}]), null);
 checks.push('stale-build-stopped-and-wrong-space-refused');
 const precheck = runtimeSnapshot(origin, scope, 'precheck');
 await show([]);
 assert.equal((await run(precheck)).row.status, 'runtime-name-clear');
 await show([{...live,modelVersion:99,runstatus:1,runStatus:1}]);
 assert.equal((await run(precheck)).row.status, 'runtime-name-conflict');
 await show([]);
 await run("document.querySelector('#objects input').value = 'another-filter'");
 assert.equal(await run(precheck), null);
 checks.push('precheck-blocks-existing-name-and-filtered-inventory');
 const observed = await show([live]);
 assert.equal(observed.row.runtime_guid, live.guid);
 assert.equal(observed.row.cloud_id, 1);
 assert.equal(observed.row.area_id, 0);
 checks.push('unique-running-scoped-app-projected');
 await writeFile(${JSON.stringify(output)}, JSON.stringify({checks,isolated:app.getPath('userData')===${JSON.stringify(directory)} && !window.isVisible()}));
 window.destroy();
 app.exit(0);
}
exercise().catch(error => { console.error(error); app.exit(1); });
`)
  const bundle = await rolldown({ input: entry, platform: 'node', external: /^(?:electron$|node:)/ })
  try { await bundle.write({ file: bundlePath, format: 'cjs' }) }
  finally { await bundle.close() }
  child = spawn(electron, [bundlePath], { stdio: ['ignore', 'ignore', 'inherit'] })
  const timer = setTimeout(() => child.kill('SIGTERM'), 20_000)
  try {
    const [code] = await once(child, 'exit')
    assert.equal(code, 0)
  } finally { clearTimeout(timer) }
  const result = JSON.parse(await readFile(output, 'utf8'))
  assert.equal(result.isolated, true)
  assert.equal(result.checks.length, 13)
  console.log(JSON.stringify(result))
} finally {
  if (child && child.exitCode === null) child.kill('SIGTERM')
  server.close()
  await rm(directory, { recursive: true, force: true })
}
