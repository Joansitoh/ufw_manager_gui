import { useState, type ReactNode } from 'react'
import {
  commandsFor,
  EMPTY_RULE,
  familyOf,
  parseCommand,
  PROTOCOLS,
  showCommand,
  validateRule
} from '../../shared/rules'
import type { Action, Change, Direction, Family, RuleSpec, Snapshot } from '../../shared/types'
import { ACTIONS, describeRule, PRESETS } from './labels'
import { change, closeEditor, type EditorState } from './store'
import { Field, IconButton, Segmented } from './ui'

const ACTION_OPTIONS = (Object.keys(ACTIONS) as Action[]).map((value) => ({
  value,
  name: ACTIONS[value].name
}))
const DIRECTIONS: { value: Direction; name: string }[] = [
  { value: 'in', name: 'Incoming' },
  { value: 'out', name: 'Outgoing' },
  { value: 'route', name: 'Routed' }
]
const LAST = ''

export function RuleEditor(props: {
  id: string
  editor: EditorState
  snapshot: Snapshot
  busy: boolean
}): ReactNode {
  const { id, editor, snapshot, busy } = props
  const [spec, setSpec] = useState<RuleSpec>({ ...EMPTY_RULE, ...editor.spec })
  const [before, setBefore] = useState(editor.before)
  const [showErrors, setShowErrors] = useState(false)
  const [typed, setTyped] = useState('')
  const [typedError, setTypedError] = useState('')

  const errors = validateRule(spec)
  const visible = (key: keyof RuleSpec): string | undefined =>
    showErrors || spec[key] ? errors[key] : undefined
  const update = (fields: Partial<RuleSpec>): void => setSpec((old) => ({ ...old, ...fields }))
  const input = (
    key: 'from' | 'to' | 'fromPort' | 'toPort' | 'iface' | 'ifaceOut' | 'comment'
  ) => ({
    value: spec[key],
    spellCheck: false,
    onChange: (event: { target: { value: string } }) =>
      update({ [key]: key === 'comment' ? event.target.value : event.target.value.trim() })
  })

  const valid = Object.keys(errors).length === 0
  const position = snapshot.rules.some((rule) => rule.id === before) ? before : null
  const request: Change = editor.id
    ? { kind: 'replace', id: editor.id, rule: spec, before: position }
    : { kind: 'add', rules: [spec], before: position }

  const submit = async (): Promise<void> => {
    if (!valid) return setShowErrors(true)
    if (await change(id, request, editor.id ? 'Rule updated.' : 'Rule added.')) closeEditor(id)
  }

  const read = (): void => {
    try {
      setSpec(parseCommand(typed))
      setTyped('')
      setTypedError('')
    } catch (error) {
      setTypedError((error as Error).message)
    }
  }

  return (
    <aside className="editor" aria-label={editor.id ? 'Edit rule' : 'New rule'}>
      <header>
        <h2>{editor.id ? 'Edit rule' : 'New rule'}</h2>
        <IconButton icon="close" label="Close" onClick={() => closeEditor(id)} />
      </header>
      <form
        id="rule-form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
        onKeyDown={(event) => event.key === 'Escape' && closeEditor(id)}
      >
        {!editor.id && (
          <div className="presets" role="group" aria-label="Start from">
            {PRESETS.map(({ name, rule }) => (
              <button
                key={name}
                type="button"
                onClick={() => setSpec({ ...EMPTY_RULE, from: spec.from, ...rule })}
              >
                {name}
              </button>
            ))}
          </div>
        )}

        <div>
          <Segmented
            label="Action"
            value={spec.action}
            options={ACTION_OPTIONS}
            onChange={(action) => update({ action })}
          />
          <p className="hint">{ACTIONS[spec.action].hint}</p>
        </div>
        <Segmented
          label="Direction"
          value={spec.direction}
          options={DIRECTIONS}
          onChange={(direction) => update({ direction, ifaceOut: '' })}
        />

        <Field label="Service">
          {(field) => (
            <select
              {...field}
              value={spec.app}
              onChange={(event) =>
                update({
                  app: event.target.value,
                  ...(event.target.value && { toPort: '', proto: '' })
                })
              }
            >
              <option value="">By port</option>
              {/* The profile may be gone from the server while the rule still uses it. */}
              {spec.app && !snapshot.apps.some((app) => app.name === spec.app) && (
                <option>{spec.app}</option>
              )}
              {snapshot.apps.map((app) => (
                <option key={app.name} value={app.name}>
                  {app.name} ({app.ports.join(', ')})
                </option>
              ))}
            </select>
          )}
        </Field>
        {!spec.app && (
          <div className="pair">
            <Field label="Port" error={visible('toPort')} hint="22 · 80,443 · 6000:6010">
              {(field) => <input {...field} {...input('toPort')} placeholder="Any" autoFocus />}
            </Field>
            <Field label="Protocol" error={errors.proto}>
              {(field) => (
                <select
                  {...field}
                  value={spec.proto}
                  onChange={(event) => update({ proto: event.target.value })}
                >
                  <option value="">Any</option>
                  {PROTOCOLS.map((proto) => (
                    <option key={proto} value={proto}>
                      {proto.toUpperCase()}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          </div>
        )}
        <Field
          label="From"
          error={visible('from')}
          hint="An IP address or a network like 10.0.0.0/8"
        >
          {(field) => <input {...field} {...input('from')} placeholder="Anyone" />}
        </Field>
        <Field label="Comment" error={visible('comment')}>
          {(field) => <input {...field} {...input('comment')} spellCheck />}
        </Field>
        <Field label="Position" hint="The first rule that matches wins.">
          {(field) => (
            <select
              {...field}
              value={position ?? LAST}
              onChange={(event) => setBefore(event.target.value || null)}
            >
              {snapshot.rules
                .filter((rule) => rule.id !== editor.id && rule.direction === spec.direction)
                .map((rule) => (
                  <option key={rule.id} value={rule.id}>
                    Before “{describeRule(rule)}”
                  </option>
                ))}
              {position &&
                snapshot.rules.some((r) => r.id === position && r.direction !== spec.direction) && (
                  <option value={position}>Where it is now</option>
                )}
              <option value={LAST}>Last</option>
            </select>
          )}
        </Field>

        <details
          open={Boolean(spec.to || spec.iface || spec.fromPort || spec.log || spec.ifaceOut)}
        >
          <summary>More conditions</summary>
          <Field label="To address" error={visible('to')}>
            {(field) => <input {...field} {...input('to')} placeholder="Any" />}
          </Field>
          <div className="pair">
            <Field label="Source port" error={visible('fromPort')}>
              {(field) => <input {...field} {...input('fromPort')} placeholder="Any" />}
            </Field>
            <Field
              label={spec.direction === 'route' ? 'In through' : 'Interface'}
              error={visible('iface')}
            >
              {(field) => (
                <input {...field} {...input('iface')} list="interfaces" placeholder="Any" />
              )}
            </Field>
          </div>
          {spec.direction === 'route' && (
            <Field label="Out through" error={visible('ifaceOut')}>
              {(field) => (
                <input {...field} {...input('ifaceOut')} list="interfaces" placeholder="Any" />
              )}
            </Field>
          )}
          <datalist id="interfaces">
            {snapshot.interfaces.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
          <div className="pair">
            <Field label="IP version">
              {(field) => (
                <select
                  {...field}
                  value={familyOf(spec)}
                  disabled={!snapshot.ipv6 || Boolean(spec.from || spec.to)}
                  onChange={(event) => update({ family: event.target.value as Family })}
                >
                  <option value="both">IPv4 and IPv6</option>
                  <option value="v4">Only IPv4</option>
                  <option value="v6">Only IPv6</option>
                </select>
              )}
            </Field>
            <Field label="Log">
              {(field) => (
                <select
                  {...field}
                  value={spec.log}
                  onChange={(event) => update({ log: event.target.value as RuleSpec['log'] })}
                >
                  <option value="">No</option>
                  <option value="log">New connections</option>
                  <option value="log-all">Every packet</option>
                </select>
              )}
            </Field>
          </div>
        </details>

        {!editor.id && (
          <details>
            <summary>Paste a ufw command</summary>
            <Field label="Command" error={typedError || undefined} hint="It fills in this form.">
              {(field) => (
                <div className="joined">
                  <input
                    {...field}
                    value={typed}
                    spellCheck={false}
                    placeholder="ufw allow from 10.0.0.0/8 to any port 22"
                    onChange={(event) => setTyped(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key !== 'Enter') return
                      event.preventDefault()
                      read()
                    }}
                  />
                  <button type="button" className="button" onClick={read}>
                    Read
                  </button>
                </div>
              )}
            </Field>
          </details>
        )}
      </form>
      <footer>
        <pre className="commands" aria-label="Commands that will run">
          {valid
            ? commandsFor(request, snapshot).map(showCommand).join('\n')
            : 'Fix the fields marked above.'}
        </pre>
        <button type="submit" form="rule-form" className="button primary" disabled={busy}>
          {busy ? 'Applying…' : editor.id ? 'Save rule' : 'Add rule'}
        </button>
      </footer>
    </aside>
  )
}
