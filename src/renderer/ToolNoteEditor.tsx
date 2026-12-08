import { useEffect, useState } from 'react'
import { useI18n } from './i18n'

export function ToolNoteEditor({ name, note, disabled, onSave }: {
  name: string
  note?: string
  disabled: boolean
  onSave(note: string): Promise<void>
}) {
  const { t } = useI18n()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [issue, setIssue] = useState('')
  useEffect(() => {
    if (!editing) setDraft(note ?? '')
  }, [editing, note])

  async function save(value: string) {
    setSaving(true); setIssue('')
    try {
      await onSave(value.trim())
      setEditing(false)
    } catch (error) {
      setIssue((error as Error).message.replace(/^.*?Error: /, ''))
    } finally { setSaving(false) }
  }

  if (!editing) return <button type="button" className="text-btn pack-note-edit" disabled={disabled}
    aria-label={t.packToolNoteEditFor(name)} onClick={() => setEditing(true)}>{t.packToolNoteEdit}</button>

  const cancel = () => { setIssue(''); setEditing(false) }
  return <form className="pack-note-editor" onSubmit={event => { event.preventDefault(); void save(draft) }}
    onKeyDown={event => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      if (!saving) cancel()
    }}>
    <label>
      <span>{t.packToolNoteLabel}</span>
      <input value={draft} maxLength={160} disabled={saving || disabled} autoFocus
        onChange={event => setDraft(event.target.value)} />
    </label>
    <div className="pack-note-actions">
      {note && <button type="button" className="text-btn" disabled={saving || disabled}
        onClick={() => void save('')}>{t.packToolNoteClear}</button>}
      <button type="button" className="text-btn" disabled={saving} onClick={cancel}>{t.cancel}</button>
      <button type="submit" className="primary compact-primary" disabled={saving || disabled || draft.trim() === (note ?? '')}>
        {t.packToolNoteSave}
      </button>
    </div>
    {issue && <p className="drawer-issue" role="alert">{issue}</p>}
  </form>
}

