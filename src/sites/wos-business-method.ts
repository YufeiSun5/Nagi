import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import type { Page } from '../browser/page'
import { SlotError } from '../slots/write-gate'
import { businessMethodName } from './editor-probe'

// 宿主按冻结接口核对；编辑器只接收已支持的内部帮助方法签名。
const internalSignatures: Record<string, readonly [string, string]> = {
  __AlarmNativeOK: ['int32 ret,stringMap<var> output', 'bool'],
  __AlarmDateKey: ['string text', 'int32'],
  __AlarmRecordID: ['string text', 'uint64'],
  __AlarmIsSpace: ['int32 code', 'bool'],
  __AlarmStorageProof: ['stringMap<var> param,stringMap<var> target,uint64[] ids,stringMap<var> expected', 'string']
}
export const businessDefinitionAuthority = z.strictObject({
  engine: z.literal('monaco'), operation: z.literal('define-business-method'), object_id: businessMethodName,
  name: z.string().min(1).max(160), calculation_guid: z.uuid(), worker_version: z.literal('0'), operation_id: z.uuid(),
  parameter: z.string().min(1).max(200), return_type: z.enum(['string', 'bool', 'int32', 'uint64']), claimed: z.boolean()
}).refine(value => {
  if (value.parameter === 'stringMap<var> request' && value.return_type === 'string') return true
  if (!Object.hasOwn(internalSignatures, value.object_id)) return false
  const [parameter, result] = internalSignatures[value.object_id]
  return value.parameter === parameter && value.return_type === result
})

type Authority = z.infer<typeof businessDefinitionAuthority>
type Evidence = { matches: number; dialog: boolean; point: { x: number; y: number } | null; epoch: number }
type Action = 'read' | 'open' | 'fill' | 'confirm'
const rejected = (code: string) => new SlotError(code, 'The exact business-method definition and its native controls could not be verified.')

function expression(origin: string, authority: Authority, action: Action, epoch?: number) {
  return `(() => {
    const expected = ${JSON.stringify({ origin, ...authority, action, epoch })};
    const url = new URL(location.href);
    if (url.origin !== expected.origin || url.pathname !== '/worker-space/index.html' ||
        JSON.stringify(url.searchParams.getAll('guid')) !== JSON.stringify([expected.calculation_guid]) ||
        JSON.stringify(url.searchParams.getAll('version')) !== JSON.stringify([expected.worker_version]) ||
        (expected.epoch !== undefined && performance.timeOrigin !== expected.epoch)) return null;
    const visible = node => !!node && node.getClientRects().length > 0 &&
      node.checkVisibility({visibilityProperty:true,opacityProperty:true}) && !node.closest('[hidden]');
    const labels = [...document.querySelectorAll('.wos-editor-edit-model')].filter(visible);
    const lists = [...document.querySelectorAll('.model-function-list')].filter(visible);
    if (labels.length !== 1 || labels[0].getAttribute('title') !== expected.name ||
        labels[0].innerText.trim() !== '当前模型: ' + expected.name || lists.length !== 1) return null;
    const owned = [...document.querySelectorAll('.dialog-add-function')].filter(visible);
    const modals = [...document.querySelectorAll('dialog[open],[role=alertdialog],[aria-modal=true],.el-message-box,.el-dialog')].filter(visible);
    if (owned.length > 1 || modals.some(node => !owned.length || !(node.contains(owned[0]) || owned[0].contains(node)))) return null;
    const matches = [...lists[0].querySelectorAll('.model-function-list-item .model-function-list-item-text')]
      .filter(item => visible(item) && item.innerText.trim() === expected.object_id).length;
    const hit = node => {
      if (!visible(node) || node.matches(':disabled,[aria-disabled=true],[aria-busy=true]')) return null;
      const {left,top,width,height} = node.getBoundingClientRect();
      const x = left + width / 2, y = top + height / 2;
      return node.contains(document.elementFromPoint(x,y)) ? {x,y} : null;
    };
    const panel = owned[0];
    const additions = [...document.querySelectorAll('.function-add')].filter(visible);
    const confirm = panel ? [...panel.querySelectorAll('.dialog-add-function-confirm')].filter(visible) : [];
    const button = panel ? confirm.length === 1 && confirm[0].innerText.trim() === '确定' ? confirm[0] : null :
      additions.length === 1 ? additions[0] : null;
    const point = hit(button) ?? (panel && expected.action !== 'confirm' ? hit(panel.querySelector('.dialog-add-function-name input')) : null);
    if (expected.action === 'open') {
      if (panel || matches || !point) return null;
      button.click();
    } else if (expected.action === 'fill' || expected.action === 'confirm') {
      if (!panel || matches || !point) return null;
      const fields = [ ['.dialog-add-function-name input',expected.object_id],
        ['.dialog-add-function-paramList input',expected.parameter], ['.dialog-add-function-returnType input',expected.return_type] ];
      const inputs = fields.map(([selector]) => [...panel.querySelectorAll(selector)].filter(visible));
      if (inputs.some(items => items.length !== 1 || !(items[0] instanceof HTMLInputElement) ||
          items[0].matches(':disabled,[readonly]'))) return null;
      if (expected.action === 'fill') {
        const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set;
        if (!set) return null;
        for (const [index,[input]] of inputs.entries()) {
          set.call(input,fields[index][1]);
          input.dispatchEvent(new Event('input',{bubbles:true}));
          input.dispatchEvent(new Event('change',{bubbles:true}));
        }
      }
      if (inputs.some(([input],index) => !input.isConnected || input.value !== fields[index][1])) return null;
      if (expected.action === 'confirm') button.click();
    }
    return {matches,dialog:!!panel,point,epoch:performance.timeOrigin};
  })()`
}

export async function defineBusinessMethod(page: Page, origin: string, frame: string, authority: Authority,
  authorize: (dispatch: boolean) => Promise<Authority>) {
  const start = page.observationStamp()
  const read = async (action: Action, epoch?: number): Promise<Evidence> => {
    const current = page.observationStamp()
    if (!current.ready || start.navigation !== current.navigation || start.url !== current.url || page.dialog() ||
        page.state().site_notice?.blocking) throw rejected('business_method_document_changed')
    const value = await page.evaluateInFrame<Evidence | null>(frame, expression(origin, authority, action, epoch))
    if (!value || value.matches > 1) throw rejected('business_method_target_unverified')
    return value
  }
  const found = await read('read')
  const receipt = { frame_id: frame, calculation_guid: authority.calculation_guid, method: authority.object_id, operation_id: authority.operation_id }
  if (authority.claimed) return { ...receipt, status: found.matches === 1 && !found.dialog ? 'method_visible' : 'outcome_unknown' }
  if (found.matches) throw rejected('business_method_already_present')
  const verifyPoint = async (sample: Evidence) => {
    if (!sample.point || (await page.frameOwnerHit(frame, origin, sample.point)).code) throw rejected('business_method_control_blocked')
  }
  await verifyPoint(found)
  if (!found.dialog) await read('open', found.epoch)
  let form = await read('read', found.epoch)
  for (let round = 0; !form.dialog && round < 15; round++) {
    await delay(65)
    form = await read('read', found.epoch)
  }
  if (!form.dialog) throw rejected('business_method_dialog_unverified')
  await verifyPoint(form)
  await read('fill', found.epoch)
  const consumed = await authorize(true)
  if (!consumed.claimed || JSON.stringify(consumed) !== JSON.stringify({ ...authority, claimed: true })) {
    throw rejected('business_method_definition_contract_changed')
  }
  await verifyPoint(await read('read', found.epoch))
  await read('confirm', found.epoch)
  for (let round = 0; round < 30; round++) {
    const current = await read('read', found.epoch)
    if (current.matches === 1 && !current.dialog) return { ...receipt, status: 'method_visible' }
    await delay(65)
  }
  return { ...receipt, status: 'outcome_unknown' }
}
