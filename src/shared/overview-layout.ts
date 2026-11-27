export const overviewDefaultWidth = 440
export const overviewMinimumWidth = 380
export const overviewSettingsWidth = 680

type WindowBounds = { x: number; y: number; width: number; height: number }

export function planOverviewSettings(bounds: WindowBounds, workArea: WindowBounds, canResize: boolean, contentWidth = bounds.width) {
  const overviewWidth = Math.min(contentWidth, overviewDefaultWidth)
  const frameWidth = Math.max(0, bounds.width - contentWidth)
  const besideWidth = frameWidth + overviewWidth + overviewSettingsWidth
  const rightEdge = workArea.x + workArea.width
  const canExpand = canResize && bounds.x >= workArea.x && bounds.x + besideWidth <= rightEdge
  const width = canExpand ? Math.max(bounds.width, besideWidth) : bounds.width
  return { overviewWidth, width }
}
