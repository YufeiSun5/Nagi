export const overviewDefaultWidth = 440
export const overviewMinimumWidth = 380
export const overviewSettingsWidth = 680
export const overviewSettingsMinBesideWidth = 540
export const splitSidebarMinWidth = 290
export const splitStageMinWidth = 360
export const splitSplitterWidth = 4
export const splitSidebarDeskPadding = 56
export const splitSidebarCardMinWidth = 250
export const splitSidebarGridGap = 12
export const splitSidebarMultiColMinWidth = splitSidebarDeskPadding + splitSidebarCardMinWidth * 2 + splitSidebarGridGap

export function clampSplitSidebarWidth(desiredWidth: number, viewportWidth: number) {
  const maxWidth = Math.max(
    splitSidebarMinWidth,
    Math.floor(viewportWidth - splitSplitterWidth - splitStageMinWidth)
  )
  return Math.max(splitSidebarMinWidth, Math.min(maxWidth, Math.round(desiredWidth)))
}

export function splitSidebarColumnCount(sidebarWidth: number) {
  if (sidebarWidth < splitSidebarMultiColMinWidth) return 1
  const inner = Math.max(0, sidebarWidth - splitSidebarDeskPadding)
  return Math.max(1, Math.floor((inner + splitSidebarGridGap) / (splitSidebarCardMinWidth + splitSidebarGridGap)))
}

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
