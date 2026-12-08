import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { launchDesktopRenderer } from './fixtures/desktop-renderer.mjs'

const tool = 'kf36_fixture_probe'
const allow = {mode:'allow'}
const tools = name => ({tools:[name],toolPolicies:[{name,rule:allow,defaultRule:allow,customized:false}]})
const makePack = (id,name,platform,options = {}) => ({
  id,name,platform,kind:'site',description:'',version:'1.0.0',status:'ready',enabled:true,tools:[],toolPolicies:[],
  disabledGenericTools:[],urlMatchers:[],source:'local-file',directory:'fixture',...options
})
const kfWorkbench = makePack('kf36','KF 开发中心','kf36',{
  tools:[tool],toolPolicies:[{name:tool,rule:allow,defaultRule:allow,customized:false}]
})
const kfRuntime = makePack('kf36-runtime','KF 正式运行','kf36',{status:'disabled',enabled:false})
const packs = [
  makePack('wos45','WOS 工具','wos45',tools('wos_probe')),
  makePack('fixture-app','自定义产品',null),
  makePack('kf36-legacy','Legacy KF archive',null),
  kfWorkbench,kfRuntime,
  makePack('kf36-frontend','KF 前端控件','kf36'),
  makePack('kf36-permissions','KF 权限', 'kf36-permissions',{status:'unavailable',error:'fixture unavailable'}),
  makePack('core','Base tools',null,{kind:'core',source:'builtin',...tools('core_probe')})
]
const rendererDirectory = process.argv.includes('--renderer-out') ? fileURLToPath(new URL('../../out/renderer/',import.meta.url)) : undefined
const {app,page,close} = await launchDesktopRenderer({rendererDirectory,replies:{
  'capability-packs':{directory:'fixture',platforms:['kf36','wos'],packs,transports:[]},
  'lan-share':{role:'off',count:0,offers:[]},
  'tool-notes':{},
  'toggle-capability-pack':packs.map(pack => pack.id === kfRuntime.id ? {...pack,status:'ready',enabled:true} : pack),
  'export-product':{path:'fixture.nagi-product'}
}})
try {
  const calls = () => app.evaluate(() => globalThis.desktopFixture.calls)
  await page.getByRole('button',{name:'设置',exact:true}).click()
  const settings = page.getByRole('dialog')
  await settings.getByRole('button',{name:'MCP Tools',exact:true}).click()
  const groups = settings.locator('.pack-installed-group')
  const group = id => settings.locator('.pack-installed-group[data-pack-product="' + id + '"]')
  const heading = id => group(id).locator('summary')
  const last = () => heading('fixture-app')
  const coreCards = group('core').locator('.pack-card')
  await last().waitFor()
  assert.deepEqual(await groups.evaluateAll(nodes => nodes.map(node => node.dataset.packProduct)),['core','kf36','wos','fixture-app','kf36-legacy'])
  assert.equal(await coreCards.count(),1)
  assert.equal(await group('kf36').locator('.pack-card').count(),4)
  assert.equal(await group('wos').locator('.pack-card').count(),1)
  assert.equal(await group('fixture-app').locator('.pack-card').count(),1)
  assert.equal(await heading('core').locator('strong').textContent(),'共享基础（Core）')
  assert.equal(await heading('kf36').locator('strong').textContent(),'KingFusion 3.6')
  assert.equal(await heading('wos').locator('strong').textContent(),'WOS 4.5')

  assert.equal(await groups.locator('summary + ul:visible').count(),0)
  for (const id of ['core','wos','kf36']) {
    await heading(id).click()
    const card = group(id).locator('.pack-card').first()
    await card.getByRole('button',{name:/查看工具/u}).click()
    assert.equal(await card.locator('.pack-rule-select').inputValue(),'allow')
    await card.getByRole('button',{name:'收起工具'}).click()
    await card.locator('.pack-rule-select').waitFor({state:'hidden'})
    await heading(id).click()
  }
  await heading('wos').click()
  await heading('kf36').click()
  const detail = group('kf36').locator('.pack-card').filter({hasText:'KF 开发中心'})
  await detail.getByRole('button',{name:/查看工具/u}).click()
  await detail.locator('.pack-tool-name').filter({hasText:tool}).waitFor()
  await heading('kf36').focus()
  await page.keyboard.press('Space')
  await detail.waitFor({state:'hidden'})
  await group('wos').locator('.pack-card').waitFor()
  await page.keyboard.press('Enter')
  await detail.locator('.pack-tool-name').filter({hasText:tool}).waitFor()
  const disabled = group('kf36').locator('.pack-card').filter({hasText:'KF 正式运行'})
  await disabled.getByText('已停用',{exact:true}).waitFor()
  await disabled.getByRole('button',{name:'启用',exact:true}).click()
  await disabled.getByText('可用',{exact:true}).waitFor()
  assert.deepEqual((await calls()).find(call => call.name === 'toggle-capability-pack')?.args,[kfRuntime.id,true])
  const unavailable = group('kf36').locator('.pack-card').filter({hasText:'KF 权限'})
  await unavailable.getByText('加载失败',{exact:true}).waitFor()
  assert.equal(await unavailable.getByRole('button',{name:'导出',exact:true}).isDisabled(),true)
  await unavailable.getByRole('button',{name:'卸载',exact:true}).waitFor()
  await disabled.getByRole('button',{name:'导出',exact:true}).click()
  assert.deepEqual((await calls()).find(call => call.name === 'export-product')?.args,['kf36',[kfRuntime.id]])

  assert.equal(await heading('kf36').locator('span').textContent(),'4 个 Toolset · 1 个工具')

  for (const [general,language,capabilities,shared,count] of [
    ['常规与工作区','English','MCP Tools','Shared Core','4 toolsets · 1 tool'],
    ['General','日本語','MCP Tools','共通基盤（Core）','4 Toolset · 1 ツール']
  ]) {
    await settings.getByRole('button',{name:general,exact:true}).click()
    await settings.getByRole('radio',{name:language,exact:true}).click()
    await settings.getByRole('button',{name:capabilities,exact:true}).click()
    assert.equal(await heading('core').locator('strong').textContent(),shared)
    assert.equal(await heading('kf36').locator('span').textContent(),count)
  }
  console.log('Installed pack groups, collapse/expand, management, and three languages passed.')
} finally { await close() }
