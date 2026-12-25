import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { EMPTY_RULE } from '../../shared/rules'
import type { LogEntry, Snapshot } from '../../shared/types'
import { portName } from './labels'
import { loadLogs, openEditor } from './store'

const PAGE = 200
const POLL = 5000

const haystack = (entry: LogEntry): string =>
  `${entry.src} ${entry.dst} ${entry.dstPort} ${entry.proto} ${entry.iface} ${entry.verdict} ${portName(entry.dstPort)}`.toLowerCase()

export function LogView(props: {
  id: string
  logs: LogEntry[] | null
  snapshot: Snapshot
  busy: boolean
}): ReactNode {
  const { id, logs, snapshot, busy } = props
  const [search, setSearch] = useState('')
  const [live, setLive] = useState(false)
  const [limit, setLimit] = useState(PAGE)

  useEffect(() => {
    void loadLogs(id)
  }, [id])
  useEffect(() => {
    if (!live) return
    const timer = setInterval(() => void loadLogs(id), POLL)
    return () => clearInterval(timer)
  }, [id, live])

  const found = useMemo(() => {
    const words = search.toLowerCase().split(/\s+/).filter(Boolean)
    return (logs ?? []).filter((entry) => {
      const text = haystack(entry)
      return words.every((word) => text.includes(word))
    })
  }, [logs, search])

  const sources = useMemo(() => {
    const counts = new Map<string, number>()
    for (const { src, verdict, outgoing } of logs ?? [])
      if (verdict.includes('BLOCK') && !outgoing) counts.set(src, (counts.get(src) ?? 0) + 1)
    return [...counts].sort((a, b) => b[1] - a[1]).slice(0, 6)
  }, [logs])

  if (!logs)
    return <p className="empty">{busy ? 'Reading the log…' : 'The log could not be read.'}</p>
  if (!logs.length)
    return (
      <p className="empty">
        {snapshot.logLevel === 'off'
          ? 'Logging is off. Turn it on in Settings to see what the firewall blocks.'
          : 'Nothing logged yet.'}
      </p>
    )

  const block = (from: string): void =>
    openEditor(id, {
      id: null,
      before: snapshot.rules[0]?.id ?? null,
      spec: { ...EMPTY_RULE, action: 'deny', from }
    })
  const most = sources[0]?.[1] ?? 1

  return (
    <div className="log">
      {sources.length > 0 && (
        <section>
          <h2>Most blocked</h2>
          <ul className="sources">
            {sources.map(([source, count]) => (
              <li key={source}>
                <button
                  type="button"
                  title="Show only this address"
                  onClick={() => setSearch(source)}
                >
                  {source}
                </button>
                <meter min={0} max={most} value={count} aria-label={`${count} blocked packets`} />
                <span className="muted">{count}</span>
                {source === snapshot.ssh?.client ? (
                  <span className="you">You</span>
                ) : (
                  <button type="button" className="button" onClick={() => block(source)}>
                    Block
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      <div className="filters">
        <input
          type="search"
          aria-label="Filter the log"
          placeholder="Filter by address, port, protocol…"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <label className="check">
          <input
            type="checkbox"
            checked={live}
            onChange={(event) => setLive(event.target.checked)}
          />
          Keep updating
        </label>
      </div>
      <table>
        <thead>
          <tr>
            <th>Server time</th>
            <th>Result</th>
            <th>From</th>
            <th>To port</th>
            <th>Interface</th>
          </tr>
        </thead>
        <tbody>
          {found.slice(0, limit).map((entry, index) => (
            <tr key={`${entry.time}-${found.length - index}`}>
              <td>{entry.time}</td>
              <td data-verdict={entry.verdict}>{entry.verdict.toLowerCase()}</td>
              <td>{entry.src}</td>
              <td>
                {entry.dstPort ? `${entry.dstPort}/${entry.proto}` : entry.proto}{' '}
                <span className="muted">{portName(entry.dstPort)}</span>
              </td>
              <td>
                {entry.iface}
                {entry.outgoing && ' (out)'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {found.length === 0 && <p className="empty">Nothing matches that filter.</p>}
      {found.length > limit && (
        <button type="button" className="button" onClick={() => setLimit(limit + PAGE)}>
          Show more ({found.length - limit} left)
        </button>
      )}
    </div>
  )
}
