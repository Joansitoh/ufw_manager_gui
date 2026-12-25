import type { Action, RuleSpec } from '../../shared/types'

const SERVICES: Record<string, string> = {
  '21': 'FTP',
  '22': 'SSH',
  '25': 'SMTP',
  '53': 'DNS',
  '80': 'HTTP',
  '110': 'POP3',
  '123': 'NTP',
  '143': 'IMAP',
  '443': 'HTTPS',
  '465': 'SMTPS',
  '587': 'Mail submission',
  '993': 'IMAPS',
  '995': 'POP3S',
  '1194': 'OpenVPN',
  '1433': 'SQL Server',
  '3000': 'Web app',
  '3306': 'MySQL',
  '3389': 'Remote Desktop',
  '5432': 'PostgreSQL',
  '6379': 'Redis',
  '8080': 'HTTP (alternative)',
  '9090': 'Prometheus',
  '25565': 'Minecraft',
  '27017': 'MongoDB',
  '51820': 'WireGuard'
}

export const PRESETS: { name: string; rule: Partial<RuleSpec> }[] = [
  { name: 'SSH', rule: { action: 'limit', toPort: '22', proto: 'tcp', comment: 'SSH' } },
  { name: 'Web', rule: { toPort: '80,443', proto: 'tcp', comment: 'Web' } },
  { name: 'DNS', rule: { toPort: '53', comment: 'DNS' } },
  { name: 'PostgreSQL', rule: { toPort: '5432', proto: 'tcp', comment: 'PostgreSQL' } },
  { name: 'MySQL', rule: { toPort: '3306', proto: 'tcp', comment: 'MySQL' } },
  { name: 'WireGuard', rule: { toPort: '51820', proto: 'udp', comment: 'WireGuard' } }
]

export const ACTIONS: Record<Action, { name: string; hint: string }> = {
  allow: { name: 'Allow', hint: 'Lets the traffic through.' },
  limit: {
    name: 'Limit',
    hint: 'Allows it, but blocks an address after 6 attempts in 30 seconds.'
  },
  deny: { name: 'Deny', hint: 'Drops the traffic without answering.' },
  reject: { name: 'Reject', hint: 'Blocks it and tells the sender.' }
}

export const portName = (port: string): string =>
  port
    .split(',')
    .map((part) => SERVICES[part])
    .filter(Boolean)
    .join(' and ')

/** What a rule is about, in a few words, for headings and screen readers. */
export function ruleTarget(rule: RuleSpec): { title: string; detail: string } {
  if (rule.app) return { title: rule.app, detail: 'application profile' }
  const proto = rule.proto.toUpperCase()
  if (!rule.toPort) return { title: proto ? `All ${proto} traffic` : 'Everything', detail: '' }
  const name = portName(rule.toPort)
  const port = `${rule.toPort}${rule.proto ? `/${rule.proto}` : ''}`
  return name ? { title: name, detail: port } : { title: `Port ${port}`, detail: '' }
}

export const describeRule = (rule: RuleSpec): string =>
  `${ACTIONS[rule.action].name} ${ruleTarget(rule).title} from ${rule.from || 'anyone'}`

export const isOpenAction = (action: Action): boolean => action === 'allow' || action === 'limit'
