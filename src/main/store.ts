import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { splitHostPort } from '../shared/net'
import type { HostInput, HostProfile, Secrets } from '../shared/types'
import type { KnownKey } from './ssh'
import { toHostInput } from './validate'

/** The operating system's keychain-backed encryption; null when it can't be trusted. */
export interface Cipher {
  encrypt(text: string): string
  decrypt(text: string): string
}

interface StoredHost extends HostInput {
  id: string
  password?: string
  sudo?: string
}

interface Data {
  version: 1
  hosts: StoredHost[]
  knownKeys: Record<string, KnownKey>
}

const address = ({ host, port }: HostInput): string => `[${host.toLowerCase()}]:${port}`

export const sameAccount = (a: HostInput, b: HostInput): boolean =>
  address(a) === address(b) &&
  a.username === b.username &&
  a.auth === b.auth &&
  a.keyPath === b.keyPath

export class Store {
  private readonly file: string
  private data: Data = { version: 1, hosts: [], knownKeys: {} }

  constructor(
    private readonly directory: string,
    private readonly cipher: Cipher | null
  ) {
    this.file = join(directory, 'hosts.json')
    if (existsSync(this.file)) {
      try {
        const data = JSON.parse(readFileSync(this.file, 'utf8')) as Data
        this.data = { version: 1, hosts: [...data.hosts], knownKeys: { ...data.knownKeys } }
      } catch {
        // Keep the unreadable file for the user instead of overwriting it.
        renameSync(this.file, `${this.file}.broken-${Date.now()}`)
      }
    }
    this.importCredentialsFile()
  }

  get canRemember(): boolean {
    return this.cipher !== null
  }

  list(): HostProfile[] {
    return this.data.hosts.map(({ password, sudo, ...host }) => ({
      ...host,
      hasSecret: Boolean(password ?? sudo)
    }))
  }

  get(id: string): HostProfile | undefined {
    return this.list().find((host) => host.id === id)
  }

  save(input: HostInput): HostProfile {
    const id = input.id ?? randomUUID()
    const old = this.data.hosts.find((host) => host.id === id)
    // A stored secret belongs to one account on one server: never send it anywhere else.
    const host: StoredHost = { ...(old && sameAccount(old, input) ? old : {}), ...input, id }
    this.data.hosts = old
      ? this.data.hosts.map((other) => (other.id === id ? host : other))
      : [...this.data.hosts, host]
    this.write()
    return this.get(id)!
  }

  remove(id: string): void {
    this.data.hosts = this.data.hosts.filter((host) => host.id !== id)
    this.write()
  }

  secrets(id: string): Pick<Secrets, 'password' | 'sudo'> {
    const host = this.data.hosts.find((other) => other.id === id)
    const read = (text?: string): string | undefined => {
      if (!text || !this.cipher) return undefined
      try {
        return this.cipher.decrypt(text)
      } catch {
        return undefined // Encrypted by another OS account: ask again.
      }
    }
    const [password, sudo] = [read(host?.password), read(host?.sudo)]
    return { ...(password !== undefined && { password }), ...(sudo !== undefined && { sudo }) }
  }

  /** Replaces what is stored; an empty object forgets everything. */
  setSecrets(id: string, { password, sudo }: Pick<Secrets, 'password' | 'sudo'>): void {
    const host = this.data.hosts.find((other) => other.id === id)
    if (!host) return
    delete host.password
    delete host.sudo
    if (this.cipher && password) host.password = this.cipher.encrypt(password)
    if (this.cipher && sudo) host.sudo = this.cipher.encrypt(sudo)
    this.write()
  }

  knownKey(host: HostInput): KnownKey | undefined {
    return this.data.knownKeys[address(host)]
  }

  trust(host: HostInput, key: KnownKey): void {
    if (this.knownKey(host)?.fingerprint === key.fingerprint) return
    this.data.knownKeys[address(host)] = key
    this.write()
  }

  /** Hosts saved by versions 1.x, as `{ host: "name:port", username, sshKey, sshKeyPath }`. */
  importLegacy(entries: unknown): HostProfile[] {
    for (const entry of Array.isArray(entries) ? entries.slice(0, 500) : []) {
      try {
        const old = entry as Record<string, unknown>
        const read = (key: string): string => (typeof old[key] === 'string' ? old[key] : '')
        const { host, port } = splitHostPort(read('host'))
        const input = toHostInput({
          label: '',
          host,
          port,
          username: read('username').trim(),
          auth: old['sshKey'] ? 'key' : 'password',
          keyPath: old['sshKey'] ? read('sshKeyPath') : ''
        })
        const known = this.data.hosts.some(
          (other) => address(other) === address(input) && other.username === input.username
        )
        if (!known) this.save(input)
      } catch {
        // Incomplete entries were never usable.
      }
    }
    return this.list()
  }

  private importCredentialsFile(): void {
    const file = join(this.directory, 'credentials.json')
    if (!existsSync(file)) return
    try {
      this.importLegacy([JSON.parse(readFileSync(file, 'utf8'))])
      renameSync(file, `${file}.imported`)
    } catch {
      // Not readable: leave it alone.
    }
  }

  private write(): void {
    mkdirSync(this.directory, { recursive: true })
    const temporary = `${this.file}.tmp`
    writeFileSync(temporary, JSON.stringify(this.data, null, 2), { mode: 0o600 })
    renameSync(temporary, this.file)
  }
}
