import assert from 'node:assert/strict'
import { test } from 'node:test'
import { planSeatWindow } from '../../src/main/seat-window-bounds.ts'
import { browserPageBounds } from '../../src/shared/desktop.ts'

const seatWindowBounds = (...args) => planSeatWindow(...args).bounds

test('横屏有空间时保持画面的原始像素尺寸，并预留所有边框', () => {
  const native = { width: 12, height: 28 }
  const area = { x: 0, y: 25, width: 2560, height: 1440 }
  const result = seatWindowBounds({ width: 1920, height: 1080 }, area, native)
  assert.deepEqual(result, { x: 310, y: 144, width: 1940, height: 1202 })
  assert.deepEqual(browserPageBounds(result.width - native.width, result.height - native.height),
    { x: 4, y: 90, width: 1920, height: 1080 })
})

test('竖屏按高度等比缩小，并使用有负坐标的当前显示器', () => {
  const area = { x: -700, y: -100, width: 700, height: 734 }
  const result = seatWindowBounds({ width: 720, height: 1280 }, area, { width: 0, height: 0 })
  assert.deepEqual(result, { x: -534, y: -100, width: 368, height: 734 })
})

test('小屏按宽度等比缩小，同时将原窗口位置限制在工作区', () => {
  const area = { x: 39, y: 25, width: 394, height: 405 }
  const current = { x: 1650, y: 880, width: 1920, height: 1080 }
  assert.deepEqual(seatWindowBounds({ width: 1920, height: 1080 }, area, { width: 2, height: 20 }, { current }),
    { x: 39, y: 100, width: 394, height: 330 })
})

test('右侧足够时填满至右屏边及工作区上下沿，支持负屏幕坐标', () => {
  const area = { x: -2560, y: 64, width: 2560, height: 1440 }
  const overview = { x: -2536, y: 110, width: 440, height: 860 }
  assert.deepEqual(planSeatWindow({ width: 1920, height: 1080 }, area, { width: 0, height: 0 }, { overview }),
    { bounds: { x: -2096, y: 64, width: 2096, height: 1440 }, aspectRatio: 0 })
})

test('右侧不足时从左屏边填满至管理窗，垂直仍使用整高', () => {
  const area = { x: 100, y: 40, width: 1600, height: 900 }
  const overview = { x: 1120, y: 90, width: 440, height: 700 }
  assert.deepEqual(seatWindowBounds({ width: 720, height: 1280 }, area, { width: 0, height: 0 }, { overview }),
    { x: 100, y: 40, width: 1020, height: 900 })
})

test('可容纳完整竖屏时优先用较窄的右侧', () => {
  const area = { x: 10, y: 20, width: 1200, height: 800 }
  const overview = { x: 650, y: 20, width: 345, height: 520 }
  assert.deepEqual(seatWindowBounds({ width: 320, height: 1600 }, area, { width: 0, height: 0 }, { overview }),
    { x: 995, y: 20, width: 215, height: 800 })
})

test('两侧都不足时沿用原整屏适配', () => {
  const area = { x: 0, y: 40, width: 760, height: 540 }
  const overview = { x: 160, y: 60, width: 440, height: 520 }
  const args = [{ width: 1920, height: 1080 }, area, { width: 0, height: 0 }]
  assert.deepEqual(seatWindowBounds(...args, { overview }), seatWindowBounds(...args))
})

test('即使管理窗移低了，右侧的外框仍使用工作区上下沿', () => {
  const area = { x: -20, y: 40, width: 960, height: 640 }
  const overview = { x: 0, y: 650, width: 400, height: 520 }
  assert.deepEqual(seatWindowBounds({ width: 1920, height: 1080 }, area, { width: 0, height: 0 }, { overview }),
    { x: 400, y: 40, width: 540, height: 640 })
})

test('整数取整后接管可沿用原画面边界', () => {
  const area = { x: 0, y: 0, width: 1710, height: 1100 }
  const result = seatWindowBounds({ width: 1920, height: 1080 }, area, { width: 0, height: 0 })
  assert.deepEqual(browserPageBounds(result.width, result.height), { x: 4, y: 90, width: 1701, height: 957 })
})
