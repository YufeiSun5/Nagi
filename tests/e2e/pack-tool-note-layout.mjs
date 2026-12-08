import assert from 'node:assert/strict'
import {mkdir,writeFile} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {launchDesktopRenderer} from './fixtures/desktop-renderer.mjs'

const bare = 'fixture_original_tool_name_that_can_also_wrap'
const named = 'fixture_tool_name_with_personal_note'
const note = '为窄抽屉验证准备的很长的业务注释名称，完整内容仍然可以通过提示或编辑窗口查看'
const tools = [bare,named]
const pack = {id:'fixture',name:'Tool Layout Fixture',kind:'site',platform:'kf36',status:'ready',
  version:'1.0.0',description:'',enabled:true,toolPolicies:tools.map(name => ({
    name,rule:{mode:'allow'},defaultRule:{mode:'allow'},customized:false
  })),tools,disabledGenericTools:[],urlMatchers:[],source:'local-file',directory:'fixture'}
const evidence = resolve(process.env.NAGI_TEST_EVIDENCE ?? 'test-results/pack-tool-note-layout')
const {app,page,close} = await launchDesktopRenderer({
  windowOptions:{width:390,minWidth:390,maxWidth:390,height:720},
  replies:{'capability-packs':{packs:[pack],directory:'fixture',platforms:['kf36'],transports:[]},
    'tool-notes':{[named]:note}, 'lan-share':{role:'off',count:0,offers:[]}}
})

try {
  await mkdir(evidence,{recursive:true})
  await page.getByRole('button',{name:'设置',exact:true}).click()
  const settings = page.getByRole('dialog',{name:'设置'})
  await settings.getByRole('button',{name:'MCP Tools',exact:true}).click()
  await settings.locator('[data-pack-product="kf36"] summary').click()
  await settings.getByRole('button',{name:'查看工具 (2)'}).click()
  const rowList = page.locator('.pack-tool-item')
  const measure = () => rowList.evaluateAll(rows => rows.map(row => {
    const name = row.querySelector('.pack-tool-name')
    const button = row.querySelector('.pack-note-edit')
    const rule = row.querySelector('.pack-rule-select')
    const rect = field => {
      const {x,y,width,height} = field.getBoundingClientRect()
      return {x,y,width,height}
    }
    return {height:row.getBoundingClientRect().height,name:rect(name),button:rect(button),rule:rect(rule),
      title:name.title,visibleName:name.innerText,clipped:name.scrollWidth>name.clientWidth,
      ellipsis:getComputedStyle(name).textOverflow}
  }))
  const viewport = await page.evaluate(() => innerWidth)
  assert.ok(viewport <= 420,`Expected narrow drawer, got ${viewport}px`)
  const [original,annotated] = await measure()
  assert.equal(original.height,44)
  assert.equal(annotated.height,original.height)
  assert.equal(annotated.visibleName,note)
  assert.equal(annotated.title,note+'\n'+named)
  assert.equal(annotated.ellipsis,'ellipsis')
  assert.equal(annotated.clipped,true)
  for (const row of [original,annotated]) {
    assert.equal(row.button.width,24)
    assert.equal(row.button.height,24)
    const center = rect => rect.y + rect.height / 2
    assert.ok(Math.abs(center(row.button)-center(row.rule)) <= 1 && Math.abs(center(row.name)-center(row.rule)) <= 1)
    assert.ok(row.name.x+row.name.width <= row.button.x && row.button.x+row.button.width <= row.rule.x)
  }
  await settings.screenshot({path:join(evidence,'tool-note-inline.png')})
  const edit = settings.getByRole('button',{name:'编辑 '+named+' 的注释名'})
  await edit.focus()
  await page.keyboard.press('Enter')
  const modal = page.getByRole('dialog',{name:'编辑注释名'})
  await modal.waitFor()
  assert.equal(await modal.getByTitle(named,{exact:true}).innerText(),named)
  const input = modal.getByRole('textbox',{name:'注释名'})
  assert.equal(await input.inputValue(),note)
  assert.equal(await input.evaluate(element => element === document.activeElement),true)
  assert.deepEqual(await measure(),[original,annotated])
  await page.screenshot({path:join(evidence,'tool-note-dialog.png')})
  await page.keyboard.press('Escape')
  await modal.waitFor({state:'hidden'})
  assert.equal(await edit.evaluate(element => element === document.activeElement),true)
  assert.deepEqual(await measure(),[original,annotated])

  await page.evaluate(() => window.nagi.savePreferences({theme:'light',language:'en'}))
  await page.getByRole('button',{name:'Edit note name for '+named}).waitFor()
  await page.locator('html[data-theme="light"]').waitFor({state:'attached'})
  const english = await measure()
  assert.deepEqual(english.map(row=>row.height),[44,44])
  await page.evaluate(() => window.nagi.savePreferences({theme:'dark',language:'ja'}))
  await page.getByRole('button',{name:named+' のメモ名を編集'}).waitFor()
  await page.locator('html[data-theme="dark"]').waitFor({state:'attached'})
  assert.deepEqual((await measure()).map(row=>row.height),[44,44])
  await writeFile(join(evidence,'checks.json'),JSON.stringify({viewport,original,annotated,editingPreservesLayout:true,
    languageAndTheme:['zh-dark','en-light','ja-dark']},null,2)+'\n')
  console.log('Tool row 44px with and without notes. Keyboard popup, narrow drawer, languages, and themes passed.')
} finally {
  await close()
}
