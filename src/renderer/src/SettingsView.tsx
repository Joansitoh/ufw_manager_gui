import type { ReactNode } from 'react'
import { commandsFor, sameRule, showCommand } from '../../shared/rules'
import type { Change, LogLevel, Policy, PolicyDirection, Snapshot } from '../../shared/types'
import { ask, call, change, exportRules, notify, readRulesFile, type Live } from './store'
import { Segmented } from './ui'

const POLICIES: { value: Policy; name: string }[] = [
  { value: 'allow', name: 'Allow' },
  { value: 'deny', name: 'Deny' },
  { value: 'reject', name: 'Reject' }
]
const DIRECTIONS: { direction: PolicyDirection; title: string; note: string }[] = [
  { direction: 'incoming', title: 'Incoming', note: 'Deny is the safe choice.' },
  { direction: 'outgoing', title: 'Outgoing', note: 'What this server may connect to.' },
  { direction: 'routed', title: 'Routed', note: 'Only matters if it forwards traffic.' }
]
const LEVELS: { value: LogLevel; name: string }[] = [
  { value: 'off', name: 'Off' },
  { value: 'low', name: 'Low' },
  { value: 'medium', name: 'Medium' },
  { value: 'high', name: 'High' },
  { value: 'full', name: 'Full' }
]

export function SettingsView(props: { id: string; live: Live; snapshot: Snapshot }): ReactNode {
  const { id, live, snapshot } = props
  const { busy, history } = live

  const importRules = async (): Promise<void> => {
    const rules = await readRulesFile()
    if (!rules) return
    const missing = rules.filter((rule) => !snapshot.rules.some((other) => sameRule(rule, other)))
    if (!missing.length) return notify('This server already has every rule in that file.')
    const request: Change = { kind: 'add', rules: missing, before: null }
    const answer = await ask<'confirm'>({
      kind: 'confirm',
      title: missing.length === 1 ? 'Add 1 rule?' : `Add ${missing.length} rules?`,
      message: `They go after the existing ones. ${rules.length - missing.length} already here are skipped.`,
      action: 'Add',
      commands: commandsFor(request, snapshot).map(showCommand)
    })
    if (answer) await change(id, request, 'Rules imported.')
  }

  const reset = async (): Promise<void> => {
    const answer = await ask<'confirm'>({
      kind: 'confirm',
      title: 'Delete every rule?',
      message:
        'UFW goes back to how it was when installed: no rules and turned off. Changes made by hand to its before.rules and after.rules files go too.',
      action: 'Delete everything',
      danger: true
    })
    if (answer) await change(id, { kind: 'reset' }, 'Firewall reset.')
  }

  return (
    <div className="settings">
      <section>
        <h2>When no rule matches</h2>
        {DIRECTIONS.map(({ direction, title, note }) => (
          <div key={direction} className="setting">
            <div>
              <strong>{title}</strong>
              <span className="muted">{note}</span>
            </div>
            <Segmented
              label={`${title} policy`}
              value={snapshot.defaults[direction]}
              options={POLICIES}
              disabled={busy}
              onChange={(policy) =>
                void change(id, { kind: 'default', direction, policy }, `${title} policy changed.`)
              }
            />
          </div>
        ))}
      </section>
      <section>
        <h2>Logging</h2>
        <div className="setting">
          <div>
            <strong>Detail</strong>
            <span className="muted">Low records blocked traffic. Full can fill the disk.</span>
          </div>
          <Segmented
            label="Logging detail"
            value={snapshot.logLevel}
            options={LEVELS}
            disabled={busy}
            onChange={(level) => void change(id, { kind: 'logging', level }, 'Logging changed.')}
          />
        </div>
      </section>
      <section>
        <h2>Rules file</h2>
        <div className="setting">
          <div>
            <strong>Copy rules between servers</strong>
            <span className="muted">
              Export them here, connect to another server and import them.
            </span>
          </div>
          <div className="actions">
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={() => void exportRules(id)}
            >
              Export
            </button>
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={() => void importRules()}
            >
              Import
            </button>
          </div>
        </div>
      </section>
      <section>
        <h2>Maintenance</h2>
        <div className="setting">
          <div>
            <strong>Reload</strong>
            <span className="muted">Applies changes made to the configuration files by hand.</span>
          </div>
          <button
            type="button"
            className="button"
            disabled={busy || !snapshot.active}
            onClick={() => void change(id, { kind: 'reload' }, 'Firewall reloaded.')}
          >
            Reload
          </button>
        </div>
        <div className="setting">
          <div>
            <strong>Reset</strong>
            <span className="muted">Deletes all rules and turns the firewall off.</span>
          </div>
          <button
            type="button"
            className="button danger"
            disabled={busy}
            onClick={() => void reset()}
          >
            Reset
          </button>
        </div>
      </section>
      <section>
        <h2>Commands run since you connected</h2>
        {history.length ? (
          <pre className="commands">
            {history.map(({ time, command }) => `${time}  ${command}`).join('\n')}
          </pre>
        ) : (
          <p className="muted">None yet. Everything this app changes shows up here.</p>
        )}
      </section>
      <p className="muted">
        UFW Manager is free software.{' '}
        <button type="button" className="link" onClick={() => void call('openProject')}>
          Report a problem or see the code
        </button>
      </p>
    </div>
  )
}
