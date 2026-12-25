import { create } from 'zustand'
import {
  AppError,
  type Bridge,
  type Calls,
  type Change,
  type ConnectResult,
  type HostInput,
  type HostProfile,
  type LogEntry,
  type RuleSpec,
  type Secrets,
  type Snapshot,
  type Step
} from '../../shared/types'

declare global {
  interface Window {
    ufwm: Bridge
  }
}

export type View = 'rules' | 'services' | 'log' | 'settings'

/** Everything known about a server that has a tab open. */
export interface Live {
  status: 'connecting' | 'online' | 'offline'
  error: string
  /** How far the first connection has got. */
  step: Step
  snapshot: Snapshot | null
  logs: LogEntry[] | null
  busy: boolean
  view: View
  editor: EditorState | null
  history: { time: string; command: string }[]
}

export interface EditorState {
  /** Changes for every opening, so the form starts afresh. */
  key: number
  spec: RuleSpec
  /** Rule being edited; null when adding. */
  id: string | null
  before: string | null
}

export type Prompt =
  | {
      kind: 'host-key'
      name: string
      fingerprint: string
      keyType: string
      previous: string | null
      done: (trust: boolean) => void
    }
  | {
      kind: 'password'
      title: string
      message: string
      done: (answer: { password: string; remember: boolean } | null) => void
    }
  | {
      kind: 'confirm'
      title: string
      message: string
      action: string
      danger?: boolean
      commands?: string[]
      option?: string
      done: (answer: { option: boolean } | null) => void
    }

type Kind = Prompt['kind']
type Of<K extends Kind> = Extract<Prompt, { kind: K }>
type Answer<K extends Kind> = Parameters<Of<K>['done']>[0]

interface State {
  ready: boolean
  hosts: HostProfile[]
  live: Record<string, Live>
  tabs: string[]
  /** The open tab; null shows the server list. */
  current: string | null
  prompt: Prompt | null
  notice: { id: number; text: string; bad: boolean } | null
}

export const useStore = create<State>()(() => ({
  ready: false,
  hosts: [],
  live: {},
  tabs: [],
  current: null,
  prompt: null,
  notice: null
}))

const { getState: get, setState: set } = useStore

export async function call<Name extends keyof Calls>(
  name: Name,
  ...args: Parameters<Calls[Name]>
): Promise<ReturnType<Calls[Name]>> {
  const result = await window.ufwm.invoke(name, args)
  if (!result.ok) throw new AppError(result.error.code, result.error.message)
  return result.data as ReturnType<Calls[Name]>
}

const IDLE: Live = {
  status: 'offline',
  error: '',
  step: 'reach',
  snapshot: null,
  logs: null,
  busy: false,
  view: 'rules',
  editor: null,
  history: []
}

const patch = (id: string, change: Partial<Live>): void =>
  set(({ live }) => ({ live: { ...live, [id]: { ...(live[id] ?? IDLE), ...change } } }))

/** Shows a dialog and waits for its answer. */
export function ask<K extends Kind>(prompt: Omit<Of<K>, 'done'>): Promise<Answer<K>> {
  return new Promise<Answer<K>>((resolve) => {
    const done = (answer: Answer<K>): void => {
      set({ prompt: null })
      resolve(answer)
    }
    set({ prompt: { ...prompt, done } as unknown as Prompt })
  })
}

let noticeId = 0
export const notify = (text: string, bad = false): void =>
  set({ notice: { id: ++noticeId, text, bad } })
export const clearNotice = (): void => set({ notice: null })

export const hostName = (host: HostInput): string => host.label || host.host
const nameOf = (id: string): string => {
  const host = get().hosts.find((other) => other.id === id)
  return host ? hostName(host) : ''
}

export async function start(): Promise<void> {
  window.ufwm.onClosed((id) =>
    patch(id, { status: 'offline', busy: false, error: 'The server closed the connection.' })
  )
  window.ufwm.onStep((id, step) => get().live[id] && patch(id, { step }))
  let hosts = await call('listHosts')
  // Versions 1.x kept saved servers in the page's own storage.
  const legacy = localStorage.getItem('savedHosts')
  if (legacy) {
    try {
      hosts = await call('importLegacyHosts', JSON.parse(legacy))
      localStorage.removeItem('savedHosts')
    } catch {
      // Unreadable: leave the data where it is.
    }
  }
  set({ hosts, ready: true })
}

export const show = (current: string | null): void => set({ current })
export const setView = (id: string, view: View): void => patch(id, { view })
export const closeEditor = (id: string): void => patch(id, { editor: null })

let editorKey = 0
export const openEditor = (id: string, editor: Omit<EditorState, 'key'>): void =>
  patch(id, { view: 'rules', editor: { ...editor, key: ++editorKey } })

export async function saveHost(input: HostInput): Promise<HostProfile> {
  const saved = await call('saveHost', input)
  set({ hosts: await call('listHosts') })
  return saved
}

export async function removeHost(id: string): Promise<void> {
  const answer = await ask<'confirm'>({
    kind: 'confirm',
    title: `Remove ${nameOf(id)}?`,
    message: 'It disappears from this app, saved password included. The server is not touched.',
    action: 'Remove',
    danger: true
  })
  if (!answer) return
  await call('removeHost', id)
  closeTab(id)
  set({ hosts: await call('listHosts') })
}

export function closeTab(id: string): void {
  void call('disconnect', id)
  set(({ tabs, live, current }) => {
    const rest = Object.fromEntries(Object.entries(live).filter(([key]) => key !== id))
    const left = tabs.filter((tab) => tab !== id)
    return { tabs: left, live: rest, current: current === id ? (left.at(-1) ?? null) : current }
  })
}

export async function connect(id: string, secrets: Secrets = {}): Promise<void> {
  set(({ tabs }) => ({ tabs: tabs.includes(id) ? tabs : [...tabs, id], current: id }))
  if (get().live[id]?.status === 'connecting') return
  patch(id, { status: 'connecting', error: '', step: 'reach' })
  let trust: string | null = null
  try {
    for (;;) {
      try {
        const result: ConnectResult = await call('connect', id, secrets, trust)
        if (result.status === 'connected') break
        const accepted = await ask<'host-key'>({ kind: 'host-key', name: nameOf(id), ...result })
        if (!accepted) return patch(id, { status: 'offline', error: 'You did not trust its key.' })
        trust = result.fingerprint
      } catch (error) {
        if (!(error instanceof AppError) || error.code !== 'NEEDS_PASSWORD') throw error
        const answer = await ask<'password'>({
          kind: 'password',
          title: `Sign in to ${nameOf(id)}`,
          message: error.message
        })
        if (!answer) return patch(id, { status: 'offline', error: 'Sign-in cancelled.' })
        secrets = { ...secrets, ...answer }
      }
    }
    if (!get().tabs.includes(id)) return void call('disconnect', id)
    set({ hosts: await call('listHosts') })
    patch(id, { status: 'online' })
    await refresh(id)
  } catch (error) {
    patch(id, { status: 'offline', error: (error as Error).message })
  }
}

/** Runs a server call, asking for the sudo password as many times as needed. */
async function withSudo<T>(id: string, run: () => Promise<T>): Promise<T | null> {
  patch(id, { busy: true })
  try {
    for (;;) {
      try {
        return await run()
      } catch (error) {
        if (!(error instanceof AppError) || error.code !== 'SUDO_PASSWORD') throw error
        const answer = await ask<'password'>({
          kind: 'password',
          title: 'Administrator password',
          message: error.message
        })
        if (!answer) return null
        await call('setSudoPassword', id, answer.password, answer.remember)
      }
    }
  } finally {
    if (get().live[id]) patch(id, { busy: false })
  }
}

/** For button handlers: shows the error instead of losing it. */
const reporting = async <T>(work: Promise<T>): Promise<T | null> => {
  try {
    return await work
  } catch (error) {
    notify((error as Error).message, true)
    return null
  }
}

export async function refresh(id: string): Promise<void> {
  try {
    const snapshot = await withSudo(id, () => call('snapshot', id))
    patch(id, snapshot ? { snapshot, error: '' } : { error: 'The sudo password is needed.' })
  } catch (error) {
    patch(id, { error: (error as Error).message })
  }
}

export async function installUfw(id: string): Promise<void> {
  const snapshot = await reporting(withSudo(id, () => call('install', id)))
  if (snapshot) patch(id, { snapshot })
}

export async function loadLogs(id: string): Promise<void> {
  const logs = await reporting(withSudo(id, () => call('logs', id)))
  if (logs && get().live[id]) patch(id, { logs })
}

/** Applies a change; resolves to true when it went through. */
export async function change(id: string, request: Change, success: string): Promise<boolean> {
  let force = false
  for (;;) {
    try {
      const result = await withSudo(id, () => call('change', id, request, force))
      if (!result) return false
      const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      const done = result.commands.map((command) => ({ time, command }))
      patch(id, {
        snapshot: result.snapshot,
        history: [...done.reverse(), ...(get().live[id]?.history ?? [])].slice(0, 200)
      })
      const skipped = /^Skipping .*/m.exec(result.output)?.[0]
      notify(skipped ? `UFW made no change: ${skipped.toLowerCase()}.` : success, Boolean(skipped))
      return true
    } catch (error) {
      const { message } = error as Error
      if (error instanceof AppError && error.code === 'LOCKOUT' && !force) {
        const answer = await ask<'confirm'>({
          kind: 'confirm',
          title: 'You could lock yourself out',
          message,
          action: 'Do it anyway',
          danger: true
        })
        if (!answer) return false
        force = true
        continue
      }
      notify(message, true)
      return false
    }
  }
}

export async function exportRules(id: string): Promise<void> {
  if (await reporting(withSudo(id, () => call('exportRules', id)))) notify('Rules exported.')
}

export const readRulesFile = (): Promise<RuleSpec[] | null> => reporting(call('readRulesFile'))
