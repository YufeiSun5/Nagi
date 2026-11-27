import type { Page } from '../browser/page'

export const rootGroupLabel = '盛云_孙宇飞_根组'
const modelingLabel = '建模系统'
type RouteAction = 'desktop' | 'modeling_tab' | 'modeling_card' | 'group'
export type ModelingState = {
  phase: 'desktop' | 'wellin_fusion' | 'modeling' | 'group'
  desktop_verified: boolean
  modeling_selected: boolean
  group_observed: boolean
  group_selected: boolean
  blocked: boolean
  loading: boolean
  action: RouteAction | null
  point: { x: number; y: number } | null
}

export function readModelingState(page: Page, origin: string, desktop: { hash: string; selector: string; text: string }) {
  return page.evaluate<ModelingState | null>(`(() => {
    if (window !== window.top || location.origin !== ${JSON.stringify(origin)}) return null
    const desktop = ${JSON.stringify(desktop)}, groupLabel = ${JSON.stringify(rootGroupLabel)}, modeling = ${JSON.stringify(modelingLabel)}
    const visible = el => el.getClientRects().length > 0 && el.checkVisibility({visibilityProperty:true, opacityProperty:true})
    const text = el => (el.innerText || '').trim()
    const elements = (root, selector) => [...root.querySelectorAll(selector)].filter(visible)
    const documents = [{ doc: document, parents: [] }]
    for (let index = 0; index < documents.length && documents.length < 40; index++) {
      const { doc, parents } = documents[index]
      for (const frame of elements(doc, 'iframe')) {
        if (documents.length >= 40) break
        try {
          if (frame.contentDocument?.location.origin === location.origin) {
            documents.push({ doc: frame.contentDocument, parents: [...parents, frame] })
          }
        } catch {}
      }
    }
    const hit = el => {
      if (!el || el.closest('[disabled],[aria-disabled="true"],.is-disabled') || !visible(el)) return null
      const rect = el.getBoundingClientRect()
      let x = rect.left + rect.width / 2, y = rect.top + rect.height / 2
      if (!el.contains(el.ownerDocument.elementFromPoint(x, y))) return null
      let win = el.ownerDocument.defaultView
      while (win !== window) {
        const iframe = win.frameElement
        if (!iframe) return null
        const bounds = iframe.getBoundingClientRect()
        x += bounds.left + iframe.clientLeft
        y += bounds.top + iframe.clientTop
        if (iframe.ownerDocument.elementFromPoint(x, y) !== iframe) return null
        win = iframe.ownerDocument.defaultView
      }
      return {x, y}
    }
    const blocker = 'dialog[open], [role=alertdialog], [aria-modal=true], .el-overlay, .v-modal, .modal-backdrop'
    const editor = '.monaco-editor, [page-name*="编辑器"], .ace_editor'
    const blocked = documents.some(({doc}) => elements(doc, blocker + ',' + editor)
      .some(el => el.ownerDocument.defaultView.getComputedStyle(el).pointerEvents !== 'none'))
    const loading = documents.some(({doc}) => elements(doc, '.el-loading-mask').length > 0)
    const tabs = root => elements(root, '[role=tab]').filter(el => el.closest('[page-name]') === root)
    const roots = documents.flatMap(({doc}) => elements(doc, '[page-name="首页"]')
      .filter(root => text(root).includes('WellinFusion') && tabs(root).some(el => text(el) === '首页')))
    const desktopCards = location.hash === desktop.hash && desktop.text === 'WellinFusion'
      ? elements(document, desktop.selector).filter(el => text(el) === 'WellinFusion') : []
    const desktopVerified = desktopCards.length === 1 && hit(desktopCards[0]) !== null
    const state = {
      phase: 'desktop', desktop_verified: desktopVerified, modeling_selected: false,
      group_observed: false, group_selected: false, blocked: blocked || roots.length > 1, loading, action: null, point: null
    }
    const action = (kind, target) => {
      state.action = kind
      state.point = hit(target)
      return state
    }
    if (roots.length !== 1) return desktopVerified ? action('desktop', desktopCards[0]) : state
    state.phase = 'wellin_fusion'
    const root = roots[0]
    const nativeTabs = tabs(root)
    const targetTabs = nativeTabs.filter(el => text(el) === modeling)
    const selectedTabs = nativeTabs.filter(el => el.classList.contains('is-active') || el.getAttribute('aria-selected') === 'true')
    if (targetTabs.length > 1 || selectedTabs.length > 1) { state.blocked = true; return state }
    if (targetTabs.length === 1 && selectedTabs[0] !== targetTabs[0]) return action('modeling_tab', targetTabs[0])
    if (!targetTabs.length) {
      if (selectedTabs.length !== 1 || text(selectedTabs[0]) !== '首页') return state
      const labels = elements(root, '*').filter(el => el.childElementCount === 0 && text(el) === modeling && !el.closest('[role=tab]'))
      const entries = new Set()
      for (const label of labels) {
        for (let ancestor = label.parentElement; ancestor && ancestor !== root; ancestor = ancestor.parentElement) {
          const buttons = elements(ancestor, 'button, [role=button]').filter(el => text(el) === '进入')
          if (buttons.length === 1) entries.add(buttons[0])
          if (buttons.length) break
        }
      }
      if (entries.size === 1) return action('modeling_card', [...entries][0])
      if (entries.size > 1) state.blocked = true
      return state
    }
    state.modeling_selected = true
    state.phase = 'modeling'
    const scopes = [root, ...documents.filter(({parents}) => parents.some(frame => root.contains(frame))).map(({doc}) => doc)]
    const panes = scopes.flatMap(scope => elements(scope, '[page-name="建模系统_框架页面"]'))
    const treeRanges = panes.flatMap(pane => [pane,
      ...documents.filter(({parents}) => parents.some(frame => pane.contains(frame))).map(({doc}) => doc)])
    const eligible = treeRanges.filter(range => {
      const content = text(range.body ?? range)
      return content.includes('模型列表') && /建模分组|数据模型分组/.test(content)
    })
    const treeNode = el => el.closest('.el-tree-node, [role=treeitem]')
    const labels = eligible.flatMap(range =>
      elements(range, '.el-tree-node__content, .el-tree-node__label, .treeNodeLabel, [role=treeitem] > [data-tree-label]'))
    const targets = new Map()
    for (const label of labels) {
      const node = treeNode(label)
      if (node && text(label) === groupLabel) targets.set(node, label.closest('.el-tree-node__content') ?? label)
    }
    const selection = new Set(eligible.flatMap(range => elements(range, '.el-tree-node.is-current, [role=treeitem][aria-selected=true]')))
    state.group_observed = targets.size === 1
    const [entry] = targets
    // Element can start with its system root selected before a business group is chosen.
    const selected = selection.size === 1 ? [...selection][0] : null
    const systemRoots = new Set(labels.filter(label => text(label) === '根组').map(treeNode).filter(Boolean))
    const defaultParent = !!(entry && selected && selected !== entry[0] && systemRoots.size === 1 &&
      systemRoots.has(selected) && selected.contains(entry[0]) &&
      !selected.parentElement?.closest('.el-tree-node, [role=treeitem]'))
    if (targets.size > 1 || (!defaultParent && [...selection].some(node => node !== entry?.[0]))) {
      state.blocked = true
      return state
    }
    if (!entry) return state
    state.group_selected = selection.has(entry[0])
    if (state.group_selected) { state.phase = 'group'; return state }
    return action('group', entry[1])
  })()`)
}
