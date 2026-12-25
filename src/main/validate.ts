/** Runtime checks for everything that crosses the IPC border. Types alone prove nothing there. */
import { toRuleSpec } from '../shared/rules'
import type { Change, HostInput, Secrets } from '../shared/types'

type Fields = Record<string, unknown>

const fields = (value: unknown): Fields => {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new Error('Expected an object.')
  return value as Fields
}

export function text(value: unknown, name: string, max = 1024): string {
  if (typeof value !== 'string' || value.length > max) throw new Error(`Invalid ${name}.`)
  return value
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], name: string): T {
  if (!allowed.includes(value as T)) throw new Error(`Invalid ${name}.`)
  return value as T
}

function list<T>(value: unknown, read: (item: unknown) => T, max: number): T[] {
  if (!Array.isArray(value) || value.length > max) throw new Error('Invalid list.')
  return value.map(read)
}

export const ruleList = (value: unknown): ReturnType<typeof toRuleSpec>[] =>
  list(value, toRuleSpec, 500)

export function toHostInput(value: unknown): HostInput {
  const input = fields(value)
  const host = text(input['host'], 'server address', 253).trim()
  if (!/^[a-zA-Z0-9._:%-]+$/.test(host) || host.startsWith('-'))
    throw new Error('Enter a server name or IP address.')
  const username = text(input['username'], 'user name', 64).trim()
  // eslint-disable-next-line no-control-regex
  if (!username || /[\s\u0000-\u001f]/.test(username)) throw new Error('Enter a user name.')
  const port = Number(input['port'])
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('The SSH port goes from 1 to 65535.')
  const auth = oneOf(input['auth'], ['password', 'key', 'agent'], 'sign-in method')
  const keyPath = auth === 'key' ? text(input['keyPath'], 'key file') : ''
  if (auth === 'key' && !keyPath) throw new Error('Choose a private key file.')
  // Opening \\server\share would send this Windows user's credentials to that server.
  if (/^[\\/]{2}/.test(keyPath)) throw new Error('Copy the key to this computer first.')
  return {
    ...(input['id'] !== undefined && { id: text(input['id'], 'id', 64) }),
    label: text(input['label'], 'name', 80).trim(),
    host,
    port,
    username,
    auth,
    keyPath
  }
}

export function toSecrets(value: unknown): Secrets {
  const input = fields(value)
  return {
    ...(input['password'] !== undefined && { password: password(input['password']) }),
    ...(input['sudo'] !== undefined && { sudo: password(input['sudo']) }),
    remember: input['remember'] === true
  }
}

/** A line break would let a "password" type extra lines into sudo. */
export function password(value: unknown): string {
  const secret = text(value, 'password')
  if (/[\r\n\0]/.test(secret)) throw new Error('Invalid password.')
  return secret
}

export function toChange(value: unknown): Change {
  const input = fields(value)
  const id = (item: unknown): string => text(item, 'rule')
  const before = (): string | null => (input['before'] === null ? null : id(input['before']))
  switch (input['kind']) {
    case 'add': {
      const rules = ruleList(input['rules'])
      if (!rules.length) throw new Error('There are no rules to add.')
      return { kind: 'add', rules, before: before() }
    }
    case 'delete':
      return { kind: 'delete', ids: list(input['ids'], id, 500) }
    case 'replace':
      return {
        kind: 'replace',
        id: id(input['id']),
        rule: toRuleSpec(input['rule']),
        before: before()
      }
    case 'default':
      return {
        kind: 'default',
        direction: oneOf(input['direction'], ['incoming', 'outgoing', 'routed'], 'direction'),
        policy: oneOf(input['policy'], ['allow', 'deny', 'reject'], 'policy')
      }
    case 'logging':
      return {
        kind: 'logging',
        level: oneOf(input['level'], ['off', 'low', 'medium', 'high', 'full'], 'log level')
      }
    case 'enable':
      return { kind: 'enable', allowSsh: input['allowSsh'] === true }
    default:
      return { kind: oneOf(input['kind'], ['disable', 'reload', 'reset', 'undo'], 'change') }
  }
}
