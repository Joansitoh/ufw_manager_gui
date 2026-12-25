export type Action = 'allow' | 'deny' | 'reject' | 'limit'
export type Direction = 'in' | 'out' | 'route'
export type Policy = 'allow' | 'deny' | 'reject'
export type PolicyDirection = 'incoming' | 'outgoing' | 'routed'
export type LogLevel = 'off' | 'low' | 'medium' | 'high' | 'full'
export type Family = 'both' | 'v4' | 'v6'

/** One UFW rule as a person thinks of it. Empty string means "any" everywhere. */
export interface RuleSpec {
  action: Action
  direction: Direction
  proto: string
  from: string
  fromPort: string
  fromApp: string
  to: string
  toPort: string
  /** Application profile on the destination side; excludes `toPort` and `proto`. */
  app: string
  /** Incoming interface for `in` and `route`, outgoing interface for `out`. */
  iface: string
  /** Outgoing interface, `route` only. */
  ifaceOut: string
  log: '' | 'log' | 'log-all'
  comment: string
  family: Family
}

/** A rule read from the server. IPv4 and IPv6 twins are merged into one. */
export interface Rule extends RuleSpec {
  id: string
  /** 1-based position in the IPv4 / IPv6 rule file; 0 when absent from it. */
  pos4: number
  pos6: number
  /** How many file entries it takes (application profiles can take several). */
  size4: number
  size6: number
  /** Every port/protocol pair covered, profiles already resolved. */
  ports: { port: string; proto: string }[]
}

export interface AppProfile {
  name: string
  title: string
  ports: string[]
}

export interface Service {
  proto: 'tcp' | 'udp'
  address: string
  port: number
  process: string
}

/** The connection this app is using, as the server sees it. */
export interface SshPath {
  client: string
  server: string
  port: number
  iface: string
}

export interface Snapshot {
  installed: boolean
  active: boolean
  version: string
  os: string
  hostname: string
  ipv6: boolean
  logLevel: LogLevel
  defaults: Record<PolicyDirection, Policy>
  rules: Rule[]
  apps: AppProfile[]
  services: Service[]
  interfaces: string[]
  ssh: SshPath | null
  /** Unix seconds of the state that "undo" would go back to; 0 when there is none. */
  undoAt: number
  /** Checksum of UFW's files now, and as the last change made here left them. */
  sum: string
  undoSum: string
}

export type Change =
  | { kind: 'add'; rules: RuleSpec[]; before: string | null }
  | { kind: 'delete'; ids: string[] }
  | { kind: 'replace'; id: string; rule: RuleSpec; before: string | null }
  | { kind: 'default'; direction: PolicyDirection; policy: Policy }
  | { kind: 'logging'; level: LogLevel }
  | { kind: 'enable'; allowSsh: boolean }
  | { kind: 'disable' }
  | { kind: 'reload' }
  | { kind: 'reset' }
  | { kind: 'undo' }

export interface ChangeResult {
  snapshot: Snapshot
  commands: string[]
  output: string
}

export interface LogEntry {
  time: string
  verdict: string
  iface: string
  outgoing: boolean
  src: string
  dst: string
  proto: string
  srcPort: string
  dstPort: string
}

export type AuthMethod = 'password' | 'key' | 'agent'

export interface HostInput {
  id?: string
  label: string
  host: string
  port: number
  username: string
  auth: AuthMethod
  keyPath: string
}

export interface HostProfile extends HostInput {
  id: string
  /** True when an encrypted password or passphrase is stored for it. */
  hasSecret: boolean
}

export interface Secrets {
  /** Login password, or the key passphrase. */
  password?: string
  /** Only when it differs from the login password. */
  sudo?: string
  remember?: boolean
}

export type ConnectResult =
  | { status: 'connected'; canRemember: boolean }
  | { status: 'host-key'; fingerprint: string; keyType: string; previous: string | null }

export type ErrorCode =
  | 'AUTH'
  | 'NEEDS_PASSWORD'
  | 'SUDO_PASSWORD'
  | 'NOT_SUDOER'
  | 'LOCKOUT'
  | 'ROLLED_BACK'
  | 'NOT_CONNECTED'
  | 'INVALID'
  | 'REMOTE'
  | 'UNKNOWN'

export type Result<T> =
  { ok: true; data: T } | { ok: false; error: { code: ErrorCode; message: string } }

/** Every call the interface can make. Main validates the arguments again. */
export interface Calls {
  listHosts(): HostProfile[]
  saveHost(host: HostInput): HostProfile
  removeHost(id: string): void
  importLegacyHosts(hosts: unknown): HostProfile[]
  pickKeyFile(): string | null
  connect(id: string, secrets: Secrets, trustFingerprint: string | null): ConnectResult
  disconnect(id: string): void
  setSudoPassword(id: string, password: string, remember: boolean): void
  snapshot(id: string): Snapshot
  install(id: string): Snapshot
  change(id: string, change: Change, force: boolean): ChangeResult
  logs(id: string): LogEntry[]
  exportRules(id: string): boolean
  readRulesFile(): RuleSpec[] | null
  openProject(): void
}

export const CALL_NAMES = [
  'listHosts',
  'saveHost',
  'removeHost',
  'importLegacyHosts',
  'pickKeyFile',
  'connect',
  'disconnect',
  'setSudoPassword',
  'snapshot',
  'install',
  'change',
  'logs',
  'exportRules',
  'readRulesFile',
  'openProject'
] as const satisfies (keyof Calls)[]

/** What the first connection goes through, in order. The later ones are sections of the snapshot. */
export const STEPS = [
  'reach',
  'sign-in',
  'account',
  'os',
  'services',
  'version',
  'rules4',
  'apps',
  'end'
] as const
export type Step = (typeof STEPS)[number]

export interface Bridge {
  invoke(name: keyof Calls, args: unknown[]): Promise<Result<unknown>>
  onClosed(listener: (hostId: string) => void): () => void
  onStep(listener: (hostId: string, step: Step) => void): () => void
  platform: string
}

export class AppError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string
  ) {
    super(message)
  }
}

/** What UFW ships with, used when a server's settings can't be read. */
export const EMPTY_SNAPSHOT_DEFAULTS: Record<PolicyDirection, Policy> = {
  incoming: 'deny',
  outgoing: 'allow',
  routed: 'deny'
}
