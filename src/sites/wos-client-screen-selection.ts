import { z } from 'zod'
import type { Diagnostics } from '../browser/diagnostics'
import type { Page } from '../browser/page'
import { SlotError } from '../slots/write-gate'

export const clientScreenSelectionAuthority = z.strictObject({
  operation_id: z.uuid(),
  frame_id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  client_guid: z.uuid(),
  source_group_guid: z.uuid(),
  source_model_id: z.string().regex(/^[1-9][0-9]{0,19}$/),
  source_model_guid: z.uuid(),
  page_name: z.string().regex(/^[^\p{Cc}/\\<>]{1,160}$/u),
  source_file_guid: z.uuid(),
  source_file_version: z.number().int().min(0).max(0x7fffffff)
})
type Authority = z.infer<typeof clientScreenSelectionAuthority>
type ScreenTarget = Pick<Authority, 'operation_id' | 'frame_id'>
type DocumentStamp = ReturnType<Page['observationStamp']>

const selectionForm = '[page-name="画面_添加"]'
const confirmationClaim = z.strictObject({ operation_id: z.uuid(), after: z.number().int().nonnegative() })

const hitWitness = z.strictObject({
  point: z.strictObject({ x: z.number().finite(), y: z.number().finite() }),
  timeOrigin: z.number().finite(),
  rowIndex: z.number().int().min(0).max(999)
})

export function clientScreenSelectionBlocked() {
  return new SlotError('wos_client_screen_selection_unverified',
    'The authorized WOS native screen selection could not be verified.')
}

export function requireClientScreenAuthority(reply: unknown, target: ScreenTarget) {
  const parsed = z.object({ status: z.literal('pass'), client_screen_selection: clientScreenSelectionAuthority }).safeParse(reply)
  if (!parsed.success) throw clientScreenSelectionBlocked()
  const permit = parsed.data.client_screen_selection
  if (permit.operation_id !== target.operation_id || permit.frame_id !== target.frame_id) throw clientScreenSelectionBlocked()
  return permit
}

export function sameClientScreenDocument(page: Page, baseline: DocumentStamp) {
  const current = page.observationStamp()
  return current.ready && !page.state().site_notice?.blocking && baseline.navigation === current.navigation &&
    baseline.privacy === current.privacy && baseline.url === current.url
}

function selectionSnapshot(origin: string, authority: Authority, confirmInDocument?: number) {
  return `(() => {
    if (location.origin !== ${JSON.stringify(origin)}) return null;
    const expected = ${JSON.stringify(authority)};
    const visible = node => {
      if (!node?.isConnected || node.closest('[hidden]')) return false;
      const rect = node.getBoundingClientRect(), style = getComputedStyle(node);
      return rect.width > 0 && rect.height > 0 && style.display !== 'none' &&
        style.visibility === 'visible' && style.opacity !== '0';
    };
    const parse = value => {
      if (typeof value !== 'string') return value;
      if (value.length > 4096) return null;
      try { return JSON.parse(value) } catch { return null }
    };
    const forms = [...document.querySelectorAll(${JSON.stringify(selectionForm)})].filter(visible);
    if (forms.length !== 1) return null;
    const form = forms[0];
    const wrappers = [...new Set([form, ...form.querySelectorAll('*')]
      .map(node => node.__vue__).filter(component => component?.variableMng))];
    if (wrappers.length !== 1) return null;
    const view = wrappers[0];
    const all = view.variableMng.getAll();
    if (!Array.isArray(all) || all.length > 512) return null;
    const variable = name => {
      const matches = all.filter(item => item?.objectToJson?.()?.varName === name);
      return matches.length === 1 ? matches[0].getValue() : null;
    };
    const group = parse(variable('currentGroup'));
    if (variable('客户端仓库GUID') !== expected.client_guid ||
        (group?.$guid || group?.guid) !== expected.source_group_guid ||
        (group?.$guid && group?.guid && group.$guid !== group.guid)) return null;

    // 原理：当前原生表格的 1001 源行带有 1005 文件 GUID 和版本；勾选模型只需另外核对身份。
    const tables = [...form.querySelectorAll('.el-table')].filter(visible);
    if (tables.length !== 1) return null;
    const table = tables[0];
    const nativeRows = table.__vue__?.data;
    if (!Array.isArray(nativeRows) || nativeRows.length > 1000) return null;
    const matches = nativeRows.filter(row => row && (row.$id === expected.source_model_id ||
      row.$guid === expected.source_model_guid || row.$name === expected.page_name));
    if (matches.length !== 1) return null;
    const row = matches[0], label = parse(row.$label1);
    const sameRow = entry => entry?.$id === expected.source_model_id &&
      entry?.$guid === expected.source_model_guid && entry?.$name === expected.page_name;
    if (!sameRow(row) || row.$type !== 1001 || label?.FUType !== '21' || label.type !== 1005 ||
        label.appGUID !== expected.source_file_guid || label.appVersion !== expected.source_file_version) return null;

    const managers = ['exampleTable', 'modelTable'].map(name => view.KMComponentsMng?.get(name));
    if (managers.some(component => !component ||
      (component.multipleSelectionRow != null && !Array.isArray(component.multipleSelectionRow)))) return null;
    const selected = managers.flatMap(component => component.multipleSelectionRow ?? []);
    if (selected.length !== 1 || !sameRow(selected[0])) return null;

    const rowIndex = nativeRows.indexOf(row);
    const domRows = [...table.querySelectorAll('.el-table__body-wrapper tbody > tr')].filter(visible);
    if (domRows.length !== nativeRows.length) return null;
    const checked = domRows.flatMap((entry, index) => [...entry.querySelectorAll('label.el-checkbox input[type="checkbox"]')]
      .filter(input => input.checked).map(() => index));
    if (checked.length !== 1 || checked[0] !== rowIndex ||
        ![...domRows[rowIndex].querySelectorAll('.cell')].some(cell => cell.textContent?.trim() === expected.page_name)) return null;

    const buttons = [...form.querySelectorAll('button')].filter(node =>
      visible(node) && node.textContent?.trim() === '确定');
    if (buttons.length !== 1) return null;
    const button = buttons[0];
    if (button.disabled || button.matches('.is-disabled,.is-loading,[aria-disabled="true"],[aria-busy="true"]')) return null;
    const bounds = button.getBoundingClientRect();
    const point = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
    ${confirmInDocument === undefined ? '' : `
    // 原理：在原生点击计算坐标时复验同一文档、同一按钮和每层父框架的实际命中。
    if (button !== element || performance.timeOrigin !== ${JSON.stringify(confirmInDocument)}) return null;
    let frameWindow = window, x = point.x, y = point.y;
    while (frameWindow !== frameWindow.top) {
      const owner = frameWindow.frameElement;
      if (!owner || frameWindow.parent.location.origin !== ${JSON.stringify(origin)} ||
          !owner.isConnected || owner.closest('[hidden]') ||
          !owner.checkVisibility({visibilityProperty: true, opacityProperty: true})) return null;
      const rect = owner.getBoundingClientRect();
      if (!rect.width || !rect.height || Math.abs(rect.width - owner.offsetWidth) > 1 ||
          Math.abs(rect.height - owner.offsetHeight) > 1) return null;
      x += rect.left + owner.clientLeft;
      y += rect.top + owner.clientTop;
      if (owner.ownerDocument.elementFromPoint(x, y) !== owner) return null;
      frameWindow = frameWindow.parent;
    }
    `}
    const hit = document.elementFromPoint(point.x, point.y);
    return hit && button.contains(hit) ? { point, timeOrigin: performance.timeOrigin, rowIndex } : null;
  })()`
}

async function readSelectionWitness(page: Page, origin: string, authority: Authority) {
  const before = page.observationStamp()
  if (!before.ready || URL.parse(before.url)?.origin !== origin || page.state().site_notice?.blocking) {
    throw clientScreenSelectionBlocked()
  }
  const frames = await page.frameList()
  const frame = frames.find(frame => frame.id === authority.frame_id)
  if (!frame || URL.parse(frame.url)?.origin !== origin) throw clientScreenSelectionBlocked()
  const expression = selectionSnapshot(origin, authority)
  const read = async () => {
    const proof = hitWitness.safeParse(await page.evaluateInFrame<unknown>(frame.id, expression))
    if (!proof.success) throw clientScreenSelectionBlocked()
    return proof.data
  }
  const initial = await read()
  const hit = await page.frameOwnerHit(frame.id, origin, initial.point)
  if (hit.code || !hit.point) throw clientScreenSelectionBlocked()
  const current = await read()
  if (!sameClientScreenDocument(page, before) || JSON.stringify(initial) !== JSON.stringify(current)) {
    throw clientScreenSelectionBlocked()
  }
  return current
}

export async function readClientScreenSelection(page: Page, origin: string, authority: Authority) {
  await readSelectionWitness(page, origin, authority)
  return {
    status: 'verified', frameId: authority.frame_id, operationId: authority.operation_id,
    clientGuid: authority.client_guid, sourceGroupGuid: authority.source_group_guid, nativeSelected: true,
    sourceRow: { id: authority.source_model_id, guid: authority.source_model_guid, name: authority.page_name, type: 1001 },
    sourceFile: { guid: authority.source_file_guid, type: 1005, version: authority.source_file_version },
    versionEvidence: 'native-table-label1', confirmAvailable: true
  }
}

export async function confirmClientScreenSelection(page: Page, journal: Pick<Diagnostics, 'cursor' | 'query'>,
  origin: string, permit: Authority, before: DocumentStamp, claim: (after: number) => Promise<unknown>,
  checkIdentity: () => Promise<void>) {
  const initial = await readSelectionWitness(page, origin, permit)
  if (!sameClientScreenDocument(page, before)) throw clientScreenSelectionBlocked()
  const afterSeq = journal.cursor
  const outcome = { operationId: permit.operation_id, frameId: permit.frame_id, afterSeq }

  // 原理：宿主持久保存只用一次的确认权和网络游标。领取应答丢失时，仍能用原游标核查。
  let reply: unknown
  try {
    reply = await claim(afterSeq)
    const current = requireClientScreenAuthority(reply, permit)
    const confirmation = z.object({ client_screen_confirmation: confirmationClaim }).parse(reply).client_screen_confirmation
    if (JSON.stringify(current) !== JSON.stringify(permit) || confirmation.operation_id !== permit.operation_id ||
        confirmation.after !== afterSeq) throw clientScreenSelectionBlocked()
  } catch {
    return { ...outcome, status: 'claim-unconfirmed' as const, dispatched: null }
  }

  let dispatchStarted = false
  try {
    await checkIdentity()
    const current = await readSelectionWitness(page, origin, permit)
    if (current.timeOrigin !== initial.timeOrigin || !sameClientScreenDocument(page, before)) throw clientScreenSelectionBlocked()
    await page.click({ selector: `${selectionForm} button`, text: '确定', role: 'button' }, permit.frame_id, () => {
      const existing = journal.query(afterSeq, 1200, page.id, 'request')
      if (existing.truncated || existing.events.some(event => event.frame_id === permit.frame_id &&
          event.method === 'POST' && event.url === `${origin}/api/v1/Create`) ||
          !sameClientScreenDocument(page, before)) throw clientScreenSelectionBlocked()
      dispatchStarted = true
    }, undefined, selectionSnapshot(origin, permit, initial.timeOrigin))
  } catch {
    return dispatchStarted ? { ...outcome, status: 'dispatch-unconfirmed' as const, dispatched: null } :
      { ...outcome, status: 'blocked-before-dispatch' as const, dispatched: false }
  }
  return { ...outcome, status: 'dispatched' as const, dispatched: true }
}
