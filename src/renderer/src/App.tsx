import { useEffect, type ReactNode } from 'react'
import { Home } from './Home'
import { HostPage } from './HostPage'
import icon from './icon.svg'
import { Prompts } from './Prompts'
import { clearNotice, closeTab, hostName, show, useStore } from './store'
import { Icon, IconButton } from './ui'

export function App(): ReactNode {
  const { ready, current } = useStore()
  if (!ready) return null
  return (
    <>
      <Tabs />
      {current === null ? <Home /> : <HostPage key={current} id={current} />}
      <Prompts />
      <Notice />
    </>
  )
}

function Tabs(): ReactNode {
  const { tabs, hosts, live, current } = useStore()
  return (
    <nav className="strip" aria-label="Servers">
      <button
        type="button"
        className="home"
        aria-current={current === null ? 'page' : undefined}
        onClick={() => show(null)}
      >
        <img src={icon} alt="" />
        Servers
      </button>
      {tabs.map((id) => {
        const host = hosts.find((other) => other.id === id)
        if (!host) return null
        const { status, snapshot, error } = live[id] ?? {}
        const reading = error ? 'offline' : 'connecting'
        const state =
          status !== 'online' ? status : !snapshot ? reading : snapshot.active ? 'on' : 'off'
        return (
          <div key={id} className="tab" data-current={current === id || undefined}>
            <button
              type="button"
              aria-current={current === id ? 'page' : undefined}
              onClick={() => show(id)}
            >
              <span className="light" data-state={state} />
              {hostName(host)}
              <span className="sr-only">, {state === 'on' ? 'protected' : state}</span>
            </button>
            <IconButton
              icon="close"
              label={`Disconnect ${hostName(host)}`}
              onClick={() => closeTab(id)}
            />
          </div>
        )
      })}
    </nav>
  )
}

function Notice(): ReactNode {
  const notice = useStore((state) => state.notice)
  useEffect(() => {
    if (!notice || notice.bad) return
    const timer = setTimeout(clearNotice, 4000)
    return () => clearTimeout(timer)
  }, [notice])
  return (
    <div className="notices" role="status">
      {notice && (
        <div key={notice.id} className={notice.bad ? 'notice bad' : 'notice'}>
          <p>{notice.text}</p>
          <button type="button" aria-label="Dismiss" onClick={clearNotice}>
            <Icon name="close" />
          </button>
        </div>
      )}
    </div>
  )
}
