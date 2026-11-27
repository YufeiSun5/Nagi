import type { Page } from '../browser/page'

type Point = { x: number; y: number }
export type SecurityView = {
  blocked: boolean; challenge: boolean; desktop: boolean; business: 'verified' | 'mismatch' | 'pending'
  panel: boolean; securitySignedIn: boolean; securityApp: boolean; ordinary: boolean; loading: boolean
  filterMatches: boolean; filterReplaceable: boolean; filterSelected: boolean; matchCount: number | null
  passwordStatus: 'expired' | 'not_expired' | 'unverified'; resetAvailable: boolean | null
  openLogin: Point | null; closeLogin: Point | null; openSecurity: Point | null
  users: Point | null; ordinaryUsers: Point | null; filter: Point | null
  credentials: { username: string; password: string } | null
  submit: Point | null
}

type BusinessIdentity = 'verified' | 'mismatch' | 'pending'

// Shared by the security view and the account verifier. Values never leave the top page
// unless the actual username is already in the manager's local, configured account list.
const nativeBusinessIdentity = `(panel, expected, known = []) => {
  const pending = {status:'pending'}
  if (!panel) return pending
  const visible = node => node.getClientRects().length && node.checkVisibility({visibilityProperty:true, opacityProperty:true})
  const rows = [...panel.querySelectorAll('.login-item:has([test-id="cloud-password-2"])')].filter(visible)
  if (rows.length !== 1) return pending
  const row = rows[0]
  const fields = [...row.querySelectorAll('input[type=text]')].filter(visible)
  const exits = [...row.querySelectorAll('button,[role=button]')].filter(node => visible(node) && node.innerText.trim() === '退出')
  if (fields.length !== 1 || !fields[0].disabled || !fields[0].value.trim() || exits.length !== 1 ||
      /验证码|校验码|输入校验|二次验证|多因素|安全确认|首次登录.*(?:修改|重置)密码|MFA|verification code/i.test(row.innerText)) return pending
  const actual = fields[0].value
  if (actual === expected) return {status:'verified'}
  return {status:'mismatch', actual:known.includes(actual) ? actual : undefined}
}`

export function readWosBusinessIdentity(page: Page, origin: string, username: string, known: string[] = []) {
  return page.evaluate<{ status: BusinessIdentity; panel: boolean; actual?: string }>(`(() => {
    if (window !== window.top || location.origin !== ${JSON.stringify(origin)}) return {status:'pending', panel:false}
    const panels = [...document.querySelectorAll('.cloud-mng-container')]
      .filter(node => node.getClientRects().length && node.checkVisibility({visibilityProperty:true, opacityProperty:true}))
    const panel = panels.length === 1 ? panels[0] : null
    return {...(${nativeBusinessIdentity})(panel, ${JSON.stringify(username)}, ${JSON.stringify(known)}), panel:panels.length > 0}
  })()`)
}

export function readSecurityView(page: Page, origin: string, username: string, suffix: string, desktopHash: string, selectFilter = false) {
  return page.evaluate<SecurityView | null>(`(() => {
    if (window !== window.top || location.origin !== ${JSON.stringify(origin)}) return null
    const target = '孙宇飞' + ${JSON.stringify(suffix)}, expected = ${JSON.stringify(username)}
    const text = node => (node?.innerText || '').trim()
    const visible = node => node?.getClientRects().length && node.checkVisibility({visibilityProperty:true, opacityProperty:true})
    const all = (root, query) => [...root.querySelectorAll(query)].filter(visible)
    const one = values => values.length === 1 ? values[0] : null
    const action = (root, label, pattern = 'button, a, [role=button], .data-item.card-item, .el-menu-item, .el-submenu__title, .el-tree-node__content, [role=tab], [role=radio], label.el-radio-button, [title], [aria-label]') =>
      one(all(root, pattern).filter(node => [text(node), node.title, node.getAttribute('aria-label')].includes(label)))
    // Match the current desktop control by its stable test id and native icon.
    const nativeLogin = all(document,
      '.desktop-bottom-bar [test-id="bottom-bar-cloudmng"].extend-btn.cursor-pointer:has(.icon-WOS45-tongyiyonghu)')
    const openLogin = nativeLogin.length ? one(nativeLogin) : action(document,'统一登录')
    const enabled = node => node && !node.closest('[disabled],[aria-disabled=true],.is-disabled')
    const point = node => {
      if (!enabled(node)) return null
      const r = node.getBoundingClientRect()
      let x = r.left + r.width / 2, y = r.top + r.height / 2
      if (!node.contains(node.ownerDocument.elementFromPoint(x,y))) return null
      for (let win = node.ownerDocument.defaultView; win !== window;) {
        const frame = win.frameElement
        if (!frame) return null
        const rect = frame.getBoundingClientRect()
        if (Math.abs(rect.width - frame.offsetWidth) > 1 || Math.abs(rect.height - frame.offsetHeight) > 1) return null
        x += rect.left + frame.clientLeft
        y += rect.top + frame.clientTop
        if (frame.ownerDocument.elementFromPoint(x,y) !== frame) return null
        win = frame.ownerDocument.defaultView
      }
      return {x,y}
    }
    const field = label => one(all(document, '.el-form-item input[type=text]').filter(node =>
      text(node.closest('.el-form-item')?.querySelector('label')).replace(/[：:]$/, '') === label))
    const dialogs = all(document, '.el-message-box,.el-overlay-message-box,[role=alertdialog],dialog[open],[aria-modal=true]')
    const challenge = dialogs.some(node => /验证码|二次验证|多因素|人工确认|安全确认|动态口令|MFA|verification code/i.test(text(node))) ||
      all(document, 'input[autocomplete=one-time-code]').length > 0
    const panels = all(document, '.cloud-mng-container')
    const nativePanel = one(panels)
    const roleRowSelector = role => '.cloud-mng-container .login-item:has([test-id="cloud-password-' + role + '"])'
    const roleRow = role => nativePanel && one(all(nativePanel, '.login-item')
      .filter(row => row.querySelector('[test-id="cloud-password-' + role + '"]')))
    const securityRow = roleRow(5), businessRow = roleRow(2)
    const nativeUsername = row => row && one(all(row, 'input[type=text]'))
    const security = panels.length ? nativeUsername(securityRow) : field('安全')
    const business = panels.length ? nativeUsername(businessRow) : field('业务')
    const close = one(all(document, '.tools > button.is-link').filter(node => text(node) === ''))
    const panel = !!close && (panels.length ? !!nativePanel && !!(securityRow || businessRow) :
      !!(security || business) && text(document.body).includes('统一登录'))
    const buttonIn = (root, label) => root && one(all(root, 'button,[role=button]').filter(node => text(node) === label))
    const legacyButton = (user, password, label) => {
      for (let parent = user?.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
        const roles = all(parent, '.el-form-item label').filter(node => /^(?:业务|安全|运维|审计)[：:]?$/.test(text(node)))
        if (roles.length > 1) return null
        if (password && !parent.contains(password)) continue
        const buttons = all(parent, 'button,[role=button]').filter(node => text(node) === label)
        if (buttons.length) return one(buttons)
      }
      return null
    }
    const roleWarning = row => row && /验证码|校验码|输入校验|二次验证|多因素|安全确认|首次登录.*(?:修改|重置)密码|MFA|verification code/i.test(text(row))
    const signedIn = !!(panel && security?.disabled && (panels.length ? buttonIn(securityRow, '退出') &&
      !roleWarning(securityRow) : legacyButton(security, null, '退出')))
    const businessState = panels.length ? (${nativeBusinessIdentity})(nativePanel, expected).status :
      panel && business?.disabled && legacyButton(business, null, '退出') && business.value
        ? business.value === expected ? 'verified' : 'mismatch' : 'pending'
    const inputs = all(document, 'input')
    const passwordId = '[test-id="cloud-password-5"]'
    const pwd = panels.length ? securityRow && one(all(securityRow,
      'input[type=password]' + passwordId + ', ' + passwordId + ' input[type=password]'))
      : security ? inputs[inputs.indexOf(security) + 1] : null
    const idSelector = node => node?.id && document.querySelectorAll('#' + CSS.escape(node.id)).length === 1 ? '#' + CSS.escape(node.id) : null
    const exactSelector = (node, fallback) => idSelector(node) ??
      (node && document.querySelectorAll(fallback).length === 1 && document.querySelector(fallback) === node ? fallback : null)
    const securityScope = roleRowSelector(5)
    const userSelector = exactSelector(security, securityScope + ' input[type=text]')
    const passwordSelector = exactSelector(pwd, securityScope + ' input[type=password]' + passwordId +
      ', ' + securityScope + ' ' + passwordId + ' input[type=password]')
    const login = pwd?.type === 'password' ? panels.length ? buttonIn(securityRow, '登录') :
      legacyButton(security, pwd, '登录') : null
    const credentials = panel && !signedIn && !roleWarning(securityRow) && userSelector && passwordSelector &&
      login && !security.disabled && !pwd.disabled ? {username:userSelector, password:passwordSelector} : null
    const docs = [document]
    for (let i = 0; i < docs.length && docs.length < 32; i++) {
      for (const frame of all(docs[i], 'iframe')) {
        if (docs.length >= 32) break
        try { if (frame.contentDocument?.location.origin === location.origin) docs.push(frame.contentDocument) } catch {}
      }
    }
    const isSecurityFrame = doc => {
      if (doc === document || doc.location.pathname !== '/system-frame/index.html') return false
      const url = new URL(doc.location.href)
      const types = url.searchParams.getAll('type')
      if (types.length) return types.length === 1 && types[0] === 'security'
      return /(?:^|[#/?&=])security(?=$|[/?&#])/.test(url.hash)
    }
    const scope = one(docs.filter(isSecurityFrame))
    const userTypes = scope ? all(scope, '.el-button-group').flatMap(group => {
      const buttons = all(group, 'button').filter(button => button.closest('.el-button-group') === group)
      const ordinary = one(buttons.filter(button => text(button) === '普通用户'))
      const functional = one(buttons.filter(button => text(button) === '功能单元用户'))
      return ordinary && functional ? [{ordinary,functional}] : []
    }) : []
    const nativeTypes = one(userTypes)
    const ordinaryControl = userTypes.length ? nativeTypes?.ordinary : scope && action(scope, '普通用户')
    const search = scope && one(all(scope, 'input.el-input__inner[placeholder]').filter(input =>
      enabled(input) && !input.readOnly && ['请输入搜索内容','名称搜索'].includes(input.placeholder)))
    const byName = ['名称','用户名','用户名称']
    const table = scope && one(all(scope, '.el-table, table').filter(el =>
      (!el.matches('table') || !el.closest('.el-table')) && all(el,'thead th').some(th => byName.includes(text(th)))))
    const markedActive = '.is-active,.is-current,[aria-selected=true],[aria-pressed=true],[aria-checked=true]'
    const markedOrdinary = nativeTypes ?
      (nativeTypes.ordinary.matches(markedActive) || nativeTypes.ordinary.matches('.el-button--primary:not(.is-plain)')) &&
        !nativeTypes.functional.matches(markedActive + ',.el-button--primary:not(.is-plain)') :
      !userTypes.length && (ordinaryControl?.closest(markedActive + ',label:has(input:checked)') ||
        (scope && all(scope,'h1,h2,h3,[role=heading]').some(node => text(node) === '普通用户')))
    const ordinary = !!(markedOrdinary && table && search)
    const loading = !!(scope && all(scope,'.el-loading-mask,[aria-busy=true]').length > 0)
    const exactFilter = ordinary && search.value === target
    const filterReplaceable = ordinary && (search.value === '' || /^孙宇飞0[1-5]$/.test(search.value))
    let filterSelected = false
    if (${selectFilter} && filterReplaceable && !exactFilter && search.ownerDocument.activeElement === search) {
      search.setSelectionRange(0, search.value.length)
      filterSelected = search.selectionStart === 0 && search.selectionEnd === search.value.length
    }
    const expiryStatus = value => {
      if (/^(已过期|密码已过期|过期)$/.test(value)) return 'expired'
      if (/^(未过期|有效|密码有效)$/.test(value)) return 'not_expired'
      const parts = /^(\\d{4})([-/])(\\d{2})\\2(\\d{2})[ T](\\d{2}):(\\d{2})(?::(\\d{2})(?:\\.(\\d{1,3}))?)?(?:\\s?(Z|[+-]\\d{2}:?\\d{2}))?$/.exec(value)
      if (!parts) return 'unverified'
      const year = Number(parts[1]), month = Number(parts[3]), day = Number(parts[4])
      const hour = Number(parts[5]), minute = Number(parts[6]), second = Number(parts[7] ?? 0)
      const millis = Number((parts[8] ?? '').padEnd(3, '0'))
      const stamp = Date.UTC(year, month - 1, day, hour, minute, second, millis)
      const date = new Date(stamp)
      if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day ||
          date.getUTCHours() !== hour || date.getUTCMinutes() !== minute || date.getUTCSeconds() !== second) return 'unverified'
      const now = Date.now(), zone = parts[9]
      if (!zone) {
        if (stamp + 12 * 3600000 <= now) return 'expired'
        if (stamp - 14 * 3600000 > now) return 'not_expired'
        return 'unverified'
      }
      if (zone === 'Z') return stamp <= now ? 'expired' : 'not_expired'
      const digits = zone.slice(1).replace(':', '')
      const offsetHours = Number(digits.slice(0, 2)), offsetMinutes = Number(digits.slice(2, 4))
      if (offsetMinutes >= 60 || offsetHours * 60 + offsetMinutes > (zone[0] === '+' ? 14 : 12) * 60) return 'unverified'
      const offset = (offsetHours * 60 + offsetMinutes) * 60000 * (zone[0] === '+' ? 1 : -1)
      return stamp - offset <= now ? 'expired' : 'not_expired'
    }
    let count = null, passwordStatus = 'unverified', resetAvailable = null
    if (exactFilter && !loading) {
      const headers = all(table,'thead th').map(text)
      const nameIndexes = headers.flatMap((header, index) => byName.includes(header) ? [index] : [])
      const rows = nameIndexes.length === 1 && all(table,'tbody tr').filter(row => text(row.cells[nameIndexes[0]]) === target)
      if (rows?.length === 1) {
        count = 1
        const row = rows[0]
        const statuses = headers.flatMap((name,index) => /^(密码状态|密码有效期|密码有效期状态|密码失效期)$/.test(name) ? [text(row.cells[index])] : [])
        if (statuses.length === 1) passwordStatus = expiryStatus(statuses[0])
        const resets = all(row,'button,a,[role=button]').filter(node => /^(重置密码|密码重置)$/.test(text(node)))
        resetAvailable = resets.length > 1 ? null : resets.length === 1 && Boolean(enabled(resets[0]))
      } else if (rows?.length === 0 && all(scope,'.el-pagination__total,[data-total]').some(node =>
        /^共\\s*0\\s*条$/.test(text(node)) || node.getAttribute('data-total') === '0')) count = 0
    }
    const securityCard = action(document,'安全管理')
    const desktop = location.hash === ${JSON.stringify(desktopHash)} && !!securityCard
    return { blocked: docs.some(doc => all(doc,'.el-message-box,.el-overlay-message-box,[role=alertdialog],dialog[open]').length > 0),
      challenge:challenge || !!roleWarning(securityRow), desktop, business:businessState, panel, securitySignedIn:signedIn, securityApp:!!scope, ordinary, loading,
      filterMatches:!!exactFilter, filterReplaceable:!!filterReplaceable, filterSelected, matchCount:count, passwordStatus, resetAvailable,
      openLogin:point(openLogin), closeLogin:point(close), openSecurity:point(securityCard),
      users:scope && point(action(scope,'用户管理')), ordinaryUsers:point(ordinaryControl), filter:point(search),
      credentials, submit: point(login) }
  })()`)
}
