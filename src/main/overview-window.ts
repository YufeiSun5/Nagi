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
  let restoreWidth: number | undefined
  const canResize = () => !host.isMaximized() && !host.isFullScreen()
  const restore = () => {
    if (layout || restoreWidth === undefined || !canResize()) return
    const width = restoreWidth
    restoreWidth = undefined
    const bounds = host.getBounds()
    if (bounds.width !== width) host.setBounds({ ...bounds, width })
  }
  host.on('unmaximize', restore)
  host.on('leave-full-screen', restore)
  return (open: boolean) => {
    if (!open) {
      layout = undefined
      restore()
      return null
    }
    if (!layout) {
      const bounds = host.getBounds()
      const workArea = screen.getDisplayMatching(bounds).workArea
      const { overviewWidth, width } = planOverviewSettings(bounds, workArea, canResize(), host.getContentBounds().width)
      layout = { overviewWidth }
      if (width !== bounds.width) {
        host.setBounds({ ...bounds, width })
        if (host.getBounds().width !== bounds.width) restoreWidth ??= bounds.width
      }
    }
    return layout
  }
}
