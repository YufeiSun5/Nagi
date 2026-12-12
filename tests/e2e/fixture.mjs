import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { WebSocketServer } from 'ws'
import { componentAssets, componentPage } from './page-state-fixture.mjs'

const root = (account = '') => `<!doctype html>
<title>Nagi test desk</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="nagi-verified-account" content="${account}">
<style>
body { padding: 24px; margin: 0; min-height: 2900px; font: 20px system-ui; background: ${account === 'B' ? '#172f61' : '#e4efe0'}; color: ${account === 'B' ? 'white' : '#132416'} }
button, input { font: inherit; margin: 4px; padding: 7px; }
#controls { position: sticky; top: 10px; }
dialog { position: fixed; top: 60px; left: 90px; margin: 0; padding: 15px; }
</style>
<div id="controls">
<nav aria-label="breadcrumb"><span id="wos-group">孙宇飞</span><span id="wos-other-group">孙宇飞组</span></nav>
<p id="account">Account: ${account || 'signed out'}</p>
<input id="login" aria-label="Account name">
<button id="sign-in">Sign in</button><button id="sign-out">Sign out</button>
<input id="draft" aria-label="Draft">
<button id="modal">Open modal</button>
<button id="increment">Increment</button> <output id="count">0</output>
<button id="preview">Preview</button><a id="preview-link" href="/preview?link=1" target="_blank">Preview link</a>
<button id="ws">WebSocket</button><button id="signaled-failure">Throw</button>
<button id="open-model">Open model</button><button id="close-model">Close model</button>
<output id="storage"></output><div id="editor-root"></div>
<button id="delay">Delayed request</button><button id="paint-frame">Paint</button>
</div>
<dialog id="dialog"><input id="operator" aria-label="Operator note"><button id="dismiss">Done</button></dialog>
<script>
window.memoryMarker = crypto.randomUUID()
window.realInputs = 0
document.addEventListener('input', e => { if (e.isTrusted) window.realInputs++ })
const el = (id) => document.getElementById(id)
el('sign-in').onclick = async () => {
  const account = el('login').value
  const response = await fetch('/login', {method:'POST', body: account})
  if (!response.ok) return
  localStorage.setItem('account', account)
  document.cookie = 'display_account=' + account + '; Max-Age=3600; Path=/'
  await new Promise((resolve, reject) => {
    const request = indexedDB.open('fixture', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('settings')
    request.onerror = reject
    request.onsuccess = () => {
      const transaction = request.result.transaction('settings', 'readwrite')
      transaction.objectStore('settings').put(account, 'account')
      transaction.oncomplete = () => { request.result.close(); resolve() }
      transaction.onerror = reject
    }
  })
  const cache = await caches.open('fixture')
  await cache.put('/local-account', new Response(account))
  location.reload()
}
el('sign-out').onclick = async () => {
  await fetch('/logout', {method:'POST'})
  localStorage.clear()
  document.cookie = 'display_account=; Max-Age=0; Path=/'
  await caches.delete('fixture')
  indexedDB.deleteDatabase('fixture')
  location.reload()
}
el('modal').onclick = () => el('dialog').showModal()
el('dismiss').onclick = () => el('dialog').close()
el('increment').onclick = () => { el('count').value = Number(el('count').value) + 1 }
el('preview').onclick = () => window.open('/preview', '_blank')
el('paint-frame').onclick = () => { document.body.style.background = '#d35428' }
el('delay').onclick = () => { fetch('/delayed').then(r => r.text()).then(s => console.info('delayed-' + s)) }
el('open-model').onclick = () => {
  if (!el('editor-root').children.length) el('editor-root').innerHTML = '<iframe title="Host" src="/editor-host" width="1000" height="510"></iframe>'
}
el('close-model').onclick = () => el('editor-root').replaceChildren()
el('ws').onclick = () => {
  const socket = new WebSocket(location.origin.replace('http', 'ws') + '/ws')
  socket.onopen = () => socket.send('测试请求')
  socket.onmessage = () => socket.close()
}
el('signaled-failure').onclick = () => { throw new Error('fixture exception') }
async function readStorage() {
  const stored = localStorage.getItem('account') || ''
  const indexed = await new Promise(resolve => {
    const request = indexedDB.open('fixture', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('settings')
    request.onerror = () => resolve('')
    request.onsuccess = () => {
      const query = request.result.transaction('settings').objectStore('settings').get('account')
      query.onsuccess = () => { resolve(query.result || ''); request.result.close() }
    }
  })
  const cached = await caches.match('/local-account')
  await navigator.serviceWorker.register('/worker.js')
  await navigator.serviceWorker.ready
  for (let index = 0; !navigator.serviceWorker.controller && index < 30; index++) {
    await new Promise(resolve => setTimeout(resolve, 30))
  }
  const worker = navigator.serviceWorker.controller ? await fetch('/worker-account').then(r => r.text()) : 'none'
  el('storage').textContent = [document.cookie, stored, indexed, cached ? await cached.text() : '', worker].join('|')
}
readStorage().catch(console.error)
window.onload = () => { console.info('fixture-account-' + (document.querySelector('meta').content || 'ready')); fetch('/ready'); fetch('/observe-fixture') }
</script>`

const editorHtml = (text, workerSpace = false) => `<!doctype html><title>Monaco test</title>
<meta charset="utf-8">
${workerSpace ? '<p class="model-function-list-item active"><span class="model-function-list-item-text">onCreate</span></p>' :
    '<span id="active-function">fixture-function</span>'}
<span hidden>fixture-function</span>
<button id="save-model">Save source</button>
<div class="monaco-editor-view">
  ${workerSpace ? '<button class="wos-editor-save" title="保存">持久保存</button><div role="tab" aria-selected="true">onCreate<span class="tab-un-save" hidden>未保存</span></div>' : ''}
  <div class="code-editor-body"><div id="live-model" style="height:220px;width:720px"></div>
    ${workerSpace ? '<div class="monaco-editor" style="width:100px;height:20px">辅助浮层</div>' : ''}</div>
</div>
<div id="old-model" hidden></div>
<script>window.initialSource = ${JSON.stringify(text).replaceAll('<', '\u003c')};</script>
<script src="/vs/loader.js"></script>
<script>
require.config({paths:{vs:'/vs'}})
require(['vs/editor/editor.main'], () => import('/${workerSpace ? 'worker-space/' : ''}CodeEditor-fixture.js').then(({e}) => e.mount()))
</script>
${workerSpace ? '' : '<script type="module" src="/CodeEditor-fixture.js"></script>'}`

const moduleScript = `
const editorMap = new Map()
export const e = { editorMap, mount() {
  const source = monaco.editor.createModel(window.initialSource, 'plaintext',
    location.pathname === '/worker-space/index.html' ? undefined : monaco.Uri.parse('inmemory://nagi/fixture-function'))
  const old = monaco.editor.createModel('旧编辑器', 'plaintext', monaco.Uri.parse('inmemory://nagi/stale/fixture-function'))
  editorMap.set(monaco.editor.create(document.querySelector('#old-model'), {model:old}), {functionList: []})
  editorMap.set(monaco.editor.create(document.querySelector('#live-model'), {model:source}), {functionList: []})
  const workerSave = document.querySelector('.wos-editor-save')
  if(workerSave){
    let saved = source.getValue()
    const dirty = document.querySelector('.tab-un-save')
    source.onDidChangeContent(()=>dirty.hidden=source.getValue()===saved)
    workerSave.addEventListener('click',async event=>{
      if(!event.isTrusted)return
      const text = source.getValue()
      const response = await fetch('/worker-save',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({guid:new URL(location.href).searchParams.get('guid'),text})})
      if(response.ok){saved=text;dirty.hidden=true}
    })
  }
  document.querySelector('#save-model').addEventListener('click', async () => {
    const response = await fetch('/save', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({object_id:'fixture-function', text:source.getValue()})
    })
    console.info('save-receipt', await response.json())
  })
}}
`

const worker = `self.addEventListener('install', event => event.waitUntil(self.skipWaiting()))
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()))
self.addEventListener('fetch', event => {
  if (new URL(event.request.url).pathname === '/worker-account') {
    event.respondWith(caches.match('/local-account').then(result => result || new Response('signed out')))
  }
})`

export async function startFixture() {
  const downloads = new Map()
  const sources = new Map()
  const saves = new Map()
  const requests = new Map()
  const stateWrites = new Map()
  const workerSaves = { count: 0, source: '' }
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1')
    const account = request.headers.cookie?.match(/(?:^|; )fixture_account=(A|B)(?:;|$)/)?.[1] ?? ''
    const send = (text, code = 200, type = 'text/plain') => {
      response.writeHead(code, { 'Content-Type': type })
      response.end(text)
    }
    if (downloads.has(url.pathname)) {
      response.setHeader('Content-Disposition', `attachment; filename="${url.pathname.split('/').at(-1)}"`)
      return send(downloads.get(url.pathname), 200, 'application/zip')
    }
    if (Object.hasOwn(componentAssets, url.pathname)) {
      const [path, type] = componentAssets[url.pathname]
      return send(await readFile(resolve('node_modules', path)), 200, type)
    }
    if (/^\/vs\/[A-Za-z0-9_./-]+$/.test(url.pathname) && !url.pathname.includes('..')) {
      const file = resolve('node_modules/monaco-editor/min', '.' + url.pathname)
      const data = await readFile(file).catch(() => null)
      if (!data) return send('missing asset', 404)
      return send(data, 200, file.endsWith('.css') ? 'text/css' : file.endsWith('.ttf') ? 'font/ttf' : 'text/javascript')
    }
    switch (url.pathname) {
      case '/fixed-capture':
        return send(`<!doctype html><meta charset="utf-8"><title>Fixed capture fixture</title>
          <style>body{height:3000px;background:#171717} #state{position:fixed;top:0;left:0;color:white}
          #corner{position:fixed;bottom:0;right:0;width:64px;height:64px;background:#22cc44}</style>
          <output id="state"></output><div id="corner"></div>
          <script>
          const state = document.querySelector('#state')
          let armed = false, changes = 0
          function read() {
            const expected = innerWidth === 1600 && innerHeight === 1000 && scrollY === 480
            if (armed && !expected) changes++
            if (expected) armed = true
            state.textContent = [innerWidth, innerHeight, scrollY, changes].join(',')
          }
          addEventListener('resize', read)
          addEventListener('scroll', read)
          scrollTo(0, 480)
          read()
          </script>`, 200, 'text/html')
      case '/tab-paint-a':
      case '/tab-paint-b': {
        const first = url.pathname.endsWith('-a')
        return send(`<!doctype html><title>Tab ${first ? 'A' : 'B'}</title>
          <style>body{background:${first ? '#547896' : '#91643d'}} section{position:fixed;bottom:12px}</style>
          <section><a target="_blank" href="/tab-paint-b">Open B</a>
          <button onclick="setTimeout(() => document.querySelector('output').textContent='finished',2500)">Run</button>
          <output>idle</output></section>`, 200, 'text/html')
      }
      case '/state-frame-host':
        return send(`<!doctype html><meta charset="utf-8"><button id="replace-frame">Replace frame</button>
          <iframe id="dynamic" src="/state-frame-child?generation=1" width="600" height="240"></iframe>
          <script>document.querySelector('#replace-frame').onclick=()=>{
            const frame=document.createElement('iframe'); frame.id='dynamic'; frame.width=600; frame.height=240;
            frame.src='/state-frame-child?generation=2'; document.querySelector('#dynamic').replaceWith(frame)
          }</script>`, 200, 'text/html')
      case '/state-frame-child':
        return send('<!doctype html><meta charset="utf-8"><button>Frame control</button>', 200, 'text/html')
      case '/state-component':
        return send(componentPage(url.searchParams.get('kind')), 200, 'text/html; charset=utf-8')
      case '/state-save': {
        const chunks = []
        for await (const chunk of request) chunks.push(chunk)
        const { name, qty } = JSON.parse(Buffer.concat(chunks))
        if (!/^Record \d\d$/.test(name) || !Number.isInteger(qty) || qty < 1) return send('invalid', 400)
        stateWrites.set(name, { qty, count: (stateWrites.get(name)?.count ?? 0) + 1 })
        return send('ok')
      }
      case '/row-target-host':
        return send(`<!doctype html><meta charset="utf-8">
          <button id="block" onclick="document.querySelector('#cover').hidden = false">Block frame</button>
          <div style="position:relative;width:660px;height:470px">
            <iframe title="row target" src="/row-target" width="650" height="460"></iframe>
            <div id="cover" hidden style="position:absolute;inset:0;background:#fff8"></div>
          </div>`, 200, 'text/html; charset=utf-8')
      case '/row-target':
        return send(`<!doctype html><meta charset="utf-8">
          <output id="result">待编辑</output>
          <section id="systems" aria-label="系统">
            <article><div><strong class="system-title">建模</strong></div><button onclick="document.querySelector('#system-result').value='建模'">进入</button></article>
            <article><div><strong class="system-title">组态</strong></div><button onclick="document.querySelector('#system-result').value='组态'">进入</button></article>
            <article><div><strong class="system-title">歧义系统</strong></div><button>进入</button><button>进入</button></article>
          </section><output id="system-result">未进入</output>
          <input id="new-name" class="visible-guard" value="fixture-name">
          <input id="second-name" class="visible-guard" value="fixture-name">
          <input id="secret-name" type="password" value="fixture-name">
          <input id="hidden-name" value="fixture-name" hidden>
          <button id="guard-submit">创建</button><output id="guard-result">未创建</output>
          <div class="entry"><span class="name">测试模型 01</span><button data-item="01">编辑</button></div>
          <div class="entry"><span class="name">测试模型 010</span><button data-item="010">编辑</button></div>
          <div class="entry" hidden><span class="name">测试模型 01</span><button data-item="hidden">编辑</button></div>
          <div class="entry"><span class="name">重复模型</span><button data-item="dup">编辑</button></div>
          <div class="entry"><span class="name">重复模型</span></div>
          <div class="entry"><span class="name">双按钮</span><button data-item="two">编辑</button><button data-item="two">编辑</button></div>
          <div class="entry"><span class="name">父行</span>
            <div class="entry"><span class="name">子行</span><button data-item="child">编辑</button></div>
          </div>
          <div id="scroller" style="height:90px;overflow:auto">
            <div style="height:250px"></div>
            <div class="entry" id="virtual"><span class="name">可滚动模型</span><button data-item="virtual">编辑</button></div>
          </div>
          <output id="recycled">未换行</output>
          <script>
            const scroller = document.querySelector('#scroller')
            document.querySelector('#guard-submit').onclick = event => {
              document.querySelector('#guard-result').value = event.isTrusted ? '可信创建' : '模拟创建'
            }
            scroller.addEventListener('scroll', () => {
              document.querySelector('#virtual .name').textContent = '回收后的记录'
              document.querySelector('#recycled').value = '已换行'
            })
            for (const button of document.querySelectorAll('button[data-item]')) {
              button.addEventListener('click', event => {
                document.querySelector('#result').value = (event.isTrusted ? '可信 ' : '模拟 ') + button.dataset.item
              })
            }
          </script>`, 200, 'text/html; charset=utf-8')
      case '/cold-input':
        return send(`<!doctype html><title>Cold input fixture</title>
          <button id="increment">Increment</button><output id="count">0</output><input id="draft"><output id="typed"></output>
          <script>document.querySelector('#draft').addEventListener('input', event => {
            if (event.isTrusted) document.querySelector('#typed').value = event.target.value
          });
          document.querySelector('#increment').addEventListener('click', event => {
            if (event.isTrusted) document.querySelector('#count').value++
          })</script>`, 200, 'text/html')
      case '/security-pool-fixture':
        return send(`<!doctype html><meta charset="utf-8"><title>WOS security read fixture</title>
          <button id="unified">统一登录</button><button id="open-security">安全管理</button>
          <script>
            location.hash = '/main'
            const mode = new URLSearchParams(location.search).get('mode')
            if (mode !== 'business') sessionStorage.setItem('username', 'PRIVATE_USER_A')
            let authorized = false
            function openPanel() {
              document.querySelector('#unified').hidden = true
              document.body.insertAdjacentHTML('beforeend', '<section id="unified-panel" class="cloud-mng-container"><h1>统一登录</h1>'
                + '<section class="login-item"><div class="el-form-item"><label>业务:</label><input type="text" value="PRIVATE_USER_A" disabled></div><input type="password" test-id="cloud-password-2" disabled><button>退出</button></section>'
                + '<section id="role-security" class="login-item"><div class="el-form-item"><label>安全:</label><input type="text"></div><div test-id="cloud-password-5"><input type="password"></div><button id="role-submit">登录</button></section>'
                + '<div class="tools"><button class="is-link" aria-label="关闭窗口"></button></div></section>')
              document.querySelector('.tools button').onclick = () => { document.querySelector('#unified-panel').remove(); document.querySelector('#unified').hidden = false }
              document.querySelector('#role-submit').onclick = event => {
                const user = document.querySelector('#role-security input[type=text]')
                const password = document.querySelector('#role-security input[type=password]')
                if (user.value !== 'PRIVATE_SECURITY_ROLE' || password.value !== 'PRIVATE_SECURITY_PASS') return
                user.disabled = true
                password.disabled = true
                event.currentTarget.innerText = '退出'
                if (mode === 'challenge') {
                  document.querySelector('#role-security').insertAdjacentHTML('beforeend', '<span>请输入验证码</span><button>输入校验码</button>')
                  return
                }
                authorized = true
              }
            }
            document.querySelector('#unified').onclick = openPanel
            if (mode === 'business') openPanel()
            document.querySelector('#open-security').onclick = () => {
              if (authorized && !document.querySelector('iframe')) document.body.insertAdjacentHTML('beforeend',
                '<iframe title="授权安全用户只读" src="/system-frame/index.html#/security" width="900" height="500"></iframe>')
            }
          </script>`, 200, 'text/html')
      case '/system-frame/index.html':
        if (url.searchParams.has('type') && url.searchParams.get('type') !== 'security') return send('Not security', 404, 'text/plain')
        return send(`<!doctype html><meta charset="utf-8"><button id="users">用户管理</button>
          <div class="el-button-group" hidden><button id="ordinary" class="el-button">普通用户</button><button id="functional" class="el-button el-button--primary">功能单元用户</button></div>
          <div id="list" hidden>
            <input class="el-input__inner" placeholder="请输入搜索内容"><input class="el-input__inner" placeholder="请选择" readonly>
            <div class="el-table"><table><thead><tr><th>名称</th><th>密码失效期</th><th>操作</th></tr></thead><tbody>
              <tr><td>孙宇飞01</td><td>2001-02-03 04:05:06</td><td><button>重置密码</button></td></tr>
              <tr><td>孙宇飞02</td><td>2099/02/03 04:05:06</td><td><button>重置密码</button></td></tr>
            </tbody></table></div><p class="el-pagination__total">共 2 条</p>
          </div>
          <script>
            document.querySelector('#users').onclick = () => document.querySelector('.el-button-group').hidden = false
            document.querySelector('#ordinary').onclick = () => {
              document.querySelector('#ordinary').classList.add('el-button--primary')
              document.querySelector('#functional').classList.remove('el-button--primary')
              document.querySelector('#list').hidden = false
            }
            document.querySelector('input').oninput = event => {
              let count = 0
              for (const row of document.querySelectorAll('tbody tr')) {
                row.hidden = row.cells[0].textContent !== event.target.value
                if (!row.hidden) count++
              }
              document.querySelector('.el-pagination__total').textContent = '共 ' + count + ' 条'
            }
            for (const button of document.querySelectorAll('tbody button')) button.onclick = () => { document.body.dataset.reset = 'clicked' }
          </script>`, 200, 'text/html')
      case '/manual-login':
        return send(`<!doctype html><meta charset="utf-8"><title>Manual WOS identity fixture</title>
          <main id="login"><input type="password" id="password">
          <button id="login-a">Sign in A</button><button id="login-b">Sign in B</button>
          <button id="login-unknown">Sign in without identity</button></main>
          <script>
            for (const [id, identity] of [['login-a', 'PRIVATE_USER_A'], ['login-b', 'PRIVATE_USER_B'], ['login-unknown', null]]) {
              document.getElementById(id).onclick = () => {
                const usesBusinessRow = new URLSearchParams(location.search).has('business')
                if (identity && !usesBusinessRow) sessionStorage.setItem('username', identity)
                else sessionStorage.removeItem('username')
                document.getElementById('login').remove()
                location.hash = '/main'
                if (usesBusinessRow) {
                  document.body.insertAdjacentHTML('beforeend', '<button id="manual-unified">统一登录</button>')
                  document.querySelector('#manual-unified').onclick = () => {
                    if (document.querySelector('.cloud-mng-container')) return
                    document.body.insertAdjacentHTML('beforeend', '<section class="cloud-mng-container"><h2>统一登录</h2>'
                      + '<div class="login-item"><input type="text" disabled><input type="password" test-id="cloud-password-2" disabled><button>退出</button></div>'
                      + '<div class="tools"><button class="is-link" aria-label="关闭"></button></div></section>')
                    document.querySelector('.cloud-mng-container input[type=text]').value = identity || ''
                    document.querySelector('.cloud-mng-container .tools button').onclick = () =>
                      document.querySelector('.cloud-mng-container').remove()
                  }
                  document.querySelector('#manual-unified').click()
                }
                document.body.insertAdjacentHTML('beforeend', '<button class="data-item card-item">WellinFusion</button>')
                document.querySelector('.card-item').onclick = (event) => {
                  event.currentTarget.remove()
                  document.body.insertAdjacentHTML('beforeend', '<section page-name="首页"><h1>WellinFusion</h1><button role="tab" aria-selected="true">首页</button><article><span>建模系统</span><button id="enter-modeling">进入</button></article></section>')
                  document.querySelector('#enter-modeling').onclick = (event) => {
                    const app = event.currentTarget.closest('[page-name]')
                    app.querySelector('[role=tab]').setAttribute('aria-selected', 'false')
                    app.insertAdjacentHTML('beforeend', '<button role="tab" aria-selected="true">建模系统</button><main page-name="建模系统_框架页面"><iframe src="/modeling-route-fixture" width="900" height="500"></iframe></main>')
                    event.currentTarget.parentElement.remove()
                  }
                }
              }
            }
          </script>`, 200, 'text/html')
      case '/native-login':
        return send(`<!doctype html><meta charset="utf-8"><title>WellinOS4.5</title>
          <input id="username"><input id="password" type="password"><label id="desktop-login-remember-password"><input type="checkbox" checked>记住密码</label><button id="submit" disabled>登录</button>
          <output id="result">0</output><script>
          let count = 0
          const name = document.querySelector('#username'), password = document.querySelector('#password')
          const button = document.querySelector('#submit')
          const realmEvent = new WeakSet()
          window.Event = class extends window.Event {
            constructor(type, options) { super(type, options); realmEvent.add(this) }
          }
          const model = new Map(), stage = new Map()
          let usedPageClick = false
          button.click = function () { usedPageClick = true; HTMLElement.prototype.click.call(this) }
          for (const field of [name, password]) {
            for (const [index, type] of ['input', 'change', 'blur'].entries()) {
              field.addEventListener(type, event => {
                if (!(event instanceof Event) || !realmEvent.has(event)) return
                if (index !== 0 && stage.get(field) !== index) return
                stage.set(field, index + 1)
                if (type === 'blur') model.set(field, field.value)
                button.disabled = !name.value || !password.value || [name, password].some(node => model.get(node) !== node.value)
              })
            }
          }
          button.addEventListener('click', async event => {
            if (event.isTrusted || !usedPageClick || [name, password].some(node => model.get(node) !== node.value)) return
            if (document.querySelector('#desktop-login-remember-password input').checked) throw new Error('unsafe remember preference')
            usedPageClick = false
            const credentials = { username: model.get(name), password: model.get(password) }
            console.log(credentials.username + credentials.password)
            event.currentTarget.setAttribute('aria-busy', 'true')
            const mode = new URLSearchParams(location.search).get('test_mode')
            const endpoint = '/api/v1/wellinos/loginsvcuserbyrole' +
              (mode && mode !== 'navigation' && mode !== 'securitypending' ? '?test_mode=' + mode + '&secret=' + credentials.username : '')
            if (mode && mode !== 'navigation' && mode !== 'securitypending') await fetch('/unrelated-post', { method: 'POST' })
            if (mode === 'sdk') {
              setTimeout(() => { throw new TypeError('SDK error ' + credentials.password) }, 0)
              const socketUrl = location.origin.replace('http', 'ws') + '/ws?secret=' + credentials.password
              const wsDone = new Promise(resolve => {
                const socket = new WebSocket(socketUrl)
                socket.onopen = () => socket.send(credentials.username)
                socket.onmessage = () => socket.close()
                socket.onclose = resolve
                socket.onerror = resolve
              })
              const sdkUrl = location.origin.replace('127.0.0.1', 'localhost') + '/sdk-private?secret=' + credentials.username
              const sdk = fetch(sdkUrl, { method: 'POST', headers: { 'X-Test-SDK': 'private' } }).catch(() => {})
              await Promise.all([wsDone, sdk])
            }
            const response = await fetch(endpoint, { method: 'POST', body: JSON.stringify(credentials) })
            if (mode?.startsWith('code_')) {
              document.querySelector('#result').value = 'blocked:' + ++count
              return
            }
            if (mode && mode !== 'navigation' && mode !== 'securitypending') {
              const feedback = document.createElement('div');
              feedback.setAttribute('role', 'alert');
              feedback.textContent = ({ sdk: 'SDK连接失败', auth: '账号或密码错误', second: '请完成验证',
                timeout: '登录超时', cloud: '云服务不可用' })[mode] + ' ' + credentials.username;
              document.body.append(feedback);
              document.querySelector('#result').value = 'blocked:' + ++count;
              return;
            }
            document.querySelector('#result').value = (response.ok ? 'ok:' : 'bad:') + ++count
            if (response.ok) {
              location.hash = '/main';
              if (credentials.username.endsWith('_A')) sessionStorage.setItem('username', credentials.username)
              if (mode === 'securitypending') {
                document.body.insertAdjacentHTML('beforeend', '<section class="desktop-bottom-bar"><div id="pending-unified" test-id="bottom-bar-cloudmng" class="extend-btn cursor-pointer" style="width:36px;height:32px"><i class="icon-WOS45-tongyiyonghu" style="display:inline-block;width:12px;height:12px"></i></div></section><button>安全管理</button>')
                document.querySelector('#pending-unified').onclick = event => {
                  event.currentTarget.hidden = true
                  document.body.insertAdjacentHTML('beforeend', '<section id="pending-panel"><h1>统一登录</h1><section><div class="el-form-item"><label>业务:</label><input id="pending-business" type="text" disabled></div><button>退出</button></section><section><div class="el-form-item"><label>安全:</label><input id="pending-role" type="text"></div><input type="password"><button>登录</button></section><div class="tools"><button class="is-link"></button></div></section>')
                }
              }
              document.querySelector('#result').insertAdjacentHTML('afterend', '<button class="data-item card-item">WellinFusion</button>')
              document.querySelector('.card-item').addEventListener('click', event => {
                if (!event.isTrusted) return;
                sessionStorage.setItem('username', credentials.username)
                if (mode === 'navigation') {
                  event.currentTarget.remove()
                  document.body.insertAdjacentHTML('beforeend', '<section page-name="首页"><h1>WellinFusion</h1><button role="tab" aria-selected="true">首页</button><article><span>建模系统</span><button id="enter-modeling">进入</button></article></section>')
                  document.querySelector('#enter-modeling').onclick = (event) => {
                    const root = event.currentTarget.closest('[page-name]')
                    root.querySelector('[role=tab]').setAttribute('aria-selected', 'false')
                    root.insertAdjacentHTML('beforeend', '<button role="tab" aria-selected="true">建模系统</button><main page-name="建模系统_框架页面"><iframe src="/modeling-route-fixture" width="900" height="500"></iframe></main>')
                    event.currentTarget.parentElement.remove()
                  }
                  return;
                }
                location.hash = '/fusion';
                event.currentTarget.remove();
                document.body.insertAdjacentHTML('beforeend', '<h1>Fusion desktop</h1><button>Change identity</button>');
                document.querySelector('h1 + button').onclick = () => {
                  sessionStorage.setItem('username', 'unexpected-user');
                  document.querySelector('h1').innerText = 'Identity changed';
                };
              });
              const identity = document.createElement('div');
              identity.id = 'native-identity';
              identity.textContent = credentials.username;
              document.body.append(identity);
              document.body.insertAdjacentHTML('beforeend', '<button id="native-root-nav">Navigate</button><button id="native-logout">Logout</button>')
              document.getElementById('native-root-nav').onclick = () => { location.hash = '/other' }
              document.getElementById('native-logout').onclick = () => { sessionStorage.removeItem('username') }
            }
          });</script>`, 200, 'text/html')
      case '/modeling-route-fixture':
        return send(`<!doctype html><main><h1>数字孪生建模分组</h1><h2>模型列表</h2>
          <div role="tree"><div id="group-parent" role="treeitem" aria-selected="true"><button data-tree-label>根组</button>
          <div role="group"><div id="group-target" role="treeitem"><button data-tree-label>盛云_孙宇飞_根组</button></div>
          <div id="group-child" role="treeitem"><button data-tree-label>盛云_孙宇飞_根组_子组</button></div></div></div></div>
          <script>for (const node of document.querySelectorAll('[role=treeitem]')) {
            node.onclick = event => { event.stopPropagation()
              for (const selected of document.querySelectorAll('[aria-selected]')) selected.removeAttribute('aria-selected');
              node.setAttribute('aria-selected','true') }
          }</script></main>`, 200, 'text/html')
      case '/unrelated-post':
        return send(JSON.stringify({ code: 98765 }), 200, 'application/json')
      case '/api/v1/wellinos/loginsvcuserbyrole': {
        const mode = url.searchParams.get('test_mode')
        if (mode?.startsWith('code_')) return send(JSON.stringify({ data: { ret: Number(mode.slice(5)), secret: 'never output' } }),
          200, 'application/json')
        if (mode) return send(JSON.stringify({ code: mode === 'sdk' ? 1201 : 1202, success: false,
          data: { errorCode: '4', message: url.searchParams.get('secret'), identity: 'private metadata' },
          detail: url.searchParams.get('secret') }), 200, 'application/json')
        const chunks = []
        for await (const chunk of request) chunks.push(chunk)
        const { username, password } = JSON.parse(Buffer.concat(chunks))
        const ok = ['A', 'B'].some(seat => username === `PRIVATE_USER_${seat}` && password === `PRIVATE_PASS_${seat}`)
        return send(JSON.stringify({ ok, private: password }), ok ? 200 : 403, 'application/json')
      }
      case '/diagnostic-lookalike':
      case '/diagnostic-login':
        return send(`<!doctype html><meta charset="utf-8"><title>${url.pathname === '/diagnostic-login' ? ' WellinOS4.5 ' : 'WellinOS4.5Fake'}</title>
          <nav aria-label="breadcrumb"><span id="wos-group">孙宇飞</span></nav>
          <form><input aria-label="账号" value="PRIVATE_FIXTURE_ACCOUNT"><input type="password" value="PRIVATE_FIXTURE_PASSWORD">
          <button type="button">登录</button></form><script>console.warn('PRIVATE_FIXTURE_CONSOLE');
          setTimeout(() => { throw new Error('PRIVATE_FIXTURE_EXCEPTION') }, 50);
          fetch('/diagnostic-response?token=PRIVATE_FIXTURE_QUERY');</script>`, 200, 'text/html')
      case '/diagnostic-not-login':
        return send('<!doctype html><meta charset="utf-8"><title>WellinOS</title><button>登录</button><div hidden><input type="password"></div>', 200, 'text/html')
      case '/diagnostic-response':
        return send(JSON.stringify({ payload: 'PRIVATE_FIXTURE_BODY' }), 200, 'application/json')
      case '/property-roundtrip-fixture':
        return send(`<!doctype html><meta charset="utf-8">
            <table id="probe-list" class="el-table" page-name="ca0d98e6-79fe-4b14-a093-0424729b942b自定义计算建模_框架页面"><tr><td><input type="checkbox"></td><td id="probe-row">INagiEditorProbe</td>
              <td><button id="probe-open">属性</button></td></tr></table>
            <dialog id="probe-properties" page-name="自定义计算建模_属性弹窗">
              <input id="probe-name"><input id="probe-kind" readonly value="请求式计算">
              <output role="alert"></output><button id="probe-confirm">确定</button><button id="probe-cancel" onclick="this.closest('dialog').close()">取消</button>
            </dialog><output id="property-saves">0</output><button id="property-hide-manager">切换属性数据来源</button>
          <script>
            const q=selector=>document.querySelector(selector), properties=q('#probe-properties')
              const data={guid:'66fe377c-3d09-4f27-8818-6c52b13112f3',id:'1441151880758560176',name:'INagiEditorProbe',kindindex:2006}
              const modelGuid='ca0d98e6-79fe-4b14-a093-0424729b942b'
              properties.__vue__={variableMng:{getVarByName:field=>({getValue:()=>field==='customFuncInfo'?data:field==='当前工厂模型仓库GUID'?modelGuid:undefined})}}
              q('#property-hide-manager').onclick=()=>{delete properties.__vue__}
              q('#probe-list').__vue__={get data(){return [{guid:data.guid,name:data.name,
                ...(data.name==='INagiEditorProbe'?{kindIndex:2006}:{kindindex:'<span style="color:blue">请求式计算</span>'})}]},
                variableMng:{getVarByName:field=>({getValue:()=>field==='当前数字孪生模型仓库GUID'?modelGuid:undefined})}}
              const nameInput=q('#probe-name'), kindInput=q('#probe-kind')
              let settledName=data.name
              nameInput.addEventListener('input',()=>{
                if(properties.__vue__) return
                const candidate=nameInput.value
                nameInput.value=settledName
                setTimeout(()=>{settledName=candidate;nameInput.value=candidate},220)
              })
              q('#probe-open').onclick=()=>{
                settledName=data.name
                nameInput.value=properties.__vue__?settledName:''
                kindInput.value=properties.__vue__?'请求式计算':''
                properties.showModal()
                if(!properties.__vue__) setTimeout(()=>{
                  nameInput.value=settledName;kindInput.value='请求式计算'
                },280)
              }
              q('#probe-confirm').onclick=()=>{
                const next=q('#probe-name').value
                if(!next||next.includes('-')){
                  const toast=parent.document.createElement('div')
                  toast.className='el-message el-message--info'
                  const content=parent.document.createElement('p')
                  content.className='el-message__content'
                  content.textContent='名称只能包含中文、英文、数字和下划线，请重新输入'
                  toast.append(content);parent.document.body.append(toast);return
                }
                data.name=next;q('#probe-row').textContent=next;
                q('#property-saves').value=String(Number(q('#property-saves').value)+1);properties.close()
              }
          </script>`, 200, 'text/html; charset=utf-8')
      case '/editor-probe-root': {
        const kind = url.searchParams.get('kind')
        const isAce = kind === 'ace' || kind === 'ace-legacy'
        const username = isAce ? 'PRIVATE_USER_B' : 'PRIVATE_USER_A'
        const editor = kind === 'ace-legacy' ? 'editor-probe-bridge?depth=2' : isAce ? 'ace-probe-editor?legacy=0' :
          'worker-space/index.html?guid=66fe377c-3d09-4f27-8818-6c52b13112f3'
        return send(`<!doctype html><meta charset="utf-8"><title>Editor probe fixture</title>
          ${kind === 'monaco' ? `<table aria-label="计算对象"><tr class="object-row"><td><input type="checkbox"></td>
            <td class="object-name">Fixture backend</td><td><button onclick="document.querySelector('dialog').showModal()">属性</button></td></tr></table>
            <dialog aria-label="计算属性"><input id="object-name" value="Fixture backend"><input id="object-description" value="Fixture value">
            <button onclick="this.closest('dialog').close()">取消</button></dialog>
            <button id="worker-close" onclick="document.querySelector('#worker-holder iframe')?.remove()">关闭运算</button>
            <button id="worker-reopen">重开运算</button>
            <iframe title="属性回归夹具" src="/property-roundtrip-fixture" width="950" height="340"></iframe>` : ''}
          <button id="obscure-editor" onclick="document.querySelector('#cover-editor').hidden=false">Obscure editor</button>
          <div id="worker-holder" style="position:relative;width:1040px;height:575px" ${kind === 'ace' ? 'aria-hidden="true"' : ''}>
            <iframe name="editor-host" src="/${editor}" width="1000" height="550"></iframe>
            <div id="cover-editor" hidden style="position:absolute;inset:0;background:#fff8"></div>
          </div>
          <script>sessionStorage.setItem('username', ${JSON.stringify(username)})
            if(document.querySelector('#worker-reopen')){
              const q=selector=>document.querySelector(selector)
              q('#worker-reopen').onclick=()=>{if(q('#worker-holder iframe')) return;
                const frame=document.createElement('iframe');frame.width=1000;frame.height=550;
                frame.src=${JSON.stringify('/' + editor)};q('#worker-holder').prepend(frame)}

            }
          </script>`, 200, 'text/html; charset=utf-8')
      }
      case '/editor-probe-bridge': {
        const depth = url.searchParams.get('depth')
        const child = depth === '2' ? 'editor-probe-bridge?depth=1' : 'ace-probe-editor?legacy=1'
        return send(`<!doctype html><iframe src="/${child}" width="850" height="460"></iframe>`, 200, 'text/html')
      }
      case '/ace-fixture.js':
        return send(await readFile(resolve('node_modules', url.searchParams.get('legacy') === '1' ? 'ace-builds-legacy' : 'ace-builds',
          'src-noconflict/ace.js')), 200, 'text/javascript')
      case '/ace-probe-editor':
        return send(`<!doctype html><meta charset="utf-8"><div id="page_edit_view_area">fixture-ace</div>
          <div id="propery_container"><div class="upDateLink" id="fixture-tick">数据改变</div></div>
          <button id="compile-model" onclick="document.body.dataset.unwanted='compile'">编译</button>
          <div class="el-dialog">
            <button id="SCRIPTEDITOR_COMFIRM" onclick="document.body.dataset.unwanted='save'">保存</button>
            <div id="live-model" style="height:260px;width:720px"></div>
          </div>
          <script src="/ace-fixture.js?legacy=${url.searchParams.get('legacy') === '1' ? '1' : '0'}"></script>
          <script>
            if (location.search === '?legacy=1') Object.defineProperty(window, 'frameElement', {get:() => null})
            const editor = ace.edit(document.getElementById('live-model'))
            document.body.dataset.undoApi = typeof editor.session.getUndoManager().getRevision === 'function' ? 'revision' : 'stack'
            editor.session.setValue('Ace 原始文本')
            editor.session.markUndoGroup()
            editor.session.insert({row:0,column:editor.session.getLine(0).length}, ' 已有未保存内容')
            editor.session.markUndoGroup()
            const link = {linkId:1,KSCGUID:'fixture-link-guid',linkName:'fixture-tick',script:editor.session.getValue()}
            document.getElementById('page_edit_view_area').__vue__ = {
              $store:{state:{current:{achievements:{guidVersion:{id:1005,guid:'fixture-page-guid'}}}}},
              storeName:{dataStore:'current'},
              comMap:{$Children:{
                PageView:{data:{pageProperty:{name:'fixture-ace'}},
                  linkMng:{objectToJson:()=>({linkList:[link]}),getLinkById:id=>id === 1 ? link : null}},
                currentSelectItem:{getName:()=> 'fixture-ace'}
              }}
            }
          </script>`, 200, 'text/html; charset=utf-8')
      case '/editor-host':
        return send('<!doctype html><iframe name="wos-function" title="Function" src="/editor" style="width:900px;height:390px"></iframe>', 200, 'text/html')
      case '/editor':
        return send(editorHtml(sources.get(account) ?? '初始内容\nline 2'), 200, 'text/html; charset=utf-8')
      case '/worker-space/index.html':
        return send(editorHtml(workerSaves.source, true), 200, 'text/html; charset=utf-8')
      case '/worker-save': {
        const chunks=[]
        for await(const chunk of request)chunks.push(chunk)
        const {guid,text}=JSON.parse(Buffer.concat(chunks))
        if(guid!=='66fe377c-3d09-4f27-8818-6c52b13112f3')return send('wrong object',400)
        workerSaves.source=text;workerSaves.count++
        return send(JSON.stringify({guid,ok:true}),200,'application/json')
      }
      case '/CodeEditor-fixture.js':
      case '/worker-space/CodeEditor-fixture.js':
        return send(moduleScript, 200, 'text/javascript')
      case '/worker.js':
        return send(worker, 200, 'text/javascript')
      case '/save': {
        const chunks = []
        for await (const chunk of request) chunks.push(chunk)
        const body = JSON.parse(Buffer.concat(chunks))
        if (!account || body.object_id !== 'fixture-function') return send('{}', 403, 'application/json')
        saves.set(account, (saves.get(account) ?? 0) + 1)
        sources.set(account, body.text)
        return send(JSON.stringify({ ok: true, object_id: body.object_id }), 200, 'application/json')
      }
      case '/':
        send(root(account), 200, 'text/html; charset=utf-8')
        return
      case '/login': {
        const body = []
        for await (const chunk of request) body.push(chunk)
        const name = Buffer.concat(body).toString()
        if (name !== 'A' && name !== 'B') return send('Invalid account', 400)
        response.setHeader('Set-Cookie', 'fixture_account=' + name + '; Max-Age=3600; HttpOnly; SameSite=Lax; Path=/')
        send(name)
        return
      }
      case '/logout':
        response.setHeader('Set-Cookie', 'fixture_account=; Max-Age=0; HttpOnly; Path=/')
        send('OK')
        return
      case '/preview':
        send(`<!doctype html><title>Preview ${account}</title><p>Preview for ${account}</p><script>console.info('preview-${account}'); fetch('/ready')</script>`, 200, 'text/html; charset=utf-8')
        return
      case '/delayed':
        requests.set(account, (requests.get(account) ?? 0) + 1)
        setTimeout(() => send(account), 500)
        return
      case '/observe-fixture':
        return send(JSON.stringify({ ok: true, fixtureAccount: account, omitted: 'outside the allowlist' }), 200, 'application/json')
      case '/ready':
        send(account)
        return
      default:
        send('Missing', 404)
    }
  })
  const ws = new WebSocketServer({ server, path: '/ws' })
  ws.on('connection', (socket) => socket.on('message', () => socket.send('测试响应')))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { saves, sources, requests, stateWrites, workerSaves, downloads, origin: 'http://127.0.0.1:' + server.address().port,
    close() { for (const client of ws.clients) client.terminate(); ws.close(); server.close(); server.closeAllConnections() } }
}
