import { FrontendReopenConflict } from '../sites/wos-frontend-editor'
import { registerDesktopSettingsTools, type DesktopSettingChannel } from './desktop-settings'
import { timingSafeEqual } from 'node:crypto'
import { once } from 'node:events'
import { createServer, type IncomingMessage } from 'node:http'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { pageTarget, slotTarget, startSchema, webUrl } from '../shared/contracts'
import type { DesktopPreferencesPatch, ExtensionSettingsPatch, LayoutMode } from '../shared/desktop'
import type { Slots } from '../slots/service'
import type { Harness } from '../browser/harness'
import { observePages, observePagesSchema } from './observe'
import { SlotLeaseRegistry, type McpAuthScope } from './slot-leases'
import { dispatchProduction, productionControls, productionMode, writeResource, type ProductionAccess } from './production-protocol'
import type { RemoteActor } from './production-tasks'
import { packIdSchema, type PackRegistry } from '../packs/registry'
import { noteToolName, noteText } from '../packs/tool-notes'
import { PACK_SHARE_TRANSPORTS } from '../packs/types'
import { actOnState, queryState, resumeState, runStateFlow, stateAction, stateFlow, stateFrame, stateQuery, stateResume } from '../sites/page-state'
import { SlotError } from '../slots/write-gate'
import { WosConfigAccessError } from '../sites/wos-config-access'
import { inputPreconditionSchema, observeClick, receiptSchema, visibleTargetSchema } from '../sites/action'
import { observeWosNativeQuery, wosNativeQuery, observeWosNativeAuRoleQuery, wosNativeAuRoleQuery, observeWosNativeAuRoleCreate, wosNativeAuRoleCreate } from '../sites/wos-native-query-observation'
import { observeWosNativeClientScreenBind, wosNativeClientScreenBind } from '../sites/wos-native-query-observation'
import { EditorProbeError } from '../sites/editor-probe'
import { editorIdentity, readMonaco, replaceMonaco } from '../sites/monaco'
import { objectLocator, openObject, saveAndVerify, saveRequest } from '../sites/wos'
import { guideWosDesktop, inspectWosSecurityPool, managedWosLogin, navigateWosModelingGroup, observeWosLoginState, signInWosSecurityRole, verifyWosIdentity, wosEditorRoundTrip, wosEditorDiscoveryTarget, wosEditorUndoTarget, wosGuideTarget, wosLoginTarget, wosModelingTarget, wosSecurityPoolTarget, wosSecuritySignInTarget } from '../sites/wos-login'
import { wosCalculationProperty, wosCalculationPropertyTarget, wosLayout, wosLayoutTarget, wosPageState, wosPageStateTarget, wosWorkerSave, wosWorkerSaveTarget } from '../sites/wos-login'
import { wosPageCreate, wosPageCreateTarget, wosTableExperiment, wosTableExperimentTarget } from '../sites/wos-login'
import { AssemblyEventError, AssemblyIdentityError, AssemblyInvariantError } from '../sites/wos-page-assembly-assets'
import { wosPageAssembly, wosPageAssemblyTarget } from '../sites/wos-login'
import { wosProjectDirectoryIdentity, wosProjectDirectoryTarget } from '../sites/wos-login'
import { wosClientScreenConfirm, wosClientScreenSelection, wosClientScreenSelectionTarget } from '../sites/wos-login'
import { wosStartLeasedSlot, wosStartLeasedSlotTarget } from '../sites/wos-login'
import { wosBlueClientRuntime, wosBlueClientRuntimeTarget } from '../sites/wos-login'
import { wosBluePublishedCall, wosBluePublishedCallTarget, wosPublishedCall, wosPublishedCallTarget } from '../sites/wos-login'
import { wosBlueClientOpen, wosBlueClientOpenTarget } from '../sites/wos-login'
import { wosModelDirectoryCapture, wosModelDirectoryTarget } from '../sites/wos-login'
import { checkFrontendReopenClick, wosBackendDebug, wosBackendDebugTarget, wosWorkOrderRuntime, wosWorkOrderRuntimeTarget, wosBackendCompile, wosBackendCompileTarget, wosBackendEditorStateTarget, wosBackendEditorPersistTarget, wosBackendEditorPersist, wosBusinessDefineMethod, wosBusinessDefineTarget, wosFrontendEditorInspectTarget, wosFrontendEditorInspect, wosFrontendEditorStageTarget, wosFrontendEditorStage } from '../sites/wos-login'
import { wosCalculationSubmit, wosCalculationSubmitTarget } from '../sites/wos-login'

function output(data: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(data) }] }
}

function failure(error: unknown): CallToolResult {
  const code = error instanceof SlotError ? error.code : 'operation_failed'
  const message = error instanceof Error ? error.message : String(error)
  const access = error instanceof WosConfigAccessError ? {
    status: error.state,
    next_action: error.state === 'waiting' ? 'respond_to_macos_file_access_prompt_then_retry' : 'review_macos_file_access_then_retry'
  } : {}
  return { ...output({ code, message, ...access, ...((error instanceof EditorProbeError || error instanceof FrontendReopenConflict || error instanceof AssemblyIdentityError || error instanceof AssemblyEventError || error instanceof AssemblyInvariantError) ? { details: error.details } : {}) }), isError: true }
}

const selector = z.string().trim().min(1).max(512)
const frameId = z.string().min(1).max(128).optional()
const point = z.object({ x: z.number().nonnegative(), y: z.number().nonnegative() })
const layoutMode = z.enum(['split', 'multi'])
const windowSize = z.strictObject({ width: z.number().int().min(1).max(16384), height: z.number().int().min(1).max(16384) })
const windowTarget = z.strictObject({ target: z.enum(['nagi_window', 'seat_window']), slot_id: z.uuid().optional(), ...windowSize.shape })
const chromeId = z.string().regex(/^[a-p]{32}$/)
const packIds = z.array(packIdSchema).refine(ids => new Set(ids).size === ids.length, {message:'Pack IDs must be unique.'})

export type SettingsOperations = {
  windows?: {
    list(): unknown
    layout(mode: LayoutMode): Promise<unknown>
    resize(args: z.infer<typeof windowTarget>): Promise<unknown>
  }
  saveScreenshot?(data: string, name?: string): Promise<{ filename: string; path: string; bytes: number }>
  connectorList?(cloud?: boolean):unknown
  connectorRun?(id:string,input:import('../shared/connectors').ConnectorRequest,cloud?: boolean):Promise<unknown>
  connectorPlugins?(includeCatalog: boolean):Promise<unknown>
  connectorInstall?(plugin: string, version: string):Promise<unknown>
  connectorConfigure?(details: { id?: string; name: string; plugin: string; version: string }, dsn?: string):Promise<unknown>
  desktopAction?(channel: DesktopSettingChannel, ...args: unknown[]):unknown
  snapshot(): unknown
  save(patch: DesktopPreferencesPatch): Promise<unknown>
  workflows(): Promise<unknown>
  chromeExtensions(): Promise<unknown>
  installExtension(chromeId?: string): Promise<unknown>
  updateExtension(id: string, patch: ExtensionSettingsPatch): Promise<unknown>
  removeExtension(id: string): Promise<unknown>
}

export type RecordingOperations = {
  start(args: { target: 'nagi_window' | 'overview' | 'seat_window' | 'page'; slot_id?: string; page_id?: string; name?: string; layout_mode?: LayoutMode; window_size?: z.infer<typeof windowSize> }): Promise<unknown>
  stop(recordingId?: string): Promise<unknown>
  list(): unknown
}

const readOnlyTools = new Set([
  'list_slots', 'list_frames', 'inspect_page', 'observe_pages', 'inspect_wos_seat', 'read_diagnostics', 'wos_observe_login', 'wos_project_directory_identity', 'wos_blue_client_runtime',
  'read_request', 'read_response', 'read_dialog', 'wos_read_monaco', 'wos_inspect_editor', 'wos_frontend_editor_inspect', 'wos_backend_editor_state', 'screenshot', 'harness_status', 'harness_inspect',
  'wos_client_screen_selection',
  'query_page_state', 'observe_page_action', 'page_state_metrics', 'hit_test_page', 'wos_published_call_capture', 'wos_blue_published_call_capture', 'wos_model_directory_capture',
  'get_nagi_settings', 'list_workflow_tools', 'list_capability_packs', 'list_chrome_extensions', 'list_seat_browser_extensions', 'list_recordings',
  'list_slot_leases'
])
const nonDestructiveChanges = new Set(['start_slot', 'scroll_page', 'wos_verify_identity',
  'set_nagi_preferences', 'update_browser_extension', 'start_recording', 'stop_recording',
  'issue_slot_lease', 'handover_slot_lease', 'revoke_slot_lease'])
const scopedForbiddenTools = new Set([
  'read_capability_tool_notes','set_capability_tool_note',
  'start_slot', 'stop_slot', 'wos_start_leased_slot',
  'issue_slot_lease', 'handover_slot_lease', 'revoke_slot_lease', 'list_slot_leases',
  'get_nagi_settings', 'set_nagi_preferences', 'list_workflow_tools', 'list_capability_packs', 'reload_capability_packs',
  'list_chrome_extensions', 'install_browser_extension', 'update_browser_extension', 'remove_browser_extension',
  'start_recording', 'stop_recording', 'list_recordings', 'list_nagi_windows', 'set_nagi_window_layout', 'set_nagi_window_size'
])

function toolAnnotations(name: string) {
  const readOnlyHint = readOnlyTools.has(name)
  return { readOnlyHint, destructiveHint: !readOnlyHint && !nonDestructiveChanges.has(name) }
}

export function toolsFor(slots: Slots, harness: Harness, settings: SettingsOperations, localWosLogin?: string, recordings?: RecordingOperations, leases?: SlotLeaseRegistry, scope: McpAuthScope = { kind: 'master' }, packs?: PackRegistry, production?:ProductionAccess) {
  const mcp = new McpServer({ name: 'Nagi', version: '0.1.0' })
  if (production && scope.kind === 'master') productionControls(mcp,production)
  const scopedPlatform = scope.kind === 'slot' ? (slots.slotPlatform?.(scope.slotId) ?? null) : null
  const scopedDisabled = scope.kind === 'slot'
    ? (packs ? packs.disabledGenericToolsForPlatform(scopedPlatform) : (scopedPlatform === 'wos' ? new Set(['read_request']) : new Set<string>()))
    : new Set<string>()
  const siteProducts = packs?.sitePackPlatforms() ?? new Map<string,string>()
  function compatibleWithSeat(id:string,slotId:string) {
    const product = siteProducts.get(id)
    const platform = slots.slotPlatform?.(slotId)
    if (product === 'wos' || product === 'wos45') return platform === 'wos'
    if (product === 'kf36') {
      return platform === 'web' && Boolean(slots.snapshot(false).slots.find(seat => seat.slot_id === slotId)?.profile_id?.startsWith('KF36-'))
    }
    return true
  }
  const allowedSites = scope.kind === 'slot' ? [...siteProducts.keys()].filter(id =>
    compatibleWithSeat(id,scope.slotId) && (!scope.capabilityPackIds || scope.capabilityPackIds.includes(id))) : undefined
  let registeringSiteTools = false
  const selectedWos = scope.kind === 'slot' && scope.capabilityPackIds
    ? (allowedSites ?? []).filter(id => ['wos','wos45'].includes(siteProducts.get(id) ?? ''))
    : undefined
  const wosPackEnabled = packs ? packs.isPlatformPackEnabled('wos') : true
  const isWosTool = (toolName: string) => toolName.startsWith('wos_') || toolName === 'inspect_wos_seat'
  function register<T extends z.ZodRawShape>(
    name: string, description: string, input: z.ZodObject<T>, handler: (args: z.infer<z.ZodObject<T>>) => unknown,
    annotationsOverride?: { readOnly?: boolean; nonDestructive?: boolean }
  ) {
    if (isWosTool(name) && !wosPackEnabled) return
    if (packs && packs.effectiveRuleForTool(name).mode === 'disable_all') return
    if (scope.kind === 'slot') {
      if (scopedForbiddenTools.has(name) || scopedDisabled.has(name)) return
      if (isWosTool(name) && (scopedPlatform !== 'wos' || (!registeringSiteTools && selectedWos && !selectedWos.some(id => packs?.declaredSiteTools(id)?.includes(name) ?? true)))) return
    }
    const annotations = annotationsOverride
      ? { readOnlyHint: Boolean(annotationsOverride.readOnly), destructiveHint: !annotationsOverride.readOnly && !annotationsOverride.nonDestructive }
      : toolAnnotations(name)
    const mode = productionMode(name)
    const actor = production?.actor
    if (actor && (!mode || registeringSiteTools)) return
    const needsReceipt = name !== 'run_connector_operation' || production?.connectorReceipt
    const guardedInput = actor && mode === 'write' && needsReceipt ? z.object({task_id:z.uuid(),operation_id:z.uuid(),input}) : undefined
    mcp.registerTool(name, { description, inputSchema: (guardedInput ?? input) as z.ZodType, annotations }, async (args) => {
      try {
        const remoteWrite = guardedInput?.parse(args)
        const parsed = input.parse(remoteWrite ? remoteWrite.input : args)
        const targetSlotId = (parsed as { slot_id?: unknown }).slot_id
        if (typeof targetSlotId === 'string' && packs && name !== 'list_slots') {
          const targetPlatform = slots.slotPlatform?.(targetSlotId) ?? null
          if (packs.isToolDisabledForPlatform(targetPlatform, name)) {
            throw new SlotError(
              'generic_tool_disabled_for_platform',
              `Tool ${name} is disabled on ${targetPlatform ?? 'this'} seats by capability pack policy.`
            )
          }
        }
        if (scope.kind === 'slot') {
          if (scopedForbiddenTools.has(name)) {
            throw new SlotError('slot_scope_forbidden', `Scoped slot token cannot invoke ${name}.`)
          }
          if (name === 'observe_pages') {
            const queries = (parsed as { queries?: Array<{ slot_id?: string }> }).queries ?? []
            if (!queries.length || queries.some((item) => item.slot_id !== scope.slotId)) {
              throw new SlotError('slot_scope_mismatch', 'Scoped slot token may only observe its assigned slot.')
            }
          } else if (name !== 'list_slots') {
            const targetSlot = (parsed as { slot_id?: unknown }).slot_id
            if (typeof targetSlot !== 'string') {
              throw new SlotError('slot_scope_forbidden', `Scoped slot token cannot invoke ${name}.`)
            }
            if (targetSlot !== scope.slotId) {
              throw new SlotError('slot_scope_mismatch', 'Scoped slot token is restricted to its assigned slot.')
            }
          }
        }
        const resource = writeResource(name,parsed)
        const result = remoteWrite && production && actor
          ? await production.tasks.write(actor,resource,remoteWrite.task_id,remoteWrite.operation_id,
            JSON.stringify([name,parsed]),async () => handler(parsed))
          : production && !annotations.readOnlyHint
            ? await production.tasks.guard(resource,() => handler(parsed))
            : await handler(parsed)
        return output(result)
      } catch (error) {
        return failure(error)
      }
    })
  }
  if (scope.kind === 'master' && settings.connectorList && settings.connectorRun) {
    register('list_connector_connections','List configured external data connections, their IDs and pinned connector versions.',
      z.strictObject({}),() => settings.connectorList!(Boolean(production?.actor)),{readOnly:true})
    register('run_connector_operation','Run a data operation on a configured connection: ping, query (returns columns and rows) or execute (returns affected count). Supply driver placeholders and scalar params. Authenticated cloud MCP and local MCP accept the same arguments.',
      z.strictObject({connection_id:z.uuid(),operation:z.string().min(1).max(64),statement:z.string().max(100000).optional(),params:z.array(z.union([z.string(),z.number(),z.boolean(),z.null()])).max(1000).optional()}),
      ({connection_id,...input})=>settings.connectorRun!(connection_id,input,Boolean(production?.actor)))
  }
  if (scope.kind === 'master' && !production?.actor && settings.connectorPlugins && settings.connectorInstall && settings.connectorConfigure) {
    const plugin = z.string().regex(/^[a-z][a-z0-9-]{0,40}$/)
    const version = z.string().regex(/^\d{1,4}\.\d{1,4}\.\d{1,4}$/)
    register('list_connector_plugins', 'List installed data connector versions and optionally fetch the official catalog for this host.',
      z.strictObject({ include_catalog: z.boolean().default(false) }), ({include_catalog}) => settings.connectorPlugins!(include_catalog),
      {readOnly:true})
    register('install_connector_plugin', 'Install the specified signed connector version from the official repository on this host.',
      z.strictObject({ plugin, version }), ({plugin,version}) => settings.connectorInstall!(plugin,version), {nonDestructive:true})
    register('configure_connector_connection', 'Test and save an encrypted connection. Supply connection_id to edit an existing connection; omit dsn to retain its credentials. New connections are local-only. Retry new connections with the same name and settings.',
      z.strictObject({ connection_id: z.uuid().optional(), name: z.string().trim().min(1).max(100), plugin, version, dsn: z.string().min(1).max(8192).optional() }),
      ({connection_id,dsn,...details}) => settings.connectorConfigure!({...details,id:connection_id},dsn), {nonDestructive:true})
  }
  if (scope.kind === 'master' && !production?.actor && settings.desktopAction) {
    registerDesktopSettingsTools(register, settings.desktopAction)
  }
  register('get_nagi_settings', 'Read the app version, theme, language, default window layout, personal startup page, installed extensions and local MCP address.',
    z.strictObject({}), () => settings.snapshot())
  register('set_nagi_preferences', 'Update only the supplied settings. Use null to clear a startup URL or startup extension. Choose an enabled new-tab extension from get_nagi_settings.',
    z.strictObject({
      theme: z.enum(['system', 'light', 'dark']).optional(),
      language: z.enum(['zh', 'en', 'ja']).optional(),
      layout_mode: z.enum(['split', 'multi']).optional(),
      startup_url: webUrl.nullish(),
      startup_extension_id: z.uuid().nullish()
    }), args => settings.save({
      theme: args.theme,
      language: args.language,
      layout_mode: args.layout_mode,
      temporary_start_url: args.startup_url === null ? '' : args.startup_url,
      personal_start_extension: args.startup_extension_id
    }))
  register('list_workflow_tools', 'Refresh the configured local workflow tools and report their status and directory.',
    z.strictObject({}), () => settings.workflows())
  register('list_chrome_extensions', 'List locally installed Chrome extensions available to import into Nagi.',
    z.strictObject({}), () => settings.chromeExtensions())
  register('install_browser_extension', 'Import the selected local Chrome extension by ID, or open the native file picker for the user to choose a local extension.',
    z.strictObject({ chrome_id: chromeId.optional() }), args => settings.installExtension(args.chrome_id))
  register('update_browser_extension', 'Enable, disable, pin or unpin an extension in personal browsing. Omitted fields are preserved.',
    z.strictObject({ extension_id: z.uuid(), enabled: z.boolean().optional(), pinned: z.boolean().optional() }),
    ({ extension_id, ...patch }) => settings.updateExtension(extension_id, patch))
  register('remove_browser_extension', 'Remove an installed Nagi browser extension and its local package files.',
    z.strictObject({ extension_id: z.uuid() }), args => settings.removeExtension(args.extension_id))
  register('list_seat_browser_extensions', 'Read the browser extensions actually loaded in a seat.',
    slotTarget, args => ({
      extensions: slots.extensions(args.slot_id).map(({ id, name, version }) => ({ id, name, version }))
    }))
  const windows = settings.windows
  if (windows) {
    register('list_nagi_windows', 'List the live layout, main window and open seat windows with their content sizes in device-independent pixels.',
      z.strictObject({}), () => windows.list(), {readOnly:true})
    register('set_nagi_window_layout', 'Switch the current desktop to split or multi-window layout and return its windows. The startup preference is unchanged.',
      z.strictObject({ layout_mode: layoutMode }), args => windows.layout(args.layout_mode), {nonDestructive:true})
    register('set_nagi_window_size', 'Resize the main window or an open seat window in device-independent content pixels. Returns actual size after OS constraints.',
      windowTarget, args => windows.resize(args), {nonDestructive:true})
  }
  if (recordings) {
    register('start_recording', 'Record the entire Nagi window (nagi_window), overview renderer (overview), seat with its tabs and lighting (seat_window), or background webpage (page). Optionally supply a filename with or without .mp4. Returns recording_id, actual filename and path. Duplicate names get a numbered suffix.',
      z.strictObject({
        target: z.enum(['nagi_window', 'overview', 'seat_window', 'page']).optional(),
        slot_id: z.uuid().optional(),
        page_id: z.uuid().optional(),
        layout_mode: layoutMode.optional().describe('Defaults to split for nagi_window, multi for overview and seat_window, or the current layout for page.'),
        window_size: windowSize.optional().describe('Optional content size of the captured native window in device-independent pixels. Applies to window targets only.'),
        name: z.string().min(1).max(220).optional(),
        label: z.string().min(1).max(64).optional().describe('Legacy alias for name.')
      }), args => {
        const target = args.target ?? (args.slot_id ? 'page' : 'overview')
        return recordings.start({ ...args, target, name: args.name ?? args.label })
      })
    register('stop_recording', 'Stop an active MP4 recording and return its saved file path, byte size and duration.',
      z.strictObject({ recording_id: z.uuid().optional() }), args => recordings.stop(args.recording_id))
    register('list_recordings', 'List currently active MP4 recordings and the output recordings directory.',
      z.strictObject({}), () => recordings.list())
  }
  register('list_slots', 'List active slots and saved profile names. Account identity is null until verified.',
    z.object({}), () => {
      const snap = slots.snapshot(false)
      if (scope.kind === 'slot') {
        return {
          slots: snap.slots.filter((item) => item.slot_id === scope.slotId),
          profiles: [],
          takeover: snap.takeover?.slot_id === scope.slotId ? snap.takeover : null
        }
      }
      return snap
    })
  register('start_slot', 'Start a slot, or recover a saved profile by profile_id. New profiles require a URL. Set ephemeral to use a disposable partition.',
    startSchema, (args) => slots.start(args))
  register('stop_slot', 'Stop a Codex-controlled slot. Persisted profiles remain available for recovery.',
    slotTarget, async ({ slot_id }) => {
      const stopped = await slots.stop(slot_id)
      leases?.clearSlot(slot_id)
      return stopped
    })
  if (leases) {
    const holderName = z.string().trim().min(1).max(128)
    const ttlSeconds = z.number().int().min(30).max(86400).optional()
    const requireActiveSlot = (slotId: string) => {
      if (!slots.snapshot(false).slots.some((item) => item.slot_id === slotId)) {
        throw new SlotError('slot_not_found', 'Target slot is not running.')
      }
    }
    const requireActivePackSelection = (slotId:string, ids?: string[]) => {
      if (ids?.some(id => !compatibleWithSeat(id,slotId))) throw new SlotError('capability_product_mismatch','The selected product does not match this seat.')
      if (ids?.some(id => id !== 'core' && !packs?.hasActiveSitePack(id))) {
        throw new SlotError('capability_pack_unavailable', 'Select installed, active capability packs. Core is always available.')
      }
    }
    register('issue_slot_lease', 'Issue a slot-scoped token. Optionally expose only Core and the selected site packs.',
      z.strictObject({ slot_id: z.uuid(), holder: holderName, ttl_seconds: ttlSeconds, replace: z.boolean().optional(), capability_pack_ids: packIds.optional() }),
      (args) => {
        requireActiveSlot(args.slot_id)
        requireActivePackSelection(args.slot_id,args.capability_pack_ids)
        return leases.issue(args)
      })
    register('handover_slot_lease', 'Atomically revoke the current holder on a running seat and either mint a fresh token for next_holder or reclaim exclusive control for the master token.',
      z.strictObject({ slot_id: z.uuid(), next_holder: holderName.nullish(), expected_lease_id: z.uuid().optional(),
        ttl_seconds: ttlSeconds, capability_pack_ids: packIds.optional() }),
      (args) => {
        requireActiveSlot(args.slot_id)
        if (args.next_holder) requireActivePackSelection(args.slot_id,args.capability_pack_ids)
        return leases.handover(args)
      })
    register('revoke_slot_lease', 'Revoke the active slot-scoped token for a seat without closing the browser.',
      z.strictObject({ slot_id: z.uuid(), lease_id: z.uuid().optional() }),
      (args) => leases.revoke(args))
    register('list_slot_leases', 'List active slot-scoped leases (never returns raw tokens).',
      z.strictObject({ slot_id: z.uuid().optional() }),
      (args) => ({ leases: leases.list(args.slot_id) }))
  }

  register('recover_page', 'Rebuild a disconnected main page in the same account session. Returns its new page ID.',
    pageTarget, (args) => slots.recoverRoot(args.slot_id, args.page_id))

  register('navigate_page', 'Navigate one page. Accepted describes dispatch, not page readiness.',
    pageTarget.extend({ url: webUrl }), (args) => slots.mutate(args.slot_id, args.page_id,
      async (page) => ({ slot_id: args.slot_id, page_id: page.id, ...await page.navigate(args.url) })))
  register('list_frames', 'List observable frame IDs for the specified page.', pageTarget, async (args) => ({
    slot_id: args.slot_id, page_id: args.page_id, frames: await slots.page(args.slot_id, args.page_id).frameList()
  }))
  register('inspect_page', 'Read visible page text and control descriptors. Optionally select a frame or CSS selector.',
    pageTarget.extend({ selector: selector.optional(), frame_id: frameId }), async (args) => ({
      slot_id: args.slot_id, page_id: args.page_id,
      document: await slots.page(args.slot_id, args.page_id).inspect(args.selector, args.frame_id)
    }))
  register('observe_pages', 'Read a bounded snapshot of selected DOM and recent matching network state for explicit pages.',
    observePagesSchema, async args => ({ pages: await observePages(slots, args) }))
  register('query_page_state', 'Read bounded semantic regions, records, controls and short-lived references from one current document.',
    pageTarget.extend({ frame_id: frameId, query: stateQuery.optional() }), async args => {
      const page = slots.page(args.slot_id, args.page_id)
      return { ...await queryState(page, await stateFrame(page, args.frame_id), args.query), site_notice: page.state().site_notice }
    })
  register('act_on_page_state', 'Use one current control reference and wait for one of the specified observable outcomes.',
    pageTarget.extend({ frame_id: frameId, ...stateAction.shape }), args =>
      slots.mutate(args.slot_id, args.page_id, async (page, journal) => {
        slots.requireGenericPageAction(args.slot_id)
        return actOnState(page, journal, await stateFrame(page, args.frame_id), args)
      }))
  register('observe_page_action', 'Continue observing a timed-out page action without dispatching it again.',
    pageTarget.extend(stateResume.shape), args => resumeState(slots.page(args.slot_id, args.page_id), args))
  register('run_page_flow', 'Run a bounded fixed sequence of resolved controls and verified outcomes within one document.',
    pageTarget.extend({ frame_id: frameId, ...stateFlow.shape }), args =>
      slots.mutate(args.slot_id, args.page_id, async (page, journal) => {
        slots.requireGenericPageAction(args.slot_id)
        return runStateFlow(page, journal, await stateFrame(page, args.frame_id), args)
      }))
  register('page_state_metrics', 'Read per-document index costs and counts without returning its contents.',
    pageTarget.extend({ frame_id: frameId }), async args => {
      const page = slots.page(args.slot_id, args.page_id)
      return page.documentState(await stateFrame(page, args.frame_id), 'metrics')
    })
  register('click', 'Send one trusted click to a unique unobscured CSS selector. Dispatched is not business success.',
    pageTarget.extend({ selector, frame_id: frameId }), (args) => slots.mutate(args.slot_id, args.page_id,
      async (page) => {
        await checkFrontendReopenClick(page, args.selector)
      await page.click(args.selector, args.frame_id)
        return { slot_id: args.slot_id, page_id: page.id, status: 'dispatched' }
      }))
  register('click_point', 'Send one click to CSS viewport coordinates on the specified page.',
    pageTarget.extend(point.shape), (args) => slots.mutate(args.slot_id, args.page_id, async (page) => {
      await page.point(args.x, args.y)
      return { slot_id: args.slot_id, page_id: page.id, status: 'dispatched' }
    }))
  register('type_text', 'Insert literal text into the focused editable control on the specified page.',
    pageTarget.extend({ text: z.string().max(50000) }), (args) => slots.mutate(args.slot_id, args.page_id,
      async (page) => {
        await page.type(args.text)
        return { slot_id: args.slot_id, page_id: page.id, status: 'dispatched' }
      }))
  register('press_key', 'Send a supported key to the specified page.',
    pageTarget.extend({ key: z.enum(['Enter', 'Tab', 'Escape', 'Backspace', 'ArrowDown', 'ArrowUp']) }),
    (args) => slots.mutate(args.slot_id, args.page_id, async (page) => {
      await page.key(args.key)
      return { slot_id: args.slot_id, page_id: page.id, status: 'dispatched' }
    }))
  register('scroll_page', 'Scroll the specified page using CSS viewport coordinates.',
    pageTarget.extend({ ...point.shape, delta_x: z.number().finite(), delta_y: z.number().finite() }),
    (args) => slots.mutate(args.slot_id, args.page_id, async (page) => {
      await page.scroll(args.x, args.y, args.delta_x, args.delta_y)
      return { slot_id: args.slot_id, page_id: page.id, status: 'dispatched' }
    }))
  register('close_page', 'Close a managed preview in a Codex-controlled slot. Use stop_slot to end the slot.',
    pageTarget, (args) => slots.mutate(args.slot_id, args.page_id, async (page) => {
      if (!page.openerId) throw new SlotError('root_page', 'Use stop_slot to close the main page.')
      page.close()
      return { slot_id: args.slot_id, page_id: page.id, status: 'closing' }
    }))
  register('inspect_wos_seat', 'Verify an active WOS root page, its Nagi runtime identity, viewport, and optional hit target.',
    pageTarget.extend({ expected_origin: webUrl, selector: selector.optional(), group_selector: selector.optional() }),
    ({ slot_id, page_id, expected_origin, selector, group_selector }) =>
      slots.inspectWosSeat(slot_id, page_id, expected_origin, selector, group_selector))

  if (localWosLogin) {
    register('wos_frontend_editor_inspect', 'Read the current native frontend editor, components, selection and optional event for the leased page.',
      wosFrontendEditorInspectTarget, args => wosFrontendEditorInspect(slots, args, localWosLogin))
    register('wos_frontend_editor_stage', 'Execute one host-journaled assembly, save or verification stage for the leased page.',
      wosFrontendEditorStageTarget, args => wosFrontendEditorStage(slots, args, localWosLogin))
    register('wos_published_call_capture', 'Arm, take or cancel one authorized business Call receipt in the verified native preview. Does not issue requests.',
      wosPublishedCallTarget, args => wosPublishedCall(slots, args, localWosLogin))
    register('wos_blue_published_call_capture', 'Arm, take or cancel one naturally dispatched business Call in the authorized deployed desktop client. Does not open the client or dispatch requests.',
      wosBluePublishedCallTarget, args => wosBluePublishedCall(slots, args, localWosLogin))
    register('wos_blue_client_open', 'Open the registered deployed test client card once through native desktop input, or observe its existing opening receipt.',
      wosBlueClientOpenTarget, args => wosBlueClientOpen(slots, args, localWosLogin))
    register('wos_model_directory_capture', 'Read one authorized model from the complete native directory reply. Arm before activating the directory query.',
      wosModelDirectoryTarget, args => wosModelDirectoryCapture(slots, args, localWosLogin))
    register('wos_backend_editor_persist', 'Run the host-authorized save, close and reopen transaction or observe its original receipt.',
      wosBackendEditorPersistTarget, args => wosBackendEditorPersist(slots, args, localWosLogin))
    register('wos_backend_editor_state', 'Read method, model, source version and native controls together in the leased worker.',
      wosBackendEditorStateTarget, args => wosEditorRoundTrip(slots, args, localWosLogin, args.query ?? {}, args.business, args.business_setup))
    register('wos_business_define_method', 'Define the leased non-production business method once through the native editor.',
      wosBusinessDefineTarget, args => wosBusinessDefineMethod(slots, args, localWosLogin))
    register('wos_workorder_runtime', 'Read the unique native live App in the approved joint test window.',
      wosWorkOrderRuntimeTarget, args => wosWorkOrderRuntime(slots, args, localWosLogin))
    register('wos_backend_debug', 'Run the one-shot native debug sample on the leased non-production work-order calculation.',
      wosBackendDebugTarget, args => wosBackendDebug(slots, args, localWosLogin))
    register('wos_backend_compile', 'Compile a dedicated leased test calculation once and read the new compiler receipt.',
      wosBackendCompileTarget, args => wosBackendCompile(slots, args, localWosLogin))
    register('wos_calculation_submit', 'Submit the exact frozen calculation once, observe that original receipt, or inspect its independently opened submitted version.',
      wosCalculationSubmitTarget, args => wosCalculationSubmit(slots, args, localWosLogin))
    register('wos_page_assemble','Read a leased blank WOS page, install frozen native assets, save once, or open its verified preview.',
      wosPageAssemblyTarget,args=>wosPageAssembly(slots,args,localWosLogin))
    register('wos_table_experiment', 'Inspect or create one leased non-production WOS plan business event with native member samples and verify it on reopen.',
      wosTableExperimentTarget, args => wosTableExperiment(slots, args, localWosLogin))
    register('wos_page_create', 'Inspect an authorized WOS sprite list, create a page once through its native form, observe the receipt, or open its exact row for cold identity verification.',
      wosPageCreateTarget, args => wosPageCreate(slots,args,localWosLogin))
    register('wos_layout', 'Read a leased WOS layout column, widen it once, save with the native receipt, or open its verified background preview.',
      wosLayoutTarget, args => wosLayout(slots, args, localWosLogin))
    register('wos_calculation_property_roundtrip', 'Inspect or perform one ticketed property action on the exact approved WOS fixture.',
      wosCalculationPropertyTarget, args => wosCalculationProperty(slots, args, localWosLogin))
    register('wos_worker_save', 'Apply a frozen candidate authorized for the exact method, dispatch one native save, or verify on reopen.',
      wosWorkerSaveTarget, args => wosWorkerSave(slots, args, localWosLogin))
    register('wos_page_state', 'Inspect or use the WOS task-authorized control for one verified property object.',
      wosPageStateTarget, args => wosPageState(slots, args, localWosLogin))
    register('wos_start_leased_slot', 'Start a fresh leased WOS seat and choose one enabled available account in the running Nagi process.',
      wosStartLeasedSlotTarget, args => wosStartLeasedSlot(slots, args, localWosLogin))
    register('wos_login', 'Submit the locally configured WOS login once after live lease and seat verification.',
      wosLoginTarget, args => managedWosLogin(slots, args, localWosLogin))
    register('wos_observe_login', 'Read current WOS login UI and identity after an existing attempt without submitting again.',
      wosLoginTarget, args => observeWosLoginState(slots, args, localWosLogin))
    register('wos_verify_identity', 'Compare the current top-level WOS session identity with its leased account.',
      wosLoginTarget, args => verifyWosIdentity(slots, args, localWosLogin))
    register('wos_guide_desktop', 'Open the verified WOS desktop WellinFusion entry once under its native login lease.',
      wosGuideTarget, args => guideWosDesktop(slots, args, localWosLogin))
    register('wos_navigate_modeling_group', 'Inspect the current WOS route or navigate visible controls to the authorized modeling group.',
      wosModelingTarget, args => navigateWosModelingGroup(slots, args, localWosLogin))
    register('wos_project_directory_identity', 'Read one named project and its root repository identity from the verified visible configuration directory.',
      wosProjectDirectoryTarget, args => wosProjectDirectoryIdentity(slots, args, localWosLogin))
    register('wos_client_screen_selection', 'Read the one checked source and its native version from the leased WOS screen-add form without clicking Confirm.',
      wosClientScreenSelectionTarget, args => wosClientScreenSelection(slots, args, localWosLogin))
    register('wos_client_screen_confirm', 'Verify the frozen source and dispatch the leased WOS screen-add Confirm once. Returns the original receipt cursor.',
      wosClientScreenSelectionTarget, args => wosClientScreenConfirm(slots, args, localWosLogin))
    register('wos_blue_client_runtime', 'Read a leased non-production WOS desktop card or its mounted public client screen and source digests. Does not open the card or submit a Call.',
      wosBlueClientRuntimeTarget, args => wosBlueClientRuntime(slots, args, localWosLogin))
    register('wos_inspect_security_pool', 'Inspect one authorized WOS account row, or navigate the security UI to read that exact row.',
      wosSecurityPoolTarget, args => inspectWosSecurityPool(slots, args, localWosLogin))
    register('wos_sign_in_security_role', 'Use the separately authorized ordinary security-role sign-in panel.',
      wosSecuritySignInTarget, args => signInWosSecurityRole(slots, args, localWosLogin))
    register('wos_inspect_editor', 'Discover the verified WOS object’s single visible Monaco or Ace model and source hash.',
      wosEditorDiscoveryTarget, args => wosEditorRoundTrip(slots, args, localWosLogin))
    register('wos_probe_editor_undo', 'Insert one temporary marker in the authorized editor, Undo natively, then verify full source recovery.',
      wosEditorUndoTarget, args => wosEditorRoundTrip(slots, args, localWosLogin))
  }
  register('read_diagnostics', 'Read recent console and network events, scoped by slot and optional page.',
    slotTarget.extend({
      page_id: z.uuid().optional(),
      after: z.number().int().nonnegative().default(0),
      limit: z.number().int().min(1).max(200).default(100),
      since: z.iso.datetime().optional(),
      wait_ms: z.number().int().min(1).max(10000).optional(),
      kind: z.enum(['console', 'request', 'response', 'finished', 'failed', 'lifecycle', 'exception',
        'websocket_open', 'websocket_sent', 'websocket_received', 'dialog', 'site_notice']).optional()
    }).refine(args => !args.wait_ms || Boolean(args.page_id && args.kind === 'site_notice')), async (args) => {
      if (args.wait_ms && args.page_id) {
        const page = slots.page(args.slot_id, args.page_id)
        await slots.diagnostics(args.slot_id).waitForNotice(page.id, args.after, args.since, args.wait_ms)
        slots.page(args.slot_id, args.page_id)
      }
      return { slot_id: args.slot_id, ...slots.diagnostics(args.slot_id).query(
        args.after, args.limit, args.page_id, args.kind, args.since
      ) }
    })
  register('read_request', 'Read this page’s retained HTTP request body in plaintext with sensitive fields redacted. Disabled on WOS managed seats.',
    pageTarget.extend({ request_id: z.string().min(1).max(200), max_bytes: z.number().int().min(1).max(131072).default(65536) }),
    async (args) => {
      slots.requireGenericToolAllowed(args.slot_id, 'read_request', packs ? (p, t) => packs.isGenericToolDisabled(p, t) : undefined)
      const page = slots.page(args.slot_id, args.page_id)
      return { slot_id: args.slot_id, page_id: args.page_id, ...await page.requestBody(args.request_id, args.max_bytes) }
    })
  register('read_response', 'Read this page’s retained CDP response body, with explicit truncation and expiry.',
    pageTarget.extend({ request_id: z.string().min(1).max(200), max_bytes: z.number().int().min(1).max(131072).default(65536),
      native_wos_query: wosNativeQuery.optional(), native_wos_au_role_query: wosNativeAuRoleQuery.optional(),
      native_wos_au_role_create: wosNativeAuRoleCreate.optional(), native_wos_client_screen_bind: wosNativeClientScreenBind.optional() })
      .refine(args => [args.native_wos_query, args.native_wos_au_role_query, args.native_wos_au_role_create,
        args.native_wos_client_screen_bind].filter(Boolean).length <= 1),
    async (args) => {
      const page = slots.page(args.slot_id, args.page_id)
      const response = await page.responseBody(args.request_id, args.max_bytes)
      if (args.native_wos_client_screen_bind) {
        const proof = response.status === 'available' && !response.truncated && response.encoding === 'utf8'
          ? await observeWosNativeClientScreenBind(page, slots.diagnostics(args.slot_id), args.request_id,
            args.native_wos_client_screen_bind, response.body, args.max_bytes)
          : undefined
        return { slot_id: args.slot_id, page_id: args.page_id, status: response.status, native_client_screen_bind: proof ?? null }
      }
      if (args.native_wos_au_role_create) {
        const nativeRole = response.status === 'available' && !response.truncated && response.encoding === 'utf8'
          ? await observeWosNativeAuRoleCreate(page, slots.diagnostics(args.slot_id), args.request_id, args.native_wos_au_role_create, response.body)
          : undefined
        return { slot_id: args.slot_id, page_id: args.page_id, status: response.status, native_au_role_create: nativeRole ?? null }
      }
      if (args.native_wos_au_role_query && response.status === 'available' && !response.truncated) {
        const nativeRole = await observeWosNativeAuRoleQuery(page, slots.diagnostics(args.slot_id), args.request_id, args.native_wos_au_role_query)
        return { slot_id: args.slot_id, page_id: args.page_id, ...response, native_au_role_query: nativeRole ?? null }
      }
      if (!args.native_wos_query || response.status !== 'available' || response.truncated) {
        return { slot_id: args.slot_id, page_id: args.page_id, ...response }
      }
      const nativeQuery = await observeWosNativeQuery(page, slots.diagnostics(args.slot_id), args.request_id, args.native_wos_query)
      return { slot_id: args.slot_id, page_id: args.page_id, ...response, native_query: nativeQuery ?? null }
    })
  register('read_dialog', 'Read pending native JavaScript dialog metadata for the target page.',
    pageTarget, (args) => ({ ...args, dialog: slots.page(args.slot_id, args.page_id).dialog() }))
  register('resolve_dialog', 'Accept or dismiss a native JavaScript dialog on a Codex-controlled page.',
    pageTarget.extend({ accept: z.boolean(), prompt: z.string().max(1024).optional() }), (args) =>
      slots.mutate(args.slot_id, args.page_id, async (page) => {
        await page.resolveDialog(args.accept, args.prompt)
        return { slot_id: args.slot_id, page_id: args.page_id, status: 'handled' }
      }))
  register('click_and_observe', 'Click once and check the expected UI state or correlated network receipt.',
    pageTarget.extend({ selector: selector.optional(), target: visibleTargetSchema.optional(), frame_id: frameId,
      require_input: inputPreconditionSchema.optional(), ready_timeout_ms: z.number().int().min(0).max(12000).default(3500),
      receipt: receiptSchema.optional(), ui: z.union([z.object({ selector, text: z.string().max(2000) }),
        z.object({ target: visibleTargetSchema, hash: z.string().startsWith('#').max(512).optional() })]).optional()
    }).refine(args => Boolean(args.selector) !== Boolean(args.target)), args =>
      slots.mutate(args.slot_id, args.page_id, async (page, journal) => {
        const target = args.target ?? args.selector!
        await checkFrontendReopenClick(page, target)
        return { slot_id: args.slot_id, page_id: page.id,
          ...await observeClick(page, journal, target, args.frame_id, args.receipt, args.ui, undefined, undefined, args.require_input,
            args.ready_timeout_ms, () => checkFrontendReopenClick(page, target)) }
      }))
  const wosTarget = pageTarget.extend({ expected_account: z.string().min(1).max(120) })
  register('wos_open_object', 'Open exactly one WOS editor object via its visible entry and verify the new frame.',
    wosTarget.extend({ object: objectLocator }), (args) => slots.mutate(args.slot_id, args.page_id, async (page) => {
      await slots.requireWosAccount(args.slot_id, args.page_id, args.expected_account)
      return { slot_id: args.slot_id, page_id: page.id, ...await openObject(page, args.object) }
    }))
  register('wos_read_monaco', 'Read the complete WOS CodeEditor Monaco model and its SHA-256.',
    wosTarget.extend({ editor: editorIdentity }), async (args) => {
      await slots.requireWosAccount(args.slot_id, args.page_id, args.expected_account)
      const page = slots.page(args.slot_id, args.page_id)
      return { slot_id: args.slot_id, page_id: page.id, ...await readMonaco(page, args.editor) }
    })
  register('wos_replace_monaco', 'Compare the SHA-256 baseline, replace the unique Monaco model once, and read it back.',
    wosTarget.extend({ editor: editorIdentity, baseline_sha256: z.string().regex(/^[a-f0-9]{64}$/),
      text: z.string().max(180000) }), (args) => slots.mutate(args.slot_id, args.page_id, async (page) => {
      await slots.requireWosAccount(args.slot_id, args.page_id, args.expected_account, true)
      return { slot_id: args.slot_id, page_id: page.id,
        ...await replaceMonaco(page, args.editor, args.baseline_sha256, args.text) }
    }))
  register('wos_save_verify', 'Click save once, verify the scoped receipt, close and reopen the object, and verify persisted source.',
    wosTarget.extend({ save: saveRequest }), (args) => slots.mutate(args.slot_id, args.page_id, async (page, journal) => {
      await slots.requireWosAccount(args.slot_id, args.page_id, args.expected_account, true)
      return { slot_id: args.slot_id, page_id: page.id, ...await saveAndVerify(page, journal, args.save) }
    }))
  mcp.registerTool('screenshot', { description: 'Capture the visible page viewport or one current semantic region. Desktop Nagi saves and returns the PNG, screenshot_id, actual filename and path. Optionally supply a filename with or without .png. Duplicate names get a numbered suffix.',
    inputSchema: pageTarget.extend({ frame_id: frameId, region_ref: z.string().min(1).max(160).optional(), name: z.string().min(1).max(220).optional() }),
    annotations: { readOnlyHint: false, destructiveHint: false } }, async ({ slot_id, page_id, frame_id, region_ref, name }) => {
    try {
      if (scope.kind === 'slot' && slot_id !== scope.slotId) {
        throw new SlotError('slot_scope_mismatch', 'Scoped slot token is restricted to its assigned slot.')
      }
      const page = slots.page(slot_id, page_id)
      const frame = region_ref ? await stateFrame(page, frame_id) : undefined
      const stamp = page.observationStamp()
      const shot = region_ref && frame ? await page.screenshotStateRegion(frame, region_ref) : { ...await page.screenshot(), region: undefined }
      const screenshot_id = page.rememberScreenshot(stamp.navigation, shot.region ?? {
        x: 0, y: 0, width: shot.geometry.width, height: shot.geometry.height
      })
      if (name !== undefined && !settings.saveScreenshot) throw new Error('This host does not provide screenshot storage.')
      const saved = await settings.saveScreenshot?.(shot.data, name)
      return { content: [
        { type: 'text', text: JSON.stringify({ slot_id, page_id, screenshot_id, ...saved, ...shot.geometry, ...(shot.region ? { frame_id: frame, region: shot.region } : {}) }) },
        { type: 'image', mimeType: 'image/png', data: shot.data }
      ] }
    } catch (error) {
      return failure(error)
    }
  })
  register('hit_test_page', 'Describe the current same-origin DOM at one point of a recent page or region screenshot.',
    pageTarget.extend({ screenshot_id: z.uuid(), ...point.shape }), args =>
      slots.page(args.slot_id, args.page_id).screenshotHit(args.screenshot_id, args.x, args.y))
  register('harness_status', 'Read named browser-harness connection state for one managed page.',
    pageTarget, (args) => ({ ...args, ...harness.status(slots.page(args.slot_id, args.page_id)) }))
  register('harness_inspect', 'Use the installed browser-harness package to read page and target discovery.',
    pageTarget, async (args) => ({ ...args, ...await harness.inspect(slots.page(args.slot_id, args.page_id)) }))
  register('harness_click', 'Use the installed browser-harness package for one gated CSS-coordinate click.',
    pageTarget.extend(point.shape), (args) => harness.click(slots, args.slot_id, args.page_id, args.x, args.y))
  if (packs) {
    register('read_capability_tool_notes','Explicitly look up personal capability display names by tool ID or search text.',
      z.strictObject({tool_name:noteToolName.optional(),query:z.string().trim().max(160).optional()}),async ({tool_name,query}) => {
        const text = query?.toLocaleLowerCase()
        return Object.fromEntries(Object.entries(await packs.notes.list()).filter(([id,note]) =>
          (!tool_name || id === tool_name) && (!text || id.toLocaleLowerCase().includes(text) || note.toLocaleLowerCase().includes(text))))
      },{readOnly:true})
    register('set_capability_tool_note','Set a personal capability display name when requested. An empty note clears the display name.',
      z.strictObject({tool_name:noteToolName,note:noteText}),async ({tool_name,note}) => {
        const saved = await packs.setToolNote(tool_name,note)
        return {tool_name,note:saved[tool_name] ?? null}
      },{nonDestructive:true})
    register('list_capability_packs', 'List installed packs. catalog_only omits tool lists. pack_ids limits details to the requested packs.',
      z.strictObject({catalog_only:z.boolean().optional(),pack_ids:packIds.optional()}), ({catalog_only,pack_ids}) => {
        const matches = packs.list().filter(pack => pack_ids === undefined || pack_ids.includes(pack.id))
        const visible = catalog_only ? matches.map(({id,name,version,description,kind,platform,status,enabled}) =>
          ({id,name,version,description,kind,platform,status,enabled})) : matches
        return {directory:packs.rootDirectory,platforms:packs.availablePlatforms(),packs:visible,transports:PACK_SHARE_TRANSPORTS}
      })
    register('reload_capability_packs', 'Reload installed capability packs in place. Lists the active versions and verification results. Subsequent MCP requests use the refreshed tools.',
      z.strictObject({}), async () => {
        const start = performance.now()
        const loaded = await packs.reload()
        return { elapsed_ms: Math.round(performance.now() - start),
          packs: loaded.map(({ id, version, status, tools, error }) => ({ id, version, status, tools, error })) }
      }, { nonDestructive: true })
    registeringSiteTools = true
    packs.registerActiveSitePacks({ slots, localWosLogin, SlotError, registerTool: register },
      allowedSites)
  }
  return mcp
}

async function jsonBody(req: IncomingMessage) {
  const parts: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 1048576) throw new Error('MCP request exceeds 1 MiB')
    parts.push(chunk)
  }
  return JSON.parse(Buffer.concat(parts).toString('utf8'))
}

export async function listenMcp(slots: Slots, harness: Harness, port: number | readonly number[], token: string, settings: SettingsOperations, localWosLogin?: string, recordings?: RecordingOperations, leases = new SlotLeaseRegistry(), packs?: PackRegistry, production?:ProductionAccess) {
  const secret = Buffer.from('Bearer ' + token)
  const server = createServer(async (req, res) => {
    const headers = req.headers
    const expectedHost = '127.0.0.1:' + boundPort
    if (headers.host !== expectedHost || headers.origin) {
      res.writeHead(403).end()
      return
    }
    if (req.url !== '/mcp') {
      res.writeHead(404).end()
      return
    }
    const authHeader = headers.authorization ?? ''
    const supplied = Buffer.from(authHeader)
    let scope: McpAuthScope | null = null
    if (supplied.length === secret.length && timingSafeEqual(supplied, secret)) {
      scope = { kind: 'master' }
    } else {
      const slotScope = leases.authenticate(authHeader)
      if (slotScope && slots.snapshot(false).slots.some((item) => item.slot_id === slotScope.slotId)) {
        scope = slotScope
      } else if (slotScope) {
        leases.clearSlot(slotScope.slotId)
      }
    }
    if (!scope) {
      res.writeHead(401, { 'WWW-Authenticate': 'Bearer', 'Content-Type': 'application/json' }).end(
        JSON.stringify({ error: 'unauthorized', code: 'slot_lease_revoked_or_invalid' })
      )
      return
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST' }).end()
      return
    }
    const protocol = toolsFor(slots, harness, settings, localWosLogin, recordings, leases, scope, packs,production)
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    try {
      const body = await jsonBody(req)
      await protocol.connect(transport)
      await transport.handleRequest(req, res, body)
    } catch {
      if (!res.headersSent) res.writeHead(400, { 'Content-Type': 'application/json' })
      if (!res.writableEnded) res.end(JSON.stringify({
        jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Invalid MCP request' }
      }))
    } finally {
      await protocol.close()
    }
  })
  let boundPort = 0
  const candidates = typeof port === 'number' ? [port] : port
  // Bind directly to avoid racing another process between a probe and listen().
  for (const [index, candidate] of candidates.entries()) {
    try {
      server.listen(candidate, '127.0.0.1')
      await once(server, 'listening')
      break
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (index === candidates.length - 1 || (code !== 'EADDRINUSE' && code !== 'EACCES')) throw error
    }
  }
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Could not determine the MCP listener port.')
  boundPort = address.port
  return {
    url: 'http://127.0.0.1:' + boundPort + '/mcp',
    leases,
    dispatchProduction: (actor:RemoteActor,rpc:Record<string,unknown>) => {
      if (!production) throw Error('Production access is disabled')
      // Accept v0.1.33 clients that already obtained a task and expect replay protection.
      const connectorReceipt=z.object({method:z.literal('tools/call'),params:z.object({name:z.literal('run_connector_operation'),
        arguments:z.object({task_id:z.uuid(),operation_id:z.uuid(),input:z.object({})})})}).safeParse(rpc).success
      return dispatchProduction(toolsFor(slots,harness,settings,localWosLogin,undefined,undefined,{kind:'master'},packs,{...production,actor,connectorReceipt}),rpc)
    },
    close: () => { server.close(); server.closeAllConnections() }
  }
}
