import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import ssh from 'ssh2'
import { describe, expect, it } from 'vitest'
import { Session } from '../src/main/ssh'
import { readSnapshot } from '../src/main/ufw'
import { connect, options, profile } from './fake-host/connect'
import { STEPS } from '../src/shared/types'
import { PASSWORD, startFakeHost } from './fake-host/server'

describe.concurrent('connecting', () => {
  it('stops on an unknown or changed host key', async ({ onTestFinished }) => {
    const host = await startFakeHost()
    onTestFinished(host.close)
    const knownKey = { type: 'ssh-rsa', fingerprint: 'SHA256:other' }
    const result = await Session.open({ ...options(host), knownKey })
    expect(result).toMatchObject({ status: 'host-key', previous: 'SHA256:other' })
    expect(host.commands).toEqual([])
  })

  it('reports a wrong password without running anything', async ({ onTestFinished }) => {
    await expect(connect(onTestFinished, {}, { password: 'nope' })).rejects.toMatchObject({
      code: 'NEEDS_PASSWORD'
    })
  })

  it('signs in with a protected key and asks for the sudo password', async ({ onTestFinished }) => {
    const { private: privateKey, public: publicKey } = ssh.utils.generateKeyPairSync('ed25519', {
      passphrase: 'open sesame',
      cipher: 'aes256-ctr',
      rounds: 4
    })
    const host = await startFakeHost({ publicKey })
    onTestFinished(host.close)
    const keyPath = join(host.root, 'id')
    writeFileSync(keyPath, privateKey)
    const base = {
      ...options(host),
      profile: profile(host, { auth: 'key', keyPath }),
      sudoPassword: undefined
    }
    await expect(Session.open({ ...base, password: undefined })).rejects.toMatchObject({
      code: 'NEEDS_PASSWORD'
    })
    const steps: string[] = []
    const asked = await Session.open({ ...base, password: 'open sesame' })
    if (asked instanceof Session) throw new Error('unexpected')
    const session = (await Session.open({
      ...base,
      password: 'open sesame',
      trustFingerprint: asked.fingerprint,
      onStep: (step) => steps.push(step)
    })) as Session
    onTestFinished(() => session.close())
    await expect(readSnapshot(session)).rejects.toMatchObject({ code: 'SUDO_PASSWORD' })
    session.sudoPassword = 'wrong'
    await expect(readSnapshot(session)).rejects.toMatchObject({ code: 'SUDO_PASSWORD' })
    session.sudoPassword = PASSWORD
    expect((await readSnapshot(session)).installed).toBe(true)
    // The progress shown while connecting: every step, in order.
    expect(steps.filter((step) => (STEPS as readonly string[]).includes(step))).toEqual(STEPS)
    // The password travels on stdin only: never in a command line other users could list.
    expect(host.commands.join()).not.toContain(PASSWORD)
  })
})
