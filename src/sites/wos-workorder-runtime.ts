import { z } from 'zod'
import type { Page } from '../browser/page'
import { SlotError } from '../slots/write-gate'

export const jointRuntimeScope = z.object({
  app_object: z.string().min(1).max(80), calculation_guid: z.uuid(),
  model_version: z.literal('0'), space_time_guid: z.uuid()
}).strict()
type Scope = z.infer<typeof jointRuntimeScope>
const native = jointRuntimeScope.extend({
  status: z.literal('runtime-visible'), runtime_id: z.string().regex(/^[1-9][0-9]{0,19}$/),
  runtime_guid: z.uuid(), cloud_id: z.number().int().min(0).max(2147483647), area_id: z.number().int().min(0).max(2147483647)
})
type Read = z.infer<typeof native>
type RuntimeAction = 'precheck' | 'observe'
type NameStatus = { status: 'runtime-name-clear' | 'runtime-name-conflict' }
type Probe = { row: Read | NameStatus; point: { x: number; y: number }; document: number } | { ambiguity: true } | null

export function runtimeSnapshot(origin: string, scope: Scope, action: RuntimeAction = 'observe') {
  return `(() => {
    if (location.origin !== ${JSON.stringify(origin)}) return null;
    const expected = ${JSON.stringify(scope)};
    const components = [], seen = new Set();
    const visible = node => node?.nodeType === 1 && node.getClientRects().length &&
      node.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && !node.closest('[hidden],[aria-hidden=true]');
    const mountedElement = component => component?.vnode?.el?.nodeType === 1 ? component.vnode.el : component?.subTree?.el;
    function walk(vnode) {
      if (!vnode || seen.has(vnode)) return;
      seen.add(vnode);
      const instance = vnode.component;
      if (instance) { components.push(instance); walk(instance.subTree); }
      if (Array.isArray(vnode.children)) for (const child of vnode.children) walk(child);
    }
    for (const root of document.querySelectorAll('*')) if (root.__vue_app__) walk(root._vnode);
    const views = components.filter(component => component.type?.__name === 'AppView' && visible(mountedElement(component)));
    if (views.length !== 1) return views.length > 1 ? { ambiguity: true } : null;
    const view = views[0], space = view.props.spacetime;
    if (space?.guid !== expected.space_time_guid) return null;
    const viewNode = mountedElement(view);
    const cards = components.filter(component => component.type?.__name === 'DataItem' &&
      viewNode.contains(mountedElement(component)) && visible(mountedElement(component)));
    const matching = cards.filter(component => component.props?.data?.name === expected.app_object);
    if (${JSON.stringify(action)} === 'precheck') {
      if (matching.length > 0) {
        const rect = viewNode.getBoundingClientRect();
        const point = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
        return { row: {status: 'runtime-name-conflict'}, point, document: performance.timeOrigin };
      }
      const pagers = components.filter(component =>
        (component.type?.name === 'ElPagination' || component.type?.__name === 'ElPagination') &&
        viewNode.contains(mountedElement(component)) && visible(mountedElement(component)));
      const filters = [...viewNode.querySelectorAll('input[type=text]')].filter(input => visible(input) && !input.readOnly);
      if (space.curAu?.guid || pagers.length !== 1 || pagers[0].props.total !== cards.length ||
          !filters.length || filters.some(input => input.value && input.value !== expected.app_object) ||
          cards.some(card => card.props.isLoading) ||
          [...viewNode.querySelectorAll('.el-loading-mask')].some(visible)) return null;
      const rect = viewNode.getBoundingClientRect();
      const point = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      if (!viewNode.contains(document.elementFromPoint(point.x, point.y))) return null;
      return { row: {status: 'runtime-name-clear'}, point, document: performance.timeOrigin };
    }
    if (matching.length !== 1) return matching.length > 1 ? { ambiguity: true } : null;
    const card = matching[0], data = card.props.data, node = mountedElement(card);
    const rect = node.getBoundingClientRect();
    const point = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    if (!node.contains(document.elementFromPoint(point.x, point.y)) || card.props.isLoading ||
        data.objtype !== 21001 || data.runstatus !== 2 || data.runStatus !== 2 ||
        data.spaceTimeGUID !== expected.space_time_guid || data.modelguid !== expected.calculation_guid ||
        String(data.modelVersion) !== expected.model_version ||
        !Number.isInteger(view.props.cloudid) || !Number.isInteger(space.areaid)) return null;
    return { row: { status: 'runtime-visible', app_object: data.name, runtime_id: String(data.id), runtime_guid: data.guid,
      calculation_guid: data.modelguid, model_version: String(data.modelVersion), space_time_guid: data.spaceTimeGUID,
      cloud_id: view.props.cloudid, area_id: space.areaid }, point, document: performance.timeOrigin };
  })()`
}

export async function readWorkOrderRuntime(page: Page, origin: string, scope: Scope, action: RuntimeAction = 'observe') {
  const stamp = page.observationStamp()
  const expression = runtimeSnapshot(origin, scope, action)
  const frames = (await page.frameList()).filter(frame => URL.parse(frame.url)?.origin === origin)
  if (frames.length > 32) throw new SlotError('backend_debug_runtime_scope_ambiguous', 'Too many runtime surfaces.')
  const probes = await Promise.all(frames.map(async frame => ({
    frame: frame.id, candidate: await page.evaluateInFrame<Probe>(frame.id, expression)
  })))
  if (probes.some(probe => probe.candidate && 'ambiguity' in probe.candidate)) {
    throw new SlotError('backend_debug_runtime_scope_ambiguous', 'The candidate native App view or object was not unique.')
  }
  const matches = probes.filter(probe => probe.candidate)
  const same = matches[0]
  if (matches.length !== 1 || !same.candidate || !('row' in same.candidate)) {
    return { status: 'runtime-unverified' as const }
  }
  const initial = same.candidate
  const owner = await page.frameOwnerHit(same.frame, origin, initial.point)
  const current = await page.evaluateInFrame<Probe>(same.frame, expression)
  const after = page.observationStamp()
  if (!owner.point || !current || !('row' in current) || current.document !== initial.document ||
      JSON.stringify(current.row) !== JSON.stringify(initial.row) || current.point.x !== initial.point.x ||
      current.point.y !== initial.point.y || stamp.navigation !== after.navigation || stamp.url !== after.url ||
      page.dialog() || page.state().site_notice?.blocking) return { status: 'runtime-unverified' as const }
  if (action === 'precheck' && current.row.status !== 'runtime-visible') {
    return { ...current.row, frame_id: same.frame }
  }
  return { ...native.parse(current.row), frame_id: same.frame }
}
