import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Page } from '../browser/page'
import { SlotError } from '../slots/write-gate'

const nativeId = z.string().regex(/^[1-9][0-9]{0,19}$/)
const label = z.string().min(1).max(180).refine(value => !/[\u0000-\u001f\u007f]/.test(value))
export const blueRuntimeAuthority = z.object({
  client: z.object({ resource: label, id: nativeId, guid: z.uuid(), name: label }).strict(),
  leaf: z.object({ id: nativeId, guid: z.uuid() }).strict(),
  screen: z.object({ id: label, name: label, source_file_id: nativeId, source_file_guid: z.uuid(),
    registered_source_version: z.number().int().nonnegative() }).strict()
}).strict()
type Authority = z.infer<typeof blueRuntimeAuthority>
type Frame = { id: string; url: string; parentId?: string }

export function blueRuntimeBlocked(reason: string) {
  return new SlotError('wos_blue_runtime_' + reason, 'The leased desktop client or its mounted screen could not be verified.')
}

function address(frame: Frame, origin: string) {
  const url = URL.parse(frame.url)
  if (url?.origin !== origin || url.username || url.password) return null
  try {
    if (/client\/debugger|\bdebugger\b/i.test(decodeURIComponent(url.search + url.hash))) return null
  } catch { return null }
  return url
}

const filePath = /^\/api\/v1\/GetFileContent\/(?:[0-9]+\/){3}([a-f0-9-]{36})_([1-9][0-9]{0,9})\/index\.html$/

export function publicFrameInventory(frames: Frame[], origin: string) {
  if (frames.length > 48 || new Set(frames.map(frame => frame.id)).size !== frames.length) throw blueRuntimeBlocked('frame_scope_invalid')
  const roots = frames.filter(frame => !frame.parentId)
  if (roots.length !== 1 || address(roots[0], origin)?.pathname !== '/') throw blueRuntimeBlocked('desktop_root_required')
  const root = roots[0]
  const shells = frames.filter(frame => frame.parentId === root.id &&
    /^\/public\/(?:index\.html)?$/.test(address(frame, origin)?.pathname ?? ''))
  if (shells.length > 1) throw blueRuntimeBlocked('public_shell_ambiguous')
  const shell = shells[0]
  const mounted = shell ? frames.flatMap(frame => {
    const resource = filePath.exec(address(frame, origin)?.pathname ?? '')
    if (frame.parentId !== shell.id || !resource || !z.uuid().safeParse(resource[1]).success) return []
    return [{ frame, resourceGuid: resource[1], resourceVersion: Number(resource[2]) }]
  }) : []
  return { root, shell, mounted }
}

type Desktop = { status: 'card' | 'selected'; cardVisible: boolean }

function desktopExpression(a: Authority, origin: string) {
  return `(() => {
    const a=${JSON.stringify(a)};
    if(window!==top || location.origin!==${JSON.stringify(origin)} || location.pathname!=='/')return null;
    const shown=e=>{const s=getComputedStyle(e),r=e.getBoundingClientRect();return r.width>0&&r.height>0&&
      s.display!=='none'&&s.visibility!=='hidden'&&!e.closest('[aria-hidden="true"]');};
    if([...document.querySelectorAll('.el-dialog,.el-message-box,.el-message--error,[role="alertdialog"]')].some(shown))return null;
    const hosts=document.querySelectorAll('*');if(hosts.length>12000)return null;
    const seen=new Set(),stores=new Set(),queue=[];
    for(const host of hosts)if(host.__vue_app__&&host._vnode)queue.push(host._vnode);
    while(queue.length){
      const node=queue.pop();if(!node||typeof node!=='object'||seen.has(node))continue;
      seen.add(node);if(seen.size>8000)return null;
      const c=node.component,s=c?.proxy?.fuStore||c?.setupState?.fuStore;
      if(Array.isArray(s?.appUnits))stores.add(s);
      if(c?.subTree)queue.push(c.subTree);
      if(Array.isArray(node.children))for(const child of node.children)queue.push(child);
    }
    if(stores.size!==1)return null;
    const store=stores.values().next().value;
    const units=store.appUnits.filter(unit=>unit.guid===a.client.guid && unit.name===a.client.name && unit.spacetimeGuid===a.leaf.guid);
    if(units.length!==1 || store.appUnits.filter(unit=>unit.guid===a.client.guid).length!==1)return null;
    const cards=[...document.querySelectorAll('div.data-item.card-item[title]')].filter(e=>e.title===a.client.name&&shown(e));
    if(cards.length>1)return null;
    if(store.curId===a.client.guid)return {status:'selected',cardVisible:cards.length===1};
    if(store.appUnits.filter(unit=>unit.name===a.client.name).length!==1)return null;
    return cards.length===1?{status:'card',cardVisible:true}:null;
  })()`
}

export function blueDesktopCardGuard(authority: Authority, origin: string) {
  return `(${desktopExpression(authority, origin)})?.status==='card'`
}

type MountedScreen = { sourceFuId: string; scripts: string[] | null; x: number; y: number }

function screenExpression(a: Authority, origin: string, expectedPath: string) {
  return `(() => {
    if(window===top||location.origin!==${JSON.stringify(origin)}||location.pathname!==${JSON.stringify(expectedPath)}||
      !window.frameElement||parent.location.origin!==location.origin||!/^\\/public\\/(?:index\\.html)?$/.test(parent.location.pathname))return null;
    try {
      if([location,parent.location].some(url=>/client\\/debugger|\\bdebugger\\b/i.test(decodeURIComponent(url.search+url.hash))))return null;
    } catch {return null;}
    const shown=e=>{const s=getComputedStyle(e),r=e.getBoundingClientRect();return r.width>0&&r.height>0&&
      s.display!=='none'&&s.visibility!=='hidden'&&!e.closest('[aria-hidden="true"]');};
    const views=[...document.querySelectorAll('#pageView')].filter(e=>shown(e)&&e.__vue__?.data?.pageProperty?.name===${JSON.stringify(a.screen.name)});
    if(views.length!==1)return null;
    const element=views[0],model=element.__vue__,sourceFuId=window.frameElement.dataset.fuObjID;
    const rect=element.getBoundingClientRect(),x=(Math.max(0,rect.left)+Math.min(innerWidth,rect.right))/2,
      y=(Math.max(0,rect.top)+Math.min(innerHeight,rect.bottom))/2;
    if(!element.contains(document.elementFromPoint(x,y))||typeof sourceFuId!=='string')return null;
    const controls=element.querySelectorAll('*');if(controls.length>12000)return {sourceFuId,scripts:null,x,y};
    const scripts=new Set(),seen=new Set(),queue=[];
    let links=model.data?.linkMng;
    try {links=model.linkMng?.objectToJson?.()??links;} catch {/* Use the read-only backing links if the adapter cannot serialize. */}
    if(!links||typeof links!=='object')return {sourceFuId,scripts:null,x,y};
    queue.push(links);
    for(const node of controls)if(node.closest('#pageView')===element&&node.__vue__?.propData?.UIName)
      queue.push(node.__vue__.propData.linkList);
    let size=0;
    while(queue.length){
      const row=queue.pop();if(!row||typeof row!=='object'||seen.has(row))continue;
      seen.add(row);if(seen.size>4000)return {sourceFuId,scripts:null,x,y};
      if(typeof row.script==='string'&&row.script.trim()&&!scripts.has(row.script)){
        size+=row.script.length;if(scripts.size>=48||size>480000)return {sourceFuId,scripts:null,x,y};scripts.add(row.script);
      }
      for(const child of Object.values(row))if(child&&typeof child==='object')queue.push(child);
    }
    return {sourceFuId,scripts:[...scripts],x,y};
  })()`
}

function digestScripts(scripts: string[] | null) {
  // Match WOS's source archive canonicalization. Runtime source never leaves the site adapter.
  if (!scripts?.length || scripts.some(text => text.includes('\0'))) return []
  const digest = (text: string) => createHash('sha256')
    .update(text.replace(/^\uFEFF/, '').normalize('NFC').replace(/\r\n?/g, '\n').replace(/\n+$/, '') + '\n').digest('hex')
  return [...new Set(scripts.map(digest))].sort()
}

export async function readBlueClientRuntime(page: Page, origin: string, authority: Authority) {
  if (page.openerId || page.dialog() || page.state().site_notice?.blocking) throw blueRuntimeBlocked('desktop_root_required')
  const before = await page.frameList()
  const { root, shell, mounted } = publicFrameInventory(before, origin)
  const state = await page.evaluateInFrame<Desktop | null>(root.id, desktopExpression(authority, origin))
  if (!state) throw blueRuntimeBlocked('desktop_client_unverified')
  const common = { provider: 'nagi', site_actions_dispatched: 0, client: authority.client, deployment_leaf: authority.leaf,
    desktop_frame_id: root.id }
  if (state.status === 'card') return { ...common, status: 'desktop-card-observed' as const,
    card: { selector: `div.data-item.card-item[title=${JSON.stringify(authority.client.name)}]`, title: authority.client.name },
    desktop_selected: false }

  if (!shell || mounted.length === 0 || mounted.length > 12) throw blueRuntimeBlocked('public_screen_unverified')
  const hits = []
  for (const item of mounted) {
    const observed = await page.evaluateInFrame<MountedScreen | null>(item.frame.id,
      screenExpression(authority, origin, new URL(item.frame.url).pathname))
    if (observed) hits.push({ item, observed })
  }
  if (hits.length !== 1) throw blueRuntimeBlocked('public_screen_unverified')
  const [{ item, observed }] = hits
  if (!nativeId.safeParse(observed.sourceFuId).success || await page.frameOwnerHit(item.frame.id, origin,
    { x: observed.x, y: observed.y }).then(hit => Boolean(hit.code))) throw blueRuntimeBlocked('public_screen_owner_unverified')
  const current = await page.evaluateInFrame<Desktop | null>(root.id, desktopExpression(authority, origin))
  const frames = await page.frameList()
  if (current?.status !== 'selected' || page.dialog() || page.state().site_notice?.blocking ||
      ![root, shell, item.frame].every(wanted => frames.some(frame => frame.id === wanted.id &&
        frame.parentId === wanted.parentId && frame.url === wanted.url))) throw blueRuntimeBlocked('public_screen_changed')
  const source = digestScripts(observed.scripts)
  return { ...common, status: 'blue-runtime-observed' as const, desktop_selected: true, public_shell_frame_id: shell.id,
    screen: { ...authority.screen, frame_id: item.frame.id, runtime_fu_id: observed.sourceFuId },
    app_resource: { guid: item.resourceGuid, version: item.resourceVersion },
    running_source: { status: source.length ? 'digest-observed' : 'file-version-only', sha256: source } }
}
