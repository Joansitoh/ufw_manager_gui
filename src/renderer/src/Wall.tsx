import type { ReactNode } from 'react'
import { ACTIONS, describeRule, isOpenAction, ruleTarget } from './labels'
import { commandsFor, exposure, showCommand } from '../../shared/rules'
import type { Change, Direction, Policy, Rule, Snapshot } from '../../shared/types'
import { ask, change, openEditor } from './store'
import { IconButton } from './ui'

const SECTIONS: {
  direction: Direction
  title: string
  policy: 'incoming' | 'outgoing' | 'routed'
  rest: [from: string, to: string]
}[] = [
  {
    direction: 'in',
    title: 'Incoming',
    policy: 'incoming',
    rest: ['Anyone else', 'Any other port']
  },
  {
    direction: 'out',
    title: 'Outgoing',
    policy: 'outgoing',
    rest: ['This server', 'Anywhere else']
  },
  {
    direction: 'route',
    title: 'Routed through this server',
    policy: 'routed',
    rest: ['Any other network', 'Any other network']
  }
]

/** The rules, drawn as lanes that either cross the firewall or stop at it. */
export function Wall(props: { id: string; snapshot: Snapshot; busy: boolean }): ReactNode {
  const { id, snapshot, busy } = props
  return (
    <div className="wall-view" data-off={!snapshot.active || undefined}>
      {SECTIONS.map(({ direction, title, policy, rest }) => {
        const rules = snapshot.rules.filter((rule) => rule.direction === direction)
        return (
          <section key={direction} aria-label={title}>
            <h2>{title}</h2>
            <ol className="wall">
              {rules.map((rule, index) => (
                <Lane
                  key={rule.id}
                  id={id}
                  rule={rule}
                  above={rules[index - 1]}
                  below={rules[index + 1]}
                  snapshot={snapshot}
                  busy={busy}
                />
              ))}
              <DefaultLane policy={snapshot.defaults[policy]} rest={rest} />
            </ol>
          </section>
        )
      })}
    </div>
  )
}

function Gate({ action }: { action: Policy | Rule['action'] }): ReactNode {
  return (
    <div className="gate" title={ACTIONS[action].hint}>
      <span>{ACTIONS[action].name}</span>
    </div>
  )
}

function DefaultLane({ policy, rest }: { policy: Policy; rest: [string, string] }): ReactNode {
  return (
    <li className="lane default" data-action={policy}>
      <div className="end from">
        <strong>{rest[0]}</strong>
        <span>default</span>
      </div>
      <Gate action={policy} />
      <div className="end to">
        <strong>{rest[1]}</strong>
      </div>
    </li>
  )
}

function Lane(props: {
  id: string
  rule: Rule
  above: Rule | undefined
  below: Rule | undefined
  snapshot: Snapshot
  busy: boolean
}): ReactNode {
  const { id, rule, above, below, snapshot, busy } = props
  const { rules } = snapshot
  const target = ruleTarget(rule)
  const name = describeRule(rule)
  const after = (other: Rule): string | null => rules[rules.indexOf(other) + 1]?.id ?? null

  const move = (before: string | null): void =>
    void change(id, { kind: 'replace', id: rule.id, rule, before }, 'Rule moved.')

  const remove = async (): Promise<void> => {
    const request: Change = { kind: 'delete', ids: [rule.id] }
    const answer = await ask<'confirm'>({
      kind: 'confirm',
      title: 'Delete this rule?',
      message: `${name}. You can undo it afterwards.`,
      action: 'Delete',
      danger: true,
      commands: commandsFor(request, snapshot).map(showCommand)
    })
    if (answer) await change(id, request, 'Rule deleted.')
  }

  const listening = snapshot.services.find(
    (service) => exposure(service, snapshot).rule?.id === rule.id
  )
  const source = [
    rule.fromApp || (rule.fromPort && `port ${rule.fromPort}`),
    rule.iface && rule.direction !== 'out' && `via ${rule.iface}`
  ]
  const destination = [
    target.detail,
    rule.to && rule.direction !== 'out' && `to ${rule.to}`,
    rule.direction === 'out' && rule.iface && `via ${rule.iface}`,
    rule.ifaceOut && `via ${rule.ifaceOut}`,
    snapshot.ipv6 && rule.family === 'v4' && !rule.from && !rule.to && 'IPv4 only',
    rule.family === 'v6' && !rule.from && !rule.to && 'IPv6 only',
    rule.log && (rule.log === 'log' ? 'logged' : 'every packet logged'),
    listening?.process && `${listening.process} is listening`
  ]
  const outgoing = rule.direction === 'out'

  return (
    <li className="lane" data-action={rule.action}>
      <div className="end from">
        <strong>{rule.from || (outgoing ? 'This server' : 'Anyone')}</strong>
        <span>{source.filter(Boolean).join(', ')}</span>
      </div>
      <Gate action={rule.action} />
      <div className="end to">
        <strong>
          {outgoing && rule.to ? `${rule.to}, ${target.title}` : target.title}
          {rule.comment && rule.comment !== target.title && <em>{rule.comment}</em>}
        </strong>
        <span>{destination.filter(Boolean).join(', ')}</span>
      </div>
      <div className="tools" role="group" aria-label={name}>
        <IconButton
          icon="up"
          label="Move up"
          disabled={busy || !above}
          onClick={() => above && move(above.id)}
        />
        <IconButton
          icon="down"
          label="Move down"
          disabled={busy || !below}
          onClick={() => below && move(after(below))}
        />
        <IconButton
          icon="edit"
          label="Edit"
          disabled={busy}
          onClick={() => openEditor(id, { spec: rule, id: rule.id, before: after(rule) })}
        />
        <IconButton icon="trash" label="Delete" disabled={busy} onClick={() => void remove()} />
      </div>
      {!isOpenAction(rule.action) && <span className="sr-only">Blocked here</span>}
    </li>
  )
}
