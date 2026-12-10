import assert from 'node:assert/strict'
import { overviewDefaultWidth, overviewMinimumWidth, overviewSettingsMinBesideWidth, overviewSettingsWidth } from '../../src/shared/overview-layout.ts'
import { desktopFixtureSlot, launchDesktopRenderer } from './fixtures/desktop-renderer.mjs'

const slots = [
  desktopFixtureSlot(5),
  desktopFixtureSlot(0),
  desktopFixtureSlot(3, { personal: true })
]
const state = { slots, profiles: [], takeover: null }
const { app, page, setState, close } = await launchDesktopRenderer({ state, preferences: { layout_mode: 'multi' } })
try {
  const getBounds = () => app.evaluate(() => globalThis.desktopFixture.host.getBounds())
  const workArea = await app.evaluate(() => globalThis.desktopFixture.workArea())
  const setBounds = (value) => app.evaluate((_electron, bounds) => globalThis.desktopFixture.host.setBounds(bounds), value)
  const settings = page.getByRole('dialog', { name: '设置' })
  const cardPositions = () => page.locator('.slot').evaluateAll((cards) => cards.map((card) => {
    const { x, y, width, height } = card.getBoundingClientRect()
    const preview = card.querySelector('.slot-preview').getBoundingClientRect()
    const chrome = card.querySelector('.slot-chrome').getBoundingClientRect()
    const content = card.querySelector('.preview-content').getBoundingClientRect()
    const footer = card.querySelector('.slot-footer').getBoundingClientRect()
    const actions = card.querySelector('.card-actions').getBoundingClientRect()
    return { cell: Number(card.dataset.cell), x, y, width, height,
      browserCard: chrome.width === preview.width && content.top === chrome.bottom && footer.top > content.top && footer.width === chrome.width,
      actionsFit: actions.bottom <= footer.top && actions.top >= chrome.bottom }
  }))
  const mode = () => settings.evaluate((panel) => ({
    beside: panel.dataset.beside === 'true', modal: panel.matches(':modal'),
    x: panel.getBoundingClientRect().x, right: panel.getBoundingClientRect().right, windowWidth: innerWidth
  }))
  const openSettings = async () => {
    await page.getByRole('button', { name: '设置', exact: true }).evaluate((button) => button.click())
    await settings.waitFor()
  }
  const checkWidth = async (width) => page.waitForFunction((expected) => innerWidth === expected, width)
  const closeSettings = async (width, escape = false) => {
    if (escape) await page.keyboard.press('Escape')
    else await settings.getByRole('button', { name: '关闭设置' }).evaluate((button) => button.click())
    await settings.waitFor({ state: 'hidden' })
    await checkWidth(width)
  }

  const initial = await getBounds()
  assert.equal(initial.height, workArea.height)
  assert.equal(initial.width, Math.min(overviewDefaultWidth, workArea.width))
  await page.locator('.slot').last().waitFor()
  const initialCards = await cardPositions()
  const ratio = 356 / 252
  assert.ok(initialCards.every(card => Math.abs(card.height - card.width / ratio) < 1))
  if (initial.height >= 980) {
    assert.ok(initialCards[2].y + initialCards[2].height <= initial.height)
    console.log('Default window and third complete card:', initial.width, initial.height, initialCards[2])
  }
  assert.deepEqual(initialCards.map((card) => card.cell), [0, 3, 5])
  assert.equal(new Set(initialCards.map((card) => card.x)).size, 1)
  assert.ok(initialCards.every((card) => card.browserCard && card.actionsFit && card.width > card.height))
  assert.ok(initialCards[0].y < initialCards[1].y && initialCards[1].y < initialCards[2].y)
  if (initial.height >= initialCards[2].y + initialCards[2].height + initialCards[1].y - initialCards[0].y) {
    await setState({...state, slots:[...slots,desktopFixtureSlot(2)]})
    await page.waitForFunction(() => document.querySelectorAll('.slot').length === 4)
    const fourth = (await cardPositions())[3]
    assert.ok(fourth.y + fourth.height <= initial.height)
    console.log('Four complete cards, last bottom:', fourth.y + fourth.height, 'of', initial.height)
  }
  await setState({ ...state, slots: [slots[0], slots[1]] })
  await page.waitForFunction(() => document.querySelectorAll('.slot').length === 2)
  const compact = await cardPositions()
  assert.deepEqual(compact[0], initialCards[0])
  assert.deepEqual(compact[1], { ...initialCards[1], cell: 5 })
  await setState(state)
  await page.waitForFunction(() => document.querySelectorAll('.slot').length === 3)

  const besideWidth = overviewDefaultWidth + overviewSettingsWidth
  const narrowWidth = Math.min(overviewMinimumWidth, initial.width)
  if (workArea.width >= narrowWidth + overviewSettingsWidth) {
    const narrow = { ...initial, x: workArea.x, width: narrowWidth }
    await setBounds(narrow)
    await checkWidth(narrow.width)
    const originalCards = await cardPositions()
    await openSettings()
    await checkWidth(narrow.width + overviewSettingsWidth)
    await page.waitForFunction(() => document.querySelector('.settings-drawer')?.dataset.beside === 'true')
    assert.deepEqual(await getBounds(), { ...narrow, width: narrow.width + overviewSettingsWidth })
    assert.deepEqual(await cardPositions(), originalCards)
    assert.deepEqual(await mode(), {
      beside: true, modal: false, x: narrow.width, right: narrow.width + overviewSettingsWidth,
      windowWidth: narrow.width + overviewSettingsWidth
    })
    await closeSettings(narrow.width, true)
    assert.deepEqual(await getBounds(), narrow)
    assert.deepEqual(await cardPositions(), originalCards)
  }

  if (workArea.width >= besideWidth) {
    const twoCol = { ...initial, x: workArea.x, width: 760 }
    await setBounds(twoCol)
    await checkWidth(twoCol.width)
    const twoColCards = await cardPositions()
    assert.equal(new Set(twoColCards.map((card) => Math.round(card.x))).size, 2)
    assert.equal(Math.round(twoColCards[0].y), Math.round(twoColCards[1].y))
    assert.ok(twoColCards[2].y > twoColCards[0].y)
    assert.ok(twoColCards.every((card) => card.browserCard && card.actionsFit && card.width > card.height))

    const wide = { ...initial, x: workArea.x, width: besideWidth }
    await setBounds(wide)
    await checkWidth(wide.width)
    const wideCards = await cardPositions()
    assert.equal(new Set(wideCards.map((card) => Math.round(card.x))).size, 3)
    assert.equal(new Set(wideCards.map((card) => Math.round(card.y))).size, 1)
    assert.ok(wideCards.every((card) => card.browserCard && card.actionsFit && card.width > card.height))
    if (workArea.width - wide.width >= overviewSettingsMinBesideWidth) {
      const expandedWidth = Math.min(workArea.width, wide.width + overviewSettingsWidth)
      await openSettings()
      await checkWidth(expandedWidth)
      assert.deepEqual(await getBounds(), { ...wide, width: expandedWidth })
      assert.deepEqual(await cardPositions(), wideCards)
      assert.deepEqual(await mode(), {
        beside: true, modal: false, x: wide.width, right: expandedWidth, windowWidth: expandedWidth
      })
      await closeSettings(wide.width)
      assert.deepEqual(await getBounds(), wide)
    }
  }

  const atRightEdge = { ...initial, x: workArea.x + workArea.width - narrowWidth, width: narrowWidth }
  await setBounds(atRightEdge)
  await checkWidth(atRightEdge.width)
  const narrowCards = await cardPositions()
  await openSettings()
  if (workArea.width - narrowWidth >= overviewSettingsMinBesideWidth) {
    const width = Math.min(workArea.width, narrowWidth + overviewSettingsWidth)
    await checkWidth(width)
    assert.deepEqual(await getBounds(), { ...atRightEdge, x: workArea.x + workArea.width - width, width })
    assert.deepEqual(await mode(), { beside: true, modal: false, x: narrowWidth, right: width, windowWidth: width })
  } else {
    assert.deepEqual(await getBounds(), atRightEdge)
    assert.deepEqual(await mode(), { beside: false, modal: true, x: 0, right: narrowWidth, windowWidth: narrowWidth })
  }
  assert.deepEqual(await cardPositions(), narrowCards)
  await closeSettings(atRightEdge.width)
  assert.deepEqual(await getBounds(), atRightEdge)
  console.log('Multi-window overview and settings geometry passed on isolated Electron.')

  if (workArea.width >= 1120) {
    await setBounds({ ...initial, width: 1120 })
    await checkWidth(1120)
    await app.evaluate(() => globalThis.desktopFixture.host.webContents.send('desk:window-layout-changed', { mode: 'split', sidebarWidth: 380 }))
    const splitter = page.getByRole('separator')
    const stage = page.locator('.workspace-stage')
    await splitter.waitFor()
    assert.equal(new Set((await cardPositions()).map(card => card.x)).size, 1)
    const { x, y, width } = await splitter.boundingBox()
    await page.mouse.move(x + width / 2, y + 100)
    await page.mouse.down()
    await page.mouse.move(x + 300, y + 100)
    await page.mouse.up()
    assert.equal(new Set((await cardPositions()).map(card => card.x)).size, 2)
    assert.ok((await stage.boundingBox()).width >= 360)
    await setBounds({ ...initial, width: 900 })
    await checkWidth(900)
    await page.waitForFunction(() => document.querySelector('.workspace-stage').clientWidth >= 359)
    assert.equal(new Set((await cardPositions()).map(card => card.x)).size, 1)
    console.log('Split sidebar adds a second column on drag and retracts on resize.')
  }
} finally {
  await close()
}
