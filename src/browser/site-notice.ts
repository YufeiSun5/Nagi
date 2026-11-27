// 隔离环境只向宿主报告固定分类。网页正文、表单值和按钮参数都留在页面内。
export const noticeWorld = 'NagiTopNotice'
export const noticeBinding = '__nagiTopNotice'
export const noticeLabels = {
  session_expired: '会话失效，需重新登录', application_stopped: '应用已停止',
  operation_failed: '操作失败', loading: '页面持续加载中', notification: '页面通知'
} as const
export type NoticeCode = keyof typeof noticeLabels
export type SiteNotice = { code: NoticeCode; blocking: boolean }

function watch(binding: string, wos: boolean) {
  if (window !== window.top) return
  const emit = (globalThis as unknown as Record<string, (value: string) => void>)[binding]
  const modals = '.el-message-box,.el-dialog,[role=alertdialog],[role=dialog],dialog[open],.layui-layer-dialog'
  const toasts = '.el-message,.el-notification,[role=alert]'
  const selector = modals + ',' + toasts
  let loadingSince: number | undefined
  let due: number | undefined
  const nested = new Map<Document, MutationObserver>()
  const watched = wos ? selector + ',iframe,.el-loading-mask' : selector
  // 只沿实际覆盖视口中心的同源 frame 检查遮罩。后台标签或隐藏 iframe 不参与当前席位状态。
  function loadingAtCenter() {
    const chain = new Set<Document>()
    let doc: Document | null = document
    let x = innerWidth / 2, y = innerHeight / 2
    let blocked = false
    while (doc && !chain.has(doc) && chain.size < 12) {
      chain.add(doc)
      const hit: Element | null = doc.elementFromPoint(x, y)
      if (!hit) break
      const mask = hit.closest('.el-loading-mask')
      if (mask && mask.getBoundingClientRect().width >= innerWidth / 2 &&
          mask.getBoundingClientRect().height >= innerHeight / 2) { blocked = true; break }
      if (hit.tagName !== 'IFRAME') break
      const frame = hit as HTMLIFrameElement
      const bounds = frame.getBoundingClientRect()
      x = (x - bounds.left) * frame.offsetWidth / bounds.width - frame.clientLeft
      y = (y - bounds.top) * frame.offsetHeight / bounds.height - frame.clientTop
      try { doc = frame.contentDocument } catch { break }
    }
    for (const [child, observer] of nested) if (!chain.has(child)) {
      observer.disconnect(); child.removeEventListener('load', frameLoaded, true); nested.delete(child)
    }
    for (const child of chain) if (child !== document && !nested.has(child)) {
      nested.set(child, observeDocument(child))
      child.addEventListener('load', frameLoaded, true)
    }
    return blocked
  }
  const frameLoaded = (event: Event) => { if ((event.target as Element)?.tagName === 'IFRAME') schedule() }
  let last = ''
  let candidates = new Set<Element>()
  let timer: number | undefined
  function inspect() {
    timer = undefined
    let next = ''
    candidates = new Set(document.querySelectorAll<HTMLElement>(selector))
    for (const node of candidates) {
      if (!(node instanceof HTMLElement)) continue
      if (!node.getClientRects().length || node.closest('[hidden],[aria-hidden=true]') ||
          !node.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue
      const text = node.innerText.trim().slice(0, 400)
      if (!text) continue
      if (node.matches(modals)) {
        if (wos && /会话失效|会话失败/.test(text) && /无法连接到云|退出登录页/.test(text)) {
          next = 'session_expired'; break
        }
        if (wos && /应用已?停止/.test(text)) next = 'application_stopped'
        else if (!next || next === 'notification') {
          if (/保存失败|提交失败|更新失败|部署失败|未知错误/.test(text)) next = 'operation_failed'
        }
      } else if (!next) next = 'notification'
    }
    const loading = wos && loadingAtCenter()
    if (loading) {
      loadingSince ??= performance.now()
      const remaining = 1500 - (performance.now() - loadingSince)
      if (remaining <= 0) { if (!next || next === 'notification') next = 'loading' }
      else if (due === undefined) due = window.setTimeout(() => { due = undefined; schedule() }, remaining)
    } else {
      loadingSince = undefined
      clearTimeout(due); due = undefined
    }
    if (next !== last) { last = next; emit(next) }
  }
  function schedule() {
    if (timer === undefined) timer = window.setTimeout(inspect, 35)
  }
  // 动画结束时再判可见性，避免透明弹窗留在 DOM 中被误报。
  // 页面中的表格和图表可能一直刷新。只有通知自身、其祖先或新插入的通知才需要重读。
  const relevant = (record: MutationRecord) => {
    const target = record.target.nodeType === 1 ? record.target as Element : record.target.parentElement
    if (target?.closest(watched) || (wos && record.type === 'attributes' && target?.querySelector('iframe,.el-loading-mask'))) return true
    for (const candidate of candidates) {
      if (!candidate.isConnected || (record.type === 'attributes' && target?.contains(candidate))) return true
    }
    return [...record.addedNodes, ...record.removedNodes].some(node => node.nodeType === 1 &&
      ((node as Element).matches(watched) || (node as Element).querySelector(watched)))
  }
  function observeDocument(doc: Document) {
    const observer = new MutationObserver(records => { if (timer === undefined && records.some(relevant)) schedule() })
    observer.observe(doc, { childList: true, subtree: true, characterData: true, attributes: true,
      attributeFilter: ['class','style','hidden','aria-hidden','open','role'] })
    return observer
  }
  observeDocument(document)
  if (wos) document.addEventListener('load', frameLoaded, true)
  const animationEnded = (event: Event) => {
    if (event.target instanceof Element && [...candidates].some(node => node.contains(event.target as Element) ||
        (event.target as Element).contains(node))) schedule()
  }
  document.addEventListener('transitionend', animationEnded, true)
  document.addEventListener('animationend', animationEnded, true)
  window.addEventListener('pageshow', schedule)
  schedule()
}
export const noticeSource = (wos: boolean) =>
  '(' + watch.toString() + ')(' + JSON.stringify(noticeBinding) + ',' + JSON.stringify(wos) + ')'
