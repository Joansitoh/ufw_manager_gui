/** Against a real sshd, UFW and iptables. Run by real.sh, on throwaway machines only. */
import { connect as tcp } from 'node:net'
import { userInfo } from 'node:os'
import { setTimeout as wait } from 'node:timers/promises'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Session } from '../src/main/ssh'
import { applyChange, readLogs, readSnapshot } from '../src/main/ufw'
import type { Snapshot } from '../src/shared/types'
import { ports, rule, step } from './fake-host/connect'

const host = process.env['REAL_HOST'] ?? ''

const open = async (): Promise<Session> => {
  const options = {
    profile: {
      id: 'h',
      label: '',
      host,
      port: 22,
      username: userInfo().username,
      auth: 'key' as const,
      keyPath: process.env['REAL_KEY'] ?? '',
      hasSecret: false
    },
    password: undefined,
    sudoPassword: undefined,
    knownKey: undefined,
    trustFingerprint: null,
    onTrusted: () => undefined,
    onClosed: () => undefined
  }
  const first = await Session.open(options)
  if (first instanceof Session) throw new Error('An unknown host key was accepted')
  const session = await Session.open({ ...options, trustFingerprint: first.fingerprint })
  if (!(session instanceof Session)) throw new Error('The trusted host key was refused')
  onTestFinished(() => session.close())
  return session
}

/** What a new connection finds: a dropped one never gets an answer. */
const knock = (port: number, timeout = 1500): Promise<'open' | 'refused' | 'dropped'> =>
  new Promise((resolve) => {
    const socket = tcp({ host, port, timeout })
    const done = (result: 'open' | 'refused' | 'dropped') => (): void => {
      socket.destroy()
      resolve(result)
    }
    socket.once('connect', done('open')).once('timeout', done('dropped'))
    socket.once('error', done('refused'))
  })

const add = { kind: 'add' as const, before: null }

describe.runIf(host)('a real firewall', () => {
  it('lets through and stops what the rules say', async () => {
    const session = await open()
    let now = await readSnapshot(session)
    expect(now).toMatchObject({ installed: true, active: false, ssh: { client: '10.77.0.2' } })
    expect(await knock(8080)).toBe('open')
    const change = async (input: Parameters<typeof step>[2]): Promise<Snapshot> =>
      (now = await step(session, now, input))

    await change({ kind: 'enable', allowSsh: true })
    expect(now.active).toBe(true)
    expect([await knock(22), await knock(8080)]).toEqual(['open', 'dropped'])

    await change({ ...add, rules: [rule({ toPort: '8080', proto: 'tcp', comment: 'Web ñ "x"' })] })
    expect(await knock(8080)).toBe('open')
    const web = now.rules.find((other) => other.toPort === '8080')!
    const closed = rule({ action: 'reject', toPort: '8080', proto: 'tcp', from: '10.77.0.2' })
    await change({ ...add, rules: [closed], before: web.id })
    expect(ports(now).at(-1)).toBe('8080')
    expect(await knock(8080)).toBe('refused')
    await applyChange(session, { kind: 'undo' }, false)
    expect(await knock(8080)).toBe('open')

    await session.runAsRoot('ufw logging low >/dev/null')
    await knock(8081)
    await vi.waitUntil(
      async () => (await readLogs(session)).some((entry) => entry.dstPort === '8081'),
      { timeout: 20_000, interval: 1000 }
    )
  })

  it('never cuts its own access', async () => {
    const session = await open()
    const deny = { ...add, rules: [rule({ action: 'deny', from: '10.77.0.2' })] }
    const { rules } = await readSnapshot(session)
    const first = { ...deny, before: rules[0]!.id }
    await expect(applyChange(session, first, false)).rejects.toMatchObject({ code: 'LOCKOUT' })
    expect(await knock(22)).toBe('open')
    // Insisting does cut new connections, but this one can still undo it.
    await applyChange(session, first, true)
    expect(await knock(22)).toBe('dropped')
    await applyChange(session, { kind: 'undo' }, false)
    expect(await knock(22)).toBe('open')
  })

  it('goes back by itself when the connection is lost', async () => {
    const session = await open()
    const running = applyChange(session, { ...add, rules: [rule({ toPort: '8081' })] }, false)
    const lost = expect(running).rejects.toMatchObject({ code: 'NOT_CONNECTED' })
    await vi.waitUntil(async () => (await knock(8081, 100)) === 'open', {
      timeout: 30_000,
      interval: 10
    })
    session.close()
    await lost
    await wait(2000)
    expect(await knock(8081)).toBe('open')
    await vi.waitUntil(async () => (await knock(8081)) === 'dropped', {
      timeout: 110_000,
      interval: 2000
    })
    const again = await open()
    expect(ports(await readSnapshot(again))).not.toContain('8081')
    await applyChange(again, { kind: 'disable' }, false)
  }, 180_000)
})
