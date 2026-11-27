export type StateFilter = {
  region?: string; role?: string; name?: string; record?: string; field?: string
  include_value?: boolean; limit?: number; max_text?: number; after?: string
}

export type StateCheck = { query: StateFilter; equals?: string; absent?: boolean }
export type StateGuard = {
  frame_path: string; anchor_selector: string
  identity: { selector?: string; source: 'text' | 'value' | 'attribute'; expected: string; attribute?: string }
  control?: { selector: string; name: string }
  fields?: { name: string; selector: string }[]
}
export type StateOperation = 'query' | 'checks' | 'resolve' | 'guard' | 'bounds' | 'metrics'
export const stateWorld = 'nagi-page-state'
export const stateBinding = '__nagiDocumentState'

function install(binding: string, verifiedOrigin?: string) {
  try {
    if (!/^https?:$/.test(location.protocol) || (verifiedOrigin ?? window.top?.location.origin) !== location.origin) return
  } catch { return }
  if (Object.hasOwn(globalThis, binding)) return

  const doc = [...crypto.getRandomValues(new Uint32Array(3))].map(n => n.toString(16).padStart(8, '0')).join('')
  const landmarks = 'main,nav,aside,section,[role=region],[role=grid],[role=table],table,form,dialog,[role=dialog],[role=alertdialog]'
  const controls = 'button,a[href],input,select,textarea,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=combobox],[role=textbox],[role=alert],[role=status],output,h1,h2,h3,h4,h5,h6,tr,[role=row],td,[role=gridcell]'
  const editor = '.monaco-editor,.ace_editor,.cm-editor,[contenteditable]:not([contenteditable=false])'
  const sensitive = /password|passcode|otp|token|secret|credential|cookie|api.?key|密码|口令|令牌|验证码/i
  const ids = new WeakMap<Element, number>()
  let next = 0
  const id = (node: Element) => {
    let number = ids.get(node)
    if (!number) { number = ++next; ids.set(node, number) }
    return number
  }
  const regionRef = (node: Element) => doc + '.r' + id(node)
  const text = (value: string | null | undefined, n = 160) => (value ?? '').trim().replace(/\s+/g, ' ').slice(0, n)
  const visible = (node: Element) => node.isConnected && node.getClientRects().length > 0 &&
    !node.closest('[hidden],[aria-hidden="true"]') && node.checkVisibility({visibilityProperty: true, opacityProperty: true})
  const localHit = (node: Element) => {
    const r = node.getBoundingClientRect()
    const x = (Math.max(0, r.left) + Math.min(innerWidth, r.right)) / 2
    const y = (Math.max(0, r.top) + Math.min(innerHeight, r.bottom)) / 2
    return r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight &&
      node.contains(document.elementFromPoint(x, y)) ? { x, y } : null
  }
  const role = (node: Element) => {
    const explicit = node.getAttribute('role')?.split(/\s+/)[0]
    if (explicit) return explicit
    if (node instanceof HTMLInputElement) {
      if (['button', 'submit', 'reset'].includes(node.type)) return 'button'
      if (['checkbox', 'radio'].includes(node.type)) return node.type
      return 'textbox'
    }
    if (/^H[1-6]$/.test(node.tagName)) return 'heading'
    return ({ BUTTON: 'button', SUMMARY: 'button', A: 'link', SELECT: 'combobox', TEXTAREA: 'textbox',
      TR: 'row', TD: 'cell', OUTPUT: 'status' } as Record<string, string>)[node.tagName] ?? ''
  }
  const label = (node: Element) => {
    const labelled = node.getAttribute('aria-labelledby')?.split(/\s+/)
      .map(key => document.getElementById(key)?.textContent ?? '').join(' ')
    const nativeLabels = 'labels' in node ? Array.from((node as HTMLInputElement).labels ?? []).map(n => n.innerText).join(' ') : ''
    const raw = node.getAttribute('aria-label') || labelled || nativeLabels ||
      (node instanceof HTMLInputElement && ['button', 'submit', 'reset'].includes(node.type) ? node.value : '') ||
      node.getAttribute('title') ||
      (node.matches('input,textarea,select') ? node.getAttribute('placeholder') || node.getAttribute('name') : (node as HTMLElement).innerText)
    return text(raw)
  }
  const canRead = (node: Element) => {
    if (node.closest(editor) || node.matches('input[type=password],input[type=hidden],input[autocomplete^=cc-]')) return false
    const form = node.closest('form,dialog,[role=dialog]')
    if (node.matches('input,textarea,select') && form?.querySelector('input[type=password]')) return false
    return !sensitive.test([node.id, node.getAttribute('name'), node.getAttribute('autocomplete'),
      node.getAttribute('aria-label'), node.getAttribute('title')].join(' '))
  }
  const regionKind = (node: Element) => node.matches('dialog,[role=dialog],[role=alertdialog]') ? 'dialog'
    : node.matches('table,[role=table],[role=grid]') ? 'table' : node.matches('form') ? 'form' : 'region'
  const title = (node: Element) => text(node === document.body ? document.title :
    node.getAttribute('aria-label') || document.getElementById(node.getAttribute('aria-labelledby') ?? '')?.textContent ||
    node.querySelector(':scope > caption,:scope > h1,:scope > h2,:scope > h3')?.textContent || node.id)
  const regionOf = (node: Element) => node.closest(landmarks) ?? document.body
  const rowSelector = 'tr,[role=row]'
  const cellsFor = (row: Element) => Array.from(row.querySelectorAll('td,[role=gridcell],[role=cell],[role=rowheader]'))
    .filter(cell => cell.closest(rowSelector) === row && visible(cell))
  const cellText = (cell: Element) => cell.querySelector(editor + ', input[type=password]') ? '' : label(cell)
  const rowName = (row: Element) => text(row.getAttribute('aria-label') || cellsFor(row).map(cellText).find(Boolean))
  const recordKey = (row: Element) => {
    const key = row.getAttribute('data-record-id') || row.getAttribute('data-row-key') || row.getAttribute('data-id')
    return key ? 'id:' + key : 'cells:' + JSON.stringify(cellsFor(row).map(cellText))
  }
  const aperture = (node: Element) => node.closest('[aria-busy=true]') ? 'loading' :
    node.matches(':disabled,[aria-disabled=true]') ? 'disabled' :
    node.matches('[readonly],[aria-readonly=true]') ? 'read_only' : localHit(node) ? 'available' : 'obscured'
  const actionable = (kind: string) => ['button', 'link', 'tab', 'menuitem', 'checkbox', 'radio', 'combobox', 'textbox'].includes(kind)
  const modal = () => {
    const dialogs = [...document.querySelectorAll('dialog[open],[aria-modal=true],[role=dialog],[role=alertdialog]')].filter(visible)
    return dialogs.find(node => node.matches(':modal')) ?? dialogs.find(node => node.contains(document.activeElement)) ?? dialogs.at(-1)
  }
  type Entry = { node: Element; role: string; name: string }
  type Region = { entries: Entry[]; busy: boolean; revision: number; truncated: boolean }
  const regions = new Map<Element, Region>()
  const dirty = new Set<Element>()
  let structure = true, version = 0, timer: number | undefined
  const costs = { initial_ms: 0, update_ms: 0, refreshes: 0, regions_scanned: 0 }
  function indexedEntry(root: Element, node: Element): Entry | undefined {
    if (regionOf(node) !== root || !visible(node) || !canRead(node)) return
    const kind = role(node)
    if (kind === 'row' && !cellsFor(node).length) return
    const name = kind === 'row' ? rowName(node) : ['cell','gridcell'].includes(kind) ? '' :
      ['status','alert'].includes(kind) ? text(node.getAttribute('aria-label')) : label(node)
    if (kind && !sensitive.test(name)) return { node, role: kind, name }
  }
  const refresh = () => {
    const started = performance.now()
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
    if (!document.body || (!structure && !dirty.size)) return
    if (structure) {
      const present = new Set<Element>([document.body, ...Array.from(document.querySelectorAll(landmarks)).slice(0, 96)])
      for (const node of regions.keys()) if (!present.has(node) || !visible(node)) regions.delete(node)
      for (const node of present) if (!regions.has(node) && visible(node)) dirty.add(node)
      structure = false
    }
    version++
    for (const root of dirty) {
      if (!root || !visible(root)) { regions.delete(root); continue }
      const nodes = root.querySelectorAll(controls)
      const entries: Entry[] = []
      for (let index = 0; index < Math.min(3000, nodes.length) && entries.length < 600; index++) {
        const node = nodes[index]
        const entry = indexedEntry(root, node)
        if (entry) entries.push(entry)
      }
      regions.set(root, { entries, revision: version, busy: root.matches('[aria-busy=true]'),
        truncated: nodes.length > 3000 || entries.length === 600 })
      costs.regions_scanned++
    }
    dirty.clear()
    const elapsed = performance.now() - started
    if (costs.refreshes++ === 0) costs.initial_ms = elapsed
    else costs.update_ms += elapsed
  }
  const schedule = () => { if (timer === undefined) timer = window.setTimeout(refresh, 75) }
  const changed = (node: Node) => {
    const element = node instanceof Element ? node : node.parentElement
    if (!element || element.closest(editor)) return
    const root = regionOf(element)
    if (root) dirty.add(root)
  }
  const observer = new MutationObserver(records => {
    for (const record of records) {
      changed(record.target)
      if (record.type === 'attributes' && ['class', 'style', 'hidden', 'open', 'aria-hidden'].includes(record.attributeName ?? '')) {
        if (record.target instanceof Element) for (const root of regions.keys()) {
          if (root !== record.target && record.target.contains(root)) dirty.add(root)
        }
        structure ||= record.target instanceof Element && record.target.matches(landmarks)
      }
      if (record.type === 'childList') for (const node of [...record.addedNodes, ...record.removedNodes]) {
        if (node instanceof Element && (node.matches(landmarks) || node.querySelector(landmarks))) structure = true
      }
    }
    if (structure || dirty.size) schedule()
  })
  const input = (event: Event) => { if (event.target instanceof Element) { changed(event.target); schedule() } }
  observer.observe(document, { subtree: true, childList: true, characterData: true, attributes: true,
    attributeFilter: ['id','role','title','class','style','hidden','open','name','disabled','readonly','value',
      'aria-hidden','aria-label','aria-labelledby','aria-modal','aria-selected','aria-disabled','aria-readonly','aria-busy','aria-rowcount'] })
  document.addEventListener('input', input, true)
  document.addEventListener('change', input, true)
  document.addEventListener('scroll', input, true)
  schedule()

  type Ref = { node: WeakRef<Element>; root: WeakRef<Element>; row?: WeakRef<Element>; key?: string;
    role: string; name: string; expires: number }
  const refs = new Map<string, Ref>()
  const issue = (node: Element, root: Element, row: Element | null, kind: string, name: string) => {
    const ref = doc + '.a' + (++next).toString(36)
    refs.set(ref, { node: new WeakRef(node), root: new WeakRef(root), row: row ? new WeakRef(row) : undefined,
      key: row ? recordKey(row) : undefined, role: kind, name, expires: performance.now() + 90_000 })
    if (refs.size > 1024) refs.delete(refs.keys().next().value!)
    return ref
  }
  const resolve = (key: string) => {
    const ref = refs.get(key)
    if (!ref || ref.expires <= performance.now()) return { code: 'reference_stale' }
    const root = ref.root.deref()
    if (!root || !visible(root)) return { code: 'reference_stale' }
    let anchor: Element = root
    if (ref.row) {
      const rows = [...root.querySelectorAll(rowSelector)].filter(row => regionOf(row) === root &&
        visible(row) && recordKey(row) === ref.key)
      if (rows.length !== 1) return { code: rows.length ? 'ambiguous_target' : 'object_changed' }
      anchor = rows[0]
    }
    const exact = [...anchor.querySelectorAll(controls)].filter(node => regionOf(node) === root &&
      (!ref.row || node.closest(rowSelector) === anchor) && canRead(node) && visible(node) &&
      role(node) === ref.role && label(node) === ref.name)
    if (exact.length !== 1) return { code: exact.length ? 'ambiguous_target' : 'reference_stale' }
    const node = exact[0]
    if (!ref.row && node !== ref.node.deref()) return { code: 'reference_stale' }
    if (ref.row && !ref.key?.startsWith('id:') && node !== ref.node.deref() && ref.row.deref()?.isConnected) {
      return { code: 'object_changed' }
    }
    const active = modal()
    if (active && !active.contains(node)) return { code: 'target_obscured' }
    const status = aperture(node)
    if (status !== 'available') return { code: 'target_' + status }
    const point = localHit(node)
    if (!point) return { code: 'target_obscured' }
    return { point, node: id(node) }
  }
  const guarded = (guard: StateGuard) => {
    if (location.pathname !== guard.frame_path) return { code: 'wos_page_state_frame_mismatch' }
    const anchors = [...document.querySelectorAll(guard.anchor_selector)].filter(visible)
      .filter(anchor => {
        const { selector, source, expected, attribute } = guard.identity
        const nodes = selector ? [...anchor.querySelectorAll(selector)].filter(visible) : [anchor]
        if (nodes.length !== 1) return false
        const node = nodes[0]
        if (source === 'text') return !(node instanceof HTMLInputElement) && text((node as HTMLElement).innerText) === expected
        if (source === 'attribute') return !!attribute && node.getAttribute(attribute) === expected
        return node instanceof HTMLInputElement && node.type === 'text' && canRead(node) && node.value === expected
      })
    if (anchors.length !== 1) return { code: 'wos_page_state_object_unverified' }
    const anchor = anchors[0]
    const active = modal()
    if (active && !active.contains(anchor)) return { code: 'target_obscured' }
    if (!guard.control) return { anchor }
    const targets = [...anchor.querySelectorAll(guard.control.selector)].filter(visible)
      .filter(node => canRead(node) && label(node) === guard.control?.name)
    if (targets.length !== 1) return { code: 'wos_page_state_action_unverified' }
    const node = targets[0]
    const status = aperture(node), point = localHit(node)
    if (!point || status !== 'available') return { code: 'target_' + status }
    return { anchor, point, node: id(node) }
  }
  const columnName = (cell: Element, row: Element) => {
    const explicit = cell.getAttribute('aria-label') || cell.getAttribute('data-field') ||
      document.getElementById(cell.getAttribute('headers') ?? '')?.textContent
    if (explicit) return text(explicit)
    const index = cellsFor(row).indexOf(cell)
    const table = row.closest('table,[role=table],[role=grid]')
    const local = table ? Array.from(table.querySelectorAll('th,[role=columnheader]')).filter(visible) : []
    const headers = local.length ? local : table?.parentElement?.parentElement
      ? Array.from(table.parentElement.parentElement.querySelectorAll('th,[role=columnheader]')).filter(visible) : []
    return index >= 0 && headers[index] ? label(headers[index]) : ''
  }
  const fieldValue = (cell: Element, max: number) => {
    const widgets = cell.matches('input,textarea,select') ? [cell] : [...cell.querySelectorAll('input,textarea,select')].filter(visible)
    if (widgets.length > 1 || !canRead(cell) || cell.querySelector(editor) ||
        widgets.some(node => !canRead(node))) return undefined
    const widget = widgets[0]
    if (widget instanceof HTMLInputElement && ['button','submit','reset'].includes(widget.type)) return undefined
    if (widget instanceof HTMLSelectElement) return text(widget.selectedOptions[0]?.text, max)
    if (widget instanceof HTMLInputElement && widget.type === 'checkbox') return String(widget.checked)
    if (widget instanceof HTMLInputElement || widget instanceof HTMLTextAreaElement) return widget.value.slice(0, max)
    return text((cell as HTMLElement).innerText, max)
  }
  const query = (filter: StateFilter = {}, mint = true, anchor?: Element) => {
    refresh()
    if (!document.body) return { status:'loading', document: doc, version: doc + '.0', items: [] }
    const active = modal()
    const all = [...regions].filter(([node]) => (!active || node === active || active.contains(node)) &&
      (!anchor || node.contains(anchor) || anchor.contains(node)))
    const named = filter.region ? all.filter(([node]) => filter.region === regionRef(node) || filter.region === title(node)) : []
    const indexedRoots = filter.region ? named.length === 1 ? all.filter(([node]) => named[0][0].contains(node)) : named : all
    // [伪代码-1] 大表的通用索引达到上限后，按请求列或输入框局部收集当前挂载项。
    // 原理：每行可能含十多个控件。按列只需单元格，沿用同一可见性、隐私和区域归属检查。
    const narrow = filter.record === undefined && (filter.field !== undefined
      ? 'td,[role=cell],[role=gridcell]' : filter.role === 'textbox' ? 'input,textarea,[role=textbox]' : '')
    const roots = indexedRoots.map(([root, region]): [Element, Region] => {
      if (!region.truncated || !narrow) return [root, region]
      const candidates = root.querySelectorAll(narrow)
      const entries: Entry[] = []
      for (let i = 0; i < Math.min(candidates.length, 3000); i++) {
        const entry = indexedEntry(root, candidates[i])
        if (entry) entries.push(entry)
      }
      return [root, { ...region, entries, truncated: candidates.length > 3000 }]
    })
    const max = filter.limit ?? 30, maxText = filter.max_text ?? 120
    const current = doc + '.' + (filter.region && roots.length ? Math.max(...roots.map(([,region]) => region.revision)) : version)
    const summary = roots.slice(0, max).map(([node, region]) => ({ ref: regionRef(node), kind: regionKind(node),
      name: title(node).slice(0, maxText), active: node === active || undefined, busy: region.busy || undefined,
      ...(node.matches('[aria-rowcount]') ? { range: 'rendered_rows' } : {}) }))
    const prior = filter.after?.startsWith(doc + '.') ? Number(filter.after.slice(doc.length + 1)) : NaN
    const base = { document: doc, version: current,
      ...(Number.isSafeInteger(prior) ? { changed_regions: roots.filter(([, region]) => region.revision > prior)
        .slice(0,max).map(([node]) => regionRef(node)) } : {}) }
    const answer = (status: string, items: object[] = [], clipped = false) => ({ ...base, status, items,
      regions: summary, truncated: clipped || roots.length > max || roots.some(([, region]) => region.truncated) })
    if (filter.region && named.length > 1) return answer('ambiguous')
    if (filter.after === current) return { ...base, status:'unchanged', items: [] }
    if (roots.some(([node]) => node.matches('[aria-busy=true]')) && !roots.some(([, region]) => region.entries.length)) {
      return answer('loading')
    }
    const entries = roots.flatMap(([root, region]) => region.entries.filter(entry => !anchor || anchor.contains(entry.node))
      .map(entry => ({ ...entry, root })))
    const rows = filter.record === undefined ? [] : entries.filter(entry => entry.role === 'row' && rowName(entry.node) === filter.record)
    if (rows.length > 1) return answer('ambiguous')
    if (filter.record !== undefined && !rows.length) return answer('not_found_in_range')
    const selected = rows[0]?.node
    const items: object[] = []
    for (const entry of entries) {
      const { node, root } = entry
      const row = node.closest(rowSelector)
      if (selected && selected !== row) continue
      if (filter.role && filter.role !== entry.role) continue
      let name = entry.name
      if (row && ['cell','gridcell'].includes(entry.role)) name = columnName(node, row)
      if (filter.name !== undefined && filter.name !== name) continue
      if (filter.field !== undefined && (!row || !['cell','gridcell'].includes(entry.role) || name !== filter.field)) continue
      if (items.length >= max) return answer('ready', items, true)
      const status = aperture(node)
      const allowValue = filter.include_value && (filter.field !== undefined || filter.name !== undefined || ['status','alert'].includes(entry.role))
      const value = allowValue && !sensitive.test(name) ?
        fieldValue(node, maxText) : undefined
      const ref = mint && actionable(entry.role) && name && status === 'available' ? issue(node, root, row, entry.role, name) : undefined
      items.push({ role: entry.role, name: name.slice(0,maxText), status, value, ref,
        record: row && entry.role !== 'row' ? rowName(row).slice(0,maxText) : undefined })
    }
    return answer(items.length || (!filter.role && filter.name === undefined && filter.field === undefined) ? 'ready' : 'not_found_in_range', items)
  }
  const api = (operation: StateOperation, args: unknown) => {
    if (operation === 'query') return query(args as StateFilter)
    if (operation === 'resolve') return resolve(args as string)
    if (operation === 'metrics') { refresh(); return { ...costs, document: doc, version, index_regions: regions.size,
      installation: verifiedOrigin ? 'recovered' : 'document_start' } }
    if (operation === 'guard') {
      const { guard, filter } = args as { guard: StateGuard; filter?: StateFilter }
      const result = guarded(guard)
      if (!result.anchor) return result
      if (!guard.control) {
        const approved = filter?.field && guard.fields?.find(field => field.name === filter.field)
        if (!approved) return { code: 'wos_page_state_field_not_allowed' }
        const fields = [...result.anchor.querySelectorAll(approved.selector)].filter(node => visible(node) && canRead(node))
        const state = query({}, false, result.anchor)
        const item = fields[0]
        const value = filter?.include_value && fields.length === 1 && !sensitive.test(approved.name) ?
          fieldValue(item, filter.max_text ?? 120) : undefined
        return { ...state, status: fields.length === 1 ? 'ready' : fields.length ? 'ambiguous' : 'not_found_in_range',
          items: fields.length === 1 ? [{ name: approved.name, role: role(item) || 'field', value, status: aperture(item) }] : [] }
      }
      return { point: result.point, node: result.node }
    }
    if (operation === 'bounds') {
      refresh()
      const node = [...regions.keys()].find(element => regionRef(element) === args && visible(element))
      if (!node) return { code: 'reference_stale' }
      const rect = node.getBoundingClientRect()
      const x = Math.max(0,rect.left), y = Math.max(0,rect.top)
      const width = Math.min(innerWidth,rect.right)-x, height = Math.min(innerHeight,rect.bottom)-y
      return width > 0 && height > 0 ? { x,y,width,height } : {code:'target_obscured'}
    }
    const matches = (args as StateCheck[]).map(check => {
      const result = query({ ...check.query, after: undefined, limit: 2, include_value: check.equals !== undefined }, false)
      if (check.absent) return result.status === 'not_found_in_range' && !('truncated' in result && result.truncated)
      return result.status === 'ready' && result.items.length === 1 &&
        (check.equals === undefined || (result.items[0] as { value?: string }).value === check.equals)
    })
    return { document: doc, matches }
  }
  window.addEventListener('pagehide', () => { refs.clear(); if (timer !== undefined) clearTimeout(timer); timer = undefined })
  window.addEventListener('pageshow', () => { structure = true; schedule() })
  Object.defineProperty(globalThis, binding, { value: api })
}

export const pageStateSource = '(' + install.toString() + ')(' + JSON.stringify(stateBinding) + ')'
export function recoverPageState(origin: string) {
  return '(' + install.toString() + ')(' + JSON.stringify(stateBinding) + ',' + JSON.stringify(origin) + ')'
}
