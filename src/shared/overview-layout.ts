export const overviewDefaultWidth = 440
export const overviewMinimumWidth = 380
export const overviewSettingsWidth = 680
export const overviewSettingsMinBesideWidth = 540

type WindowBounds = { x: number; y: number; width: number; height: number }

export function planOverviewSettings(bounds: WindowBounds, workArea: WindowBounds, canResize: boolean, contentWidth = bounds.width) {
  const available = workArea.width - bounds.width
  if (!canResize || available < overviewSettingsMinBesideWidth) {
    return { overviewWidth: contentWidth, width: bounds.width, x: bounds.x }
  }
  const rightEdge = workArea.x + workArea.width
  const width = bounds.width + Math.min(available, overviewSettingsWidth)
  const x = Math.max(workArea.x, Math.min(bounds.x, rightEdge - width))
  return { overviewWidth: contentWidth, width, x }
}
