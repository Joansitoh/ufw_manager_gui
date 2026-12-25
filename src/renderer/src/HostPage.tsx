import { useEffect, type ReactNode } from 'react'
import { EMPTY_RULE, exposure, sshDecision } from '../../shared/rules'
import { STEPS, type Snapshot, type Step } from '../../shared/types'
import { LogView } from './LogView'
import { Pingu } from './Pingu'
import { RuleEditor } from './RuleEditor'
import { ServicesView } from './ServicesView'
import { SettingsView } from './SettingsView'
import {
  ask,
  change,
  connect,
  hostName,
  installUfw,
  openEditor,
  refresh,
  setView,
  show,
  useStore,
  type Live,
  type View
} from './store'
import { Icon, IconButton } from './ui'
import { Wall } from './Wall'

const VIEWS: { value: View; name: string }[] = [
  { value: 'rules', name: 'Rules' },
  { value: 'services', name: 'Services' },
  { value: 'log', name: 'Log' },
  { value: 'settings', name: 'Settings' }
]

const addRule = (id: string): void => openEditor(id, { spec: EMPTY_RULE, id: null, before: null })

export function HostPage({ id }: { id: string }): ReactNode {
  const live = useStore((state) => state.live[id])
  const host = useStore((state) => state.hosts.find((other) => other.id === id))
  const usable = Boolean(live?.status === 'online' && live.snapshot?.installed)

  useEffect(() => {
    if (!usable) return
    const onKey = (event: KeyboardEvent): void => {
      if (document.querySelector('dialog[open]')) return
      if (event.key === 'F5') void refresh(id)
      else if (event.key === 'n' && (event.ctrlKey || event.metaKey)) addRule(id)
      else return
      event.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [id, usable])

  if (!live || !host) return null
  const { snapshot } = live
  const name = hostName(host)

  if (live.status !== 'online')
    return (
      <Blank
        title={live.status === 'connecting' ? `Connecting to ${name}…` : `Not connected to ${name}`}
        step={live.status === 'connecting' ? live.step : undefined}
      >
        {live.status === 'offline' && (
          <>
            <p>{live.error}</p>
            <div className="actions">
              <button type="button" className="button" onClick={() => show(null)}>
                All servers
              </button>
              <button type="button" className="button primary" onClick={() => void connect(id)}>
                Connect again
              </button>
            </div>
          </>
        )}
      </Blank>
    )

  if (!snapshot)
    return (
      <Blank
        title={live.error ? `Can’t read the firewall of ${name}` : 'Reading the firewall…'}
        step={live.error ? undefined : live.step}
      >
        {live.error && (
          <>
            <p>{live.error}</p>
            <button type="button" className="button primary" onClick={() => void refresh(id)}>
              Try again
            </button>
          </>
        )}
      </Blank>
    )

  if (!snapshot.installed)
    return (
      <Blank title={`${name} has no UFW yet`}>
        <p>
          Install it with the server’s package manager. It stays off until you turn it on, so
          nothing changes for now.
        </p>
        <button
          type="button"
          className="button primary"
          disabled={live.busy}
          onClick={() => void installUfw(id)}
        >
          {live.busy ? 'Installing… this can take a minute' : 'Install UFW'}
        </button>
      </Blank>
    )

  return (
    <div className="host-page">
      <main aria-busy={live.busy}>
        <header className="host-head">
          <div>
            <h1>{name}</h1>
            <p className="muted">
              {host.username}@{host.host} · {snapshot.os || 'Linux'} · UFW {snapshot.version}
            </p>
          </div>
          <PowerSwitch id={id} snapshot={snapshot} busy={live.busy} />
        </header>
        {live.error && (
          <p className="callout bad" role="alert">
            {live.error}
          </p>
        )}
        <Summary snapshot={snapshot} />
        <div className="toolbar">
          <nav aria-label="Sections">
            {VIEWS.map(({ value, name: text }) => (
              <button
                key={value}
                type="button"
                aria-current={live.view === value ? 'page' : undefined}
                onClick={() => setView(id, value)}
              >
                {text}
              </button>
            ))}
          </nav>
          <IconButton
            icon="refresh"
            label="Refresh (F5)"
            disabled={live.busy}
            onClick={() => void refresh(id)}
          />
          <UndoButton id={id} snapshot={snapshot} busy={live.busy} />
          <button type="button" className="button primary" onClick={() => addRule(id)}>
            <Icon name="plus" /> Add rule
          </button>
        </div>
        <CurrentView id={id} live={live} snapshot={snapshot} />
      </main>
      {live.editor && (
        <RuleEditor
          key={live.editor.key}
          id={id}
          editor={live.editor}
          snapshot={snapshot}
          busy={live.busy}
        />
      )}
    </div>
  )
}

function CurrentView(props: { id: string; live: Live; snapshot: Snapshot }): ReactNode {
  const { id, live, snapshot } = props
  switch (live.view) {
    case 'rules':
      return <Wall id={id} snapshot={snapshot} busy={live.busy} />
    case 'services':
      return <ServicesView id={id} snapshot={snapshot} />
    case 'log':
      return <LogView id={id} logs={live.logs} snapshot={snapshot} busy={live.busy} />
    case 'settings':
      return <SettingsView id={id} live={live} snapshot={snapshot} />
  }
}

const STEP_NAMES: Record<Step, string> = {
  reach: 'Reaching the server',
  'sign-in': 'Signing in',
  account: 'Checking your account',
  os: 'Looking at the system',
  services: 'Seeing what is listening',
  version: 'Asking UFW',
  rules4: 'Reading the rules',
  apps: 'Reading application profiles',
  end: 'Almost there'
}

/** A page with just a message. With a `step` it is waiting for the server. */
function Blank(props: { title: string; step?: Step | undefined; children?: ReactNode }): ReactNode {
  const { title, step, children } = props
  return (
    <main className="blank">
      <Pingu floating={step !== undefined} />
      <h1>{title}</h1>
      {step && (
        <>
          <progress value={STEPS.indexOf(step) + 1} max={STEPS.length} aria-label={title} />
          <p role="status">{STEP_NAMES[step]}</p>
        </>
      )}
      {children}
    </main>
  )
}

function Summary({ snapshot }: { snapshot: Snapshot }): ReactNode {
  const open = snapshot.services.filter((service) => exposure(service, snapshot).level === 'open')
  const count = open.length === 1 ? '1 service' : `${open.length} services`
  if (!snapshot.active)
    return (
      <p className="callout">
        The firewall is off, so the rules below do nothing yet.
        {open.length > 0 && ` Anyone who reaches this server can use ${count}.`}
      </p>
    )
  if (!sshDecision(snapshot).open)
    return (
      <p className="callout bad">
        No rule lets you back in: once this connection closes, SSH from {snapshot.ssh?.client} will
        be blocked. Add a rule for port {snapshot.ssh?.port}.
      </p>
    )
  return null
}

function PowerSwitch(props: { id: string; snapshot: Snapshot; busy: boolean }): ReactNode {
  const { id, snapshot, busy } = props
  const toggle = async (): Promise<void> => {
    if (snapshot.active) {
      const answer = await ask<'confirm'>({
        kind: 'confirm',
        title: 'Turn the firewall off?',
        message: 'Every service listening on this server becomes reachable. Your rules are kept.',
        action: 'Turn off',
        danger: true
      })
      if (answer) await change(id, { kind: 'disable' }, 'Firewall off.')
      return
    }
    const safe = sshDecision({ ...snapshot, active: true }).open
    const port = snapshot.ssh?.port ?? 22
    const answer = await ask<'confirm'>({
      kind: 'confirm',
      title: 'Turn the firewall on?',
      message: safe
        ? 'Your rules already let SSH in. If new SSH connections fail afterwards, the change is reverted on its own.'
        : `None of your rules lets SSH in, so you would lose access to this server.`,
      action: 'Turn on',
      ...(!safe && { option: `Add a rule for SSH on port ${port} first` })
    })
    if (answer)
      await change(id, { kind: 'enable', allowSsh: !safe && answer.option }, 'Firewall on.')
  }
  return (
    <button
      type="button"
      role="switch"
      className="power"
      aria-checked={snapshot.active}
      disabled={busy}
      onClick={() => void toggle()}
    >
      Firewall {snapshot.active ? 'on' : 'off'}
      <span className="track" />
    </button>
  )
}

function UndoButton(props: { id: string; snapshot: Snapshot; busy: boolean }): ReactNode {
  const { id, snapshot, busy } = props
  const undo = async (): Promise<void> => {
    await refresh(id)
    const now = useStore.getState().live[id]?.snapshot
    if (!now?.undoAt) return
    const when = new Date(now.undoAt * 1000).toLocaleString([], {
      dateStyle: 'medium',
      timeStyle: 'short'
    })
    const answer = await ask<'confirm'>({
      kind: 'confirm',
      title: 'Undo the last change?',
      message:
        now.sum === now.undoSum
          ? `Rules, policies and the on/off state go back to how they were on ${when}. Undo again to return here.`
          : `Something else has changed the firewall since, for example fail2ban. Everything goes back to how it was on ${when}, so those changes are lost too. Undo again to return here.`,
      action: 'Undo',
      danger: now.sum !== now.undoSum
    })
    if (answer) await change(id, { kind: 'undo' }, 'Last change undone.')
  }
  return (
    <IconButton
      icon="undo"
      label="Undo the last change"
      disabled={busy || !snapshot.undoAt}
      onClick={() => void undo()}
    />
  )
}
