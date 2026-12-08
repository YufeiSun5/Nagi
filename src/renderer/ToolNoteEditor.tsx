import { useId, useRef, useState, type ReactNode } from 'react'
import { useI18n } from './i18n'

export function ToolNoteEditor({ name, note, disabled, icon, onSave }: {
  name: string
  note?: string
  disabled: boolean
  icon: ReactNode
  onSave(note: string): Promise<void>
}) {
  const { t } = useI18n()
  const heading = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [issue, setIssue] = useState('')

  function open() {
    setDraft(note ?? '')
    setIssue('')
    dialog.current?.showModal()
    input.current?.focus()
  }

  function close() {
    dialog.current?.close()
    setIssue('')
  }

  async function save(value: string) {
    setSaving(true)
    setIssue('')
    try {
      await onSave(value.trim())
      close()
    } catch (error) {
      setIssue((error as Error).message.replace(/^.*?Error: /, ''))
    } finally {
      setSaving(false)
    }
  }

  return <>
    <button type="button" className="text-btn pack-note-edit" disabled={disabled}
      aria-label={t.packToolNoteEditFor(name)} aria-haspopup="dialog" title={t.packToolNoteEdit} onClick={open}>
      {icon}
    </button>
    <dialog ref={dialog} className="pack-note-dialog" aria-labelledby={heading}
      onKeyDown={event => {
        if (event.key !== 'Escape') return
        event.preventDefault()
        event.stopPropagation()
        if (!saving) close()
      }}
      onCancel={event => {
        event.preventDefault()
        if (!saving) close()
      }}>
      <form className="pack-note-editor" onSubmit={event => {
        event.preventDefault()
        if (!saving && !disabled && draft.trim() !== (note ?? '')) void save(draft)
      }}>
        <h3 id={heading}>{t.packToolNoteEdit}</h3>
        <div className="pack-note-technical">
          <span>{t.packToolTechnicalName}</span>
          <code title={name}>{name}</code>
        </div>
        <label>
          <span>{t.packToolNoteLabel}</span>
          <input ref={input} value={draft} maxLength={160} disabled={saving || disabled}
            onChange={event => setDraft(event.target.value)} />
        </label>
        <div className="pack-note-actions">
          {note && <button type="button" className="text-btn" disabled={saving || disabled}
            onClick={() => void save('')}>{t.packToolNoteClear}</button>}
          <button type="button" className="text-btn" disabled={saving} onClick={close}>{t.cancel}</button>
          <button type="submit" className="primary compact-primary" disabled={saving || disabled || draft.trim() === (note ?? '')}>
            {t.packToolNoteSave}
          </button>
        </div>
        {issue && <p className="drawer-issue" role="alert">{issue}</p>}
      </form>
    </dialog>
  </>
}

