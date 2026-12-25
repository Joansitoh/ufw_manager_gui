import { expect, type TestContext } from 'vitest'
import { Session } from '../../src/main/ssh'
import { applyChange } from '../../src/main/ufw'
import { toChange } from '../../src/main/validate'
import { EMPTY_RULE, predict } from '../../src/shared/rules'
import type { Change, HostProfile, Rule, RuleSpec, Snapshot } from '../../src/shared/types'
import { PASSWORD, startFakeHost, USER, type FakeHost, type FakeHostOptions } from './server'

type Cleanup = TestContext['onTestFinished']
export const profile = (host: FakeHost, more: Partial<HostProfile> = {}): HostProfile => ({
  id: 'h',
  label: '',
  host: '127.0.0.1',
  port: host.port,
  username: USER,
  auth: 'password',
  keyPath: '',
  hasSecret: false,
  ...more
})

export const options = (host: FakeHost): Parameters<typeof Session.open>[0] => ({
  profile: profile(host),
  password: PASSWORD,
  sudoPassword: PASSWORD,
  knownKey: undefined,
  trustFingerprint: null,
  onTrusted: () => undefined,
  onClosed: () => undefined
})

export async function connect(
  onTestFinished: Cleanup,
  setup: FakeHostOptions = {},
  more: Partial<Parameters<typeof Session.open>[0]> = {}
): Promise<{ host: FakeHost; session: Session }> {
  const host = await startFakeHost(setup)
  onTestFinished(host.close)
  const first = await Session.open({ ...options(host), ...more })
  if (first instanceof Session) throw new Error('An unknown host key was accepted')
  const session = await Session.open({
    ...options(host),
    ...more,
    trustFingerprint: first.fingerprint
  })
  if (!(session instanceof Session)) throw new Error('The trusted host key was refused')
  onTestFinished(() => session.close())
  return { host, session }
}

export const rule = (fields: Partial<RuleSpec>): RuleSpec => ({ ...EMPTY_RULE, ...fields })
export const ports = (snapshot: { rules: RuleSpec[] }): string[] =>
  snapshot.rules.map((r) => r.toPort || r.app || r.from)

/** Applies a change and checks that the app predicted exactly what `ufw` did. */
export async function step(session: Session, before: Snapshot, input: Change): Promise<Snapshot> {
  const change = toChange(input)
  const { snapshot } = await applyChange(session, change, false)
  const facts = (rules: Rule[]): unknown[] =>
    rules.map(({ id, pos4, pos6, size4, size6 }) => ({ id, pos4, pos6, size4, size6 }))
  expect(facts(snapshot.rules)).toEqual(facts(predict(change, before).rules))
  return snapshot
}
