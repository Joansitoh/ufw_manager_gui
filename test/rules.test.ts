import { describe, expect, it } from 'vitest'
import { contains, parseCidr, splitHostPort } from '../src/shared/net'
import { parseApps, parseLogs, parseRules, parseServices, parseSnapshot } from '../src/shared/parse'
import {
  EMPTY_RULE,
  commandsFor,
  exposure,
  parseCommand,
  predict,
  showCommand,
  sshDecision,
  toRuleSpec,
  validateRule
} from '../src/shared/rules'
import { EMPTY_SNAPSHOT_DEFAULTS, type RuleSpec, type Snapshot } from '../src/shared/types'

const tuple = (line: string): string => `### tuple ### ${line}`
const snapshot = (v4: string[], v6: string[] = [], more: Partial<Snapshot> = {}): Snapshot => ({
  installed: true,
  active: true,
  version: '0.36.2',
  os: '',
  hostname: '',
  ipv6: true,
  logLevel: 'low',
  defaults: EMPTY_SNAPSHOT_DEFAULTS,
  rules: parseRules(v4.map(tuple).join('\n'), v6.map(tuple).join('\n')),
  apps: [],
  services: [],
  interfaces: [],
  ssh: { client: '203.0.113.50', server: '10.0.0.5', port: 22, iface: 'eth0' },
  undoAt: 0,
  sum: '',
  undoSum: '',
  ...more
})
const rule = (fields: Partial<RuleSpec>): RuleSpec => ({ ...EMPTY_RULE, ...fields })

describe('addresses', () => {
  it('matches networks', () => {
    const inside = (network: string, address: string): boolean =>
      contains(parseCidr(network)!, parseCidr(address)!)
    expect(inside('10.0.0.0/8', '10.200.1.1')).toBe(true)
    expect(inside('10.0.0.0/255.0.0.0', '11.0.0.1')).toBe(false)
    expect(inside('2001:db8::/32', '2001:db8:1::5')).toBe(true)
    expect(inside('0.0.0.0/0', '::1')).toBe(false)
  })
  it('rejects malformed input', () => {
    for (const bad of ['', '1.2.3', '1.2.3.256', '01.2.3.4', '1.2.3.4/33', '::1::', '1.1.1.1/8/8'])
      expect(parseCidr(bad), bad).toBeNull()
  })
  it('splits host and port', () => {
    expect(splitHostPort('example.com:2222')).toEqual({ host: 'example.com', port: 2222 })
    expect(splitHostPort('[::1]:22')).toEqual({ host: '::1', port: 22 })
    expect(splitHostPort('fe80::1')).toEqual({ host: 'fe80::1', port: 22 })
  })
})

describe('validation', () => {
  it('stops anything that could reach a shell', () => {
    const attacks = ["1'; reboot #", '$(id)', '`id`', '22\nreboot', '22 && id', "a\\'b", '--force']
    for (const attack of attacks) {
      for (const field of ['from', 'to', 'toPort', 'fromPort', 'proto', 'iface', 'app'] as const)
        expect(() => toRuleSpec(rule({ [field]: attack })), `${field}: ${attack}`).toThrow()
    }
    for (const attack of ["it's", 'a\\b', 'a\nb'])
      expect(() => toRuleSpec(rule({ comment: attack }))).toThrow()
  })
  it('quotes free text, where shell characters are harmless', () => {
    const { rules } = { rules: [rule({ toPort: '22', comment: '$(id) `x` "y"; ñ' })] }
    const [command] = commandsFor({ kind: 'add', rules, before: null }, snapshot([]))
    expect(showCommand(command!)).toBe(
      `ufw allow in from any to any port 22 comment '$(id) \`x\` "y"; ñ'`
    )
  })
  it('knows the limits of UFW', () => {
    expect(validateRule(rule({ toPort: '80,443' })).proto).toBeDefined()
    expect(validateRule(rule({ toPort: '80,443', proto: 'tcp' }))).toEqual({})
    expect(validateRule(rule({ toPort: '70000' })).toPort).toBeDefined()
    expect(validateRule(rule({ toPort: '90:80', proto: 'tcp' })).toPort).toBeDefined()
    expect(validateRule(rule({ from: '1.1.1.1', to: '::1' })).to).toBeDefined()
  })
})

describe('rule files', () => {
  it('reads every kind of tuple', () => {
    const { rules } = snapshot(
      [
        'allow tcp 137,138 0.0.0.0/0 any 0.0.0.0/0 Samba - in',
        'allow tcp 139,445 0.0.0.0/0 any 0.0.0.0/0 Samba - in',
        'route:allow_log tcp 80 10.1.1.1 any 0.0.0.0/0 in_eth0!out_eth1',
        'deny any any 0.0.0.0/0 any 10.0.0.0/8 out_wg0 comment=686f6c61'
      ],
      ['allow udp 53 ::/0 any ::/0 in']
    )
    expect(rules).toMatchObject([
      { app: 'Samba', toPort: '', proto: '', size4: 2, family: 'v4' },
      { direction: 'route', log: 'log', iface: 'eth0', ifaceOut: 'eth1', to: '10.1.1.1', pos4: 3 },
      { direction: 'out', iface: 'wg0', from: '10.0.0.0/8', comment: 'hola' },
      { family: 'v6', toPort: '53', pos6: 1, pos4: 0 }
    ])
  })
  it('inserts at the exact place in both IP versions', () => {
    const state = snapshot(
      ['allow tcp 22 0.0.0.0/0 any 0.0.0.0/0 in', 'allow tcp 80 0.0.0.0/0 any 0.0.0.0/0 in'],
      ['allow tcp 80 ::/0 any ::/0 in']
    )
    const change = { kind: 'add', rules: [rule({ toPort: '443' })], before: state.rules[1]!.id }
    expect(commandsFor(change as never, state).map(showCommand)).toEqual([
      'ufw insert 3 allow in from any to ::/0 port 443',
      'ufw insert 2 allow in from any to 0.0.0.0/0 port 443'
    ])
  })
})

describe('commands typed by hand', () => {
  it('understands short and full syntax', () => {
    expect(parseCommand('sudo ufw allow 22/tcp')).toMatchObject({ toPort: '22', proto: 'tcp' })
    expect(parseCommand("allow 'Nginx Full'")).toMatchObject({ app: 'Nginx Full' })
    expect(
      parseCommand('ufw limit in on eth0 from 10.0.0.0/8 to any port 22 proto tcp comment "x y"')
    ).toMatchObject({ action: 'limit', iface: 'eth0', from: '10.0.0.0/8', comment: 'x y' })
  })
  it('explains what it can not read', () => {
    expect(() => parseCommand('ufw allow 22; reboot')).toThrow()
    expect(() => parseCommand('ufw enable')).toThrow(/allow, deny/)
  })
})

describe('lockout prediction', () => {
  const ssh = 'limit tcp 22 0.0.0.0/0 any 0.0.0.0/0 in'
  it('sees a deleted, shadowed or missing SSH rule', () => {
    const state = snapshot([ssh])
    expect(sshDecision(state).open).toBe(true)
    const after = (change: Parameters<typeof predict>[0]): boolean =>
      sshDecision(predict(change, state)).open
    expect(after({ kind: 'delete', ids: [state.rules[0]!.id] })).toBe(false)
    const block = rule({ action: 'deny', from: '203.0.113.0/24' })
    expect(after({ kind: 'add', rules: [block], before: state.rules[0]!.id })).toBe(false)
    expect(after({ kind: 'add', rules: [block], before: null })).toBe(true)
    // Same traffic, other action: UFW replaces the rule in place.
    const same = rule({ action: 'deny', toPort: '22', proto: 'tcp' })
    expect(after({ kind: 'add', rules: [same], before: null })).toBe(false)
  })
  it('recognises the same rule spelled in another way', () => {
    const turnsInto = (existing: string, added: Partial<RuleSpec>): boolean =>
      sshDecision(
        predict(
          { kind: 'add', rules: [rule({ action: 'deny', ...added })], before: null },
          snapshot([existing], [], { apps: [{ name: 'OpenSSH', title: '', ports: ['22/tcp'] }] })
        )
      ).open
    expect(
      turnsInto('allow any 22 0.0.0.0/0 any 203.0.113.0/24 in', {
        from: '203.0.113.50/24',
        toPort: '22'
      })
    ).toBe(false)
    expect(
      turnsInto('allow tcp 22,443 0.0.0.0/0 any 0.0.0.0/0 in', { toPort: '443,22', proto: 'tcp' })
    ).toBe(false)
    expect(turnsInto('allow tcp 22 0.0.0.0/0 any 0.0.0.0/0 OpenSSH - in', { app: 'openssh' })).toBe(
      false
    )
  })
  it('follows the IPv6 list for IPv6 connections', () => {
    const client = { client: '2001:db8::50', server: '2001:db8::1', port: 22, iface: 'eth0' }
    const v6 = [
      'allow any any ::/0 any 2001:db8::50 in',
      'deny any any ::/0 any 2001:db8::/32 in',
      'allow tcp 22 ::/0 any ::/0 in'
    ]
    const state = snapshot([ssh.replace('limit', 'allow')], v6, { ssh: client })
    expect(sshDecision(state)).toMatchObject({ open: true, rule: { from: '2001:db8::50' } })
    const change = { kind: 'delete' as const, ids: [state.rules[0]!.id] }
    expect(sshDecision(predict(change, state)).open).toBe(false)
    expect(sshDecision({ ...state, ipv6: false }).open).toBe(false)
  })
  it('assumes the worst about blocking rules it can not judge', () => {
    const allow = 'allow tcp 22 0.0.0.0/0 any 0.0.0.0/0 in'
    for (const block of [
      'deny any any 0.0.0.0/0 any 0.0.0.0/0 in_eth+',
      'deny tcp any 0.0.0.0/0 1024:65535 0.0.0.0/0 in'
    ])
      expect(sshDecision(snapshot([block, allow])).open, block).toBe(false)
  })
  it('does not trust rules for another interface or address', () => {
    expect(sshDecision(snapshot(['allow tcp 22 0.0.0.0/0 any 0.0.0.0/0 in_wg0'])).open).toBe(false)
    expect(sshDecision(snapshot(['allow tcp 22 0.0.0.0/0 any 10.0.0.0/8 in'])).open).toBe(false)
  })
})

describe('server output', () => {
  it('stays fast with hostile text', () => {
    const start = performance.now()
    parseSnapshot(`@@UFWM:apps\nPort:${'\n'.repeat(2e6)}@@UFWM:os\n${' '.repeat(2e6)}x`)
    parseLogs(`${'[UFW '.repeat(4e5)}\n${' SRC='.repeat(4e5)}`)
    expect(performance.now() - start).toBeLessThan(2000)
  })
  it('classifies listening services', () => {
    const services = parseServices(
      [
        'tcp LISTEN 0 4096 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=1,fd=3))',
        'tcp LISTEN 0 4096 [::]:22 [::]:* users:(("sshd",pid=1,fd=4))',
        'tcp LISTEN 0 80 127.0.0.1:3306 0.0.0.0:* users:(("mysqld",pid=2,fd=3))',
        'udp UNCONN 0 0 127.0.0.53%lo:53 0.0.0.0:* users:(("systemd-resolve",pid=3,fd=3))',
        'tcp LISTEN 0 80 *:5432 *:* users:(("postgres",pid=2,fd=3))',
        'tcp LISTEN 0 80 0.0.0.0:6379 0.0.0.0:* users:(("redis",pid=2,fd=3))',
        'tcp LISTEN 0 80 0.0.0.0:8080 0.0.0.0:* users:(("docker-proxy",pid=2,fd=3))'
      ].join('\n')
    )
    const state = snapshot(
      ['limit tcp 22 0.0.0.0/0 any 0.0.0.0/0 in', 'allow tcp 5432 0.0.0.0/0 any 10.0.0.0/8 in'],
      ['limit tcp 22 ::/0 any ::/0 in']
    )
    expect(Object.fromEntries(services.map((s) => [s.process, exposure(s, state).level]))).toEqual({
      sshd: 'open',
      'systemd-resolve': 'local',
      mysqld: 'local',
      postgres: 'some',
      redis: 'blocked',
      'docker-proxy': 'open'
    })
    expect(services.filter((s) => s.port === 22)).toHaveLength(1)
  })
  it('reads both syslog date formats', () => {
    const tail =
      'web kernel: [1.2] [UFW BLOCK] IN=eth0 OUT= MAC=aa SRC=198.51.100.7 DST=10.0.0.5 LEN=40 PROTO=TCP SPT=5000 DPT=23 WINDOW=1'
    const entries = parseLogs(
      `Dec  5 10:00:00 ${tail}\n2026-12-25T10:00:01.123+00:00 ${tail}\nnoise`
    )
    expect(entries).toMatchObject([
      { time: '2026-12-25 10:00:01', verdict: 'BLOCK', src: '198.51.100.7', dstPort: '23' },
      { time: 'Dec  5 10:00:00', proto: 'tcp', iface: 'eth0', outgoing: false }
    ])
  })
  it('reads application profiles', () => {
    expect(
      parseApps(
        'Profile: Samba\nTitle: Files\nDescription: x\n\nPorts:\n  137,138/udp\n  139,445/tcp\n\n--\n\nProfile: OpenSSH\nTitle: SSH\nDescription: y\n\nPort:\n  22/tcp'
      )
    ).toEqual([
      { name: 'Samba', title: 'Files', ports: ['137,138/udp', '139,445/tcp'] },
      { name: 'OpenSSH', title: 'SSH', ports: ['22/tcp'] }
    ])
  })
})
