import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  app,
  BrowserWindow,
  Menu,
  nativeTheme,
  safeStorage,
  screen,
  session,
  shell
} from 'electron'
import icon from '../../resources/icon.png?asset'
import { PROJECT_URL, registerIpc } from './ipc'
import { Store, type Cipher } from './store'

const devUrl = app.isPackaged ? undefined : process.env['ELECTRON_RENDERER_URL']
const pageUrl = devUrl ?? pathToFileURL(join(import.meta.dirname, '../renderer/index.html')).href
const isOwnPage = (url: string): boolean => url.split(/[?#]/)[0]!.replace(/\/$/, '') === pageUrl

let window: BrowserWindow | null = null

const titleBar = (): Electron.TitleBarOverlay => ({
  color: nativeTheme.shouldUseDarkColors ? '#0f1217' : '#dfe5eb',
  symbolColor: nativeTheme.shouldUseDarkColors ? '#e8ecf1' : '#15171c',
  height: 43
})

function createWindow(): void {
  const screenSize = screen.getPrimaryDisplay().workAreaSize
  window = new BrowserWindow({
    width: Math.min(1180, screenSize.width),
    height: Math.min(780, screenSize.height),
    minWidth: 780,
    minHeight: 540,
    show: false,
    icon,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#171b21' : '#f3f6f9',
    titleBarStyle: 'hidden',
    ...(process.platform !== 'darwin' && { titleBarOverlay: titleBar() }),
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      devTools: !app.isPackaged,
      spellcheck: false
    }
  })
  window.once('ready-to-show', () => window?.show())
  window.on('closed', () => (window = null))
  void window.loadURL(pageUrl)
}

/** safeStorage falls back to a hard-coded key on Linux without a keyring; that is no protection. */
function osCipher(): Cipher | null {
  const weak =
    process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text'
  if (weak || !safeStorage.isEncryptionAvailable()) return null
  return {
    encrypt: (text) => safeStorage.encryptString(text).toString('base64'),
    decrypt: (text) => safeStorage.decryptString(Buffer.from(text, 'base64'))
  }
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore()
    window?.focus()
  })

  // The interface never leaves its own page, whatever ends up inside it.
  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-navigate', (event) => event.preventDefault())
    contents.on('will-attach-webview', (event) => event.preventDefault())
    contents.setWindowOpenHandler(({ url }) => {
      if (url === PROJECT_URL) void shell.openExternal(url)
      return { action: 'deny' }
    })
  })

  void app.whenReady().then(() => {
    app.setAppUserModelId('com.joansiitoh.umg')
    if (app.isPackaged && process.platform !== 'darwin') Menu.setApplicationMenu(null)
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, done) =>
      done(false)
    )
    session.defaultSession.setPermissionCheckHandler(() => false)

    const store = new Store(app.getPath('userData'), osCipher())
    const ipc = registerIpc(
      store,
      () => window,
      ({ senderFrame }) =>
        senderFrame !== null && senderFrame.parent === null && isOwnPage(senderFrame.url)
    )
    createWindow()

    nativeTheme.on('updated', () => {
      if (process.platform !== 'darwin') window?.setTitleBarOverlay(titleBar())
    })
    app.on('activate', () => {
      if (!window) createWindow()
    })
    app.on('before-quit', () => ipc.closeAll())
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}
