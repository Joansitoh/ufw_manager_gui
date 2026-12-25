import { readFile, stat, writeFile } from 'node:fs/promises'
import { dialog, ipcMain, shell, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { toRuleSpec } from '../shared/rules'
import { AppError, STEPS, type Calls, type Result, type RuleSpec } from '../shared/types'
import { Session } from './ssh'
import { sameAccount, type Store } from './store'
import { applyChange, install, readLogs, readSnapshot } from './ufw'
import * as check from './validate'

export const PROJECT_URL = 'https://github.com/Joansitoh/ufw_manager_gui'
const FILE_FORMAT = 'ufw-manager-rules'

/** Arguments arrive as `unknown` on purpose: each handler has to validate them. */
type Handlers = {
  [Name in keyof Calls]: (
    ...args: unknown[]
  ) => ReturnType<Calls[Name]> | Promise<ReturnType<Calls[Name]>>
}

export function registerIpc(
  store: Store,
  getWindow: () => BrowserWindow | null,
  isTrusted: (event: IpcMainInvokeEvent) => boolean
): { closeAll(): void } {
  const sessions = new Map<string, Session>()

  const session = (id: unknown): Session => {
    const found = sessions.get(check.text(id, 'id', 64))
    if (!found || found.closed)
      throw new AppError('NOT_CONNECTED', 'You are not connected to this server.')
    return found
  }

  const drop = (id: string): void => {
    const open = sessions.get(id)
    sessions.delete(id)
    open?.close()
  }

  const handlers: Handlers = {
    listHosts: () => store.list(),

    saveHost: (input) => {
      const host = check.toHostInput(input)
      if (host.id !== undefined && !store.get(host.id)) throw new Error('Unknown server.')
      const old = host.id === undefined ? undefined : store.get(host.id)
      const saved = store.save(host)
      // An open session would keep acting on the old server under the new name.
      if (old && !sameAccount(old, saved)) drop(saved.id)
      return saved
    },

    removeHost: (input) => {
      const id = check.text(input, 'id', 64)
      drop(id)
      store.remove(id)
    },

    importLegacyHosts: (hosts) => store.importLegacy(hosts),

    pickKeyFile: async () => {
      const window = getWindow()
      if (!window) return null
      const { filePaths } = await dialog.showOpenDialog(window, {
        title: 'Choose your private key',
        properties: ['openFile', 'showHiddenFiles']
      })
      return filePaths[0] ?? null
    },

    connect: async (idInput, secretsInput, trust) => {
      const id = check.text(idInput, 'id', 64)
      const profile = store.get(id)
      if (!profile) throw new Error('Unknown server.')
      const typed = check.toSecrets(secretsInput)
      const saved = store.secrets(id)
      const password = typed.password ?? saved.password
      const sudo = typed.sudo ?? saved.sudo
      drop(id)

      let live: Session | null = null
      let reached = -1
      const opened = await Session.open({
        profile,
        password,
        // With password sign-in, sudo nearly always takes that same password.
        sudoPassword: sudo ?? (profile.auth === 'password' ? password : undefined),
        knownKey: store.knownKey(profile),
        trustFingerprint: trust === null ? null : check.text(trust, 'fingerprint', 128),
        onTrusted: (key) => store.trust(profile, key),
        onStep: (step) => {
          // Only forward, so that nothing the server prints can flood the interface.
          const index = STEPS.findIndex((known) => known === step)
          if (index <= reached) return
          reached = index
          getWindow()?.webContents.send('step', id, step)
        },
        onClosed: () => {
          // Only news if nobody replaced or closed this session on purpose.
          if (!live || sessions.get(id) !== live) return
          sessions.delete(id)
          getWindow()?.webContents.send('session-closed', id)
        }
      })
      if (!(opened instanceof Session)) return opened
      const now = store.get(id)
      if (!now || !sameAccount(now, profile)) {
        opened.close()
        throw new Error('This server was edited while connecting. Try again.')
      }
      live = opened
      sessions.set(id, opened)
      if (typed.password !== undefined || typed.sudo !== undefined)
        store.setSecrets(
          id,
          typed.remember
            ? { ...(password !== undefined && { password }), ...(sudo !== undefined && { sudo }) }
            : {}
        )
      return { status: 'connected', canRemember: store.canRemember }
    },

    disconnect: (id) => drop(check.text(id, 'id', 64)),

    setSudoPassword: (idInput, passwordInput, remember) => {
      const id = check.text(idInput, 'id', 64)
      const sudo = check.password(passwordInput)
      session(id).sudoPassword = sudo
      if (remember === true) store.setSecrets(id, { ...store.secrets(id), sudo })
    },

    snapshot: (id) => readSnapshot(session(id)),
    install: (id) => install(session(id)),
    change: (id, change, force) => applyChange(session(id), check.toChange(change), force === true),
    logs: (id) => readLogs(session(id)),

    exportRules: async (id) => {
      const window = getWindow()
      const { rules, hostname } = await readSnapshot(session(id))
      if (!window) return false
      const { filePath } = await dialog.showSaveDialog(window, {
        defaultPath: `${hostname.replace(/[^\w.-]/g, '') || 'server'}-ufw-rules.json`,
        filters: [{ name: 'UFW rules', extensions: ['json'] }]
      })
      if (!filePath) return false
      // toRuleSpec drops everything that only makes sense on the original server.
      const content = { format: FILE_FORMAT, version: 1, rules: rules.map(toRuleSpec) }
      await writeFile(filePath, `${JSON.stringify(content, null, 2)}\n`)
      return true
    },

    readRulesFile: async () => {
      const window = getWindow()
      if (!window) return null
      const { filePaths } = await dialog.showOpenDialog(window, {
        properties: ['openFile'],
        filters: [{ name: 'UFW rules', extensions: ['json'] }]
      })
      return filePaths[0] ? readRules(filePaths[0]) : null
    },

    openProject: () => shell.openExternal(PROJECT_URL)
  }

  ipcMain.handle('call', async (event, name: unknown, args: unknown): Promise<Result<unknown>> => {
    try {
      if (!isTrusted(event)) throw new Error('Untrusted caller.')
      if (typeof name !== 'string' || !Object.hasOwn(handlers, name) || !Array.isArray(args))
        throw new Error('Unknown call.')
      return { ok: true, data: await handlers[name as keyof Calls](...(args as unknown[])) }
    } catch (error) {
      const { message } = error as Error
      return {
        ok: false,
        error: { code: error instanceof AppError ? error.code : 'INVALID', message }
      }
    }
  })

  return { closeAll: () => [...sessions.keys()].forEach(drop) }
}

async function readRules(path: string): Promise<RuleSpec[]> {
  if ((await stat(path)).size > 1024 * 1024) throw new Error('That file is too big.')
  let content: { format?: unknown; rules?: unknown }
  try {
    content = JSON.parse(await readFile(path, 'utf8')) as typeof content
  } catch {
    throw new Error('That file is not valid JSON.')
  }
  if (content?.format !== FILE_FORMAT) throw new Error('That file was not exported by UFW Manager.')
  return check.ruleList(content.rules)
}
