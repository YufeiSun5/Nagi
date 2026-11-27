import { z } from 'zod'
import type { Page } from '../browser/page'
import { SlotError } from '../slots/write-gate'

const id = z.string().regex(/^[1-9][0-9]{0,19}$/).refine(value => BigInt(value) < 2n ** 64n)
export const projectDirectoryAuthority = z.object({
  resource: z.string().min(1).max(180), name: z.string().min(1).max(96), operationId: z.uuid()
}).strict()

const nativeIdentity = z.object({
  status: z.literal('observed'), name: z.string(), id, guid: z.uuid(),
  rootRepositoryName: z.string(), rootRepositoryId: id, rootRepositoryGuid: z.uuid(),
  source: z.literal('native-config-project-directory'), document: z.number().finite().positive(),
  nameColumn: z.number().int().min(1).max(24)
}).strict()
type Identity = z.infer<typeof nativeIdentity>

export function projectDirectorySnapshot(origin: string, projectName: string) {
  return `(() => {
    if (location.origin !== ${JSON.stringify(origin)}) return null;
    const wanted = ${JSON.stringify(projectName)};
    const visible = el => !!el?.getClientRects().length &&
      el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) &&
      !el.closest('[hidden],[aria-hidden=true]');
    const directories = [...document.querySelectorAll('[page-name="工程管理_框架页面"]')].filter(visible);
    if (directories.length !== 1 || [...document.querySelectorAll('.el-dialog,.el-message-box,[aria-modal=true]')].some(visible)) return null;
    const directory = directories[0];
    if (!directory.innerText.split(/\\r?\\n/).some(text => text.trim() === '工程目录') ||
        [...directory.querySelectorAll('.el-loading-mask,[aria-busy=true]')].some(visible)) return null;
    const tables = [...directory.querySelectorAll('.el-table')].filter(table =>
      visible(table) && [...table.querySelectorAll('thead th')].some(th => th.innerText.trim() === '工程名称'));
    if (tables.length !== 1) return null;
    const table = tables[0], rows = table.__vue__?.data;
    if (!Array.isArray(rows) || rows.length > 10000) return null;
    const matches = rows.filter(row => row?.projectname === wanted);
    if (matches.length !== 1) return null;
    const headers = [...table.querySelectorAll('.el-table__header-wrapper thead th')].filter(th => th.closest('.el-table') === table);
    const fields = headers.flatMap((header, index) => header.innerText.trim() === '工程名称' ? [index] : []);
    if (fields.length !== 1) return null;
    const visibleRows = [...table.querySelectorAll('.el-table__body-wrapper tbody > tr')].filter(row => {
      if (!visible(row) || row.closest('.el-table') !== table) return false;
      const cell = row.cells[fields[0]];
      if (!cell) return false;
      const label = cell.innerText.trim();
      if (label !== wanted) {
        const pieces = [...cell.querySelectorAll('span,div')].filter(visible).map(part => part.innerText.trim());
        if (!pieces.includes(wanted) || !pieces.includes('当前工程') ||
            !/^\\s*当前工程\\s*$/.test(label.startsWith(wanted) ? label.slice(wanted.length) : '')) return false;
      }
      return [...row.querySelectorAll('button,[role=button]')].filter(control =>
        visible(control) && control.innerText.trim() === '进入工程').length === 1;
    });
    if (visibleRows.length !== 1) return null;
    const row = matches[0];
    return { status: 'observed', name: row.projectname, id: row.projectrepositoryid, guid: row.projectrepositoryguid,
      rootRepositoryName: row.projectrootrepositoryname, rootRepositoryId: row.projectrootrepositoryid,
      rootRepositoryGuid: row.projectrootrepositoryguid, source: 'native-config-project-directory', document: performance.timeOrigin,
      nameColumn: fields[0] + 1 };
  })()`
}

export async function readProjectDirectoryIdentity(page: Page, origin: string, frameId: string, name: string): Promise<Identity> {
  const rejected = () => new SlotError('wos_project_identity_unverified', 'The exact visible project and its native repository identities could not be verified.')
  const before = page.observationStamp()
  const check = async () => {
    const frames = await page.frameList()
    const frame = frames.find(item => item.id === frameId)
    if (!frame || !frame.parentId || new URL(frame.url).origin !== origin) throw rejected()
    const result = nativeIdentity.safeParse(await page.evaluateInFrame<unknown>(frameId, projectDirectorySnapshot(origin, name)))
    if (!result.success || result.data.name !== name || result.data.rootRepositoryName !== name ||
        result.data.guid === result.data.rootRepositoryGuid || result.data.id === result.data.rootRepositoryId) throw rejected()
    return result.data
  }
  if (!before.ready || page.state().site_notice?.blocking) throw rejected()
  const initial = await check()
  const current = await check()
  const after = page.observationStamp()
  if (!after.ready || page.state().site_notice?.blocking || before.privacy !== after.privacy ||
      before.navigation !== after.navigation || before.url !== after.url || JSON.stringify(initial) !== JSON.stringify(current)) {
    throw rejected()
  }
  return current
}
