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
  let original: { x: number; width: number; expanded: Electron.Rectangle } | undefined
  const canResize = () => !host.isMaximized() && !host.isFullScreen()
  const restore = () => {
    if (layout || !original || host.isFullScreen()) return
    const { width, x, expanded } = original
    const bounds = host.getBounds()
    // macOS can report zoomed after a programmatic expansion to the full work area.
    const stillExpanded = bounds.x === expanded.x && bounds.y === expanded.y &&
      bounds.width === expanded.width && bounds.height === expanded.height
    if (host.isMaximized() && !(process.platform === 'darwin' && stillExpanded)) return
    original = undefined
    host.setBounds({ ...bounds, x: bounds.x === expanded.x ? x : bounds.x, width })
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
        original ??= { x: bounds.x, width: bounds.width, expanded: host.getBounds() }
      }
    }
    return layout
  }
}
