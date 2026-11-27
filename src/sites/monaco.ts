import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Page } from '../browser/page'
import { SlotError } from '../slots/write-gate'

export const editorIdentity = z.object({
  frame_id: z.string().min(1).max(128),
  identity_selector: z.string().min(1).max(512),
  editor_selector: z.string().min(1).max(512),
  object_id: z.string().min(1).max(200),
  model_uri: z.string().min(1).max(2048)
})
export type EditorIdentity = z.infer<typeof editorIdentity>
type Snapshot = { text: string; version: number; uri: string; object_id: string }
type Evaluation = { code: string } | Snapshot
export const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex')
export const monacoDocument = (pageId: string, frameId: string, timeOrigin: number) =>
  sha256(JSON.stringify([pageId, frameId, timeOrigin]))

export const monacoRegistrySource = `async (workerSpace = false) => {
    const exactAssets = values => [...new Set(values
      .map(value => URL.parse(value, location.href))
      .filter(url => url && url.origin === location.origin && /\\/CodeEditor-[^/]+\\.js$/.test(url.pathname) &&
        (!workerSpace || url.pathname.startsWith('/worker-space/')))
      .map(url => url.href))]
    const declared = exactAssets([...document.querySelectorAll('script[src], link[href]')].map(node => node.src || node.href))
    const assets = workerSpace && !declared.length
      ? exactAssets(performance.getEntriesByType('resource').filter(entry =>
        entry.responseEnd > 0 && ['script', 'link'].includes(entry.initiatorType)).map(entry => entry.name))
      : declared
    if (assets.length !== 1) return { count: assets.length, code: 'editor_asset_not_unique' }
    const mod = await import(assets[0]).catch(() => null)
    if (!(mod?.e?.editorMap instanceof Map)) return { count: 1, code: 'editor_registry_unavailable' }
    if (!mod.e.editorMap.size) return { count: 1, code: 'editor_registration_pending' }
    return { count: 1, map: mod.e.editorMap }
}`

async function access(page: Page, identity: EditorIdentity, change?: { baseline: Snapshot; text: string }) {
  const result = await page.evaluateInFrame<Evaluation>(identity.frame_id, `(async () => {
    const identity = ${JSON.stringify(identity)}
    const change = ${JSON.stringify(change ?? null)}
    const visible = (node) => node.getClientRects().length > 0 &&
      !node.closest('[hidden], [aria-hidden=true]') && getComputedStyle(node).visibility !== 'hidden'
    const registry = await (${monacoRegistrySource})()
    if (!registry.map) return { code: registry.code }
    const markers = [...document.querySelectorAll(identity.identity_selector)].filter(visible)
    if (markers.length !== 1 || markers[0].innerText.trim() !== identity.object_id) {
      return { code: 'editor_object_mismatch' }
    }
    const boxes = [...document.querySelectorAll(identity.editor_selector)].filter(visible)
    if (boxes.length !== 1) return { code: 'editor_surface_not_unique' }
    const models = [...registry.map.keys()]
      .filter(editor => typeof editor.getModel === 'function' && typeof editor.getDomNode === 'function' &&
        boxes[0].contains(editor.getDomNode()) && visible(editor.getDomNode()))
      .map(editor => editor.getModel()).filter(Boolean)
    if (models.length !== 1 || models[0].uri.toString() !== identity.model_uri) {
      return { code: 'editor_model_mismatch' }
    }
    const model = models[0]
    if (change) {
      if (model.getVersionId() !== change.baseline.version || model.getValue() !== change.baseline.text) {
        return { code: 'editor_baseline_drift' }
      }
      if (change.text !== change.baseline.text) model.setValue(change.text)
    }
    return { text: model.getValue(), version: model.getVersionId(), uri: model.uri.toString(), object_id: identity.object_id }
  })()`)
  if (!result || 'code' in result) {
    throw new SlotError(result?.code ?? 'editor_unavailable', 'Could not verify the sole current Monaco model and its object.')
  }
  return result
}

export async function readMonaco(page: Page, identity: EditorIdentity) {
  const snapshot = await access(page, identity)
  return { ...snapshot, sha256: sha256(snapshot.text) }
}

export async function replaceMonaco(page: Page, identity: EditorIdentity, baselineSha256: string, text: string) {
  const before = await access(page, identity)
  if (sha256(before.text) !== baselineSha256) {
    throw new SlotError('editor_baseline_drift', 'The live source differs from the requested baseline.')
  }
  const after = await access(page, identity, { baseline: before, text })
  if (after.text !== text) throw new SlotError('editor_readback_mismatch', 'The same Monaco model returned different source.')
  return { ...after, previous_sha256: baselineSha256, sha256: sha256(after.text),
    status: before.text === text ? 'already_matches' : 'replaced' }
}
