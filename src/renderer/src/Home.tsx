import { useState, type FormEvent, type ReactNode } from 'react'
import { splitHostPort } from '../../shared/net'
import type { AuthMethod, HostProfile } from '../../shared/types'
import { Pingu } from './Pingu'
import { call, connect, hostName, removeHost, saveHost, useStore } from './store'
import { Field, formText, Icon, IconButton, Segmented } from './ui'

const AUTH = [
  { value: 'password', name: 'Password' },
  { value: 'key', name: 'Key file' },
  { value: 'agent', name: 'SSH agent' }
] as const satisfies { value: AuthMethod; name: string }[]

export function Home(): ReactNode {
  const { hosts, live } = useStore()
  // 'new' and a profile open the form; null shows only the list.
  const [form, setForm] = useState<HostProfile | 'new' | null>(null)
  const first = hosts.length === 0

  if (first || form)
    return (
      <main className="home-page">
        {first && (
          <header className="welcome">
            <Pingu />
            <div>
              <h1>Connect your first server</h1>
              <p>
                Manage the UFW firewall of your Linux servers over SSH. Nothing to install there.
              </p>
            </div>
          </header>
        )}
        <HostForm
          key={form && form !== 'new' ? form.id : 'new'}
          host={form && form !== 'new' ? form : null}
          onClose={first ? null : () => setForm(null)}
        />
      </main>
    )

  return (
    <main className="home-page">
      <header className="page-head">
        <h1>Servers</h1>
        <button type="button" className="button primary" onClick={() => setForm('new')}>
          <Icon name="plus" /> Add server
        </button>
      </header>
      <ul className="hosts">
        {hosts.map((host) => (
          <li key={host.id}>
            <button type="button" className="host" onClick={() => void connect(host.id)}>
              <strong>{hostName(host)}</strong>
              <span className="muted">
                {host.username}@{host.host}
                {host.port !== 22 && `:${host.port}`}
              </span>
              <span className="muted">
                {live[host.id]?.status === 'online'
                  ? 'Connected'
                  : AUTH.find(({ value }) => value === host.auth)?.name}
              </span>
            </button>
            <IconButton
              icon="edit"
              label={`Edit ${hostName(host)}`}
              onClick={() => setForm(host)}
            />
            <IconButton
              icon="trash"
              label={`Remove ${hostName(host)}`}
              onClick={() => void removeHost(host.id)}
            />
          </li>
        ))}
      </ul>
    </main>
  )
}

function HostForm(props: { host: HostProfile | null; onClose: (() => void) | null }): ReactNode {
  const { host, onClose } = props
  const [auth, setAuth] = useState<AuthMethod>(host?.auth ?? 'password')
  const [keyPath, setKeyPath] = useState(host?.keyPath ?? '')
  const [error, setError] = useState('')

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const read = (name: string): string => formText(data, name)
    const address = splitHostPort(read('address'))
    try {
      const saved = await saveHost({
        ...(host && { id: host.id }),
        label: read('label'),
        ...address,
        username: read('username'),
        auth,
        keyPath: auth === 'key' ? keyPath : ''
      })
      const password = read('password')
      onClose?.()
      await connect(saved.id, password ? { password, remember: data.has('remember') } : {})
    } catch (failure) {
      setError((failure as Error).message)
    }
  }

  return (
    <form className="host-form" onSubmit={(event) => void submit(event)}>
      {onClose && <h1>{host ? `Edit ${hostName(host)}` : 'Add a server'}</h1>}
      <Field label="Address" hint="Name or IP. Add the port if it isn’t 22: example.com:2222">
        {(field) => (
          <input
            {...field}
            name="address"
            required
            autoFocus
            spellCheck={false}
            defaultValue={host ? joinAddress(host) : ''}
          />
        )}
      </Field>
      <div className="pair">
        <Field label="User" hint="root, or someone who can use sudo">
          {(field) => (
            <input {...field} name="username" required defaultValue={host?.username ?? ''} />
          )}
        </Field>
        <Field label="Name (optional)" hint="How you want to see it here">
          {(field) => <input {...field} name="label" defaultValue={host?.label ?? ''} />}
        </Field>
      </div>
      <Segmented label="Sign in with" value={auth} options={AUTH} onChange={setAuth} />
      {auth === 'key' && (
        <Field label="Private key">
          {(field) => (
            <div className="joined">
              <input
                {...field}
                required
                spellCheck={false}
                value={keyPath}
                onChange={(event) => setKeyPath(event.target.value)}
              />
              <button
                type="button"
                className="button"
                onClick={() => void call('pickKeyFile').then((path) => path && setKeyPath(path))}
              >
                Choose…
              </button>
            </div>
          )}
        </Field>
      )}
      {auth === 'agent' ? (
        <p className="hint">Uses the keys already loaded in this computer’s SSH agent.</p>
      ) : (
        <>
          <Field
            label={auth === 'key' ? 'Passphrase (if it has one)' : 'Password'}
            hint={host?.hasSecret ? 'Leave it empty to keep using the saved one.' : ''}
          >
            {(field) => <input {...field} name="password" type="password" autoComplete="off" />}
          </Field>
          <label className="check">
            <input type="checkbox" name="remember" defaultChecked={host?.hasSecret ?? false} />
            Remember it, encrypted by this computer
          </label>
        </>
      )}
      {error && (
        <p className="hint bad" role="alert">
          {error}
        </p>
      )}
      <footer>
        {onClose && (
          <button type="button" className="button" onClick={onClose}>
            Cancel
          </button>
        )}
        <button type="submit" className="button primary">
          Save and connect
        </button>
      </footer>
    </form>
  )
}

const joinAddress = ({ host, port }: HostProfile): string =>
  port === 22 ? host : host.includes(':') ? `[${host}]:${port}` : `${host}:${port}`
