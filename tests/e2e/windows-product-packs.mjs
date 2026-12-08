import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright'
import { startFixture } from './fixture.mjs'

assert.equal(process.platform,'win32','The isolated dual instance test requires Windows development isolation')
const root = await mkdtemp(join(tmpdir(),'nagi-product-ui-'))
const fixture = await startFixture()
const evidence = resolve(process.env.NAGI_TEST_EVIDENCE ?? 'test-results/product-pack-sharing')
const archive = join(root,'fixture.nagi-product')
const apps = [], checks = []
let version
const alpha = {id:'fixture-alpha',name:'Alpha Fixture',tool:'fixture_alpha',note:'发方甲注释'}
const beta = {id:'fixture-beta',name:'Beta Fixture',tool:'fixture_beta',note:'发方乙注释'}
const legacy = {id:'fixture-legacy',name:'Legacy Fixture'}
const local = '接收方原注释'

async function step(name,run) {
  const start = performance.now()
  try {
    const result = await run()
    checks.push({name,status:'passed',ms:Math.round(performance.now()-start)})
    console.log('PASS',name)
    return result
  } catch (error) {
    checks.push({name,status:'failed',ms:Math.round(performance.now()-start),reason:error.message.split('\n')[0]})
    throw error
  }
}
async function seed(owner,pack) {
  const folder = join(root,owner,'packs',pack.id,'1.0.0')
  await mkdir(folder,{recursive:true})
  const entry = pack.tool && ('import {z} from '+JSON.stringify(import.meta.resolve('zod'))+
    '; export function registerSitePack({registerTool}) { registerTool('+JSON.stringify(pack.tool)+
    ', "Original fixture descriptor", z.strictObject({slot_id:z.uuid()}), () => ({ok:true})); }')
  if (entry) await writeFile(join(folder,'index.mjs'),entry)
  await writeFile(join(folder,'manifest.json'),JSON.stringify({apiVersion:1,id:pack.id,name:pack.name,version:'1.0.0',
    ...(entry && {platform:'kf36',entry:'index.mjs',tools:[pack.tool],
      files:{'index.mjs':createHash('sha256').update(entry).digest('hex')}})}))
}
async function launch(name) {
  const data = join(root,name)
  const env = {...process.env,NAGI_DATA_DIR:data,NAGI_MCP_PORT:'0',NAGI_DOWNLOADS_DIR:join(root,'downloads')}
  delete env.NAGI_WOS_LOGIN_CONFIG
  const app = await _electron.launch({args:[resolve('.'),'--background'],env})
  apps.push(app)
  const page = await app.firstWindow()
  page.setDefaultTimeout(12000)
  await page.getByRole('button',{name:'设置',exact:true}).evaluate(button => button.click())
  const settings = page.getByRole('dialog',{name:'设置'})
  await settings.getByRole('button',{name:'MCP Tools',exact:true}).click()
  const lan = settings.locator('.pack-transfer')
  if (name === 'sender') {
    await settings.locator('[data-pack-product="kf36"] summary').waitFor()
    await settings.screenshot({path:join(evidence,'pack-settings-collapsed.png')})
  }
  await lan.locator('summary').click()
  await settings.locator('[data-pack-product="kf36"] summary').click()
  return {app,page,settings,lan,data}
}
const toolCard = (host,pack) => host.settings.locator('.pack-card').filter({hasText:pack.name})
async function note(host,pack,value) {
  await toolCard(host,pack).getByRole('button',{name:/查看工具/u}).click()
  await host.settings.getByRole('button',{name:'编辑 '+pack.tool+' 的注释名'}).click()
  const editor = host.page.getByRole('dialog',{name:'编辑注释名'})
  await editor.getByRole('textbox',{name:'注释名'}).fill(value)
  await editor.getByRole('button',{name:'保存',exact:true}).click()
  await host.settings.getByText(value,{exact:true}).waitFor()
}
async function chooseOffer(to,name) {
  const selector = to.lan.getByLabel('已发现的分享')
  const offer = selector.locator('option').filter({hasText:name})
  await offer.waitFor({state:'attached'})
  await selector.selectOption(await offer.getAttribute('value'))
}
async function pin(from,to) {
  const value = await from.lan.locator('.lan-pin-digits').innerText()
  assert.match(value,/^\d{4}$/u)
  await to.lan.getByRole('textbox').fill(value)
}
const installed = (host,id) => host.page.evaluate(async packId =>
  (await window.nagi.capabilityPacks()).packs.some(pack => pack.id === packId && pack.status === 'ready'),id)
async function rpc(ready,token,method,params={}) {
  const response = await fetch(ready.url,{method:'POST',headers:{Authorization:'Bearer '+token.trim(),
    'Content-Type':'application/json',Accept:'application/json, text/event-stream','MCP-Protocol-Version':'2025-03-26'},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})})
  assert.equal(response.status,200)
  const document = await response.json()
  assert.ok(!document.error,document.error?.message)
  assert.ok(!document.result.isError,document.result.content?.[0]?.text)
  return document.result
}
try {
  await Promise.all([seed('sender',alpha),seed('sender',beta),seed('sender',legacy),seed('receiver',alpha)])
  await mkdir(evidence,{recursive:true})
  const [s,r] = await step('两个独立 Electron 资料启动',() => Promise.all([launch('sender'),launch('receiver')]))
  version = await s.app.evaluate(({app}) => app.getVersion())
  assert.equal(await r.app.evaluate(({app}) => app.getVersion()),version)
  await step('注释可编辑、按注释或技术名搜索',async () => {
    await note(s,alpha,alpha.note)
    const search = s.settings.getByRole('searchbox')
    await search.fill(alpha.note)
    const alias = s.settings.getByText(alpha.note,{exact:true})
    await alias.waitFor()
    await alias.scrollIntoViewIfNeeded()
    await s.settings.screenshot({path:join(evidence,'tool-note-filter.png')})
    await search.fill(alpha.tool)
    const matched = s.settings.locator('.pack-tool-name').filter({hasText:alpha.note})
    await matched.waitFor()
    assert.ok((await matched.getAttribute('title')).includes(alpha.tool))
    await note(s,beta,beta.note)
    await note(r,alpha,local)
  })
  await step('LAN 旧单包可直接发送与安装',async () => {
    await r.lan.getByLabel('分享方式').selectOption('receive')
    await s.lan.getByLabel('分享方式').selectOption('send')
    await s.lan.getByLabel('产品',{exact:true}).selectOption(legacy.id)
    await s.lan.getByRole('checkbox').check()
    await s.lan.getByRole('button',{name:'分享所选 Toolset'}).click()
    await chooseOffer(r,legacy.name)
    await pin(s,r)
    await r.lan.getByRole('button',{name:'接收并安装'}).click()
    await r.lan.getByText('已安装 Legacy Fixture v1.0.0。').waitFor()
    assert.ok(await installed(r,legacy.id))
    await s.lan.getByRole('button',{name:'停止分享',exact:true}).click()
  })
  const products = s.lan
  await products.getByLabel('分享方式').selectOption('export')
  await step('按产品全选导出归档',async () => {
    await products.getByRole('combobox',{name:'产品'}).selectOption('kf36')
    await products.getByRole('button',{name:'全选',exact:true}).click()
    assert.equal(await products.getByRole('checkbox',{checked:true}).count(),2)
    await products.screenshot({path:join(evidence,'pack-transfer.png')})
    await s.app.evaluate(({dialog},path) => { dialog.showSaveDialog=async () => ({canceled:false,filePath:path}) },archive)
    await products.getByRole('button',{name:'导出所选'}).click()
    const notice = s.lan.locator('.lan-notice-msg,.lan-status-msg')
    await notice.waitFor()
    assert.match(await notice.innerText(),/已导出整包/u)
    assert.ok((await stat(archive)).size > 0)
  })
  await step('LAN 产品预览确认合并，注释补空不覆盖',async () => {
    await products.getByLabel('分享方式').selectOption('send')
    await products.getByRole('button',{name:'分享所选 Toolset'}).click()
    await chooseOffer(r,'KingFusion 3.6')
    await pin(s,r)
    await r.lan.getByRole('button',{name:'预览导入'}).click()
    const review = r.page.getByRole('dialog',{name:'预览导入'})
    await review.getByText(alpha.name,{exact:true}).waitFor()
    await review.getByText(beta.name,{exact:true}).waitFor()
    await review.getByText(/携带 2 条工具注释/u).waitFor()
    await review.screenshot({path:join(evidence,'product-import-preview.png')})
    assert.equal(await installed(r,beta.id),false)
    await review.getByRole('button',{name:'确认合并'}).click()
    await review.waitFor({state:'hidden'})
    assert.ok(await installed(r,beta.id))
    assert.deepEqual(await r.page.evaluate(() => window.nagi.toolNotes()),{[alpha.tool]:local,[beta.tool]:beta.note})
    await s.lan.getByRole('button',{name:'停止分享',exact:true}).click()
  })
  await step('本地归档预览可取消',async () => {
    await r.app.evaluate(({dialog},path) => { dialog.showOpenDialog=async () => ({canceled:false,filePaths:[path]}) },archive)
    await r.settings.getByRole('button',{name:'导入 Toolset'}).click()
    const review = r.page.getByRole('dialog',{name:'预览导入'})
    await review.getByText('已存在 · 保留',{exact:true}).last().waitFor()
    assert.equal(await review.getByText('已存在 · 保留',{exact:true}).count(),2)
    await review.getByRole('button',{name:'取消',exact:true}).click()
    await review.waitFor({state:'hidden'})
  })
  await step('主连接和 KF 租约 tools/list 无注释名',async () => {
    const ready = JSON.parse(await readFile(join(r.data,'nagi-ready.json'),'utf8'))
    const master = await readFile(join(r.data,'mcp.token'),'utf8')
    const call = async (name,args) => JSON.parse((await rpc(ready,master,'tools/call',{name,arguments:args})).content[0].text)
    const slot = await call('start_slot',{profile_id:'KF36-产品验收',platform:'web',url:fixture.origin+'/',ephemeral:true})
    const lease = await call('issue_slot_lease',{slot_id:slot.slot_id,holder:'pack-acceptance',capability_pack_ids:[alpha.id,beta.id]})
    for (const token of [master,lease.token]) {
      const descriptors = (await rpc(ready,token,'tools/list')).tools
      assert.ok(descriptors.some(item => item.name === beta.tool && item.description === 'Original fixture descriptor'))
      for (const value of [alpha.note,beta.note,local]) assert.ok(!JSON.stringify(descriptors).includes(value))
    }
    await call('revoke_slot_lease',{slot_id:slot.slot_id,lease_id:lease.lease_id})
    await call('stop_slot',{slot_id:slot.slot_id})
  })
} finally {
  await Promise.allSettled(apps.map(app=>app.close()))
  await fixture.close()
  await rm(root,{recursive:true,force:true,maxRetries:4})
  await mkdir(evidence,{recursive:true})
  await writeFile(join(evidence,'checks.json'),JSON.stringify({scope:'Isolated Windows Electron',version,checks},null,2)+'\n')
}
