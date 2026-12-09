import { type BrowserWindow, screen } from 'electron'
import { overviewDefaultWidth, overviewMinimumWidth, planOverviewSettings } from '../shared/overview-layout'

export function overviewWindowOptions() {
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
  const width = Math.min(overviewDefaultWidth, area.width)
  const height = area.height
  return {
    x: area.x,
    y: area.y,
    width, height,
    minWidth: Math.min(overviewMinimumWidth, width),
    minHeight: Math.min(520, height)
  }
}

export function overviewSettingsLayout(host: BrowserWindow) {
  let layout: { overviewWidth: number } | undefined
  let original: { x: number; width: number; expandedX: number } | undefined
  const canResize = () => !host.isMaximized() && !host.isFullScreen()
  const restore = () => {
    if (layout || !original || !canResize()) return
    const { width, x, expandedX } = original
    original = undefined
    const bounds = host.getBounds()
    host.setBounds({ ...bounds, x: bounds.x === expandedX ? x : bounds.x, width })
  }
  host.on('unmaximize', restore)
  host.on('leave-full-screen', restore)
  return (open: boolean) => {
    if (!open) {
      layout = undefined
      restore()
      return { overviewWidth: host.getContentBounds().width }
    }
    if (!layout) {
      const bounds = host.getBounds()
      const workArea = screen.getDisplayMatching(bounds).workArea
      const { overviewWidth, width, x } = planOverviewSettings(bounds, workArea, canResize(), host.getContentBounds().width)
      layout = { overviewWidth }
      if (width !== bounds.width) {
        host.setBounds({ ...bounds, x, width })
        original ??= { x: bounds.x, width: bounds.width, expandedX: host.getBounds().x }
      }
    }
    return layout
  }
}
