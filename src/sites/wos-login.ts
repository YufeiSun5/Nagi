import { execFile } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { sha256 } from './monaco'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import type { LoginNetwork } from '../browser/login-network'
import type { Page } from '../browser/page'
import { baselineHash, businessEditorAuthority, editorAuthority, editorDiscovery, inspectEditor, probeEditor, probeEditorUndo } from './editor-probe'
import { safeUrl, type Diagnostics } from '../browser/diagnostics'
import { pageTarget, type WosAuthenticationIssue } from '../shared/contracts'
import type { Slots, WosAssignment } from '../slots/service'
import { SlotError } from '../slots/write-gate'
import { readSecurityView, readWosBusinessIdentity, type SecurityView } from './wos-security'
import { readModelingState } from './wos-modeling'
import { armModelDirectory, inspectModelDirectory, modelDirectoryAction, modelDirectoryAuthority, verifyModelDirectory } from './wos-model-directory'
import { matchesVisibleEffect, observeClick, receiptSchema, visibleTargetSchema } from './action'
import { actOnState, queryState, stateAction, stateFrame } from './page-state'
import { runWorkerSave, workerSaveInput, workerSaveReceipt } from './worker-save'
import { calculationPropertyAction, calculationPropertyAuthority, runCalculationProperty } from './calculation-property'
import { layoutAction, layoutAuthority, runLayout } from './wos-layout'
import { runTableExperiment, tableAuthority, tableMode } from './wos-table-experiment'
import { pageCreateAction, pageCreateAuthority, runPageCreate } from './wos-page-create'
import { AssemblyEventError, assemblyEventFailure, assemblyAction, assemblyAssets, assemblyAuthority, blocked as assemblyBlocked } from './wos-page-assembly-assets'
import { assertFrontendEditorSaved, runPageAssembly } from './wos-page-assembly'
import { backendEditorQuery, queryBackendEditor } from './wos-backend-editor'
import { frontendEditorQuery, frontendEditorExpected, frontendEditorChange, inspectFrontendEditor } from './wos-frontend-editor'
import { workerSaveExpected } from './worker-save'
import { backendCompileExpected, compileAuthority, compileBackend } from './wos-backend-compile'
import { calculationSubmitAuthority, calculationSubmitTicket, dispatchCalculationSubmit,
  observeCalculationSubmit, readCalculationSources } from './wos-calculation-submit'
import { businessDefinitionAuthority, defineBusinessMethod } from './wos-business-method'
import { debugMethod, runWorkOrderDebug, workOrderDebugAuthority } from './wos-backend-debug'
import { jointRuntimeScope, readWorkOrderRuntime } from './wos-workorder-runtime'
import { projectDirectoryAuthority, readProjectDirectoryIdentity } from './wos-project-directory'
import { clientScreenSelectionAuthority, clientScreenSelectionBlocked, confirmClientScreenSelection,
  readClientScreenSelection, requireClientScreenAuthority, sameClientScreenDocument } from './wos-client-screen-selection'
import { armPublishedCall, bluePublishedCallAuthority, completeBluePublishedCall, inspectPublishedCall, publishedCallAction, publishedCallAuthority, verifyBlueCapturePage, verifyCapturePage } from './wos-published-call'
import { blueRuntimeAuthority, blueRuntimeBlocked, readBlueClientRuntime } from './wos-blue-client-runtime'
import { blueClientOpenBlocked, runBlueClientOpen } from './wos-blue-client-open'

import { rethrowWosConfigAccess, WosConfigAccessError, wosConfigReader } from './wos-config-access'

const run = promisify(execFile)
const attempted = new WeakMap<Page, string>()
const selector = z.string().min(1).max(512)
const identifier = z.string().min(1).max(512).refine(value => !/[\u0000\r\n]/.test(value))
const stateScopeAction = z.enum(['inspect-properties', 'open-properties', 'cancel-properties'])
const stateScopeReceipt = z.object({
  object_id: identifier,
  frame_path: z.string().startsWith('/').max(512).refine(value => !/[?#]/.test(value)),
  anchor_selector: selector,
  identity: z.object({ selector: selector.optional(), source: z.enum(['text','value','attribute']), expected: identifier,
    attribute: z.enum(['id','name','title','aria-label','data-guid','data-id','data-record-id']).optional()
  }).refine(value => (value.source === 'attribute') === Boolean(value.attribute)),
  control: z.object({ selector, name: identifier }).optional(),
  fields: z.array(z.object({ name: identifier, selector })).max(20).optional()
})
type PageStateScope = { target: string; action: z.infer<typeof stateScopeAction> }
type WorkerSaveScope = { target: string; operationId: string; business?: boolean }
type EditorScope = string | { target: string; business: true; defineOperation?: string; setup?: boolean }
type CalculationPropertyScope = { target: string; action: z.infer<typeof calculationPropertyAction>; ticket?: string }
type LayoutScope = { target: string; action: z.infer<typeof layoutAction>; ticket?: string;
  request?: { column: string; delta: number; operation: string } }
type TableScope = { target: string; mode: z.infer<typeof tableMode>; ticket?: string }
type PageCreateScope = { target: string; action: 'inspect' | 'create' | 'reopen'; ticket?: string }
type PageAssemblyScope = { target:string; action:Exclude<z.infer<typeof assemblyAction>,'observe-save'>; ticket?:string }
export const wosLoginTarget = pageTarget.extend({
  task_path: identifier, session: identifier, owner: identifier, context_id: identifier, lease_id: identifier,
  generation: z.number().int().positive()
})
const nagiBootstrapProfile = z.string().regex(/^wos-bootstrap-[a-f0-9]{32}$/)
const wosAccountAlias = z.string().regex(/^[\p{L}\p{N}_.@-]{1,120}$/u)
export const wosStartLeasedSlotTarget = wosLoginTarget.omit({ slot_id: true, page_id: true })
  .extend({ profile_id: nagiBootstrapProfile }).strict()
const configShape = z.object({
  wos_root: z.string().refine(isAbsolute), username_selector: selector, password_selector: selector,
  submit_selector: selector, remember_selector: selector.default('#desktop-login-remember-password'), receipt: receiptSchema.optional(),
  terminal: z.object({ hash: z.string().startsWith('#').max(512), selector, text: z.string().min(1).max(512) }).optional(),
  identity_selector: selector.optional(),
  sdk_origins: z.array(z.string().refine(value => {
    try { return safeUrl(value) !== '' && new URL(value).origin === value } catch { return false }
  })).max(12).default([])
}).refine(value => value.receipt || value.terminal)

const privateFile = (path: string, exactMode = false) => wosConfigReader.read(path, exactMode)

async function readLoginConfig(path: string) {
  return configShape.parse(JSON.parse(await privateFile(path, true)))
}

export async function trustedWosLoginPath(directory: string, override?: string) {
  const path = override || join(directory, 'wos-login.json')
  try {
    await readLoginConfig(path)
    return path
  } catch (error) {
    // 原理：等待系统许可不等于没有配置。保留入口，随后每次调用仍重新验证文件。
    if (error instanceof WosConfigAccessError) return path
    return undefined
  }
}

function iniValues(source: string, section: string, keys: string[]) {
  let activeSection = ''
  const values = new Map<string, string>()
  for (const raw of source.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || /^[;#]/.test(line)) continue
    const heading = /^\[([^\]]+)\]$/.exec(line)
    if (heading) {
      activeSection = heading[1]
      continue
    }
    if (activeSection !== section) continue
    const pair = /^([^=:]+)\s*[=:]\s*(.*?)$/.exec(line)
    if (!pair) throw new Error('invalid_wos_config')
    const key = pair[1].trim().toLowerCase()
    if (!keys.includes(key)) continue
    if (values.has(key) || !pair[2]) throw new Error('invalid_wos_config')
    values.set(key, pair[2])
  }
  return keys.map(key => {
    const value = values.get(key)
    if (!value) throw new Error('wos_config_value_missing')
    return value
  })
}

type LoginConfig = z.infer<typeof configShape>
const feedbackPatterns = {
  sdk_connection_failed: /(?:sdk|后台服务|后端服务).{0,28}(?:连接失败|无法连接|连接超时|connection failed|unreachable|timed out)|(?:连接失败|无法连接).{0,20}sdk/i,
  network_error: /网络错误|网络异常|网络连接失败|network error|failed to fetch|net::err_/i,
  timeout: /登录超时|请求超时|连接超时|login timed out|request timed out|timeout/i,
  invalid_credentials: /(?:账号|账户|用户名|密码).{0,16}(?:错误|不正确|无效)|invalid credentials|incorrect password|bad credentials/i,
  account_disabled: /(?:账号|账户|用户).{0,18}(?:禁用|锁定|停用)|account (?:disabled|locked)/i,
  password_change_required: /(?:请|必须|需要).{0,10}(?:修改|重置|更改)密码|password (?:change|reset) required/i,
  second_factor_required: /二次认证|双因素|双重认证|two.factor authentication|second factor/i,
  captcha_required: /请输入验证码|验证码错误|验证码无效|captcha (?:required|invalid)/i,
  additional_action_required: /需要进一步操作|请完成验证|请再次确认|additional action required|further action required/i,
  cloud_error: /(?:云平台|云服务|云端|cloud service).{0,36}(?:错误|失败|不可用|异常|error|failed|unavailable)/i
}

type Feedback = keyof typeof feedbackPatterns
const authFeedback = new Set<Feedback>(['invalid_credentials', 'account_disabled'])
const actionFeedback = new Set<Feedback>(['password_change_required', 'second_factor_required', 'captcha_required',
  'additional_action_required'])
const wellinLoginPath = '/api/v1/wellinos/loginsvcuserbyrole'
const authenticationIssues = new Map<number, WosAuthenticationIssue>([
  [-112008, 'password_expired'], [-112006, 'account_locked'], [-112004, 'account_disabled'],
  [-110018, 'invalid_credentials'], [-110013, 'invalid_credentials'], [-110027, 'duplicate_login']
])

function knownAuthenticationIssue(fields: Record<string, number | boolean>[]) {
  const issues = new Set(fields.flatMap(response => Object.entries(response).flatMap(([field, value]) => {
    if (!/^(?:(?:data|result|error)\.)?(?:ret|code|errorcode)$/.test(field) || typeof value !== 'number') return []
    const issue = authenticationIssues.get(value)
    return issue ? [issue] : []
  })))
  return issues.size === 1 ? [...issues][0] : undefined
}

const allowedMime = new Set(['application/json', 'application/problem+json', 'text/html', 'text/plain',
  'application/octet-stream', 'application/xml', 'text/xml'])

const transportErrors: Record<string, string> = {
  'net::ERR_CONNECTION_REFUSED': 'connection_refused', 'net::ERR_CONNECTION_RESET': 'connection_reset',
  'net::ERR_NAME_NOT_RESOLVED': 'dns_failure', 'net::ERR_TIMED_OUT': 'timeout',
  'net::ERR_CONNECTION_TIMED_OUT': 'timeout', 'net::ERR_INTERNET_DISCONNECTED': 'offline',
  'net::ERR_ABORTED': 'aborted'
}

function loginResponseShape(body: string, secrets: string[]) {
  const typeOf = (value: unknown) => value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value
  const fields: Record<string, number | boolean> = {}
  const shape: Record<string, string> = {}
  const approved = new Set(['ret', 'code', 'errorcode', 'ok', 'success', 'status', 'message', 'msg', 'error', 'data', 'result'])
  const numeric = new Set(['ret', 'code', 'errorcode'])
  const visit = (object: unknown, prefix: string) => {
    if (!object || typeOf(object) !== 'object') return
    for (const [name, value] of Object.entries(object)) {
      const key = name.toLowerCase()
      if (!approved.has(key)) continue
      const path = prefix + key
      shape[path] = typeOf(value)
      if (typeof value === 'boolean' && ['ret', 'ok', 'success'].includes(key)) fields[path] = value
      if (!numeric.has(key)) continue
      const code = typeof value === 'string' && /^-?\d{1,11}$/.test(value.trim()) ? Number(value) : value
      if (typeof code === 'number' && Number.isSafeInteger(code) && code >= -2147483648 && code <= 2147483647 &&
          !secrets.some(secret => /^-?\d+$/.test(secret) && Number(secret) === code)) fields[path] = code
    }
  }
  try {
    const parsed: unknown = JSON.parse(body)
    visit(parsed, '')
    if (parsed && typeOf(parsed) === 'object') {
      for (const [name, value] of Object.entries(parsed)) {
        const key = name.toLowerCase()
        if (key === 'data' || key === 'result' || key === 'error') visit(value, key + '.')
      }
    }
    return { body_shape: typeOf(parsed), field_shape: shape, fields }
  } catch { return { body_shape: 'non_json', field_shape: shape, fields } }
}

async function loginPageState(page: Page, origin: string, config: LoginConfig, lengths: number[]) {
  const patterns = Object.entries(feedbackPatterns).map(([label, regex]) => [label, regex.source])
  return page.evaluate<{ desktop: boolean; loading: boolean; lengthsMatch: boolean[]; feedback: Feedback[] } | null>(`(() => {
    if (window !== window.top || location.origin !== ${JSON.stringify(origin)}) return null
    const { terminal, username_selector, password_selector, submit_selector } = ${JSON.stringify({
      terminal: config.terminal, username_selector: config.username_selector, password_selector: config.password_selector,
      submit_selector: config.submit_selector })}
    const visible = node => node.checkVisibility({visibilityProperty: true, opacityProperty: true})
    const button = document.querySelector(submit_selector)
    const desktop = !!terminal && location.hash === terminal.hash && [...document.querySelectorAll(terminal.selector)]
      .filter(node => visible(node) && (node.innerText || '').trim() === terminal.text).length === 1
    const loading = !!button && (button.matches('[aria-busy=true], .is-loading, .loading') ||
      !!button.querySelector('[aria-busy=true], .is-loading, .loading, .el-icon-loading, .ant-btn-loading-icon') ||
      /登录中|正在登录|signing in|logging in/i.test(button.innerText))
    const lengthsMatch = [username_selector, password_selector].map((selector, index) => {
      const fields = document.querySelectorAll(selector)
      return fields.length === 1 && fields[0] instanceof HTMLInputElement && fields[0].value.length === ${JSON.stringify(lengths)}[index]
    })
    const messages = [...document.querySelectorAll('[role=alert], [role=status], [aria-live], .el-message, .el-notification, .ant-message-notice, .el-form-item__error, .error-message, .login-error, [role=dialog], .el-message-box, .el-dialog, .layui-layer-dialog')]
      .filter(visible).slice(0, 60).map(node => (node.innerText || '').slice(0, 600)).join(' ')
    const feedback = ${JSON.stringify(patterns)}.filter(([, regex]) => new RegExp(regex, 'i').test(messages)).map(([label]) => label)
    return { desktop, loading, lengthsMatch, feedback }
  })()`).catch(() => null)
}

function loginPathCategory(url: string) {
  const path = new URL(url).pathname
  if (path === wellinLoginPath) return 'wellinos_role_login'
  const parts = path.toLowerCase().split(/[^a-z]+/)
  if (parts.some(part => ['login', 'signin', 'authenticate', 'authentication', 'token', 'auth', 'oauth'].includes(part))) return 'authentication'
  if (parts.some(part => ['sdk', 'connect', 'connection'].includes(part))) return 'service_connection'
  return 'other_same_origin'
}

async function observeDesktopLogin(page: Page, journal: Diagnostics, origin: string, config: LoginConfig, secrets: string[], network: LoginNetwork) {
  const lengths = secrets.map(value => value.length)
  const initial = await loginPageState(page, origin, config, lengths)
  if (initial?.desktop) return { status: 'effect_already_present', dispatched: false }
  if (!initial?.lengthsMatch.every(Boolean)) throw new Error('login_fields_changed')
  const frameId = (await page.frameList())[0]?.id
  if (!frameId) throw new Error('missing_frame')
  const after = journal.cursor
  const loadingAtDispatch = await page.submitLogin(origin, config.submit_selector, config.remember_selector)
  const startedAt = Date.now()
  const deadline = startedAt + 45_000
  const evidence = { field_lengths_match: { username: initial.lengthsMatch[0], password: initial.lengthsMatch[1] },
    button_loading_observed: loadingAtDispatch, ui_feedback: [] as Feedback[], api_path_categories: [] as string[],
    transport_errors: [] as string[], wellinos_responses: [] as { status: number | null; mime: string; decoded_bytes: number | null; wire_bytes: number | null;
      body_status: string; body_shape?: string; field_shape?: Record<string, string>; fields?: Record<string, number | boolean> }[],
    other_post_count: 0, http_statuses: [] as number[] }
  const inspected = new Set<string>()
  let requests = 0
  let responses = 0
  let desktopObserved = false
  let status = 'timeout_unknown'
  do {
    const snapshot = journal.query(after, 1200, page.id)
    if (snapshot.truncated) break
    const posts = snapshot.events.filter(event => event.kind === 'request' && event.url && event.method === 'POST' &&
      new URL(event.url).origin === origin && event.frame_id === frameId)
    // CDP can reuse a request ID on redirect. Attribute a response to its latest request URL.
    const latest = new Map(snapshot.events.filter(event => event.kind === 'request').map(event => [event.request_id, event]))
    const exactPosts = posts.filter(event => latest.get(event.request_id) === event && loginPathCategory(event.url!) === 'wellinos_role_login')
    const exactStart = new Map(exactPosts.map(event => [event.request_id, event.seq]))
    const related = snapshot.events.filter(event => event.request_id && event.seq >= (exactStart.get(event.request_id) ?? Infinity))
    const http = related.filter(event => event.kind === 'response' && event.status !== undefined &&
      event.url && new URL(event.url).pathname === wellinLoginPath)
    requests = exactPosts.length
    responses = new Set(http.filter(event => event.status! >= 200 && event.status! < 300).map(event => event.request_id)).size
    evidence.other_post_count = posts.filter(event => loginPathCategory(event.url!) !== 'wellinos_role_login').length
    evidence.api_path_categories = [...new Set(posts.map(event => loginPathCategory(event.url!)))].sort()
    evidence.http_statuses = [...new Set(http.map(event => event.status!))].sort((a, b) => a - b)
    evidence.transport_errors = [...new Set(related.filter(event => event.kind === 'failed')
      .map(event => transportErrors[event.message ?? ''] ?? 'other_transport_error'))].sort()
    for (const event of related.filter(item => item.kind === 'finished')) {
      const id = event.request_id!
      if (inspected.has(id)) continue
      inspected.add(id)
      const response = http.find(item => item.request_id === id)
      const mime = response?.mime_type?.split(';')[0]?.trim().toLowerCase() ?? ''
      const captured = await page.responseBody(id, 32768, journal)
      const metadata = { status: response?.status ?? null, mime: allowedMime.has(mime) ? mime : mime ? 'other' : 'unknown',
        decoded_bytes: captured.status === 'available' ? captured.bytes : null, wire_bytes: event.bytes ?? null }
      if (evidence.wellinos_responses.length >= 16) continue
      if (captured.status !== 'available' || captured.truncated || captured.encoding !== 'utf8') {
        evidence.wellinos_responses.push({ ...metadata, body_status: captured.truncated ? 'truncated' :
          captured.encoding === 'base64' ? 'binary' : captured.status })
      } else {
        evidence.wellinos_responses.push({ ...metadata, body_status: 'available', ...loginResponseShape(captured.body ?? '', secrets) })
      }
    }
    const state = await loginPageState(page, origin, config, lengths)
    desktopObserved ||= Boolean(state?.desktop)
    evidence.button_loading_observed ||= Boolean(state?.loading)
    evidence.ui_feedback = [...new Set([...evidence.ui_feedback, ...(state?.feedback ?? [])
      .filter(label => !initial.feedback.includes(label))])].sort()
    const issue = knownAuthenticationIssue(evidence.wellinos_responses
      .filter(response => response.status && response.status >= 200 && response.status < 300)
      .flatMap(response => response.fields ? [response.fields] : []))
    if (issue) status = issue
    else if (desktopObserved && responses) status = 'desktop_observed'
    else if (evidence.ui_feedback.includes('sdk_connection_failed')) status = 'sdk_connection_failed'
    else if (evidence.ui_feedback.includes('cloud_error')) status = 'cloud_error'
    else if (evidence.ui_feedback.some(label => actionFeedback.has(label))) status = 'additional_action_required'
    else if (evidence.ui_feedback.includes('timeout')) status = 'login_timeout'
    else if (evidence.ui_feedback.some(label => authFeedback.has(label)) || http.some(event => event.status === 401 || event.status === 403)) status = 'authentication_rejected'
    else if (evidence.ui_feedback.includes('network_error') ||
        (evidence.transport_errors.some(error => error !== 'aborted') && !responses)) status = 'network_failed'
    else if (http.some(event => event.status! >= 500)) status = 'server_error'
    if (status !== 'timeout_unknown' && Date.now() - startedAt >= 250 &&
        http.every(event => inspected.has(event.request_id!) || related.some(item => item.kind === 'failed' && item.request_id === event.request_id))) break
    await delay(75)
  } while (Date.now() < deadline)
  return { status, dispatched: true, requests, responses, desktopObserved, evidence: { ...evidence, ...network.summary() } }
}

type WosLoginArgs = z.infer<typeof wosLoginTarget>
const confirmed = new WeakMap<Page, string>()
const desktopProof = new WeakMap<Page, string>()
const attemptKey = (args: WosLoginArgs) => JSON.stringify([args.task_path, args.session, args.owner,
  args.context_id, args.lease_id, args.generation])

export function wosAssignmentSource(configPath: string) {
  return {
    async read(occupied: ReadonlyMap<string, { account: string; username: string; origin: string }>): Promise<WosAssignment[]> {
      const config = await readLoginConfig(configPath)
      const configDir = join(config.wos_root, 'wos4-artifacts', 'config')
      const [ini, developerIni] = await Promise.all([
        privateFile(join(configDir, 'wos4.local.ini')),
        privateFile(join(configDir, 'developer.local.ini'))
      ])
      const lock = await officialWos(config.wos_root, ['lock', 'Status'])
      if (lock.status !== 'ok' || lock.adapter !== 'macos-v1' || lock.exists !== true || lock.pendingTransaction !== false) return []
      const [entry] = iniValues(ini, 'wos4', ['url'])
      if (!safeUrl(entry)) return []
      const origin = new URL(entry).origin
      const [developer] = iniValues(developerIni, 'developer', ['display_name'])
      const candidates = Object.entries(lock.sessions ?? {}) as [string, {
        browser_provider?: string; nagi_slot_id?: string; nagi_page_id?: string; account?: string; task?: string
        execution_context?: { kind: string; state: string; owner: string; context_id: string; lease_id: string; generation: number }
      }][]
      const knownUsernames = candidates.flatMap(([, row]) => {
        if (!row.account) return []
        try { return iniValues(ini, `wos4.account.${row.account}`, ['username']) } catch { return [] }
      }).filter(value => /^[\p{L}\p{N}_.@-]{1,120}$/u.test(value))
      const assignments: WosAssignment[] = []
      for (const [session, row] of candidates) {
        const context = row.execution_context
        const target = pageTarget.safeParse({ slot_id: row.nagi_slot_id, page_id: row.nagi_page_id })
        if (row.browser_provider !== 'nagi' || !target.success || !row.account || context?.kind !== 'main' ||
            context.state !== 'active') continue
        const live = occupied.get(target.data.slot_id)
        const ownership = lock.account_locks?.[row.account]
        if (live ? live.account !== row.account || live.origin !== origin || !row.task :
          ownership?.state !== 'locked' || ownership.owner !== developer || ownership.session !== session) continue
        const claim = wosLoginTarget.safeParse({ ...target.data, task_path: live ? row.task : ownership.task, session, owner: context.owner,
          context_id: context.context_id, lease_id: context.lease_id, generation: context.generation })
        if (!claim.success) continue
        try {
          const account = live?.account ?? iniValues(ini, `wos4.session.${session}`, ['account'])[0]
          if (account !== row.account) continue
          const [username] = iniValues(ini, `wos4.account.${account}`, ['username'])
          if ((live && live.username !== username) || !knownUsernames.includes(username)) continue
          assignments.push({ slotId: target.data.slot_id, pageId: target.data.page_id, origin, account, username,
            lease: attemptKey(claim.data), knownUsernames })
        } catch {
          // A missing account configuration establishes no assignment.
        }
      }
      return assignments.filter(target => candidates.filter(([, other]) => other.browser_provider === 'nagi' &&
        (other.nagi_slot_id === target.slotId || other.nagi_page_id === target.pageId)).length === 1)
    },
    async verify(page: Page, assignment: WosAssignment) {
      const config = await readLoginConfig(configPath)
      if (!config.terminal) return { status: 'pending' as const }
      page.protectLoginValues(assignment.knownUsernames)
      const origin = assignment.origin
      const key = identityPageKey(assignment.lease, page)
      const observed = await observeIdentity(page, origin, assignment.username, key, config.password_selector)
      const business = await readWosBusinessIdentity(page, origin, assignment.username, assignment.knownUsernames)
      const state = await readModelingState(page, origin, config.terminal)
      if (business.status === 'pending' && (!state || (state.phase === 'desktop' && !state.desktop_verified))) {
        return { status: 'pending' as const }
      }
      if (observed !== 'mismatch' || business.actual) return { status: observed, actual: business.actual }
      const actual = await page.evaluate<string | undefined>(`(() => {
        if (window !== window.top || location.origin !== ${JSON.stringify(origin)}) return
        const current = sessionStorage.getItem('username')
        return ${JSON.stringify(assignment.knownUsernames)}.includes(current) ? current : undefined
      })()`)
      return { status: observed, actual }
    }
  }
}

const leaseCheckCache = new Map<string, { fingerprint: string; expires: number; receipt: unknown }>()
const LEASE_CHECK_TTL_MS = 2_500

async function readOnlyLeaseFingerprint(root: string, argv: string[]) {
  // 原理：仅对不含任何派发标记的只读 check-nagi-lease 与 lock Status 做短窗复用；锁表、任务契约、操作权或本地配置任一文件变化即刻失效重验。
  const isLeaseRead = argv[0] === 'browser' && argv[1] === 'check-nagi-lease' &&
    !argv.some(arg => arg.endsWith('-dispatch') || arg === '--client-screen-confirm-after')
  const isLockStatus = argv.length === 2 && argv[0] === 'lock' && argv[1] === 'Status'
  if (!isLeaseRead && !isLockStatus) return null
  const taskIndex = isLeaseRead ? argv.indexOf('--task-path') : -1
  const taskPath = taskIndex >= 0 && taskIndex + 1 < argv.length ? argv[taskIndex + 1] : ''
  const files = [
    join(root, 'wos4-artifacts', 'config', 'wos4.session-locks.local.json'),
    join(root, 'wos4-artifacts', 'config', 'wos4.local.ini'),
    join(root, 'wos4-artifacts', 'config', 'developer.local.ini')
  ]
  if (taskPath) {
    const resolvedTask = isAbsolute(taskPath) ? taskPath : resolve(root, taskPath)
    files.push(
      join(resolvedTask, 'AU-META.json'),
      join(resolvedTask, 'operation-control.json'),
      join(resolvedTask, '施工进度.md')
    )
  }
  try {
    const stamps = await Promise.all(files.map(async file => {
      const info = await stat(file)
      return `${info.ino}:${info.mtimeMs}:${info.size}`
    }))
    return stamps.join('|')
  } catch {
    return null
  }
}

async function officialWos(root: string, argv: string[]) {
  // A proof can spend separate budgets on app signing, storage and listener checks, and the live seat read.
  const [command, action] = argv
  const fingerprint = await readOnlyLeaseFingerprint(root, argv)
  const cacheKey = fingerprint ? `${root}\0${JSON.stringify(argv)}` : null
  if (cacheKey && fingerprint) {
    const hit = leaseCheckCache.get(cacheKey)
    if (hit && hit.fingerprint === fingerprint && Date.now() < hit.expires) {
      return structuredClone(hit.receipt)
    }
  }
  const formalProof = command === 'browser' && ['check-nagi-lease', 'authorize-nagi-bootstrap'].includes(action) ||
    ['model-directory-capture', 'published-call-capture', 'blue-client-open', 'calculation-submit'].includes(command) ||
    (command === 'backend-compile' || command === 'backend-debug') && ['authorize', 'consume', 'complete', 'observe'].includes(action)
  const { stdout } = await run(join(root, 'wos4-artifacts', 'scripts', 'wos4'),
    ['--repo-root', root, ...argv], { cwd: root, timeout: formalProof ? 35_000 : 6000 })
  const parsed = JSON.parse(stdout)
  const okStatus = command === 'lock' && action === 'Status' ? 'ok' : 'pass'
  if (cacheKey && fingerprint && parsed && typeof parsed === 'object' && parsed.status === okStatus) {
    if (leaseCheckCache.size > 64) leaseCheckCache.clear()
    leaseCheckCache.set(cacheKey, { fingerprint, expires: Date.now() + LEASE_CHECK_TTL_MS, receipt: parsed })
  }
  return parsed
}

export async function wosStartLeasedSlot(slots: Slots, args: z.infer<typeof wosStartLeasedSlotTarget>, configPath: string) {
  try {
    const config = await readLoginConfig(configPath)
    // 原理：受系统保护的配置先走专用读取器，待访问确认时可立即报告状态，尚未派发宿主或创建席位。
    const ini = await privateFile(join(config.wos_root, 'wos4-artifacts', 'config', 'wos4.local.ini'))
    const [entry] = iniValues(ini, 'wos4', ['url'])
    if (!safeUrl(entry)) throw new Error('invalid_wos_login_contract')
    const result = await officialWos(config.wos_root, ['browser', 'authorize-nagi-bootstrap',
      ...hostLeaseArgs(args), '--nagi-profile-id', args.profile_id])
    const permit = z.object({ status: z.literal('pass'), profile_id: nagiBootstrapProfile,
      accounts: z.array(wosAccountAlias).max(128).refine(accounts => new Set(accounts).size === accounts.length) }).parse(result)
    if (permit.profile_id !== args.profile_id) throw new Error('wos_bootstrap_profile_changed')
    const candidates = permit.accounts.map(account => {
      const [username] = iniValues(ini, `wos4.account.${account}`, ['username', 'password'])
      return { account, username }
    })
    return await slots.start({ profile_id: args.profile_id, platform: 'wos', url: entry, ephemeral: true },
      { origin: new URL(entry).origin, candidates })
  } catch (error) {
    rethrowWosConfigAccess(error)
    if (error instanceof SlotError) throw error
    throw new SlotError('wos_leased_slot_rejected', 'The WOS bootstrap profile or configured accounts could not be authorized.')
  }
}

async function verifiedLease(slots: Slots, args: WosLoginArgs, configPath: string, phase: 'login' | 'authenticated', navigation?: 'Inspect' | 'Operate', securitySuffix?: string, secondaryAuth = false, editorScope?: EditorScope, pageStateScope?: PageStateScope, workerSave?: WorkerSaveScope, property?: CalculationPropertyScope, layout?: LayoutScope, create?: PageCreateScope, assembly?: PageAssemblyScope, table?: TableScope) {
  const config = await readLoginConfig(configPath)
  const configDir = join(config.wos_root, 'wos4-artifacts', 'config')
  const [ini, developerIni] = await Promise.all([
    privateFile(join(configDir, 'wos4.local.ini')),
    privateFile(join(configDir, 'developer.local.ini'))
  ])
  const [entryUrl] = iniValues(ini, 'wos4', ['url'])
  const liveAccount = slots.leasedWosAccount(args.slot_id, args.page_id)
  const configuredAccount = liveAccount?.account ?? iniValues(ini, `wos4.session.${args.session}`, ['account'])[0]
  const [developer] = iniValues(developerIni, 'developer', ['display_name'])
  const origin = new URL(entryUrl).origin
  const credentials = (includePassword: boolean) => {
    const values = iniValues(ini, `wos4.account.${configuredAccount}`, includePassword ? ['username', 'password'] : ['username'])
    if (liveAccount && (liveAccount.origin !== origin || liveAccount.username !== values[0])) throw new Error('wos_login_account_changed')
    return values
  }
  if (liveAccount) credentials(false)
  if (!safeUrl(entryUrl) || (config.receipt && (new URL(config.receipt.url).origin !== origin ||
      config.receipt.method !== 'POST' || config.receipt.request_fields || !Object.keys(config.receipt.response_fields).length))) {
    throw new Error('invalid_wos_login_contract')
  }
  const official = (argv: string[]) => officialWos(config.wos_root, argv)
  const businessEditor = typeof editorScope === 'object'
  const defineOperation = businessEditor ? editorScope.defineOperation : undefined
  const setupRead = businessEditor && editorScope.setup === true
  const editorTarget = businessEditor ? editorScope.target : editorScope
  const scope = businessEditor || workerSave?.business ? 'business-editor' :
    table ? 'table-experiment' : assembly ? 'page-assembly' : create ? 'page-create' : layout ? 'layout-column-width' : property ? 'calculation-property-roundtrip' : workerSave ? 'editor-save' :
    pageStateScope ? 'page-state' : editorTarget ? 'editor-probe' : securitySuffix ? 'security-read' : 'navigation'
  let pageStateReceipt: z.infer<typeof stateScopeReceipt> | undefined
  let workerReceipt: z.infer<typeof workerSaveReceipt> | undefined
  let propertyReceipt: z.infer<typeof calculationPropertyAuthority> | undefined
  let layoutReceipt: z.infer<typeof layoutAuthority> | undefined
  let pageCreateReceipt: z.infer<typeof pageCreateAuthority> | undefined
  let tableReceipt: z.infer<typeof tableAuthority> | undefined
  let assemblyReceipt: z.infer<typeof assemblyAuthority> | undefined
  let definitionReceipt: z.infer<typeof businessDefinitionAuthority> | undefined
  let hasAccountBinding = false
  const check = async (targetSelector?: string, dispatch = false) => {
    const seat = await slots.wosSeatWhileControlled(args.slot_id, args.page_id, origin, targetSelector)
    if ((targetSelector && !seat.hit) || !seat.storage_id || seat.wos_account !== liveAccount?.account) throw new Error('wos_login_seat_mismatch')
    const receipt = await official(['browser', 'check-nagi-lease', '--task-path', args.task_path,
      '--session', args.session, '--owner', args.owner, '--context-id', args.context_id, '--lease-id', args.lease_id,
      '--generation', String(args.generation), '--instance-id', seat.instance_id, '--pid', String(seat.pid),
      '--storage-id', seat.storage_id, '--slot-id', seat.slot_id, '--page-id', seat.page_id,
      ...(navigation ? ['--wos-scope', scope, '--wos-intent', navigation] : []),
      ...(securitySuffix ? ['--security-suffix', securitySuffix] : []), ...(secondaryAuth ? ['--security-secondary-auth'] : []),
      ...(editorTarget ? ['--editor-target', editorTarget] : []),
      ...(defineOperation ? ['--editor-operation-id', defineOperation, ...(dispatch ? ['--editor-dispatch'] : [])] : []),
      ...(setupRead ? ['--editor-setup'] : []),
      ...(pageStateScope ? ['--page-state-target', pageStateScope.target, '--page-state-action', pageStateScope.action] : []),
      ...(workerSave ? ['--editor-target', workerSave.target, '--editor-operation-id', workerSave.operationId] : []),
      ...(property ? ['--property-target', property.target, '--property-action', property.action] : []),
      ...(property?.ticket ? ['--property-ticket', property.ticket] : []), ...(dispatch && property ? ['--property-dispatch'] : []),
      ...(layout ? ['--layout-target', layout.target, '--layout-action', layout.action] : []),
      ...(layout?.request ? ['--layout-column', layout.request.column, '--layout-delta', String(layout.request.delta),
        '--layout-operation', layout.request.operation] : []),
      ...(layout?.ticket ? ['--layout-ticket', layout.ticket] : []), ...(dispatch && layout ? ['--layout-dispatch'] : []),
      ...(create ? ['--page-create-target',create.target,'--page-create-action',create.action] : []),
      ...(create?.ticket ? ['--page-create-ticket',create.ticket] : []), ...(dispatch && create ? ['--page-create-dispatch'] : []),
      ...(assembly ? ['--page-assembly-target',assembly.target,'--page-assembly-action',assembly.action] : []),
      ...(assembly?.ticket ? ['--page-assembly-ticket',assembly.ticket] : []),...(dispatch&&assembly?['--page-assembly-dispatch']:[]),
      ...(table ? ['--table-target', table.target, '--table-mode', table.mode] : []),
      ...(table?.ticket ? ['--table-ticket', table.ticket] : []), ...(dispatch && table ? ['--table-dispatch'] : [])])
    const tablePermit = table ? tableAuthority.parse(receipt.table_experiment) : undefined
    const editor = editorTarget && !defineOperation ? (businessEditor ? businessEditorAuthority : editorAuthority).parse(receipt.editor) : undefined
    const definition = defineOperation ? businessDefinitionAuthority.parse(receipt.editor) : undefined
    const guard = pageStateScope ? stateScopeReceipt.parse(receipt.page_state) : undefined
    const worker = workerSave ? workerSaveReceipt.parse(receipt.editor) : undefined
    const calculation = property ? calculationPropertyAuthority.parse(receipt.property_roundtrip) : undefined
    const layoutPermit = layout ? layoutAuthority.parse(receipt.layout_column_width) : undefined
    const createPermit = create ? pageCreateAuthority.parse(receipt.page_create) : undefined
    const assemblyPermit = assembly ? assemblyAuthority.parse(receipt.page_assembly) : undefined
    if (receipt.status !== 'pass' || receipt.operator !== 'codex' || receipt.session !== args.session ||
        (navigation && (receipt.scope !== scope || receipt.intent !== navigation)) ||
        (table && (!tablePermit || receipt.table_target !== table.target || receipt.table_mode !== table.mode ||
          table.target !== `business-event:${tablePermit.parent_model}/${tablePermit.table_name}`)) ||
        (defineOperation && (!definition || receipt.editor_target !== editorTarget || receipt.editor_object_id !== definition.object_id ||
          definition.operation_id !== defineOperation || (dispatch && !definition.claimed))) ||
        (editor && (receipt.editor_target !== editorTarget || receipt.editor_object_id !== editor.object_id ||
          (setupRead && (editor.engine !== 'monaco' || editor.object_id !== 'onCreate')) ||
          (navigation === 'Operate' && editor.baseline_sha256 === null) ||
          (editor.engine === 'ace' && editorTarget !== `page-sprite:${editor.group}/${editor.model}/${editor.page}`))) ||
        (pageStateScope && (!guard || receipt.page_state_target !== pageStateScope.target ||
          receipt.page_state_action !== pageStateScope.action || Boolean(guard.control) !== (navigation === 'Operate') ||
          (guard.identity.source !== 'attribute' && guard.identity.expected !== guard.object_id))) ||
        (workerSave && (!worker || receipt.editor_target !== workerSave.target || receipt.editor_object_id !== worker.object_id ||
          worker.operation_id !== workerSave.operationId || !workerSave.target.startsWith('backend-function:') ||
          Boolean(workerSave.business) !== (worker.operation === 'business-method-save') ||
          (!workerSave.business && !workerSave.target.endsWith('/INagiEditorProbe')) || (worker.receipt &&
            (new URL(worker.receipt.url).origin !== origin || worker.receipt.method === 'GET' ||
              !Object.keys(worker.receipt.request_fields ?? {}).length || !Object.keys(worker.receipt.response_fields).length)))) ||
        (property && (!calculation || receipt.property_target !== property.target || receipt.property_action !== property.action ||
          !property.target.startsWith('backend-function:') || !property.target.endsWith('/INagiEditorProbe'))) ||
        (layout && (!layoutPermit || receipt.layout_target !== layout.target || receipt.layout_action !== layout.action ||
          (layout.request && (receipt.layout_column !== layout.request.column || receipt.layout_delta !== layout.request.delta ||
            receipt.layout_operation !== layout.request.operation || layoutPermit.column_name !== layout.request.column ||
            layoutPermit.requested_width - layoutPermit.expected_width !== layout.request.delta || !layoutPermit.preview_component)) ||
          !layout.target.startsWith('page-sprite:') || !layout.target.endsWith('/' + layoutPermit.page_name))) ||
        (create && (!createPermit || receipt.page_create_target!==create.target || receipt.page_create_action!==create.action ||
          !create.target.startsWith('page-sprite:') || !create.target.endsWith('/'+createPermit.parent_model+'/'+createPermit.page_name))) ||
        (assembly && (!assemblyPermit || receipt.page_assembly_target!==assembly.target || receipt.page_assembly_action!==assembly.action ||
          !assembly.target.startsWith('page-sprite:') || !assembly.target.endsWith('/'+assemblyPermit.page_name))) ||
        (securitySuffix && receipt.suffix !== securitySuffix) || (secondaryAuth && receipt.secondary_auth !== true)) {
      throw new Error('wos_login_lease_rejected')
    }
    if ('account_binding' in receipt) {
      const digest = sha256(JSON.stringify([args.task_path, args.session, args.owner, args.context_id, args.lease_id,
        args.generation, seat.instance_id, seat.storage_id, seat.slot_id, seat.page_id, seat.pid, configuredAccount, developer]))
      if (receipt.account_binding?.version !== 1 || receipt.account_binding?.sha256 !== digest) {
        throw new Error('wos_login_account_unbound')
      }
      hasAccountBinding = true
    } else if (hasAccountBinding || liveAccount) {
      throw new Error('wos_login_account_unbound')
    }
    pageStateReceipt = guard
    workerReceipt = worker
    propertyReceipt = calculation
    layoutReceipt = layoutPermit
    pageCreateReceipt = createPermit
    assemblyReceipt = assemblyPermit
    tableReceipt = tablePermit
    definitionReceipt = definition
    return editor
  }
  const editor = await check(phase === 'login' ? config.username_selector : undefined)
  if (!hasAccountBinding) {
    // Older hosts attest the account separately. A malformed binding never takes this path.
    const lock = await official(['lock', 'Status'])
    const row = lock.sessions?.[args.session]
    const account = row?.account
    const accountLock = typeof account === 'string' && account ? lock.account_locks?.[account] : undefined
    const context = row?.execution_context
    if (lock.status !== 'ok' || lock.pendingTransaction !== false || lock.adapter !== 'macos-v1' ||
        accountLock?.state !== 'locked' || accountLock.session !== args.session || accountLock.task !== args.task_path ||
        accountLock.owner !== developer || context?.kind !== 'main' || context.state !== 'active' ||
        context.owner !== args.owner || context.context_id !== args.context_id || context.lease_id !== args.lease_id ||
        context.generation !== args.generation) throw new Error('wos_login_account_unbound')
    if (configuredAccount !== account) throw new Error('wos_login_account_changed')
  }
  return { config, origin, check, credentials, account: configuredAccount, navigation, editor,
    get pageStateReceipt() { return pageStateReceipt }, get workerReceipt() { return workerReceipt },
    get propertyReceipt() { return propertyReceipt }, get layoutReceipt() { return layoutReceipt },
    get pageCreateReceipt() { return pageCreateReceipt }, get assemblyReceipt() { return assemblyReceipt },
    get tableReceipt() { return tableReceipt }, get definitionReceipt() { return definitionReceipt } }
}

const businessIdentityProofs = new WeakMap<Page, { key: string; origin: string; username: string }>()

function identityPageKey(leaseKey: string, page: Page) {
  return JSON.stringify([leaseKey, page.rootNavigationRevision, page.controlSurfaceRevision])
}

async function observeIdentity(page: Page, origin: string, username: string, key?: string, passwordSelector?: string) {
  const storage = await page.evaluate<'verified' | 'mismatch' | 'pending' | 'login'>(`(() => {
    if (window !== window.top || location.origin !== ${JSON.stringify(origin)}) return 'login'
    const observed = sessionStorage.getItem('username')
    if (observed?.trim()) return observed === ${JSON.stringify(username)} ? 'verified' : 'mismatch'
    const passwordSelector = ${JSON.stringify(passwordSelector ?? null)}
    if (passwordSelector && [...document.querySelectorAll(passwordSelector)].some(node =>
        node.checkVisibility({visibilityProperty:true, opacityProperty:true}))) return 'login'
    return 'pending'
  })()`).catch(() => 'login' as const)
  if (!key) return storage === 'login' ? 'pending' : storage
  if (storage === 'login' || storage === 'mismatch') {
    businessIdentityProofs.delete(page)
    return storage === 'login' ? 'pending' : storage
  }
  const business = await readWosBusinessIdentity(page, origin, username).catch(() => null)
  if (!business) return storage === 'verified' ? 'verified' : 'pending'
  if (business.status === 'mismatch') {
    businessIdentityProofs.delete(page)
    return 'mismatch'
  }
  if (business.panel) {
    if (business.status === 'verified') businessIdentityProofs.set(page, { key, origin, username })
    else businessIdentityProofs.delete(page)
    return storage === 'verified' ? 'verified' : business.status
  }
  const proof = businessIdentityProofs.get(page)
  if (proof?.key === key && proof.origin === origin && proof.username === username) return 'verified'
  return storage
}

type VerifiedLease = Awaited<ReturnType<typeof verifiedLease>>

async function recordObservedIdentity(slots: Slots, args: WosLoginArgs, page: Page,
  configPath: string, lease: VerifiedLease) {
  const [username] = lease.credentials(false)
  page.protectLoginValues([username])
  const revision = page.rootNavigationRevision
  await lease.check()
  const identityKey = identityPageKey(attemptKey(args), page)
  const status = await observeIdentity(page, lease.origin, username, identityKey, lease.config.password_selector)
  if (revision !== page.rootNavigationRevision || status !== 'verified') {
    slots.revokeWosIdentity(args.slot_id, page)
    return revision !== page.rootNavigationRevision ? 'pending' : status
  }
  slots.recordWosIdentity(args.slot_id, {
    page, revision, username, account: lease.account,
    verify: async () => {
      if (page.rootNavigationRevision !== revision) return false
      const current = await verifiedLease(slots, args, configPath, 'authenticated', lease.navigation)
      const identity = current.account === lease.account && current.origin === lease.origin &&
        current.credentials(false)[0] === username &&
        await observeIdentity(page, lease.origin, username, identityPageKey(attemptKey(args), page), current.config.password_selector) === 'verified'
      return identity && page.rootNavigationRevision === revision
    }
  })
  return status
}

export async function verifyWosIdentity(slots: Slots, args: WosLoginArgs, configPath: string) {
  return slots.mutate(args.slot_id, args.page_id, async page => {
    try {
      const key = attemptKey(args)
      const status = confirmed.get(page) === key
        ? await recordObservedIdentity(slots, args, page, configPath, await verifiedLease(slots, args, configPath, 'authenticated'))
        : await slots.verifyAssignedWosIdentity(args.slot_id, page, key)
      return { status, identity_verified: status === 'pending' ? null : status === 'verified' }
    } catch (error) {
      rethrowWosConfigAccess(error)
      throw new SlotError('wos_identity_rejected', 'The current WOS seat or lease could not be verified.')
    }
  })
}

export const wosBackendCompileTarget = wosLoginTarget.extend({ operation_id: z.uuid(),
  action: z.enum(['compile', 'observe']).optional(), expected: backendCompileExpected.optional(),
  business: z.literal(true).optional(), editor_target: identifier.optional()
}).strict().refine(args => (args.action !== 'observe' || !args.expected) && Boolean(args.business) === Boolean(args.editor_target))

export function wosBackendCompile(slots: Slots, args: z.infer<typeof wosBackendCompileTarget>, configPath: string) {
  return slots.mutate(args.slot_id, args.page_id, async (page, journal) => {
    // 原理：合同和一次票由 WOS 宿主核发，MCP 参数只包含已冻结票标识及当前租约。
    const lease = await (args.business ? verifiedLease(slots, args, configPath, 'authenticated', 'Inspect', undefined, false,
      { target: args.editor_target!, business: true }) : verifiedLease(slots, args, configPath, 'authenticated')).catch(error => {
      rethrowWosConfigAccess(error)
      throw new SlotError('backend_compile_not_authorized', 'The compile lease could not be verified.')
    })
    const businessArgs = args.business ? ['--business-target', args.editor_target!] : []
    if (args.action === 'observe') {
      return hostCommand(lease.config.wos_root, ['backend-compile', 'observe', ...hostLeaseArgs(args),
        '--operation-id', args.operation_id, '--slot-id', args.slot_id, '--page-id', args.page_id, ...businessArgs], ['outcome_unknown'])
    }
    const [username] = lease.credentials(false)
    const host = async (action: 'authorize' | 'consume' | 'complete', extra: string[] = []) => {
      const seat = await slots.wosSeatWhileControlled(args.slot_id, args.page_id, lease.origin)
      if (!seat.storage_id || !seat.instance_id) throw new Error('backend_compile_seat_missing')
      return officialWos(lease.config.wos_root, ['backend-compile', action,
        '--task-path', args.task_path, '--session', args.session, '--owner', args.owner,
        '--context-id', args.context_id, '--lease-id', args.lease_id, '--generation', String(args.generation),
        '--operation-id', args.operation_id, '--slot-id', seat.slot_id, '--page-id', seat.page_id,
        '--instance-id', seat.instance_id, '--storage-id', seat.storage_id, '--pid', String(seat.pid), ...businessArgs, ...extra])
    }
    const permit = async (before?: { fingerprint: string; frame_id: string; model_identity: string }) => {
      const reject = () => new SlotError('backend_compile_not_authorized', 'The dedicated compile contract or one-shot permit is unavailable.')
      try {
        const revision = page.rootNavigationRevision
        if (page.state().site_notice?.blocking ||
            await observeIdentity(page, lease.origin, username, identityPageKey(attemptKey(args), page),
              lease.config.password_selector) !== 'verified') throw reject()
        const result = await host(before ? 'consume' : 'authorize', before
          ? ['--baseline', before.fingerprint, '--frame-id', before.frame_id, '--model-identity', before.model_identity]
          : [])
        if (result.status !== 'pass' || result.claimed !== Boolean(before) ||
            revision !== page.rootNavigationRevision) throw reject()
        const authority = compileAuthority.parse(result.authority)
        if (('receipt' in authority && new URL(authority.receipt.url).origin !== lease.origin) || Boolean(args.business) !== ('contract' in authority) ||
            ('contract' in authority && (authority.resource !== args.editor_target || lease.editor?.engine !== 'monaco' ||
              lease.editor.calculation_guid !== authority.calculation_guid || lease.editor.object_id !== authority.object_id))) throw reject()
        return authority
      } catch { throw reject() }
    }
    const result = await compileBackend(page, journal, lease.origin, await permit(), permit, args.expected)
    // 原理：先持久化原票终态，调用端断开 MCP 时可通过同票冷读。
    try {
      const saved = await host('complete', ['--receipt-json', JSON.stringify(result)])
      if (saved.status !== 'pass' || saved.receipt_recorded !== true) throw new Error('backend_compile_receipt_missing')
    } catch {
      throw new SlotError('backend_compile_receipt_not_persisted', 'The compile may have run. Observe the original one-shot ticket.')
    }
    return result
  }, args.action === 'observe' ? 'read-existing-receipt' : 'mutate')
}

export const wosBackendDebugTarget = wosLoginTarget.extend({
  operation_id: z.uuid(), editor_target: identifier, action: z.enum(['run', 'observe', 'prepare', 'run-prepared']).optional()
}).strict()

export const wosCalculationSubmitTarget = wosLoginTarget.extend({
  operation_id: z.uuid(), frame_id: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
  action: z.enum(['submit', 'observe', 'cold-read'])
}).strict()

export function wosCalculationSubmit(slots: Slots, args: z.infer<typeof wosCalculationSubmitTarget>, configPath: string) {
  return slots.mutate(args.slot_id, args.page_id, async (page, journal) => {
    const lease = await verifiedLease(slots, args, configPath, 'authenticated')
    const [username] = lease.credentials(false)
    const revision = page.rootNavigationRevision
    const check = async () => {
      await lease.check()
      if (page.rootNavigationRevision !== revision || page.dialog() || page.state().site_notice?.blocking ||
          await observeIdentity(page, lease.origin, username, identityPageKey(attemptKey(args), page),
            lease.config.password_selector) !== 'verified' || page.rootNavigationRevision !== revision) {
        throw new SlotError('calculation_submit_identity_changed', 'The bound WOS worker identity changed.')
      }
    }
    const host = (action: string, extra: string[] = []) => officialWos(lease.config.wos_root,
      ['calculation-submit', action, ...hostLeaseArgs(args), '--operation-id', args.operation_id,
        '--nagi-slot-id', args.slot_id, '--nagi-page-id', args.page_id, '--frame-id', args.frame_id, ...extra])
    await check()
    const permit = await host(args.action === 'submit' ? 'permit' : args.action === 'cold-read' ? 'cold-permit' : 'pending')
    const authority = calculationSubmitAuthority.parse(permit.authority)
    if (permit.status !== 'pass' || authority.releaseId !== args.operation_id) {
      throw new SlotError('calculation_submit_scope_invalid', 'The calculation submission ticket was not authorized.')
    }
    if (args.action === 'cold-read') {
      const version = String(permit.version ?? '')
      if (!/^[1-9][0-9]{0,9}$/.test(version)) {
        throw new SlotError('calculation_submit_version_unverified', 'No positive native version was observed on the original ticket.')
      }
      const originalClosed = async () => !(await page.frameList()).some(item => item.id === permit.ticket.frameId)
      if (!await originalClosed()) throw new SlotError('calculation_submit_old_worker_open', 'Close the original worker before the independent read.')
      const cold = await readCalculationSources(page, args.frame_id, lease.origin, authority, version, check)
      await check()
      return host('record-cold', ['--proof-json', JSON.stringify({ frameId: cold.frameId, document: cold.document,
        openedAt: Math.trunc(cold.time), version: Number(version),
        sources: Object.fromEntries(Object.entries(cold.sources).map(([name, source]) => [name, source.sha256])),
        originalClosed: await originalClosed() })])
    }
    const result = args.action === 'submit'
      ? await dispatchCalculationSubmit(page, journal, args.frame_id, lease.origin, authority, check, async (stage, ticket) => {
        const receipt = await host(stage, ['--proof-json', JSON.stringify(ticket)])
        if (receipt.status !== 'pass' || receipt.claimed !== true) {
          throw new SlotError('calculation_submit_claim_unknown', 'Observe the original calculation ticket.')
        }
      })
      : await observeCalculationSubmit(page, journal, lease.origin, authority, calculationSubmitTicket.parse(permit.ticket))
    if (result.status === 'outcome_unknown') return result
    await check()
    return host('record', ['--proof-json', JSON.stringify(result)])
  })
}

export function wosBackendDebug(slots: Slots, args: z.infer<typeof wosBackendDebugTarget>, configPath: string) {
  return slots.mutate(args.slot_id, args.page_id, async (page, journal) => {
    const lease = await verifiedLease(slots, args, configPath, 'authenticated', 'Inspect', undefined, false,
      { target: args.editor_target, business: true })
    const [username] = lease.credentials(false)
    const host = async (action: 'authorize' | 'consume' | 'complete' | 'observe' | 'window-open' | 'window-state', extra: string[] = []) => {
      const seat = await slots.wosSeatWhileControlled(args.slot_id, args.page_id, lease.origin)
      if (!seat.storage_id || !seat.instance_id) throw new Error('backend_debug_seat_missing')
      return officialWos(lease.config.wos_root, ['backend-debug', action, ...hostLeaseArgs(args),
        '--editor-target', args.editor_target, '--operation-id', args.operation_id,
        '--slot-id', seat.slot_id, '--page-id', seat.page_id, '--instance-id', seat.instance_id,
        '--storage-id', seat.storage_id, '--pid', String(seat.pid), ...extra])
    }
    if (args.action === 'observe') return host('observe')
    const permit = async (action: 'authorize' | 'consume') => {
      const revision = page.rootNavigationRevision
      if (page.state().site_notice?.blocking ||
          await observeIdentity(page, lease.origin, username, identityPageKey(attemptKey(args), page),
            lease.config.password_selector) !== 'verified') {
        throw new SlotError('backend_debug_identity_unverified', 'The current WOS account could not be verified.')
      }
      const result = await host(action)
      const authority = workOrderDebugAuthority.parse(result.authority)
      if (result.status !== 'pass' || result.claimed !== (action === 'consume') || revision !== page.rootNavigationRevision ||
          authority.resource !== args.editor_target || lease.editor?.engine !== 'monaco' ||
          lease.editor.object_id !== (authority.revision === 'au-method-v1' ? 'onCreate' : debugMethod(authority)) &&
          !(authority.revision === 'generic-method-v1' && ['onCreate', debugMethod(authority)].includes(lease.editor.object_id)) ||
          lease.editor.calculation_guid !== authority.calculation_guid) {
        throw new SlotError('backend_debug_not_authorized', 'The dedicated runtime ticket or original worker is unavailable.')
      }
      return authority
    }
    const authority = await permit('authorize')
    const formalSeed = authority.revision === 'plan-seed-v1'
    if (!formalSeed && (args.action === 'prepare' || args.action === 'run-prepared')) {
      throw new SlotError('backend_debug_prepared_scope_mismatch', 'Preparation requires an approved formal AU seed ticket.')
    }
    const debugCredentials = await privateFile(join(lease.config.wos_root, 'wos4-artifacts', 'config', 'wos4.shared-accounts.local.ini'))
      .then(ini => iniValues(ini, 'debug_business', ['username', 'password']))
    const [debugUsername, debugPassword] = debugCredentials
    // 正式 AU 仅允许使用本任务登记的具名调试账号，仍由原有受保护配置取凭据。
    if ('debug_account_sha256' in authority && authority.debug_account_sha256 && sha256(debugUsername) !== authority.debug_account_sha256) {
      throw new SlotError('backend_debug_account_scope_mismatch', 'The configured business account is outside this AU.')
    }
    page.protectLoginValues(debugCredentials)
    // 原理：正式阶段5先在同 worker 冷验配置。配置单独失败不占用种数票。
    const execution = args.action === 'prepare' ? 'prepare' : formalSeed ? 'run-prepared' : 'run'
    const result = await runWorkOrderDebug(page, journal, lease.origin, authority, [debugUsername, debugPassword],
      () => permit('consume'), async action => {
        const result = await host(action)
        if (result.status !== 'pass' || typeof result.expires_at !== 'number' || typeof result.window !== 'string') {
          throw new SlotError('backend_debug_window_closed', 'The original temporary runtime window is no longer verified.')
        }
        return result
      }, execution)
    if (result.status === 'configuration_ready' || result.status === 'configuration_not_ready') return result
    try {
      const saved = await host('complete', ['--receipt-json', JSON.stringify(result)])
      if (saved.status !== 'pass' || saved.receipt_recorded !== true) throw new Error('backend_debug_receipt_missing')
    } catch {
      throw new SlotError('backend_debug_receipt_not_persisted', 'The debug session may have run. Observe the original ticket.')
    }
    return result
  }, args.action === 'observe' ? 'read-existing-receipt' : 'mutate')
}

export const wosWorkOrderRuntimeTarget = wosLoginTarget.extend({
  backend: wosBackendDebugTarget, runtime_phase: z.enum(['precheck', 'observe'])
}).strict()

export function wosWorkOrderRuntime(slots: Slots, args: z.infer<typeof wosWorkOrderRuntimeTarget>, configPath: string) {
  return slots.mutate(args.slot_id, args.page_id, async page => {
    const lease = await verifiedLease(slots, args, configPath, 'authenticated', 'Inspect')
    const revision = page.rootNavigationRevision
    const [username] = lease.credentials(false)
    const current = await slots.wosSeatWhileControlled(args.slot_id, args.page_id, lease.origin)
    if (!current.storage_id || !current.instance_id || args.slot_id === args.backend.slot_id ||
        await observeIdentity(page, lease.origin, username, identityPageKey(attemptKey(args), page),
          lease.config.password_selector) !== 'verified') {
      throw new SlotError('backend_debug_runtime_identity_unverified', 'The paired frontend account could not be verified.')
    }
    const seat = { slot_id: current.slot_id, page_id: current.page_id, instance_id: current.instance_id,
      storage_id: current.storage_id, pid: current.pid }
    const reference = args.backend
    const result = await officialWos(lease.config.wos_root, ['backend-debug', 'runtime-authorize', ...hostLeaseArgs(reference),
      '--editor-target', reference.editor_target, '--operation-id', reference.operation_id,
      '--slot-id', reference.slot_id, '--page-id', reference.page_id, '--front-seat-json', JSON.stringify(seat),
      '--runtime-phase', args.runtime_phase])
    if (result.status !== 'pass' || revision !== page.rootNavigationRevision) {
      throw new SlotError('backend_debug_runtime_identity_unverified', 'The original frontend runtime scope could not be verified.')
    }
    const observed = await readWorkOrderRuntime(page, lease.origin, jointRuntimeScope.parse(result.scope), args.runtime_phase)
    if (revision !== page.rootNavigationRevision || await observeIdentity(page, lease.origin, username,
      identityPageKey(attemptKey(args), page), lease.config.password_selector) !== 'verified') {
      throw new SlotError('backend_debug_runtime_identity_unverified', 'The paired frontend account changed during runtime verification.')
    }
    return observed
  })
}

const guided = new WeakMap<Page, string>()
export const wosGuideTarget = wosLoginTarget.extend({
  ui: z.object({ target: visibleTargetSchema, hash: z.string().startsWith('#').max(512).optional() }),
  receipt: receiptSchema.optional()
})

export async function guideWosDesktop(slots: Slots, args: z.infer<typeof wosGuideTarget>, configPath: string) {
  return slots.mutate(args.slot_id, args.page_id, async (page, journal) => {
    const key = attemptKey(args)
    try {
      const lease = await verifiedLease(slots, args, configPath, 'authenticated', confirmed.get(page) === key ? undefined : 'Operate')
      const { config, origin, check, credentials } = lease
      const terminal = config.terminal
      if (!terminal || terminal.text !== 'WellinFusion' || guided.get(page) === key ||
          (args.receipt && new URL(args.receipt.url).origin !== origin)) {
        throw new SlotError('wos_guide_rejected', 'The approved desktop entry or its unused login lease could not be verified.')
      }
      const target = { selector: terminal.selector, text: terminal.text }
      if (!await matchesVisibleEffect(page, { target, hash: terminal.hash, origin })) {
        throw new SlotError('wos_guide_rejected', 'Expected one visible WellinFusion entry on the verified desktop.')
      }
      const [username] = credentials(false)
      page.protectLoginValues([username])
      const before = await observeIdentity(page, origin, username, identityPageKey(key, page))
      if (before !== 'verified') slots.revokeWosIdentity(args.slot_id, page)
      if (before === 'pending' && confirmed.get(page) !== key) throw new SlotError('wos_identity_required', 'The assigned account is still unverified.')
      if (before === 'mismatch') throw new SlotError('wos_identity_mismatch', 'The observed account differs from the leased account.')
      await check()
      const result = await observeClick(page, journal, target, undefined, args.receipt, { ...args.ui, origin },
        undefined, () => { guided.set(page, key) })
      const identity = await recordObservedIdentity(slots, args, page, configPath, lease)
      if (identity === 'mismatch') throw new SlotError('wos_identity_mismatch', 'The observed account differs from the leased account.')
      return { status: result.status, dispatched: result.dispatched, identity_status: identity,
        identity_verified: identity === 'pending' ? null : true }
    } catch (error) {
      if (error instanceof SlotError) throw error
      throw new SlotError('wos_guide_rejected', 'The current WOS desktop or lease could not be verified.')
    }
  })
}

export const wosModelingTarget = wosLoginTarget.extend({
  group: z.literal('孙宇飞'), intent: z.enum(['Inspect', 'Operate'])
})

export const wosProjectDirectoryTarget = wosLoginTarget.extend({
  project_target: z.string().min(1).max(180), frame_id: z.string().min(1).max(128)
}).strict()

export const wosClientScreenSelectionTarget = wosLoginTarget.extend(
  clientScreenSelectionAuthority.pick({ operation_id: true, frame_id: true }).shape
).strict()

export function wosClientScreenSelection(slots: Slots, args: z.infer<typeof wosClientScreenSelectionTarget>, configPath: string) {
  return runWosClientScreenSelection(slots, args, configPath, false)
}

export function wosClientScreenConfirm(slots: Slots, args: z.infer<typeof wosClientScreenSelectionTarget>, configPath: string) {
  return runWosClientScreenSelection(slots, args, configPath, true)
}

function runWosClientScreenSelection(slots: Slots, args: z.infer<typeof wosClientScreenSelectionTarget>, configPath: string,
  confirm: boolean) {
  return slots.mutate(args.slot_id, args.page_id, async (page, journal) => {
    try {
      const lease = await verifiedLease(slots, args, configPath, 'authenticated', 'Inspect')
      const [username] = lease.credentials(false)
      const checkIdentity = async () => {
        if (await observeIdentity(page, lease.origin, username, identityPageKey(attemptKey(args), page),
          lease.config.password_selector) !== 'verified') throw clientScreenSelectionBlocked()
      }
      const authorize = async (after?: number) => {
        await checkIdentity()
        const seat = await slots.wosSeatWhileControlled(args.slot_id, args.page_id, lease.origin)
        if (!seat.storage_id || !seat.instance_id) throw clientScreenSelectionBlocked()
        return officialWos(lease.config.wos_root, ['browser', 'check-nagi-lease', ...hostLeaseArgs(args),
          '--slot-id', seat.slot_id, '--page-id', seat.page_id, '--instance-id', seat.instance_id,
          '--storage-id', seat.storage_id, '--pid', String(seat.pid), '--wos-scope', 'navigation',
          '--wos-intent', after === undefined ? 'Inspect' : 'Operate', '--client-screen-selection-operation-id', args.operation_id,
          ...(after === undefined ? [] : ['--client-screen-confirm-after', String(after)])])
      }
      const before = page.observationStamp()
      const permit = requireClientScreenAuthority(await authorize(), args)
      if (confirm) return await confirmClientScreenSelection(page, journal, lease.origin, permit, before, authorize, checkIdentity)
      const proof = await readClientScreenSelection(page, lease.origin, permit)
      const current = requireClientScreenAuthority(await authorize(), args)
      if (JSON.stringify(permit) !== JSON.stringify(current) || !sameClientScreenDocument(page, before)) throw clientScreenSelectionBlocked()
      return proof
    } catch (error) {
      rethrowWosConfigAccess(error)
      if (error instanceof SlotError) throw error
      throw clientScreenSelectionBlocked()
    }
  })
}

export const wosBlueClientRuntimeTarget = wosLoginTarget.extend({
  client_resource: identifier, screen_id: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/)
}).strict()

export const wosBlueClientOpenTarget = wosBlueClientRuntimeTarget.extend({
  operation_id: z.uuid(), action: z.enum(['open', 'observe'])
}).strict()

export function wosBlueClientOpen(slots: Slots, args: z.infer<typeof wosBlueClientOpenTarget>, configPath: string) {
  return slots.mutate(args.slot_id, args.page_id, async page => {
    try {
      const lease = await verifiedLease(slots, args, configPath, 'authenticated', args.action === 'open' ? 'Operate' : 'Inspect')
      const [username] = lease.credentials(false)
      const checkIdentity = async () => {
        if (await observeIdentity(page, lease.origin, username, identityPageKey(attemptKey(args), page),
          lease.config.password_selector) !== 'verified') throw blueClientOpenBlocked()
      }
      return await runBlueClientOpen(page, lease.origin, args, (mode, body) =>
        officialWos(lease.config.wos_root, ['blue-client-open', ...hostLeaseArgs(args),
          '--mode', mode, '--slot-id', args.slot_id, '--page-id', args.page_id, '--client-resource', args.client_resource,
          '--screen-id', args.screen_id, '--operation-id', args.operation_id, ...(body ? ['--proof', JSON.stringify(body)] : [])]),
      checkIdentity)
    } catch (error) {
      rethrowWosConfigAccess(error)
      if (error instanceof SlotError) throw error
      throw blueClientOpenBlocked()
    }
  }, args.action === 'observe' ? 'read-existing-receipt' : undefined)
}

export function wosBlueClientRuntime(slots: Slots, args: z.infer<typeof wosBlueClientRuntimeTarget>, configPath: string) {
  return slots.mutate(args.slot_id, args.page_id, async page => {
    try {
      const lease = await verifiedLease(slots, args, configPath, 'authenticated', 'Inspect')
      const [username] = lease.credentials(false)
      const authorize = async () => {
        if (await observeIdentity(page, lease.origin, username, identityPageKey(attemptKey(args), page),
          lease.config.password_selector) !== 'verified') throw blueRuntimeBlocked('account_unverified')
        const seat = await slots.wosSeatWhileControlled(args.slot_id, args.page_id, lease.origin)
        if (!seat.storage_id || !seat.instance_id) throw blueRuntimeBlocked('scope_unverified')
        const receipt = await officialWos(lease.config.wos_root, ['browser', 'check-nagi-lease', ...hostLeaseArgs(args),
          '--slot-id', seat.slot_id, '--page-id', seat.page_id, '--instance-id', seat.instance_id,
          '--storage-id', seat.storage_id, '--pid', String(seat.pid), '--wos-scope', 'navigation', '--wos-intent', 'Inspect',
          '--blue-runtime-client', args.client_resource, '--blue-runtime-screen', args.screen_id])
        const authority = blueRuntimeAuthority.parse(receipt.blue_runtime)
        if (receipt.status !== 'pass' || receipt.scope !== 'navigation' || receipt.intent !== 'Inspect' ||
            receipt.session !== args.session || authority.client.resource !== args.client_resource ||
            authority.screen.id !== args.screen_id) throw blueRuntimeBlocked('scope_unverified')
        return authority
      }
      const before = page.observationStamp()
      const authority = await authorize()
      const result = await readBlueClientRuntime(page, lease.origin, authority)
      const current = await authorize()
      const after = page.observationStamp()
      if (JSON.stringify(authority) !== JSON.stringify(current) || !after.ready || before.navigation !== after.navigation ||
          before.privacy !== after.privacy || before.url !== after.url) throw blueRuntimeBlocked('public_screen_changed')
      return result
    } catch (error) {
      rethrowWosConfigAccess(error)
      if (error instanceof SlotError) throw error
      throw blueRuntimeBlocked('scope_unverified')
    }
  }, 'read-existing-receipt')
}

export function wosProjectDirectoryIdentity(slots: Slots, args: z.infer<typeof wosProjectDirectoryTarget>, configPath: string) {
  return slots.mutate(args.slot_id, args.page_id, async page => {
    const reject = () => new SlotError('wos_project_identity_unverified', 'The leased project directory identity is unavailable.')
    try {
      const lease = await verifiedLease(slots, args, configPath, 'authenticated', 'Inspect')
      const [username] = lease.credentials(false)
      const verify = async () => {
        if (await observeIdentity(page, lease.origin, username, identityPageKey(attemptKey(args), page),
          lease.config.password_selector) !== 'verified') throw reject()
        const seat = await slots.wosSeatWhileControlled(args.slot_id, args.page_id, lease.origin)
        if (!seat.storage_id || !seat.instance_id) throw reject()
        const result = await officialWos(lease.config.wos_root, ['browser', 'check-nagi-lease', ...hostLeaseArgs(args),
          '--slot-id', seat.slot_id, '--page-id', seat.page_id, '--instance-id', seat.instance_id,
          '--storage-id', seat.storage_id, '--pid', String(seat.pid), '--wos-scope', 'navigation', '--wos-intent', 'Inspect',
          '--project-target', args.project_target])
        const permit = projectDirectoryAuthority.parse(result.project_directory)
        if (result.status !== 'pass' || permit.resource !== args.project_target ||
            permit.resource !== 'config-project:' + permit.name) throw reject()
        return permit
      }
      const before = page.observationStamp()
      const permit = await verify()
      const proof = await readProjectDirectoryIdentity(page, lease.origin, args.frame_id, permit.name)
      const current = await verify()
      const after = page.observationStamp()
      if (JSON.stringify(permit) !== JSON.stringify(current) || !after.ready || before.navigation !== after.navigation ||
          before.privacy !== after.privacy || before.url !== after.url) throw reject()
      return { ...proof, operationId: permit.operationId, resource: permit.resource, frame_id: args.frame_id }
    } catch (error) {
      if (error instanceof SlotError) throw error
      throw reject()
    }
  })
}

export async function navigateWosModelingGroup(slots: Slots, args: z.infer<typeof wosModelingTarget>, configPath: string) {
  return slots.mutate(args.slot_id, args.page_id, async page => {
    const reject = (code: string) => new SlotError(code, 'The current visible and authorized WOS navigation path cannot be verified.')
    try {
      const lease = await verifiedLease(slots, args, configPath, 'authenticated', args.intent)
      const { origin, config, credentials } = lease
      const desktop = config.terminal
      if (!desktop || desktop.text !== 'WellinFusion') throw reject('wos_navigation_desktop_contract')
      const [username] = credentials(false)
      const identity = () => observeIdentity(page, origin, username, identityPageKey(attemptKey(args), page), config.password_selector)
      const read = async () => {
        const revision = page.rootNavigationRevision
        const status = await identity()
        const state = await readModelingState(page, origin, desktop)
        if (!state || revision !== page.rootNavigationRevision || (state.blocked || state.loading)) throw reject('wos_navigation_blocked')
        const pendingDesktop = state.phase === 'desktop' && state.desktop_verified &&
          status === 'pending' && confirmed.get(page) === attemptKey(args)
        if ((status !== 'verified' && !pendingDesktop) || (state.phase === 'desktop' && !state.desktop_verified)) {
          throw reject('wos_navigation_identity_required')
        }
        return { state, identity_verified: status === 'verified' ? true : null }
      }
      let revealedIdentity = false
      const resolveBusinessIdentity = async () => {
        const status = await identity()
        if (status === 'mismatch') throw reject('wos_navigation_identity_required')
        if (args.intent !== 'Operate') return
        const view = await readSecurityView(page, origin, username, '', desktop.hash)
        if (!view || view.blocked || view.challenge) return
        if (!view.panel && status === 'pending' && !revealedIdentity && view.openLogin) {
          const here = await readModelingState(page, origin, desktop)
          if (!here || here.blocked || here.loading || (here.phase === 'desktop' && !here.desktop_verified)) return
          await page.ensureInputSurface()
          await lease.check()
          const fresh = await readSecurityView(page, origin, username, '', desktop.hash)
          if (!fresh?.openLogin || fresh.panel || fresh.blocked || fresh.challenge || await identity() !== 'pending') return
          const key = identityPageKey(attemptKey(args), page)
          revealedIdentity = true
          await page.point(fresh.openLogin.x, fresh.openLogin.y)
          const deadline = Date.now() + 4000
          do {
            await delay(100)
            if (identityPageKey(attemptKey(args), page) !== key) throw reject('wos_navigation_identity_required')
            const observed = await identity()
            if (observed === 'mismatch') throw reject('wos_navigation_identity_required')
            if (observed === 'verified') break
          } while (Date.now() < deadline)
        }
        if (await identity() !== 'verified') return
        const panel = await readSecurityView(page, origin, username, '', desktop.hash)
        if (!panel?.panel) return
        if (!panel.closeLogin || panel.blocked || panel.challenge) throw reject('wos_navigation_blocked')
        await page.ensureInputSurface()
        await lease.check()
        const current = await readSecurityView(page, origin, username, '', desktop.hash)
        if (!current?.panel || !current.closeLogin || current.blocked || current.challenge || await identity() !== 'verified') {
          throw reject('wos_navigation_blocked')
        }
        await page.point(current.closeLogin.x, current.closeLogin.y)
        const deadline = Date.now() + 3000
        do {
          await delay(100)
          if (!(await readSecurityView(page, origin, username, '', desktop.hash))?.panel) return
        } while (Date.now() < deadline)
        throw reject('wos_navigation_blocked')
      }
      const dispatched = new Set<string>()
      for (let stage = 0; stage < 5; stage++) {
        await lease.check()
        await resolveBusinessIdentity()
        const { state, identity_verified } = await read()
        const { phase, desktop_verified, modeling_selected, group_observed, group_selected } = state
        if (args.intent === 'Inspect' || phase === 'group') {
          return { status: phase === 'group' ? 'passed' : 'ready', phase, identity_verified,
            desktop_verified, modeling_selected, group_observed, group_selected }
        }
        if (!state.action || !state.point || dispatched.has(state.action)) throw reject('wos_navigation_target_unavailable')
        await page.ensureInputSurface()
        const fresh = await read()
        if (fresh.state.action !== state.action || fresh.state.phase !== phase || !fresh.state.point) {
          throw reject('wos_navigation_target_changed')
        }
        dispatched.add(state.action)
        await page.point(fresh.state.point.x, fresh.state.point.y)
        const deadline = Date.now() + 8000
        let progressed = false
        do {
          await delay(100)
          const current = await readModelingState(page, origin, desktop)
          if (current?.blocked) throw reject('wos_navigation_blocked')
          if (current && !current.loading && (current.phase === 'group' ||
              (current.point && current.action !== state.action))) {
            progressed = true
            break
          }
        } while (Date.now() < deadline)
        if (!progressed) throw reject('wos_navigation_transition_unconfirmed')
      }
      throw reject('wos_navigation_transition_unconfirmed')
    } catch (error) {
      if (error instanceof SlotError) throw error
      throw reject('wos_navigation_rejected')
    }
  })
}

function securityViewKey(args: WosLoginArgs, page: Page) {
  return identityPageKey(attemptKey(args), page)
}

const securitySuffixSchema = z.enum(['01', '02', '03', '04', '05'])
export const wosSecurityPoolTarget = wosLoginTarget.extend({
  suffix: securitySuffixSchema, intent: z.enum(['Inspect', 'Operate']), directive: z.literal('reveal_unified_login').optional()
}).refine(args => !args.directive || args.intent === 'Operate')

const secondaryAttempts = new WeakMap<Page, string>()
const unifiedReveals = new WeakMap<Page, string>()
const securitySessions = new WeakMap<Page, string>()
const securityBusiness = new WeakMap<Page, string>()

async function signInSecurityRole(page: Page, lease: VerifiedLease, view: SecurityView,
  read: () => Promise<SecurityView>, key: string) {
  if (!view.credentials || secondaryAttempts.get(page) === key) return false
  const configPath = join(lease.config.wos_root, 'wos4-artifacts', 'config', 'wos4.shared-accounts.local.ini')
  const values = await privateFile(configPath).then(ini => iniValues(ini, 'security', ['username', 'password'])).catch(error => { rethrowWosConfigAccess(error); return null })
  if (!values) return false
  const [username, password] = values
  await page.ensureInputSurface()
  return page.privateObservation(lease.origin, lease.config.sdk_origins, async () => {
    const fields = [{ selector: view.credentials!.username, value: username, password: false },
      { selector: view.credentials!.password, value: password, password: true }]
    try {
      await lease.check()
      const fresh = await read()
      if (!fresh.credentials || fresh.challenge || fresh.blocked || fresh.credentials.username !== fields[0].selector ||
          fresh.credentials.password !== fields[1].selector) return false
      page.protectLoginValues(values)
      await page.setLoginFields(lease.origin, fields)
      await lease.check()
      const ready = await read()
      if (!ready.submit || ready.challenge || ready.blocked || ready.credentials?.username !== fields[0].selector ||
          ready.credentials?.password !== fields[1].selector) return false
      secondaryAttempts.set(page, key)
      await page.point(ready.submit.x, ready.submit.y)
      const deadline = Date.now() + 5000
      do {
        await delay(100)
        const next = await read()
        if (next.securitySignedIn) return true
        if (next.challenge || next.blocked) return false
      } while (Date.now() < deadline)
      return false
    } finally {
      await page.setLoginFields(lease.origin, fields.map(field => ({ ...field, value: '' }))).catch(() => {})
    }
  })
}

export const wosSecuritySignInTarget = wosLoginTarget.extend({ suffix: securitySuffixSchema, intent: z.literal('Operate').default('Operate') })

export async function signInWosSecurityRole(slots: Slots, args: z.infer<typeof wosSecuritySignInTarget>, configPath: string) {
  return slots.mutate(args.slot_id, args.page_id, async page => {
    try {
      const lease = await verifiedLease(slots, args, configPath, 'authenticated', 'Operate', args.suffix, true)
      const hash = lease.config.terminal?.hash
      if (!hash) throw new Error('wos_security_desktop_unverified')
      const [username] = lease.credentials(false)
      page.protectLoginValues([username])
      const key = securityViewKey(args, page)
      const read = async () => {
        const view = await readSecurityView(page, lease.origin, username, args.suffix, hash)
        const observed = await observeIdentity(page, lease.origin, username)
        if (!view || securityViewKey(args, page) !== key || observed === 'mismatch' || view.business === 'mismatch' ||
            (observed !== 'verified' && view.business !== 'verified')) throw new Error('wos_security_business_identity_required')
        if (view.business === 'verified') securityBusiness.set(page, key)
        return view
      }
      const pending = (human: boolean) => ({ status: 'secondary_auth_required', phase: 'security', suffix: args.suffix,
        identity_verified: true, security_session_verified: false, ...(human ? { human_confirmation_required: true } : {}) })
      const before = await read()
      if (before.challenge) return pending(true)
      if (!before.panel || before.blocked) throw new Error('wos_security_panel_unverified')
      if (!before.securitySignedIn && !await signInSecurityRole(page, lease, before, read, attemptKey(args))) return pending((await read()).challenge)
      await lease.check()
      if (!(await read()).securitySignedIn) return pending(false)
      securitySessions.set(page, key)
      return { status: 'passed', phase: 'security', suffix: args.suffix, identity_verified: true, security_session_verified: true }
    } catch (error) {
      rethrowWosConfigAccess(error)
      throw new SlotError('wos_security_signin_rejected', 'The separately authorized security login could not verify its prerequisites.')
    }
  })
}

export async function inspectWosSecurityPool(slots: Slots, args: z.infer<typeof wosSecurityPoolTarget>, configPath: string) {
  return slots.mutate(args.slot_id, args.page_id, async page => {
    const reject = (code: string) => new SlotError(code, 'The authorized WOS security read could not verify the current state.')
    try {
      const lease = await verifiedLease(slots, args, configPath, 'authenticated', args.intent, args.suffix)
      const { origin, config } = lease
      if (!config.terminal) throw reject('wos_security_desktop_unverified')
      const [username] = lease.credentials(false)
      page.protectLoginValues([username])
      const revision = page.rootNavigationRevision
      const key = securityViewKey(args, page)
      const read = async () => {
        const view = await readSecurityView(page, origin, username, args.suffix, config.terminal!.hash)
        if (!view || securityViewKey(args, page) !== key) throw reject('wos_security_page_changed')
        return view
      }
      const identity = async (view: SecurityView) => {
        const observed = await observeIdentity(page, origin, username)
        if (observed === 'mismatch' || view.business === 'mismatch') throw reject('wos_security_identity_mismatch')
        if (view.business === 'verified' && args.intent === 'Operate') securityBusiness.set(page, key)
        return observed === 'verified' || view.business === 'verified' || securityBusiness.get(page) === key
      }
      const snapshot = (fields: object) => ({ ...fields, ...(args.intent === 'Inspect' ? { secondary_auth_policy: 'separate' } : {}) })
      const dispatched = new Set<string>()
      const deadline = Date.now() + 28_000
      while (Date.now() < deadline) {
        await lease.check()
        const view = await read()
        const verified = await identity(view)
        if (!verified || args.directive) {
          const pending = (phase: 'desktop' | 'unified_login', extra = {}) => ({
            status: 'business_identity_pending', phase, identity_verified: null,
            desktop_verified: true, secondary_auth_policy: 'separate', ...extra
          })
          if (view.panel && desktopProof.get(page) === key && unifiedReveals.get(page) === key) {
            if (verified) return snapshot({ status: view.securitySignedIn ? 'ready' : 'secondary_auth_required',
              phase: 'security', identity_verified: true })
            return pending('unified_login')
          }
          const desktop = view.desktop && !view.panel && view.openLogin && !view.blocked &&
            desktopProof.get(page) === key && await readModelingState(page, origin, config.terminal)
          if (!desktop || desktop.phase !== 'desktop' || !desktop.desktop_verified || desktop.blocked) {
            throw reject('wos_security_identity_pending')
          }
          if (!args.directive) return pending('desktop', { unified_login_available: true })
          if (unifiedReveals.get(page) === key) throw reject('wos_security_unified_reveal_already_attempted')
          await page.ensureInputSurface()
          const current = await read()
          const currentDesktop = await readModelingState(page, origin, config.terminal)
          if (!current.openLogin || current.panel || current.blocked || !currentDesktop?.desktop_verified ||
              currentDesktop.phase !== 'desktop' || securityViewKey(args, page) !== key) throw reject('wos_security_identity_pending')
          unifiedReveals.set(page, key)
          await page.point(current.openLogin.x, current.openLogin.y)
          return pending('desktop', { unified_login_available: true, reveal_dispatched: true })
        }
        const phase = view.ordinary ? 'ordinary_users' : view.panel || view.securityApp ? 'security' : 'desktop'
        const authenticated = securitySessions.get(page) === key || view.securitySignedIn
        const secondary = () => snapshot({ status: 'secondary_auth_required', phase: 'security', identity_verified: verified })
        if (view.challenge && verified) return { ...secondary(), human_confirmation_required: true }
        if (view.blocked) throw reject('wos_security_blocked')
        if (view.ordinary && authenticated && view.filterMatches && !view.loading &&
            (view.matchCount === 1 || view.matchCount === 0)) {
          await delay(250)
          await lease.check()
          const settled = await read()
          if (settled.ordinary && settled.filterMatches && !settled.loading && settled.matchCount === view.matchCount &&
              await identity(settled)) {
            return snapshot({ status: settled.matchCount ? 'passed' : 'not_found', phase: 'pool_account', suffix: args.suffix,
              identity_verified: true, security_session_verified: true, ordinary_users_selected: true,
              filter_matches: true, list_settled: true, match_count: settled.matchCount,
              password_status: settled.passwordStatus, reset_available: settled.resetAvailable })
          }
        }
        if ((view.panel && !view.securitySignedIn) || (view.securityApp && !authenticated)) return secondary()
        if (args.intent === 'Inspect') return snapshot({ status: 'ready', phase, identity_verified: true,
          ...(phase === 'ordinary_users' ? { security_session_verified: true } : {}) })

        let step: string
        let point: {x: number; y: number} | null
        if (view.panel && view.securitySignedIn) {
          securitySessions.set(page, key)
          step = 'close_login'; point = view.closeLogin
        } else if (!authenticated) {
          if (view.securityApp) return secondary()
          step = 'open_login'; point = view.openLogin
        } else if (!view.securityApp) {
          step = 'open_security'; point = view.openSecurity
        } else if (!view.ordinary) {
          step = view.ordinaryUsers ? 'ordinary_users' : 'users'
          point = view.ordinaryUsers ?? view.users
        } else {
          step = 'filter'; point = !view.filterMatches && view.filterReplaceable ? view.filter : null
        }
        if (!point || dispatched.has(step) || view.loading) {
          await delay(200)
          continue
        }
        await page.ensureInputSurface()
        dispatched.add(step)
        await page.point(point.x, point.y)
        if (step === 'filter') {
          const selected = await readSecurityView(page, origin, username, args.suffix, config.terminal.hash, true)
          if (!selected?.filterSelected || page.rootNavigationRevision !== revision) throw reject('wos_security_filter_unverified')
          await page.type('孙宇飞' + args.suffix)
        }
        await delay(300)
      }
      throw reject('wos_security_read_unconfirmed')
    } catch (error) {
      if (error instanceof SlotError) throw error
      throw reject('wos_security_read_rejected')
    }
  })
}

export const wosEditorDiscoveryTarget = wosLoginTarget.extend({ editor_target: identifier, editor: editorDiscovery.optional() })
export const wosBackendEditorStateTarget = wosLoginTarget.extend({ editor_target: identifier, query: backendEditorQuery.optional(),
  business: z.literal(true).optional(), business_setup: z.literal(true).optional() }).strict().refine(args =>
  !args.business_setup || args.business === true && args.query?.method === 'onCreate' && !args.query.include_source)
export const wosEditorUndoTarget = wosEditorDiscoveryTarget.extend({ editor: probeEditor, baseline_sha256: baselineHash })
export const wosCalculationPropertyTarget = wosLoginTarget.extend({
  frame_id: identifier, property_target: identifier, action: calculationPropertyAction, ticket: identifier.optional()
}).strict().refine(args => (args.action !== 'inspect') === Boolean(args.ticket))

export function wosCalculationProperty(slots: Slots, args: z.infer<typeof wosCalculationPropertyTarget>, configPath: string) {
  return slots.mutate(args.slot_id, args.page_id, async page => {
    const intent = args.action === 'inspect' ? 'Inspect' : 'Operate'
    const reject = () => new SlotError('wos_property_authorization_required', 'The WOS property fixture, action, or one-time ticket is unauthorized.')
    let lease: VerifiedLease
    try {
      lease = await verifiedLease(slots, args, configPath, 'authenticated', intent, undefined, false, undefined, undefined, undefined,
        { target: args.property_target, action: args.action, ticket: args.ticket })
    } catch (error) {
      rethrowWosConfigAccess(error)
      throw reject() }
    const authority = lease.propertyReceipt
    if (!authority) throw reject()
    const [username] = lease.credentials(false)
    const recheck = async (dispatch = false) => {
      try {
        if (await observeIdentity(page, lease.origin, username, securityViewKey(args, page), lease.config.password_selector) !== 'verified') throw Error()
        await lease.check(undefined, dispatch)
        if (JSON.stringify(lease.propertyReceipt) !== JSON.stringify(authority)) throw Error()
      } catch (error) {
        rethrowWosConfigAccess(error)
        throw reject() }
    }
    const frame = await stateFrame(page, args.frame_id)
    return runCalculationProperty(page, frame, lease.origin, authority, args.action, () => recheck(), () => recheck(true))
  })
}

function hostLeaseArgs(args: Omit<WosLoginArgs, 'slot_id' | 'page_id'>) {
  return ['--task-path', args.task_path, '--session', args.session, '--owner', args.owner,
    '--context-id', args.context_id, '--lease-id', args.lease_id, '--generation', String(args.generation)]
}

export const wosModelDirectoryTarget = wosLoginTarget.extend({ model_target: z.string().min(1).max(380),
  frame_id: z.string().min(1).max(128), capture: modelDirectoryAction }).strict()

export function wosModelDirectoryCapture(slots: Slots, args: z.infer<typeof wosModelDirectoryTarget>, configPath: string) {
  return slots.mutate(args.slot_id, args.page_id, async page => {
    const action = args.capture
    const owner = JSON.stringify([...hostLeaseArgs(args), args.slot_id, args.page_id, args.model_target, args.frame_id])
    const pending = action.action === 'arm' ? undefined : inspectModelDirectory(page, owner, action.capture_id, action.action === 'cancel')
    if (!pending && action.action !== 'arm') return { status: 'closed' }
    if (pending && typeof pending.matcher.outcome === 'string') {
      const status = pending.matcher.outcome
      if (status !== 'pending') pending.close()
      return { status }
    }
    try {
      const revision = page.rootNavigationRevision
      const lease = await verifiedLease(slots, args, configPath, 'authenticated', 'Inspect')
      const [username] = lease.credentials(false)
      if (await observeIdentity(page, lease.origin, username, identityPageKey(attemptKey(args), page),
          lease.config.password_selector) !== 'verified') throw Error()
      const result = await officialWos(lease.config.wos_root, ['model-directory-capture', ...hostLeaseArgs(args),
        '--slot-id', args.slot_id, '--page-id', args.page_id, '--frame-id', args.frame_id, '--model-target', args.model_target])
      const permit = modelDirectoryAuthority.parse(result.authority)
      if (result.status !== 'pass' || permit.target !== args.model_target || permit.frame_id !== args.frame_id ||
          permit.page_id !== args.page_id || page.rootNavigationRevision !== revision ||
          (pending && JSON.stringify(pending.permit) !== JSON.stringify(permit))) throw Error()
      await verifyModelDirectory(page, permit, lease.origin, action.action === 'take')
      if (action.action === 'arm') return armModelDirectory(page, owner, permit)
      // Both authorization calls may yield. Recheck the original capture after both complete.
      const live = inspectModelDirectory(page, owner, action.capture_id, false)
      if (!live) return { status: 'closed' }
      const outcome = live.matcher.outcome
      live.close()
      return typeof outcome === 'string' ? { status: outcome } : { ...outcome, captureId: live.id }
    } catch (error) {
      pending?.close()
      rethrowWosConfigAccess(error)
      if (error instanceof SlotError) throw error
      throw new SlotError('model_directory_authorization_required', 'The authorized WOS model, account, or task changed.')
    }
  }, 'read-existing-receipt')
}

export const wosPublishedCallTarget = wosLoginTarget.extend({ page_target: identifier, preview_page_id: z.uuid(),
  frame_id: z.string().min(1).max(128), capture: publishedCallAction }).strict()

export function wosPublishedCall(slots: Slots, args: z.infer<typeof wosPublishedCallTarget>, configPath: string) {
  return slots.mutate(args.slot_id, args.page_id, async opener => {
    const preview = slots.page(args.slot_id, args.preview_page_id)
    const owner = JSON.stringify([...hostLeaseArgs(args), args.slot_id, args.page_id, args.page_target, args.frame_id])
    const action = args.capture
    let pending
    if (action.action === 'cancel') {
      inspectPublishedCall(preview, owner, action.capture_id, true)
      return { status: 'closed' }
    }
    if (action.action === 'take') {
      pending = inspectPublishedCall(preview, owner, action.capture_id, false)
      if (!pending) return { status: 'closed' }
      if (pending.matcher.outcome === 'pending') return { status: 'pending' }
      if (pending.matcher.outcome === 'ambiguous') { pending.close(); return { status: 'ambiguous' } }
    }

    try {
      const revision = opener.rootNavigationRevision
      const lease = await verifiedLease(slots, args, configPath, 'authenticated', 'Inspect')
      const [username] = lease.credentials(false)
      if (await observeIdentity(opener, lease.origin, username, identityPageKey(attemptKey(args), opener),
          lease.config.password_selector) !== 'verified') throw new Error('published_call_account_unverified')
      const result = await officialWos(lease.config.wos_root, ['published-call-capture', ...hostLeaseArgs(args),
        '--slot-id', args.slot_id, '--page-id', args.page_id, '--page-target', args.page_target,
        '--preview-id', args.preview_page_id, '--frame-id', args.frame_id])
      if (result.status !== 'pass' || opener.rootNavigationRevision !== revision) throw new Error('published_call_lease_changed')
      const permit = publishedCallAuthority.parse(result.authority)
      if (permit.document_id !== args.frame_id || permit.opener_page_id !== opener.id || permit.preview_page_id !== preview.id ||
          (pending && JSON.stringify(pending.permit) !== JSON.stringify(permit))) throw new Error('published_call_scope_changed')
      await verifyCapturePage(preview, permit, lease.origin)
      if (action.action === 'arm') return armPublishedCall(preview, owner, permit, action)
      const live = inspectPublishedCall(preview, owner, action.capture_id, false)
      if (!live) return { status: 'closed' }
      const outcome = live.matcher.outcome
      live.close()
      return typeof outcome === 'string' ? { status: outcome } : { ...outcome, captureId: live.id }
    } catch {
      pending?.close()
      throw new SlotError('published_call_authorization_required', 'The verified release, account, native preview, or task scope changed.')
    }
  }, 'read-existing-receipt')
}

export const wosBluePublishedCallTarget = wosBlueClientRuntimeTarget.extend({
  frame_id: z.string().min(1).max(128), capture: publishedCallAction
}).strict()

export function wosBluePublishedCall(slots: Slots, args: z.infer<typeof wosBluePublishedCallTarget>, configPath: string) {
  return slots.mutate(args.slot_id, args.page_id, async page => {
    const { capture: action } = args
    const owner = JSON.stringify(['blue', ...hostLeaseArgs(args), args.slot_id, args.page_id, args.client_resource, args.screen_id, args.frame_id])
    if (action.action === 'cancel') {
      inspectPublishedCall(page, owner, action.capture_id, true)
      return { status: 'closed' }
    }
    const pending = action.action === 'take' ? inspectPublishedCall(page, owner, action.capture_id, false) : undefined
    if (action.action === 'take') {
      if (!pending) return { status: 'closed' }
      if (pending.matcher.outcome === 'pending') return { status: 'pending' }
      if (pending.matcher.outcome === 'ambiguous') { pending.close(); return { status: 'ambiguous' } }
    }
    const blocked = () => new SlotError('published_call_blue_authorization_required',
      'The verified release, account, desktop client, or mounted screen changed.')
    try {
      const lease = await verifiedLease(slots, args, configPath, 'authenticated', 'Inspect')
      const [username] = lease.credentials(false)
      const before = page.observationStamp()
      const checkIdentity = async () => {
        if (await observeIdentity(page, lease.origin, username, identityPageKey(attemptKey(args), page),
          lease.config.password_selector) !== 'verified') throw blocked()
      }
      await checkIdentity()
      const result = await officialWos(lease.config.wos_root, ['published-call-capture', ...hostLeaseArgs(args),
        '--slot-id', args.slot_id, '--page-id', args.page_id, '--client-resource', args.client_resource,
        '--screen-id', args.screen_id, '--frame-id', args.frame_id])
      const permit = bluePublishedCallAuthority.parse(result.authority)
      const { blue_runtime: blue } = permit
      if (result.status !== 'pass' || permit.document_id !== args.frame_id || permit.desktop_page_id !== page.id ||
          blue.client.resource !== args.client_resource || blue.screen.id !== args.screen_id ||
          (pending && JSON.stringify(pending.permit) !== JSON.stringify(permit))) throw blocked()
      const mount = await verifyBlueCapturePage(page, permit, lease.origin)
      await checkIdentity()
      const after = page.observationStamp()
      if (!after.ready || before.navigation !== after.navigation || before.privacy !== after.privacy || before.url !== after.url)
        throw blocked()
      if (action.action === 'arm') return armPublishedCall(page, owner, permit, action, mount)
      return completeBluePublishedCall(page, owner, action.capture_id, permit, mount, {
        session: args.session, slotId: args.slot_id, pageId: args.page_id, generation: args.generation,
        sha256: sha256(JSON.stringify([args.task_path, args.session, args.owner, args.context_id, args.lease_id, args.generation,
          args.slot_id, args.page_id]))
      })
    } catch (error) {
      pending?.close()
      rethrowWosConfigAccess(error)
      if (error instanceof SlotError) throw error
      throw blocked()
    }
  }, 'read-existing-receipt')
}

// The host owns the ticket journal. Surface only its structured result or stable error code.
async function hostCommand(root: string, argv: string[], reported: string[] = []) {
  return runHostProgram(root, join(root, 'wos4-artifacts', 'scripts', 'wos4'), ['--repo-root', root, ...argv], reported)
}

async function runHostProgram(root: string, program: string, argv: string[], reported: string[], moduleDirectory?: string) {
  let stdout: string
  try {
    const response = await run(program, argv, { cwd: moduleDirectory ?? root, timeout: 150_000, maxBuffer: 1024 * 1024 })
    stdout = response.stdout
  } catch (error) {
    const detail = error as { stdout?: string }
    const result = parseHostReply(detail.stdout)
    if (reported.includes(result?.status)) return result
    const code = result?.error ?? result?.code ?? result?.reason
    const eventFailure = assemblyEventFailure.safeParse(result?.details)
    if (typeof code === 'string' && /^page_assembly_event_[a-z_]+$/.test(code) && eventFailure.success)
      throw new AssemblyEventError(code, eventFailure.data)
    throw new SlotError(typeof code === 'string' && /^[a-z][a-z0-9_]{1,100}$/.test(code) ? code : 'wos_host_stage_unconfirmed',
      'The host did not confirm this operation. Read the original operation state before continuing.')
  }
  const result = parseHostReply(stdout)
  if (!result) throw new SlotError('wos_host_reply_invalid', 'The host did not return a structured result.')
  return result
}

function parseHostReply(stdout?: string) {
  if (!stdout) return
  try {
    const value = JSON.parse(stdout)
    if (value && typeof value === 'object' && !Array.isArray(value)) return value
  } catch { /* Never return host diagnostics or arguments to the client. */ }
}

export const wosFrontendEditorInspectTarget = wosLoginTarget.extend({
  assembly_target: identifier, query: frontendEditorQuery.optional()
}).strict()

export function wosFrontendEditorInspect(slots: Slots, args: z.infer<typeof wosFrontendEditorInspectTarget>, configPath: string) {
  return slots.mutate(args.slot_id, args.page_id, async page => {
    const { lease, authority, recheck, checkAccount } = await frontendReadAuthority(slots, args, configPath, page)
    return inspectFrontendEditor(page, lease.origin, authority, args.query, recheck, checkAccount)
  })
}

async function frontendReadAuthority(slots: Slots, args: WosLoginArgs & {assembly_target: string}, configPath: string, page: Page) {
  const lease = await verifiedLease(slots, args, configPath, 'authenticated', 'Inspect', undefined, false,
    undefined, undefined, undefined, undefined, undefined, undefined, { target: args.assembly_target, action: 'snapshot-blank' }).catch(error => {
      rethrowWosConfigAccess(error)
      throw assemblyBlocked('page_assembly_authorization_required')
    })
  const authority = lease.assemblyReceipt
  if (!authority) throw assemblyBlocked('page_assembly_authorization_required')
  const [username] = lease.credentials(false)
  const checkAccount = async () => {
    if (await observeIdentity(page, lease.origin, username, securityViewKey(args, page), lease.config.password_selector) !== 'verified') {
      throw assemblyBlocked('page_assembly_authorization_required')
    }
  }
  const recheck = async () => {
    await lease.check().catch(error => {
      rethrowWosConfigAccess(error)
      throw assemblyBlocked('page_assembly_authorization_required')
    })
    if (JSON.stringify(lease.assemblyReceipt) !== JSON.stringify(authority)) throw assemblyBlocked('page_assembly_authorization_required')
    await checkAccount()
  }
  return { lease, authority, recheck, checkAccount }
}

const guardedModes = new Set(['apply', 'resume-apply', 'revise-text', 'revise-behavior', 'revise-structure', 'save', 'reopen', 'preview'])
export const wosFrontendEditorStageTarget = wosLoginTarget.extend({
  assembly_target: identifier,
  mode: z.enum(['snapshot-blank','apply','observe-apply','resume-apply','revision-baseline','revise-text','revise-behavior','structure-baseline','revise-structure','save','observe-save','reopen','cold-read','preview']),
  static_first: z.literal(true).optional(), expected: frontendEditorExpected.optional(), change: frontendEditorChange.optional()
}).strict().refine(args => guardedModes.has(args.mode) === Boolean(args.expected) &&
  (!args.static_first || args.mode === 'apply') &&
  (args.mode === 'apply' ? args.change?.kind === 'assembly' :
    args.mode === 'revise-text' ? args.change?.kind === 'button-text' :
    args.mode === 'revise-structure' ? args.change?.kind === 'structure' :
    args.mode === 'revise-behavior' ? args.change?.kind === 'behavior' : !args.change))

type AssemblyStageArgs = z.infer<typeof wosFrontendEditorStageTarget>
const activeStages = new Map<string, AssemblyStageArgs>()

// Only the precise root page used by the host transaction receives these extra close/discard checks.
const reopenChecks = new WeakMap<Page, () => Promise<void>>()
export async function checkFrontendReopenClick(page: Page, target: string | z.infer<typeof visibleTargetSchema>) {
  const check = reopenChecks.get(page)
  if (!check) return
  const selector = typeof target === 'string' ? target : target.selector ?? ''
  if (selector.includes('el-message-box') || typeof target !== 'string' && target.text === '否') {
    throw assemblyBlocked('page_assembly_discard_refused')
  }
  if (selector.includes('el-icon-close')) await check()
}

function sameClaim(left: WosLoginArgs, right: WosLoginArgs) {
  return left.slot_id === right.slot_id && left.page_id === right.page_id &&
    left.task_path === right.task_path && left.owner === right.owner && left.session === right.session &&
    left.context_id === right.context_id && left.lease_id === right.lease_id && left.generation === right.generation
}

export async function wosFrontendEditorStage(slots: Slots, args: AssemblyStageArgs, configPath: string) {
  // The host calls back into Slots.mutate. Holding its write lock across the process call would deadlock.
  const page = slots.page(args.slot_id, args.page_id)
  const root = (await readLoginConfig(configPath)).wos_root
  if (activeStages.has(args.session)) throw assemblyBlocked('page_assembly_stage_busy')
  activeStages.set(args.session, args)
  try {
    if (args.mode === 'reopen' && args.expected) {
      const expected = args.expected
      await slots.mutate(args.slot_id, args.page_id, async current => {
        const { lease, authority, recheck } = await frontendReadAuthority(slots, args, configPath, current)
        const check = async () => {
          await recheck()
          await assertFrontendEditorSaved(current, lease.origin, authority, expected)
        }
        await check()
        reopenChecks.set(current, check)
      })
    }
    const result = await hostCommand(root, ['page-assembly', '--browser-provider', 'nagi', '--mode', args.mode,
      ...hostLeaseArgs(args), '--nagi-slot-id', args.slot_id, '--nagi-page-id', args.page_id,
      '--page-assembly-target', args.assembly_target, ...(args.static_first ? ['--static-first'] : [])])
    if (result.status !== 'passed' || result.scope !== 'page-assembly' || result.resource !== args.assembly_target ||
        (args.expected && result.page_guid !== args.expected.page_guid)) throw assemblyBlocked('page_assembly_stage_unconfirmed')
    return result
  } finally {
    reopenChecks.delete(page)
    activeStages.delete(args.session)
  }
}

export const wosPageAssemblyTarget = wosLoginTarget.extend({
  assembly_target:identifier,action:assemblyAction,ticket:z.string().regex(/^[a-f0-9]{32}$/).optional()
}).strict().refine(args => !['snapshot-blank','cold-read','verify-static-recovery','inspect-saved','revision-baseline','structure-baseline','variable-baseline'].includes(args.action)===Boolean(args.ticket))

export function wosPageAssembly(slots:Slots,args:z.infer<typeof wosPageAssemblyTarget>,configPath:string) {
  return slots.mutate(args.slot_id,args.page_id,async(page,journal)=>{
    const unauthorized=()=>assemblyBlocked('page_assembly_authorization_required')
    const readOnly=['snapshot-blank','cold-read','verify-static-recovery','inspect-saved','observe-save','revision-baseline','structure-baseline','variable-baseline','observe-apply'].includes(args.action)
    let lease:VerifiedLease
    try {
      lease=await verifiedLease(slots,args,configPath,'authenticated',readOnly?'Inspect':'Operate',undefined,false,
        undefined,undefined,undefined,undefined,undefined,undefined,
        {target:args.assembly_target,action:args.action==='observe-save'?'save':args.action,ticket:args.ticket})
    } catch (error) { rethrowWosConfigAccess(error); throw unauthorized() }
    const authority=lease.assemblyReceipt
    if(!authority)throw unauthorized()
    const [username]=lease.credentials(false)
    const recheck=async(dispatch=false)=>{
      try{
        const receiptOnly=args.action==='observe-save'&&!dispatch&&page.state().site_notice?.code==='session_expired'
        if(!receiptOnly&&await observeIdentity(page,lease.origin,username,securityViewKey(args,page),lease.config.password_selector)!=='verified')
          throw Error()
        await lease.check(undefined,dispatch)
        if(JSON.stringify(lease.assemblyReceipt)!==JSON.stringify(authority))throw Error()
      } catch (error) { rethrowWosConfigAccess(error); throw unauthorized() }
    }
    const children=()=>slots.snapshot(false).slots.find(slot=>slot.slot_id===args.slot_id)?.pages
      .filter(child=>child.opener_id===page.id).map(child=>({id:child.page_id,ready:child.ready,page:slots.page(args.slot_id,child.page_id)}))??[]
    const assets=(source=authority.assets)=>assemblyAssets(lease.config.wos_root,args.task_path,{...authority,assets:source}).catch(error=>{
      if(error instanceof SlotError)throw error
      throw assemblyBlocked('page_assembly_assets_unverified')
    })
    const stage = activeStages.get(args.session)
    if (stage && (!sameClaim(stage, args) || stage.assembly_target !== args.assembly_target ||
        (!readOnly && stage.mode !== args.action))) throw assemblyBlocked('page_assembly_stage_mismatch')
    const guard = stage?.expected && stage.mode === args.action ? { expected: stage.expected, change: stage.change } : undefined
    return runPageAssembly(page,journal,lease.origin,authority,args.action,args.ticket,recheck,assets,children,guard)
  },args.action==='observe-save'?'read-existing-receipt':'mutate')
}

const tableAuthorization = wosLoginTarget.omit({ slot_id: true, page_id: true }).extend({
  table_target: identifier, ticket: z.string().regex(/^[a-f0-9]{32}$/).optional()
}).strict()
export const wosTableExperimentTarget = pageTarget.extend({
  authorization: tableAuthorization, mode: tableMode
}).strict().refine(args => (!['inspect', 'inspect-batch', 'component-row-inspect'].includes(args.mode)) === Boolean(args.authorization.ticket))

export function wosTableExperiment(slots: Slots, args: z.infer<typeof wosTableExperimentTarget>, configPath: string) {
  const { slot_id, page_id, authorization, mode } = args
  const claim = { slot_id, page_id, ...authorization }
  const writes = ['create','batch','variable-probe','variable-restore','component-row-probe'].includes(mode)
  return slots.mutate(slot_id, page_id, async page => {
    const reject = () => new SlotError('table_experiment_authorization_required', 'The exact WOS table lease or account could not be verified.')
    let lease: VerifiedLease
    try {
      lease = await verifiedLease(slots, claim, configPath, 'authenticated', writes ? 'Operate' : 'Inspect',
        undefined, false, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
        { target: authorization.table_target, mode, ticket: authorization.ticket })
    } catch (error) {
      rethrowWosConfigAccess(error)
      throw reject()
    }
    const authority = lease.tableReceipt
    if (!authority) throw reject()
    const [username] = lease.credentials(false)
    const recheck = async (dispatch = false) => {
      try {
        if (dispatch && !writes) throw Error()
        if (await observeIdentity(page, lease.origin, username, securityViewKey(claim, page),
          lease.config.password_selector) !== 'verified') throw Error()
        await lease.check(undefined, dispatch)
        if (JSON.stringify(lease.tableReceipt) !== JSON.stringify(authority)) throw Error()
      } catch (error) {
        rethrowWosConfigAccess(error)
        throw reject()
      }
    }
    return runTableExperiment(page, lease.origin, authority, mode, authorization.ticket, recheck)
  }, ['observe','observe-batch','variable-observe','component-row-observe','component-row-inspect'].includes(mode) ? 'read-existing-receipt' : 'mutate')
}

export const wosPageCreateTarget = wosLoginTarget.extend({
  create_target: identifier, action: pageCreateAction, ticket: z.string().regex(/^[a-f0-9]{32}$/).optional()
}).strict().refine(args => ['create','observe'].includes(args.action) === Boolean(args.ticket))

export function wosPageCreate(slots: Slots, args: z.infer<typeof wosPageCreateTarget>, configPath: string) {
  return slots.mutate(args.slot_id,args.page_id,async (page,journal) => {
    const reject = () => new SlotError('page_create_authorization_required','The scoped WOS page creation lease or account could not be verified.')
    let lease: VerifiedLease
    try {
      lease=await verifiedLease(slots,args,configPath,'authenticated',
        args.action==='inspect'||args.action==='observe'?'Inspect':'Operate',undefined,false,
        undefined,undefined,undefined,undefined,undefined,
        {target:args.create_target,action:args.action==='observe'?'create':args.action,ticket:args.ticket})
    } catch (error) {
      rethrowWosConfigAccess(error)
      throw reject() }
    const authority=lease.pageCreateReceipt
    if (!authority) throw reject()
    const [username]=lease.credentials(false)
    const recheck=async (dispatch=false) => {
      try {
        const receiptOnly = args.action === 'observe' && !dispatch && page.state().site_notice?.code === 'session_expired'
        if (!receiptOnly && await observeIdentity(page,lease.origin,username,securityViewKey(args,page),lease.config.password_selector)!=='verified') throw Error()
        await lease.check(undefined,dispatch)
        if (JSON.stringify(lease.pageCreateReceipt)!==JSON.stringify(authority)) throw Error()
      } catch (error) {
        rethrowWosConfigAccess(error)
        throw reject() }
    }
    return runPageCreate(page,journal,lease.origin,authority,args.action,args.ticket,recheck)
  }, args.action === 'observe' ? 'read-existing-receipt' : 'mutate')
}

export const wosLayoutTarget = wosLoginTarget.extend({
  layout_target: identifier, action: layoutAction, ticket: identifier.optional(),
  layout_column: z.string().min(1).max(200).optional(), layout_delta: z.number().int().min(1).max(512).optional(),
  layout_operation: z.string().regex(/^[a-f0-9]{32}$/).optional()
}).strict().refine(args => (args.action !== 'inspect') === Boolean(args.ticket) &&
  [args.layout_column, args.layout_delta, args.layout_operation].every(value => Boolean(value) === Boolean(args.layout_operation)))

export function wosLayout(slots: Slots, args: z.infer<typeof wosLayoutTarget>, configPath: string) {
  return slots.mutate(args.slot_id, args.page_id, async (page, journal) => {
    const reject = () => new SlotError('layout_authorization_required', 'The current WOS layout lease or account could not be verified.')
    let lease: VerifiedLease
    try {
      lease = await verifiedLease(slots, args, configPath, 'authenticated',
        args.action === 'inspect' || args.action === 'observe-save' ? 'Inspect' : 'Operate',
        undefined, false, undefined, undefined, undefined, undefined,
        { target: args.layout_target, action: args.action === 'observe-save' ? 'save' : args.action, ticket: args.ticket,
          request: args.layout_operation ? { column: args.layout_column!, delta: args.layout_delta!, operation: args.layout_operation } : undefined })
    } catch (error) {
      rethrowWosConfigAccess(error)
      throw reject() }
    const authority = lease.layoutReceipt
    if (!authority) throw reject()
    const [username] = lease.credentials(false)
    const recheck = async (dispatch = false) => {
      try {
        const receiptOnly = args.action === 'observe-save' && !dispatch && page.state().site_notice?.code === 'session_expired'
        if (!receiptOnly && await observeIdentity(page, lease.origin, username, securityViewKey(args, page), lease.config.password_selector) !== 'verified') throw Error()
        await lease.check(undefined, dispatch)
        if (JSON.stringify(lease.layoutReceipt) !== JSON.stringify(authority)) throw Error()
      } catch (error) {
        rethrowWosConfigAccess(error)
        throw reject() }
    }
    const children = () => slots.snapshot(false).slots.find(slot => slot.slot_id === args.slot_id)?.pages
      .filter(child => child.opener_id === page.id).map(child => ({
        id: child.page_id, ready: child.ready, page: slots.page(args.slot_id, child.page_id)
      })) ?? []
    return runLayout(page, journal, lease.origin, authority, args.action, args.ticket, args.layout_operation, recheck, children)
  }, args.action === 'observe-save' ? 'read-existing-receipt' : 'mutate')
}

export const wosBackendEditorPersistTarget = wosLoginTarget.extend({
  editor_target: identifier.refine(value => value.startsWith('backend-function:')), mode: z.enum(['persist','restore','observe']),
  expected: workerSaveExpected, candidate_text: z.string().max(524_288).optional(),
  business: z.literal(true).optional(), save_operation_id: z.uuid().optional()
}).strict().refine(args => Boolean(args.business) === Boolean(args.save_operation_id) && (args.business
  ? args.mode !== 'restore' && (args.mode !== 'observe' || args.candidate_text === undefined)
  : (args.mode === 'observe') === (args.candidate_text === undefined) && (args.candidate_text?.length ?? 0) <= 8192))

type PersistArgs = z.infer<typeof wosBackendEditorPersistTarget>
const activePersists = new Map<string, PersistArgs>()

async function observePersist(config: LoginConfig, args: PersistArgs, argv: string[]) {
  const scripts = join(config.wos_root, 'wos4-artifacts', 'scripts')
  // WOS ships the observation as a separate read-only CLI. The normal write CLI accepts persist and restore.
  const candidates = [process.env.WOS4_PYTHON, 'python3.12', join(homedir(), '.local', 'bin', 'python3.12'),
    '/opt/homebrew/bin/python3.12','python3.13','python3.14','python3.11','python3']
  for (const executable of new Set(candidates)) {
    if (!executable) continue
    try { await run(executable, ['-I','-c','import tomllib'], { timeout: 2500 }) }
    catch { continue }
    const result = await runHostProgram(config.wos_root, executable, ['-m','wos4_automation.host_nagi_backend_persist',
      '--repo-root',config.wos_root,...argv], [], scripts)
    if (result.status !== 'observed' || result.editor_target !== args.editor_target) throw new SlotError(
      'worker_save_observation_unconfirmed', 'The host did not identify the observed editor transaction.')
    return result
  }
  throw new SlotError('wos_host_python_required', 'WOS requires a local Python 3.11 or newer.')
}

export async function wosBackendEditorPersist(slots: Slots, args: PersistArgs, configPath: string) {
  slots.page(args.slot_id, args.page_id)
  const config = await readLoginConfig(configPath)
  const argv = [...hostLeaseArgs(args), '--nagi-slot-id', args.slot_id, '--nagi-page-id', args.page_id,
    '--editor-target', args.editor_target]
  if (args.candidate_text !== undefined && (Buffer.byteLength(args.candidate_text) !== args.expected.candidate_bytes ||
      sha256(args.candidate_text) !== args.expected.candidate_sha256)) {
    throw new SlotError('worker_save_candidate_mismatch', 'The provided candidate differs from the requested version.')
  }
  if (activePersists.has(args.session)) throw new SlotError('worker_save_transaction_busy', 'The host transaction is running.')
  activePersists.set(args.session, args)
  try {
    // A completed host journal can return without a native save callback. Bind even this path to the caller's exact object.
    await slots.mutate(args.slot_id, args.page_id, async () => {
      const editorScope = args.business ? { target: args.editor_target, business: true as const } : args.editor_target
      const lease = await verifiedLease(slots, args, configPath, 'authenticated', 'Inspect', undefined, false, editorScope)
        .catch(error => {
          rethrowWosConfigAccess(error)
          throw new SlotError('worker_save_authorization_required', 'The host did not verify this editor lease.')
        })
      const authority = lease.editor
      if (authority?.engine !== 'monaco' || authority.calculation_guid !== args.expected.calculation_guid ||
          authority.object_id !== args.expected.method || (authority.worker_version ?? '0') !== args.expected.worker_version) {
        throw new SlotError('worker_save_target_mismatch', 'The requested calculation or method differs from the authorized target.')
      }
    }, args.mode === 'observe' ? 'read-existing-receipt' : 'mutate')
    if (args.mode === 'observe' && !args.business) return await observePersist(config, args, argv)
    const result = args.business ? await hostCommand(config.wos_root, ['backend-business', args.mode, ...argv,
      '--operation-id', args.save_operation_id!], ['outcome_unknown']) :
      await hostCommand(config.wos_root, ['navigate-desktop','--browser-provider','nagi','--target','editor-probe','--editor-mode',args.mode,...argv])
    if (args.business && (result.editor_target !== args.editor_target || result.operation_id !== args.save_operation_id ||
        result.calculation_guid !== args.expected.calculation_guid || result.method !== args.expected.method ||
        result.worker_version !== args.expected.worker_version || result.baseline_sha256 !== args.expected.baseline_sha256 ||
        result.candidate_sha256 !== args.expected.candidate_sha256 || result.candidate_bytes !== args.expected.candidate_bytes)) {
      throw new SlotError('worker_save_transaction_unconfirmed', 'The host did not identify the requested business-method revision.')
    }
    if (args.mode === 'observe') return result
    const leg = result[args.mode === 'persist' ? 'forward' : 'restore']
    if (result.status !== 'passed' || result.editor_target !== args.editor_target || leg?.stage !== 'persisted' ||
        leg.cold_sha256 !== args.expected.candidate_sha256 || leg.cold_utf8_bytes !== args.expected.candidate_bytes) {
      throw new SlotError('worker_save_transaction_unconfirmed', 'The host did not confirm the requested cold source.')
    }
    return result
  } finally {
    activePersists.delete(args.session)
  }
}

export const wosWorkerSaveTarget = wosLoginTarget.extend({
  editor_target: identifier, operation_id: identifier,
  action: z.enum(['apply-save','observe','verify-closed','verify-reopened']),
  editor: editorDiscovery.extend({ model_identity: probeEditor.shape.model_identity.optional() }).optional(),
  expected: workerSaveExpected.optional(), candidate_text: z.string().max(524_288).optional(), business: z.literal(true).optional()
}).strict().refine(args => workerSaveInput.safeParse(args).success && (args.business || (args.candidate_text?.length ?? 0) <= 8192))

export const wosBusinessDefineTarget = wosLoginTarget.extend({ editor_target: identifier, operation_id: z.uuid(),
  worker_frame_id: editorDiscovery.shape.frame_id.unwrap() }).strict()

export function wosBusinessDefineMethod(slots: Slots, args: z.infer<typeof wosBusinessDefineTarget>, configPath: string) {
  return slots.mutate(args.slot_id, args.page_id, async page => {
    const rejected = () => new SlotError('business_method_definition_not_authorized', 'The definition lease or one-time permit could not be verified.')
    const lease = await verifiedLease(slots, args, configPath, 'authenticated', 'Operate', undefined, false,
      { target: args.editor_target, business: true, defineOperation: args.operation_id }).catch(error => {
      rethrowWosConfigAccess(error)
      throw rejected()
    })
    const [username] = lease.credentials(false)
    const verifyAccount = async () => {
      if (await observeIdentity(page, lease.origin, username, securityViewKey(args, page), lease.config.password_selector) !== 'verified') throw rejected()
    }
    await verifyAccount()
    const authority = lease.definitionReceipt
    if (!authority) throw rejected()
    return defineBusinessMethod(page, lease.origin, args.worker_frame_id, authority, async dispatch => {
      try {
        await verifyAccount()
        await lease.check(undefined, dispatch)
        if (!lease.definitionReceipt) throw rejected()
        return lease.definitionReceipt
      } catch (error) {
        rethrowWosConfigAccess(error)
        throw rejected()
      }
    })
  })
}

export function wosWorkerSave(slots: Slots, args: z.infer<typeof wosWorkerSaveTarget>, configPath: string) {
  return slots.mutate(args.slot_id, args.page_id, async (page, journal) => {
    const intent = args.action === 'apply-save' ? 'Operate' : 'Inspect'
    const reject = () => new SlotError('wos_worker_save_authorization_required', 'The WOS fixture, editorial operation or current account is unauthorized.')
    let lease: VerifiedLease
    try {
      lease = await verifiedLease(slots, args, configPath, 'authenticated', intent, undefined, false, undefined, undefined,
        { target: args.editor_target, operationId: args.operation_id, business: args.business })
    } catch (error) {
      rethrowWosConfigAccess(error)
      throw reject() }
    const authority = lease.workerReceipt
    if (!authority) throw reject()
    const [username] = lease.credentials(false)
    const recheck = async () => {
      try {
        await lease.check()
        if (JSON.stringify(lease.workerReceipt) !== JSON.stringify(authority) ||
            await observeIdentity(page, lease.origin, username, securityViewKey(args, page), lease.config.password_selector) !== 'verified') {
          throw Error()
        }
      } catch (error) {
        rethrowWosConfigAccess(error)
        throw reject() }
    }
    const transaction = activePersists.get(args.session)
    if (transaction && (!sameClaim(args, transaction) || args.editor_target !== transaction.editor_target ||
        Boolean(args.business) !== Boolean(transaction.business) || (args.business && args.operation_id !== transaction.save_operation_id) ||
        (args.action === 'apply-save' && (transaction.mode === 'observe' ||
          (transaction.candidate_text !== undefined && args.candidate_text !== transaction.candidate_text))))) {
      throw reject()
    }
    return runWorkerSave(page, journal, lease.origin, configPath, authority, {
      task_path: args.task_path, session: args.session, owner: args.owner
    }, workerSaveInput.parse(transaction ? { ...args, expected: transaction.expected } : args), recheck)
  })
}

export const wosPageStateTarget = wosLoginTarget.extend({
  frame_id: identifier, page_state_target: identifier, action: stateScopeAction,
  query: z.object({ field: identifier, include_value: z.boolean().optional(),
    max_text: z.number().int().min(1).max(160).optional() }).strict().optional(),
  timeout_ms: stateAction.shape.timeout_ms
}).strict().refine(args => (args.action === 'inspect-properties') === Boolean(args.query))

export function wosPageState(slots: Slots, args: z.infer<typeof wosPageStateTarget>, configPath: string) {
  return slots.mutate(args.slot_id, args.page_id, async (page, journal) => {
    const intent = args.action === 'inspect-properties' ? 'Inspect' : 'Operate'
    let lease: VerifiedLease
    const reject = () => new SlotError('wos_page_state_authorization_required', 'The requested WOS property scope, action and seat could not be verified.')
    try {
      lease = await verifiedLease(slots, args, configPath, 'authenticated', intent, undefined, false, undefined,
        { target: args.page_state_target, action: args.action })
    } catch (error) {
      rethrowWosConfigAccess(error)
      throw reject() }
    const guard = lease.pageStateReceipt
    if (!guard) throw reject()
    const [username] = lease.credentials(false)
    const recheck = async () => {
      try {
        await lease.check()
        if (JSON.stringify(lease.pageStateReceipt) !== JSON.stringify(guard) ||
            await observeIdentity(page, lease.origin, username, securityViewKey(args, page), lease.config.password_selector) !== 'verified') {
          throw Error()
        }
      } catch (error) {
        rethrowWosConfigAccess(error)
        throw reject() }
    }
    const frame = await stateFrame(page, args.frame_id)
    if (intent === 'Operate') {
      return actOnState(page, journal, frame, { ref: guard, timeout_ms: args.timeout_ms }, recheck)
    }
    await recheck()
    const result = await queryState(page, frame, args.query, guard)
    await recheck()
    return result
  })
}

export function wosEditorRoundTrip(slots: Slots, args: z.infer<typeof wosEditorDiscoveryTarget> | z.infer<typeof wosEditorUndoTarget>,
  configPath: string, backendQuery?: z.infer<typeof backendEditorQuery>, business = false, businessSetup = false) {
  return slots.mutate(args.slot_id, args.page_id, async page => {
    const intent = 'baseline_sha256' in args ? 'Operate' : 'Inspect'
    let lease: VerifiedLease
    try {
      const scope = business ? { target: args.editor_target, business: true as const, setup: businessSetup } : args.editor_target
      lease = await verifiedLease(slots, args, configPath, 'authenticated', intent, undefined, false, scope)
    } catch (error) {
      rethrowWosConfigAccess(error)
      throw new SlotError('wos_editor_authorization_required', 'The current WOS task, seat, or exact editor lock could not be verified.')
    }
    if (!lease.editor) throw new SlotError('wos_editor_authorization_required', 'The verified WOS lease did not authorize an editor.')
    const authority = lease.editor
    const [username] = lease.credentials(false)
    const recheck = async (refreshLease = true) => {
      try {
        if ((refreshLease && JSON.stringify(await lease.check()) !== JSON.stringify(authority)) ||
            await observeIdentity(page, lease.origin, username, securityViewKey(args, page), lease.config.password_selector) !== 'verified') {
          throw new Error()
        }
      } catch (error) {
        rethrowWosConfigAccess(error)
        throw new SlotError('wos_editor_authorization_required', 'The editor authorization or current page account could not be verified.')
      }
    }
    // verifiedLease already checked this exact authority. A grouped read verifies it again after collecting the state.
    await recheck(backendQuery === undefined)
    if ('baseline_sha256' in args) {
      return probeEditorUndo(page, lease.origin, args.editor, args.baseline_sha256, authority, recheck)
    }
    const result = backendQuery
      ? await queryBackendEditor(page, lease.origin, backendQuery, authority)
      : await inspectEditor(page, lease.origin, args.editor ?? {}, authority)
    await recheck()
    return result
  })
}

export async function observeWosLoginState(slots: Slots, args: WosLoginArgs, configPath: string) {
  return slots.mutate(args.slot_id, args.page_id, async page => {
    try {
      const key = attemptKey(args)
      if (attempted.get(page) !== key) throw new Error('login_attempt_missing')
      const lease = await verifiedLease(slots, args, configPath, 'authenticated')
      const revision = page.rootNavigationRevision
      const state = await loginPageState(page, lease.origin, lease.config, [])
      const [username] = lease.credentials(false)
      const identity = await observeIdentity(page, lease.origin, username)
      await lease.check()
      if (!state || revision !== page.rootNavigationRevision) throw new Error('login_page_changed')
      const issue = slots.wosAuthenticationIssue(args.slot_id, page, key)
      return { desktop_observed: state.desktop, button_loading: state.loading, ui_feedback: state.feedback,
        last_authentication_issue: issue, ...(issue === 'password_expired' ? { next_action: 'update_local_credentials' } : {}),
        identity_status: identity, identity_verified: identity === 'pending' ? null : identity === 'verified' }
    } catch (error) {
      rethrowWosConfigAccess(error)
      throw new SlotError('wos_login_observation_rejected', 'The current login attempt or root page could not be verified.')
    }
  })
}

export async function managedWosLogin(slots: Slots, args: z.infer<typeof wosLoginTarget>, configPath: string) {
  return slots.mutate(args.slot_id, args.page_id, async page => {
    const key = attemptKey(args)
    if (attempted.get(page) === key) {
      throw new SlotError('wos_login_already_attempted', 'Inspect the current page before attempting another login.')
    }
    try {
      const { config, origin, check, credentials } = await verifiedLease(slots, args, configPath, 'login')
      const [username, password] = credentials(true)
      const fields = [{ selector: config.username_selector, password: false, value: username },
        { selector: config.password_selector, password: true, value: password }]
      await page.ensureInputSurface()
      return await page.privateObservation(origin, config.sdk_origins, async (journal, network) => {
        try {
          await check(config.username_selector)
          page.protectLoginValues([username, password])
          await page.clearRememberPassword(origin, config.remember_selector)
          await page.setLoginFields(origin, fields)
          await check(config.submit_selector)
          attempted.set(page, key)
          slots.setWosAuthenticationIssue(args.slot_id, page, key)
          try {
            const result = config.receipt ? await observeClick(page, journal, config.submit_selector, undefined, config.receipt, undefined, async () => { await page.submitLogin(origin, config.submit_selector, config.remember_selector) }) :
              await observeDesktopLogin(page, journal, origin, config, [username, password], network)
            const summary = 'action_id' in result
              ? { status: result.status, dispatched: result.dispatched, http_status: result.http_status, evidence: network.summary() } : result
            const issue = [...authenticationIssues.values()].find(value => value === summary.status)
            if (issue) {
              slots.setWosAuthenticationIssue(args.slot_id, page, key, issue)
              return { ...summary, ...(issue === 'password_expired' ? { next_action: 'update_local_credentials' } : {}) }
            }
            if (!['receipt_confirmed', 'desktop_observed'].includes(summary.status)) return summary
            confirmed.set(page, key)
            if (summary.status === 'desktop_observed') desktopProof.set(page, securityViewKey(args, page))
            if (!config.identity_selector) return summary
            const identityVerified = await page.evaluate<boolean>(`(() => {
              if (location.origin !== ${JSON.stringify(origin)}) return false
              const nodes = document.querySelectorAll(${JSON.stringify(config.identity_selector)})
              return nodes.length === 1 && nodes[0].checkVisibility({visibilityProperty: true, opacityProperty: true}) &&
                nodes[0].innerText.trim() === ${JSON.stringify(username)}
            })()`).catch(() => false)
            return { ...summary, identity_verified: identityVerified }

          } catch {
            return { status: 'timeout_unknown', dispatched: null }
          }
        } finally {
          await page.setLoginFields(origin, fields.map(field => ({ ...field, value: '' }))).catch(() => {})
        }
      })
    } catch (error) {
      rethrowWosConfigAccess(error)
      throw new SlotError('wos_login_rejected', 'The local WOS login contract or current seat lease could not be verified.')
    }
  })
}
