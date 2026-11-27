import { clipboard, Menu, type ContextMenuParams, type MenuItemConstructorOptions, type WebContents } from 'electron'
import { webUrl } from '../shared/contracts'
import type { Slots } from '../slots/service'

export function showPageMenu(service: Slots, contents: WebContents, params: ContextMenuParams,
  open: (url: string) => Promise<void>, onError: (error: unknown) => void) {
  const target = service.humanPageFor(contents)
  if (!target) return
  const { host } = target
  const urlAtClick = contents.getURL()
  const item = (label: string, action: () => void | Promise<void>, enabled = true): MenuItemConstructorOptions => ({
    label, enabled, click: () => {
      if (contents.isDestroyed() || contents.getURL() !== urlAtClick || service.humanPageFor(contents)?.host !== host) return
      void Promise.resolve().then(action).catch(onError)
    }
  })
  const groups: MenuItemConstructorOptions[][] = []
  if (webUrl.safeParse(params.linkURL).success) {
    const url = params.linkURL
    groups.push([item('在新标签页打开链接', () => open(url)), item('复制链接地址', () => clipboard.writeText(url)),
      item('链接另存为…', () => contents.downloadURL(url))])
  }
  if (params.mediaType === 'image') {
    const url = params.srcURL
    const images = [item('复制图片', () => contents.copyImageAt(params.x, params.y), params.hasImageContents)]
    if (webUrl.safeParse(url).success) images.push(item('在新标签页打开图片', () => open(url)),
      item('复制图片地址', () => clipboard.writeText(url)), item('图片另存为…', () => contents.downloadURL(url)))
    groups.push(images)
  }
  const { editFlags } = params
  if (params.isEditable) {
    groups.push([item('撤销', () => contents.undo(), editFlags.canUndo), item('重做', () => contents.redo(), editFlags.canRedo)])
    groups.push([item('剪切', () => contents.cut(), editFlags.canCut), item('复制', () => contents.copy(), editFlags.canCopy),
      item('粘贴', () => contents.paste(), editFlags.canPaste), item('全选', () => contents.selectAll(), editFlags.canSelectAll)])
  } else if (editFlags.canCopy && params.selectionText) {
    groups.push([item('复制', () => contents.copy()), item('全选', () => contents.selectAll(), editFlags.canSelectAll)])
  } else {
    const { navigationHistory } = contents
    groups.push([item('后退', () => navigationHistory.goBack(), navigationHistory.canGoBack()),
      item('前进', () => navigationHistory.goForward(), navigationHistory.canGoForward()), item('刷新', () => contents.reload())])
  }
  Menu.buildFromTemplate(groups.flatMap((group, index) => index ? [{ type: 'separator' }, ...group] : group))
    .popup({ window: host, frame: params.frame ?? undefined })
}
