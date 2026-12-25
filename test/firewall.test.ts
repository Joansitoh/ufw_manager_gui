import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { describe, expect, it, vi } from 'vitest'
import { applyChange, install, readLogs, readSnapshot } from '../src/main/ufw'
import { toChange } from '../src/main/validate'
import { sameRule } from '../src/shared/rules'
import type { RuleSpec } from '../src/shared/types'
import { connect, ports, rule, step } from './fake-host/connect'

describe.concurrent('managing the firewall', () => {
  it('adds, inserts and moves rules', async ({ onTestFinished }) => {
    const { session } = await connect(onTestFinished)
    const run = (change: unknown): ReturnType<typeof applyChange> =>
      applyChange(session, toChange(change), false)

    const web = rule({ toPort: '80,443', proto: 'tcp', comment: 'Web ñ $(id) "x"' })
    let { snapshot } = await run({ kind: 'enable', allowSsh: true })
    expect(snapshot).toMatchObject({ active: true, rules: [{ toPort: '22', family: 'both' }] })
    ;({ snapshot } = await run({ kind: 'add', rules: [web, rule({ app: 'Samba' })], before: null }))
    expect(snapshot.rules[1]).toMatchObject({ ...web, family: 'both' })
    expect(snapshot.rules[2]).toMatchObject({ app: 'Samba', size4: 2, size6: 2 })

    const attacker = rule({ action: 'deny', from: '198.51.100.7' })
    ;({ snapshot } = await run({ kind: 'add', rules: [attacker], before: snapshot.rules[0]!.id }))
    expect(ports(snapshot)).toEqual(['198.51.100.7', '22', '80,443', 'Samba'])

    // Move Samba above the web rule; both IP versions must agree.
    const [, , webRule, samba] = snapshot.rules
    ;({ snapshot } = await run({
      kind: 'replace',
      id: samba!.id,
      rule: samba,
      before: webRule!.id
    }))
    expect(ports(snapshot)).toEqual(['198.51.100.7', '22', 'Samba', '80,443'])
    expect(snapshot.rules.map((r) => r.pos6)).toEqual([0, 1, 2, 4])
  })

  it('edits, deletes and undoes rules', async ({ onTestFinished }) => {
    const { session } = await connect(onTestFinished)
    const run = (change: unknown): ReturnType<typeof applyChange> =>
      applyChange(session, toChange(change), false)
    const web = rule({ toPort: '80,443', proto: 'tcp', comment: 'Web' })
    let { snapshot } = await run({
      kind: 'add',
      rules: [rule({ toPort: '22' }), web, rule({ toPort: '53' })],
      before: null
    })

    const edited = { ...web, action: 'reject', toPort: '8080' }
    ;({ snapshot } = await run({
      kind: 'replace',
      id: snapshot.rules[1]!.id,
      rule: edited,
      before: snapshot.rules[2]!.id
    }))
    expect(ports(snapshot)).toEqual(['22', '8080', '53'])

    ;({ snapshot } = await run({ kind: 'delete', ids: [snapshot.rules[1]!.id] }))
    expect(ports(snapshot)).toEqual(['22', '53'])
    expect(snapshot.undoAt).toBeGreaterThan(0)
    ;({ snapshot } = await run({ kind: 'undo' }))
    expect(ports(snapshot)).toEqual(['22', '8080', '53'])
    ;({ snapshot } = await run({ kind: 'undo' }))
    expect(ports(snapshot)).toEqual(['22', '53'])
  })

  it('writes back every field exactly as asked', async ({ onTestFinished }) => {
    const { session } = await connect(onTestFinished)
    const wanted = [
      rule({ action: 'limit', toPort: '22', proto: 'tcp', log: 'log' }),
      rule({ direction: 'out', action: 'reject', to: '10.9.0.0/16', iface: 'eth0', proto: 'udp' }),
      rule({ from: '2001:db8::/32', toPort: '6000:6010', proto: 'tcp', log: 'log-all' }),
      rule({ from: '10.0.0.0/8', fromPort: '53', to: '10.0.0.5', proto: 'udp', iface: 'eth0' }),
      rule({ direction: 'route', iface: 'eth0', ifaceOut: 'wg0', to: '10.1.1.1', toPort: '80' }),
      rule({ family: 'v6', toPort: '8443' }),
      rule({ proto: 'esp' }),
      rule({ action: 'deny' })
    ]
    const { snapshot } = await applyChange(
      session,
      { kind: 'add', rules: wanted, before: null },
      false
    )
    expect(snapshot.rules).toHaveLength(wanted.length)
    for (const spec of wanted)
      expect(
        snapshot.rules.some((r) => sameRule(r, spec)),
        JSON.stringify(spec)
      ).toBe(true)
    const all = snapshot.rules.map((r) => r.id)
    const after = await applyChange(session, { kind: 'delete', ids: all }, false)
    expect(after.snapshot.rules).toEqual([])
  })

  it('refuses to cut its own access unless forced', async ({ onTestFinished }) => {
    const { session } = await connect(onTestFinished)
    await expect(
      applyChange(session, { kind: 'enable', allowSsh: false }, false)
    ).rejects.toMatchObject({ code: 'LOCKOUT' })
    const { snapshot } = await applyChange(session, { kind: 'enable', allowSsh: true }, false)
    const remove = { kind: 'delete' as const, ids: [snapshot.rules[0]!.id] }
    await expect(applyChange(session, remove, false)).rejects.toMatchObject({ code: 'LOCKOUT' })
    expect((await readSnapshot(session)).rules).toHaveLength(1)
    expect((await applyChange(session, remove, true)).snapshot.rules).toEqual([])
  })

  it('rolls back when new SSH connections stop working', async ({ onTestFinished }) => {
    const { host, session } = await connect(onTestFinished)
    host.stopAccepting()
    await expect(
      applyChange(session, { kind: 'enable', allowSsh: true }, false)
    ).rejects.toMatchObject({ code: 'ROLLED_BACK' })
    expect(await readSnapshot(session)).toMatchObject({ active: false, rules: [] })
  })

  it('restores everything when one of several commands fails', async ({ onTestFinished }) => {
    const { session } = await connect(onTestFinished)
    const rules = [rule({ toPort: '80' }), rule({ app: 'Missing' })]
    await expect(applyChange(session, { kind: 'add', rules, before: null }, false)).rejects.toThrow(
      /Missing[\s\S]*Nothing was changed/
    )
    expect((await readSnapshot(session)).rules).toEqual([])
  })

  it('changes policies and logging, and resets', async ({ onTestFinished }) => {
    const { session } = await connect(onTestFinished)
    const run = (change: unknown): ReturnType<typeof applyChange> =>
      applyChange(session, toChange(change), false)
    await run({ kind: 'default', direction: 'outgoing', policy: 'reject' })
    await run({ kind: 'logging', level: 'high' })
    const { snapshot } = await run({ kind: 'add', rules: [rule({ toPort: '80' })], before: null })
    expect(snapshot).toMatchObject({ logLevel: 'high', defaults: { outgoing: 'reject' } })
    expect((await run({ kind: 'reset' })).snapshot.rules).toEqual([])
    expect((await run({ kind: 'undo' })).snapshot.rules).toHaveLength(1)
  })

  it('installs UFW and reads the log', async ({ onTestFinished }) => {
    const log =
      '2026-12-25T10:00:01+00:00 web kernel: [UFW BLOCK] IN=eth0 OUT= SRC=198.51.100.7 DST=10.0.0.5 PROTO=TCP SPT=1 DPT=23\n'
    const { session } = await connect(onTestFinished, { installed: false, log })
    expect((await readSnapshot(session)).installed).toBe(false)
    expect((await install(session)).installed).toBe(true)
    expect(await readLogs(session)).toMatchObject([{ src: '198.51.100.7', dstPort: '23' }])
  })

  it('places rules exactly, whatever is around them', async ({ onTestFinished }) => {
    const { session } = await connect(onTestFinished)
    let now = await readSnapshot(session)
    const add = async (rules: RuleSpec[], before: string | null = null): Promise<void> => {
      now = await step(session, now, { kind: 'add', rules, before })
    }
    const find = (port: string): string =>
      now.rules.find((r) => ports({ rules: [r] })[0] === port)!.id
    await add([
      rule({ toPort: '22' }),
      rule({ app: 'Samba' }),
      rule({ toPort: '443' }),
      rule({ toPort: '8080' })
    ])
    // Behind a profile with two entries, UFW can't name this place itself.
    await add([rule({ toPort: '9000' })], find('8080'))
    // On top of everything, only for IPv6: the first IPv6 rule has to be this one.
    await add([rule({ action: 'deny', from: '2001:db8::/32' })], find('22'))
    await add([rule({ family: 'v6', toPort: '53' })], find('443'))
    expect(ports(now)).toEqual(['2001:db8::/32', '22', 'Samba', '53', '443', '9000', '8080'])
    // Several at once, one of them already there further down with another action.
    await add([rule({ toPort: '1' }), rule({ action: 'deny', toPort: '8080' })], find('22'))
    expect(ports(now)).toEqual(['2001:db8::/32', '1', '8080', '22', 'Samba', '53', '443', '9000'])
    now = await step(session, now, {
      kind: 'replace',
      id: find('9000'),
      rule: rule({ toPort: '443', action: 'reject' }),
      before: null
    })
    expect(now.rules.filter((r) => r.toPort === '443')).toMatchObject([{ action: 'reject' }])
  })

  it('goes back on its own if nobody confirms the change', async ({ onTestFinished }) => {
    const { host, session } = await connect(onTestFinished)
    const add = { kind: 'add' as const, before: null }
    await applyChange(session, { ...add, rules: [rule({ toPort: '22' })] }, false)
    await applyChange(session, { kind: 'enable', allowSsh: false }, false)
    host.guardSeconds = 5
    const running = applyChange(session, { ...add, rules: [rule({ toPort: '80' })] }, false)
    // Cut the line as soon as the server starts working on the change.
    const seen = host.commands.length
    const cut = (async () => {
      const started = (): boolean => host.commands.slice(seen).some((c) => c.includes('port 80'))
      await vi.waitUntil(started, 30_000)
      await wait(300)
      host.dropClients()
    })()
    await expect(running).rejects.toMatchObject({ code: 'NOT_CONNECTED' })
    await cut
    const rules = (): string => host.file('etc/ufw/user.rules')
    await vi.waitUntil(() => host.exists('var/lib/ufw-manager-gui/undo.wait'), 60_000)
    expect(rules()).toContain('allow any 80 ')
    await vi.waitUntil(() => !rules().includes('allow any 80 '), 60_000)
    expect(rules()).toContain('allow any 22 ')
  })

  it('notices when another tool edits the rules', async ({ onTestFinished }) => {
    const { host, session } = await connect(onTestFinished)
    const file = join(host.root, 'etc/ufw/user.rules')
    const ban = (): void =>
      appendFileSync(file, '### tuple ### deny any any 0.0.0.0/0 any 192.0.2.1 in\n')
    const add = { kind: 'add' as const, before: null }
    const { snapshot } = await applyChange(
      session,
      { ...add, rules: [rule({ toPort: '1' })] },
      false
    )
    expect(snapshot.undoSum).toBe(snapshot.sum)
    ban()
    const later = await readSnapshot(session)
    expect(later.undoSum).not.toBe(later.sum)
    // Right between reading the rules and changing them.
    const { push } = host.commands
    host.commands.push = function (command) {
      if (command.includes('port 2')) ban()
      return push.call(this, command)
    }
    await expect(
      applyChange(session, { ...add, rules: [rule({ toPort: '2' })] }, false)
    ).rejects.toThrow(/changed on the server just now/)
    expect(host.file('etc/ufw/user.rules')).not.toContain('allow any 2 ')
  })

  it('says so when the confirmation comes too late', async ({ onTestFinished }) => {
    const { host, session } = await connect(onTestFinished)
    host.guardSeconds = 0
    await expect(
      applyChange(session, { kind: 'enable', allowSsh: true }, false)
    ).rejects.toMatchObject({ code: 'ROLLED_BACK' })
    await vi.waitUntil(() => host.file('etc/ufw/ufw.conf').includes('ENABLED=no'), 30_000)
  })
})
