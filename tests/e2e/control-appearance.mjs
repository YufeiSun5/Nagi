import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { PNG } from 'pngjs'
import { launchDesktopRenderer, desktopFixtureSlot } from './fixtures/desktop-renderer.mjs'

const evidence = resolve('test-results/control-appearance')
await mkdir(evidence, { recursive: true })
const first = desktopFixtureSlot(0), second = desktopFixtureSlot(1)
const snapshot = (busy, controller = 'codex') => ({slots:[{...first, controller, automation_active:busy,
  automation_page_id:busy ? first.pages[0].page_id : undefined},second], profiles:[], takeover:null})
const manager = await launchDesktopRenderer({state:snapshot(false)})
let view
const checks = []
try {
  view = await launchDesktopRenderer({state:snapshot(false), replies:{context:{slotId:first.slot_id, pageId:first.pages[0].page_id}},
    windowOptions:{width:1050}})
  for (const [name, page] of [['card', manager.page], ['view', view.page]]) {
    const take = page.getByRole('button',{name:'接管',exact:true}).first()
    await take.click()
    const confirm = page.getByRole('button',{name:'确认接管',exact:true})
    await confirm.waitFor()
    const origin = await take.boundingBox(), placed = await confirm.boundingBox()
    for (const key of ['x','y','width','height']) assert.ok(Math.abs(placed[key]-origin[key]) <= 1, JSON.stringify({name,origin,placed}))
    await page.getByRole('button',{name:'取消',exact:true}).click()
    checks.push({name,origin,placed})
  }
  const card = manager.page.locator('.slot').first()
  const bounds = await card.boundingBox()
  const setBoth = (busy, controller = 'codex') => Promise.all([manager, view].map(
    surface => surface.setState(snapshot(busy, controller))))
  const rails = card.locator('.control-lighting i')
  const windowRails = view.page.locator('.control-lighting i')
  const styleOfRails = nodes => nodes.map(el => ({
    rail: el.className, paint: getComputedStyle(el).backgroundImage,
    glow: getComputedStyle(el, '::before').backgroundImage,
    motion: getComputedStyle(el, '::before').animationName,
    speed: getComputedStyle(el, '::before').animationDuration,
    motes: el.querySelectorAll('.light-mote').length
  }))
  for (const [controller, label] of [['human','协同操作'],['handover','正在交接'],['codex','待命']]) {
    await setBoth(false, controller)
    await card.getByText(label, {exact:true}).waitFor()
    assert.equal(await rails.count(),1)
    assert.equal(await windowRails.count(),2)
    assert.equal(await rails.first().isVisible(),false)
    assert.equal(await windowRails.first().isVisible(),false)
  }
  await manager.page.screenshot({path:join(evidence,'idle-card.png')})
  const idleWindow = PNG.sync.read(await view.page.screenshot())
  for (const controller of ['codex','human']) {
    await setBoth(true, controller)
    await card.getByText('自动操作', {exact:true}).waitFor()
    await manager.page.locator('.bar-presence').filter({hasText:/^自动操作$/}).waitFor()
    await view.page.locator('.seat-mode-label').filter({hasText:/^自动操作$/}).waitFor()
    await rails.first().waitFor()
    await windowRails.first().waitFor()
    await view.page.locator('.tab-ai-flame').waitFor()
    const cardStyles = await rails.evaluateAll(styleOfRails)
    const windowStyles = await windowRails.evaluateAll(styleOfRails)
    assert.equal(cardStyles.length,1)
    assert.equal(windowStyles.length,2)
    assert.ok(cardStyles[0].motes >= 24 && windowStyles[0].motes >= 24)
    for (const rail of windowStyles.slice(1)) {
      assert.equal(rail.motes, 0)
      assert.notEqual(rail.motion, 'none')
    }
    const darkMoteBg = await view.page.locator('.control-lighting .light-mote').first().evaluate(el => getComputedStyle(el).backgroundImage)
    assert.ok(!darkMoteBg.includes('rgb(255, 255, 255)'), `dark mode mote must not use white: ${darkMoteBg}`)
    assert.equal(await manager.page.locator('.slot').nth(1).locator('.light-top').isVisible(),false)
    assert.deepEqual(await card.boundingBox(),bounds)
  }
  const geometry = await rails.evaluateAll(nodes => nodes.map(el => {
    const r = el.getBoundingClientRect()
    return {left:r.left, top:r.top, right:r.right, bottom:r.bottom}
  }))
  for (const r of geometry) assert.ok(r.left >= bounds.x && r.top >= bounds.y &&
    r.right <= bounds.x + bounds.width + 1 && r.bottom <= bounds.y + bounds.height + 1)
  assert.ok(Math.abs((geometry[0].right - geometry[0].left) - bounds.width) <= 4 &&
    Math.abs((geometry[0].bottom - geometry[0].top) - bounds.height) <= 4, JSON.stringify({bounds, geometry}))
  await manager.page.screenshot({path:join(evidence,'busy-card.png')})
  const busyWindow = PNG.sync.read(await view.page.screenshot({path:join(evidence,'busy-window.png')}))
  const scale = busyWindow.width / await view.page.evaluate(() => innerWidth)
  // Sample both straight rails, their curved join, the empty inner area, and the outer corner.
  for (const side of ['left', 'right']) {
    const redGain = (x, y) => {
      const column = Math.floor((side === 'left' ? x : busyWindow.width / scale - x) * scale)
      const row = Math.floor(busyWindow.height - y * scale)
      const offset = 4 * (row * busyWindow.width + column)
      return busyWindow.data[offset] - idleWindow.data[offset]
    }
    for (const [x,y] of [[3,22],[3,11],[6.5,6.5],[11,3],[22,3]]) {
      assert.ok(redGain(x,y) > 12, `missing ${side} curve at ${x},${y}`)
    }
    assert.ok(Math.abs(redGain(1,1)) < 10 && Math.abs(redGain(14,14)) < 10)
  }
  for (const surface of [manager, view]) {
    await surface.page.evaluate(() => window.nagi.savePreferences({theme:'light'}))
    await surface.page.locator('html[data-theme="light"]').waitFor()
  }
  assert.equal(await rails.first().evaluate(el => getComputedStyle(el).color), 'rgb(59, 130, 246)')
  assert.equal(await windowRails.first().evaluate(el => getComputedStyle(el).color), 'rgb(59, 130, 246)')
  assert.equal(await card.locator('.control').evaluate(el => getComputedStyle(el).color), 'rgb(29, 78, 216)')
  await card.screenshot({path:join(evidence,'day-automatic-card.png')})
  await view.page.screenshot({path:join(evidence,'day-automatic-window.png')})
  await setBoth(false,'human')
  await card.getByText('协同操作', {exact:true}).waitFor()
  const started = Date.now()
  const fadingRail = '.control-lighting[data-lit="false"] .light-top'
  for (const [surface,selector] of [[manager,'.slot:first-of-type ' + fadingRail],[view,fadingRail]]) {
    await surface.page.waitForFunction(selector => {
      const el = document.querySelector(selector)
      if (!el) return false
      const opacity = Number(getComputedStyle(el).opacity)
      const mote = el.querySelector('.light-mote')
      const running = getComputedStyle(el, '::before').animationPlayState === 'running' &&
        (!mote || getComputedStyle(mote).animationPlayState === 'running')
      return opacity > 0 && opacity < .9 && running
    }, selector)
  }
  await Promise.all([rails.first().waitFor({state:'hidden'}),windowRails.first().waitFor({state:'hidden'})])
  await view.page.locator('.tab-ai-flame').waitFor({state:'hidden'})
  const elapsed = Date.now() - started
  assert.ok(elapsed >= 2700,String(elapsed))
  await manager.page.screenshot({path:join(evidence,'human-takeover.png')})
  checks.push({name:'only AI operations light both surfaces with identical rails and fade',bounds,geometry,elapsed})
  for (const theme of ['light','dark']) {
    await view.page.evaluate(theme => window.nagi.savePreferences({theme}),theme)
    await view.page.waitForFunction(theme => document.documentElement.dataset.theme === theme,theme)
    const colors = await view.page.locator('.toolbar-close').evaluate(el => [getComputedStyle(el).color,getComputedStyle(el).backgroundColor])
    assert.notEqual(colors[0],colors[1])
    checks.push({theme,colors})
  }
  await writeFile(join(evidence,'checks.json'), JSON.stringify(checks,null,2)+'\n')
  console.log('PASS',checks.length,'desktop appearance checks')
} finally {
  await view?.close()
  await manager.close()
}
