import type { Area } from '../shared/contracts'
import { browserChromeSize } from '../shared/desktop.ts'

type Size = Pick<Area, 'width' | 'height'>

function besideOverview(frame: Size, workArea: Area, chrome: Size, overview: Area) {
  const right = workArea.x + workArea.width
  const overviewLeft = Math.max(workArea.x, Math.min(overview.x, right))
  const overviewRight = Math.max(workArea.x, Math.min(overview.x + overview.width, right))
  const widthAtFullHeight = frame.width * Math.min(1, (workArea.height - chrome.height) / frame.height)
  const minDockWidth = frame.width >= frame.height ? 520 : 320
  const usableWidth = Math.min(minDockWidth, Math.max(1, Math.round(widthAtFullHeight))) + chrome.width
  if (right - overviewRight >= usableWidth) {
    return { ...workArea, x: overviewRight, width: right - overviewRight }
  }
  if (overviewLeft - workArea.x >= usableWidth) {
    return { ...workArea, width: overviewLeft - workArea.x }
  }
}

export function planSeatWindow(frame: Size, workArea: Area, nativeChrome: Size,
  { overview, current }: { overview?: Area; current?: Area } = {}) {
  const chrome = {
    width: nativeChrome.width + browserChromeSize.width,
    height: nativeChrome.height + browserChromeSize.height
  }
  const dock = overview && besideOverview(frame, workArea, chrome, overview)
  if (dock) return { bounds: dock, aspectRatio: 0 }
  const scale = Math.min(1, Math.max(1, workArea.width - chrome.width) / frame.width,
    Math.max(1, workArea.height - chrome.height) / frame.height)
  const pageWidth = Math.max(1, Math.round(frame.width * scale))
  const pageHeight = Math.max(1, Math.round(frame.height * scale))
  // Use the fit of the rounded content area as well, so the native page can
  // occupy the same pixels as its read-only image after taking over.
  const nativeScale = Math.min(1, pageWidth / frame.width, pageHeight / frame.height)
  const width = Math.max(1, Math.round(frame.width * nativeScale)) + chrome.width
  const height = Math.max(1, Math.round(frame.height * nativeScale)) + chrome.height
  const center = current ?? workArea
  return {
    bounds: {
      x: Math.max(workArea.x, Math.min(workArea.x + workArea.width - width, Math.round(center.x + (center.width - width) / 2))),
      y: Math.max(workArea.y, Math.min(workArea.y + workArea.height - height, Math.round(center.y + (center.height - height) / 2))),
      width,
      height
    },
    aspectRatio: frame.width / frame.height
  }
}
