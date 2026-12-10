import { z } from 'zod'
import { packIdSchema, toolDisableRuleSchema } from '../packs/registry'
import { noteToolName } from '../packs/tool-notes'
import { directShareAction } from '../shared/direct-share-settings'

// Only these shared desktop operations may be called by the local MCP transport.
const channels = [
  'copy-connection', 'workflow-directory', 'open-packs-directory', 'update-state', 'check-update',
  'cancel-update', 'install-update', 'connector-state', 'connector-admin', 'copy-connector-identity',
  'toggle-capability-pack', 'set-capability-tool-rule', 'uninstall-capability-pack', 'import-capability-pack',
  'export-capability-pack', 'export-product', 'preview-product-import', 'confirm-product-import',
  'cancel-product-import', 'lan-share', 'set-lan-share', 'share-product', 'preview-lan-product',
  'receive-lan-pack', 'media-list', 'media-delete', 'screenshot-action', 'recording-action', 'direct-share'
] as const
export type DesktopSettingChannel = (typeof channels)[number]
export const isDesktopSettingChannel = (channel: string): channel is DesktopSettingChannel =>
  channels.some(item => item === channel)
type Invoke = (channel: DesktopSettingChannel, ...args: unknown[]) => unknown
type Register = <Shape extends z.ZodRawShape>(name: string, description: string, schema: z.ZodObject<Shape>,
  handler: (args: z.infer<z.ZodObject<Shape>>) => unknown,
  annotations?: { readOnly?: boolean; nonDestructive?: boolean }) => void

const version = z.string().regex(/^\d{1,4}\.\d{1,4}\.\d{1,4}$/)
const plugin = z.string().regex(/^[a-z][a-z0-9-]{0,40}$/)
const packIds = z.array(packIdSchema).min(1).max(64)
const pin = z.string().regex(/^\d{4}$/)
const mediaKind = z.enum(['screenshot', 'recording'])
const mediaName = z.string().min(1).max(255).regex(/^[^/\\]+$/)

export function registerDesktopSettingsTools(register: Register, invoke: Invoke) {
  register('copy_nagi_mcp_configuration', 'Copy the local MCP configuration and token to the desktop clipboard in the requested format.',
    z.strictObject({ format: z.enum(['json', 'toml']).default('json') }), async ({ format }) => {
      await invoke('copy-connection', format)
      return { copied: true, format }
    }, { nonDestructive: true })
  register('open_nagi_settings_directory', 'Open the local workflow or Toolset directory in the system file manager.',
    z.strictObject({ directory: z.enum(['workflows', 'toolsets']) }), async ({ directory }) => {
      await invoke(directory === 'workflows' ? 'workflow-directory' : 'open-packs-directory')
      return { opened: true, directory }
    }, { nonDestructive: true })

  register('get_connector_settings', 'Read the installed connector versions, configured connections, identity names and HTTP gateway status.',
    z.strictObject({}), () => invoke('connector-state'), { readOnly: true })
  register('manage_connector_settings', 'Import or uninstall a connector, list ODBC drivers, remove a connection, manage identity codes or configure the HTTP listener. Identity codes are copied to the local clipboard.',
    z.strictObject({ action: z.discriminatedUnion('op', [
      z.strictObject({ op: z.literal('import') }),
      z.strictObject({ op: z.literal('uninstall'), plugin, version }),
      z.strictObject({ op: z.literal('drivers') }),
      z.strictObject({ op: z.literal('remove'), id: z.uuid() }),
      z.strictObject({ op: z.literal('issue'), id: z.uuid(), name: z.string().trim().min(1).max(100) }),
      z.strictObject({ op: z.literal('copy_identity'), id: z.uuid(), identity: z.uuid() }),
      z.strictObject({ op: z.literal('revoke'), id: z.uuid(), identity: z.uuid() }),
      z.strictObject({ op: z.literal('gateway'), enabled: z.boolean(), host: z.enum(['127.0.0.1', '0.0.0.0']), port: z.number().int().min(1).max(65535) })
    ]) }), async ({ action }) => {
      if (action.op === 'issue' || action.op === 'copy_identity') return invoke('copy-connector-identity', action)
      const result = await invoke('connector-admin', action)
      return result ?? await invoke('connector-state')
    })

  register('manage_nagi_toolsets', 'Enable or disable a Toolset, change a tool policy, uninstall, import, preview and confirm an import, or export with a native file dialog.',
    z.strictObject({ action: z.discriminatedUnion('op', [
      z.strictObject({ op: z.literal('set_enabled'), pack_id: packIdSchema, enabled: z.boolean() }),
      z.strictObject({ op: z.literal('set_tool_rule'), tool_name: noteToolName, rule: toolDisableRuleSchema.nullable() }),
      z.strictObject({ op: z.literal('uninstall'), pack_id: packIdSchema }),
      z.strictObject({ op: z.literal('import_pack') }),
      z.strictObject({ op: z.literal('preview_import') }),
      z.strictObject({ op: z.literal('confirm_import'), ticket: z.uuid(), activate_pack_ids: z.array(packIdSchema).max(64).optional() }),
      z.strictObject({ op: z.literal('cancel_import'), ticket: z.uuid() }),
      z.strictObject({ op: z.literal('export_pack'), pack_id: packIdSchema }),
      z.strictObject({ op: z.literal('export_product'), product_id: packIdSchema, pack_ids: packIds })
    ]) }), ({ action }) => {
      switch (action.op) {
        case 'set_enabled': return invoke('toggle-capability-pack', action.pack_id, action.enabled)
        case 'set_tool_rule': return invoke('set-capability-tool-rule', action.tool_name, action.rule)
        case 'uninstall': return invoke('uninstall-capability-pack', action.pack_id)
        case 'import_pack': return invoke('import-capability-pack')
        case 'preview_import': return invoke('preview-product-import')
        case 'confirm_import': return invoke('confirm-product-import', action.ticket, action.activate_pack_ids)
        case 'cancel_import': return invoke('cancel-product-import', action.ticket)
        case 'export_pack': return invoke('export-capability-pack', action.pack_id)
        case 'export_product': return invoke('export-product', action.product_id, action.pack_ids)
      }
    })
  register('get_nagi_lan_share', 'Read local Toolset sharing state and discovered LAN offers.',
    z.strictObject({}), () => invoke('lan-share'), { readOnly: true })
  register('manage_nagi_lan_share', 'Start or stop LAN Toolset sharing, receive a pack, or preview a product import using the sender’s PIN.',
    z.strictObject({ action: z.discriminatedUnion('op', [
      z.strictObject({ op: z.literal('receive') }),
      z.strictObject({ op: z.literal('stop') }),
      z.strictObject({ op: z.literal('share_pack'), pack_id: packIdSchema }),
      z.strictObject({ op: z.literal('share_product'), product_id: packIdSchema, pack_ids: packIds }),
      z.strictObject({ op: z.literal('accept_pack'), offer_id: z.uuid(), pin }),
      z.strictObject({ op: z.literal('preview_product'), offer_id: z.uuid(), pin })
    ]) }), ({ action }) => {
      switch (action.op) {
        case 'receive': return invoke('set-lan-share', 'receiver')
        case 'stop': return invoke('set-lan-share', 'off')
        case 'share_pack': return invoke('set-lan-share', 'sender', action.pack_id)
        case 'share_product': return invoke('share-product', action.product_id, action.pack_ids)
        case 'accept_pack': return invoke('receive-lan-pack', action.offer_id, action.pin)
        case 'preview_product': return invoke('preview-lan-product', action.offer_id, action.pin)
      }
    })
  register('manage_nagi_direct_share', 'Share Toolsets by inline code or WebRTC. Read status, create an offer, receive an offer, apply an answer, switch transfer modes or stop. Complete a received product preview with manage_nagi_toolsets.',
    z.strictObject({ action: directShareAction }), ({ action }) => invoke('direct-share', action))

  register('list_nagi_media_files', 'List screenshots or recordings saved by Nagi.',
    z.strictObject({ kind: mediaKind }), ({ kind }) => invoke('media-list', kind), { readOnly: true })
  register('manage_nagi_media_file', 'Open, reveal or delete a named Nagi media file, or open its folder. Get the filename from list_nagi_media_files.',
    z.strictObject({ kind: mediaKind, action: z.discriminatedUnion('op', [
      z.strictObject({ op: z.literal('folder') }),
      z.strictObject({ op: z.enum(['open', 'reveal', 'delete']), filename: mediaName })
    ]) }), async ({ kind, action }) => {
      const channel = kind === 'screenshot' ? 'screenshot-action' : 'recording-action'
      if (action.op === 'folder') {
        await invoke(channel, 'folder')
        return { opened: true }
      }
      const files = await invoke('media-list', kind) as { filename: string; path: string }[]
      const target = files.find(item => item.filename === action.filename)
      if (!target) throw Error('Media file not found')
      if (action.op === 'delete') return invoke('media-delete', kind, target.path)
      await invoke(channel, action.op, target.path)
      return { filename: target.filename, action: action.op }
    })
  register('get_nagi_update_status', 'Read the application version, available versions and update progress.',
    z.strictObject({}), () => invoke('update-state'), { readOnly: true })
  register('manage_nagi_update', 'Check for an update, cancel a download, or install a selected available version. Installation closes and restarts Nagi.',
    z.strictObject({ action: z.discriminatedUnion('op', [
      z.strictObject({ op: z.literal('check') }), z.strictObject({ op: z.literal('cancel') }),
      z.strictObject({ op: z.literal('install'), version })
    ]) }), ({ action }) => {
      if (action.op === 'install') return invoke('install-update', action.version)
      return invoke(action.op === 'check' ? 'check-update' : 'cancel-update')
    })
}
