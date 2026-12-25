import { useEffect, useId, useRef, type ReactNode } from 'react'

const ICONS = {
  plus: 'M12 5v14M5 12h14',
  close: 'M6 6l12 12M18 6L6 18',
  up: 'M12 19V5M6 11l6-6 6 6',
  down: 'M12 5v14M6 13l6 6 6-6',
  edit: 'M4 20h4L19 9l-4-4L4 16zM13 7l4 4',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
  refresh: 'M20 12a8 8 0 1 1-2.5-5.8M20 3v5h-5',
  undo: 'M4 9h10a6 6 0 0 1 0 12H8M4 9l5-5M4 9l5 5'
} as const

export const Icon = ({ name }: { name: keyof typeof ICONS }): ReactNode => (
  <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
    <path d={ICONS[name]} />
  </svg>
)

export function IconButton(props: {
  icon: keyof typeof ICONS
  label: string
  onClick: () => void
  disabled?: boolean
}): ReactNode {
  return (
    <button
      type="button"
      className="icon-button"
      aria-label={props.label}
      title={props.label}
      onClick={props.onClick}
      disabled={props.disabled}
    >
      <Icon name={props.icon} />
    </button>
  )
}

export function Segmented<T extends string>(props: {
  label: string
  value: T
  options: readonly { value: T; name: string }[]
  onChange: (value: T) => void
  disabled?: boolean
}): ReactNode {
  const name = useId()
  return (
    <fieldset className="segmented" disabled={props.disabled}>
      <legend className="sr-only">{props.label}</legend>
      {props.options.map(({ value, name: text }) => (
        <label key={value}>
          <input
            type="radio"
            name={name}
            checked={props.value === value}
            onChange={() => props.onChange(value)}
          />
          <span>{text}</span>
        </label>
      ))}
    </fieldset>
  )
}

export const formText = (data: FormData, name: string): string => {
  const value = data.get(name)
  return typeof value === 'string' ? value : ''
}

export function Field(props: {
  label: string
  error?: string | undefined
  hint?: string
  children: (attributes: {
    id: string
    'aria-describedby': string
    'aria-invalid': boolean
  }) => ReactNode
}): ReactNode {
  const id = useId()
  return (
    <div className="field">
      <label htmlFor={id}>{props.label}</label>
      {props.children({
        id,
        'aria-describedby': `${id}-hint`,
        'aria-invalid': Boolean(props.error)
      })}
      <p id={`${id}-hint`} className={props.error ? 'hint bad' : 'hint'}>
        {props.error ?? props.hint}
      </p>
    </div>
  )
}

export function Dialog(props: {
  title: string
  children: ReactNode
  onCancel: () => void
  onSubmit: (data: FormData) => void
  action: string
  danger?: boolean | undefined
}): ReactNode {
  const ref = useRef<HTMLDialogElement>(null)
  const title = useId()
  useEffect(() => {
    const dialog = ref.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-labelledby={title}
      onCancel={(event) => {
        event.preventDefault()
        props.onCancel()
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault()
          props.onSubmit(new FormData(event.currentTarget))
        }}
      >
        <h2 id={title}>{props.title}</h2>
        {props.children}
        <footer>
          <button type="button" className="button" onClick={props.onCancel}>
            Cancel
          </button>
          <button type="submit" className={props.danger ? 'button danger' : 'button primary'}>
            {props.action}
          </button>
        </footer>
      </form>
    </dialog>
  )
}
