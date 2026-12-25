import type { ReactNode } from 'react'
import { EMPTY_RULE, exposure, type Exposure } from '../../shared/rules'
import type { Service, Snapshot } from '../../shared/types'
import { portName } from './labels'
import { openEditor } from './store'

const GROUPS: { level: Exposure; title: string; note: string }[] = [
  {
    level: 'open',
    title: 'Anyone can reach',
    note: 'Open to every address that gets to this server.'
  },
  { level: 'some', title: 'Only some can reach', note: 'Your rules limit who gets in.' },
  {
    level: 'blocked',
    title: 'Blocked by the firewall',
    note: 'Listening, but no rule lets traffic in.'
  },
  { level: 'local', title: 'Only from the server itself', note: 'Bound to the local address.' }
]

export function ServicesView({ id, snapshot }: { id: string; snapshot: Snapshot }): ReactNode {
  const services = snapshot.services.map((service) => ({
    service,
    ...exposure(service, snapshot)
  }))
  if (!services.length)
    return (
      <p className="empty">No listening services found. The server may not have the ss tool.</p>
    )

  const edit = (service: Service, action: 'allow' | 'deny'): void =>
    openEditor(id, {
      id: null,
      // A rule that closes something has to come before the one that opened it.
      before: action === 'deny' ? (snapshot.rules[0]?.id ?? null) : null,
      spec: {
        ...EMPTY_RULE,
        action,
        toPort: String(service.port),
        proto: service.proto,
        comment: service.process
      }
    })

  return (
    <div className="services">
      {GROUPS.map(({ level, title, note }) => {
        const group = services.filter((entry) => entry.level === level)
        if (!group.length) return null
        return (
          <section key={level} data-level={level}>
            <header>
              <h2>{title}</h2>
              <p className="muted">{note}</p>
            </header>
            <ul>
              {group.map(({ service, docker }) => (
                <li key={`${service.proto}${service.port}${service.address}${service.process}`}>
                  <span className="port">
                    {service.port}
                    <small>{service.proto}</small>
                  </span>
                  <div>
                    <strong>
                      {service.process || portName(String(service.port)) || 'Unknown'}
                    </strong>
                    <span className="muted">
                      {docker
                        ? 'Published by Docker, which skips UFW. Bind it to 127.0.0.1 to close it.'
                        : service.address === '*'
                          ? 'On every address'
                          : `On ${service.address}`}
                    </span>
                  </div>
                  {level === 'blocked' && (
                    <button type="button" className="button" onClick={() => edit(service, 'allow')}>
                      Open
                    </button>
                  )}
                  {(level === 'open' || level === 'some') && !docker && (
                    <button type="button" className="button" onClick={() => edit(service, 'deny')}>
                      Close
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )
      })}
    </div>
  )
}
