import { setTimeout as delay } from 'node:timers/promises'
import { inflateSync } from 'node:zlib'
import { z } from 'zod'
import type { Page, SocketFrameObservation } from '../browser/page'
import type { Diagnostics } from '../browser/diagnostics'
import { SlotError } from '../slots/write-gate'
import { baselineHash, inspectEditor, type EditorAuthority } from './editor-probe'
import { monacoDocument, monacoRegistrySource } from './monaco'

const legacyCases = ['normal', 'empty', 'invalid', 'detail'] as const
const cases = [...legacyCases, 'secondPage'] as const
const parameters = z.object({
  requestid: z.string().regex(/^native-workorders-(normal|empty|invalid|detail)$/),
  operation: z.enum(['query', 'detail']), id: z.string().optional()
}).catchall(z.union([z.string(), z.number()]))
const sample = z.object({
  variable: z.string().regex(/^resultText(?:Normal|Empty|Invalid|Detail)?$/), request: parameters
}).strict()
const identity = z.object({
  resource: z.string().startsWith('backend-function:').max(512),
  calculation_guid: z.uuid(), worker_version: z.literal('0'), frame_id: z.string().min(1).max(128),
  compile_operation_id: z.uuid(), method_sha256: baselineHash, source_sha256: baselineHash,
  source_bytes: z.number().int().min(1).max(12_000), pause_line: z.number().int().positive().max(200),
  sandbox_guid: z.uuid(), sandbox_name: z.string().min(1).max(160), sandbox_id: z.string().regex(/^[0-9]{1,20}$/),
  sandbox_project: z.string().min(1).max(160), sandbox_project_id: z.string().regex(/^[0-9]{1,20}$/),
  app_instance: z.string().min(1).max(100), dataset: baselineHash
})
const jointProof = z.object({ run_id: z.string().min(1).max(80) }).passthrough()
const legacyAuthority = identity.extend({
  revision: z.enum(['native-v1', 'native-v2']), cases: z.partialRecord(z.enum(legacyCases), sample),
  prior_debug_operation_id: z.uuid().optional(), joint: jointProof.optional()
}).strict().refine(authority => [1, 4].includes(Object.keys(authority.cases).length))
const recordId = z.string().regex(/^[1-9][0-9]{0,19}$/)
const formalRow = z.strictObject({
  recordId, orderNo: z.string().min(1).max(160), equipment: z.string().min(1).max(160),
  status: z.enum(['OPEN', 'IN_PROGRESS', 'CLOSED']), downtimeMinutes: z.number().int().nonnegative()
})
const formalSample = z.strictObject({
  variable: z.enum(['normal', 'secondPage', 'empty', 'invalid']),
  request: z.strictObject({
    requestid: z.string().regex(/^workorder-(query|detail)-(normal|page2|empty|not-found|invalid)$/),
    spacetimeguid: z.uuid(), page: z.number().int().nonnegative().optional(), pagesize: z.literal(10).optional(),
    status: z.enum(['OPEN', 'IN_PROGRESS']).optional(), recordid: z.union([recordId, z.literal('x-invalid')]).optional()
  }),
  expected: z.strictObject({
    requestid: z.string(), ok: z.boolean(), code: z.enum(['OK', 'NOT_FOUND', 'INVALID_INPUT']),
    data: z.union([z.strictObject({ rows: z.array(formalRow).max(10), total: z.number().int().nonnegative(),
      page: z.number().int().positive(), pagesize: z.literal(10) }), z.strictObject({record: formalRow})]).optional()
  })
})
const formalAuthority = identity.extend({
  revision: z.literal('record-v1'), method: z.enum(['IQueryWorkOrders', 'IGetWorkOrder']),
  cases: z.partialRecord(z.enum(cases), formalSample),
  record_object: z.strictObject({ id: recordId, guid: z.uuid() }),
  sandbox_repository_id: recordId,
  record_query: z.string().min(1).max(200),
  restore: z.strictObject({ sha256: baselineHash, bytes: z.number().int().nonnegative().max(524_288), operation_id: z.uuid() }),
  joint: z.never().optional()
}).strict().refine(value => {
  const keys = Object.keys(value.cases).sort().join(',')
  const expected = value.method === 'IQueryWorkOrders' ? 'empty,invalid,normal,secondPage' : 'empty,invalid,normal'
  return keys === expected && Object.entries(value.cases).every(([key, test]) =>
    test.variable === key && test.request.spacetimeguid === value.sandbox_guid &&
    test.request.requestid === test.expected.requestid)
})
const seedFields = formalRow.omit({ recordId: true })
const seedAuthority = identity.extend({
  revision: z.literal('record-seed-v1'),
  method: z.enum(['IQueryWorkOrders', 'IGetWorkOrder']),
  cases: z.strictObject({normal: z.strictObject({ variable: z.literal('seedObservation') })}),
  record_object: z.union([
    z.strictObject({ id: recordId, guid: z.uuid() }),
    z.strictObject({ copyGuid: z.uuid(), name: z.string().min(1).max(160), repositoryGuid: z.uuid() })
  ]),
  sandbox_repository_id: recordId,
  record_query: z.string().min(1).max(200),
  restore: z.strictObject({ sha256: baselineHash, bytes: z.number().int().nonnegative().max(524_288), operation_id: z.uuid() }),
  seed_rows: z.array(seedFields).length(13),
  joint: z.never().optional()
}).strict()
const seedResult = z.strictObject({
  code: z.literal('SEED_VERIFIED'), spacetimeGuid: z.uuid(), objectGuid: z.uuid(),
  objectId: recordId, beforeTotal: z.literal(0), createRet: z.literal(0), queryRet: z.literal(0),
  ids: z.array(recordId).length(13), rows: z.array(formalRow).length(13),
  objectCreate: z.strictObject({ copyGuid: z.uuid(), name: z.string().min(1).max(160), ret: z.literal(0) }).optional()
})
// 正式 AU 复用原生断点与停止流程，按独立合同核对相应结果。
const auIdentity = identity.extend({
  source_bytes: z.number().int().min(1).max(64_000),
  sandbox_project_repository_guid: z.uuid(),
  record_object: z.strictObject({ id: recordId, guid: z.uuid() }),
  sandbox_repository_id: recordId,
  record_query: z.string().min(1).max(200),
  restore: z.strictObject({ sha256: baselineHash, bytes: z.number().int().nonnegative().max(524_288), operation_id: z.uuid() }),
  debug_account_sha256: baselineHash,
  joint: z.never().optional()
})
const auSeedAuthority = auIdentity.extend({
  revision: z.literal('plan-seed-v1'), method: z.literal('onCreate'),
  cases: z.strictObject({ normal: z.strictObject({ variable: z.literal('resultText') }) })
}).strict().refine(value => value.method_sha256 === value.source_sha256)
const auQueryCase = z.strictObject({
  requestid: z.literal('privatealarm-query-default'), ok: z.literal(true), code: z.literal('OK')
})
const auResolveCase = z.strictObject({
  requestid: z.literal('privatealarm-resolve-reason'), ok: z.literal(false), code: z.literal('REASON_REQUIRED')
})
const auResolveWriteCase = z.strictObject({
  requestid: z.literal('privatealarm-resolve-one'), ok: z.literal(true), code: z.literal('OK'),
  ids: z.array(recordId).length(1), resolved: z.literal(1)
})
const auCasePage = z.strictObject({
  case: z.enum(['query-page2', 'query-expanded', 'query-detail', 'query-empty']),
  requestid: z.string(), ok: z.literal(true), code: z.literal('OK'),
  total: z.number().int().min(0).max(24), page: z.union([z.literal(1), z.literal(2)]), pagesize: z.literal(20),
  rowIds: z.array(recordId).max(20),
  measurementRange: z.tuple([z.number(), z.number()]).optional(),
  detail: z.strictObject({ measurementvalue: z.null(), operatorcode: z.string(), exceptioncount: z.number().int().nonnegative() }).optional()
}).refine(value => value.rowIds.length === new Set(value.rowIds).size &&
  (value.case === 'query-detail') === !!value.detail && (value.case === 'query-expanded') === !!value.measurementRange)
const auCaseInvalid = z.strictObject({
  case: z.literal('query-invalid-date'), requestid: z.string(), ok: z.literal(false), code: z.literal('INVALID_INPUT')
})
const auCaseReject = z.strictObject({
  case: z.enum(['reject-mixed', 'reject-replay']), requestid: z.string(), ok: z.literal(false), code: z.literal('ALREADY_RESOLVED'),
  ids: z.array(recordId).min(1).max(2)
}).refine(value => value.ids.length === (value.case === 'reject-mixed' ? 2 : 1) && value.ids.length === new Set(value.ids).size)
const auCaseWrite = z.strictObject({
  case: z.enum(['retest', 'resolve-batch']), requestid: z.string(), ok: z.literal(true), code: z.literal('OK'),
  ids: z.array(recordId).min(1).max(2), resolved: z.union([z.literal(0), z.literal(2)])
}).refine(value => value.ids.length === new Set(value.ids).size &&
  (value.case === 'retest' ? value.ids.length === 1 && value.resolved === 0 : value.ids.length === 2 && value.resolved === 2))
const auMethodAuthority = auIdentity.extend({
  revision: z.literal('au-method-v1'), method: z.enum(['QueryTestAlarms', 'ResolveTestAlarms']),
  cases: z.strictObject({ normal: z.strictObject({
    variable: z.literal('resultText'), expected: z.union([auQueryCase, auResolveCase, auResolveWriteCase, auCasePage, auCaseInvalid, auCaseReject, auCaseWrite])
  }) })
}).strict().refine(value => {
  const expected = value.cases.normal.expected
  const query = value.method === 'QueryTestAlarms'
  if (!('case' in expected)) return (expected.requestid === 'privatealarm-query-default') === query
  return expected.requestid === 'privatealarm-' + expected.case && expected.case.startsWith('query-') === query
})
const auSeedResult = z.strictObject({
  code: z.literal('SEED_CREATED_NEEDS_4106'), ret: z.literal(0), ids: z.array(recordId).length(24)
})
const genericMethodAuthority = identity.extend({
  revision: z.literal('generic-method-v1'),
  method: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,79}$/),
  source_bytes: z.number().int().min(1).max(64_000),
  sandbox_project_repository_guid: z.uuid().optional(),
  sandbox_repository_id: recordId.optional(),
  restore: z.strictObject({ sha256: baselineHash, bytes: z.number().int().nonnegative().max(524_288), operation_id: z.uuid() }),
  debug_account_sha256: baselineHash.optional(),
  cases: z.strictObject({
    normal: z.strictObject({
      variable: z.literal('resultText'),
      expected: z.record(z.string(), z.unknown())
    })
  }),
  joint: z.never().optional()
}).strict()
export const workOrderDebugAuthority = z.union([
  legacyAuthority, formalAuthority, seedAuthority, auSeedAuthority, auMethodAuthority, genericMethodAuthority
])

type Authority = z.infer<typeof workOrderDebugAuthority>
type Point = { x: number; y: number }
type Control = 'config' | 'cancel' | 'confirm' | 'start' | 'stop' | 'variables' | 'stack' | 'breakpointPanel' | 'expandVariableNode' |
  'continue' | 'openSpace' | 'project' | 'space' | 'openAccess' | 'appName' | 'local' | 'business' | 'gutter' | 'save' | 'create' | 'query'
type Credentials = readonly [string, string]
type Field = 'app' | 'clear-app' | 'credentials' | 'reveal-space-node' | 'reveal-access'
type DebugExecution = 'run' | 'prepare' | 'run-prepared'
type RuntimeModel = { document: string; identity: string; revision: number; marker: string }
type PauseDiag = {
  panelsOpen: { variables: boolean; stack: boolean; breakpointPanel: boolean }
  breakpointRowsCount: number; stackRowsCount: number; variableRowsCount: number
  collapsedVariableNodes: number; targetMatches: number; targetVisible: number; targetHasTitle: boolean
}
type NativeQueryDiag = {
  stage: 'tasks' | 'snapshot' | 'starts' | 'replies' | 'scope' | 'variable' | 'ok'
  taskCount: number; queryCount?: number
  replyKinds?: { breakpoints: number; variables: number; callframes: number }
  acceptedKinds?: string[]; scopeRejectReason?: string
  variableRowCount?: number; variableMatchCount?: number; variableRejectReason?: string
}
type NativeState = {
  document: number; method: string; blocked: boolean; dialog: 'config' | 'space' | 'access' | null
  runtimeVerified?: boolean; methodFromRuntime?: boolean; resultTextLimitExceeded?: boolean
  stopIdle?: boolean; stopDirectoryPending?: boolean; stopTransitioning?: boolean
  configuration: boolean; configSafe: boolean; userMissing: boolean; userReady: boolean
  pickerTree: boolean; pickerRoot: boolean; pickerRootExpanded: boolean; pickerLeaf: boolean
  nameReady: boolean; appFocused: boolean; appNeedsClear?: boolean; spaceReady: boolean; selectedSpace: boolean; cloudBusiness: boolean
  ready: boolean; running: boolean; breakpoint: boolean; breakpointRegistered: boolean; breakpointCount: number
  stackObserved: boolean; paused: boolean; interrupted: boolean; stale: boolean; dirty: number; ownDirty: boolean; fieldSet: boolean
  points: Partial<Record<Control, Point>>; locators: Partial<Record<Control, string>>
  values?: Partial<Record<typeof cases[number], string>>
  pauseDiag?: PauseDiag
}
type ResultValue = Record<string, unknown>
export const debugMethod = (authority: Authority) => 'method' in authority ? authority.method : 'IQueryWorkOrders'
const blocked = (code: string) => new SlotError('backend_debug_' + code, 'The dedicated native debug action could not be verified.')
const isNativeMethodDebug = (authority: Authority) =>
  authority.revision === 'au-method-v1' || authority.revision === 'generic-method-v1'
const readsFormalQueryResult = (authority: Authority) =>
  (authority.revision === 'au-method-v1' && authority.method === 'QueryTestAlarms' ||
    authority.revision === 'generic-method-v1') && authority.cases.normal.variable === 'resultText'

export function nativeDebugProbe(origin: string, authority: Authority, username: string, readValues = false,
  write?: { field: Field; password?: string }, verifiedPickerTransition = false, runtime?: RuntimeModel) {
  const identity = {
    origin, guid: authority.calculation_guid, version: authority.worker_version, line: String(authority.pause_line),
    sandbox: authority.sandbox_guid, sandboxName: authority.sandbox_name,
    sandboxIds: 'sandbox_repository_id' in authority && authority.sandbox_repository_id
      ? [authority.sandbox_id, authority.sandbox_repository_id] : [authority.sandbox_id],
    project: authority.sandbox_project, projectId: authority.sandbox_project_id,
    projectRepository: 'sandbox_project_repository_guid' in authority ? authority.sandbox_project_repository_guid : undefined,
    modernPicker: 'sandbox_project_repository_guid' in authority && Boolean(authority.sandbox_project_repository_guid) ||
      authority.revision === 'generic-method-v1',
    app: authority.app_instance, username, verifiedPickerTransition,
    businessMethod: debugMethod(authority), runtime, wideQueryResult: readsFormalQueryResult(authority),
    unlimitedResult: authority.revision === 'generic-method-v1',
    formalAlarmRuntime: isNativeMethodDebug(authority),
    variables: Object.fromEntries(Object.entries(authority.cases).map(([key, value]) => [key, value.variable])), readValues, write
  }
  return `(${runtime ? 'async ' : ''}() => {
    const expected = ${JSON.stringify(identity)};
    const url = new URL(location.href);
    if (url.origin !== expected.origin || url.pathname !== '/worker-space/index.html' ||
        JSON.stringify(url.searchParams.getAll('guid')) !== JSON.stringify([expected.guid]) ||
        JSON.stringify(url.searchParams.getAll('version')) !== JSON.stringify([expected.version])) return null;
    const rendered = node => node?.nodeType === 1 && node.getClientRects().length > 0 &&
      node.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && !node.closest('[hidden]');
    const visible = node => rendered(node) && !node.closest('[aria-hidden=true]');
    const all = (selector, scope = document) => [...scope.querySelectorAll(selector)];
    const shown = (selector, scope = document) => all(selector, scope).filter(visible);
    const exactly = nodes => nodes.length === 1 ? nodes[0] : null;
    const text = node => (node?.innerText || '').trim();
    const hit = (node, point) => node?.contains(document.elementFromPoint(point.x, point.y));
    const actionPoint = node => {
      if (!node || node.matches(':disabled,[aria-disabled=true],[aria-busy=true],.disabled,.is-disabled') ||
          node.closest('[aria-busy=true]')) return;
      const rect = node.getBoundingClientRect();
      const point = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      return rect.width && rect.height && hit(node, point) ? point : undefined;
    };
    const edit = (input, value) => {
      if (!(input instanceof HTMLInputElement) || input.disabled || input.readOnly || !visible(input) || !actionPoint(input)) return false;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
      for (const kind of ['input', 'change', 'blur']) input.dispatchEvent(new Event(kind, { bubbles: true }));
      return input.value === value;
    };
    // 原理：先核本轮原启动的编辑器模型，才能使用它所属的源码活动标签。
    const registry = ${runtime ? `await (${monacoRegistrySource})(true)` : 'null'};
    const nativeEditor = expected.modernPicker ? exactly(shown('.code-editor-body .monaco-editor[role=code]')) : null;
    const owner = nativeEditor?.closest('.monaco-editor-view');
    const runtimeEditor = nativeEditor && registry?.map && exactly([...registry.map.keys()]
      .filter(item => item.getDomNode?.() === nativeEditor && item.getModel?.()));
    const model = runtimeEditor?.getModel?.();
    const runtimeVerified = !!(expected.runtime && model && !model.isDisposed?.() &&
      'monaco:' + model.id + ':' + model.uri?.toString() === expected.runtime.identity &&
      model.getVersionId() === expected.runtime.revision &&
      model.getLineContent?.(Number(expected.line))?.trim() === expected.runtime.marker);
    const list = shown('.model-function-list-item-text');
    const activeMethods = all('.model-function-list-item:is(.active,.is-active) .model-function-list-item-text').filter(rendered);
    const start = exactly(shown('.wos-editor-debug-start'));
    const stopControls = shown('.wos-editor-debug-stop');
    const stop = exactly(stopControls);
    // R12 同一 Monaco 容器内的源码标签和编译信息均处于活动状态，只排除实际编译结果面板。
    const activeTab = owner && exactly(shown('[role=tab]:is(.is-active,[aria-selected=true])', owner).filter(node =>
      node.closest('.monaco-editor-view') === owner && !node.closest('.editor-message-view')));
    const visibleMethods = activeMethods.filter(visible);
    const runningModel = runtimeVerified && !!stop && !start;
    const methodFromRuntime = runningModel && text(activeTab) === 'onCreate' &&
      visibleMethods.length <= 1 && visibleMethods.every(node => text(node) === 'onCreate');
    const method = runningModel ? methodFromRuntime ? 'onCreate' : '' : text(exactly(activeMethods));
    const points = {}, locators = {};
    const remember = (control, node) => {
      const point = actionPoint(node);
      points[control] = point;
      if (!point || !expected.modernPicker) return;
      // 结构定位只用于从当前帧取得真实 DOM 节点身份，不以路径或坐标相同替代节点相同。
      const path = [];
      let current = node;
      while (current && current !== document.documentElement && path.length < 64) {
        const parent = current.parentElement;
        if (!parent) return;
        const index = Array.prototype.indexOf.call(parent.children, current);
        if (index < 0) return;
        path.unshift(':nth-child(' + (index + 1) + ')');
        current = parent;
      }
      if (current === document.documentElement && path.length) locators[control] = ':root > ' + path.join(' > ');
    };
    points.create = actionPoint(exactly(list.filter(row => text(row) === 'onCreate'))?.closest('.model-function-list-item'));
    points.query = actionPoint(exactly(list.filter(row => text(row) === expected.businessMethod))?.closest('.model-function-list-item'));
    const dialogs = shown('.el-dialog');
    const findDialog = (title, body) => exactly(dialogs.filter(node =>
      text(node.querySelector('.el-dialog__title')) === title && (!body || node.querySelector(body))));
    const treeSelector = '.space-select-container .el-tree';
    const space = findDialog('时空选择', expected.modernPicker ? treeSelector : undefined);
    const access = findDialog('访问信息');
    const renderedConfig = exactly(all('.el-dialog').filter(node => rendered(node) &&
      text(node.querySelector('.el-dialog__title')) === '调试配置' &&
      node.querySelector('button#dialog-cancel') && node.querySelector('button#dialog-confirm')));
    const config = visible(renderedConfig) || space || access ? renderedConfig : null;
    const activeDialog = space ?? access ?? config;
    const dialog = space ? 'space' : access ? 'access' : config ? 'config' : null;
    const dialogSelector = 'dialog[open],[role=alertdialog],[aria-modal=true],.el-message-box,.el-dialog';
    let blocked = !!(space && access);
    const editorNodes = shown('.code-editor-body .monaco-editor');
    const editorRoot = exactly(editorNodes.filter(node => !editorNodes.some(other => other !== node && other.contains(node))));
    let anchor = activeDialog ?? nativeEditor ?? editorRoot;
    for (let view = window; ; view = view.parent) {
      const doc = view.document;
      const ownedLayer = (node, owned) => owned &&
        (owned.contains(node) || node.matches('.el-overlay-dialog[role=dialog]') && node.querySelector('.el-dialog') === owned);
      blocked ||= shown(dialogSelector, doc).some(node =>
        !anchor || !node.contains(anchor) && !(view === window && (ownedLayer(node, config) || ownedLayer(node, activeDialog))));
      blocked ||= shown('.el-message,.el-notification,[role=alert]', doc).some(node =>
        /会话失效|登录失效|全部失败|无法连接到云|未找到访问区域/.test(text(node)));
      if (view === view.top) break;
      anchor = view.frameElement;
    }
    let configuration = false, configSafe = false, userMissing = false, userReady = false;
    let nameReady = false, appFocused = false, appNeedsClear = false, spaceReady = false, selectedSpace = false, cloudBusiness = false, fieldSet = false;
    let pickerTree = false, pickerRoot = false, pickerRootExpanded = false, pickerLeaf = false;
    const footer = label => activeDialog && exactly(shown('button', activeDialog).filter(node => text(node) === label));
    remember('cancel', footer('取消'));
    if (!blocked && activeDialog) {
      const seen = new Set(), components = [];
      function scan(vnode) {
        if (!vnode || seen.has(vnode)) return;
        seen.add(vnode);
        const component = vnode.component;
        if (component) { components.push(component); scan(component.subTree); }
        if (Array.isArray(vnode.children)) for (const child of vnode.children) scan(child);
      }
      for (const node of all('*')) if (node.__vue_app__) scan(node._vnode);
      const native = exactly(components.filter(c => c.type?.__name === 'CloudSelectWin'))?.props;
      const forms = native && [...new Set(components.filter(c => c.props?.model &&
        c.props.model.appName !== undefined && c.props.model.accessConfig !== undefined &&
        Array.isArray(c.props.model.userList)).map(c => c.props.model))];
      const form = forms && exactly(forms);
      const savedSpaces = native?.spaceTimeList;
      const savedSpace = Array.isArray(savedSpaces) && savedSpaces.length === 1 ? savedSpaces[0] : null;
      // 原生子弹窗打开时主表单可能 aria-hidden；只在已确认的主面板读值，所有点击仍走可见命中。
      const appInput = config && exactly(all('input[placeholder="不填默认为模型名称"]', config).filter(rendered));
      const spaceInput = config && exactly(all('.el-input--suffix input', config).filter(rendered));
      const readSpace = spaceInput?.value, readApp = appInput?.value;
      const matchesSpace = value => value?.guid === expected.sandbox && expected.sandboxIds.includes(String(value.id)) &&
        value.name === expected.sandboxName;
      const savedUsers = native?.userList;
      const safeUsers = users => Array.isArray(users) && (users.length === 0 ||
        users.length === 1 && users[0].username === expected.username && [2, 3].includes(users[0].usertype));
      // 原理：同一计算在同一席位连续调试时，允许覆盖该计算前一次隔离调试残留的 <前缀>_Debug_<8位hex> 实例名；其它无关或生产名称仍拒绝。
      const debugAppPrefix = /^(.+_Debug_)[a-f0-9]{8}$/.exec(expected.app)?.[1];
      const safeAppName = value => !value || value === expected.app ||
        (!!debugAppPrefix && typeof value === 'string' && value.startsWith(debugAppPrefix) &&
          /^[a-f0-9]{8}$/.test(value.slice(debugAppPrefix.length)));
      configSafe = !!config && !!form && !!appInput && !!spaceInput && Array.isArray(savedSpaces) && (savedSpaces.length === 0 ||
        savedSpaces.length === 1 && (!savedSpace.guid || matchesSpace(savedSpace))) &&
        safeAppName(native.appName) && safeUsers(savedUsers) && safeUsers(form.userList) &&
        (!readSpace || readSpace === expected.sandboxName) && safeAppName(readApp);
      userMissing = configSafe && form.userList.length === 0;
      userReady = configSafe && form.userList.length === 1;
      spaceReady = configSafe && readSpace === expected.sandboxName;
      nameReady = configSafe && readApp === expected.app;
      appNeedsClear = configSafe && !!readApp && readApp !== expected.app;
      configuration = spaceReady && nameReady && userReady && native.appName === expected.app &&
        matchesSpace(savedSpace) && savedUsers.length === 1;
      if (dialog === 'config' && configSafe) {
        remember('confirm', footer('确定'));
        remember('openSpace', exactly(shown('.el-input__suffix a.el-link', config)));
        const accessControl = exactly(shown('#fu-access-info', config));
        // 正式 AU 只在已绑定的主表单展开精确访问链接，仍由原生坐标和所属 frame 双重复核。
        if (expected.modernPicker && expected.write?.field === 'reveal-access' &&
            nameReady && userMissing) accessControl?.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
        remember('openAccess', accessControl);
        if (appInput?.type === 'text' && !appInput.readOnly && !appInput.disabled && visible(appInput)) {
          remember('appName', appInput);
          appFocused = !!points.appName && document.activeElement === appInput;
        }
        if (method === 'onCreate' && expected.write?.field === 'app' &&
            !nameReady && appInput?.type === 'text') fieldSet = edit(appInput, expected.app);
        if (method === 'onCreate' && expected.write?.field === 'clear-app' &&
            appNeedsClear && appInput?.type === 'text') fieldSet = edit(appInput, '');
      }
      if (dialog === 'access' && configSafe && userMissing) {
        const local = exactly(shown('.user-tabs > .el-tabs__header [role=tab]', access).filter(node => text(node) === '本云'));
        const business = exactly(shown('.child-tabs > .el-tabs__header [role=tab]', access).filter(node => text(node) === '业务'));
        const localSelected = local?.matches('.is-active,[aria-selected=true]');
        const businessSelected = business?.matches('.is-active,[aria-selected=true]');
        remember('local', local);
        if (localSelected) remember('business', business);
        cloudBusiness = localSelected && businessSelected;
        if (cloudBusiness) {
          const credentials = shown('input', access).filter(node => !node.readOnly && !node.disabled);
          const user = exactly(credentials.filter(node => node.type === 'text'));
          const password = exactly(credentials.filter(node => node.type === 'password'));
          if (method === 'onCreate' && expected.write?.field === 'credentials' && expected.write.password &&
              user && password) fieldSet = edit(user, expected.username) && edit(password, expected.write.password);
          if (user?.value === expected.username && password?.value) remember('confirm', footer('确定'));
        }
      }
      if (dialog === 'space') {
        // 子窗由已验主表单的精确按钮打开。选择期间仅检查子窗自身，返回时重新核验完整主表单。
        const ownsPicker = expected.modernPicker ? expected.verifiedPickerTransition : configSafe && nameReady && userReady;
        pickerTree = exactly(shown(treeSelector, space)) !== null;
        const nodes = shown('.space-select-container .el-tree-node', space);
        const content = node => node?.querySelector(':scope > .el-tree-node__content');
        const label = node => text(content(node)?.querySelector('.tree-node'));
        const project = exactly(nodes.filter(node => label(node) === expected.project &&
          (!expected.projectRepository || node.dataset.key === expected.projectRepository)));
        const leaf = exactly(nodes.filter(node => node.dataset.key === expected.sandbox && label(node) === expected.sandboxName));
        const sameProject = project && leaf && leaf.closest('.el-tree-node__children')?.parentElement === project &&
          !leaf.matches('.is-disabled,[aria-disabled=true]');
        pickerRoot = !!project;
        pickerRootExpanded = !!project?.classList.contains('is-expanded');
        pickerLeaf = !!sameProject;
        const treePoint = (control, node) => {
          if (node && !blocked && method === 'onCreate' && expected.write?.field === 'reveal-space-node' && !actionPoint(node)) {
            node.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
          }
          remember(control, node);
        };
        // 正式 AU 已从本任务冷读确认根仓 GUID；展开动作点绑定该根行的原生展开箭头。
        if (ownsPicker && (!expected.modernPicker || pickerTree) && project && !sameProject && !pickerRootExpanded) {
          const projectRow = content(project);
          const expansion = expected.modernPicker
            ? projectRow?.querySelector(':scope > .el-tree-node__expand-icon:not(.is-leaf)') : projectRow;
          treePoint('project', expansion);
        }
        if (ownsPicker && (!expected.modernPicker || pickerTree) && sameProject) {
          const row = content(leaf);
          // 同叶标题的内层文字通过原生真实命中，整行及标签外层在实站不可操作。
          const exactLabel = row && exactly(all('.tree-node > span', row).filter(node => text(node) === expected.sandboxName));
          treePoint('space', expected.modernPicker ? exactLabel : row);
          selectedSpace = leaf.classList.contains('is-current');
          if (selectedSpace) remember('confirm', footer('确定'));
        }
      }
    } else if (!activeDialog) {
      remember('config', exactly(shown('button').filter(node => text(node) === '调试配置')));
    }
    points.start = actionPoint(start);
    points.stop = actionPoint(stop);
    const continueControls = shown('.debug-continue-run');
    points.continue = actionPoint(exactly(continueControls));
    points.save = actionPoint(exactly(shown('.wos-editor-save')));
    // Monaco 将实际可点击的行号和字形区标作 aria-hidden。仅在唯一可见、当前持有的代码编辑器内按真实绘制读取。
    const drawnInEditor = node => rendered(node) && node.closest('.monaco-editor') === nativeEditor;
    const nativeMargin = nativeEditor && exactly(all('.overflow-guard > .margin[role=presentation]', nativeEditor).filter(drawnInEditor));
    const lineNumbers = expected.modernPicker
      ? nativeMargin ? all('.margin-view-overlays .line-numbers', nativeMargin).filter(drawnInEditor) : []
      : shown('.code-editor-body .monaco-editor .line-numbers');
    const gutter = exactly(lineNumbers.filter(row => text(row) === expected.line));
    const editor = gutter?.closest('.monaco-editor');
    const margin = expected.modernPicker
      ? nativeMargin && exactly(all(':scope > .glyph-margin', nativeMargin).filter(drawnInEditor))
      : editor && exactly(shown('.glyph-margin', editor));
    const decorations = selector => expected.modernPicker
      ? nativeEditor ? all(selector, nativeEditor).filter(drawnInEditor) : []
      : shown('.code-editor-body .monaco-editor ' + selector.split(',').join(',.code-editor-body .monaco-editor '));
    const marks = decorations('.cgmr.codicon.breakpoint');
    const interrupt = decorations('.debug-interrupt-line,.debug-interrupt-arrow');
    if (gutter && margin) {
      const row = gutter.getBoundingClientRect(), glyph = margin.getBoundingClientRect();
      const point = { x: glyph.left + glyph.width / 2, y: row.top + row.height / 2 };
      if (expected.modernPicker) {
        const actual = document.elementFromPoint(point.x, point.y);
        const mark = actual?.closest('.cgmr.codicon.breakpoint');
        const glyphRow = gutter.parentElement?.contains(actual) && nativeMargin.contains(actual);
        const ownMark = mark && marks.includes(mark) && mark.contains(actual);
        if (glyph.width > 0 && row.height > 0 && editor.contains(actual) && (glyphRow || ownMark)) points.gutter = point;
      } else if (hit(editor, point)) points.gutter = point;
    }
    const atLine = node => {
      if (!gutter || !editor?.contains(node)) return false;
      const bounds = gutter.getBoundingClientRect(), mark = node.getBoundingClientRect();
      const center = mark.top + mark.height / 2;
      return mark.height > 0 && center >= bounds.top - 1 && center <= bounds.bottom + 1;
    };
    const breakpointRows = all('.breakpoint-item-line');
    const breakpointRegistered = breakpointRows.length === 1 && breakpointRows.some(row =>
      row.querySelector('.span_label')?.textContent.trim() === 'onCreate' &&
      row.querySelector('.breakpoint-item-line-enable-point') &&
      (row.textContent || '').trim().endsWith(': ' + expected.line));
    const paused = !!stop && (!expected.runtime || !start) &&
      method === 'onCreate' && interrupt.length > 0 && interrupt.every(atLine);
    const headers = shown('.el-collapse-item__header');
    const panel = label => exactly(headers.filter(node => text(node) === label))?.closest('.el-collapse-item');
    const stackPanel = expected.runtime ? panel('堆栈') : document;
    const stack = stackPanel ? shown('.stack-item-line', stackPanel) : [];
    const stackMatches = row =>
      (row.children[0]?.textContent || '').trim().endsWith(': onCreate') &&
      (row.children[1]?.textContent || '').trim().endsWith(': ' + expected.line);
    // R12 栈顶原文为「0: onCreate / 数字计算ID_版本: 行号」；其数字 ID 与同次原生断点行严格相同。
    const nativeTop = stack[0];
    const nativeBreakpoint = breakpointRegistered ? text(breakpointRows[0]).split(String.fromCharCode(10)).map(value => value.trim()) : [];
    const nativeLocation = nativeBreakpoint.length === 2 && nativeBreakpoint[0] === 'onCreate'
      ? /^([1-9][0-9]{0,19})-([0-9]+): ([1-9][0-9]*)$/.exec(nativeBreakpoint[1]) : null;
    const nativeStackMatches = !!(nativeTop?.children.length === 2 && nativeLocation &&
      nativeLocation[2] === expected.version && nativeLocation[3] === expected.line &&
      text(nativeTop.children[0]) === '0: onCreate' &&
      text(nativeTop.children[1]) === nativeLocation[1] + '_' + expected.version + ': ' + expected.line);
    const stackObserved = expected.runtime && expected.formalAlarmRuntime ? nativeStackMatches :
      (expected.runtime ? stack.slice(0, 1) : stack).some(stackMatches);
    const variablePanel = expected.runtime ? panel('变量') : document;
    const variableRows = variablePanel ? all('.variable-tree .variable-value', variablePanel) : [];
    const collapsedNodes = variablePanel
      ? shown('.variable-tree .el-tree-node:not(.is-expanded) > .el-tree-node__content .el-tree-node__expand-icon:not(.is-leaf)', variablePanel)
      : [];
    const panelIsOpen = label => Boolean(panel(label)?.classList.contains('is-active'));
    const expand = label => actionPoint(exactly(headers.filter(node =>
      text(node) === label && !node.closest('.el-collapse-item')?.classList.contains('is-active'))));
    points.variables = expand('变量');
    points.breakpointPanel = expand('断点');
    points.stack = expand('堆栈');
    const values = {};
    let stale = false;
    let resultTextLimitExceeded = false;
    let targetMatches = 0;
    let targetVisible = 0;
    let targetHasTitle = false;
    for (const [key, variable] of Object.entries(expected.variables)) {
      const found = variableRows.filter(node => (node.textContent || '').trimStart().startsWith(variable + ':'));
      targetMatches += found.length;
      if (found.length) stale = true;
      const visibleFound = found.filter(visible);
      targetVisible += visibleFound.length;
      const row = exactly(visibleFound);
      if (!expected.readValues || !paused || !row) continue;
      // 原理：只读当前顶部堆栈对应的变量值，历史隐藏行和重复同名行均不能证明本次结果。
      if (expected.runtime && (!runtimeVerified || !breakpointRegistered || !stackObserved || found.length !== 1)) continue;
      const title = row.getAttribute('title');
      if (title) targetHasTitle = true;
      if (expected.formalAlarmRuntime && !title) continue;
      const result = title || text(row).slice(variable.length + 1).trim();
      // 原理：通用调试不截断 resultText；历史正式报警查询沿用既有上限回归契约。
      const unlimited = expected.unlimitedResult && runtimeVerified && key === 'normal' && variable === 'resultText';
      const wide = expected.wideQueryResult && runtimeVerified && key === 'normal' && variable === 'resultText';
      if (unlimited) { if (result.length > 0) values[key] = result; }
      else if (wide && result.length > 65_536) resultTextLimitExceeded = true;
      else if (result.length > 0 && result.length <= (wide ? 65_536 : 6_000)) values[key] = result;
    }
    // 原理：若变量面板已展开但树内父节点（如局部变量组）仍折叠，逐个暴露首个折叠节点的展开箭头。
    if (paused && targetVisible === 0 && collapsedNodes.length > 0) {
      points.expandVariableNode = actionPoint(collapsedNodes[0]);
    }
    const pauseDiag = {
      panelsOpen: { variables: panelIsOpen('变量'), stack: panelIsOpen('堆栈'), breakpointPanel: panelIsOpen('断点') },
      breakpointRowsCount: breakpointRows.length,
      stackRowsCount: stack.length,
      variableRowsCount: variableRows.length,
      collapsedVariableNodes: collapsedNodes.length,
      targetMatches,
      targetVisible,
      targetHasTitle
    };
    const dirty = shown('.monaco-editor-view .tab-un-save');
    const ownDirty = dirty.length === 1 && dirty[0].closest('[role=tab]:is(.is-active,[aria-selected=true])')?.innerText.trim() === 'onCreate';
    // 原理：原生 Stop 后工具栏先回到空闲，方法目录可晚一帧。同源标签只证明可以继续只读等待。
    const stopIdle = !!start && stopControls.length === 0 && continueControls.length === 0 && interrupt.length === 0;
    const stopDirectoryPending = stopIdle && runtimeVerified && text(activeTab) === 'onCreate' && activeMethods.length === 0;
    const stopTransitioning = !runningModel && runtimeVerified && text(activeTab) === 'onCreate' && activeMethods.length === 0;
    return { document: performance.timeOrigin, method, runtimeVerified, methodFromRuntime, stopIdle, stopDirectoryPending, stopTransitioning,
      blocked, dialog, configuration, configSafe, userMissing,
      userReady, nameReady, appFocused, appNeedsClear, spaceReady, selectedSpace, cloudBusiness, fieldSet,
      pickerTree, pickerRoot, pickerRootExpanded, pickerLeaf, dirty: dirty.length, ownDirty,
      ready: !!start && !stop && interrupt.length === 0, running: !!stop && !start, breakpointRegistered,
      breakpoint: marks.length === 1 && !marks[0].classList.contains('disabled') && atLine(marks[0]),
      breakpointCount: Math.max(marks.length, breakpointRows.length), paused, interrupted: interrupt.length > 0,
      stackObserved, stale, points, locators, values, resultTextLimitExceeded, pauseDiag };
  })()`
}

function unwrapFormalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(item => unwrapFormalValue(item))
  if (!value || typeof value !== 'object') return value
  const row = value as Record<string, unknown>
  if (Object.keys(row).length === 1 && row.map && typeof row.map === 'object' && !Array.isArray(row.map))
    return unwrapFormalValue(row.map)
  if (Object.keys(row).length === 1 && Array.isArray(row.elements))
    return unwrapFormalValue(row.elements)
  if (Object.keys(row).length === 2 && row.elementType === '@stringVarMap' && Array.isArray(row.elements))
    return unwrapFormalValue(row.elements)
  return Object.fromEntries(Object.entries(row).map(([key, item]) => [key, unwrapFormalValue(item)]))
}

function normalizeAlarmQueryRows(data: Record<string, unknown> | undefined, detail: boolean) {
  if (!data) return
  const wrapper = object(data.rows)
  // 原理：实站只确认 rows 的 @stringVarMap 双键包装；未知类型和同级额外字段按不匹配保留。
  if (wrapper && Object.keys(wrapper).length === 2 && wrapper.elementType === '@stringVarMap' && Array.isArray(wrapper.elements)) {
    data.rows = wrapper.elements
  }
  if (!detail || !Array.isArray(data.rows) || data.rows.length !== 1) return
  const row = object(data.rows[0])
  if (!row) return
  if (row.measurementvalue === 'void') row.measurementvalue = null
  if (typeof row.exceptions === 'string') {
    const exceptions: unknown = JSON.parse(row.exceptions)
    if (Array.isArray(exceptions)) row.exceptions = exceptions
  }
}

function sanitizePreviewValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(item => sanitizePreviewValue(item))
  if (!value || typeof value !== 'object') return value
  const out: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    out[key] = /pass(word)?|token|secret|cookie|authorization/i.test(key)
      ? '[redacted]' : sanitizePreviewValue(item)
  }
  return out
}

export function sanitizeGenericPreview(raw: string): string | undefined {
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  try {
    const parsed: unknown = JSON.parse(trimmed)
    const unwrapped = unwrapFormalValue(typeof parsed === 'string' ? JSON.parse(parsed) : parsed)
    const sanitized = sanitizePreviewValue(unwrapped)
    return JSON.stringify(sanitized)
  } catch {
    return trimmed.replace(/[\r\n\t]+/g, ' ')
  }
}

function canonicalValue(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonicalValue).join(',') + ']'
  if (value && typeof value === 'object') {
    const row = value as Record<string, unknown>
    return '{' + Object.keys(row).sort().map(key => JSON.stringify(key) + ':' + canonicalValue(row[key])).join(',') + '}'
  }
  return JSON.stringify(value)
}

function normalizeExpectedBooleans(actual: unknown, expected: unknown): unknown {
  if (typeof expected === 'boolean' && (actual === 0 || actual === 1)) return Boolean(actual)
  if (Array.isArray(actual) && Array.isArray(expected) && actual.length === expected.length) {
    return actual.map((item, index) => normalizeExpectedBooleans(item, expected[index]))
  }
  const actualObj = object(actual), expectedObj = object(expected)
  if (actualObj && expectedObj) {
    return Object.fromEntries(Object.entries(actualObj).map(([key, value]) => [
      key, Object.hasOwn(expectedObj, key) ? normalizeExpectedBooleans(value, expectedObj[key]) : value
    ]))
  }
  return actual
}

export function correlateDebugValues(authority: Authority, values: NativeState['values']) {
  if (!values || Object.keys(values).length !== Object.keys(authority.cases).length) return
  if (authority.revision === 'generic-method-v1') {
    try {
      const parsed: unknown = JSON.parse(values.normal ?? '')
      const observation = unwrapFormalValue(typeof parsed === 'string' ? JSON.parse(parsed) : parsed)
      const result = object(observation)
      if (!result) return
      const normalized = object(normalizeExpectedBooleans(result, authority.cases.normal.expected))
      if (!normalized) return
      if (canonicalValue(normalized) !== canonicalValue(authority.cases.normal.expected)) return
      return { normal: normalized }
    } catch { return }
  }
  if (authority.revision === 'plan-seed-v1' || authority.revision === 'au-method-v1') {
    try {
      const parsed: unknown = JSON.parse(values.normal ?? '')
      const observation = unwrapFormalValue(authority.revision === 'au-method-v1' && typeof parsed === 'string' ? JSON.parse(parsed) : parsed)
      if (authority.revision === 'plan-seed-v1') {
        const result = auSeedResult.parse(observation)
        if (new Set(result.ids).size !== 24) return
        return { normal: result }
      }
      const result = z.strictObject({ requestid: z.string(), ok: z.union([z.boolean(), z.literal(0), z.literal(1)]),
        code: z.string(), data: z.record(z.string(), z.unknown()).optional() }).parse(observation)
      const expected = authority.cases.normal.expected
      const { requestid, ok, code } = expected
      if (result.requestid !== requestid || Boolean(result.ok) !== ok || result.code !== code) return
      if (authority.method === 'QueryTestAlarms' && ok) {
        normalizeAlarmQueryRows(result.data, 'detail' in expected && !!expected.detail)
      }
      // 原理：保留安装版旧回执形状，新增逐案校验只匹配已授权请求的结果身份。
      if ('case' in expected && !ok) {
        if (result.data && Object.keys(result.data).length !== 0) return
      } else if ('rowIds' in expected) {
        const rows = result.data?.rows
        if (result.data?.total !== expected.total || result.data.page !== expected.page ||
            result.data.pagesize !== expected.pagesize || !Array.isArray(rows) ||
            canonicalValue(rows.map(row => row?.id)) !== canonicalValue(expected.rowIds)) return
        if (expected.detail) {
          const detail = rows[0]
          if (detail?.measurementvalue !== expected.detail.measurementvalue || detail?.operatorcode !== expected.detail.operatorcode ||
              !Array.isArray(detail?.exceptions) || detail.exceptions.length !== expected.detail.exceptioncount) return
        }
        if (expected.measurementRange) {
          const [minimum, maximum] = expected.measurementRange
          if (rows.some(row => typeof row?.measurementvalue !== 'number' ||
                          row.measurementvalue < minimum || row.measurementvalue > maximum)) return
        }
      } else if ('ids' in expected && 'resolved' in expected) {
        if (!result.data || canonicalValue(result.data) !== canonicalValue({ ids: expected.ids, resolved: expected.resolved })) return
      } else if (ok && (result.data?.total !== 24 || !Array.isArray(result.data?.rows) || result.data.rows.length !== 20)) return
      return { normal: { ...result, ok } }
    } catch { return }
  }
  if (authority.revision === 'record-seed-v1') {
    try {
      const response = seedResult.parse(unwrapFormalValue(JSON.parse(values.normal ?? '')))
      const object = authority.record_object
      const correctObject = 'id' in object
        ? !response.objectCreate && response.objectGuid === object.guid && response.objectId === object.id
        : response.objectCreate?.copyGuid === object.copyGuid && response.objectCreate.name === object.name
      if (response.spacetimeGuid !== authority.sandbox_guid || !correctObject || new Set(response.ids).size !== 13 ||
          canonicalValue(response.rows.map(row => row.recordId).sort()) !== canonicalValue([...response.ids].sort())) return
      const fields = response.rows.map(({ recordId: _, ...row }) => row)
      fields.sort((a, b) => a.orderNo < b.orderNo ? -1 : Number(a.orderNo > b.orderNo))
      if (canonicalValue(fields) !== canonicalValue(authority.seed_rows)) return
      return {normal: response}
    } catch { return }
  }
  if (authority.revision === 'record-v1') {
    const observed: Partial<Record<typeof cases[number], ResultValue>> = {}
    for (const [key, sample] of Object.entries(authority.cases) as [typeof cases[number], z.infer<typeof formalSample>][]) {
      try {
        const result = unwrapFormalValue(JSON.parse(values[key] ?? ''))
        if (!result || typeof result !== 'object' || Array.isArray(result)) return
        const response = result as ResultValue
        if (![true, false, 0, 1].includes(response.ok as boolean)) return
        response.ok = Boolean(response.ok)
        if (canonicalValue(response) !== canonicalValue(sample.expected)) return
        observed[key] = response
      } catch { return }
    }
    return observed
  }
  const observed: Partial<Record<typeof cases[number], ResultValue>> = {}
  for (const [name, expected] of Object.entries(authority.cases) as [typeof cases[number], z.infer<typeof sample>][]) {
    try {
      const outer = JSON.parse(values[name] ?? '')
      const result = outer.map
      if (!result || typeof result !== 'object' || Array.isArray(result) ||
          result.requestid !== expected.request.requestid || result.operation !== expected.request.operation ||
          result.dataset !== authority.dataset || result.revision !== authority.revision ||
          ![true, false, 0, 1].includes(result.ok) || Object.keys(result).length !== 6 ||
          !(result.ok ? result.data : result.error)?.map) return
      observed[name] = result
    } catch { return }
  }
  return observed
}

type Wire = Record<string, any>
const object = (value: unknown): Wire | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Wire : undefined

function wireField(input: unknown, key: string) {
  const root = object(input)
  const dictionary = object(root?.stringDictionaryValue) ?? root
  if (!Array.isArray(dictionary?.keyValueList)) return undefined
  const keys = dictionary.keyValueList.filter((entry: unknown) => object(entry)?.key === key)
  return keys.length === 1 ? object(keys[0]?.value) : undefined
}

function debugDataType(packet: Wire | undefined) {
  const headerType = packet?.header?.dataType
  const parameterType = wireField(packet?.data?.param, 'type')?.int32Value
  if (headerType !== undefined && parameterType !== undefined && headerType !== parameterType) return
  return headerType ?? parameterType
}

export function debugCreateTask(payload: unknown, authority: Pick<Authority, 'calculation_guid' | 'worker_version' | 'sandbox_guid'>) {
  const root = object(payload), input = root?.data?.input
  if (debugDataType(root) !== 21010 || root?.header?.serviceType !== 21 ||
      wireField(input, 'mode')?.int32Value !== 1 || wireField(input, 'spaceTimeGUID')?.stringValue !== authority.sandbox_guid) return
  const model = wireField(input, 'modelGUIDs')?.stringArrayValue?.stringArray
  const versionField = wireField(input, 'versions')
  const version = versionField?.int32ArrayValue?.int32Array ?? versionField?.uint64ArrayValue?.uint64Array ??
    versionField?.stringArrayValue?.stringArray
  const task = wireField(input, 'taskGUID')?.stringValue
  if (!Array.isArray(model) || model.length !== 1 || model[0] !== authority.calculation_guid ||
      !Array.isArray(version) || version.length !== 1 || String(version[0]) !== authority.worker_version) return
  return typeof task === 'string' && z.uuid().safeParse(task).success ? task : undefined
}

export function debugDeleteMatches(payload: unknown, task: string) {
  const root = object(payload)
  return root?.header?.dataType === 21010 && root?.header?.serviceType === 21 &&
    wireField(root.data?.input, 'mode')?.int32Value === 1 && wireField(root.data?.input, 'taskGUID')?.stringValue === task
}

export function debugDeleteAccepted(payload: unknown) {
  const root = object(payload)
  const output = root?.data?.output
  const codes = wireField(output, 'errorcodes')?.int32ArrayValue?.int32Array ?? root?.data?.errorcodes
  return wireField(output, 'ret')?.int32Value === 0 &&
    Array.isArray(codes) && codes.length === 1 && codes[0] === 0
}

export function namedDebugStart(frame: SocketFrameObservation, authority: Pick<Authority,
  'calculation_guid' | 'worker_version' | 'sandbox_guid' | 'app_instance'>) {
  if (!frame.sent) return
  try {
    const bytes = frame.opcode === 1 ? frame.payload : frame.opcode === 2
      ? inflateSync(Buffer.from(frame.payload, 'base64'), { maxOutputLength: 524_288 }).toString('utf8') : undefined
    if (!bytes) return
    const native = object(JSON.parse(bytes)), header = native?.header, input = native?.data?.input
    const version = wireField(input, 'Version')
    const task = wireField(input, 'taskGUID')?.stringValue
    if (header?.commandID !== 769 || header?.serviceType !== 21 || header?.dataType !== 21010 ||
        wireField(input, 'name')?.stringValue !== authority.app_instance ||
        wireField(input, 'Modelguid')?.stringValue !== authority.calculation_guid ||
        String(version?.int32Value ?? version?.uint64Value ?? version?.stringValue) !== authority.worker_version ||
        wireField(input, 'spaceTimeGUID')?.stringValue !== authority.sandbox_guid || wireField(input, 'mode')?.int32Value !== 1) return
    return typeof task === 'string' && z.uuid().safeParse(task).success ? task : undefined
  } catch { return }
}

async function sameFrameCreatedTasks(page: Page, diagnostics: Diagnostics, origin: string, authority: Authority, cursor: number) {
  const snapshot = diagnostics.query(cursor, 1200, page.id)
  if (snapshot.truncated || snapshot.events.length >= 1200) return []
  const requests = snapshot.events.filter(event => event.kind === 'request' && event.frame_id === authority.frame_id &&
    event.method === 'POST' && event.request_id && event.url === origin + '/api/v1/Create')
  if (requests.length > 16) return []
  return (await Promise.all(requests.map(async request =>
    debugCreateTask(await page.originalRequestJson(request.request_id!, authority.frame_id), authority))))
    .filter((task): task is string => task !== undefined)
}

function alarmQueryRequest(request: unknown, task: string) {
  const root = object(request), head = object(root?.header), input = root?.data?.input
  const mode = wireField(input, 'mode')?.int32Value
  if (head?.commandID !== 516 || head.serviceType !== 21 || debugDataType(root) !== 21010 ||
      wireField(input, 'taskGUID')?.stringValue !== task || !Number.isSafeInteger(head.requestID) || head.requestID <= 0) return
  // 厂商归档为断点 1/queryMode 1、变量 4、栈 6；现行专项技能另记录变量 5、栈 7。
  const kind = mode === 1 && wireField(input, 'queryMode')?.int32Value === 1 ? 'breakpoints' :
    mode === 4 || mode === 5 ? 'variables' : mode === 6 || mode === 7 ? 'callframes' : undefined
  return kind && { kind, mode: mode as number, requestId: head.requestID as number }
}

function alarmQueryReply(query: NonNullable<ReturnType<typeof alarmQueryRequest>>, response: unknown) {
  const root = object(response), header = object(root?.header), output = root?.data?.output
  const codes = wireField(output, 'errorcodes')?.int32ArrayValue?.int32Array
  if (header?.requestID !== query.requestId || header.commandID !== 516 || header.serviceType !== 21 ||
      header.packetType !== 2 || wireField(output, 'ret')?.int32Value !== 0 ||
      !Array.isArray(codes) || codes.length !== 1 || codes[0] !== 0) return
  const rows = wireField(output, query.kind)?.stringDictionaryArrayValue?.keyValueList
  return Array.isArray(rows) ? rows : undefined
}

function alarmPauseScope(row: unknown, authority: Authority) {
  return wireField(row, 'functionname')?.stringValue === 'onCreate' &&
    wireField(row, 'lineno')?.int32Value === authority.pause_line &&
    wireField(row, 'modelguidversion')?.stringValue === authority.calculation_guid + '_' + authority.worker_version
}

function alarmVariable(rows: unknown[], authority: Authority, diag?: NativeQueryDiag) {
  const matches = rows.filter(row => wireField(row, 'variablename')?.stringValue === 'resultText')
  if (diag) {
    diag.variableRowCount = rows.length
    diag.variableMatchCount = matches.length
  }
  if (matches.length !== 1) {
    if (diag) diag.variableRejectReason = matches.length === 0 ? 'not_found' : 'multiple'
    return
  }
  const row = matches[0]
  if (!alarmPauseScope(row, authority)) {
    if (diag) diag.variableRejectReason = 'scope_mismatch'
    return
  }
  if (wireField(row, 'dtname')?.stringValue !== 'string') {
    if (diag) diag.variableRejectReason = 'type_mismatch'
    return
  }
  const value = wireField(row, 'value')?.stringValue
  if (typeof value !== 'string' || !value.length) {
    if (diag) diag.variableRejectReason = 'empty_value'
    return
  }
  if (diag) diag.stage = 'ok'
  if (authority.revision !== 'generic-method-v1' && value.length > (readsFormalQueryResult(authority) ? 65_536 : 6_000)) {
    return { limitExceeded: true as const }
  }
  return { value }
}

export function correlateNativeAlarmVariable(request: unknown, response: unknown, task: string, authority: Authority) {
  if (!isNativeMethodDebug(authority) || authority.cases.normal.variable !== 'resultText') return
  const query = alarmQueryRequest(request, task)
  const rows = query?.kind === 'variables' ? alarmQueryReply(query, response) : undefined
  return rows && alarmVariable(rows, authority)
}

async function readNativeAlarmVariable(page: Page, diagnostics: Diagnostics, origin: string, authority: Authority, cursor: number,
  diag?: NativeQueryDiag) {
  if (!isNativeMethodDebug(authority) || authority.cases.normal.variable !== 'resultText') return
  const tasks = await sameFrameCreatedTasks(page, diagnostics, origin, authority, cursor)
  const snapshot = diagnostics.query(cursor, 1200, page.id)
  const task = tasks[0], endpoint = origin + '/api/v1/Query'
  if (diag) { diag.stage = 'tasks'; diag.taskCount = tasks.length }
  if (tasks.length !== 1 || !task) return
  if (snapshot.truncated || snapshot.events.length >= 1200) {
    if (diag) diag.stage = 'snapshot'
    return
  }
  const starts = snapshot.events.filter(event => event.kind === 'request' && event.frame_id === authority.frame_id &&
    event.method === 'POST' && event.url === endpoint && event.request_id)
  if (diag) { diag.stage = 'starts'; diag.queryCount = starts.length }
  if (starts.length < 3 || (authority.revision !== 'generic-method-v1' && starts.length > 64)) return
  const candidates = await Promise.all(starts.map(async event => ({
    event, query: alarmQueryRequest(await page.originalRequestJson(event.request_id!, authority.frame_id), task)
  })))
  const kinds = ['breakpoints', 'variables', 'callframes'] as const
  if (diag) {
    diag.stage = 'replies'
    diag.replyKinds = {
      breakpoints: candidates.filter(item => item.query?.kind === 'breakpoints').length,
      variables: candidates.filter(item => item.query?.kind === 'variables').length,
      callframes: candidates.filter(item => item.query?.kind === 'callframes').length
    }
  }
  const accepted = await Promise.all(kinds.map(async kind => {
    const matches = candidates.filter(item => item.query?.kind === kind)
    if (!matches.length) return
    for (const { event, query } of [...matches].reverse()) {
      const id = event.request_id!
      const responses = snapshot.events.filter(item => item.kind === 'response' && item.request_id === id)
      const endings = snapshot.events.filter(item => (item.kind === 'finished' || item.kind === 'failed') && item.request_id === id)
      if (!query || responses.length !== 1 || endings.length !== 1 || endings[0].kind !== 'finished' ||
          responses[0].frame_id !== authority.frame_id || responses[0].url !== endpoint || responses[0].status !== 200 ||
          !(event.seq < responses[0].seq && responses[0].seq < endings[0].seq)) continue
      const body = await page.responseBody(id, authority.revision === 'generic-method-v1' ? Number.MAX_SAFE_INTEGER : (kind === 'variables' ? 131_072 : 24_000))
      if (body.status !== 'available' || body.encoding !== 'utf8' || body.truncated ||
          !page.requestBelongsToDocument(id, authority.frame_id)) continue
      try {
        const rows = alarmQueryReply(query, JSON.parse(body.body ?? ''))
        if (rows) return { query, rows }
      } catch { /* 忽略损坏响应，继续检查同任务早期完成回执。 */ }
    }
  }))
  const [breakpoints, variables, stack] = accepted
  if (diag) diag.acceptedKinds = kinds.filter((_, index) => Boolean(accepted[index]))
  if (!breakpoints || !variables || !stack) return
  if (stack.query.mode !== variables.query.mode + 2 ||
      new Set(accepted.map(reply => reply?.query.requestId)).size !== 3) {
    if (diag) { diag.stage = 'scope'; diag.scopeRejectReason = 'mode_or_request_id_mismatch' }
    return
  }
  const enabled = breakpoints.rows.filter(row => wireField(row, 'isenable')?.boolValue === true)
  const top = stack.rows.filter(row => wireField(row, 'index')?.int32Value === 0)
  if (enabled.length !== 1 || top.length !== 1 || top[0] !== stack.rows[0] ||
      !alarmPauseScope(enabled[0], authority) || !alarmPauseScope(top[0], authority)) {
    if (diag) {
      diag.stage = 'scope'
      diag.scopeRejectReason = enabled.length !== 1 ? 'enabled_bp'
        : (top.length !== 1 || top[0] !== stack.rows[0]) ? 'top_frame'
          : !alarmPauseScope(enabled[0], authority) ? 'bp_scope' : 'stack_scope'
    }
    return
  }
  if (diag) diag.stage = 'variable'
  // 原理：同原任务三个原生回执共同证明作用域，只投影授权的 resultText。
  return alarmVariable(variables.rows, authority, diag)
}

async function matchNativeStop(page: Page, diagnostics: Diagnostics, origin: string, authority: Authority,
  startCursor: number, stopCursor: number) {
  const events = (cursor: number) => diagnostics.query(cursor, 1200, page.id)
  const requests = (observed: ReturnType<typeof events>, action: string) => observed.events.filter(event =>
    event.kind === 'request' && event.frame_id === authority.frame_id && event.method === 'POST' && event.request_id &&
    event.url === origin + '/api/v1/' + action)
  const tasks = await sameFrameCreatedTasks(page, diagnostics, origin, authority, startCursor)
  if (tasks.length !== 1) return false
  // 原理：保留此前 UI 8 秒加网络 4 秒的总上限，两个观察并行。R13 原生 Stop 本身用了 6.055 秒。
  const deadline = Date.now() + 12_000
  do {
    const observed = events(stopCursor)
    if (observed.truncated || observed.events.length >= 1200) return false
    const matches = requests(observed, 'Delete').filter(request => debugDeleteMatches(page.requestJson(request.request_id!), tasks[0]!))
    if (matches.length > 1) return false
    const sent = matches[0]
    const request = sent?.request_id
    if (request) {
      const responses = observed.events.filter(event => event.kind === 'response' && event.request_id === request)
      const endings = observed.events.filter(event => ['finished', 'failed'].includes(event.kind) && event.request_id === request)
      if (!page.requestBelongsToDocument(request, authority.frame_id) || responses.length > 1 || endings.length > 1 ||
          endings[0]?.kind === 'failed') return false
      const response = responses[0], finished = endings[0]
      if (response && (response.status !== 200 || response.frame_id !== authority.frame_id ||
          response.url !== sent.url || response.seq <= sent.seq)) return false
      if (response && finished) {
        if (response.seq >= finished.seq) return false
        const body = await page.responseBody(request, 24_000)
        if (body.status !== 'available' || body.truncated || body.encoding !== 'utf8' ||
            !page.requestBelongsToDocument(request, authority.frame_id)) return false
        try { return debugDeleteAccepted(JSON.parse(body.body ?? '')) }
        catch { return false }
      }
    }
    await delay(125)
  } while (Date.now() < deadline)
  return false
}

export async function withNativeAccessPrivacy<T>(page: Pick<Page, 'ensureInputSurface' | 'privateObservation'>,
  origin: string, run: (journal: Diagnostics) => Promise<T>) {
  // 私密观察禁止截图。从尚未打开访问子窗的调试配置预热输入面，进入私密区后仍使用原生逐次命中。
  await page.ensureInputSurface()
  return page.privateObservation(origin, [], run)
}

export async function runWorkOrderDebug(page: Page, diagnostics: Diagnostics, origin: string, authority: Authority, credentials: Credentials,
  consume: () => Promise<Authority>, jointWindow?: (action: 'window-open' | 'window-state') =>
    Promise<{ expires_at: number; window: string }>, execution: DebugExecution = 'run') {
  const { frame_id: frame, source_sha256: source } = authority
  const method = debugMethod(authority)
  const formalAccess = 'sandbox_project_repository_guid' in authority && Boolean(authority.sandbox_project_repository_guid) ||
    authority.revision === 'generic-method-v1'
  if (execution !== 'run' && authority.revision !== 'plan-seed-v1') throw blocked('prepared_configuration_scope_mismatch')
  const marker = 'method' in authority ? 'pauseMarker=(int32)1;' : 'observationBoundary = 1;'
  const [username, password] = credentials
  const sourceAuthority: EditorAuthority = {
    engine: 'monaco', object_id: 'onCreate', calculation_guid: authority.calculation_guid,
    worker_version: authority.worker_version, operation: 'read-undo-no-save',
    baseline_sha256: source, baseline_bytes: authority.source_bytes
  }
  const queryAuthority: EditorAuthority = {
    ...sourceAuthority, worker_version: authority.worker_version, object_id: method, operation: 'read-business-method',
    baseline_sha256: null, baseline_bytes: null
  }
  const stamp = page.observationStamp()
  const inspect = () => inspectEditor(page, origin, { frame_id: frame }, sourceAuthority)
  const inspectQuery = async () => {
    const current = await inspectEditor(page, origin, { frame_id: frame }, queryAuthority)
    if (current.sha256 !== authority.method_sha256) throw blocked('compiled_method_changed')
    return current
  }
  let document: number
  let runtimeModel: RuntimeModel | undefined
  let privateForm = false
  let privateAccessJournal: Diagnostics | undefined
  let verifiedPickerTransition = false
  const rootRevision = page.rootNavigationRevision
  const state = async (values = false, write?: { field: Field; password?: string }, dismiss = false, settlingStop = false) => {
    if (page.state().site_notice?.blocking || page.rootNavigationRevision !== rootRevision) throw blocked('document_changed')
    if (!privateForm) {
      const current = page.observationStamp()
      if (page.dialog() || !current.ready || current.navigation !== stamp.navigation || current.url !== stamp.url) {
        throw blocked('document_changed')
      }
    }
    const result = await page.evaluateInFrame<NativeState | null>(frame,
      nativeDebugProbe(origin, authority, username, values, write, verifiedPickerTransition, runtimeModel))
    if (!result || document !== undefined && result.document !== document) throw blocked('native_document_unverified')
    if (runtimeModel) {
      const current = page.observationStamp()
      if (!current.ready || current.navigation !== stamp.navigation || current.url !== stamp.url ||
          page.rootNavigationRevision !== rootRevision || page.dialog() ||
          monacoDocument(page.id, frame, result.document) !== runtimeModel.document) throw blocked('document_changed')
      if (!result.runtimeVerified) throw blocked('runtime_sample_source_changed')
    }
    const directoryPending = settlingStop && runtimeModel && result.method === '' &&
      (result.stopDirectoryPending || result.stopTransitioning) && !result.dialog
    if (!['onCreate', method].includes(result.method) && !directoryPending) throw blocked('native_method_unverified')
    if (result.blocked && !(dismiss && result.dialog)) throw blocked('native_modal_or_notice')
    document = result.document
    return result
  }
  const click = async (control: Control, matches: (state: NativeState) => boolean, onDispatch?: () => void) => {
    const dismiss = control === 'cancel'
    const code = control.replace(/[A-Z]/g, letter => '_' + letter.toLowerCase())
    const reveal = !formalAccess ? undefined
      : control === 'openAccess' ? { field: 'reveal-access' as const }
      : (control === 'project' || control === 'space') ? { field: 'reveal-space-node' as const }
      : undefined
    let step = 'native_state'
    try {
      // 只在同一已验配置弹窗等待动态布局。访问窗的确认和取消也可能随校验信息重排。
      // 探查不含点击，首次派发后不会回到循环。
      const waitForConfigGeometry = formalAccess &&
        ['config', 'appName', 'openAccess', 'openSpace', 'confirm', 'cancel', 'local', 'business', 'project', 'space'].includes(control)
      const waitForPanelGeometry = ['variables', 'stack', 'breakpointPanel', 'expandVariableNode'].includes(control)
      const waitForGeometry = waitForConfigGeometry || waitForPanelGeometry
      const deadline = Date.now() + (waitForGeometry ? 1_500 : 0)
      const controlIdentity = (current: NativeState) => {
        const locator = current.locators[control]
        return locator ? page.visibleFrameNodeIdentity(frame, locator, privateAccessJournal) : Promise.resolve(null)
      }
      for (;;) {
        step = 'native_state'
        const checked = await state(false, reveal, dismiss)
        const point = checked.points[control]
        if (!matches(checked)) throw blocked(code + (formalAccess ? '_state_unavailable' : '_unavailable'))
        if (point) {
          step = 'node_identity'
          const identity = waitForConfigGeometry ? await controlIdentity(checked) : null
          const initialOwner = waitForGeometry ? null : await page.frameOwnerHit(frame, origin, point)
          step = 'native_recheck'
          const final = await state(false, undefined, dismiss)
          const finalPoint = final.points[control]
          if (final.dialog !== checked.dialog || !matches(final)) throw blocked(code + '_target_changed')
          const stable = !waitForConfigGeometry || identity !== null && identity === await controlIdentity(final)
          if (stable && finalPoint && finalPoint.x === point.x && finalPoint.y === point.y) {
            step = 'frame_hit'
            const owner = initialOwner ?? await page.frameOwnerHit(frame, origin, finalPoint)
            if (!owner.point) {
              if (waitForPanelGeometry && Date.now() < deadline) {
                await delay(90)
                continue
              }
              throw blocked(code + (formalAccess ? '_frame_owner_unverified' : '_target_changed'))
            }
            onDispatch?.()
            step = 'dispatch'
            await page.point(owner.point.x, owner.point.y, control === 'gutter')
            return
          }
        }
        if (!waitForGeometry || Date.now() >= deadline) {
          throw blocked(code + (point ? '_target_changed' : formalAccess ? '_unhittable' : '_unavailable'))
        }
        await delay(90)
      }
    } catch (error) {
      // 访问子窗只报告失败层，不把原生异常中的页面或账户信息写入回执。
      if (control === 'openAccess' && !(error instanceof SlotError)) throw blocked('access_' + step + '_unavailable')
      throw error
    }
  }
  const wait = async (ms: number, matches: (current: NativeState) => boolean, observe = state) => {
    const expires = Date.now() + ms
    for (;;) {
      const current = await observe()
      if (matches(current)) return current
      if (Date.now() >= expires) throw blocked('observation_timeout')
      await delay(100)
    }
  }
  const waitPicker = async (matches: (current: NativeState) => boolean) => {
    try {
      return await wait(3_500, matches, () => state(false, { field: 'reveal-space-node' }))
    } catch (error) {
      if (!('sandbox_project_repository_guid' in authority) ||
          !(error instanceof SlotError) || error.code !== 'backend_debug_observation_timeout') throw error
      // 只返回阶段码，保留真实窗口、根节点或命中失败的分界，不返回表单内容。
      const current = await state()
      if (current.dialog !== 'space') throw blocked('picker_dialog_' + (current.dialog ?? 'missing'))
      if (!current.pickerTree) throw blocked('picker_tree_missing')
      if (!current.pickerRoot) throw blocked('picker_exact_root_missing')
      if (!current.pickerRootExpanded) throw blocked('picker_root_arrow_unhittable')
      if (!current.pickerLeaf) throw blocked('picker_exact_leaf_missing')
      throw blocked('picker_leaf_label_unhittable')
    }
  }
  const idle = (current: NativeState) => current.ready && !current.dialog
  const onCreate = (current: NativeState) => current.method === 'onCreate'
  const opened = (current: NativeState) => current.dialog === 'config' && current.configSafe
  const initial = await state()
  if (!idle(initial) || initial.dirty !== 0 || initial.stale) throw blocked('idle_editor_required')
  if (method !== 'onCreate' && initial.method === 'onCreate') {
    await click('query', current => idle(current) && onCreate(current) && current.dirty === 0)
    await wait(2_500, current => current.method === method)
  }
  // 种数编译的目标本身就是 onCreate，保留同一活动编辑器。
  const queryBaseline = method === 'onCreate' ? null : await inspectQuery()
  if (method !== 'onCreate') {
    await click('create', current => idle(current) && current.method === method && current.dirty === 0)
    await wait(2_500, onCreate)
  }
  const baseline = await inspect()
  if (baseline.sha256 !== source || baseline.utf8_bytes !== authority.source_bytes) throw blocked('sample_source_changed')
  const unchanged = async () => {
    const model = await inspect()
    return model.document === baseline.document && model.model_identity === baseline.model_identity &&
      model.revision === baseline.revision && model.sha256 === source
  }
  const reveal = async () => {
    if (!await unchanged()) throw blocked('sample_source_changed')
    const shown = await page.evaluateInFrame<boolean>(frame, `(async () => {
      const registry = await (${monacoRegistrySource})(true);
      if (!registry.map) return false;
      const matches = [...registry.map.keys()].filter(editor => {
        const node = editor.getDomNode?.(), model = editor.getModel?.();
        return node?.checkVisibility({visibilityProperty:true,opacityProperty:true}) &&
          'monaco:' + model?.id + ':' + model?.uri?.toString() === ${JSON.stringify(baseline.model_identity)} &&
          model?.getVersionId() === ${JSON.stringify(baseline.revision)};
      });
      if (matches.length !== 1 ||
          matches[0].getModel().getLineContent(${authority.pause_line}).trim() !== ${JSON.stringify(marker)}) return false;
      matches[0].revealLineInCenterIfOutsideViewport(${authority.pause_line});
      return true;
    })()`)
    if (!shown) throw blocked('breakpoint_line_unverified')
    await wait(2_500, current => !!current.points.gutter)
  }
  let claimAttempted = false, claimed = false
  const claim = async () => {
    claimAttempted = true
    const original = await consume()
    if (JSON.stringify(original) !== JSON.stringify(authority)) throw blocked('authority_changed')
    claimed = true
  }
  if (execution === 'run') await claim()
  let start = false, stop = false, restored = false, ownBreakpoint = false, paused: number | null = null
  let observations: ReturnType<typeof correlateDebugValues>
  let phase = 'configuration'
  let currentStep = 'open-config'
  const failures: { step: string; code: string; actual_preview?: string }[] = []
  let genericPreview: string | undefined
  const failure = (step: string, error: unknown) => {
    const code = error instanceof SlotError && /^[a-z][a-z0-9_]{1,100}$/.test(error.code) ? error.code : 'native_state_unavailable'
    if (!failures.some(item => item.step === step)) {
      const preview = authority.revision === 'generic-method-v1' && step === 'observe-pause' ? genericPreview : undefined
      failures.push(preview ? { step, code, actual_preview: preview } : { step, code })
    }
  }
  let startCursor = 0, stopCursor = 0, nativeStopConfirmed = false
  let jointWindowEntered = false, configurationReady = false
  const namedTasks: string[] = []
  let detach: (() => void) | undefined
  try {
    await click('config', current => idle(current) && onCreate(current) && current.dirty === 0)
    currentStep = 'read-config'
    let config = await wait(2_500, opened)
    if (!config.configuration) {
      if (execution === 'run-prepared') throw blocked('prepared_configuration_required')
      currentStep = 'set-app-name'
      if (!config.nameReady) {
        if (formalAccess) {
          // 经实站实证的原生输入与 Tab 路径先让业务表单完成失焦，避免直接写值后读取过渡态。
          if (config.appNeedsClear) {
            if (!(await state(false, { field: 'clear-app' })).fieldSet) throw blocked('app_name_unavailable')
            config = await wait(2_500, current => opened(current) && !current.appNeedsClear && !current.nameReady)
          }
          await click('appName', current => opened(current) && !current.nameReady)
          await wait(2_500, current => opened(current) && current.appFocused && !current.nameReady)
          await page.type(authority.app_instance)
          await wait(2_500, current => opened(current) && current.appFocused && current.nameReady)
          await page.key('Tab')
          config = await wait(2_500, current => opened(current) && current.nameReady && !current.appFocused)
        } else if (!(await state(false, { field: 'app' })).fieldSet) {
          throw blocked('app_name_unavailable')
        }
      }
      if (config.userMissing) {
        currentStep = 'prepare-access-input-surface'
        await withNativeAccessPrivacy(page, origin, async journal => {
          privateForm = true
          privateAccessJournal = journal
          try {
            currentStep = 'open-access'
            await click('openAccess', current => opened(current) && current.userMissing && (!formalAccess || current.nameReady))
            currentStep = 'read-access-tabs'
            const access = await wait(2_500, current => current.dialog === 'access' && current.configSafe)
            if (!access.cloudBusiness && access.points.local) {
              currentStep = 'select-local-cloud'
              await click('local', current => current.dialog === 'access' && !current.cloudBusiness)
            }
            if (!(await state()).cloudBusiness) {
              currentStep = 'select-business-tab'
              await click('business', current => current.dialog === 'access' && !current.cloudBusiness)
            }
            currentStep = 'fill-business-account'
            if (!(await state(false, { field: 'credentials', password })).fieldSet) throw blocked('business_fields_unavailable')
            currentStep = 'confirm-business-account'
            await click('confirm', current => current.dialog === 'access' && current.cloudBusiness)
            currentStep = 'read-business-account'
            config = await wait(2_500, current => opened(current) && current.userReady)
          } catch (error) {
            failure(currentStep, error)
            throw error
          } finally {
            try {
              if ((await state(false, undefined, true)).dialog === 'access') await click('cancel', native => native.dialog === 'access')
            } finally {
              privateAccessJournal = undefined
              privateForm = false
            }
          }
        })
      }
      // 最后选时空，避免设置用户或实例名时触发表单监听并清空选择。
      if (!(await state()).spaceReady) {
        currentStep = 'open-spacetime-picker'
        await click('openSpace', current => opened(current) && current.nameReady && current.userReady,
          () => { verifiedPickerTransition = true })
        currentStep = 'read-spacetime-tree'
        const tree = await waitPicker(current => current.dialog === 'space' && !!(current.points.project || current.points.space))
        if (!tree.points.space) {
          currentStep = 'expand-test-project'
          await click('project', current => current.dialog === 'space' && !current.selectedSpace)
          await waitPicker(current => current.dialog === 'space' && !!current.points.space)
        }
        currentStep = 'select-test-spacetime'
        await click('space', current => current.dialog === 'space')
        await wait(2_500, current => current.dialog === 'space' && current.selectedSpace)
        currentStep = 'confirm-test-spacetime'
        await click('confirm', current => current.dialog === 'space' && current.selectedSpace)
        verifiedPickerTransition = false
        await wait(2_500, current => opened(current) && current.spaceReady)
      }
      currentStep = 'confirm-config'
      await click('confirm', current => opened(current) && current.userReady && current.nameReady && current.spaceReady)
    } else {
      await click('cancel', current => opened(current) && current.configuration)
    }
    currentStep = 'cold-read-config'
    await wait(2_500, idle)
    await click('config', idle)
    await wait(2_500, current => opened(current) && current.configuration)
    await click('cancel', current => opened(current) && current.configuration)
    await wait(2_500, idle)
    configurationReady = true

    if (execution !== 'prepare') {
      if (execution === 'run-prepared') {
        currentStep = 'claim-prepared-ticket'
        if (!await unchanged()) throw blocked('sample_source_changed')
        await claim()
      }
      phase = 'breakpoint'
      currentStep = 'prepare-breakpoint'
      await reveal()
      const breakpoint = await state()
      if (!breakpoint.breakpoint && breakpoint.breakpointCount === 0) {
        await click('gutter', current => idle(current) && !current.breakpoint && current.breakpointCount === 0,
          () => { ownBreakpoint = true })
        await wait(2_500, current => current.breakpoint)
      }
      if (!await unchanged()) throw blocked('sample_source_changed')
      const revision = baseline.revision
      if (formalAccess && (!baseline.document || typeof revision !== 'number')) throw blocked('runtime_model_unverified')
      phase = 'run'
      currentStep = 'click-start'
      if (authority.joint) {
        detach = page.observeSocketFrames(frame => {
          const task = start && namedDebugStart(frame, authority)
          if (task) namedTasks.push(task)
        })
      }
      await click('start', current => idle(current) && current.breakpoint && !current.stale &&
        (!current.dirty || ownBreakpoint && current.ownDirty), () => {
        start = true
        startCursor = diagnostics.cursor
        if (formalAccess && baseline.document && typeof revision === 'number') {
          runtimeModel = { document: baseline.document, identity: baseline.model_identity, revision, marker }
        }
      })
      currentStep = 'observe-pause'
      const deadline = Date.now() + 55_000
      const openedPanels = new Set<Control>()
      const nativeAlarm = isNativeMethodDebug(authority)
      const ownedPause = (current: NativeState) => current.paused && current.breakpoint &&
        current.runtimeVerified === true && current.breakpointCount === 1 && current.method === 'onCreate'
      let firstPauseAt: number | undefined
      let lastNativeCursor = -1
      let queryValueSeen = false
      let lastDomValue: string | undefined
      let stableDomCount = 0
      let variableExpansions = 0
      let lastPauseState: NativeState | undefined
      let lastNativeDiag: NativeQueryDiag | undefined
      while (Date.now() < deadline) {
        const current = await state(!nativeAlarm)
        lastPauseState = current
        if (current.paused && current.breakpoint) {
          paused = authority.pause_line
          firstPauseAt ??= Date.now()
          // 原理：同一 Monaco 的真实暂停和唯一红点是入口，独立栈/断点 ACK 可补齐尚无 DOM 面板的证据。
          if (nativeAlarm && ownedPause(current) && lastNativeCursor !== diagnostics.cursor) {
            lastNativeCursor = diagnostics.cursor
            const nativeDiag: NativeQueryDiag = { stage: 'tasks', taskCount: 0 }
            const native = await readNativeAlarmVariable(page, diagnostics, origin, authority, startCursor, nativeDiag)
            lastNativeDiag = nativeDiag
            if (native && ownedPause(await state())) {
              if (native.limitExceeded) throw blocked('result_text_limit_exceeded')
              queryValueSeen ||= readsFormalQueryResult(authority)
              observations = correlateDebugValues(authority, { normal: native.value })
              if (observations) break
              if (authority.revision === 'generic-method-v1') genericPreview = sanitizeGenericPreview(native.value)
              if (readsFormalQueryResult(authority)) throw blocked('result_text_unverified')
            }
          }
          if (nativeAlarm && Date.now() < firstPauseAt + 2_000) {
            await delay(200)
            continue
          }
          for (const control of ['variables', 'stack', 'breakpointPanel'] as const) {
            if (!openedPanels.has(control) && current.points[control]) {
              await click(control, native => native.paused && native.breakpoint)
              openedPanels.add(control)
            }
          }
          if (current.points.expandVariableNode) {
            variableExpansions++
            try {
              await click('expandVariableNode', native => native.paused && native.breakpoint)
            } catch (error) {
              if (!(error instanceof SlotError) || !['backend_debug_expand_variable_node_unavailable',
                'backend_debug_expand_variable_node_unhittable', 'backend_debug_expand_variable_node_target_changed'].includes(error.code)) {
                throw error
              }
            }
            await delay(200)
            continue
          }
          if (current.stackObserved && current.breakpointRegistered) {
            const observed = nativeAlarm ? await state(true) : current
            lastPauseState = observed
            if (observed.paused && observed.breakpoint && observed.breakpointRegistered && observed.stackObserved) {
              if (observed.resultTextLimitExceeded) throw blocked('result_text_limit_exceeded')
              const domNormal = observed.values?.normal
              queryValueSeen ||= readsFormalQueryResult(authority) && Boolean(domNormal)
              observations = correlateDebugValues(authority, observed.values)
              if (observations) break
              if (authority.revision === 'generic-method-v1' && domNormal) {
                genericPreview = sanitizeGenericPreview(domNormal)
                stableDomCount = domNormal === lastDomValue ? stableDomCount + 1 : 1
                lastDomValue = domNormal
                // 原理：通用非生产调试在唯一暂停帧连续两次读到相同非空 resultText 且仍不匹配时立即快反，避免空等超时。
                if (stableDomCount >= 2) throw blocked('result_text_unverified')
              }
            }
          }
        }
        await delay(200)
      }
      if (queryValueSeen && !observations) throw blocked('result_text_unverified')
      if (!observations && authority.revision === 'generic-method-v1') {
        const timeoutCode = paused === null ? 'pause_not_reached' : 'pause_observation_timeout'
        const pauseSummary = {
          reason: timeoutCode,
          paused: paused !== null,
          runtime_verified: lastPauseState?.runtimeVerified ?? false,
          breakpoint_registered: lastPauseState?.breakpointRegistered ?? false,
          stack_observed: lastPauseState?.stackObserved ?? false,
          breakpoint_count: lastPauseState?.breakpointCount ?? 0,
          dom: lastPauseState?.pauseDiag ?? null,
          variable_expansions: variableExpansions,
          native_query: lastNativeDiag ?? null,
          last_preview: genericPreview ?? null
        }
        genericPreview = sanitizeGenericPreview(JSON.stringify(pauseSummary))
        failure('observe-pause', blocked(timeoutCode))
      }
      if (authority.joint && observations && jointWindow) {
        phase = 'joint'
        currentStep = 'open-joint-window'
        const created = await sameFrameCreatedTasks(page, diagnostics, origin, authority, startCursor)
        if (created.length !== 1 || namedTasks.length !== 1 || created[0] !== namedTasks[0]) {
          throw blocked('joint_native_launch_unverified')
        }
        await click('continue', current => current.paused && current.stackObserved && current.breakpointRegistered)
        await wait(3_500, current => current.running && !current.interrupted)
        const window = await jointWindow('window-open')
        const stopAt = Math.min(window.expires_at * 1000, Date.now() + 180_000)
        if (!Number.isFinite(stopAt) || stopAt <= Date.now()) throw blocked('joint_window_closed')
        jointWindowEntered = true
        let nextPoll = Date.now() + 3000
        while (Date.now() < stopAt) {
          const current = await state()
          if (!current.running || current.interrupted) break
          if (Date.now() >= nextPoll && stopAt - Date.now() > 4000) {
            const result = await jointWindow('window-state')
            if (result.window === 'stop-requested') break
            nextPoll = Date.now() + 3500
          }
          await delay(400)
        }
      }
    }
  } catch (error) {
    failure(currentStep, error)
  }
  finally {
    detach?.()
    try {
      let current = await state(false, undefined, true)
      for (let step = 0; current.dialog && step < 2; step++) {
        const previous = current.dialog
        await click('cancel', native => native.dialog === previous)
        current = await wait(2_500, native => native.dialog !== previous)
      }
      if (start && current.running) {
        currentStep = 'stop-debug'
        let receipt: Promise<boolean> | undefined
        try {
          await click('stop', native => native.running && !native.dialog, () => {
            stop = true
            stopCursor = diagnostics.cursor
            // 原理：从唯一派发边界被动回收原任务 Delete，后续 UI 失败也不能覆盖已证原生停止。
            receipt = matchNativeStop(page, diagnostics, origin, authority, startCursor, stopCursor).catch(() => false)
          })
          currentStep = 'restore-editor'
          current = await wait(8_000,
            native => idle(native) && (!runtimeModel || native.stopIdle === true && onCreate(native)),
            () => state(false, undefined, false, true))
        } finally {
          if (receipt) {
            nativeStopConfirmed = await receipt
            if (!nativeStopConfirmed) failure('stop-debug', blocked('native_stop_receipt_missing'))
          }
        }
      }
      currentStep = 'restore-editor'
      if (runtimeModel && current.methodFromRuntime) {
        current = await wait(2_500, native => idle(native) && !native.methodFromRuntime && onCreate(native),
          () => state(false, undefined, false, true))
      }
      if (ownBreakpoint) {
        await reveal()
        current = await state()
        if (current.breakpoint && current.breakpointCount === 1) {
          await click('gutter', native => idle(native) && native.breakpoint && native.breakpointCount === 1)
          current = await wait(2_500, native => !native.breakpoint && native.breakpointCount === 0)
        }
        if (current.dirty && current.ownDirty && !current.breakpointCount && await unchanged()) {
          await click('save', native => idle(native) && native.ownDirty && !native.breakpointCount)
          await wait(3_000, native => native.dirty === 0)
        }
      }
      const final = await state()
      restored = idle(final) && final.dirty === 0 && (!ownBreakpoint || final.breakpointCount === 0) && await unchanged()
      if (restored && queryBaseline && initial.method === method) {
        restored = false
        await click('query', native => idle(native) && onCreate(native) && native.dirty === 0)
        await wait(2_500, native => native.method === method)
        const query = await inspectQuery()
        restored = query.document === queryBaseline.document && query.model_identity === queryBaseline.model_identity
      }
    } catch (error) { failure(currentStep, error) }
  }
  if (claimAttempted && !claimed) throw blocked('ticket_claim_outcome_unknown')
  if (!claimed) {
    const status = execution === 'prepare' && configurationReady && restored && !failures.length
      ? 'configuration_ready' : 'configuration_not_ready'
    return { status, frame_id: frame, source_sha256: source, failures, restored, start_dispatched: false }
  }
  if (start) restored &&= nativeStopConfirmed
  const status = !restored ? 'restoration_unverified' : !start ? 'blocked_before_start'
    : stop && observations ? 'runtime_observed' : 'runtime_inconclusive'
  const recovery = restored ? start ? 'inspect-original-ticket' : 'prepare-new-config-verified-ticket'
    : !start ? 'cancel-owned-config-and-read-editor' : nativeStopConfirmed ? 'read-restored-editor' : 'inspect-and-stop-original-debug'
  return { status, phase, frame_id: frame, source_sha256: source, paused_line: paused, failures, recovery,
    start_dispatched: start, stop_dispatched: stop, native_stop_confirmed: nativeStopConfirmed, restored,
    joint_window_entered: jointWindowEntered, observations: observations ?? {} }
}
