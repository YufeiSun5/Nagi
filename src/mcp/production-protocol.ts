import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { SlotError } from '../slots/write-gate'
import type { ProductionTasks, RemoteActor } from './production-tasks'

export type ProductionAccess = {tasks:ProductionTasks;actor?:RemoteActor;connectorReceipt?:boolean;users(action:unknown):Promise<unknown>;browserBusy():boolean;
  status():unknown;pair(origin:string,code:string):Promise<unknown>}
// Business-specific operations keep their existing host-side WOS task and object authorization.
const businessWrites = new Set(['wos_layout','wos_page_create','wos_calculation_property_roundtrip','wos_worker_save',
  'wos_page_assemble','wos_page_state','wos_frontend_editor_stage','wos_client_screen_confirm','wos_navigate_modeling_group','wos_guide_desktop'])
const reads = new Set(['list_slots','list_capability_packs','get_nagi_settings','read_capability_tool_notes','inspect_wos_seat',
  'wos_project_directory_identity','wos_verify_identity','wos_observe_login','wos_frontend_editor_inspect','wos_client_screen_selection',
  'list_workflow_tools','list_seat_browser_extensions'])
export function productionMode(name:string) {
  if (name==='list_connector_connections') return 'read'
  if (name==='run_connector_operation') return 'write'
  if (reads.has(name)) return 'read'
  if (businessWrites.has(name) || name === 'set_capability_tool_note') return 'write'
  return undefined
}
export function writeResource(name:string,args:Record<string,unknown>) {
  if (name==='run_connector_operation') return 'connection:'+args.connection_id
  if (name==='install_connector_plugin' || name==='configure_connector_connection') return 'connector_setup'
  return name === 'set_capability_tool_note' ? 'note:'+args.tool_name : 'browser'
}
const resource = z.union([z.literal('browser'),z.string().regex(/^note:[a-zA-Z0-9_.-]{1,128}$/),z.string().regex(/^connection:[a-f0-9-]{36}$/)])
const userAction=z.discriminatedUnion('op',[
  z.object({op:z.literal('list')}),
  z.object({op:z.literal('create'),username:z.string().min(1).max(100),password:z.string().min(12).max(200)}),
  z.object({op:z.enum(['enable','disable','sessions','revoke']),id:z.uuid()}),
  z.object({op:z.literal('revoke-session'),id:z.uuid(),session:z.uuid()})
])
export function productionControls(mcp:McpServer,access:ProductionAccess) {
  const {actor,tasks}=access
  const call=async (fn:()=>unknown) => {
    try {return {content:[{type:'text' as const,text:JSON.stringify(await fn())}]}}
    catch(e) {return {isError:true,content:[{type:'text' as const,text:JSON.stringify({
      code:e instanceof SlotError ? e.code : 'operation_failed',message:(e as Error).message})}]}}
  }
  if (!actor) {
    mcp.registerTool('get_production_relay',{description:'Read the local device pairing and connection status.',inputSchema:{}},
      ()=>call(()=>access.status()))
    mcp.registerTool('pair_production_relay',{description:'Pair this device with its HTTPS relay using a single-use pairing code.',inputSchema:{origin:z.url(),code:z.string().min(12).max(128)}},
      ({origin,code})=>call(()=>access.pair(origin,code)))
  }
  mcp.registerTool('list_production_tasks',{description:'List task owners and unresolved writes.',inputSchema:{}},
    ()=>call(()=>({tasks:tasks.list(),unknown:tasks.unknown()})))
  if (actor) mcp.registerTool('claim_production_task',{description:'Acquire a resource before editing. Use browser for WOS or note:<tool name> for a capability note.',inputSchema:{resource}},
    ({resource})=>call(()=>{
      if (resource==='browser' && access.browserBusy()) throw new SlotError('resource_busy','An existing seat has a local operator')
      return tasks.claim(actor,resource)
    }))
  mcp.registerTool('release_production_task',{description:'Release a completed task. Local master can reclaim a task.',inputSchema:{task_id:z.uuid()}},
    ({task_id})=>call(()=>tasks.release(task_id,actor)))
  mcp.registerTool('get_production_operation',{description:'Look up a write receipt after a disconnect.',inputSchema:{operation_id:z.uuid()}},
    ({operation_id})=>call(()=>tasks.receipt(operation_id,actor)))
  mcp.registerTool('handover_production_task',{description:'Pass a task to an active login session. The previous task ID expires.',inputSchema:{task_id:z.uuid(),user:z.uuid(),session:z.uuid()}},
    ({task_id,user,session})=>call(async()=>{
      const sessions=await access.users({op:'sessions',id:user}) as {id:string}[]
      const users=await access.users({op:'list'}) as {id:string;username:string;enabled:boolean}[]
      const member=users.find(u=>u.id===user && u.enabled)
      if (!member || !sessions.some(s=>s.id===session)) throw new SlotError('session_unavailable','Choose an active member session')
      return tasks.handover(task_id,actor,{user,session,name:member.username})
    }))
  mcp.registerTool('manage_mcp_users',{description:'List or manage users and login sessions of the paired instance.',inputSchema:{action:userAction}},
    ({action})=>call(()=>access.users(action)))
  if (!actor) mcp.registerTool('confirm_production_reconciliation',{description:'Acknowledge an unknown write after manually verifying its business result.',inputSchema:{operation_id:z.uuid()}},
    ({operation_id})=>call(()=>{tasks.reconcile(operation_id);return {confirmed:true}}))
}
export async function dispatchProduction(protocol:McpServer,rpc:Record<string,unknown>) {
  const transport=new WebStandardStreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true})
  try {
    await protocol.connect(transport)
    const res=await transport.handleRequest(new Request('https://nagi.invalid/mcp',{method:'POST',
      headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream'},body:JSON.stringify(rpc)}))
    return {status:res.status,result:res.status===202 ? undefined : await res.json()}
  } finally {await protocol.close()}
}
