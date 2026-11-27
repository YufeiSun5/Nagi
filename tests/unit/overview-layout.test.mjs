import assert from 'node:assert/strict'
import test from 'node:test'
import { overviewDefaultWidth, overviewSettingsWidth, planOverviewSettings } from '../../src/shared/overview-layout.ts'

const overview = { x: 24, y: 38, width: overviewDefaultWidth, height: 760 }
const display = { x: 0, y: 24, width: 1440, height: 900 }
const besideWidth = overviewDefaultWidth + overviewSettingsWidth

test('adds only the width missing for settings', () => {
  assert.deepEqual(planOverviewSettings(overview, display, true), { overviewWidth: overviewDefaultWidth, width: besideWidth })
  assert.deepEqual(planOverviewSettings({ ...overview, width: 860 }, display, true), {
    overviewWidth: overviewDefaultWidth, width: besideWidth
  })
})

test('keeps a manually narrower left list at its current width', () => {
  assert.deepEqual(planOverviewSettings({ ...overview, width: 400 }, display, true), {
    overviewWidth: 400, width: 400 + overviewSettingsWidth
  })
})

test('reserves the native window frame outside the two content columns', () => {
  const framed = { ...overview, width: overview.width + 16 }
  assert.deepEqual(planOverviewSettings(framed, display, true, overview.width), {
    overviewWidth: overview.width, width: besideWidth + 16
  })
})

test('keeps an already wide window and a window in a native fixed state intact', () => {
  const wide = { ...overview, width: besideWidth + 100 }
  assert.deepEqual(planOverviewSettings(wide, display, true), { overviewWidth: overviewDefaultWidth, width: wide.width })
  assert.deepEqual(planOverviewSettings(overview, display, false), { overviewWidth: overviewDefaultWidth, width: overview.width })
})

test('stops at the current display right edge even if another display is adjacent', () => {
  const beside = { ...display, x: -display.width }
  const onOtherDisplay = { ...overview, x: beside.x + overview.x }
  assert.equal(planOverviewSettings(onOtherDisplay, beside, true).width, besideWidth)
  const nearRightEdge = { ...onOtherDisplay, x: -overviewDefaultWidth - 5 }
  assert.equal(planOverviewSettings(nearRightEdge, beside, true).width, overview.width)
})

test('keeps the original rectangle when the screen or right-hand space is too narrow', () => {
  const small = { ...display, width: 1024 }
  const overlapsLeft = { ...overview, x: -10 }
  assert.equal(planOverviewSettings({ ...overview, x: 600 }, display, true).width, overview.width)
  assert.equal(planOverviewSettings(overview, small, true).width, overview.width)
  assert.equal(planOverviewSettings(overlapsLeft, display, true).width, overview.width)
})
