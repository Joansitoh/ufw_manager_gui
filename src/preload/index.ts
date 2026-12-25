import { contextBridge, ipcRenderer } from 'electron'
import type { Bridge, Step } from '../shared/types'

const bridge: Bridge = {
  invoke: (name, args) => ipcRenderer.invoke('call', name, args),
  onClosed: (listener) => {
    const handler = (_event: unknown, hostId: string): void => listener(hostId)
    ipcRenderer.on('session-closed', handler)
    return () => ipcRenderer.off('session-closed', handler)
  },
  onStep: (listener) => {
    const handler = (_event: unknown, hostId: string, step: Step): void => listener(hostId, step)
    ipcRenderer.on('step', handler)
    return () => ipcRenderer.off('step', handler)
  },
  platform: process.platform
}

contextBridge.exposeInMainWorld('ufwm', bridge)
