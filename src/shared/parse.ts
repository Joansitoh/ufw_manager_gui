import { mergeVersions, ruleId } from './rules'
import {
  EMPTY_SNAPSHOT_DEFAULTS,
  type AppProfile,
  type LogEntry,
  type LogLevel,
  type Policy,
  type Rule,
  type RuleSpec,
  type Service,
  type Snapshot
} from './types'

export const MARK = '@@UFWM:'

/** Splits script output into its `@@UFWM:name` sections. */
export function sections(output: string): Record<string, string> {
  const result: Record<string, string> = {}
  for (const chunk of output.split(MARK).slice(1)) {
    const end = chunk.indexOf('\n')
    result[chunk.slice(0, end).trim()] = chunk.slice(end + 1).trimEnd()
  }
  return result
}

// No honest line is this long; the cap keeps the patterns below fast on hostile output.
const lines = (text = ''): string[] =>
  text
    .split('\n')
    .map((line) => line.slice(0, 4096).trimEnd())
    .filter(Boolean)

function decodeComment(hex: string): string {
  const bytes = hex.match(/[0-9a-f]{2}/gi)?.map((byte) => parseInt(byte, 16)) ?? []
  return new TextDecoder().decode(new Uint8Array(bytes))
}

interface Tuple {
  spec: RuleSpec
  port: { port: string; proto: string }
}

/**
 * One `### tuple ###` line of user.rules, the format UFW itself reads back:
 * action proto dport dst sport src [dapp sapp] direction[_iface] [comment=hex]
 */
function parseTuple(line: string): Tuple | null {
  const fields = line
    .replace(/^### tuple ###\s*/, '')
    .trim()
    .split(/\s+/)
  let comment = ''
  if (fields.at(-1)?.startsWith('comment=')) comment = decodeComment(fields.pop()!.slice(8))
  if (fields.length < 6 || fields.length > 9) return null
  const [head = '', proto = '', dport = '', dst = '', sport = '', src = ''] = fields
  const [dapp, sapp] = fields.length >= 8 ? fields.slice(6, 8) : ['-', '-']
  const where = fields.length % 2 ? fields.at(-1)! : 'in'

  const route = head.startsWith('route:')
  const [action = '', ...log] = head.replace('route:', '').split('_')
  const value = (text: string): string => (text === 'any' ? '' : text)
  const address = (text: string): string => (/^(0\.0\.0\.0|::)\/0$/.test(text) ? '' : text)
  const app = (name = '-'): string => (name === '-' ? '' : name.replaceAll('%20', ' '))
  const inside = /(?:^|!)in_([^!]+)/.exec(where)?.[1] ?? ''
  const outside = /(?:^|!)out_([^!]+)/.exec(where)?.[1] ?? ''
  const direction = route ? 'route' : where.startsWith('out') ? 'out' : 'in'
  const isApp = app(dapp) || app(sapp)

  return {
    spec: {
      action: action as RuleSpec['action'],
      direction,
      proto: isApp ? '' : value(proto),
      from: address(src),
      fromPort: app(sapp) ? '' : value(sport),
      fromApp: app(sapp),
      to: address(dst),
      toPort: app(dapp) ? '' : value(dport),
      app: app(dapp),
      iface: direction === 'out' ? outside : inside,
      ifaceOut: route ? outside : '',
      log: log.join('_') as RuleSpec['log'],
      comment,
      family: 'both'
    },
    port: { port: value(dport), proto: value(proto) }
  }
}

/** Reads both rule files. Profiles take one entry per port group but are a single rule. */
export function parseRules(v4: string, v6: string): Rule[] {
  const read = (text: string, pos: 'pos4' | 'pos6', size: 'size4' | 'size6'): Rule[] => {
    const found = new Map<string, Rule>()
    lines(text)
      .filter((line) => line.startsWith('### tuple ###'))
      .forEach((line, index) => {
        const tuple = parseTuple(line)
        if (!tuple) return
        const { spec, port } = tuple
        const id = ruleId(spec)
        const known = found.get(id)
        if (known) {
          known[size]++
          known.ports.push(port)
          return
        }
        const rule = { ...spec, id, pos4: 0, pos6: 0, size4: 0, size6: 0, ports: [port] }
        rule[pos] = index + 1
        rule[size] = 1
        found.set(id, rule)
      })
    return [...found.values()]
  }
  return mergeVersions(read(v4, 'pos4', 'size4'), read(v6, 'pos6', 'size6'))
}

export function parseServices(text: string): Service[] {
  const found = new Map<string, Service>()
  for (const line of lines(text)) {
    const [proto = '', , , , local = ''] = line.trim().split(/\s+/)
    if (proto !== 'tcp' && proto !== 'udp') continue
    const split = local.lastIndexOf(':')
    const address = local.slice(0, split).replace(/[[\]]/g, '')
    const port = Number(local.slice(split + 1))
    if (!port) continue
    const process = /users:\(\("([^"]+)"/.exec(line)?.[1] ?? ''
    const service: Service = { proto, address, port, process }
    // A service bound to 0.0.0.0 and [::] is one thing for the user.
    const wildcard = /^(\*|0\.0\.0\.0|::)$/.test(address)
    found.set(`${proto}|${port}|${process}|${wildcard ? '*' : address}`, {
      ...service,
      address: wildcard ? '*' : address
    })
  }
  return [...found.values()].sort((a, b) => a.port - b.port)
}

export function parseApps(text: string): AppProfile[] {
  return text
    .split(/^--$/m)
    .map((block) => ({
      name: /^Profile: (.+)$/m.exec(block)?.[1]?.trim() ?? '',
      title: /^Title: (.+)$/m.exec(block)?.[1]?.trim() ?? '',
      ports: lines(/^Ports?:[ \t]*\n([\s\S]*)$/m.exec(block)?.[1]).map((line) => line.trim())
    }))
    .filter((app) => app.name)
}

export function parseLogs(text: string): LogEntry[] {
  return lines(text)
    .flatMap((line) => {
      const verdict = /\[UFW ([A-Z ]+?)\]/.exec(line)?.[1]
      const time = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d|[A-Z][a-z]{2}\s+\d+ \d\d:\d\d:\d\d)/.exec(line)
      if (!verdict || !time) return []
      const field = (name: string): string =>
        new RegExp(`(?:^|\\s)${name}=(\\S*)`).exec(line)?.[1] ?? ''
      return [
        {
          time: time[1]!.replace('T', ' '),
          verdict,
          iface: field('IN') || field('OUT'),
          outgoing: !field('IN'),
          src: field('SRC'),
          dst: field('DST'),
          proto: field('PROTO').toLowerCase(),
          srcPort: field('SPT'),
          dstPort: field('DPT')
        }
      ]
    })
    .reverse()
}

export function parseSnapshot(output: string): Snapshot {
  const part = sections(output)
  const setting = (text = '', key: string): string =>
    new RegExp(`^${key}=["']?([^"'\\s]*)`, 'm').exec(text)?.[1] ?? ''
  const policy = (chain: string, fallback: Policy): Policy => {
    const value = setting(part.defaults, `DEFAULT_${chain}_POLICY`)
    return value === 'ACCEPT'
      ? 'allow'
      : value === 'REJECT'
        ? 'reject'
        : value === 'DROP'
          ? 'deny'
          : fallback
  }
  const [connection = '', route = ''] = (part.path ?? '').split('\n')
  const [client, , server, port] = connection.trim().split(/\s+/)
  const level = setting(part.conf, 'LOGLEVEL') as LogLevel
  return {
    installed: /^ufw \d/m.test(part.version ?? ''),
    active: /^Status: active/m.test(part.status ?? ''),
    version: /^ufw (\S+)/m.exec(part.version ?? '')?.[1] ?? '',
    os: part.os ?? '',
    hostname: part.host ?? '',
    ipv6:
      /^yes$/i.test(setting(part.defaults, 'IPV6')) && !setting(part.defaults, 'NO_KERNEL_IPV6'),
    logLevel: ['off', 'low', 'medium', 'high', 'full'].includes(level) ? level : 'low',
    defaults: {
      incoming: policy('INPUT', EMPTY_SNAPSHOT_DEFAULTS.incoming),
      outgoing: policy('OUTPUT', EMPTY_SNAPSHOT_DEFAULTS.outgoing),
      routed: policy('FORWARD', EMPTY_SNAPSHOT_DEFAULTS.routed)
    },
    rules: parseRules(part.rules4 ?? '', part.rules6 ?? ''),
    apps: parseApps(part.apps ?? ''),
    services: parseServices(part.services ?? ''),
    interfaces: lines(part.ifaces).filter((name) => name !== 'lo'),
    ssh:
      client && server && port
        ? { client, server, port: Number(port), iface: / dev (\S+)/.exec(route)?.[1] ?? '' }
        : null,
    undoAt: Number(part.undo) || 0,
    sum: part.sum ?? '',
    undoSum: part.undosum ?? ''
  }
}
