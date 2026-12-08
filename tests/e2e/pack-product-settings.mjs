import assert from 'node:assert/strict'
import { launchDesktopRenderer } from './fixtures/desktop-renderer.mjs'

const tool = 'kf36_fixture_probe'
const baseRule = {mode:'allow'}
const makePack = (id, name, platform) => ({
  id, name, platform, description:'', version:'1.0.0', kind:'site', status:'ready', enabled:true,
  tools: id === 'kf36-runtime' ? [tool] : [],
  toolPolicies: id === 'kf36-runtime' ? [{name:tool,rule:baseRule,defaultRule:baseRule,customized:false}] : [],
  disabledGenericTools:[], urlMatchers:[], source:'local-file', directory:'fixture'
})
const packs = [makePack('kf36','Core KF','kf36'),makePack('kf36-runtime','Runtime KF','kf36'),
  makePack('kf36-frontend','Frontend KF','kf36'),makePack('wos-tools','WOS Pack','wos45')]
const preview = {
  kind:'product',product:{id:'kf36',name:'KingFusion 3.6',description:'产品预览'},
  packs:[{...packs[1],version:'2.0.0',activeVersion:'1.0.0',disposition:'new_version'}],
  sha256:'0'.repeat(64),toolNoteCount:1
}
const ticket = 'fixture-preview'
const {app,page,close} = await launchDesktopRenderer({
  replies:{
    'capability-packs':{directory:'fixture',platforms:['kf36','wos'],packs,transports:[]},
    'tool-notes':{[tool]:'运行探针'}, 'set-tool-note':{[tool]:'新版探针'},
    'lan-share':{role:'off',count:0,offers:[]}, 'export-product':{path:'fixture.nagi-product'},
    'share-product':{role:'sender',count:0,offers:[],code:'1234',packId:'kf36',productPackIds:[packs[0].id,packs[1].id]},
    'preview-product-import':{ticket,preview}, 'cancel-product-import':null,
    'confirm-product-import':{...preview,installed:[packs[1].id],skipped:[]}
  }
})
try {
  const calls = () => app.evaluate(() => globalThis.desktopFixture.calls)
  const setReply = (name,value) => app.evaluate((_electron,pair) => globalThis.desktopFixture.setReply(...pair),[name,value])
  await page.getByRole('button',{name:'设置',exact:true}).click()
  const settings = page.getByRole('dialog',{name:'设置'})
  await settings.getByRole('button',{name:'MCP Tools',exact:true}).click()
  const products = settings.locator('.pack-transfer')
  assert.equal(await products.evaluate(el => el.open),false)
  await products.locator('summary').click()
  const checks = products.getByRole('checkbox')
  await checks.last().waitFor()
  assert.equal(await checks.count(),3)
  await checks.nth(0).check()
  await products.getByRole('button',{name:'导出所选'}).click()
  await products.getByLabel('分享方式').selectOption('send')
  await checks.nth(1).check()
  await setReply('lan-share',{role:'sender',count:0,offers:[],code:'1234',packId:'kf36',productPackIds:[packs[0].id,packs[1].id]})
  await products.getByRole('button',{name:'分享所选 Toolset'}).click()
  await page.getByText('1234',{exact:true}).waitFor()
  await products.getByLabel('分享方式').selectOption('export')
  await products.getByRole('button',{name:'全选',exact:true}).click()
  await products.getByRole('button',{name:'导出所选'}).click()
  await products.getByRole('combobox',{name:'产品'}).selectOption('wos')
  assert.equal(await checks.count(),1)
  await checks.first().check()
  await products.getByRole('button',{name:'导出所选'}).click()
  assert.deepEqual((await calls()).filter(item => item.name === 'export-product').map(item => item.args), [
    ['kf36',['kf36']], ['kf36',['kf36','kf36-runtime','kf36-frontend']], ['wos',['wos-tools']]
  ])
  assert.deepEqual((await calls()).find(item => item.name === 'share-product')?.args,
    ['kf36',['kf36','kf36-runtime']])

  await settings.locator('[data-pack-product="kf36"] summary').click()
  const browse = settings.locator('.pack-card').filter({hasText:'Runtime KF'}).getByRole('button',{name:/查看工具/u})
  await browse.click()
  const search = settings.getByRole('searchbox')
  await search.fill('运行探针')
  const noteEdit = settings.getByRole('button',{name:`编辑 ${tool} 的注释名`})
  await noteEdit.click()
  const noteDialog = page.getByRole('dialog',{name:'编辑注释名'})
  await noteDialog.getByRole('textbox',{name:'注释名'}).fill('新版探针')
  await noteDialog.getByRole('button',{name:'保存',exact:true}).click()
  await search.fill(tool)
  await settings.getByText('新版探针',{exact:true}).waitFor()
  await noteEdit.click()
  await setReply('set-tool-note',{})
  await noteDialog.getByRole('button',{name:'清除注释名'}).click()
  await settings.getByText('新版探针',{exact:true}).waitFor({state:'hidden'})
  await settings.locator('.pack-tool-name').filter({hasText:tool}).waitFor()

  await settings.getByRole('button',{name:'导入 Toolset'}).click()
  const review = page.getByRole('dialog',{name:'预览导入'})
  await review.getByText('新增版本',{exact:true}).waitFor()
  await review.getByText(/本机已有注释会保留/u).waitFor()
  await page.keyboard.press('Escape')
  await review.waitFor({state:'hidden'})
  await settings.getByRole('button',{name:'导入 Toolset'}).click()
  const activate = review.getByRole('checkbox',{name:'启用传入版本 v2.0.0'})
  assert.equal(await activate.isChecked(),false)
  await activate.check()
  await review.getByRole('button',{name:'确认合并'}).click()
  await review.waitFor({state:'hidden'})
  await settings.getByText('Toolset 已合并。',{exact:true}).waitFor()
  assert.deepEqual((await calls()).filter(item => item.name === 'set-tool-note').map(item => item.args),
    [[tool,'新版探针'],[tool,'']])
  assert.ok((await calls()).some(item => item.name === 'cancel-product-import' && item.args[0] === ticket))
  assert.deepEqual((await calls()).find(item => item.name === 'confirm-product-import')?.args,[ticket,['kf36-runtime']])

  await setReply('preview-product-import',{ticket,preview:{...preview,packs:[{...preview.packs[0],disposition:'conflict'}]}})
  await settings.getByRole('button',{name:'导入 Toolset'}).click()
  await review.getByText('冲突',{exact:true}).waitFor()
  assert.equal(await review.getByRole('button',{name:'确认合并'}).isDisabled(),true)
  await review.getByRole('button',{name:'取消',exact:true}).click()
  await setReply('preview-product-import',{ticket,preview:{...preview,issues:[
    {packId:'kf36-runtime',code:'missing_dependency',dependencyId:'fixture-absent',minVersion:'2.0.0'}]}})
  await settings.getByRole('button',{name:'导入 Toolset'}).click()
  await review.getByText(/缺少依赖 Toolset.*fixture-absent/u).waitFor()
  assert.equal(await review.getByRole('button',{name:'确认合并'}).isDisabled(),true)
  console.log('Product selection, exact transfer, merge review and local tool-note editing passed.')
} finally {
  await close()
}
