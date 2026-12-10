import assert from 'node:assert/strict'
import test from 'node:test'
import {
  clampSplitSidebarWidth,
  overviewDefaultWidth,
  overviewSettingsWidth,
  planOverviewSettings,
  splitSidebarColumnCount,
  splitSidebarMinWidth,
  splitSidebarMultiColMinWidth,
} from '../../src/shared/overview-layout.ts'

const overview = { x: 24, y: 38, width: overviewDefaultWidth, height: 760 }
const display = { x: 0, y: 24, width: 1440, height: 900 }
const besideWidth = overviewDefaultWidth + overviewSettingsWidth

test('adds only the width missing for settings', () => {
  assert.deepEqual(planOverviewSettings(overview, display, true), { overviewWidth: overviewDefaultWidth, width: besideWidth, x: overview.x })
  assert.deepEqual(planOverviewSettings({ ...overview, width: 570 }, display, true), {
    overviewWidth: 570, width: 570 + overviewSettingsWidth, x: overview.x
  })
})

test('keeps a manually narrower left list at its current width', () => {
  assert.deepEqual(planOverviewSettings({ ...overview, width: 400 }, display, true), {
    overviewWidth: 400, width: 400 + overviewSettingsWidth, x: overview.x
  })
})

test('reserves the native window frame outside the two content columns', () => {
  const framed = { ...overview, width: overview.width + 16 }
  assert.deepEqual(planOverviewSettings(framed, display, true, overview.width), {
    overviewWidth: overview.width, width: besideWidth + 16, x: overview.x
  })
})

test('keeps an already wide window and a window in a native fixed state intact', () => {
  const wide = { ...overview, width: besideWidth + 100 }
  assert.deepEqual(planOverviewSettings(wide, display, true), { overviewWidth: wide.width, width: wide.width, x: overview.x })
  assert.deepEqual(planOverviewSettings(overview, display, false), { overviewWidth: overviewDefaultWidth, width: overview.width, x: overview.x })
})

test('slides left within the current display when the drawer would cross its right edge', () => {
  const leftDisplay = { ...display, x: -display.width }
  const bounds = { ...overview, x: -overviewDefaultWidth - 5 }
  const layout = planOverviewSettings(bounds, leftDisplay, true)
  assert.equal(layout.width, besideWidth)
  assert.equal(layout.x + layout.width, 0)
})

test('fills the available work area on small screens and clamps an off-screen origin', () => {
  const small = { ...display, width: 1024 }
  assert.deepEqual(planOverviewSettings(overview, small, true), {
    overviewWidth: overview.width, width: 1024, x: 0
  })
  assert.equal(planOverviewSettings({ ...overview, x: -10 }, display, true).x, 0)
  const narrow = { ...small, width: 900 }
  assert.deepEqual(planOverviewSettings(overview, narrow, true), {
    overviewWidth: overview.width, width: overview.width, x: overview.x
  })
})

test('split sidebar allows dragging wide enough for multiple columns while reserving stage width', () => {
  assert.equal(splitSidebarMultiColMinWidth, 568)
  assert.equal(clampSplitSidebarWidth(200, 1440), splitSidebarMinWidth)
  assert.equal(clampSplitSidebarWidth(620, 1440), 620)
  assert.equal(clampSplitSidebarWidth(960, 1440), 960)
  assert.equal(clampSplitSidebarWidth(1400, 1440), 1076)
  assert.equal(clampSplitSidebarWidth(900, 820), 456)
  assert.equal(splitSidebarColumnCount(380), 1)
  assert.equal(splitSidebarColumnCount(567), 1)
  assert.equal(splitSidebarColumnCount(568), 2)
  assert.equal(splitSidebarColumnCount(830), 3)
  assert.equal(splitSidebarColumnCount(1092), 4)
})
