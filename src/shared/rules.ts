import { contains, parseCidr } from './net'
import type { Change, Family, Rule, RuleSpec, Service, Snapshot } from './types'

export const PROTOCOLS = ['tcp', 'udp', 'ah', 'esp', 'gre', 'igmp', 'ipv6'] as const
const V4_ONLY = ['igmp', 'ipv6']

export const EMPTY_RULE: RuleSpec = {
  action: 'allow',
  direction: 'in',
  proto: '',
  from: '',
  fromPort: '',
  fromApp: '',
  to: '',
  toPort: '',
  app: '',
  iface: '',
  ifaceOut: '',
  log: '',
  comment: '',
  family: 'both'
}

export type RuleErrors = Partial<Record<keyof RuleSpec, string>>

const PORT = /^\d{1,5}(:\d{1,5})?(,\d{1,5}(:\d{1,5})?)*$/
// No leading dash: UFW would read --something as one of its own options.
const IFACE = /^[a-zA-Z0-9_.+,=%@][a-zA-Z0-9_.+,=%@-]{0,14}$/
const APP = /^[a-zA-Z0-9][a-zA-Z0-9 _.+-]{0,63}$/

function portError(port: string): string | undefined {
  if (!port) return
  if (!PORT.test(port)) return 'Use a port, a range like 6000:6010, or a list like 80,443.'
  // Every "," and ":" counts towards the 15-port limit of iptables multiport.
  if (port.split(/[,:]/).length > 15) return 'UFW takes at most 15 ports in one rule.'
  for (const part of port.split(',')) {
    const [start = 0, end] = part.split(':').map(Number)
    if (start < 1 || start > 65535 || (end !== undefined && end > 65535))
      return 'Ports go from 1 to 65535.'
    if (end !== undefined && start >= end) return 'A range must go from low to high.'
  }
  return
}

function addressFamily(address: string): Family {
  if (!address) return 'both'
  return address.includes(':') ? 'v6' : 'v4'
}

/** The IP family the rule applies to once its addresses and protocol are considered. */
export function familyOf(rule: RuleSpec): Family {
  const family = addressFamily(rule.from || rule.to)
  if (family !== 'both') return family
  return V4_ONLY.includes(rule.proto) ? 'v4' : rule.family
}

/**
 * The only gate between user input and a root shell: every field is checked against an
 * allow-list, so nothing that passes can contain a quote, a backslash or a newline.
 */
export function validateRule(rule: RuleSpec): RuleErrors {
  const errors: RuleErrors = {}
  const oneOf = (key: keyof RuleSpec, allowed: readonly string[]): void => {
    if (!allowed.includes(rule[key])) errors[key] = 'Unknown value.'
  }
  oneOf('action', ['allow', 'deny', 'reject', 'limit'])
  oneOf('direction', ['in', 'out', 'route'])
  oneOf('proto', ['', ...PROTOCOLS])
  oneOf('log', ['', 'log', 'log-all'])
  oneOf('family', ['both', 'v4', 'v6'])

  for (const key of ['from', 'to'] as const)
    if (rule[key] && !parseCidr(rule[key]))
      errors[key] = 'Use an IP address or a network like 10.0.0.0/8.'
  if (
    !errors.from &&
    !errors.to &&
    rule.from &&
    rule.to &&
    addressFamily(rule.from) !== addressFamily(rule.to)
  )
    errors.to = 'Source and destination must both be IPv4 or both be IPv6.'

  for (const key of ['fromPort', 'toPort'] as const) {
    const error = portError(rule[key])
    if (error) errors[key] = error
    else if (rule[key] && rule.proto && !['tcp', 'udp'].includes(rule.proto))
      errors[key] = `${rule.proto} has no ports.`
    else if (/[,:]/.test(rule[key]) && !rule.proto)
      errors.proto = 'Port lists and ranges need TCP or UDP.'
  }
  for (const key of ['app', 'fromApp'] as const)
    if (rule[key] && (!APP.test(rule[key]) || /^(all|\d+)$/.test(rule[key])))
      errors[key] = 'Not a valid application profile name.'
  if (rule.app && rule.toPort) errors.toPort = 'The application profile already sets the ports.'
  if (rule.fromApp && rule.fromPort) errors.fromPort = 'The profile already sets the ports.'
  if ((rule.app || rule.fromApp) && rule.proto)
    errors.proto = 'The application profile already sets the protocol.'

  for (const key of ['iface', 'ifaceOut'] as const)
    if (rule[key] && (!IFACE.test(rule[key]) || /^\.{1,2}$/.test(rule[key])))
      errors[key] = 'Not a valid interface name.'
  if (rule.ifaceOut && rule.direction !== 'route')
    errors.ifaceOut = 'Only routed rules have a second interface.'
  if (V4_ONLY.includes(rule.proto) && [rule.from, rule.to].some((a) => a.includes(':')))
    errors.proto = `${rule.proto} only works with IPv4.`

  if (rule.comment.length > 120) errors.comment = 'Keep it under 120 characters.'
  // eslint-disable-next-line no-control-regex
  else if (/['\\\u0000-\u001f\u007f]/.test(rule.comment))
    errors.comment = 'UFW does not accept quotes (\u0027), backslashes or line breaks here.'
  return errors
}

/** Rule arguments in UFW's full syntax. `family` pins an any-to-any rule to one IP version. */
function ruleArgs(rule: RuleSpec, prefix: string[], family: Family, comment: boolean): string[] {
  const args: string[] = rule.direction === 'route' ? ['route'] : []
  args.push(...prefix, rule.action)
  if (rule.direction === 'route') {
    if (rule.iface) args.push('in', 'on', rule.iface)
    if (rule.ifaceOut) args.push('out', 'on', rule.ifaceOut)
  } else {
    args.push(rule.direction)
    if (rule.iface) args.push('on', rule.iface)
  }
  if (rule.log) args.push(rule.log)
  args.push('from', rule.from || 'any')
  if (rule.fromApp) args.push('app', rule.fromApp)
  else if (rule.fromPort) args.push('port', rule.fromPort)
  const any = rule.from || family === 'both' ? 'any' : family === 'v4' ? '0.0.0.0/0' : '::/0'
  args.push('to', rule.to || any)
  if (rule.app) args.push('app', rule.app)
  else if (rule.toPort) args.push('port', rule.toPort)
  if (rule.proto) args.push('proto', rule.proto)
  if (comment && rule.comment) args.push('comment', rule.comment)
  return args
}

/** Same traffic, whatever the comment. */
export function sameRule(a: RuleSpec, b: RuleSpec): boolean {
  return specKey(a) === specKey(b) && a.action === b.action && a.log === b.log
}

/** Addresses as UFW compares them: IPv4 networks lose their host bits, IPv6 ones keep them. */
function addressKey(address: string): string {
  const cidr = parseCidr(address)
  if (!cidr) return address
  if (cidr.bits === 0) return ''
  const host = BigInt(cidr.v6 ? 0 : 32 - cidr.bits)
  return `${cidr.v6 ? 6 : 4}:${((cidr.value >> host) << host).toString(16)}/${cidr.bits}`
}

const portKey = (port: string): string =>
  port
    .split(',')
    .sort((a, b) => parseInt(a) - parseInt(b))
    .join(',')

/** Two rules with the same key are the same rule for UFW, which then keeps only one of them. */
export function specKey(rule: RuleSpec): string {
  return [
    rule.direction,
    rule.app || rule.fromApp ? '' : rule.proto,
    addressKey(rule.from),
    rule.fromApp.toLowerCase() || portKey(rule.fromPort),
    addressKey(rule.to),
    rule.app.toLowerCase() || portKey(rule.toPort),
    rule.iface,
    rule.ifaceOut
  ].join('|')
}

export const ruleId = (rule: RuleSpec): string => `${specKey(rule)}|${rule.action}|${rule.log}`

type Version = 'v4' | 'v6'

/** UFW keeps one list per IP version, and each is matched on its own. */
export const rulesFor = (snapshot: Snapshot, version: Version): Rule[] => {
  const position = version === 'v4' ? 'pos4' : 'pos6'
  return snapshot.rules.filter((rule) => rule[position]).sort((a, b) => a[position] - b[position])
}

/** Joins both lists into the one shown to the user, pairing twins and keeping each order. */
export function mergeVersions(v4: Rule[], v6: Rule[]): Rule[] {
  const twins = new Map(v6.map((rule) => [ruleId(rule), rule]))
  const paired = new Map<Rule, Rule>()
  for (const rule of v4) {
    const twin = rule.from || rule.to ? undefined : twins.get(ruleId(rule))
    if (twin) paired.set(rule, twin)
  }
  const alone = v6.filter((rule) => ![...paired.values()].includes(rule))
  const only = (rule: Rule, family: Version): Rule => ({
    ...rule,
    family,
    id: `${ruleId(rule)}|${family}`
  })
  const merged: Rule[] = []
  for (const rule of v4) {
    const twin = paired.get(rule)
    if (!twin) {
      merged.push(only(rule, 'v4'))
      continue
    }
    while (alone[0] && alone[0].pos6 < twin.pos6) merged.push(only(alone.shift()!, 'v6'))
    const { pos6, size6 } = twin
    merged.push({ ...rule, family: 'both', id: ruleId(rule), pos6, size6 })
  }
  return [...merged, ...alone.map((rule) => only(rule, 'v6'))]
}

export function sshRule(port: number): RuleSpec {
  return { ...EMPTY_RULE, toPort: String(port), proto: 'tcp', comment: 'SSH' }
}

/** `0.0.0.0/0` means "any IPv4 address", which the model expresses with `family`. */
function tidy(spec: RuleSpec): RuleSpec {
  const zero = [spec.from, spec.to].find((address) => parseCidr(address)?.bits === 0)
  if (!zero) return spec
  const clear = (address: string): string => (parseCidr(address)?.bits === 0 ? '' : address)
  return {
    ...spec,
    from: clear(spec.from),
    to: clear(spec.to),
    family: zero.includes(':') ? 'v6' : 'v4'
  }
}

/**
 * Works out the `ufw` commands for a change and the state they leave behind, by replaying what
 * UFW does with its two rule lists. Previews, lockout checks and execution all come from here.
 */
function plan(
  change: Change,
  snapshot: Snapshot
): { commands: string[][]; after: Partial<Snapshot> } {
  const commands: string[][] = []
  const lists = { v4: rulesFor(snapshot, 'v4'), v6: rulesFor(snapshot, 'v6') }

  const versionsOf = (rule: RuleSpec): Version[] => {
    const family = familyOf(rule)
    if (family !== 'both') return [family]
    // IPv6 first: UFW numbers it after all IPv4 rules, so adding there moves no other position.
    return snapshot.ipv6 ? ['v6', 'v4'] : ['v4']
  }
  const asRule = (input: RuleSpec): Rule => {
    const spec = tidy(input)
    const app = spec.app || spec.fromApp
    const profile = snapshot.apps.find(({ name }) => name.toLowerCase() === app.toLowerCase())
    const size = profile?.ports.length || 1
    return {
      ...spec,
      family: familyOf(spec),
      id: '',
      pos4: 0,
      pos6: 0,
      size4: size,
      size6: size,
      ports: spec.app
        ? (profile?.ports ?? []).map(splitPortProto)
        : [{ port: spec.toPort, proto: spec.proto }]
    }
  }
  const remove = (rule: Rule, only?: Version): void => {
    commands.push(ruleArgs(rule, ['delete'], only ?? familyOf(rule), false))
    for (const version of only ? [only] : (['v4', 'v6'] as const))
      lists[version] = lists[version].filter((other) => other !== rule)
  }
  const append = (rule: Rule): void => {
    commands.push(ruleArgs(rule, [], familyOf(rule), true))
    for (const version of versionsOf(rule)) {
      // UFW updates a rule for the same traffic where it is instead of adding another one.
      const index = lists[version].findIndex((other) => specKey(other) === specKey(rule))
      lists[version] = index === -1 ? [...lists[version], rule] : lists[version].with(index, rule)
    }
  }
  const insert = (rule: Rule, before: string, version: Version): void => {
    // UFW ignores an insert when the same traffic already has a rule, so that one goes first.
    const twin = lists[version].find((other) => specKey(other) === specKey(rule))
    if (twin) remove(twin, version)
    const list = lists[version]
    const from = snapshot.rules.findIndex((other) => other.id === before)
    const next = snapshot.rules.slice(from).find((other) => list.includes(other))
    const index = next ? list.indexOf(next) : list.length
    const size = version === 'v4' ? 'size4' : 'size6'
    const position = list.slice(0, index).reduce((sum, other) => sum + other[size], 1)
    const tail = list.slice(index)
    // UFW counts positions in file entries but refuses those above its number of rules. After a
    // profile with several entries some places can't be named: move what follows instead.
    const reachable = position <= list.length
    if (tail.length && !reachable) tail.forEach((other) => remove(other, version))
    const offset = version === 'v6' ? lists.v4.length : 0
    const prefix = tail.length && reachable ? ['insert', String(position + offset)] : []
    commands.push(ruleArgs(rule, prefix, version, true))
    if (!reachable) tail.forEach((other) => commands.push(ruleArgs(other, [], version, true)))
    lists[version] = [...list.slice(0, index), rule, ...tail]
  }
  const add = (spec: RuleSpec, before: string | null): void => {
    const rule = asRule(spec)
    if (before === null || !snapshot.rules.some((other) => other.id === before)) append(rule)
    else versionsOf(rule).forEach((version) => insert(rule, before, version))
  }
  const rulesNow = (): Rule[] => {
    const place = (version: Version): Rule[] => {
      let position = 1
      const size = version === 'v4' ? 'size4' : 'size6'
      return lists[version].map((rule) => {
        const start = position
        position += rule[size]
        return version === 'v4'
          ? { ...rule, pos4: start, pos6: 0, size6: 0 }
          : { ...rule, pos6: start, pos4: 0, size4: 0 }
      })
    }
    return mergeVersions(place('v4'), place('v6'))
  }

  switch (change.kind) {
    case 'add':
      change.rules.forEach((rule) => add(rule, change.before))
      return { commands, after: { rules: rulesNow() } }
    case 'delete':
      snapshot.rules.filter((rule) => change.ids.includes(rule.id)).forEach((rule) => remove(rule))
      return { commands, after: { rules: rulesNow() } }
    case 'replace': {
      const old = snapshot.rules.find((rule) => rule.id === change.id)
      if (old) remove(old)
      add(change.rule, change.before)
      return { commands, after: { rules: rulesNow() } }
    }
    case 'default':
      return {
        commands: [['default', change.policy, change.direction]],
        after: { defaults: { ...snapshot.defaults, [change.direction]: change.policy } }
      }
    case 'logging':
      return { commands: [['logging', change.level]], after: { logLevel: change.level } }
    case 'enable':
      if (change.allowSsh && snapshot.ssh)
        add(sshRule(snapshot.ssh.port), snapshot.rules[0]?.id ?? null)
      return {
        commands: [...commands, ['--force', 'enable']],
        after: { active: true, rules: rulesNow() }
      }
    case 'disable':
      return { commands: [['--force', 'disable']], after: { active: false } }
    case 'reset':
      return { commands: [['--force', 'reset']], after: { active: false, rules: [] } }
    case 'reload':
      return { commands: [['reload']], after: {} }
    case 'undo':
      return { commands, after: {} }
  }
}

/** Every `ufw` invocation (without the leading `ufw`) a change needs, in order. */
export const commandsFor = (change: Change, snapshot: Snapshot): string[][] =>
  plan(change, snapshot).commands

/** How the server will look after `change`, to spot lockouts before they happen. */
export const predict = (change: Change, snapshot: Snapshot): Snapshot => ({
  ...snapshot,
  ...plan(change, snapshot).after
})

export function quote(arg: string): string {
  return /^[a-zA-Z0-9_.,:/=@%+-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", `'\\''`)}'`
}

export const showCommand = (args: string[]): string => ['ufw', ...args].map(quote).join(' ')

export function splitPortProto(text: string): { port: string; proto: string } {
  const [port = '', proto = ''] = text.split('/')
  return { port, proto }
}

const coversPort = (rule: Rule, port: number, proto: string): boolean =>
  rule.ports.some(
    (entry) =>
      (!entry.proto || entry.proto === proto) &&
      (!entry.port ||
        entry.port.split(',').some((part) => {
          const [start = 0, end = start] = part.split(':').map(Number)
          return port >= start && port <= end
        }))
  )

const matches = (network: string, address: string): boolean => {
  if (!network) return true
  const [outer, inner] = [parseCidr(network), parseCidr(address)]
  return Boolean(outer && inner && contains(outer, inner))
}

const letsIn = (action: string): boolean => action === 'allow' || action === 'limit'
const unmapped = (address: string): string => address.replace(/^::ffff:(?=\d+\.)/i, '')
const versionOf = (address: string): Version => (address.includes(':') ? 'v6' : 'v4')

/** The rule that decides whether a new SSH connection like ours gets in; null means the default. */
export function sshDecision(snapshot: Snapshot): { open: boolean; rule: Rule | null } {
  const { ssh } = snapshot
  if (!snapshot.active || !ssh) return { open: true, rule: null }
  const [client, server] = [unmapped(ssh.client), unmapped(ssh.server)]
  const version = versionOf(client)
  // With IPV6=no UFW drops all IPv6 traffic, whatever the rules say.
  if (version === 'v6' && !snapshot.ipv6) return { open: false, rule: null }

  const decides = (rule: Rule): boolean => {
    if (rule.direction !== 'in' || !coversPort(rule, ssh.port, 'tcp')) return false
    if (!matches(rule.from, client) || !matches(rule.to, server)) return false
    // Where it can't be known whether the rule applies, assume the worst outcome.
    const unsure = rule.fromPort || rule.fromApp || (rule.iface && !ssh.iface)
    if (unsure) return !letsIn(rule.action)
    return (
      !rule.iface ||
      rule.iface === ssh.iface ||
      (rule.iface.endsWith('+') && ssh.iface.startsWith(rule.iface.slice(0, -1)))
    )
  }
  const rule = rulesFor(snapshot, version).find(decides)
  return { open: letsIn(rule?.action ?? snapshot.defaults.incoming), rule: rule ?? null }
}

export type Exposure = 'open' | 'some' | 'blocked' | 'local'

export const isLoopback = (address: string): boolean =>
  /^(127\.|::1$|::ffff:127\.)/i.test(address.replace(/%.*/, ''))

/** Who can reach a listening service, following UFW's first-match order. */
export function exposure(
  service: Service,
  snapshot: Snapshot
): { level: Exposure; rule: Rule | null; docker: boolean } {
  if (isLoopback(service.address)) return { level: 'local', rule: null, docker: false }
  // Docker publishes ports with its own NAT rules, which run before UFW's chains.
  if (service.process === 'docker-proxy') return { level: 'open', rule: null, docker: true }
  if (!snapshot.active) return { level: 'open', rule: null, docker: false }

  const bound = service.address === '*' ? null : service.address.replace(/%.*/, '')
  const reach = (version: Version): { level: Exposure; rule: Rule | null } => {
    let partial: Rule | null = null
    for (const rule of rulesFor(snapshot, version)) {
      if (rule.direction !== 'in' || !coversPort(rule, service.port, service.proto)) continue
      if (bound && !matches(rule.to, bound)) continue
      const everyone =
        !rule.from && !rule.fromPort && !rule.fromApp && !rule.iface && (!rule.to || bound)
      if (everyone && letsIn(rule.action)) return { level: 'open', rule }
      if (everyone) return { level: partial ? 'some' : 'blocked', rule: partial ?? rule }
      if (letsIn(rule.action)) partial ??= rule
    }
    if (letsIn(snapshot.defaults.incoming)) return { level: 'open', rule: null }
    return { level: partial ? 'some' : 'blocked', rule: partial }
  }
  const versions: Version[] = bound ? [versionOf(bound)] : ['v4', 'v6']
  const results = versions
    .filter((version) => version === 'v4' || snapshot.ipv6)
    .map((version) => reach(version))
  const widest =
    results.find(({ level }) => level === 'open') ??
    results.find(({ level }) => level === 'some') ??
    results[0]
  return { level: 'blocked', rule: null, ...widest, docker: false }
}

/** Reads a `ufw` command typed or pasted by the user into a rule. Never executed as text. */
export function parseCommand(text: string): RuleSpec {
  const tokens = [...text.matchAll(/'([^']*)'|"([^"]*)"|(\S+)/g)].map(
    (match) => match[1] ?? match[2] ?? match[3] ?? ''
  )
  const rule: RuleSpec = { ...EMPTY_RULE }
  let index = 0
  const peek = (): string => (tokens[index] ?? '').toLowerCase()
  const take = (): string => {
    const token = tokens[index++]
    if (token === undefined) throw new Error('The command ends too early.')
    return token
  }
  if (peek() === 'sudo') index++
  if (peek() === 'ufw') index++
  if (peek() === 'route') {
    index++
    rule.direction = 'route'
  }
  if (peek() === 'insert') index += 2
  if (peek() === 'prepend') index++
  const action = take().toLowerCase()
  if (!['allow', 'deny', 'reject', 'limit'].includes(action))
    throw new Error('Start with allow, deny, reject or limit.')
  rule.action = action as RuleSpec['action']

  let side: 'from' | 'to' | null = null
  while (index < tokens.length) {
    const token = take()
    switch (token.toLowerCase()) {
      case 'in':
      case 'out': {
        const direction = token.toLowerCase() as 'in' | 'out'
        if (rule.direction !== 'route') rule.direction = direction
        if (peek() === 'on') {
          index++
          rule[rule.direction === 'route' && direction === 'out' ? 'ifaceOut' : 'iface'] = take()
        }
        break
      }
      case 'log':
      case 'log-all':
        rule.log = token.toLowerCase() as 'log' | 'log-all'
        break
      case 'from':
      case 'to': {
        side = token.toLowerCase() as 'from' | 'to'
        const address = take().toLowerCase()
        rule[side] = address === 'any' ? '' : address
        break
      }
      case 'port':
        if (!side) throw new Error('"port" goes after "from" or "to".')
        rule[side === 'from' ? 'fromPort' : 'toPort'] = take()
        break
      case 'app':
        if (!side) throw new Error('"app" goes after "from" or "to".')
        rule[side === 'from' ? 'fromApp' : 'app'] = take()
        break
      case 'proto': {
        const proto = take().toLowerCase()
        rule.proto = proto === 'any' ? '' : proto
        break
      }
      case 'comment':
        rule.comment = take()
        break
      default: {
        if (side || rule.toPort || rule.app) throw new Error(`I don't understand "${token}".`)
        const { port, proto } = splitPortProto(token)
        if (/^\d/.test(port)) Object.assign(rule, { toPort: port, proto })
        else rule.app = token
      }
    }
  }
  const [error] = Object.values(validateRule(rule))
  if (error) throw new Error(error)
  return tidy(rule)
}

/** Accepts anything (IPC argument, imported file) and returns a clean, valid rule or throws. */
export function toRuleSpec(input: unknown): RuleSpec {
  const source = (typeof input === 'object' && input ? input : {}) as Record<string, unknown>
  const rule = Object.fromEntries(
    Object.entries(EMPTY_RULE).map(([key, fallback]) => {
      const value: unknown = source[key] ?? fallback
      if (typeof value !== 'string') throw new Error(`Rule field "${key}" must be text.`)
      return [key, value]
    })
  ) as unknown as RuleSpec
  const [first] = Object.entries(validateRule(rule))
  if (first) throw new Error(`${first[0]}: ${first[1]}`)
  return tidy(rule)
}
