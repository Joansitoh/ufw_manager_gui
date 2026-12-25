import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { Store, type Cipher } from '../src/main/store'
import { toChange, toHostInput, toSecrets } from '../src/main/validate'
import { EMPTY_RULE } from '../src/shared/rules'

describe('stored hosts', () => {
  const cipher: Cipher = {
    encrypt: (text) => Buffer.from(text).toString('hex'),
    decrypt: (text) => Buffer.from(text, 'hex').toString()
  }
  const folder = (): string => {
    const path = mkdtempSync(join(tmpdir(), 'ufwm-store-'))
    onTestFinished(() => rmSync(path, { recursive: true }))
    return path
  }
  const input = toHostInput({
    label: 'Web',
    host: 'web.example',
    port: 22,
    username: 'deploy',
    auth: 'password'
  })

  it('never writes or returns a readable password', () => {
    const directory = folder()
    const store = new Store(directory, cipher)
    const { id } = store.save(input)
    store.setSecrets(id, { password: 'hunter2' })
    expect(readFileSync(join(directory, 'hosts.json'), 'utf8')).not.toContain('hunter2')
    expect(JSON.stringify(store.list())).not.toContain(cipher.encrypt('hunter2'))
    const again = new Store(directory, cipher)
    expect(again.secrets(id)).toEqual({ password: 'hunter2' })
    // Pointing the profile at another server must not hand it the old password.
    again.save({ ...input, id, host: 'evil.example' })
    expect(again.secrets(id)).toEqual({})
  })

  it('refuses to store passwords without a keychain', () => {
    const store = new Store(folder(), null)
    const { id } = store.save(input)
    store.setSecrets(id, { password: 'x' })
    expect(store.get(id)?.hasSecret).toBe(false)
  })

  it('keeps the hosts of version 1', () => {
    const directory = folder()
    writeFileSync(
      join(directory, 'credentials.json'),
      JSON.stringify({ host: 'old.example', username: 'root', sshKey: true, sshKeyPath: '/k' })
    )
    const store = new Store(directory, null)
    const saved = { id: '1', host: '10.0.0.5:2222', username: 'deploy', password: '' }
    store.importLegacy([saved, saved, { host: '' }, null])
    expect(store.list()).toMatchObject([
      { host: 'old.example', port: 22, auth: 'key', keyPath: '/k' },
      { host: '10.0.0.5', port: 2222, auth: 'password' }
    ])
  })
})

describe('IPC arguments', () => {
  it('are checked at runtime', () => {
    expect(() => toChange({ kind: 'default', direction: 'incoming', policy: 'x; id' })).toThrow()
    expect(() => toChange({ kind: 'logging', level: '$(id)' })).toThrow()
    expect(() => toChange({ kind: 'add', rules: [{ toPort: '22;id' }], before: null })).toThrow()
    expect(() => toChange({ kind: 'exec' })).toThrow()
    expect(() => toSecrets({ password: 'a\nb' })).toThrow()
    expect(() => toHostInput({ ...EMPTY_RULE, host: '-oProxyCommand=x' })).toThrow()
  })
})
